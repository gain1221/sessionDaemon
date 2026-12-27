// sessionDae/server/__tests__/local-cli-dialog.test.mjs
// 自有 CLI 端到端：默认权限模式下工具需要确认 → CLI 发出 tui_dialog →
// 浏览器 dialog-respond（数字直选）经服务端翻译成 PTY 按键 → CLI 放行工具 → 完成回答。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { StartFakeGateway_, BuildAnthropicSse_, WriteSse_, WaitFor_, Sleep_ } from "./helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(__dirname, "..");
const ROOT = resolve(SERVER_DIR, "..");
const CLI_CMD = process.platform === "win32"
  ? resolve(ROOT, "cli", "sessiondae.cmd")
  : resolve(ROOT, "cli", "sessiondae");

test("自有 CLI 端到端：权限确认 tui_dialog ↔ dialog-respond", { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "sd-cli-dlg-"));
  const workspace = join(home, "workspace");
  mkdirSync(workspace, { recursive: true });
  const target_file = join(workspace, "approved.txt");

  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "deepseek-v4-flash", owned_by: "fake" }] }));
      return;
    }
    const msgs = rec.body.messages || [];
    const last = msgs[msgs.length - 1];
    const has_tool_result = last?.role === "user" && Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result");
    if (!has_tool_result) {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_w1", name: "Write", input: { file_path: "approved.txt", content: "approved-by-dialog" } }],
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "已获得授权并写入文件" }));
    }
  });

  const config_path = join(home, "config.json");
  writeFileSync(config_path, JSON.stringify({
    version: 1, source: "manual", base_url: gw.base_url, api_key: "sk-cli-dialog-1234",
    model: "deepseek-v4-flash", models: ["deepseek-v4-flash"],
  }, null, 2), "utf8");

  const net = await import("node:net");
  const port = await new Promise((resolve_port, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve_port(p)); });
  });
  const child_env = {
    ...process.env,
    HOME: home, USERPROFILE: home, PORT: String(port),
    SESSIONDAE_AUTH_MODE: "local", SESSIONDAE_RELAY_DISABLED: "1", SESSIONDAE_AUTOUPDATE: "0",
    SESSIONDAE_WEB_DATA_DIR: join(home, "data"),
    SESSIONDAE_CONFIG: config_path,
    SESSIONDAE_SKILLS_DIR: join(home, "skills"),
    SESSIONDAE_CLI_PATH: CLI_CMD, SESSIONDAE_LOOP_TRACE: "0",
  };
  for (const k of Object.keys(child_env)) {
    if (/^ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY|MODEL|DEFAULT_|VERTEX_)/.test(k)
      || k === "SESSIONDAE_CLAUDE_SETTINGS" || k === "SESSIONDAE_CODEX_HOME" || k === "CODEX_HOME"
      || k === "SESSIONDAE_CLI_SESSIONS_DIR" || k === "SESSIONDAE_USE_MOCK_CLI") delete child_env[k];
  }
  const server = spawn(process.execPath, ["index.mjs"], { cwd: SERVER_DIR, env: child_env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout.on("data", (d) => { log += String(d); });
  server.stderr.on("data", (d) => { log += String(d); });
  let ws = null;
  try {
    await WaitFor_(async () => {
      try { return (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch { return false; }
    }, { timeout_ms: 30_000, interval_ms: 200 });

    const msgs = [];
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on("message", (raw) => { try { msgs.push(JSON.parse(String(raw))); } catch { /* ignore */ } });
    await WaitFor_(() => msgs.some((m) => m.type === "server-hello"), { timeout_ms: 10_000 });
    await WaitFor_(() => msgs.some((m) => m.type === "session-list"));

    ws.send(JSON.stringify({
      type: "session-create",
      name: "权限对话框测试",
      workspace,
      features: { model: "deepseek-v4-flash", thinking: "enabled", effort: "high", provider: "", bypass_permissions: false },
    }));
    await WaitFor_(() => msgs.some((m) => m.type === "session-created"), { timeout_ms: 20_000 });
    const sid = msgs.find((m) => m.type === "session-created").session?.id;
    await Sleep_(800);
    ws.send(JSON.stringify({ type: "input-submit", session_id: sid, text: "请写入 approved.txt", submission_id: "sub-dlg-1" }));

    const structured_events = () => msgs
      .filter((m) => m.type === "structured-event" && (!m.session_id || m.session_id === sid))
      .flatMap((m) => m.events || []);
    await WaitFor_(() => structured_events().some((e) => e.type === "tui_dialog" && e.content?.status === "open"), { timeout_ms: 20_000, interval_ms: 100 });
    const open_ev = structured_events().find((e) => e.type === "tui_dialog" && e.content?.status === "open");
    assert.ok(Array.isArray(open_ev.content.options) && open_ev.content.options.length >= 3);
    assert.ok(typeof open_ev.content.request_id === "string");
    // 尚未确认前不应写文件
    assert.equal(existsSync(target_file), false);

    ws.send(JSON.stringify({
      type: "dialog-respond",
      session_id: sid,
      request_id: open_ev.content.request_id,
      response: { kind: "select", index: 0 }, // 允许一次
    }));

    await WaitFor_(() => structured_events().some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("已获得授权并写入文件")), { timeout_ms: 20_000, interval_ms: 100 });
    assert.equal(existsSync(target_file), true);
    assert.equal((await import("node:fs")).readFileSync(target_file, "utf8"), "approved-by-dialog");
    assert.ok(structured_events().some((e) => e.type === "tui_dialog" && e.content?.status === "closed" && e.content?.request_id === open_ev.content.request_id));
    assert.ok(structured_events().some((e) => e.type === "tool_call" && e.content?.tool_name === "Write"));
    assert.ok(structured_events().some((e) => e.type === "tool_result" && String(e.content?.tool_result || "").includes("已写入")));

    // 等待回合结束回到 idle
    await WaitFor_(() => msgs.some((m) => m.type === "status" && m.session_id === sid && m.status === "idle"), { timeout_ms: 10_000 });
    await Sleep_(200);

    // Shift+Tab 切换权限：CLI 输出状态栏文本 → 服务端 DetectBypass_ 同步回 features
    const feature_events = () => msgs.filter((m) => m.type === "feature-update" && m.session_id === sid).map((m) => m.features?.bypass_permissions);
    ws.send(JSON.stringify({ type: "feature", session_id: sid, feature: "bypass_permissions" }));
    await WaitFor_(() => feature_events().includes(true), { timeout_ms: 8000, interval_ms: 50 });
    ws.send(JSON.stringify({ type: "feature", session_id: sid, feature: "bypass_permissions" }));
    await WaitFor_(() => {
      const vals = feature_events();
      const idx = vals.lastIndexOf(true);
      return idx >= 0 && vals.slice(idx + 1).includes(false);
    }, { timeout_ms: 8000, interval_ms: 50 });
  } catch (err) {
    console.error("server log tail:", log.slice(-1200));
    throw err;
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    await Sleep_(300);
    await gw.Close();
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
