// sessionDae/server/__tests__/startup-local-mode.test.mjs
// startup-roots.PrepareRuntimeBeforeStores：本地模式跳过 settings 迁移（只读）、
// 把本地配置投影到 process.env、并把受管键账本交给调用方。

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrepareRuntimeBeforeStores } from "../services/startup-roots.mjs";
import { MakeTempHome_ } from "./helpers.mjs";

const ENV_KEYS = [
  "SESSIONDAE_AUTH_MODE", "SESSIONDAE_CLAUDE_SETTINGS", "SESSIONDAE_WEB_DATA_DIR",
  "SESSIONDAE_CONFIG", "SESSIONDAE_CODEX_HOME", "CODEX_HOME",
  "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME", "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
];

function SnapEnv_() {
  const out = {};
  for (const k of ENV_KEYS) out[k] = process.env[k];
  return out;
}
function RestoreEnv_(prev) {
  for (const k of ENV_KEYS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
}
function ClearAnthropicEnv_() {
  for (const k of ENV_KEYS) {
    if (k.startsWith("ANTHROPIC_")) delete process.env[k];
  }
}

const FAKE_ADOPT = () => ({ legacy_projects_roots: [], legacy_data_dirs: [], legacy_teams_roots: [] });

test("本地模式：跳过 settings 迁移、只读自有 config.json、env 来自 config.json（忽略 Claude 配置）", async () => {
  const home = MakeTempHome_();
  const prev_env = SnapEnv_();
  try {
    // 环境里故意放一组旧值：本地模式应以自有 config.json 为准覆盖它们
    ClearAnthropicEnv_();
    process.env.ANTHROPIC_BASE_URL = "https://stale.example.com";
    process.env.ANTHROPIC_AUTH_TOKEN = "stale-token";
    process.env.ANTHROPIC_MODEL = "stale-model";
    process.env.SESSIONDAE_AUTH_MODE = "local";
    process.env.SESSIONDAE_WEB_DATA_DIR = home.dir + "/data";
    process.env.SESSIONDAE_CONFIG = home.configPath;
    // 同时写一份「诱饵」Claude 配置：本地模式绝不能读取它
    home.WriteSettings({
      env: {
        ANTHROPIC_BASE_URL: "https://claude-ignored.example.com/",
        ANTHROPIC_AUTH_TOKEN: "claude-token",
        ANTHROPIC_MODEL: "claude-model",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus[1M]",
      },
      model: "sonnet",
    });
    const before = readFileSync(home.settingsPath);
    const before_hash = createHash("sha256").update(before).digest("hex");
    home.WriteConfig({
      version: 1,
      source: "manual",
      base_url: "https://file.example.com/",
      api_key: "file-token",
      model: "file-model",
      models: ["file-model", "file-opus[1M]"],
    });

    let migrate_called = false;
    const { config } = await PrepareRuntimeBeforeStores({
      home_dir: home.dir,
      adopt: FAKE_ADOPT,
      migrate: async () => { migrate_called = true; return { ok: true, changed: [] }; },
    });

    assert.equal(migrate_called, false, "本地模式不得执行会写 settings.json 的启动迁移");
    const after_hash = createHash("sha256").update(readFileSync(home.settingsPath)).digest("hex");
    assert.equal(after_hash, before_hash, "settings.json 必须字节不变（只读）");

    assert.equal(config.auth_mode, "local");
    assert.equal(config.local_config_path, home.configPath);
    assert.equal(process.env.ANTHROPIC_BASE_URL, "https://file.example.com");
    assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, "file-token");
    assert.equal(process.env.ANTHROPIC_MODEL, "file-model");
    assert.equal(process.env.ANTHROPIC_DEFAULT_OPUS_MODEL, undefined, "不得从 Claude 配置带入 OPUS 模型");
    assert.ok(config.local_env_managed_keys instanceof Set);
    assert.ok(config.local_env_managed_keys.has("ANTHROPIC_BASE_URL"));
    assert.ok(config.local_env_managed_keys.has("ANTHROPIC_MODEL"));
    // 非受管键不在账本里
    assert.equal(config.local_env_managed_keys.has("SESSIONDAE_AUTH_MODE"), false);
  } finally {
    RestoreEnv_(prev_env);
    home.Cleanup();
  }
});

test("本地模式：自有配置缺失时启动不崩溃、给出兜底并告警（即使存在 Claude 配置）", async () => {
  const home = MakeTempHome_();
  const prev_env = SnapEnv_();
  try {
    process.env.SESSIONDAE_AUTH_MODE = "local";
    process.env.SESSIONDAE_WEB_DATA_DIR = home.dir + "/data";
    process.env.SESSIONDAE_CONFIG = home.configPath;
    ClearAnthropicEnv_();
    delete process.env.ANTHROPIC_BASE_URL;
    // 存在 Claude 配置，但没有自有 config.json
    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "https://claude-ignored.example.com", ANTHROPIC_AUTH_TOKEN: "claude-token" } });
    const warnings = [];
    const orig_warn = console.warn;
    console.warn = (...args) => { warnings.push(args.join(" ")); };
    try {
      const { config } = await PrepareRuntimeBeforeStores({
        home_dir: home.dir,
        adopt: FAKE_ADOPT,
        migrate: async () => { throw new Error("should not run"); },
      });
      assert.equal(config.auth_mode, "local");
      // EnsureAnthropicBaseUrlDefault_ 兜底：不是 api.anthropic.com，也不来自 Claude 配置
      assert.ok(typeof process.env.ANTHROPIC_BASE_URL === "string" && process.env.ANTHROPIC_BASE_URL.length > 0);
      assert.ok(!/api\.anthropic\.com/.test(process.env.ANTHROPIC_BASE_URL));
      assert.ok(!/claude-ignored/.test(process.env.ANTHROPIC_BASE_URL));
      assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, undefined);
      assert.ok(warnings.some((w) => w.includes("Local config unavailable")));
      assert.equal(config.local_env_managed_keys.size, 0);
    } finally {
      console.warn = orig_warn;
    }
  } finally {
    RestoreEnv_(prev_env);
    home.Cleanup();
  }
});

test("relay 模式：仍执行启动迁移", async () => {
  const home = MakeTempHome_();
  const prev_env = SnapEnv_();
  try {
    process.env.SESSIONDAE_AUTH_MODE = "relay";
    process.env.SESSIONDAE_WEB_DATA_DIR = home.dir + "/data";
    process.env.ANTHROPIC_BASE_URL = "https://relay.example.com";
    home.WriteSettings({ env: { ANTHROPIC_BASE_URL: "https://relay.example.com" } });
    let migrate_called = false;
    const { config } = await PrepareRuntimeBeforeStores({
      home_dir: home.dir,
      adopt: FAKE_ADOPT,
      migrate: async () => { migrate_called = true; return { ok: true, changed: [] }; },
    });
    assert.equal(migrate_called, true);
    assert.equal(config.auth_mode, "relay");
  } finally {
    RestoreEnv_(prev_env);
    home.Cleanup();
  }
});
