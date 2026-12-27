// sessionDae/server/__tests__/local-cli-integration.test.mjs
// 自有 CLI（cli/sessiondae）端到端集成冒烟：
// 真实服务端 + 自有 CLI（PTY + OSC 协议）+ 假模型网关（SSE）：
// 技能注入 → 会话创建 → input-submit → Skill 工具调用 → tool_result → 最终回答。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

test("自有 CLI 端到端：服务端 PTY + OSC 协议 + 技能工具 + 流式回答", { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "sd-cli-it-"));
  const workspace = join(home, "workspace");
  const skills_dir = join(home, "skills");
  const skill_dir = join(skills_dir, "greet");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(skill_dir, { recursive: true });
  writeFileSync(join(skill_dir, "SKILL.md"), "---\nname: greet\ndescription: 打招呼技能\n---\n请对 $ARGUMENTS 说你好。", "utf8");

  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "deepseek-v4-flash", owned_by: "fake" }] }));
      return;
    }
    if (rec.url === "/v1/messages") {
      const msgs = rec.body.messages || [];
      const last = msgs[msgs.length - 1];
      const has_tool_result = last?.role === "user" && Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result");
      if (!has_tool_result) {
        WriteSse_(res, BuildAnthropicSse_({
          text: "正在加载技能。",
          tools: [{ id: "toolu_skill_1", name: "Skill", input: { skill: "greet", args: "世界" } }],
          input_tokens: 25, output_tokens: 9,
        }));
      } else {
        WriteSse_(res, BuildAnthropicSse_({ text: "CLI最终回答：你好，世界", input_tokens: 30, output_tokens: 11 }));
      }
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  const config_path = join(home, "config.json");
  writeFileSync(config_path, JSON.stringify({
    version: 1,
    source: "manual",
    base_url: gw.base_url,
    api_key: "sk-cli-integration-1234",
    model: "deepseek-v4-flash",
    models: ["deepseek-v4-flash"],
  }, null, 2), "utf8");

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
    SESSIONDAE_WEB_DATA_DIR: join(home, "data"),
    SESSIONDAE_CONFIG: config_path,
    SESSIONDAE_SKILLS_DIR: skills_dir,
    SESSIONDAE_CLI_PATH: CLI_CMD,
    SESSIONDAE_LOOP_TRACE: "0",
  };
  for (const k of Object.keys(child_env)) {
    if (/^ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY|MODEL|DEFAULT_|VERTEX_)/.test(k)
      || k === "SESSIONDAE_CLAUDE_SETTINGS" || k === "SESSIONDAE_CODEX_HOME" || k === "CODEX_HOME"
      || k === "SESSIONDAE_CLI_SESSIONS_DIR" || k === "SESSIONDAE_USE_MOCK_CLI") {
      delete child_env[k];
    }
  }

  const server = spawn(process.execPath, ["index.mjs"], { cwd: SERVER_DIR, env: child_env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout.on("data", (d) => { log += String(d); });
  server.stderr.on("data", (d) => { log += String(d); });

  let ws = null;
  try {
    await WaitFor_(async () => {
      try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); return r.ok; } catch { return false; }
    }, { timeout_ms: 30_000, interval_ms: 200 });

    assert.match(log, /\[server\] Skills: 1 skill\(s\) from .*skills \(greet\)/);
    assert.match(log, /\[server\] CLI:\s+.*cli[\\/]sessiondae(\.cmd)?/);
    assert.ok(!/probe failed/i.test(log), "自有 CLI 的 --version 能力探测应通过");

    const status = await (await fetch(`http://127.0.0.1:${port}/api/auth/status`)).json();
    assert.equal(status.config_ok, true);
    assert.equal(status.local_base_url, gw.base_url);

    const msgs = [];
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on("message", (raw) => { try { msgs.push(JSON.parse(String(raw))); } catch { /* ignore */ } });
    await WaitFor_(() => msgs.some((m) => m.type === "server-hello"), { timeout_ms: 10_000 });
    await WaitFor_(() => msgs.some((m) => m.type === "session-list"));

    ws.send(JSON.stringify({
      type: "session-create",
      name: "自有 CLI 测试",
      workspace,
      features: { model: "deepseek-v4-flash", thinking: "enabled", effort: "high", provider: "", bypass_permissions: true },
    }));
    await WaitFor_(() => msgs.some((m) => m.type === "session-created"), { timeout_ms: 20_000 });
    const created = msgs.find((m) => m.type === "session-created");
    const sid = created.session?.id;
    assert.ok(typeof sid === "string" && sid.length > 0);
    assert.equal(created.session?.ui_generation, "bubble", "自有 CLI 版本应启用气泡渲染臂");

    // 等 CLI 启动完成（首次输出 + 提示符）
    await Sleep_(800);
    ws.send(JSON.stringify({ type: "input-submit", session_id: sid, text: "请用 greet 技能打招呼", submission_id: "sub-cli-1" }));

    const structured_events = () => msgs
      .filter((m) => m.type === "structured-event" && (!m.session_id || m.session_id === sid))
      .flatMap((m) => m.events || []);
    await WaitFor_(() => structured_events().some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("CLI最终回答：你好，世界")), { timeout_ms: 25_000, interval_ms: 100 });
    const events = structured_events();
    assert.ok(events.some((e) => e.type === "user_message" && String(e.content?.text || "").includes("请用 greet 技能打招呼")));
    assert.ok(events.some((e) => e.type === "tool_call" && e.content?.tool_name === "Skill"));
    assert.ok(events.some((e) => e.type === "tool_result" && String(e.content?.tool_result || "").includes("Base directory for this skill")));
    assert.ok(events.some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("正在加载技能")));

    // 网关请求：技能注入 system prompt + Skill 工具 + tool_result 回传
    const chat_requests = gw.requests.filter((r) => r.url === "/v1/messages");
    assert.ok(chat_requests.length >= 2);
    assert.ok(chat_requests[0].body.tools.some((t) => t.name === "Skill"));
    assert.match(String(chat_requests[0].body.system || ""), /greet/);
    const second_msgs = chat_requests[1].body.messages;
    const last = second_msgs[second_msgs.length - 1];
    assert.equal(last.content[0].type, "tool_result");
    assert.match(String(last.content[0].content), /请对 世界 说你好/);
    assert.equal(chat_requests[0].headers["x-api-key"], "sk-cli-integration-1234");

    // 状态回到 idle，且上报了上下文/费用（OSC 9999 被服务端解析）
    await WaitFor_(() => msgs.some((m) => m.type === "status" && m.session_id === sid && m.status === "idle"), { timeout_ms: 10_000 });
    await WaitFor_(() => msgs.some((m) => m.type === "status" && m.session_id === sid && typeof m.cost_usd === "number" && m.cost_usd > 0), { timeout_ms: 10_000 });
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    await Sleep_(300);
    await gw.Close();
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
