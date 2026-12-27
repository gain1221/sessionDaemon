// sessionDae/tools/mock-cli/mock-cli.test.mjs
// 内置桥接 CLI：参数面 + OSC 协议联调（喂给服务端 parser / fold / run-registry 校验）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ParseArgs_ } from "./index.mjs";
import { OscStructuredStreamParser } from "../../server/services/osc-structured-stream-parser.mjs";
import { FoldStructuredEvents } from "../../server/services/structured-fold.mjs";
import { ExtractOsc9998RunObservations_, ApplyOsc9998Payload_ } from "../../server/pty-parser-helpers.mjs";
import { NormalizeRunObservation } from "../../server/services/run-registry.mjs";
import { StartHttpServer_ } from "../../server/__tests__/helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MOCK_ENTRY = resolve(__dirname, "index.mjs");

function RunNode_(args, opts = {}) {
  return new Promise((resolve_done) => {
    const child = spawn(process.execPath, [MOCK_ENTRY, ...args], { stdio: ["pipe", "pipe", "pipe"], ...opts });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr += String(d); });
    child.on("close", (code) => resolve_done({ code, stdout, stderr }));
    const input = opts.input;
    if (input !== undefined) { child.stdin.write(input); }
    child.stdin.end();
  });
}

function StartInteractive_(args = [], env = {}, opts = {}) {
  const child = spawn(process.execPath, [MOCK_ENTRY, ...args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env }, ...opts });
  let buf = "";
  child.stdout.on("data", (d) => { buf += String(d); });
  const state = {
    child,
    buf: () => buf,
    send: (s) => child.stdin.write(s),
    async waitFor(predicate, timeout_ms = 4000) {
      const start = Date.now();
      for (;;) {
        if (predicate(buf)) return;
        if (Date.now() - start > timeout_ms) throw new Error("waitFor timeout; buf tail=" + JSON.stringify(buf.slice(-400)));
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    stop() { try { child.stdin.end(); } catch {} try { child.kill(); } catch {} },
  };
  return state;
}

function OscFrames_(buf, code) {
  const re = new RegExp(`\\x1b\\]${code};([^\\x07]*)\\x07`, "g");
  return [...buf.matchAll(re)].map((m) => m[1]);
}

function Events_(buf) {
  const parser = new OscStructuredStreamParser();
  const events = parser.Parse(Buffer.from(buf, "utf8"));
  parser.Dispose_();
  return events;
}

test("ParseArgs_：版本 / 一次性 / 已知与未知参数", () => {
  assert.equal(ParseArgs_(["--version"]).version, true);
  const p = ParseArgs_(["-p", "写个函数"]);
  assert.equal(p.print, true);
  assert.equal(p.prompt, "写个函数");
  const s = ParseArgs_(["--bare", "--session-id", "sid-1", "--resume", "sid-0", "--model", "m", "--thinking", "enabled", "--effort", "high", "--permission-mode", "default", "--dangerously-skip-permissions", "--add-dir", "/w", "--settings", "/s", "--plugin-dir", "/p", "--agent", "a1", "--unknown-flag", "--another=1", "positional"]);
  assert.equal(s.session_id, "sid-1");
  assert.equal(s.resume, "sid-0");
  assert.equal(s.model, "m");
  assert.equal(s.thinking, "enabled");
  assert.equal(s.effort, "high");
  assert.equal(s.permission_mode, "default");
  assert.equal(s.bypass, true);
  assert.equal(s.positional.join(","), "positional");
});

test("--version 输出 >= 2.1.87 版本串；-p 输出 Markdown 后退出；未知参数不退出", async () => {
  const v = await RunNode_(["--version"]);
  assert.equal(v.code, 0);
  assert.match(v.stdout.trim(), /^2\.1\.300 \(sessionDae-mock\)$/);
  const m = v.stdout.match(/^(\d+)\.(\d+)\.(\d+)/);
  const ver = Number(m[1]) * 1e6 + Number(m[2]) * 1e3 + Number(m[3]);
  assert.ok(ver >= 2_001_087);

  const p = await RunNode_(["-p", "你好", "--unknown-flag-x"]);
  assert.equal(p.code, 0);
  assert.match(p.stdout, /Mock CLI 回复：你好/);

  const help = await RunNode_(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /mock-cli/);
});

test("MOCK_CLI_DUMP_ENV_PATH：启动时把模型相关环境变量写入指定文件", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-mock-env-"));
  const out_path = join(dir, "env.json");
  try {
    const run = StartInteractive_([], {
      MOCK_CLI_DUMP_ENV_PATH: out_path,
      ANTHROPIC_BASE_URL: "https://dump.example.com",
      ANTHROPIC_AUTH_TOKEN: "tok-123",
      ANTHROPIC_MODEL: "m-x",
    });
    await run.waitFor((b) => b.includes("sessionDae"));
    run.stop();
    const dumped = JSON.parse(readFileSync(out_path, "utf8"));
    assert.equal(dumped.ANTHROPIC_BASE_URL, "https://dump.example.com");
    assert.equal(dumped.ANTHROPIC_AUTH_TOKEN, "tok-123");
    assert.equal(dumped.ANTHROPIC_MODEL, "m-x");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("交互协议：提交文本 → user_message / 流式分片 / complete 终态 / 状态 running→idle / 上下文用量", async () => {
  const run = StartInteractive_(["--bare", "--session-id", "sid-test", "--model", "deepseek-v4-flash", "--effort", "high"]);
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    const init_status = OscFrames_(run.buf(), "9998")[0];
    assert.match(init_status, /status=idle/);
    assert.match(init_status, /process_nonce=[0-9a-f]{8,64}/);
    const init_ctx = OscFrames_(run.buf(), "9999")[0];
    assert.match(init_ctx, /limit=200000;used=0/);

    run.send("你好 mock\r");
    await run.waitFor((b) => {
      const evs = Events_(b);
      return evs.some((e) => e.type === "assistant_message" && e.status === "complete");
    });
    // 等到 idle 状态帧
    await run.waitFor((b) => OscFrames_(b, "9998").some((f) => /status=idle/.test(f) && !/run_rev=1;/.test(f)));

    const events = Events_(run.buf());
    const user = events.find((e) => e.type === "user_message");
    assert.equal(user.content.text, "你好 mock");
    const streaming = events.filter((e) => e.type === "assistant_message" && e.status === "streaming");
    assert.ok(streaming.length >= 3, "应有多片流式分片");
    const complete = events.find((e) => e.type === "assistant_message" && e.status === "complete");
    assert.match(complete.content.text, /deepseek-v4-flash/);
    assert.match(complete.content.text, /high/);

    // 折叠器：分片 concat 与终态一致（F1 streaming + F2 complete）
    const folded = FoldStructuredEvents(events);
    const f1 = folded.find((e) => e.type === "assistant_message" && e.status === "streaming");
    const f2 = folded.find((e) => e.type === "assistant_message" && e.status === "complete");
    assert.ok(f1 && f2);
    assert.equal(f1.content.text, complete.content.text);

    // 状态帧：idle → running → idle，run_rev 单调递增
    const statuses = OscFrames_(run.buf(), "9998").map((f) => ({ status: /status=([a-z]+)/.exec(f)[1], rev: Number(/run_rev=(\d+)/.exec(f)[1]) }));
    assert.equal(statuses[0].status, "idle");
    assert.ok(statuses.some((s) => s.status === "running"));
    assert.equal(statuses[statuses.length - 1].status, "idle");
    for (let i = 1; i < statuses.length; i++) assert.ok(statuses[i].rev > statuses[i - 1].rev, "run_rev 必须单调递增");

    // 9999 用量在回复后增长
    const ctx_frames = OscFrames_(run.buf(), "9999");
    const final_ctx = ctx_frames[ctx_frames.length - 1];
    assert.match(final_ctx, /used=[1-9]\d*/);
    assert.match(final_ctx, /ot=[1-9]\d*/);

    // 服务端 run-registry 归一化：可绑定进程、caps 全 false（走 legacy 提交）
    const obs_raw = ExtractOsc9998RunObservations_(run.buf());
    assert.ok(obs_raw.length >= 3);
    for (const raw of obs_raw) {
      const obs = NormalizeRunObservation(raw);
      assert.ok(obs, "run observation 必须可归一化");
      assert.equal(obs.atomic_submit, false);
      assert.equal(obs.semantic_submit, false);
      assert.equal(obs.semantic_interrupt, false);
    }
    // 基础状态解析：最后状态 idle
    const state = { buffer: "" };
    const update = {};
    const last = OscFrames_(run.buf(), "9998").pop();
    ApplyOsc9998Payload_(state, update, last);
    assert.equal(state.last_status, "idle");
  } finally {
    run.stop();
  }
});

test("交互协议：/tool 输出 tool_call + tool_result；/dialog 可被数字键应答并关闭", async () => {
  const run = StartInteractive_(["--bare"]);
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("/tool\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete"));
    let events = Events_(run.buf());
    const call = events.find((e) => e.type === "tool_call");
    const result = events.find((e) => e.type === "tool_result");
    assert.equal(call.content.tool_name, "Bash");
    assert.equal(call.content.tool_use_id, result.content.tool_use_id);
    assert.equal(call.status, "complete");

    // 等回到 idle
    await run.waitFor((b) => OscFrames_(b, "9998").filter((f) => /status=idle/.test(f)).length >= 2);
    run.send("/dialog\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "tui_dialog" && e.content?.status === "open"));
    events = Events_(run.buf());
    const open = events.find((e) => e.type === "tui_dialog" && e.content?.status === "open");
    assert.equal(open.content.kind, "question");
    assert.equal(open.content.options.length, 3);
    assert.equal(open.content.options[1].value, "b");
    const rid = open.content.request_id;

    // 数字直选（服务端 dialog-response 对 <=9 选项发送单字符 '2'）
    run.send("2");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "tui_dialog" && e.content?.status === "closed"));
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete" && /选项 B/.test(e.content.text)));
    events = Events_(run.buf());
    const closed = events.find((e) => e.type === "tui_dialog" && e.content?.status === "closed");
    assert.equal(closed.content.request_id, rid);
    const done = events.filter((e) => e.type === "assistant_message" && e.status === "complete").pop();
    assert.match(done.content.text, /选项 B：稍后/);
  } finally {
    run.stop();
  }
});

