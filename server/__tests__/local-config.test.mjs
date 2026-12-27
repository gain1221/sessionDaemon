// sessionDae/server/__tests__/local-config.test.mjs
// 应用自有配置（~/.sessiondae/.sedae-config.yaml）：读写校验、YAML/JSON 兼容、迁移、Claude / Codex 导入解析、配置服务与 env 投影。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ResolveLocalConfigPath,
  LegacyLocalConfigPath,
  MigrateLegacyLocalConfigFile,
  ReadLocalConfig,
  WriteLocalConfig,
  NormalizeOwnConfig_,
  SynthesizeModelsFromOwnConfig_,
  ImportConfigFromClaude,
  ImportConfigFromCodex,
  ImportLocalConfigFrom,
  CreateLocalConfigService,
  ApplyLocalConfigToEnv,
  LOCAL_CONFIG_FILENAME,
  _Internal,
} from "../services/local-config.mjs";
import { MakeTempHome_ } from "./helpers.mjs";

test("ResolveLocalConfigPath：SESSIONDAE_CONFIG > data_dir/.sedae-config.yaml > ~/.sessiondae/.sedae-config.yaml", () => {
  assert.equal(
    ResolveLocalConfigPath({ home_dir: "C:/Users/me", env: {} }),
    resolve("C:/Users/me", ".sessiondae", ".sedae-config.yaml"),
  );
  assert.equal(LOCAL_CONFIG_FILENAME, ".sedae-config.yaml");
  assert.equal(
    ResolveLocalConfigPath({ home_dir: "C:/Users/me", env: { SESSIONDAE_WEB_DATA_DIR: "D:/data" } }),
    resolve("D:/data", ".sedae-config.yaml"),
  );
  assert.equal(
    ResolveLocalConfigPath({ home_dir: "C:/Users/me", env: { SESSIONDAE_CONFIG: "D:/my/custom.yaml" } }),
    resolve("D:/my/custom.yaml"),
  );
  assert.equal(
    ResolveLocalConfigPath({ home_dir: "C:/Users/me", env: { SESSIONDAE_CONFIG: "   " } }),
    resolve("C:/Users/me", ".sessiondae", ".sedae-config.yaml"),
  );
  assert.equal(LegacyLocalConfigPath({ app_root: "C:/app" }), resolve("C:/app/config.json"));
});

test("ReadLocalConfig：缺失 / 非法 JSON / 缺 base_url / 非法 base_url", () => {
  const home = MakeTempHome_();
  try {
    const missing = ReadLocalConfig(home.configPath);
    assert.equal(missing.ok, false);
    assert.equal(missing.error, "LOCAL_CONFIG_MISSING");
    assert.equal(missing.path, home.configPath);

    home.WriteConfigRaw("{ not json");
    assert.equal(ReadLocalConfig(home.configPath).error, "LOCAL_CONFIG_INVALID");

    home.WriteConfig({ version: 1, source: "manual" });
    assert.equal(ReadLocalConfig(home.configPath).error, "LOCAL_CONFIG_MISSING_BASE_URL");

    home.WriteConfig({ base_url: "ftp://example.com", api_key: "sk-a" });
    assert.equal(ReadLocalConfig(home.configPath).error, "LOCAL_CONFIG_INVALID");

    home.WriteConfig({ base_url: 123, api_key: "sk-a" });
    assert.equal(ReadLocalConfig(home.configPath).error, "LOCAL_CONFIG_MISSING_BASE_URL");

    home.WriteConfigRaw("[]");
    assert.equal(ReadLocalConfig(home.configPath).error, "LOCAL_CONFIG_INVALID");
  } finally { home.Cleanup(); }
});

test("ReadLocalConfig：合法配置归一化（去尾斜杠、模型去重、默认 source=manual）", () => {
  const home = MakeTempHome_();
  try {
    home.WriteConfig({
      base_url: "https://gw.example.com///",
      api_key: "  sk-key-123  ",
      model: "m-main",
      models: ["m-pro[1M]", "m-main", "m-pro[1M]", { id: "m-obj" }],
    });
    const snap = ReadLocalConfig(home.configPath);
    assert.equal(snap.ok, true);
    assert.equal(snap.version, 1);
    assert.equal(snap.source, "manual");
    assert.equal(snap.base_url, "https://gw.example.com");
    assert.equal(snap.api_key, "sk-key-123");
    assert.equal(snap.token, "sk-key-123");
    assert.equal(snap.auth_token, "sk-key-123");
    assert.equal(snap.has_token, true);
    assert.equal(snap.model, "m-main");
    assert.deepEqual(snap.model_envs, { ANTHROPIC_MODEL: "m-main" });
    assert.deepEqual(snap.models.map((m) => m.id), ["m-pro[1M]", "m-main", "m-obj"]);
    assert.equal(snap.models[0].display_name, "m-pro");
    assert.equal(snap.models[0].provider, "local");
  } finally { home.Cleanup(); }
});

