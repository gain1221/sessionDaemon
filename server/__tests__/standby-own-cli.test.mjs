// sessionDae/server/__tests__/standby-own-cli.test.mjs
// 项目自有 CLI 走智能伙伴（Standby）无头协议的真实组件联调：
//   coordinator 参数 + server/standby-mcp.mjs（stdio MCP shim）+ 假 standby 服务 + 假模型网关
//   验证 --system-prompt-file / --tools "" / --mcp-config / --allowedTools / --json-schema /
//   --include-partial-messages / stream_event / StructuredOutput 全链路。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StartFakeGateway_, StartHttpServer_, BuildAnthropicSse_, WriteSse_ } from "./helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(HERE, "..");
const ROOT = resolve(SERVER_DIR, "..");
const CLI_INDEX = join(ROOT, "cli", "index.mjs");
const STANDBY_MCP = join(SERVER_DIR, "standby-mcp.mjs");

const STANDBY_TOOLS = [
  {
    name: "reply",
    description: "Send the coordinator's reply text",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, request_id: { type: "string" } },
      required: ["text"],
    },
  },
  {
    name: "ask",
    description: "Ask the owner a question",
    inputSchema: {
      type: "object",
      properties: { question: { type: "string" }, request_id: { type: "string" } },
      required: ["question"],
    },
  },
];

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    handled: {
      type: "array",
      items: {
        type: "object",
        properties: {
          request_id: { type: "string" },
          triggers: { type: "array", items: { type: "string" } },
          notes: { type: "string" },
        },
        required: ["request_id"],
      },
    },
    memo: { type: "string" },
  },
  required: ["handled"],
};

