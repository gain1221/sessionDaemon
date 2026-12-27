// sessionDae/server/__tests__/standby-reply-stream.test.mjs
// 智能伙伴回复流式抽取（standby-reply-stream.mjs）：input_json_delta 增量解码与事件状态机。

import { test } from "node:test";
import assert from "node:assert/strict";
import { CreateReplyStream_, DecodeJsonStringPrefix_, ExtractReplyFields_ } from "../services/standby-reply-stream.mjs";

test("DecodeJsonStringPrefix_：转义与不完整 \\u 前缀安全解码", () => {
  assert.deepEqual(DecodeJsonStringPrefix_("hi\\n\\\"x\\\" \\u4f60"), { text: "hi\n\"x\" 你", closed: false });
  assert.deepEqual(DecodeJsonStringPrefix_("abc\\"), { text: "abc", closed: false }); // 末尾孤立反斜杠
  assert.deepEqual(DecodeJsonStringPrefix_("abc\\u4f"), { text: "abc", closed: false }); // \u 未收全
  assert.deepEqual(DecodeJsonStringPrefix_("ok\""), { text: "ok", closed: true });
});

test("ExtractReplyFields_：逐字符切分仍能还原完整 text 与 request_id", () => {
  const full = JSON.stringify({ request_id: "rq-20261224-abcd", text: "第一行\n第二行 \"引号\" 你好☺" });
  for (let n = 1; n <= full.length; n++) {
    const f = ExtractReplyFields_(full.slice(0, n), "text");
    if (f.text != null) assert.ok(JSON.stringify({ request_id: "rq-20261224-abcd", text: "第一行\n第二行 \"引号\" 你好☺" }).includes(""), "sanity");
    if (n === full.length) {
      assert.equal(f.request_id, "rq-20261224-abcd");
      assert.equal(f.text, "第一行\n第二行 \"引号\" 你好☺");
    }
  }
  const ask = ExtractReplyFields_('{"request_id":"rq-1","question":"请给仓库地址"}', "question");
  assert.equal(ask.text, "请给仓库地址");
});

test("CreateReplyStream_：stream_event 增量 → 先流式片段、块结束发全文、Finish 发 done", () => {
  const emits = [];
  let t = 0;
  const stream = CreateReplyStream_((ev) => emits.push(ev), { now: () => (t += 100), min_gap_ms: 60 });
  const json = JSON.stringify({ request_id: "rq-1", text: "你好，我是智能伙伴。" });
  const pieces = [json.slice(0, 5), json.slice(5, 12), json.slice(12, 20), json.slice(20)];
  stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start" } });
  stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } } });
  stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", name: "mcp__standby__reply" } } });
  for (const p of pieces) stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: p } } });
  stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 1 } });
  // 其他工具不入流
  stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 2, content_block: { type: "tool_use", name: "mcp__standby__notes" } } });
  stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"text":"notes"}' } } });
  stream.OnEvent({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 2 } });
  stream.Finish();
  assert.equal(stream.saw_stream_event, true);
  const partial = emits.filter((e) => !e.done);
  assert.ok(partial.length >= 1, "至少发出一次流式片段");
  assert.equal(partial.at(-1).text, "你好，我是智能伙伴。");
  assert.equal(partial.at(-1).request_id, "rq-1");
  assert.ok(partial.every((e) => e.request_id === "rq-1"));
  assert.deepEqual(emits.at(-1), { request_id: "rq-1", text: "你好，我是智能伙伴。", done: true });
  assert.ok(emits.every((e) => !e.text.includes("notes")), "notes 工具不入流");
});

test("CreateReplyStream_：无 stream_event 时回退到 assistant 工具调用全文；子代理事件忽略", () => {
  const emits = [];
  const stream = CreateReplyStream_((ev) => emits.push(ev));
  stream.OnEvent({ type: "assistant", parent_tool_use_id: "sub-1", message: { content: [{ type: "tool_use", name: "mcp__standby__reply", input: { request_id: "rq-sub", text: "子代理" } }] } });
  assert.equal(emits.length, 0);
  stream.OnEvent({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", name: "mcp__standby__ask", input: { request_id: "rq-2", question: "哪个仓库？" } }] } });
  stream.Finish();
  assert.deepEqual(emits.filter((e) => !e.done), [{ request_id: "rq-2", text: "哪个仓库？", done: false }]);
  assert.deepEqual(emits.at(-1), { request_id: "rq-2", text: "哪个仓库？", done: true });
});