test("SynthesizeModelsFromOwnConfig_ / NormalizeOwnConfig_ 边界", () => {
  assert.deepEqual(SynthesizeModelsFromOwnConfig_(null), []);
  assert.deepEqual(
    SynthesizeModelsFromOwnConfig_({ model: "a", models: ["b", "a", ""] }).map((m) => m.id),
    ["b", "a"],
  );
  const empty = NormalizeOwnConfig_({ base_url: "https://x.example.com" }, "p");
  assert.equal(empty.ok, true);
  assert.equal(empty.has_token, false);
  assert.equal(empty.models.length, 0);
});

test("WriteLocalConfig：原子写入、校验失败不落盘、回读一致", () => {
  const home = MakeTempHome_();
  try {
    const bad = WriteLocalConfig(home.configPath, { base_url: "not-a-url", api_key: "sk-a" });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, "LOCAL_CONFIG_INVALID");
    assert.equal(existsSync(home.configPath), false);

    const no_base = WriteLocalConfig(home.configPath, { base_url: "", api_key: "sk-a" });
    assert.equal(no_base.ok, false);
    assert.equal(no_base.code, "LOCAL_CONFIG_MISSING_BASE_URL");

    const ok = WriteLocalConfig(home.configPath, {
      source: "manual",
      base_url: "http://127.0.0.1:1/",
      api_key: "sk-write-123456",
      model: "m1",
      models: ["m1", "m2"],
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.snapshot.source, "manual");
    assert.equal(ok.snapshot.base_url, "http://127.0.0.1:1");
    const raw = JSON.parse(readFileSync(home.configPath, "utf8"));
    assert.equal(raw.version, 1);
    assert.equal(raw.api_key, "sk-write-123456");
    assert.equal(raw.source, "manual");
    assert.ok(typeof raw.updated_at === "string" && raw.updated_at.length > 0);
    assert.deepEqual(raw.models, ["m1", "m2"]);
  } finally { home.Cleanup(); }
});

