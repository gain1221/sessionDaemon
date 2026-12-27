// sessionDae/server/__tests__/local-claude-config.test.mjs
// 本地 Claude 配置：读取 / 归一化 / 模型合成 / 环境投影 / 请求头 / 脱敏 / 热更新。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ReadLocalClaudeConfig,
  CreateLocalClaudeConfigService,
  ApplyLocalConfigToEnv,
  BuildAuthHeaders_,
  MaskKey_,
  SynthesizeModelsFromConfig_,
  ResolveClaudeSettingsPath,
  LOCAL_CONFIG_MISSING,
  LOCAL_CONFIG_INVALID,
  LOCAL_CONFIG_MISSING_BASE_URL,
  MANAGED_ENV_KEYS,
} from "../services/local-claude-config.mjs";
import { MakeTempHome_, WaitFor_, Sleep_ } from "./helpers.mjs";

const SAMPLE = {
  env: {
    ANTHROPIC_AUTH_TOKEN: "sk-test-token-1234567890",
    ANTHROPIC_BASE_URL: "https://api.example.com/anthropic///",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    ANTHROPIC_DEFAULT_FABLE_MODEL: "deepseek-v4-flash",
    ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: "deepseek-v4-flash",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-v4-pro[1M]",
    ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: "deepseek-v4-pro",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek-v4-flash[1M]",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-v4-flash",
  },
  model: "sonnet",
};

test("读取正常配置：base_url 去尾斜杠、凭据分离、模型字段与模型合成", () => {
  const home = MakeTempHome_();
  try {
    home.WriteSettings(SAMPLE);
    const snap = ReadLocalClaudeConfig(home.settingsPath);
    assert.equal(snap.ok, true);
    assert.equal(snap.base_url, "https://api.example.com/anthropic");
    assert.equal(snap.auth_token, "sk-test-token-1234567890");
    assert.equal(snap.api_key, "");
    assert.equal(snap.token, "sk-test-token-1234567890");
    assert.equal(snap.has_token, true);
    assert.equal(snap.model, "deepseek-v4-flash");
    assert.equal(snap.model_defaults.opus, "deepseek-v4-pro[1M]");
    assert.equal(snap.model_envs.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME, "deepseek-v4-pro");
    // 去重保序：flash, pro[1M], flash[1M]
    assert.deepEqual(snap.models.map((m) => m.id), ["deepseek-v4-flash", "deepseek-v4-pro[1M]", "deepseek-v4-flash[1M]"]);
    assert.equal(snap.models[1].display_name, "deepseek-v4-pro");
    assert.equal(snap.models[2].display_name, "deepseek-v4-flash");
    assert.equal(snap.models[0].provider, "local");
  } finally { home.Cleanup(); }
});

test("仅 ANTHROPIC_API_KEY：作为凭据使用", () => {
  const home = MakeTempHome_();
  try {
    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "ak-only" } });
    const snap = ReadLocalClaudeConfig(home.settingsPath);
    assert.equal(snap.ok, true);
    assert.equal(snap.auth_token, "");
    assert.equal(snap.api_key, "ak-only");
    assert.equal(snap.token, "ak-only");
    assert.deepEqual(snap.models, []);
  } finally { home.Cleanup(); }
});

test("错误码：缺失 / 非法 JSON / 缺 base URL", () => {
  const home = MakeTempHome_();
  try {
    const missing = ReadLocalClaudeConfig(home.settingsPath);
    assert.equal(missing.ok, false);
    assert.equal(missing.error, LOCAL_CONFIG_MISSING);

    mkdirSync(home.claudeDir, { recursive: true });
    writeFileSync(home.settingsPath, "{ not json", "utf8");
    const invalid = ReadLocalClaudeConfig(home.settingsPath);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error, LOCAL_CONFIG_INVALID);

    home.WriteSettings({ env: { ANTHROPIC_AUTH_TOKEN: "x" } });
    const noBase = ReadLocalClaudeConfig(home.settingsPath);
    assert.equal(noBase.ok, false);
    assert.equal(noBase.error, LOCAL_CONFIG_MISSING_BASE_URL);
  } finally { home.Cleanup(); }
});

test("顶层 model 仅在 env 无模型字段时作为兜底", () => {
  const snap = SynthesizeModelsFromConfig_({ model: "sonnet", env: {} });
  assert.deepEqual(snap.map((m) => m.id), ["sonnet"]);
  const withEnv = SynthesizeModelsFromConfig_({ model: "sonnet", env: { ANTHROPIC_MODEL: "m1" } });
  assert.deepEqual(withEnv.map((m) => m.id), ["m1"]);
});

test("ResolveClaudeSettingsPath：显式覆盖 > 环境变量 > 默认", () => {
  const home = MakeTempHome_();
  try {
    assert.equal(ResolveClaudeSettingsPath(home.dir), join(home.dir, ".claude", "settings.json"));
    assert.equal(ResolveClaudeSettingsPath(home.dir, "C:/x/custom.json"), "C:/x/custom.json");
  } finally { home.Cleanup(); }
});

