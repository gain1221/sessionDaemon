// sessionDae/server/__tests__/model-settings.test.mjs
// 设置页「模型」自有简单配置（model-settings.json）：
// 读写校验、/api/model-settings 路由、旧路径兼容适配（绝不触碰 Claude/Codex 配置文件）、
// 会话 effort 默认值与本地 provider env 注入。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ReadModelSettings_,
  ReadModelSettingsState_,
  ResolveModelSettingsPath_,
  ValidateModelSettingsPatch_,
  WriteModelSettingsPatch_,
  ReadModelEffortDefaults_,
  MODEL_SETTINGS_VERSION,
} from "../services/model-settings-store.mjs";
import { RegisterModelApiRoutes } from "../routes/model-api.mjs";
import { ResolveSessionEffort_ } from "../services/model-default-effort.mjs";
import { BuildProviderEnv } from "../services/provider.mjs";
import { MakeTempHome_, MakeFakeRes_, MakeJsonReq_, WaitFor_ } from "./helpers.mjs";

function CaptureRoutes_(ctx) {
  const routes = new Map();
  const router = {
    get(path, handler) { routes.set("GET " + path, handler); },
    post(path, handler) { routes.set("POST " + path, handler); },
    put(path, handler) { routes.set("PUT " + path, handler); },
    patch(path, handler) { routes.set("PATCH " + path, handler); },
    delete(path, handler) { routes.set("DELETE " + path, handler); },
  };
  RegisterModelApiRoutes(router, ctx);
  return routes;
}

async function CallJsonRoute_(handler, payload) {
  const res = MakeFakeRes_();
  handler(MakeJsonReq_(payload), res);
  await WaitFor_(() => res.body !== null, { timeout_ms: 4000 });
  return res;
}

function SettingsDir_(home) {
  const dir = join(home.dir, "data");
  mkdirSync(dir, { recursive: true });
  return join(dir, "model-settings.json");
}

test("store：缺失返回默认值；部分保存 claude / codex 互不影响；文件为简单前端格式", () => {
  const home = MakeTempHome_();
  try {
    const path = SettingsDir_(home);
    assert.equal(ReadModelSettingsState_(path).exists, false);
    const defaults = ReadModelSettings_(path);
    assert.deepEqual(defaults, {
      version: MODEL_SETTINGS_VERSION,
      claude: { main_model: "", models: { opus: "", sonnet: "", haiku: "" }, efforts: {} },
      codex: { model: "" },
    });

    const w1 = WriteModelSettingsPatch_(path, {
      claude: {
        main_model: " deepseek-v4-flash ",
        models: { opus: "deepseek-v4-pro[1M]", sonnet: "", haiku: "" },
        efforts: { "deepseek-v4-flash": "high", "x": "" },
      },
    });
    assert.equal(w1.ok, true);
    assert.equal(w1.settings.claude.main_model, "deepseek-v4-flash");
    assert.deepEqual(w1.settings.claude.models, { opus: "deepseek-v4-pro[1M]", sonnet: "", haiku: "" });
    assert.deepEqual(w1.settings.claude.efforts, { "deepseek-v4-flash": "high" });
    const disk = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(disk.version, 1);
    assert.deepEqual(Object.keys(disk).sort(), ["claude", "codex", "version"]);
    assert.deepEqual(Object.keys(disk.claude).sort(), ["efforts", "main_model", "models"]);
    assert.equal(disk.subagentModels, undefined);

    const w2 = WriteModelSettingsPatch_(path, { codex: { model: "gpt-5-codex" } });
    assert.equal(w2.ok, true);
    assert.equal(w2.settings.claude.main_model, "deepseek-v4-flash");
    assert.equal(w2.settings.codex.model, "gpt-5-codex");

    // 清空主模型 / 族模型
    const w3 = WriteModelSettingsPatch_(path, { claude: { main_model: "", models: { opus: "" } } });
    assert.equal(w3.ok, true);
    assert.equal(w3.settings.claude.main_model, "");
    assert.deepEqual(w3.settings.claude.models, { opus: "", sonnet: "", haiku: "" });
    assert.equal(w3.settings.codex.model, "gpt-5-codex");
  } finally { home.Cleanup(); }
});

