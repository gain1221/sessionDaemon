// sessionDae/server/__tests__/standby-cli-path.test.mjs
// 「智能伙伴无头进程使用哪个 CLI」的解析与选择：
//   - config.mjs DetectClaudeCodeCli_（本机真实 claude CLI 的发现）
//   - config.mjs LoadConfig 的 standby_cli_path 解析（显式 env → 自动发现 → 主 CLI）
//   - standby-loader.mjs PickStandbyCliPath_（standby 侧优先用 standby_cli_path）
//   - standby-mcp.mjs 能被 node 直接执行（shebang 必须在第 1 行，回归守卫）

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DetectClaudeCodeCli_, LoadConfig } from "../config.mjs";
import { PickStandbyCliPath_ } from "../services/standby-loader.mjs";
import { MakeTempHome_ } from "./helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(HERE, "..");
const OPTS = { load_shell_env: false, load_settings: false };

const ENV_KEYS = [
  "SESSIONDAE_AUTH_MODE", "SESSIONDAE_CLI_PATH", "SESSIONDAE_STANDBY_CLI_PATH",
  "SESSIONDAE_CLAUDE_SETTINGS", "SESSIONDAE_LOCAL_OPEN", "PORT", "PATH", "SESSIONDAE_USE_MOCK_CLI",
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

/** 造一个假的 PATH 目录，里面按当前平台放一个假的 claude CLI，返回其完整路径。 */
function MakeFakeClaudeDir_() {
  const dir = mkdtempSync(join(tmpdir(), "sessionDae-fake-claude-"));
  let claude;
  if (process.platform === "win32") {
    const bin = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin");
    mkdirSync(bin, { recursive: true });
    claude = join(bin, "claude.exe");
  } else {
    claude = join(dir, "claude");
  }
  writeFileSync(claude, "");
  return { dir, claude, Cleanup() { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ } } };
}

test("DetectClaudeCodeCli_：Windows 优先 npm 包里的 claude.exe，其次 claude.cmd", () => {
  const pkg_exe = "D:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
  const cmd = "D:\\npm\\claude.cmd";
  // 只有 .cmd 存在时退回 .cmd
  assert.equal(DetectClaudeCodeCli_({ PATH: "C:\\empty;D:\\npm" }, "win32", (p) => p === cmd), cmd);
  // 真实 exe 存在时优先它（跳过 .cmd 包装）
  assert.equal(DetectClaudeCodeCli_({ PATH: "D:\\npm" }, "win32", (p) => p === cmd || p === pkg_exe), pkg_exe);
  // 直接放在 PATH 目录里的 claude.exe 次之
  assert.equal(DetectClaudeCodeCli_({ PATH: "D:\\bin" }, "win32", (p) => p === "D:\\bin\\claude.exe" || p === "D:\\bin\\claude.cmd"), "D:\\bin\\claude.exe");
});

test("DetectClaudeCodeCli_：POSIX 在 PATH 目录里找 claude；找不到返回空串", () => {
  assert.equal(DetectClaudeCodeCli_({ PATH: "/usr/local/bin:/opt/x" }, "linux", (p) => p === "/opt/x/claude"), "/opt/x/claude");
  assert.equal(DetectClaudeCodeCli_({ PATH: "" }, "linux", () => true), "");
  assert.equal(DetectClaudeCodeCli_({ PATH: "C:\\none" }, "win32", () => false), "");
  // 不传 env 时读 process.env（本机装了 claude 则为绝对路径，没装则为空串）
  const r = DetectClaudeCodeCli_();
  assert.equal(typeof r, "string");
});

test("PickStandbyCliPath_：优先 standby_cli_path，其次 cli_paths.sessionDae，否则 null", () => {
  assert.equal(PickStandbyCliPath_({ standby_cli_path: "C:/claude.exe", cli_paths: { sessionDae: "C:/mock.cmd" } }), "C:/claude.exe");
  assert.equal(PickStandbyCliPath_({ cli_paths: { sessionDae: "C:/mock.cmd" } }), "C:/mock.cmd");
  assert.equal(PickStandbyCliPath_({ standby_cli_path: "", cli_paths: { sessionDae: "C:/mock.cmd" } }), "C:/mock.cmd");
  assert.equal(PickStandbyCliPath_({}), null);
  assert.equal(PickStandbyCliPath_(null), null);
});

test("LoadConfig：主 CLI 是项目自有 CLI 时，智能伙伴无头进程直接使用项目自有 CLI（已实现无头协议）", () => {
  const home = MakeTempHome_();
  const fake = MakeFakeClaudeDir_();
  try {
    WithEnv_({ PATH: fake.dir }, () => {
      const config = LoadConfig(home.dir, OPTS);
      // 主 CLI 现在是项目自有 CLI（sessionDae CLI）
      assert.match(config.cli_path, /cli[\\/]sessiondae(\.cmd)?$/);
      // 自有 CLI 已实现无头协议，不再依赖官方 claude CLI
      assert.equal(config.standby_cli_path, config.cli_path);
      assert.notEqual(config.standby_cli_path, fake.claude);
    });
  } finally { fake.Cleanup(); home.Cleanup(); }
});

