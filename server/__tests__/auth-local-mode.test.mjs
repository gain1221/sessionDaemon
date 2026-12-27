// sessionDae/server/__tests__/auth-local-mode.test.mjs
// 本地模式接口语义：自有 config.json 的状态/重新检测、从 Claude/Codex 导入、手动保存
// （脱敏、模型回退、配置缺失、校验失败、绝不自动读取 Claude 配置）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RegisterAuthApiRoutes } from "../routes/auth-api.mjs";
import { CreateLocalConfigService } from "../services/local-config.mjs";
import { MakeTempHome_, MakeFakeRes_, MakeJsonReq_, StartHttpServer_, WaitFor_ } from "./helpers.mjs";

const FULL_TOKEN = "sk-7ab098d016d1423c822e200a0972c14c";
const SAMPLE = {
  version: 1,
  source: "manual",
  base_url: "http://127.0.0.1:1",
  api_key: FULL_TOKEN,
  model: "deepseek-v4-flash",
  models: ["deepseek-v4-flash", "deepseek-v4-pro[1M]"],
};
const CLAUDE_SAMPLE = {
  env: {
    ANTHROPIC_AUTH_TOKEN: FULL_TOKEN,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-v4-pro[1M]",
    ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: "deepseek-v4-pro",
  },
  model: "sonnet",
};

function CaptureRoutes_(ctx) {
  const routes = new Map();
  const router = {
    get(path, handler) { routes.set("GET " + path, handler); },
    post(path, handler) { routes.set("POST " + path, handler); },
    put(path, handler) { routes.set("PUT " + path, handler); },
    patch(path, handler) { routes.set("PATCH " + path, handler); },
    delete(path, handler) { routes.set("DELETE " + path, handler); },
  };
  RegisterAuthApiRoutes(router, ctx);
  return routes;
}

function MakeCtx_(home, { with_service = true } = {}) {
  const ctx = {
    config: {
      auth_mode: "local",
      effective_home: home.dir,
      app_root: home.dir,
      local_config_path: home.configPath,
      local_claude_settings_path: home.settingsPath,
      codex_home: home.codexHome,
      data_dir: join(home.dir, "data"),
      server_version: "test-1.0.0",
    },
    providers: [{ id: "vertex", name: "Vertex", base_url: "http://127.0.0.1:1", auth_token: "", models: [], models_ts: 0 }],
    wss: { clients: new Set() },
  };
  if (with_service) {
    const env = {};
    ctx.local_config = CreateLocalConfigService({ home_dir: home.dir, file_path: home.configPath, env, watch: false, log: { log() {}, warn() {} } });
  }
  return ctx;
}

async function CallJsonRoute_(handler, payload) {
  const res = MakeFakeRes_();
  handler(MakeJsonReq_(payload), res);
  await WaitFor_(() => res.body !== null, { timeout_ms: 4000 });
  return res;
}

test("GET /api/auth/status：本地模式已配置 → 字段完整、密钥脱敏、无明文", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig(SAMPLE);
    const ctx = MakeCtx_(home);
    const status = CaptureRoutes_(ctx).get("GET /api/auth/status");
    const res = MakeFakeRes_();
    await status({ gate_auth: { ok: true, mode: "local-open" }, headers: {} }, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.authed, true);
    assert.equal(body.logged_in, true);
    assert.equal(body.provider, "local");
    assert.equal(body.mode, "local");
    assert.equal(body.auth_mode, "local");
    assert.equal(body.local_base_url, "http://127.0.0.1:1");
    assert.equal(body.config_ok, true);
    assert.equal(body.config_error, null);
    assert.equal(body.config_path, home.configPath);
    assert.equal(body.config_source, "manual");
    assert.equal(body.config_model, "deepseek-v4-flash");
    assert.equal(body.import_sources.claude.available, false);
    assert.equal(body.import_sources.codex.available, false);
    assert.equal(body.key_alias, "sk-7…c14c");
    assert.equal(body.models_count, 2);
    assert.ok(!JSON.stringify(body).includes(FULL_TOKEN), "响应中不得出现完整密钥");
  } finally { home.Cleanup(); }
});

