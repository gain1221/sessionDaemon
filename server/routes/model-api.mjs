// web/server/routes/model-api.mjs
//
// 设置页「模型」API —— 应用自有简单配置（不再读写 Claude/Codex 配置格式）：
//
//   GET  /api/model-settings — 返回 model-settings.json 的简单前端格式：
//                              { version, claude: { main_model, models:{opus,sonnet,haiku}, efforts },
//                                codex: { model } }
//   POST /api/model-settings — 保存模型选择（支持只提交 claude 或只提交 codex 的部分更新），
//                              原子写入 <data_dir>/model-settings.json（0600），不回写
//                              ~/.claude/settings.json 或 ~/.codex/config.toml。
//
// 兼容旧路径（同样落到这份自有配置上，不再触碰 Claude / Codex 配置文件）：
//   GET/POST /api/subagent-models — 旧形状 { models, main_model, model_default_effort, ... }
//   GET/POST /api/codex-model     — 旧形状 { model, personal }
//
// 依赖：只依赖 model-settings-store.mjs 与 json-body 读取工具；绝不抛未捕获异常。

import { ReadJsonBodyDrain } from "../utils/json-body.mjs";
import {
  ReadModelSettingsState_,
  ResolveModelSettingsPath_,
  WriteModelSettingsPatch_,
} from "../services/model-settings-store.mjs";

const MODEL_SETTINGS_MAX_BODY = 32 * 1024;

function JsonResponse(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function SettingsPath_(ctx) {
  return ResolveModelSettingsPath_(ctx?.config);
}

const BODY_OPTS = {
  reject: (res, reason) => JsonResponse(res, reason === "too_large" ? 413 : 400, {
    ok: false,
    error: reason === "too_large" ? "请求内容过大" : "请求不是合法 JSON",
  }),
};

function HandleGetModelSettings(ctx, req, res) {
  const state = ReadModelSettingsState_(SettingsPath_(ctx));
  JsonResponse(res, 200, {
    ok: true,
    settings: state.settings,
    exists: state.exists,
    valid: state.valid,
    error: state.error,
    path: state.path,
  });
}

function HandlePostModelSettings(ctx, req, res) {
  ReadJsonBodyDrain(req, res, MODEL_SETTINGS_MAX_BODY, (payload) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      JsonResponse(res, 400, { ok: false, error: "请求体必须是 JSON 对象" });
      return;
    }
    if (payload.claude === undefined && payload.codex === undefined) {
      JsonResponse(res, 400, { ok: false, error: "缺少 claude 或 codex 字段" });
      return;
    }
    const written = WriteModelSettingsPatch_(SettingsPath_(ctx), payload);
    if (!written.ok) {
      JsonResponse(res, 400, { ok: false, error: written.error, path: written.path });
      return;
    }
    JsonResponse(res, 200, { ok: true, settings: written.settings, path: written.path });
  }, BODY_OPTS);
}

// ---- 旧路径兼容适配（返回旧形状，但只读写自有 model-settings.json） ----

function LegacySubagentPayload_(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const claude = {};
  if (payload.model !== undefined) {
    if (typeof payload.model !== "string") return { ok: false, error: "model 必须是字符串" };
    const main = payload.model.trim();
    if (main) claude.main_model = main;
  }
  const models = {};
  for (const family of ["opus", "sonnet", "haiku"]) {
    if (payload[family] === undefined) continue;
    if (typeof payload[family] !== "string") return { ok: false, error: `${family} 必须是字符串` };
    const val = payload[family].trim();
    if (val) models[family] = val;
  }
  if (Object.keys(models).length > 0) claude.models = models;
  if (payload.model_default_effort !== undefined) {
    if (!payload.model_default_effort || typeof payload.model_default_effort !== "object" || Array.isArray(payload.model_default_effort)) {
      return { ok: false, error: "model_default_effort 必须是对象" };
    }
    claude.efforts = payload.model_default_effort;
  }
  return { ok: true, claude };
}

function LegacySubagentResponse_(state, extra = {}) {
  const s = state.settings;
  return {
    ok: true,
    models: { ...s.claude.models },
    main_model: s.claude.main_model,
    auto_mode_server_blocked: false,
    model_default_effort: { ...s.claude.efforts },
    settings_exists: true,
    settings_path: state.path,
    ...extra,
  };
}

function HandleGetSubagentModels(ctx, req, res) {
  const state = ReadModelSettingsState_(SettingsPath_(ctx));
  JsonResponse(res, 200, LegacySubagentResponse_(state));
}

function HandlePostSubagentModels(ctx, req, res) {
  ReadJsonBodyDrain(req, res, MODEL_SETTINGS_MAX_BODY, (payload) => {
    const parsed = LegacySubagentPayload_(payload);
    if (!parsed.ok) {
      JsonResponse(res, 400, { ok: false, error: parsed.error });
      return;
    }
    const patch = Object.keys(parsed.claude).length > 0 ? { claude: parsed.claude } : {};
    const written = Object.keys(patch).length > 0
      ? WriteModelSettingsPatch_(SettingsPath_(ctx), patch)
      : { ok: true, ...ReadModelSettingsState_(SettingsPath_(ctx)) };
    if (!written.ok) {
      JsonResponse(res, 400, { ok: false, error: written.error, settings_path: written.path });
      return;
    }
    const state = { settings: written.settings || ReadModelSettingsState_(SettingsPath_(ctx)).settings, path: written.path };
    JsonResponse(res, 200, LegacySubagentResponse_(state, { warnings: [] }));
  }, BODY_OPTS);
}

function HandleGetCodexModel(ctx, req, res) {
  const state = ReadModelSettingsState_(SettingsPath_(ctx));
  JsonResponse(res, 200, { ok: true, model: state.settings.codex.model, personal: false });
}

function HandlePostCodexModel(ctx, req, res) {
  ReadJsonBodyDrain(req, res, MODEL_SETTINGS_MAX_BODY, (payload) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      JsonResponse(res, 400, { ok: false, error: "请求体必须是 JSON 对象" });
      return;
    }
    if (payload.personal === true) {
      JsonResponse(res, 400, { ok: false, error: "设置页已改为仅保存模型选择，不再切换 Codex 账号" });
      return;
    }
    if (payload.model !== undefined && typeof payload.model !== "string") {
      JsonResponse(res, 400, { ok: false, error: "model 必须是字符串" });
      return;
    }
    const written = WriteModelSettingsPatch_(SettingsPath_(ctx), {
      codex: { model: payload.model ?? "" },
    });
    if (!written.ok) {
      JsonResponse(res, 400, { ok: false, error: written.error, path: written.path });
      return;
    }
    JsonResponse(res, 200, { ok: true, model: written.settings.codex.model, personal: false });
  }, BODY_OPTS);
}

export function RegisterModelApiRoutes(router, ctx) {
  router.get("/api/model-settings", (req, res) => HandleGetModelSettings(ctx, req, res));
  router.post("/api/model-settings", (req, res) => HandlePostModelSettings(ctx, req, res));
  // 兼容旧路径
  router.get("/api/subagent-models", (req, res) => HandleGetSubagentModels(ctx, req, res));
  router.post("/api/subagent-models", (req, res) => HandlePostSubagentModels(ctx, req, res));
  router.get("/api/codex-model", (req, res) => HandleGetCodexModel(ctx, req, res));
  router.post("/api/codex-model", (req, res) => HandlePostCodexModel(ctx, req, res));
}