test("LoadConfig：找不到真实 claude CLI 时 standby_cli_path 回落到主 CLI", () => {
  const home = MakeTempHome_();
  const empty = mkdtempSync(join(tmpdir(), "sessionDae-empty-path-"));
  try {
    WithEnv_({ PATH: empty }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.standby_cli_path, config.cli_path);
    });
  } finally { try { rmSync(empty, { recursive: true, force: true }); } catch { /* best-effort */ } home.Cleanup(); }
});

test("LoadConfig：SESSIONDAE_STANDBY_CLI_PATH 显式指定优先于自动发现", () => {
  const home = MakeTempHome_();
  const fake = MakeFakeClaudeDir_();
  try {
    WithEnv_({ PATH: fake.dir, SESSIONDAE_STANDBY_CLI_PATH: "C:/custom/claude.exe" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.standby_cli_path, "C:/custom/claude.exe");
      assert.match(config.cli_path, /cli[\\/]sessiondae(\.cmd)?$/);
    });
  } finally { fake.Cleanup(); home.Cleanup(); }
});

test("LoadConfig：SESSIONDAE_USE_MOCK_CLI=1 可强制回退 mock-cli（仍为内置桥接）", () => {
  const home = MakeTempHome_();
  const fake = MakeFakeClaudeDir_();
  try {
    WithEnv_({ PATH: fake.dir, SESSIONDAE_USE_MOCK_CLI: "1" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.match(config.cli_path, /mock-cli\.(cmd|sh)$/);
      assert.equal(config.standby_cli_path, fake.claude);
    });
  } finally { fake.Cleanup(); home.Cleanup(); }
});

test("LoadConfig：mock-cli 且找不到官方 claude 时，standby 回落到项目自有 CLI（可跑无头协议）", () => {
  const home = MakeTempHome_();
  const empty = mkdtempSync(join(tmpdir(), "sessionDae-empty-path-"));
  try {
    WithEnv_({ PATH: empty, SESSIONDAE_USE_MOCK_CLI: "1" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.match(config.cli_path, /mock-cli\.(cmd|sh)$/);
      assert.match(config.standby_cli_path, /cli[\\/]sessiondae(\.cmd)?$/);
    });
  } finally { try { rmSync(empty, { recursive: true, force: true }); } catch { /* best-effort */ } home.Cleanup(); }
});

test("LoadConfig：relay 模式不自动发现；显式 SESSIONDAE_CLI_PATH 时也不替换", () => {
  const home = MakeTempHome_();
  const fake = MakeFakeClaudeDir_();
  try {
    WithEnv_({ PATH: fake.dir, SESSIONDAE_AUTH_MODE: "relay" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.standby_cli_path, config.cli_path);
    });
    WithEnv_({ PATH: fake.dir, SESSIONDAE_CLI_PATH: "C:/custom/sessionDae.exe" }, () => {
      const config = LoadConfig(home.dir, OPTS);
      assert.equal(config.cli_path, "C:/custom/sessionDae.exe");
      assert.equal(config.standby_cli_path, "C:/custom/sessionDae.exe");
    });
  } finally { fake.Cleanup(); home.Cleanup(); }
});

test("standby-mcp.mjs 可被 node 直接执行：shebang 在第 1 行，initialize 有应答", async () => {
  const shim = join(SERVER_DIR, "standby-mcp.mjs");
  const child = spawn(process.execPath, [shim], {
    env: { ...process.env, STANDBY_WAKE_TOKEN: "t", STANDBY_AGENT: "demo", STANDBY_WAKE_ID: "w", STANDBY_BASE_URL: "http://127.0.0.1:9" },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { err += d; });
  const answer = await new Promise((resolveAnswer) => {
    const timer = setTimeout(() => resolveAnswer(null), 5000);
    child.stdout.on("data", (d) => {
      out += d;
      for (const line of out.split(/\r?\n/)) {
        if (line.trim() === "") continue;
        try {
          const m = JSON.parse(line);
          if (m.id === 1) { clearTimeout(timer); resolveAnswer(m); }
        } catch { /* partial line */ }
      }
    });
    child.on("close", () => { clearTimeout(timer); resolveAnswer(null); });
    child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}\n');
  });
  try { child.stdin.end(); } catch { /* ignore */ }
  try { child.kill(); } catch { /* ignore */ }
  assert.ok(answer, `standby-mcp.mjs 没有应答 initialize；stderr=${err.slice(0, 400)}`);
  assert.equal(answer.result?.serverInfo?.name, "standby-tools");
  assert.equal(answer.result?.protocolVersion, "2025-06-18");
});