test("交互协议：运行中 Ctrl-C 中断 → 以 complete 终态收尾并回到 idle", async () => {
  const run = StartInteractive_(["--bare"]);
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("/slow\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete"));
    await run.waitFor((b) => OscFrames_(b, "9998").filter((f) => /status=idle/.test(f)).length >= 2);
    run.send("一段会慢慢输出的文字\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "streaming"));
    run.send("\x03");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete" && /已中断/.test(e.content.text)));
    await run.waitFor((b) => {
      const st = OscFrames_(b, "9998");
      return st.length >= 4 && /status=idle/.test(st[st.length - 1]);
    });
  } finally {
    run.stop();
  }
});


// ---------------------------------------------------------------------------
// 实时模式（MOCK_CLI_LIVE=1）：调用配置的模型网关（本地假网关验证协议，不访问外网）
// ---------------------------------------------------------------------------
function SseResponse_(events) {
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
}

test("实时模式：SSE 流式回复 → OSC 9997 流式分片 + complete 终态 + 真实 token 用量", async () => {
  let seen = null;
  const gw = await StartHttpServer_((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen = { url: req.url, headers: req.headers, body: JSON.parse(body || "{}") };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(SseResponse_([
        { type: "message_start", message: { usage: { input_tokens: 12, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 0 } } },
        { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "思考中" } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "你好，" } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "我是真实模型。" } },
        { type: "message_delta", usage: { output_tokens: 9 } },
        { type: "message_stop" },
      ]));
      res.end();
    });
  });
  const run = StartInteractive_(["--bare", "--model", "gateway-model[1M]"], {
    MOCK_CLI_LIVE: "1",
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "sk-live-test-key",
    ANTHROPIC_MODEL: "fallback-model",
    // 价目表覆盖：gateway-model 自定义单价（USD/百万 token）
    MOCK_CLI_PRICING: JSON.stringify({ models: { "gateway-model": { input_per_mtok: 1, cache_read_per_mtok: 0.1, cache_creation_per_mtok: 1, output_per_mtok: 2 } } }),
  });
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("hi live\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete"), 6000);
    const events = Events_(run.buf());
    const complete = events.find((e) => e.type === "assistant_message" && e.status === "complete");
    assert.equal(complete.content.text, "你好，我是真实模型。");
    assert.equal(complete.content.thinking, "思考中");
    const streaming = events.filter((e) => e.type === "assistant_message" && e.status === "streaming");
    const streamed_text = streaming.map((e) => e.content.text || "").join("");
    const streamed_think = streaming.map((e) => e.content.thinking || "").join("");
    assert.equal(streamed_text, "你好，我是真实模型。");
    assert.equal(streamed_think, "思考中");
    // 请求面：POST /v1/messages，模型去掉 [1M] 后缀，凭据头，stream:true，messages 含用户输入
    assert.equal(seen.url, "/v1/messages");
    assert.equal(seen.body.model, "gateway-model");
    assert.equal(seen.body.stream, true);
    assert.deepEqual(seen.body.messages, [{ role: "user", content: "hi live" }]);
    assert.equal(seen.headers["x-api-key"], "sk-live-test-key");
    assert.equal(seen.headers.authorization, "Bearer sk-live-test-key");
    // 9999 用量来自 SSE usage：input=12, output=9, cache_read=100, cache_creation=5；
    // 费用按 MOCK_CLI_PRICING 覆盖价：(12*1 + 100*0.1 + 5*1 + 9*2)/1e6 = 0.000045
    await run.waitFor((b) => /cr=100;cc=5;it=12;ot=9/.test(OscFrames_(b, "9999").slice(-1)[0] || ""), 4000);
    const ctx_frame = OscFrames_(run.buf(), "9999").slice(-1)[0];
    assert.match(ctx_frame, /used=126;/);
    const cost_val = Number(/cost=([0-9.eE+-]+)/.exec(ctx_frame)[1]);
    assert.ok(Math.abs(cost_val - 0.000045) < 1e-9, "cost=" + cost_val);
    // 再次核对：费用为正且足够精确（旧实现 toFixed(4) 会把 1e-5 量级截成 0）
    assert.ok(cost_val > 0);
    // slash 命令在 live 模式下仍走本地演示
    const before = seen;
    run.send("/help\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete" && /可用演示命令/.test(e.content.text || "")), 4000);
    assert.equal(seen, before, "/help 不应触发网关请求");
  } finally {
    run.stop();
    await gw.Close();
  }
});

