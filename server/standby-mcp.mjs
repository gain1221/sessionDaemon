#!/usr/bin/env node
// sessionDae/server/standby-mcp.mjs
//
// Standby stdio MCP shim：作为独立进程运行在 coordinator CLI 旁，把 MCP 工具调用以 HTTP POST 转发到服务端 wake 的 tool 路由（令牌只经环境变量传递）。
//
// （shebang 必须位于第 1 行：node 直接执行本文件时第 1 行之后出现的 `#!` 是语法错误。）

// web/server/standby-mcp.mjs
//
// The stdio MCP shim (spec §4.6/§4.7, plan m2-t1): the ONE process standing between the coordinator
// CLI and the standby service's tool surface. The CLI starts it from --mcp-config with `node`; every
// tool call arrives as newline-delimited JSON-RPC on stdin and leaves as JSON-RPC on stdout; the
// call itself is an HTTP POST to the wake's own tool route with the wake token from the environment
// (STANDBY_WAKE_TOKEN — the token never appears on any command line, §4.6: the mcp-config expands
// ${VARS} only into the server's env, never into args, which /proc shows to every local user).
//
// Failure grammar (超时与错误转成模型读得懂的文字, plan m2-t1): the protocol's isError tool result
// carries a sentence the model can act on — the callback being unreachable is one of those sentences,
// not a protocol fault. A protocol-level error (unknown method, malformed JSON) still answers as a
// JSON-RPC error, which the CLI surfaces to the model the same way. The shim NEVER exits on a call
// failure; it exits when stdin closes (the CLI's own lifecycle) or on a SIGTERM.
//
// No imports from services/: this file ships inside the server tree but runs as its own process next
// to the CLI, so it uses only node builtins and the one contract — the route's request/response JSON.

import { createInterface } from "node:readline";

// The env the mcp-config expands (§4.6): the token for THIS wake, and where to reach the service.
// Defaults match the local server; PORT is the server's own convention.
const WAKE_TOKEN = process.env.STANDBY_WAKE_TOKEN ?? "";
const AGENT_NAME = process.env.STANDBY_AGENT ?? "";
const WAKE_ID = process.env.STANDBY_WAKE_ID ?? "";
const BASE_URL = (process.env.STANDBY_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const REQUEST_TIMEOUT_MS = Number(process.env.STANDBY_MCP_TIMEOUT_MS ?? 30_000);

const PROTOCOL_VERSION = process.env.STANDBY_MCP_PROTOCOL_VERSION ?? "2025-06-18";

// One JSON-RPC response line. Fire-and-forget safe: stdout is the protocol's own pipe.
const reply = (id, result) => {
  if (id == null) return; // a notification needs no answer
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
};
const reply_error = (id, code, message) => {
  if (id == null) return;
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
};

// The call home. `path` ("/tool"), `body` (the call's payload). Answers {ok, status, json} — a
// network refusal or a non-JSON body is {ok: false, reason} in words, never a throw.
async function call_home(path, body) {
  if (WAKE_TOKEN === "" || WAKE_ID === "" || AGENT_NAME === "") {
    return { ok: false, reason: "the wake token, agent or wake id is missing from this MCP server's environment — the wake cannot be identified; report this and stop" };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}/api/standby/${encodeURIComponent(AGENT_NAME)}/_wake/${encodeURIComponent(WAKE_ID)}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-standby-wake-token": WAKE_TOKEN },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      return { ok: false, reason: `the standby service answered ${res.status} with no JSON` };
    }
    return { ok: res.ok, status: res.status, json };
  } catch (e) {
    if (ac.signal.aborted) return { ok: false, reason: `the standby service did not answer within ${REQUEST_TIMEOUT_MS} ms — treat the tool as unavailable and continue without it` };
    return { ok: false, reason: `the standby service is unreachable (${e?.cause?.code ?? e?.message ?? e}) — treat the tool as unavailable and continue without it` };
  } finally {
    clearTimeout(timer);
  }
}

// The model-facing result: text the model reads (the route's say/refusal/view), isError only for
// refusals — a successful read is data, a refusal is guidance.
const tool_result = (text, isError = false) => ({ content: [{ type: "text", text: String(text ?? "") }], ...(isError ? { isError: true } : {}) });

async function handle(msg) {
  if (msg == null || typeof msg !== "object") return;
  const { id, method, params } = msg;

  if (method === "initialize") {
    return reply(id, {
      protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: "standby-tools", version: "1.0.0" },
    });
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return; // no answer
  if (method === "ping") return reply(id, {});

  if (method === "tools/list") {
    const home = await call_home("/tools", {});
    if (!home.ok) return reply_error(id, -32002, home.reason);
    return reply(id, { tools: Array.isArray(home.json?.tools) ? home.json.tools : [] });
  }

  if (method === "tools/call") {
    const name = params?.name;
    if (typeof name !== "string" || name.length === 0) {
      return reply(id, tool_result("the tool call carried no tool name", true));
    }
    const home = await call_home("/tool", { name, arguments: params?.arguments ?? {} });
    if (!home.ok) {
      // 401: the wake is over (or the token never matched) — the honest sentence, never a retry loop.
      if (home.status === 401) {
        return reply(id, tool_result("this wake's token is no longer accepted — the wake has ended; do not call further tools and finish with what you have", true));
      }
      return reply(id, tool_result(home.json?.refusal ?? home.reason ?? "the tool call failed on the server side", true));
    }
    // The route's answer: {say} for a staged action, {view} for a read, {refusal} for a refusal.
    const j = home.json ?? {};
    if (j.refusal != null) return reply(id, tool_result(j.refusal, true));
    return reply(id, tool_result(j.say ?? (j.view != null ? JSON.stringify(j.view, null, 2) : "done")));
  }

  if (id != null) return reply_error(id, -32601, `unknown method ${JSON.stringify(String(method).slice(0, 80))}`);
}

// Newline-delimited JSON-RPC on stdin (the MCP stdio transport): one message per line.
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const s = line.trim();
  if (s === "") return;
  let msg;
  try {
    msg = JSON.parse(s);
  } catch {
    return process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error: a line was not JSON" } })}\n`);
  }
  // A handler failure never kills the shim: the model sees the sentence, the protocol stays up.
  handle(msg).catch((e) => {
    process.stderr.write(`[standby-mcp] handler failed: ${e?.message ?? e}\n`);
  });
});
rl.on("close", () => {
  // The CLI closed stdin: its lifecycle owns ours. Give in-flight calls a beat, then exit.
  setTimeout(() => process.exit(0), 250).unref?.();
});