test("ApplyLocalConfigToEnv：写入受管键并在配置消失时清理旧键", () => {
  const home = MakeTempHome_();
  try {
    home.WriteSettings(SAMPLE);
    const snap = ReadLocalClaudeConfig(home.settingsPath);
    const env = {};
    const managed = ApplyLocalConfigToEnv(snap, env, new Set());
    assert.equal(env.ANTHROPIC_BASE_URL, "https://api.example.com/anthropic");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "sk-test-token-1234567890");
    assert.equal(env.ANTHROPIC_MODEL, "deepseek-v4-flash");
    assert.equal(env.ANTHROPIC_DEFAULT_OPUS_MODEL, "deepseek-v4-pro[1M]");
    assert.ok(managed.has("ANTHROPIC_BASE_URL"));
    assert.ok(managed.has("ANTHROPIC_DEFAULT_OPUS_MODEL_NAME"));

    // 配置里移除 opus 字段与 token → 受管旧键应被删除
    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "http://other", ANTHROPIC_MODEL: "m2" } });
    const snap2 = ReadLocalClaudeConfig(home.settingsPath);
    ApplyLocalConfigToEnv(snap2, env, managed);
    assert.equal(env.ANTHROPIC_BASE_URL, "http://other");
    assert.equal(env.ANTHROPIC_MODEL, "m2");
    assert.equal("ANTHROPIC_DEFAULT_OPUS_MODEL" in env, false);
    assert.equal("ANTHROPIC_AUTH_TOKEN" in env, false);
    // 非受管键不受影响
    env.UNRELATED = "keep";
    ApplyLocalConfigToEnv(snap2, env, managed);
    assert.equal(env.UNRELATED, "keep");
    // 只触碰受管键集合内的键
    assert.ok(MANAGED_ENV_KEYS.includes("ANTHROPIC_BASE_URL"));
  } finally { home.Cleanup(); }
});

test("BuildAuthHeaders_：有哪个发哪个（Bearer 来自 auth_token，x-api-key 回落到 auth_token）", () => {
  assert.deepEqual(BuildAuthHeaders_({ auth_token: "t", api_key: "" }), { Authorization: "Bearer t", "x-api-key": "t" });
  assert.deepEqual(BuildAuthHeaders_({ auth_token: "", api_key: "k" }), { "x-api-key": "k" });
  assert.deepEqual(BuildAuthHeaders_({ auth_token: "t", api_key: "k" }), { Authorization: "Bearer t", "x-api-key": "k" });
  assert.deepEqual(BuildAuthHeaders_({ auth_token: "", api_key: "" }), {});
});

test("MaskKey_：脱敏只保留首尾", () => {
  assert.equal(MaskKey_("sk-7ab098d016d1423c822e200a0972c14c"), "sk-7…c14c");
  assert.equal(MaskKey_("short"), "…rt");
  assert.equal(MaskKey_(""), "");
});

test("热更新：写入触发 onChange，内容不变不触发，半写入无效 JSON 被忽略", async () => {
  const home = MakeTempHome_();
  home.WriteSettings(SAMPLE);
  const env = {};
  const logs = [];
  const svc = CreateLocalClaudeConfigService({
    home_dir: home.dir,
    env,
    log: { log: (m) => logs.push(["log", m]), warn: (m) => logs.push(["warn", m]) },
  });
  const events = [];
  svc.Subscribe((snap) => events.push(snap));
  const first = svc.Refresh();
  assert.equal(first.ok, true);
  svc.ApplyEnv();
  svc.Start();
  try {
    await Sleep_(300);
    // 1) 内容相同的重写不应触发 onChange
    home.WriteSettings(SAMPLE);
    await Sleep_(900);
    assert.equal(events.length, 0);

    // 2) 半写入：先写坏 JSON，再写有效新内容（中间那次无效读取必须被忽略、保留旧快照）
    writeFileSync(home.settingsPath, "{ broken", "utf8");
    await WaitFor_(() => svc.LastError() === LOCAL_CONFIG_INVALID);
    assert.equal(svc.Snapshot().base_url, "https://api.example.com/anthropic"); // 旧快照仍在
    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "https://new.example.com", ANTHROPIC_AUTH_TOKEN: "new-token", ANTHROPIC_MODEL: "new-model" } });
    await WaitFor_(() => events.length >= 1);
    assert.equal(events[0].base_url, "https://new.example.com");
    assert.equal(env.ANTHROPIC_BASE_URL, "https://new.example.com");
    assert.equal(env.ANTHROPIC_MODEL, "new-model");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "new-token");
    assert.equal(svc.LastError(), null);

    // 3) 原子替换（tmp + rename）也要触发
    const tmp = join(home.claudeDir, "settings.json.tmp");
    writeFileSync(tmp, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://renamed.example.com", ANTHROPIC_MODEL: "m3" } }), "utf8");
    rmSync(home.settingsPath, { force: true });
    renameSync(tmp, home.settingsPath);
    await WaitFor_(() => events.length >= 2);
    assert.equal(events[1].base_url, "https://renamed.example.com");
    assert.equal(env.ANTHROPIC_BASE_URL, "https://renamed.example.com");
  } finally {
    svc.Stop();
    home.Cleanup();
  }
});

test("热更新：文件被删除时保留旧快照并报告错误，恢复后重新生效", async () => {
  const home = MakeTempHome_();
  home.WriteSettings(SAMPLE);
  const env = {};
  const svc = CreateLocalClaudeConfigService({ home_dir: home.dir, env, log: { log() {}, warn() {} } });
  svc.Refresh();
  svc.ApplyEnv();
  svc.Start();
  const events = [];
  svc.Subscribe((s) => events.push(s));
  try {
    await Sleep_(300);
    rmSync(home.settingsPath, { force: true });
    await WaitFor_(() => svc.LastError() === LOCAL_CONFIG_MISSING);
    assert.equal(svc.Snapshot().base_url, "https://api.example.com/anthropic");
    assert.equal(env.ANTHROPIC_BASE_URL, "https://api.example.com/anthropic");
    // 重新出现 → 重新加载并广播
    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "https://back.example.com", ANTHROPIC_MODEL: "m4" } });
    await WaitFor_(() => events.length >= 1);
    assert.equal(events[0].base_url, "https://back.example.com");
  } finally {
    svc.Stop();
    home.Cleanup();
  }
});
