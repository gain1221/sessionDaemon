// sessionDae/cli/__tests__/helpers.mjs
// CLI 单测辅助（非 *.test.mjs，不会被 node --test 当作用例执行）。

import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function MakeTempDir_(prefix = "sessiondae-cli-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    WriteSkill(name, skillMd) {
      const d = join(dir, "skills", name);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "SKILL.md"), skillMd, "utf8");
      return d;
    },
    Cleanup() {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
    },
  };
}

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

/**
 * 构造一个 Anthropic Messages SSE 流。
 * @param {{ id?: string, text?: string, thinking?: string, tools?: Array<{id?:string,name:string,input:object}>, input_tokens?: number, output_tokens?: number, stop_reason?: string }} opts
 */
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