test("WriteLocalConfig / ReadLocalConfig：.yaml 写 YAML，.json 保持 JSON 兼容，YAML 可读回", () => {
  const home = MakeTempHome_();
  try {
    const yaml_path = join(home.dir, ".sessiondae", ".sedae-config.yaml");
    const ok = WriteLocalConfig(yaml_path, {
      source: "claude",
      base_url: "https://yaml.example.com/anthropic/",
      api_key: "sk-yaml:key # with special chars",
      model: "deepseek-v4-flash[1M]",
      models: ["deepseek-v4-flash[1M]", "m-2"],
    });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const raw = readFileSync(yaml_path, "utf8");
    assert.match(raw, /^version: 1$/m);
    assert.match(raw, /^source: claude$/m);
    assert.match(raw, /^base_url: https:\/\/yaml\.example\.com\/anthropic$/m);
    assert.match(raw, /^models:$/m);
    assert.match(raw, /^ {2}- "deepseek-v4-flash\[1M\]"$/m);
    assert.doesNotMatch(raw, /^\s*\{/);
    const snap = ReadLocalConfig(yaml_path);
    assert.equal(snap.ok, true);
    assert.equal(snap.path, yaml_path);
    assert.equal(snap.source, "claude");
    assert.equal(snap.base_url, "https://yaml.example.com/anthropic");
    assert.equal(snap.api_key, "sk-yaml:key # with special chars");
    assert.equal(snap.model, "deepseek-v4-flash[1M]");
    assert.deepEqual(snap.models.map((m) => m.id), ["deepseek-v4-flash[1M]", "m-2"]);
    assert.ok(snap.mtime_ms > 0);

    // 手动编辑 YAML（含注释、引号、flow 数组、空行）也能读取
    writeFileSync(yaml_path, [
      "# 自有配置",
      "version: 1",
      "source: manual",
      "base_url: 'https://manual.example.com'",
      'api_key: "sk-abc"  # 行尾注释',
      "model: m1",
      "models: [m1, 'm2']",
    ].join("\n"), "utf8");
    const manual = ReadLocalConfig(yaml_path);
    assert.equal(manual.ok, true);
    assert.equal(manual.base_url, "https://manual.example.com");
    assert.equal(manual.api_key, "sk-abc");
    assert.deepEqual(manual.models.map((m) => m.id), ["m1", "m2"]);

    // .yaml 文件里放 JSON 内容也能读（YAML 超集）
    writeFileSync(yaml_path, JSON.stringify({ base_url: "https://json-in-yaml.example.com", api_key: "k" }), "utf8");
    assert.equal(ReadLocalConfig(yaml_path).ok, true);
    assert.equal(ReadLocalConfig(yaml_path).base_url, "https://json-in-yaml.example.com");

    // 非法 YAML 报 LOCAL_CONFIG_INVALID
    writeFileSync(yaml_path, "base_url: [unclosed\n  bad: : :", "utf8");
    assert.equal(ReadLocalConfig(yaml_path).error, "LOCAL_CONFIG_INVALID");
    writeFileSync(yaml_path, "# only comment\n", "utf8");
    assert.equal(ReadLocalConfig(yaml_path).error, "LOCAL_CONFIG_INVALID");
  } finally { home.Cleanup(); }
});

test("MigrateLegacyLocalConfigFile：旧 <app_root>/config.json → 新 YAML（目标存在/源缺失/源非法不覆盖）", () => {
  const home = MakeTempHome_();
  try {
    const dest = join(home.dir, ".sessiondae", ".sedae-config.yaml");
    const legacy = join(home.dir, "config.json");
    writeFileSync(legacy, JSON.stringify({
      version: 1, source: "manual", base_url: "https://legacy.example.com/", api_key: "sk-legacy-123", model: "m1", models: ["m1", "m2"],
    }), "utf8");
    const mig = MigrateLegacyLocalConfigFile({ file_path: dest, legacy_path: legacy });
    assert.equal(mig.migrated, true);
    assert.equal(mig.from, legacy);
    assert.equal(mig.to, dest);
    assert.equal(existsSync(dest), true);
    assert.equal(existsSync(legacy), true, "迁移不删除旧文件");
    const raw = readFileSync(dest, "utf8");
    assert.match(raw, /base_url: https:\/\/legacy\.example\.com/);
    const snap = ReadLocalConfig(dest);
    assert.equal(snap.ok, true);
    assert.equal(snap.source, "manual");
    assert.equal(snap.api_key, "sk-legacy-123");
    assert.deepEqual(snap.models.map((m) => m.id), ["m1", "m2"]);

    // 目标已存在：不覆盖
    const again = MigrateLegacyLocalConfigFile({ file_path: dest, legacy_path: legacy });
    assert.equal(again.migrated, false);
    assert.equal(again.reason, "dest_exists");

    // 源不存在
    const none = MigrateLegacyLocalConfigFile({ file_path: join(home.dir, "new", "x.yaml"), legacy_path: join(home.dir, "missing.json") });
    assert.equal(none.migrated, false);
    assert.equal(none.reason, "legacy_missing");

    // 源非法：不创建目标
    const bad_legacy = join(home.dir, "bad.json");
    writeFileSync(bad_legacy, "{ not json", "utf8");
    const bad_dest = join(home.dir, "new-bad", ".sedae-config.yaml");
    const bad = MigrateLegacyLocalConfigFile({ file_path: bad_dest, legacy_path: bad_legacy });
    assert.equal(bad.migrated, false);
    assert.equal(bad.reason, "legacy_invalid");
    assert.equal(existsSync(bad_dest), false);
  } finally { home.Cleanup(); }
});

test("ImportConfigFromClaude：只读导入，映射错误码", () => {
  const home = MakeTempHome_();
  try {
    const missing = ImportConfigFromClaude({ claude_settings_path: home.settingsPath });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, "CLAUDE_CONFIG_MISSING");
    assert.equal(missing.source_path, home.settingsPath);

    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "https://c.example.com/", ANTHROPIC_AUTH_TOKEN: "sk-c-12345678", ANTHROPIC_MODEL: "cm", ANTHROPIC_DEFAULT_OPUS_MODEL: "co[1M]" } });
    const ok = ImportConfigFromClaude({ claude_settings_path: home.settingsPath });
    assert.equal(ok.ok, true);
    assert.equal(ok.config.source, "claude");
    assert.equal(ok.config.base_url, "https://c.example.com");
    assert.equal(ok.config.api_key, "sk-c-12345678");
    assert.equal(ok.config.model, "cm");
    assert.deepEqual(ok.config.models, ["cm", "co[1M]"]);

    home.WriteSettings({ env: { ANTHROPIC_AUTH_TOKEN: "sk-c" } });
    assert.equal(ImportConfigFromClaude({ claude_settings_path: home.settingsPath }).code, "CLAUDE_CONFIG_MISSING_BASE_URL");

    mkdirSync(home.claudeDir, { recursive: true });
    writeFileSync(home.settingsPath, "{ broken", "utf8");
    assert.equal(ImportConfigFromClaude({ claude_settings_path: home.settingsPath }).code, "CLAUDE_CONFIG_INVALID");

    // 导入绝不修改 Claude 配置文件
    assert.equal(readFileSync(home.settingsPath, "utf8"), "{ broken");
  } finally { home.Cleanup(); }
});