test("实时模式：网关 401 → 气泡内显示「调用模型失败：HTTP 401」并回到 idle", async () => {
  const gw = await StartHttpServer_((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid api key" } }));
  });
  const run = StartInteractive_(["--bare"], {
    MOCK_CLI_LIVE: "1",
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "bad-key",
  });
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("hello\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete" && /调用模型失败：HTTP 401/.test(e.content.text || "")), 6000);
    await run.waitFor((b) => {
      const st = OscFrames_(b, "9998");
      return st.length >= 3 && /status=idle/.test(st.slice(-1)[0] || "");
    }, 4000);
  } finally {
    run.stop();
    await gw.Close();
  }
});

test("实时模式：网关忽略 stream 返回完整 JSON → 仍输出完整文本", async () => {
  const gw = await StartHttpServer_((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ content: [{ type: "thinking", thinking: "想一想" }, { type: "text", text: "JSON 回复内容" }], usage: { input_tokens: 5, output_tokens: 7 } }));
  });
  const run = StartInteractive_(["--bare"], {
    MOCK_CLI_LIVE: "1",
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_API_KEY: "k",
  });
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("ping\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete"), 6000);
    const complete = Events_(run.buf()).find((e) => e.type === "assistant_message" && e.status === "complete");
    assert.equal(complete.content.text, "JSON 回复内容");
    assert.equal(complete.content.thinking, "想一想");
  } finally {
    run.stop();
    await gw.Close();
  }
});