function SpawnCli_(args, { env, cwd, stdin = "" }) {
  return new Promise((resolve_done, reject) => {
    const child = spawn(process.execPath, [CLI_INDEX, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`CLI timeout\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 20_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (s) => { stdout += s; });
    child.stderr.on("data", (s) => { stderr += s; });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code) => { clearTimeout(timer); resolve_done({ code, stdout, stderr }); });
    child.stdin.on("error", () => {});
    child.stdin.end(String(stdin));
  });
}

test("自有 CLI × standby-mcp：无头协议完整联调（MCP 工具调用 → StructuredOutput）", { timeout: 60_000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), "sd-standby-owncli-"));
  const tool_calls = [];
  let tools_listed = 0;
  const standby = await StartHttpServer_((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); } catch { body = null; }
      const send = (status, obj) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (req.method === "POST" && req.url.endsWith("/tools")) {
        tools_listed += 1;
        return send(200, { tools: STANDBY_TOOLS });
      }
      if (req.method === "POST" && req.url.endsWith("/tool")) {
        tool_calls.push({ url: req.url, token: req.headers["x-standby-wake-token"], body });
        return send(200, { say: "reply-staged" });
      }
      return send(404, { refusal: "not found" });
    });
  });
  const gw = await StartFakeGateway_((rec, res) => {
    const last = rec.body.messages[rec.body.messages.length - 1];
    const has_tool_result = Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
    if (!has_tool_result) {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{
          id: "toolu_reply_1",
          name: "mcp__standby__reply",
          input: { text: "已经处理好了", request_id: "req-1" },
        }],
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{
          id: "toolu_summary_1",
          name: "StructuredOutput",
          input: { handled: [{ request_id: "req-1", triggers: ["message"], notes: "done" }], memo: "ok" },
        }],
      }));
    }
  });
  try {
    const prompt_file = join(tmp, "system-prompt.md");
    writeFileSync(prompt_file, "你是 standby coordinator（测试）。", "utf8");
    const mcp_file = join(tmp, "mcp-config.json");
    writeFileSync(mcp_file, JSON.stringify({
      mcpServers: {
        standby: {
          command: process.execPath,
          args: [STANDBY_MCP],
          env: {
            STANDBY_WAKE_TOKEN: "${STANDBY_WAKE_TOKEN}",
            STANDBY_AGENT: "${STANDBY_AGENT}",
            STANDBY_WAKE_ID: "${STANDBY_WAKE_ID}",
            STANDBY_BASE_URL: "${STANDBY_BASE_URL}",
          },
        },
      },
    }, null, 2), "utf8");

    const args = [
      "-p", "--verbose", "--output-format", "stream-json",
      "--include-partial-messages",
      "--setting-sources", "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--system-prompt-file", prompt_file,
      "--tools", "",
      "--mcp-config", mcp_file,
      "--allowedTools", STANDBY_TOOLS.map((t) => `mcp__standby__${t.name}`).join(" "),
      "--max-turns", "6",
      "--max-budget-usd", "0.5",
      "--json-schema", JSON.stringify(SUMMARY_SCHEMA),
    ];
    const env = {
      ANTHROPIC_BASE_URL: gw.base_url,
      ANTHROPIC_AUTH_TOKEN: "sk-test",
      ANTHROPIC_MODEL: "gateway-model",
      SESSIONDAE_WEB_DATA_DIR: join(tmp, "data"),
      SESSIONDAE_CLI_SESSIONS_DIR: join(tmp, "sessions"),
      SESSIONDAE_CONFIG: join(tmp, "no-config.json"),
      SESSIONDAE_SKILLS_DIR: join(tmp, "skills"),
      STANDBY_WAKE_TOKEN: "wake-token-xyz",
      STANDBY_AGENT: "assistant",
      STANDBY_WAKE_ID: "wake-1",
      STANDBY_BASE_URL: standby.base_url,
    };
    const run = await SpawnCli_(args, { env, cwd: tmp, stdin: "请处理这条请求" });
    assert.equal(run.code, 0, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    const lines = run.stdout.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

    const init = lines.find((l) => l.type === "system" && l.subtype === "init");
    assert.ok(init);
    assert.ok(init.tools.includes("mcp__standby__reply"));
    assert.ok(init.tools.includes("mcp__standby__ask"));
    assert.ok(init.tools.includes("StructuredOutput"));
    assert.ok(!init.tools.includes("Bash"));
    assert.ok(!init.tools.includes("Read"));

    // stream_event 里含 reply 工具调用（供回复流式抽取）
    const stream_events = lines.filter((l) => l.type === "stream_event");
    assert.ok(stream_events.some((l) =>
      l.event?.type === "content_block_start" &&
      l.event?.content_block?.type === "tool_use" &&
      l.event?.content_block?.name === "mcp__standby__reply"));
    assert.ok(stream_events.some((l) => l.event?.type === "content_block_delta" && l.event?.delta?.type === "input_json_delta"));

    const assistant_lines = lines.filter((l) => l.type === "assistant");
    assert.ok(assistant_lines.some((l) => l.message.content.some((b) => b.type === "tool_use" && b.name === "mcp__standby__reply")));
    const user_line = lines.find((l) => l.type === "user");
    assert.equal(user_line.message.content[0].type, "tool_result");
    assert.equal(user_line.message.content[0].content, "reply-staged");

    const result = lines.find((l) => l.type === "result");
    assert.equal(result.subtype, "success");
    assert.equal(result.is_error, false);
    assert.deepEqual(result.structured_output, {
      handled: [{ request_id: "req-1", triggers: ["message"], notes: "done" }],
      memo: "ok",
    });

    // standby-mcp shim 真正被调用，env 占位符已展开
    assert.equal(tools_listed, 1);
    assert.equal(tool_calls.length, 1);
    assert.equal(tool_calls[0].token, "wake-token-xyz");
    assert.equal(tool_calls[0].url, "/api/standby/assistant/_wake/wake-1/tool");
    assert.deepEqual(tool_calls[0].body, { name: "reply", arguments: { text: "已经处理好了", request_id: "req-1" } });

    // 请求体：system prompt 文件 + 无内建工具 + 仅 MCP/StructuredOutput
    assert.equal(gw.requests.length, 2);
    const first = gw.requests[0].body;
    assert.match(first.system, /你是 standby coordinator（测试）。/);
    assert.deepEqual(first.tools.map((t) => t.name), [
      "mcp__standby__reply", "mcp__standby__ask", "StructuredOutput",
    ]);
    assert.equal(first.messages[0].content, "请处理这条请求");
    const second_last = gw.requests[1].body.messages[gw.requests[1].body.messages.length - 1];
    assert.equal(second_last.content[0].type, "tool_result");
    assert.equal(second_last.content[0].content, "reply-staged");
  } finally {
    await gw.Close();
    await standby.Close();
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best-effort */ }
  }
});