test("GET /api/auth/status：有 Claude 配置但没有自有 config.json → 未配置（不再自动读取 Claude 配置）", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteSettings(CLAUDE_SAMPLE);
    const ctx = MakeCtx_(home, { with_service: false });
    const status = CaptureRoutes_(ctx).get("GET /api/auth/status");
    const res = MakeFakeRes_();
    await status({ gate_auth: { ok: true, mode: "local-open" }, headers: {} }, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.logged_in, false);
    assert.equal(body.config_ok, false);
    assert.equal(body.config_error, "LOCAL_CONFIG_MISSING");
    assert.equal(body.local_base_url, null);
    assert.equal(body.key_alias, "");
    assert.equal(body.config_path, home.configPath);
    assert.equal(body.import_sources.claude.available, true);
    assert.equal(body.import_sources.claude.path, home.settingsPath);
    assert.equal(body.import_sources.codex.available, false);
    assert.ok(!JSON.stringify(body).includes(FULL_TOKEN), "状态接口不得读取/泄漏 Claude 配置中的密钥");
  } finally { home.Cleanup(); }
});

test("GET /api/auth/status：配置缺失 → logged_in=false + config_ok=false + 错误码", async () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { with_service: false });
    const status = CaptureRoutes_(ctx).get("GET /api/auth/status");
    const res = MakeFakeRes_();
    await status({ gate_auth: { ok: true, mode: "local-open" }, headers: {} }, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.authed, true);
    assert.equal(body.logged_in, false);
    assert.equal(body.auth_mode, "local");
    assert.equal(body.config_ok, false);
    assert.equal(body.config_error, "LOCAL_CONFIG_MISSING");
    assert.equal(body.local_base_url, null);
  } finally { home.Cleanup(); }
});

test("GET /api/auth/status：匿名远程 → 最小探测响应（无配置路径/无 base URL）", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig(SAMPLE);
    const ctx = MakeCtx_(home);
    const status = CaptureRoutes_(ctx).get("GET /api/auth/status");
    const res = MakeFakeRes_();
    await status({ gate_auth: { ok: false, mode: "anonymous" }, headers: {} }, res);
    const body = res.json();
    assert.equal(body.auth_mode, "local");
    assert.equal(body.authed, false);
    assert.equal(body.config_path, undefined);
    assert.equal(body.local_base_url, undefined);
    assert.ok(!JSON.stringify(body).includes(FULL_TOKEN));
  } finally { home.Cleanup(); }
});

test("POST /api/auth/local/login：网关不可达 → ok:true + 配置合成的回退模型（local-config）", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig(SAMPLE);
    const ctx = MakeCtx_(home);
    const login = CaptureRoutes_(ctx).get("POST /api/auth/local/login");
    const res = MakeFakeRes_();
    await login({ headers: {} }, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.mode, "local");
    assert.equal(body.source, "manual");
    assert.equal(body.base_url, "http://127.0.0.1:1");
    assert.equal(body.models_source, "local-config");
    assert.deepEqual(body.models.map((m) => m.id), ["deepseek-v4-flash", "deepseek-v4-pro[1M]"]);
    assert.equal(body.key_alias, "sk-7…c14c");
    assert.ok(!JSON.stringify(body).includes(FULL_TOKEN));
    // 自有配置未被回写
    const raw = readFileSync(home.configPath, "utf8");
    assert.ok(!raw.includes("local-provider-credential"));
    assert.equal(JSON.parse(raw).source, "manual");
  } finally { home.Cleanup(); }
});

test("POST /api/auth/local/login：网关 200 → models_source=local，请求头带凭据", async () => {
  const home = MakeTempHome_();
  let seen = null;
  const gw = await StartHttpServer_((req, res) => {
    seen = { url: req.url, headers: req.headers };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "gw-model-a", owned_by: "gw" }, { id: "gw-embedding-x" }, { id: "gw-model-b", display_name: "Model B" }] }));
  });
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: gw.base_url, api_key: FULL_TOKEN, model: "fallback-model" });
    const ctx = MakeCtx_(home);
    const login = CaptureRoutes_(ctx).get("POST /api/auth/local/login");
    const res = MakeFakeRes_();
    await login({ headers: {} }, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.models_source, "local");
    assert.deepEqual(body.models.map((m) => m.id).sort(), ["gw-model-a", "gw-model-b"]);
    assert.equal(seen.url, "/v1/models");
    assert.equal(seen.headers.authorization, `Bearer ${FULL_TOKEN}`);
    assert.equal(seen.headers["x-api-key"], FULL_TOKEN);
    // provider 被刷新
    assert.deepEqual(ctx.providers[0].models.map((m) => m.id).sort(), ["gw-model-a", "gw-model-b"]);
    assert.equal(ctx.providers[0].base_url, gw.base_url);
  } finally {
    await gw.Close();
    home.Cleanup();
  }
});

