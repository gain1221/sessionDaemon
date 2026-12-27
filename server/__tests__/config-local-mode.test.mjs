// sessionDae/server/__tests__/config-local-mode.test.mjs
// config.mjs：auth_mode / local_config_path / codex_home / local_open / relay_disabled 统一判定。

import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { NormalizeAuthMode_, LoadConfig } from "../config.mjs";
import { MakeTempHome_ } from "./helpers.mjs";

const ENV_KEYS = [
  "SESSIONDAE_AUTH_MODE", "SESSIONDAE_LOCAL_OPEN", "SESSIONDAE_RELAY_DISABLE", "SESSIONDAE_RELAY_DISABLED",
  "SESSIONDAE_CLAUDE_SETTINGS", "SESSIONDAE_CONFIG", "SESSIONDAE_CODEX_HOME", "CODEX_HOME", "PORT",
  "SESSIONDAE_SKILLS_DIR", "SESSIONDAE_WEB_DATA_DIR",
];

function WithEnv_(patch, fn) {
  const prev = {};
  for (const k of ENV_KEYS) prev[k] = process.env[k];
  try {
    for (const k of ENV_KEYS) delete process.env[k];
    Object.assign(process.env, patch);
    return fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

const OPTS = { load_shell_env: false, load_settings: false };

test("NormalizeAuthMode_：默认 local，仅显式 relay 才为 relay", () => {
  assert.equal(NormalizeAuthMode_(undefined), "local");
  assert.equal(NormalizeAuthMode_(""), "local");
  assert.equal(NormalizeAuthMode_("LOCAL"), "local");
  assert.equal(NormalizeAuthMode_("relay"), "relay");
  assert.equal(NormalizeAuthMode_(" Relay "), "relay");
  assert.equal(NormalizeAuthMode_("other"), "local");
});

test("LoadConfig 默认值：local 模式、relay 关闭、local_open 开启", () => {
  const home = MakeTempHome_();
  try {
    WithEnv_({}, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.auth_mode, "local");
      assert.equal(config.relay_disabled, true);
      assert.equal(config.local_open, true);
      // 自有配置默认在 ~/.sessiondae/.sedae-config.yaml；Claude settings 仅作为导入来源路径保留
      assert.equal(config.local_config_path, resolve(home.dir, ".sessiondae", ".sedae-config.yaml"));
      assert.ok(config.local_config_path.endsWith(".sedae-config.yaml"));
      assert.equal(config.local_claude_settings_path, home.settingsPath);
      assert.equal(config.codex_home, join(home.dir, ".codex"));
    });
  } finally { home.Cleanup(); }
});

test("LoadConfig 覆盖：显式 relay 模式下 relay_disabled 跟随环境开关", () => {
  const home = MakeTempHome_();
  try {
    WithEnv_({ SESSIONDAE_AUTH_MODE: "relay" }, () => {
      assert.equal(LoadConfig(home.dir, OPTS).relay_disabled, false);
    });
    WithEnv_({ SESSIONDAE_AUTH_MODE: "relay", SESSIONDAE_RELAY_DISABLE: "1" }, () => {
      assert.equal(LoadConfig(home.dir, OPTS).relay_disabled, true);
    });
    WithEnv_({ SESSIONDAE_AUTH_MODE: "relay", SESSIONDAE_RELAY_DISABLED: "1" }, () => {
      assert.equal(LoadConfig(home.dir, OPTS).relay_disabled, true);
    });
    // local 模式忽略上述开关（始终关闭 relay）
    WithEnv_({ SESSIONDAE_AUTH_MODE: "local", SESSIONDAE_RELAY_DISABLE: "0" }, () => {
      assert.equal(LoadConfig(home.dir, OPTS).relay_disabled, true);
    });
  } finally { home.Cleanup(); }
});

test("LoadConfig 覆盖：SESSIONDAE_CONFIG、SESSIONDAE_CODEX_HOME / CODEX_HOME", () => {
  const home = MakeTempHome_();
  try {
    WithEnv_({ SESSIONDAE_CONFIG: "C:/custom/config.json", SESSIONDAE_CODEX_HOME: "C:/codex-a", CODEX_HOME: "C:/codex-b" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.local_config_path, resolve("C:/custom/config.json"));
      assert.equal(config.codex_home, "C:/codex-a");
    });
    WithEnv_({ CODEX_HOME: "C:/codex-b" }, () => {
      assert.equal(LoadConfig(home.dir, OPTS).codex_home, "C:/codex-b");
    });
  } finally { home.Cleanup(); }
});

test("LoadConfig 覆盖：SESSIONDAE_LOCAL_OPEN=0、SESSIONDAE_CLAUDE_SETTINGS、PORT", () => {
  const home = MakeTempHome_();
  try {
    WithEnv_({ SESSIONDAE_LOCAL_OPEN: "0", SESSIONDAE_CLAUDE_SETTINGS: "C:/custom/settings.json", PORT: "3456" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.local_open, false);
      assert.equal(config.local_claude_settings_path, "C:/custom/settings.json");
      assert.equal(config.port, 3456);
    });
  } finally { home.Cleanup(); }
});

test("LoadConfig 技能目录：默认 <data_dir>/skills，SESSIONDAE_SKILLS_DIR 覆盖，不指向 ~/.claude/skills", () => {
  const home = MakeTempHome_();
  try {
    WithEnv_({}, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.skills_dir, resolve(home.dir, ".sessionDae", "skills"));
      assert.notEqual(resolve(config.skills_dir), resolve(home.dir, ".claude", "skills"));
    });
    WithEnv_({ SESSIONDAE_SKILLS_DIR: "C:/custom/skills-x" }, () => {
      assert.equal(LoadConfig(home.dir, OPTS).skills_dir, resolve("C:/custom/skills-x"));
    });
    WithEnv_({ SESSIONDAE_WEB_DATA_DIR: "C:/custom/data-dir" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.skills_dir, resolve("C:/custom/data-dir", "skills"));
      assert.equal(config.local_config_path, resolve("C:/custom/data-dir", ".sedae-config.yaml"));
    });
  } finally { home.Cleanup(); }
});