test("store：校验失败不落盘（非法 effort / 非字符串 / 超长 / 控制字符）", () => {
  const home = MakeTempHome_();
  try {
    const path = SettingsDir_(home);
    assert.equal(ValidateModelSettingsPatch_([], {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ claude: "x" }, {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ claude: { main_model: 123 } }, {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ claude: { main_model: "a\nb" } }, {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ claude: { models: { opus: [] } } }, {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ claude: { efforts: { m: "ultra" } } }, {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ claude: { efforts: { m: 5 } } }, {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ codex: { model: "x\u0000y" } }, {}).ok, false);
    assert.equal(ValidateModelSettingsPatch_({ claude: { main_model: "x".repeat(300) } }, {}).ok, false);
    const bad = WriteModelSettingsPatch_(path, { claude: { efforts: { m: "ultra" } } });
    assert.equal(bad.ok, false);
    assert.equal(existsSync(path), false);
  } finally { home.Cleanup(); }
});

test("store：损坏文件读取降级为默认值，保存可恢复；路径解析支持 env / config / data_dir", () => {
  const home = MakeTempHome_();
  try {
    const path = SettingsDir_(home);
    writeFileSync(path, "{ broken", "utf8");
    const state = ReadModelSettingsState_(path);
    assert.equal(state.exists, true);
    assert.equal(state.valid, false);
    assert.equal(state.settings.claude.main_model, "");
    const fixed = WriteModelSettingsPatch_(path, { claude: { main_model: "m1" } });
    assert.equal(fixed.ok, true);
    assert.equal(fixed.settings.claude.main_model, "m1");

    assert.equal(ResolveModelSettingsPath_({ data_dir: "C:/data" }, {}), ResolveModelSettingsPath_({ data_dir: "C:/data" }, {}));
    assert.match(ResolveModelSettingsPath_({ data_dir: "C:/data" }, {}).replace(/\\/g, "/"), /C:\/data\/model-settings\.json$/);
    assert.equal(ResolveModelSettingsPath_({ model_settings_path: "C:/custom/model.json" }, {}).replace(/\\/g, "/"), "C:/custom/model.json");
    assert.equal(ResolveModelSettingsPath_({}, { SESSIONDAE_MODEL_SETTINGS: "C:/env/model.json" }).replace(/\\/g, "/"), "C:/env/model.json");
    assert.deepEqual(ReadModelEffortDefaults_(path), {});
  } finally { home.Cleanup(); }
});

test("路由 /api/model-settings：GET 默认值，POST claude / codex 部分保存与校验错误", async () => {
  const home = MakeTempHome_();
  try {
    const model_settings_path = SettingsDir_(home);
    const ctx = { config: { model_settings_path, effective_home: home.dir, data_dir: join(home.dir, "data") } };
    const routes = CaptureRoutes_(ctx);

    const get1 = MakeFakeRes_();
    routes.get("GET /api/model-settings")({}, get1);
    assert.equal(get1.status, 200);
    assert.equal(get1.json().ok, true);
    assert.equal(get1.json().exists, false);
    assert.equal(get1.json().settings.claude.main_model, "");

    const save_claude = await CallJsonRoute_(routes.get("POST /api/model-settings"), {
      claude: { main_model: "deepseek-v4-flash", models: { opus: "deepseek-v4-pro[1M]", sonnet: "deepseek-v4-flash", haiku: "" }, efforts: { "deepseek-v4-flash": "medium" } },
    });
    assert.equal(save_claude.status, 200);
    assert.equal(save_claude.json().ok, true);
    assert.equal(save_claude.json().settings.claude.main_model, "deepseek-v4-flash");
    assert.equal(save_claude.json().settings.codex.model, "");

    const save_codex = await CallJsonRoute_(routes.get("POST /api/model-settings"), { codex: { model: "gpt-5-codex" } });
    assert.equal(save_codex.status, 200);
    assert.equal(save_codex.json().settings.codex.model, "gpt-5-codex");
    assert.equal(save_codex.json().settings.claude.main_model, "deepseek-v4-flash");

    const bad_payload = await CallJsonRoute_(routes.get("POST /api/model-settings"), { foo: "bar" });
    assert.equal(bad_payload.status, 400);
    assert.equal(bad_payload.json().ok, false);
    const bad_effort = await CallJsonRoute_(routes.get("POST /api/model-settings"), { claude: { efforts: { m: "ultra" } } });
    assert.equal(bad_effort.status, 400);
  } finally { home.Cleanup(); }
});