test("POST /api/auth/local/login：网关 401 → ok:true + token_invalid + 回退模型", async () => {
  const home = MakeTempHome_();
  const gw = await StartHttpServer_((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "invalid key" }));
  });
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: gw.base_url, api_key: FULL_TOKEN, model: "fallback-model" });
    const ctx = MakeCtx_(home);
    const login = CaptureRoutes_(ctx).get("POST /api/auth/local/login");
    const res = MakeFakeRes_();
    await login({ headers: {} }, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.token_invalid, true);
    assert.equal(body.models_source, "local-config");
    assert.deepEqual(body.models.map((m) => m.id), ["fallback-model"]);
  } finally {
    await gw.Close();
    home.Cleanup();
  }
});

test("POST /api/auth/local/login：配置缺失 → 400 + 可读中文提示（不读取 Claude 配置）", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteSettings(CLAUDE_SAMPLE);
    const ctx = MakeCtx_(home, { with_service: false });
    const login = CaptureRoutes_(ctx).get("POST /api/auth/local/login");
    const res = MakeFakeRes_();
    await login({ headers: {} }, res);
    const body = res.json();
    assert.equal(res.status, 400);
    assert.equal(body.ok, false);
    assert.equal(body.mode, "local");
    assert.equal(body.code, "LOCAL_CONFIG_MISSING");
    assert.match(body.message, /本地配置文件/);
    assert.ok(!JSON.stringify(body).includes(FULL_TOKEN));
  } finally { home.Cleanup(); }
});

test("POST /api/config/import：从 Claude 配置导入一次 → 写入自有 config.json，Claude 文件字节不变", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteSettings(CLAUDE_SAMPLE);
    const before = readFileSync(home.settingsPath, "utf8");
    const ctx = MakeCtx_(home);
    const handler = CaptureRoutes_(ctx).get("POST /api/config/import");
    const res = await CallJsonRoute_(handler, { source: "claude" });
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.source, "claude");
    assert.equal(body.base_url, "http://127.0.0.1:1");
    assert.equal(body.key_alias, "sk-7…c14c");
    assert.equal(body.config_path, home.configPath);
    assert.equal(body.source_path, home.settingsPath);
    assert.ok(!JSON.stringify(body).includes(FULL_TOKEN));
    assert.ok(existsSync(home.configPath), "应写入自有 config.json");
    const written = JSON.parse(readFileSync(home.configPath, "utf8"));
    assert.equal(written.source, "claude");
    assert.equal(written.base_url, "http://127.0.0.1:1");
    assert.equal(written.api_key, FULL_TOKEN);
    assert.equal(written.model, "deepseek-v4-flash");
    assert.equal(readFileSync(home.settingsPath, "utf8"), before, "Claude 配置文件必须字节不变");
  } finally { home.Cleanup(); }
});

test("POST /api/config/import：从 Codex 配置导入（config.toml + auth.json 回退）", async () => {
  const home = MakeTempHome_();
  try {
    mkdirSync(home.codexHome, { recursive: true });
    writeFileSync(join(home.codexHome, "config.toml"), [
      'model_provider = "custom"',
      'model = "codex-model-x"',
      "",
      "[model_providers.custom]",
      'name = "Custom"',
      'base_url = "http://127.0.0.1:1"',
      'env_key = "CODEX_CUSTOM_UNSET_KEY"',
    ].join("\n"), "utf8");
    writeFileSync(join(home.codexHome, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-codex-abcdef123456" }), "utf8");
    const ctx = MakeCtx_(home);
    const handler = CaptureRoutes_(ctx).get("POST /api/config/import");
    const res = await CallJsonRoute_(handler, { source: "codex" });
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.source, "codex");
    assert.equal(body.base_url, "http://127.0.0.1:1");
    assert.equal(body.source_path, join(home.codexHome, "config.toml"));
    assert.match(body.key_alias, /…3456$/);
    assert.ok(!JSON.stringify(body).includes("sk-codex-abcdef123456"));
    const written = JSON.parse(readFileSync(home.configPath, "utf8"));
    assert.equal(written.source, "codex");
    assert.equal(written.api_key, "sk-codex-abcdef123456");
    assert.equal(written.model, "codex-model-x");
    assert.deepEqual(written.models, ["codex-model-x"]);
  } finally { home.Cleanup(); }
});

test("POST /api/config/import：Codex 配置缺失 → 400 + 中文提示 + 不写自有配置", async () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home);
    const handler = CaptureRoutes_(ctx).get("POST /api/config/import");
    const res = await CallJsonRoute_(handler, { source: "codex" });
    const body = res.json();
    assert.equal(res.status, 400);
    assert.equal(body.ok, false);
    assert.equal(body.code, "CODEX_CONFIG_MISSING");
    assert.match(body.message, /未找到 Codex 配置文件/);
    assert.equal(existsSync(home.configPath), false);
  } finally { home.Cleanup(); }
});

