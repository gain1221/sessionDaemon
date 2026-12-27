// sessionDae/server/__tests__/helpers.mjs
// 测试公共辅助（非 *.test.mjs，不会被 node --test 当作用例执行）。

import { createServer } from "node:http";
import { Readable } from "node:stream";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function MakeTempHome_(prefix = "sessionDae-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    claudeDir: join(dir, ".claude"),
    settingsPath: join(dir, ".claude", "settings.json"),
    configPath: join(dir, "config.json"),
    codexHome: join(dir, ".codex"),
    WriteSettings(obj) {
      mkdirSync(join(dir, ".claude"), { recursive: true });
      writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify(obj, null, 2), "utf8");
    },
    WriteConfig(obj) {
      writeFileSync(join(dir, "config.json"), JSON.stringify(obj, null, 2), "utf8");
    },
    WriteConfigRaw(text) {
      writeFileSync(join(dir, "config.json"), String(text), "utf8");
    },
    Cleanup() {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort on Windows locks */ }
    },
  };
}

/** 伪造带 JSON 请求体的 req 对象（ReadJsonBodyDrain 用）。 */
export function MakeJsonReq_(payload, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(payload ?? {}), "utf8")]);
  req.headers = { "content-type": "application/json", ...headers };
  return req;
}

/** 起一个临时 HTTP 服务（用于模拟网关 /v1/models）。handler(req,res) 由用例提供。 */
export async function StartHttpServer_(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    base_url: `http://127.0.0.1:${port}`,
    async Close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** 假响应对象：记录 writeHead/end，供直接调用路由 handler 的测试使用。 */
export function MakeFakeRes_() {
  const res = {
    status: null,
    headers: null,
    body: null,
    writeHead(status, headers) {
      res.status = status;
      res.headers = headers || {};
      return res;
    },
    end(body) {
      res.body = body;
      return res;
    },
    json() {
      try { return JSON.parse(res.body); } catch { return null; }
    },
  };
  return res;
}

/** 轮询等待条件成立（默认 6s 超时，20ms 间隔）。 */
export async function WaitFor_(predicate, { timeout_ms = 6000, interval_ms = 20 } = {}) {
  const start = Date.now();
  for (;;) {
    const result = await predicate();
    if (result) return result;
    if (Date.now() - start > timeout_ms) throw new Error("WaitFor_ timed out");
    await new Promise((r) => setTimeout(r, interval_ms));
  }
}

export const Sleep_ = (ms) => new Promise((r) => setTimeout(r, ms));

/** 假模型网关：记录请求，handler(rec, res, count) 自行响应。 */
export async function StartFakeGateway_(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); } catch { body = null; }
      const rec = { method: req.method, url: req.url, headers: req.headers, body };
      requests.push(rec);
      Promise.resolve(handler(rec, res, requests.length)).catch((err) => {
        if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(String(err?.message || err));
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    base_url: `http://127.0.0.1:${port}`,
    requests,
    Close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function WriteSse_(res, events, { status = 200 } = {}) {
  res.writeHead(status, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
  });
  for (const ev of events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

export function BuildAnthropicSse_(opts = {}) {
  const events = [];
  const usage = {
    input_tokens: opts.input_tokens ?? 12,
    output_tokens: 1,
    ...(opts.cache_read_input_tokens !== undefined ? { cache_read_input_tokens: opts.cache_read_input_tokens } : {}),
    ...(opts.cache_creation_input_tokens !== undefined ? { cache_creation_input_tokens: opts.cache_creation_input_tokens } : {}),
  };
  events.push({ type: "message_start", message: { id: opts.id || "msg_test", usage } });
  let idx = 0;
  if (opts.thinking) {
    events.push({ type: "content_block_start", index: idx, content_block: { type: "thinking", thinking: "" } });
    events.push({ type: "content_block_delta", index: idx, delta: { type: "thinking_delta", thinking: opts.thinking } });
    events.push({ type: "content_block_delta", index: idx, delta: { type: "signature_delta", signature: "sig-" + idx } });
    events.push({ type: "content_block_stop", index: idx });
    idx++;
  }
  if (opts.text) {
    events.push({ type: "content_block_start", index: idx, content_block: { type: "text", text: "" } });
    const half = Math.max(1, Math.ceil(opts.text.length / 2));
    events.push({ type: "content_block_delta", index: idx, delta: { type: "text_delta", text: opts.text.slice(0, half) } });
    events.push({ type: "content_block_delta", index: idx, delta: { type: "text_delta", text: opts.text.slice(half) } });
    events.push({ type: "content_block_stop", index: idx });
    idx++;
  }
  for (const t of opts.tools || []) {
    events.push({ type: "content_block_start", index: idx, content_block: { type: "tool_use", id: t.id || `toolu_${idx}`, name: t.name, input: {} } });
    events.push({ type: "content_block_delta", index: idx, delta: { type: "input_json_delta", partial_json: JSON.stringify(t.input ?? {}) } });
    events.push({ type: "content_block_stop", index: idx });
    idx++;
  }
  events.push({
    type: "message_delta",
    delta: { stop_reason: opts.stop_reason || ((opts.tools && opts.tools.length) ? "tool_use" : "end_turn") },
    usage: { output_tokens: opts.output_tokens ?? 8 },
  });
  events.push({ type: "message_stop" });
  return events;
}
