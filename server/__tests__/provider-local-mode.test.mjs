// sessionDae/server/__tests__/provider-local-mode.test.mjs
// provider.mjs 本地模式：BuildProviderEnv / ResolveServerCredential_ /
// HandleRelayCanonModels / PreloadProviderModels 的分支与模型回退。
// 本地模式只读取应用自有 config.json，不读取 ~/.claude/settings.json。

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  BuildProviderEnv,
  ResolveServerCredential_,
  HandleRelayCanonModels,
  PreloadProviderModels,
  InitProviders,
} from "../services/provider.mjs";
import { MakeTempHome_, MakeFakeRes_, StartHttpServer_ } from "./helpers.mjs";

function MakeCtx_(home, overrides = {}) {
  const provider = { id: "vertex", name: "Vertex", base_url: "https://relay-fallback.example.com", auth_token: "", models: [], models_ts: 0 };
  return {
    config: {
      auth_mode: "local",
      effective_home: home.dir,
      app_root: home.dir,
      local_config_path: home.configPath,
      local_claude_settings_path: home.settingsPath,
      data_dir: join(home.dir, "data"),
      ...overrides,
    },
    providers: [provider],
    wss: { clients: new Set() },
  };
}

test("BuildProviderEnv：本地模式只看自有 config.json，注入网关/凭据/模型字段", () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig({
      version: 1,
      source: "manual",
      base_url: "https://local-gw.example.com/",
      api_key: "tok-abc",
      model: "m-main",
      models: ["m-main", "m-opus[1M]"],
    });
    const ctx = MakeCtx_(home);
    const env = BuildProviderEnv(ctx, ctx.providers[0]);
    assert.equal(env.ANTHROPIC_BASE_URL, "https://local-gw.example.com");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "tok-abc");
    assert.equal(env.ANTHROPIC_API_KEY, "tok-abc");
    assert.equal(env.ANTHROPIC_MODEL, "m-main");
    assert.equal(env.ANTHROPIC_DEFAULT_OPUS_MODEL, undefined);
  } finally { home.Cleanup(); }
});

test("BuildProviderEnv：本地配置无 token → sk-proxy 占位；配置缺失 → 回落旧分支（不读 Claude 配置）", () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: "http://127.0.0.1:9" });
    const ctx = MakeCtx_(home);
    const env = BuildProviderEnv(ctx, ctx.providers[0]);
    assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:9");
    assert.equal(env.ANTHROPIC_API_KEY, "sk-proxy");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);

    // 配置缺失但存在 Claude 配置 → 仍然回落 provider.base_url，绝不读取 Claude 配置
    const missing_home = MakeTempHome_();
    missing_home.WriteSettings({
      env: { ANTHROPIC_BASE_URL: "https://claude-should-be-ignored.example.com", ANTHROPIC_AUTH_TOKEN: "claude-token" },
    });
    const ctx2 = MakeCtx_(missing_home);
    const env2 = BuildProviderEnv(ctx2, ctx2.providers[0]);
    assert.equal(env2.ANTHROPIC_BASE_URL, "https://relay-fallback.example.com");
    assert.equal(env2.ANTHROPIC_API_KEY, "sk-proxy");
    assert.equal(env2.ANTHROPIC_AUTH_TOKEN, undefined);
    missing_home.Cleanup();
  } finally { home.Cleanup(); }
});

test("BuildProviderEnv：注入 SESSIONDAE_SKILLS_DIR（来自 config.skills_dir）", () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: "https://gw.example.com", api_key: "tok" });
    const ctx = MakeCtx_(home, { skills_dir: join(home.dir, "my-skills") });
    const env = BuildProviderEnv(ctx, ctx.providers[0]);
    assert.equal(env.SESSIONDAE_SKILLS_DIR, join(home.dir, "my-skills"));
    const ctx_none = MakeCtx_(home);
    assert.equal(BuildProviderEnv(ctx_none, ctx_none.providers[0]).SESSIONDAE_SKILLS_DIR, undefined);
  } finally { home.Cleanup(); }
});

test("BuildProviderEnv：relay 模式行为不变（无任何凭据 → provider.base_url + sk-proxy）", () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { auth_mode: "relay" });
    const env = BuildProviderEnv(ctx, ctx.providers[0]);
    assert.equal(env.ANTHROPIC_BASE_URL, "https://relay-fallback.example.com");
    assert.equal(env.ANTHROPIC_API_KEY, "sk-proxy");
  } finally { home.Cleanup(); }
});