test("POST /api/config/import：未知来源 → 400 IMPORT_UNKNOWN_SOURCE", async () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home);
    const handler = CaptureRoutes_(ctx).get("POST /api/config/import");
    const res = await CallJsonRoute_(handler, { source: "other" });
    const body = res.json();
    assert.equal(res.status, 400);
    assert.equal(body.code, "IMPORT_UNKNOWN_SOURCE");
  } finally { home.Cleanup(); }
});

test("POST /api/config/save：手动填写 URL 与 API Key → 写入自有 config.json 并生效", async () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { with_service: false });
    const handler = CaptureRoutes_(ctx).get("POST /api/config/save");
    const res = await CallJsonRoute_(handler, {
      base_url: "http://127.0.0.1:1/",
      api_key: "sk-manual-xyz-987654",
      model: "manual-model",
    });
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.source, "manual");
    assert.equal(body.base_url, "http://127.0.0.1:1");
    assert.equal(body.config_path, home.configPath);
    assert.equal(body.key_alias, "sk-m…7654");
    assert.ok(!JSON.stringify(body).includes("sk-manual-xyz-987654"));
    const written = JSON.parse(readFileSync(home.configPath, "utf8"));
    assert.equal(written.source, "manual");
    assert.equal(written.base_url, "http://127.0.0.1:1");
    assert.equal(written.api_key, "sk-manual-xyz-987654");
    assert.equal(written.model, "manual-model");
    assert.equal(ctx.providers[0].base_url, "http://127.0.0.1:1");
    assert.equal(ctx.providers[0].auth_token, "sk-manual-xyz-987654");
    assert.deepEqual(ctx.providers[0].models.map((m) => m.id), ["manual-model"]);
  } finally {
    for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"]) delete process.env[k];
    home.Cleanup();
  }
});

test("POST /api/config/save：校验缺失字段 / 非法 URL / 沿用旧密钥", async () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { with_service: false });
    const handler = CaptureRoutes_(ctx).get("POST /api/config/save");

    const no_url = await CallJsonRoute_(handler, { base_url: "", api_key: "sk-a" });
    assert.equal(no_url.status, 400);
    assert.equal(no_url.json().code, "LOCAL_CONFIG_MISSING_BASE_URL");

    const no_key = await CallJsonRoute_(handler, { base_url: "http://127.0.0.1:1", api_key: "" });
    assert.equal(no_key.status, 400);
    assert.equal(no_key.json().code, "LOCAL_CONFIG_MISSING_API_KEY");

    const bad_url = await CallJsonRoute_(handler, { base_url: "ftp://bad.example.com", api_key: "sk-a" });
    assert.equal(bad_url.status, 400);
    assert.equal(bad_url.json().code, "LOCAL_CONFIG_INVALID");
    assert.equal(existsSync(home.configPath), false);

    home.WriteConfig({ version: 1, source: "manual", base_url: "http://127.0.0.1:1", api_key: "sk-keep-existing-0000", model: "old-model" });
    const keep = await CallJsonRoute_(handler, { base_url: "http://127.0.0.1:1", keep_existing_key: true, model: "new-model" });
    assert.equal(keep.status, 200);
    assert.equal(keep.json().ok, true);
    const written = JSON.parse(readFileSync(home.configPath, "utf8"));
    assert.equal(written.api_key, "sk-keep-existing-0000");
    assert.equal(written.model, "new-model");
  } finally {
    for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"]) delete process.env[k];
    home.Cleanup();
  }
});

test("POST /api/config/save & import：relay 模式拒绝写入", async () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { with_service: false });
    ctx.config.auth_mode = "relay";
    const routes = CaptureRoutes_(ctx);
    const save = await CallJsonRoute_(routes.get("POST /api/config/save"), { base_url: "http://127.0.0.1:1", api_key: "sk-a" });
    assert.equal(save.status, 400);
    assert.equal(save.json().code, "NOT_LOCAL_MODE");
    const imp = await CallJsonRoute_(routes.get("POST /api/config/import"), { source: "claude" });
    assert.equal(imp.status, 400);
    assert.equal(imp.json().code, "NOT_LOCAL_MODE");
  } finally { home.Cleanup(); }
});
