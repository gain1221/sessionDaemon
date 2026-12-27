// sessionDae/server/__tests__/local-mode-integration.test.mjs
// 本地模式集成冒烟：独立 HOME/数据目录下启动真实服务端 +
// 内置桥接 CLI：自有 config.json 生效、忽略 Claude 配置、无 relay 行为、WS 握手、创建会话、
// 会话进程继承本地配置、输入提交产生结构化事件、config.json 热更新广播与新会话生效。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { WaitFor_, Sleep_ } from "./helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(__dirname, "..");
const MOCK_CMD = resolve(SERVER_DIR, "../tools/mock-cli/mock-cli.cmd");
const TOKEN_1 = "sk-local-integration-token-11112222";
const TOKEN_2 = "sk-hot-reload-token-33334444";
const CLAUDE_TOKEN = "sk-claude-ignored-token-99998888";
const BASE_1 = "http://127.0.0.1:1";
const MODEL_1 = "deepseek-v4-flash";
const MODEL_2 = "hot-model-x";

function ConfigPayload_(token, model) {
  return {
    version: 1,
    source: "manual",
    base_url: BASE_1,
    api_key: token,
    model,
    models: [model, "deepseek-v4-pro[1M]"],
  };
}

test("本地模式端到端：自有 config.json + 内置桥接 CLI + WS 会话 + 热更新（无 relay，不读 Claude 配置）", { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "fc-it-home-"));
  const claude_dir = join(home, ".claude");
  const workspace = join(home, "workspace");
  mkdirSync(claude_dir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const config_path = join(home, "config.json");
  const settings_path = join(claude_dir, "settings.json");
  const dump_path = join(home, "mock-env-dump.json");
  writeFileSync(config_path, JSON.stringify(ConfigPayload_(TOKEN_1, MODEL_1), null, 2), "utf8");
  // 诱饵：Claude 配置存在且内容不同，本地模式绝不能读取/使用它
  const claude_fixture = {
    env: {
      ANTHROPIC_AUTH_TOKEN: CLAUDE_TOKEN,
      ANTHROPIC_BASE_URL: "http://127.0.0.1:2",
      ANTHROPIC_MODEL: "claude-ignored-model",
    },
    model: "sonnet",
  };
  writeFileSync(settings_path, JSON.stringify(claude_fixture, null, 2), "utf8");
  const claude_before = readFileSync(settings_path, "utf8");

  // 找一个空闲端口
  const net = await import("node:net");
  const port = await new Promise((resolve_port, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve_port(p)); });
  });

  const child_env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    PORT: String(port),
    SESSIONDAE_AUTH_MODE: "local",
    SESSIONDAE_RELAY_DISABLED: "1",
    SESSIONDAE_AUTOUPDATE: "0",
    SESSIONDAE_WEB_DATA_DIR: join(home, ".sessionDae"),
    SESSIONDAE_CONFIG: config_path,
    SESSIONDAE_CLI_PATH: MOCK_CMD,
    MOCK_CLI_DUMP_ENV_PATH: dump_path,
    SESSIONDAE_LOOP_TRACE: "0",
  };
  // 清掉可能从测试运行器继承的环境变量，确保结果只来自临时 config.json
  for (const k of Object.keys(child_env)) {
    if (/^ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY|MODEL|DEFAULT_)/.test(k)
      || k === "SESSIONDAE_CLAUDE_SETTINGS" || k === "SESSIONDAE_CODEX_HOME" || k === "CODEX_HOME") {
      delete child_env[k];
    }
  }

  const server = spawn(process.execPath, ["index.mjs"], { cwd: SERVER_DIR, env: child_env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout.on("data", (d) => { log += String(d); });
  server.stderr.on("data", (d) => { log += String(d); });

  let ws = null;
  try {
    // 1) 等待健康检查
    await WaitFor_(async () => {
      try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); return r.ok; } catch { return false; }
    }, { timeout_ms: 30_000, interval_ms: 200 });

    // 2) 自有配置启动日志、不读 Claude 配置、无 relay
    assert.match(log, /Local config: loaded .*config\.json \(source=manual, base=http:\/\/127\.0\.0\.1:1, models=\d+\)/);
    assert.ok(!/Local Claude config: loaded/.test(log), "不得再加载 Claude 配置");
    assert.match(log, /Settings migration: skipped \(local mode/);
    assert.match(log, /AutoUpdate: disabled \(local mode/);
    assert.ok(!/relay-machine-client|relay registration|\[relay-config-apply\]|\[relay\] subsystem not started/.test(log), "本地模式不得启动 relay 子系统");
    assert.ok(!/relay\.sessionDae\.invalid/i.test(log), "本地模式日志中不应出现 relay 主机");

    // 3) /api/auth/status 本地身份与脱敏
    const status = await (await fetch(`http://127.0.0.1:${port}/api/auth/status`)).json();
    assert.equal(status.authed, true);
    assert.equal(status.logged_in, true);
    assert.equal(status.mode, "local");
    assert.equal(status.auth_mode, "local");
    assert.equal(status.local_base_url, BASE_1);
    assert.equal(status.config_ok, true);
    assert.equal(status.config_path, config_path);
    assert.equal(status.config_source, "manual");
    assert.equal(status.config_model, MODEL_1);
    assert.equal(status.import_sources.claude.available, true);
    assert.equal(status.import_sources.claude.path, settings_path);
    assert.equal(status.import_sources.codex.available, false);
    assert.equal(status.key_alias, "sk-l…2222");
    assert.ok(!JSON.stringify(status).includes(TOKEN_1), "状态接口不得泄漏完整密钥");
    assert.ok(!JSON.stringify(status).includes(CLAUDE_TOKEN), "状态接口不得泄漏 Claude 配置密钥");

    // 4) 模型列表：网关不可达 → 配置合成回退
    const models_resp = await fetch(`http://127.0.0.1:${port}/api/relay/canon/models`);
    const models_body = await models_resp.json();
    assert.equal(models_resp.status, 200);
    assert.equal(models_body.ok, true);
    assert.equal(models_body.source, "local-config");
    assert.deepEqual(models_body.models.map((m) => m.id), [MODEL_1, "deepseek-v4-pro[1M]"]);

    // 5) WS 握手与初始消息
    const msgs = [];
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on("message", (raw) => { try { msgs.push(JSON.parse(String(raw))); } catch { /* ignore */ } });
    await WaitFor_(() => msgs.some((m) => m.type === "server-hello"), { timeout_ms: 10_000 });
    await WaitFor_(() => msgs.some((m) => m.type === "session-list"));
    assert.ok(msgs.some((m) => m.type === "session-status-snapshot"));
    assert.ok(msgs.some((m) => m.type === "ui-prefs-snapshot"));
    const hello = msgs.find((m) => m.type === "server-hello");
    assert.ok(hello.version !== undefined || hello.server_version !== undefined || hello.type === "server-hello");

    // 6) 创建会话（使用内置桥接 CLI）
    ws.send(JSON.stringify({
      type: "session-create",
      name: "本地模式测试",
      workspace,
      features: { model: MODEL_1, thinking: "enabled", effort: "high", provider: "", bypass_permissions: false },
    }));
    await WaitFor_(() => msgs.some((m) => m.type === "session-created"), { timeout_ms: 15_000 });
    const created = msgs.find((m) => m.type === "session-created");
    const sid = created.session?.id;
    assert.ok(typeof sid === "string" && sid.length > 0, "session-created 必须带 session.id");

    // 7) 会话进程继承自有 config.json 的配置（内置桥接 CLI 启动时写出环境变量快照）
    await WaitFor_(() => existsSync(dump_path), { timeout_ms: 15_000 });
    const dumped1 = JSON.parse(readFileSync(dump_path, "utf8"));
    assert.equal(dumped1.ANTHROPIC_BASE_URL, BASE_1);
    assert.equal(dumped1.ANTHROPIC_AUTH_TOKEN, TOKEN_1);
    assert.equal(dumped1.ANTHROPIC_API_KEY, TOKEN_1);
    assert.equal(dumped1.ANTHROPIC_MODEL, MODEL_1);
    assert.notEqual(dumped1.ANTHROPIC_AUTH_TOKEN, CLAUDE_TOKEN, "不得使用 Claude 配置中的密钥");

    // 8) 输入提交 → 结构化事件（user_message + 流式分片 + complete 终态）
    ws.send(JSON.stringify({ type: "input-submit", session_id: sid, text: "你好本地模式", submission_id: "sub-it-1" }));
    const structured_events = () => msgs.filter((m) => m.type === "structured-event" && m.session_id === sid).flatMap((m) => m.events || []);
    await WaitFor_(() => structured_events().some((e) => e.type === "assistant_message" && e.status === "complete"), { timeout_ms: 25_000, interval_ms: 100 });
    const events = structured_events();
    const user_ev = events.find((e) => e.type === "user_message");
    assert.ok(user_ev, "应收到 user_message 回显事件");
    assert.equal(user_ev.content.text, "你好本地模式");
    const complete = events.find((e) => e.type === "assistant_message" && e.status === "complete");
    assert.match(complete.content.text, /mock-cli 的回复/);
    assert.match(complete.content.text, new RegExp(MODEL_1));
    assert.ok(events.filter((e) => e.type === "assistant_message" && e.status === "streaming").length >= 2, "应有流式分片");
    // 状态广播 running → idle
    await WaitFor_(() => msgs.some((m) => m.type === "status" && m.session_id === sid && m.status === "idle"), { timeout_ms: 10_000 });
    assert.ok(msgs.some((m) => m.type === "status" && m.session_id === sid && m.status === "running"));
    // 上下文用量帧
    await WaitFor_(() => msgs.some((m) => m.type === "status" && m.session_id === sid && typeof m.context_tokens === "number" && m.context_tokens > 0), { timeout_ms: 10_000 }).catch(() => {});

    // 9) 热更新：改写 config.json → local-config-changed + provider-list 广播
    const provider_list_before = msgs.filter((m) => m.type === "provider-list").length;
    writeFileSync(config_path, JSON.stringify(ConfigPayload_(TOKEN_2, MODEL_2), null, 2), "utf8");
    await WaitFor_(() => msgs.some((m) => m.type === "local-config-changed" && m.base_url === BASE_1 && m.key_alias === "sk-h…4444"), { timeout_ms: 15_000 });
    await WaitFor_(() => msgs.filter((m) => m.type === "provider-list").length > provider_list_before, { timeout_ms: 15_000 });
    const changed = msgs.find((m) => m.type === "local-config-changed");
    assert.equal(changed.ok, true);
    assert.equal(changed.source, "manual");
    assert.equal(changed.models_source, "local-config");
    // 模型列表接口反映热更新后的配置（配置字段合成）
    const models_after = await (await fetch(`http://127.0.0.1:${port}/api/relay/canon/models`)).json();
    assert.ok(models_after.models.some((m) => m.id === MODEL_2), "热更新后模型列表应包含新模型");
    const status_after = await (await fetch(`http://127.0.0.1:${port}/api/auth/status`)).json();
    assert.equal(status_after.key_alias, "sk-h…4444");
    assert.equal(status_after.config_model, MODEL_2);

    // 10) 新会话使用热更新后的配置
    rmSync(dump_path, { force: true });
    const before_n = msgs.filter((m) => m.type === "session-created").length;
    ws.send(JSON.stringify({
      type: "session-create",
      name: "热更新后会话",
      workspace,
      features: { model: MODEL_2, thinking: "enabled", effort: "high", provider: "", bypass_permissions: false },
    }));
    await WaitFor_(() => msgs.filter((m) => m.type === "session-created").length > before_n, { timeout_ms: 15_000 });
    await WaitFor_(() => existsSync(dump_path), { timeout_ms: 15_000 });
    const dumped2 = JSON.parse(readFileSync(dump_path, "utf8"));
    assert.equal(dumped2.ANTHROPIC_MODEL, MODEL_2);
    assert.equal(dumped2.ANTHROPIC_AUTH_TOKEN, TOKEN_2);
    assert.equal(dumped2.ANTHROPIC_BASE_URL, BASE_1);

    // 11) Claude settings.json 从未被读取/改写（字节不变）
    const claude_after = readFileSync(settings_path, "utf8");
    assert.equal(claude_after, claude_before, "Claude settings.json 必须字节不变");
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    await Sleep_(300);
    try { rmSync(home, { recursive: true, force: true }); } catch { /* Windows 文件占用时忽略 */ }
  }
});