test("message_id 跨进程唯一（含进程 nonce，防止会话重启后回复与旧消息撞车被吞）", async () => {
  const runA = StartInteractive_(["--bare"]);
  const runB = StartInteractive_(["--bare"]);
  try {
    for (const r of [runA, runB]) {
      await r.waitFor((b) => OscFrames_(b, "9998").length >= 1);
      r.send("hi\r");
      await r.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete"), 6000);
    }
    const midOf = (r) => Events_(r.buf()).find((e) => e.type === "assistant_message" && e.status === "complete").message_id;
    assert.match(midOf(runA), /^msg-[0-9a-f]{6}-\d+$/);
    assert.match(midOf(runB), /^msg-[0-9a-f]{6}-\d+$/);
    assert.notEqual(midOf(runA), midOf(runB), "两个桥接进程的首条回复 message_id 不得相同");
  } finally {
    runA.stop();
    runB.stop();
  }
});

test("实时模式：模型调用 Bash 工具 → 本地执行 → tool_call/tool_result → 二轮收尾", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sessionDae-live-tool-"));
  const bodies = [];
  const gw = await StartHttpServer_((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      bodies.push(parsed);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const last = parsed.messages?.[parsed.messages.length - 1];
      const has_tool_result = Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
      if (!has_tool_result) {
        res.write(SseResponse_([
          { type: "message_start", message: { usage: { input_tokens: 20, output_tokens: 0 } } },
          { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_live_1", name: "Bash", input: {} } },
          { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"command\":\"echo agent-tool-ok\"}" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } },
          { type: "message_stop" },
        ]));
      } else {
        res.write(SseResponse_([
          { type: "message_start", message: { usage: { input_tokens: 30, output_tokens: 0 } } },
          { type: "content_block_delta", delta: { type: "text_delta", text: "命令输出是 " } },
          { type: "content_block_delta", delta: { type: "text_delta", text: "agent-tool-ok" } },
          { type: "message_delta", usage: { output_tokens: 6 } },
          { type: "message_stop" },
        ]));
      }
      res.end();
    });
  });
  const run = StartInteractive_(["--bare", "--model", "gateway-model", "--dangerously-skip-permissions"], {
    MOCK_CLI_LIVE: "1",
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "sk-test",
  }, { cwd: dir });
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("跑个命令\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete" && /agent-tool-ok/.test(e.content.text || "")), 10000);
    await run.waitFor((b) => OscFrames_(b, "9998").filter((f) => /status=idle/.test(f)).length >= 2, 4000);
    const events = Events_(run.buf());
    const call = events.find((e) => e.type === "tool_call");
    const result = events.find((e) => e.type === "tool_result");
    assert.ok(call && result, "应输出 tool_call 与 tool_result 事件");
    assert.equal(call.content.tool_name, "Bash");
    assert.equal(call.content.tool_use_id, "toolu_live_1");
    assert.equal(call.content.tool_args.command, "echo agent-tool-ok");
    assert.match(result.content.tool_result, /agent-tool-ok/);
    assert.equal(result.content.tool_use_id, "toolu_live_1");
    // 折叠器可消费工具事件
    const folded = FoldStructuredEvents(events);
    assert.ok(folded.some((e) => e.type === "tool_call"));
    assert.ok(folded.some((e) => e.type === "tool_result"));
    // 请求面：带 system/工具定义；第二轮回传 assistant tool_use + user tool_result
    assert.equal(bodies.length, 2);
    assert.match(bodies[0].system, /当前工作目录/);
    assert.ok(bodies[0].tools.some((t) => t.name === "Bash"));
    const second = bodies[1].messages;
    const last_msg = second[second.length - 1];
    assert.equal(last_msg.role, "user");
    assert.ok(last_msg.content.some((b) => b.type === "tool_result" && /agent-tool-ok/.test(b.content)));
    assert.ok(second.some((m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((b) => b.type === "tool_use" && b.id === "toolu_live_1")));
  } finally {
    run.stop();
    await gw.Close();
    await new Promise((r) => setTimeout(r, 100));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("实时模式：工具步数达到上限 → 强制收尾请求（不带工具）并输出最终回答", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sessionDae-live-cap-"));
  const bodies = [];
  let toolRounds = 0;
  const gw = await StartHttpServer_((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      bodies.push(parsed);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        toolRounds += 1;
        res.write(SseResponse_([
          { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } },
          { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_cap_${toolRounds}`, name: "Bash", input: {} } },
          { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"command\":\"echo step\"}" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } },
          { type: "message_stop" },
        ]));
      } else {
        res.write(SseResponse_([
          { type: "message_start", message: { usage: { input_tokens: 20, output_tokens: 0 } } },
          { type: "content_block_delta", delta: { type: "text_delta", text: "最终回答：已完成探索" } },
          { type: "message_delta", usage: { output_tokens: 6 } },
          { type: "message_stop" },
        ]));
      }
      res.end();
    });
  });
  const run = StartInteractive_(["--bare", "--model", "gateway-model", "--dangerously-skip-permissions"], {
    MOCK_CLI_LIVE: "1",
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "sk-test",
    MOCK_CLI_MAX_STEPS: "2",
  }, { cwd: dir });
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("请解释这个项目\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete" && /最终回答：已完成探索/.test(e.content.text || "")), 10000);
    await run.waitFor((b) => OscFrames_(b, "9998").filter((f) => /status=idle/.test(f)).length >= 2, 4000);
    const events = Events_(run.buf());
    // 上限 2：只执行 2 轮工具；第 3 轮（step=2）只拿到 tool_use 但不执行、不写历史，随后进入收尾请求。
    const calls = events.filter((e) => e.type === "tool_call");
    assert.equal(calls.length, 2, "上限内的工具轮才执行");
    assert.equal(events.filter((e) => e.type === "tool_result").length, 2);
    // 收尾请求：不带 tools，system 带收尾指令；其前一轮带 tool_use 的 assistant 消息未写入历史
    assert.equal(bodies.length, 4);
    assert.ok(Array.isArray(bodies[2].tools) && bodies[2].tools.length > 0, "第 3 次请求仍带工具定义");
    assert.equal(bodies[3].tools, undefined, "收尾请求不再提供工具");
    assert.match(bodies[3].system, /收尾模式/);
    assert.match(bodies[3].system, /不能再调用任何工具/);
    // 收尾请求的历史里不应有悬空 tool_use：最后一条是工具结果，且 tool_use 数量 = tool_result 数量
    const final_msgs = bodies[3].messages;
    let n_use = 0, n_res = 0;
    for (const m of final_msgs) {
      if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b.type === "tool_use") n_use += 1;
          if (b.type === "tool_result") n_res += 1;
        }
      }
    }
    assert.equal(n_use, 2);
    assert.equal(n_res, 2);
  } finally {
    run.stop();
    await gw.Close();
    await new Promise((r) => setTimeout(r, 100));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("实时模式：技能进入 system/tools，模型调用 Skill 工具加载正文（含参数替换）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sessionDae-live-skill-"));
  const skills_dir = join(dir, "skills");
  const demo_dir = join(skills_dir, "demo");
  mkdirSync(demo_dir, { recursive: true });
  writeFileSync(join(demo_dir, "SKILL.md"), [
    "---",
    "name: demo",
    "description: 演示技能描述",
    "when_to_use: 当用户要求演示时",
    "---",
    "技能正文：按 $ARGUMENTS 执行演示步骤。",
  ].join("\n"), "utf8");
  const bodies = [];
  const gw = await StartHttpServer_((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      bodies.push(parsed);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const last = parsed.messages?.[parsed.messages.length - 1];
      const has_tool_result = Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
      if (!has_tool_result) {
        res.write(SseResponse_([
          { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } },
          { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_skill_live", name: "Skill", input: {} } },
          { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"skill\":\"demo\",\"args\":\"参数X\"}" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
          { type: "message_stop" },
        ]));
      } else {
        res.write(SseResponse_([
          { type: "message_start", message: { usage: { input_tokens: 20, output_tokens: 0 } } },
          { type: "content_block_delta", delta: { type: "text_delta", text: "技能执行完毕" } },
          { type: "message_delta", usage: { output_tokens: 4 } },
          { type: "message_stop" },
        ]));
      }
      res.end();
    });
  });
  const run = StartInteractive_(["--bare", "--model", "gateway-model", "--dangerously-skip-permissions"], {
    MOCK_CLI_LIVE: "1",
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "sk-test",
    SESSIONDAE_SKILLS_DIR: skills_dir,
  }, { cwd: dir });
  try {
    await run.waitFor((b) => OscFrames_(b, "9998").length >= 1);
    run.send("请用演示技能\r");
    await run.waitFor((b) => Events_(b).some((e) => e.type === "assistant_message" && e.status === "complete" && /技能执行完毕/.test(e.content.text || "")), 10000);
    assert.ok(bodies.length >= 2);
    assert.match(bodies[0].system, /demo/);
    assert.match(bodies[0].system, /演示技能描述/);
    assert.ok(bodies[0].tools.some((t) => t.name === "Skill"));
    const last = bodies[1].messages[bodies[1].messages.length - 1];
    const tool_result = last.content.find((b) => b.type === "tool_result");
    assert.ok(tool_result);
    assert.match(tool_result.content, /技能正文：按 参数X 执行演示步骤。/);
    assert.ok(tool_result.content.includes("Base directory for this skill:"));
    assert.ok(tool_result.content.includes(demo_dir));
    const events = Events_(run.buf());
    assert.ok(events.some((e) => e.type === "tool_call" && e.content?.tool_name === "Skill"));
    assert.ok(events.some((e) => e.type === "tool_result" && /技能正文/.test(e.content?.tool_result || "")));
  } finally {
    run.stop();
    await gw.Close();
    await new Promise((r) => setTimeout(r, 100));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