test("ResolveServerCredential_：本地模式优先自有配置（即使无 token）", () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: "https://cred.example.com", api_key: "tok" });
    const ctx = MakeCtx_(home);
    const cred = ResolveServerCredential_(ctx, ctx.providers[0]);
    assert.equal(cred.source, "settings");
    assert.equal(cred.base_url, "https://cred.example.com");
    assert.equal(cred.auth_token, "tok");
    assert.equal(cred.api_key, "tok");

    home.WriteConfig({ version: 1, source: "manual", base_url: "https://noauth.example.com" });
    const cred2 = ResolveServerCredential_(ctx, ctx.providers[0]);
    assert.equal(cred2.source, "settings");
    assert.equal(cred2.base_url, "https://noauth.example.com");
    assert.equal(cred2.auth_token, "");
    assert.equal(cred2.api_key, "");
  } finally { home.Cleanup(); }
});

test("HandleRelayCanonModels：本地模式网关不可达 → 200 local-config 合成列表", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig({
      version: 1,
      source: "manual",
      base_url: "http://127.0.0.1:1",
      api_key: "tok",
      model: "deepseek-v4-flash",
      models: ["deepseek-v4-flash", "deepseek-v4-pro[1M]"],
    });
    const ctx = MakeCtx_(home);
    const res = MakeFakeRes_();
    await HandleRelayCanonModels(ctx, {}, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.source, "local-config");
    assert.deepEqual(body.models.map((m) => m.id), ["deepseek-v4-flash", "deepseek-v4-pro[1M]"]);
    assert.equal(body.models[1].display_name, "deepseek-v4-pro");
  } finally { home.Cleanup(); }
});

test("HandleRelayCanonModels：本地模式网关 200 → source local", async () => {
  const home = MakeTempHome_();
  const gw = await StartHttpServer_((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "gw-a", owned_by: "gw" }, { id: "gw-b" }] }));
  });
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: gw.base_url, api_key: "tok", model: "fallback" });
    const ctx = MakeCtx_(home);
    const res = MakeFakeRes_();
    await HandleRelayCanonModels(ctx, {}, res);
    const body = res.json();
    assert.equal(res.status, 200);
    assert.equal(body.source, "local");
    assert.deepEqual(body.models.map((m) => m.id).sort(), ["gw-a", "gw-b"]);
  } finally {
    await gw.Close();
    home.Cleanup();
  }
});

test("HandleRelayCanonModels：本地模式网关 401 → LOCAL_TOKEN_INVALID 且附带回退模型", async () => {
  const home = MakeTempHome_();
  const gw = await StartHttpServer_((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "bad key" }));
  });
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: gw.base_url, api_key: "tok", model: "fallback" });
    const ctx = MakeCtx_(home);
    const res = MakeFakeRes_();
    await HandleRelayCanonModels(ctx, {}, res);
    const body = res.json();
    assert.equal(res.status, 401);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "LOCAL_TOKEN_INVALID");
    assert.deepEqual(body.models.map((m) => m.id), ["fallback"]);
  } finally {
    await gw.Close();
    home.Cleanup();
  }
});

test("HandleRelayCanonModels：本地配置缺失 → 500 MODELS_UNAVAILABLE（不读 Claude 配置）", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "https://claude-ignored.example.com", ANTHROPIC_AUTH_TOKEN: "tok" } });
    const ctx = MakeCtx_(home);
    const res = MakeFakeRes_();
    await HandleRelayCanonModels(ctx, {}, res);
    const body = res.json();
    assert.equal(res.status, 500);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "MODELS_UNAVAILABLE");
    assert.match(body.error.message, /local config unavailable/);
    assert.ok(!/claude-ignored/.test(body.error.message));
  } finally { home.Cleanup(); }
});

test("PreloadProviderModels：本地模式不看 marker，网关不可达回退合成模型", async () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: "http://127.0.0.1:1", api_key: "tok", model: "m-a", models: ["m-a", "m-b"] });
    const ctx = MakeCtx_(home);
    await PreloadProviderModels(ctx, ctx.providers[0], 1);
    assert.deepEqual(ctx.providers[0].models.map((m) => m.id), ["m-a", "m-b"]);
    assert.ok(ctx.providers[0].models_ts > 0);
  } finally { home.Cleanup(); }
});

test("PreloadProviderModels：本地模式网关 200 → 使用网关模型", async () => {
  const home = MakeTempHome_();
  const gw = await StartHttpServer_((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "gw-x" }] }));
  });
  try {
    home.WriteConfig({ version: 1, source: "manual", base_url: gw.base_url, api_key: "tok", model: "fallback" });
    const ctx = MakeCtx_(home);
    await PreloadProviderModels(ctx, ctx.providers[0], 1);
    assert.deepEqual(ctx.providers[0].models.map((m) => m.id), ["gw-x"]);
  } finally {
    await gw.Close();
    home.Cleanup();
  }
});

test("InitProviders：缺 ANTHROPIC_BASE_URL 时的报错提示本地配置 .sedae-config.yaml", () => {
  const prev = process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_BASE_URL;
  try {
    assert.throws(() => InitProviders(), /\.sedae-config\.yaml/);
  } finally {
    if (prev !== undefined) process.env.ANTHROPIC_BASE_URL = prev;
  }
});