test("旧路径兼容：/api/subagent-models 与 /api/codex-model 只读写 model-settings.json，不碰 Claude/Codex 配置", async () => {
  const home = MakeTempHome_();
  try {
    const model_settings_path = SettingsDir_(home);
    home.WriteSettings({ model: "claude-old-main", subagentModels: { opus: "old-opus" }, modelDefaultEffort: { "old": "low" }, env: { ANTHROPIC_BASE_URL: "https://claude.example.com" } });
    mkdirSync(home.codexHome, { recursive: true });
    writeFileSync(join(home.codexHome, "config.toml"), 'model = "codex-old"\n', "utf8");
    const claude_before = readFileSync(home.settingsPath, "utf8");
    const codex_before = readFileSync(join(home.codexHome, "config.toml"), "utf8");

    const ctx = { config: { model_settings_path, effective_home: home.dir, data_dir: join(home.dir, "data") } };
    const routes = CaptureRoutes_(ctx);

    const g1 = MakeFakeRes_();
    routes.get("GET /api/subagent-models")({}, g1);
    assert.equal(g1.status, 200);
    assert.equal(g1.json().ok, true);
    assert.equal(g1.json().main_model, "");
    assert.deepEqual(g1.json().models, { opus: "", sonnet: "", haiku: "" });

    const p1 = await CallJsonRoute_(routes.get("POST /api/subagent-models"), {
      opus: "deepseek-v4-pro[1M]",
      sonnet: "deepseek-v4-flash",
      haiku: "deepseek-v4-flash",
      model: "deepseek-v4-flash",
      model_default_effort: { "deepseek-v4-flash": "high" },
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.json().ok, true);
    assert.equal(p1.json().main_model, "deepseek-v4-flash");
    assert.equal(p1.json().models.opus, "deepseek-v4-pro[1M]");
    assert.deepEqual(p1.json().model_default_effort, { "deepseek-v4-flash": "high" });
    assert.deepEqual(p1.json().warnings, []);

    const g2 = MakeFakeRes_();
    routes.get("GET /api/codex-model")({}, g2);
    assert.equal(g2.json().model, "");
    const p2 = await CallJsonRoute_(routes.get("POST /api/codex-model"), { model: "gpt-5-codex" });
    assert.equal(p2.status, 200);
    assert.equal(p2.json().model, "gpt-5-codex");
    assert.equal(p2.json().personal, false);
    const p3 = await CallJsonRoute_(routes.get("POST /api/codex-model"), { model: "", personal: true });
    assert.equal(p3.status, 400);
    assert.match(p3.json().error, /不再切换 Codex 账号/);

    assert.equal(readFileSync(home.settingsPath, "utf8"), claude_before, "Claude settings.json 必须字节不变");
    assert.equal(readFileSync(join(home.codexHome, "config.toml"), "utf8"), codex_before, "Codex config.toml 必须字节不变");
    assert.equal(JSON.parse(readFileSync(model_settings_path, "utf8")).codex.model, "gpt-5-codex");
  } finally { home.Cleanup(); }
});

test("ResolveSessionEffort_ 读取新模型的 efforts 默认值；BuildProviderEnv 注入主模型与族模型 env", () => {
  const home = MakeTempHome_();
  try {
    const model_settings_path = SettingsDir_(home);
    const config_path = home.configPath;
    home.WriteConfig({ version: 1, source: "manual", base_url: "http://127.0.0.1:1", api_key: "tok", model: "config-default-model" });
    const ctx = {
      config: { auth_mode: "local", effective_home: home.dir, data_dir: join(home.dir, "data"), local_config_path: config_path, model_settings_path },
      providers: [{
        id: "vertex", name: "Vertex", base_url: "http://127.0.0.1:1", auth_token: "",
        models: [{ id: "m-effort", reasoning: { supported_efforts: ["low", "medium", "high", "max"], default: "low" } }],
        models_ts: 0,
      }],
      wss: { clients: new Set() },
    };
    // 未配置默认 effort → 回落模型自身默认（low）
    assert.equal(ResolveSessionEffort_(ctx, "m-effort"), "low");
    // 旧 Claude 配置里的 modelDefaultEffort 不再生效
    home.WriteSettings({ modelDefaultEffort: { "m-effort": "max" } });
    assert.equal(ResolveSessionEffort_(ctx, "m-effort"), "low");

    const written = WriteModelSettingsPatch_(model_settings_path, {
      claude: {
        main_model: "picked-main",
        models: { opus: "picked-opus", sonnet: "picked-sonnet", haiku: "picked-haiku" },
        efforts: { "m-effort": "high" },
      },
    });
    assert.equal(written.ok, true);
    assert.equal(ResolveSessionEffort_(ctx, "m-effort"), "high");

    const env = BuildProviderEnv(ctx, ctx.providers[0]);
    assert.equal(env.ANTHROPIC_MODEL, "picked-main");
    assert.equal(env.ANTHROPIC_DEFAULT_OPUS_MODEL, "picked-opus");
    assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, "picked-sonnet");
    assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "picked-haiku");
    assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:1");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "tok");
  } finally { home.Cleanup(); }
});