test("ImportConfigFromCodex：解析 config.toml（provider / env_key / bearer / 注释 / 引号）与 auth.json", () => {
  const home = MakeTempHome_();
  try {
    mkdirSync(home.codexHome, { recursive: true });
    const tomlPath = join(home.codexHome, "config.toml");
    writeFileSync(tomlPath, [
      "# codex 配置",
      'model_provider = "my.gw"  # 行尾注释',
      'model = "gpt-5-codex"',
      'approval_policy = "on-request"',
      "",
      '[model_providers."my.gw"]',
      'name = "My GW"',
      'base_url = "https://codex.example.com/v1/"',
      'env_key = "MY_CODEX_KEY"',
      "",
      "[model_providers.other]",
      'base_url = "https://other.example.com"',
    ].join("\n"), "utf8");

    const fromEnv = ImportConfigFromCodex({ codex_home: home.codexHome, env: { MY_CODEX_KEY: "sk-from-env-00001111" } });
    assert.equal(fromEnv.ok, true);
    assert.equal(fromEnv.source_path, tomlPath);
    assert.equal(fromEnv.config.source, "codex");
    assert.equal(fromEnv.config.base_url, "https://codex.example.com/v1");
    assert.equal(fromEnv.config.api_key, "sk-from-env-00001111");
    assert.equal(fromEnv.config.model, "gpt-5-codex");
    assert.deepEqual(fromEnv.config.models, ["gpt-5-codex"]);

    // env_key 未设置 → 回退 auth.json
    writeFileSync(join(home.codexHome, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-auth-json-22223333" }), "utf8");
    const fromAuth = ImportConfigFromCodex({ codex_home: home.codexHome, env: {} });
    assert.equal(fromAuth.ok, true);
    assert.equal(fromAuth.config.api_key, "sk-auth-json-22223333");

    // experimental_bearer_token 优先于 auth.json
    writeFileSync(tomlPath, [
      'model_provider = "p"',
      "[model_providers.p]",
      'base_url = "https://bearer.example.com"',
      'experimental_bearer_token = "sk-bearer-44445555"',
    ].join("\n"), "utf8");
    const fromBearer = ImportConfigFromCodex({ codex_home: home.codexHome, env: {} });
    assert.equal(fromBearer.ok, true);
    assert.equal(fromBearer.config.api_key, "sk-bearer-44445555");
    assert.equal(fromBearer.config.base_url, "https://bearer.example.com");

    // 唯一 provider 未写 model_provider 时自动采用
    writeFileSync(tomlPath, [
      "[model_providers.only]",
      'base_url = "https://only.example.com"',
      'experimental_bearer_token = "sk-only-66667777"',
    ].join("\n"), "utf8");
    const single = ImportConfigFromCodex({ codex_home: home.codexHome, env: {} });
    assert.equal(single.ok, true);
    assert.equal(single.config.base_url, "https://only.example.com");
  } finally { home.Cleanup(); }
});

test("ImportConfigFromCodex：缺失 / 无 provider / 缺 base_url / 缺 API Key 的错误码", () => {
  const home = MakeTempHome_();
  try {
    assert.equal(ImportConfigFromCodex({ codex_home: home.codexHome, env: {} }).code, "CODEX_CONFIG_MISSING");

    mkdirSync(home.codexHome, { recursive: true });
    const tomlPath = join(home.codexHome, "config.toml");
    writeFileSync(tomlPath, 'model = "m"\n', "utf8");
    const noProvider = ImportConfigFromCodex({ codex_home: home.codexHome, env: {} });
    assert.equal(noProvider.ok, false);
    assert.equal(noProvider.code, "CODEX_CONFIG_MISSING_BASE_URL");

    writeFileSync(tomlPath, 'model_provider = "p"\n[model_providers.p]\nbase_url = "not a url"\n', "utf8");
    assert.equal(ImportConfigFromCodex({ codex_home: home.codexHome, env: {} }).code, "CODEX_CONFIG_MISSING_BASE_URL");

    writeFileSync(tomlPath, 'model_provider = "p"\n[model_providers.p]\nbase_url = "https://x.example.com"\n', "utf8");
    writeFileSync(join(home.codexHome, "auth.json"), "{}", "utf8");
    const noKey = ImportConfigFromCodex({ codex_home: home.codexHome, env: {} });
    assert.equal(noKey.ok, false);
    assert.equal(noKey.code, "CODEX_CONFIG_MISSING_API_KEY");
  } finally { home.Cleanup(); }
});

test("ImportLocalConfigFrom：未知来源返回 IMPORT_UNKNOWN_SOURCE", () => {
  const res = ImportLocalConfigFrom("nope", {});
  assert.equal(res.ok, false);
  assert.equal(res.code, "IMPORT_UNKNOWN_SOURCE");
});

test("CreateLocalConfigService：Refresh / ApplyEnv 清理旧受管键 / 文件删除后回到缺失态", () => {
  const home = MakeTempHome_();
  try {
    const env = { ANTHROPIC_MODEL: "preexisting" };
    const managed = new Set();
    const svc = CreateLocalConfigService({ home_dir: home.dir, file_path: home.configPath, env, watch: false, managed_keys: managed, log: { log() {}, warn() {} } });
    assert.equal(svc.FilePath(), home.configPath);
    assert.equal(svc.Snapshot().ok, false);
    assert.equal(svc.Refresh().ok, false);
    assert.equal(svc.LastError(), "LOCAL_CONFIG_MISSING");

    home.WriteConfig({ version: 1, source: "codex", base_url: "http://127.0.0.1:1", api_key: "sk-svc-1234", model: "svc-model" });
    const r1 = svc.Refresh();
    assert.equal(r1.ok, true);
    assert.equal(r1.changed, true);
    svc.ApplyEnv();
    assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:1");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "sk-svc-1234");
    assert.equal(env.ANTHROPIC_MODEL, "svc-model");
    assert.ok(managed.has("ANTHROPIC_MODEL"));

    // 同内容再次 Refresh → changed=false
    assert.equal(svc.Refresh().changed, false);

    // 改配置去掉 model → 旧模型键被清理
    home.WriteConfig({ version: 1, source: "manual", base_url: "http://127.0.0.1:1", api_key: "sk-svc-5678" });
    const r2 = svc.Refresh();
    assert.equal(r2.ok, true);
    assert.equal(r2.changed, true);
    svc.ApplyEnv();
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "sk-svc-5678");
    assert.equal("ANTHROPIC_MODEL" in env, false);

    // 文件损坏 → Snapshot 回到缺失/错误，不保留旧快照
    home.WriteConfigRaw("{ broken");
    const r3 = svc.Refresh();
    assert.equal(r3.ok, false);
    assert.equal(svc.Snapshot().ok, false);
    assert.equal(svc.Snapshot().error, "LOCAL_CONFIG_INVALID");
    assert.equal(ApplyLocalConfigToEnv(null, env, managed), managed);
  } finally { home.Cleanup(); }
});

test("ParseCodexToml_ / SnapshotFingerprint_ 内部辅助", () => {
  const parsed = _Internal.ParseCodexToml_(`
# comment
model_provider = "x" # trailing
[model_providers.x]
base_url = 'https://single-quote.example.com' # c
name = "值 # 不是注释"
`);
  assert.equal(parsed.top.model_provider, "x");
  assert.equal(parsed.providers.x.base_url, "https://single-quote.example.com");
  assert.equal(parsed.providers.x.name, "值 # 不是注释");
  assert.equal(_Internal.DisplayNameFor_("m[1M]"), "m");
  const fp = _Internal.SnapshotFingerprint_({ ok: true, base_url: "u", api_key: "k", models: [], model_envs: {}, source: "manual" });
  assert.ok(fp.includes("manual"));
  assert.equal(_Internal.SnapshotFingerprint_({ ok: false }), "");
});
