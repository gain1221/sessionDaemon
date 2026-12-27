// sessionDae/server/services/standby-reply-stream.mjs
//
// Coordinator 回复的流式抽取：coordinator 启动的 CLI 带 `--include-partial-messages`，模型生成
// `mcp__standby__reply` / `mcp__standby__ask` 工具调用时，入参 JSON（{"request_id":"…","text":"…"}）
// 会以 input_json_delta 分片到达。本模块把分片前缀增量解码成「到目前为止的完整文本」，供 coordinator
// 通过 on_partial 回调推给页面（standby-stream），让智能伙伴的回复也能边生成边显示。
//
// 纯逻辑、无 I/O：事件由 coordinator 从 CLI 的 stream-json 输出里逐条喂给 OnEvent；唤醒结束时调用 Finish。
// 若 CLI 没发 stream_event（saw_stream_event 为 false），退回到完整 assistant 工具调用事件里取全文。

const REPLY_TOOLS = Object.freeze({
  mcp__standby__reply: "text",
  mcp__standby__ask: "question",
});

/** 增量解码一个 JSON 字符串字面量的内容前缀（s 不含起始引号）。未闭合 / 末尾转义不完整时返回已解出的文本。 */
export function DecodeJsonStringPrefix_(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') return { text: out, closed: true };
    if (c !== "\\") { out += c; continue; }
    const n = s[i + 1];
    if (n === undefined) break; // 末尾是不完整的转义：等下一片
    if (n === "n") { out += "\n"; i++; }
    else if (n === "t") { out += "\t"; i++; }
    else if (n === "r") { out += "\r"; i++; }
    else if (n === "b") { out += "\b"; i++; }
    else if (n === "f") { out += "\f"; i++; }
    else if (n === '"' || n === "\\" || n === "/") { out += n; i++; }
    else if (n === "u") {
      const hex = s.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break; // \uXXXX 还没收全
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
    } else { i++; }
  }
  return { text: out, closed: false };
}

/** 在（可能还不完整的）JSON 对象文本里找到顶层字段 field 的字符串值起点（起始引号之后的位置）；找不到 -1。 */
function FindStringFieldStart_(src, field) {
  let i = 0;
  let depth = 0;
  const n = src.length;
  const ws = (c) => c === " " || c === "\n" || c === "\r" || c === "\t";
  while (i < n) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const d = src[j];
        if (d === "\\") { j += 2; continue; }
        if (d === '"') { closed = true; break; }
        j++;
      }
      if (!closed) return -1; // 这个字符串还没结束；字段若在它之后，等后续分片
      let k = j + 1;
      while (k < n && ws(src[k])) k++;
      if (k < n && src[k] === ":") {
        let v = k + 1;
        while (v < n && ws(src[v])) v++;
        let key = null;
        try { key = JSON.parse(src.slice(i, j + 1)); } catch { key = null; }
        if (depth === 1 && key === field && v < n && src[v] === '"') return v + 1;
      }
      i = j + 1;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    i++;
  }
  return -1;
}

/** 从（可能不完整的）工具入参 JSON 里解出 request_id 与指定字符串字段（reply → text / ask → question）。 */
export function ExtractReplyFields_(partial_json, field = "text") {
  const src = String(partial_json ?? "");
  let request_id = null;
  let text = null;
  const rid_at = FindStringFieldStart_(src, "request_id");
  if (rid_at >= 0) {
    const r = DecodeJsonStringPrefix_(src.slice(rid_at));
    if (r.text !== "") request_id = r.text;
  }
  const t_at = FindStringFieldStart_(src, field);
  if (t_at >= 0) text = DecodeJsonStringPrefix_(src.slice(t_at)).text;
  return { request_id, text };
}

/**
 * 一次唤醒的回复流状态机。
 *   emit({ request_id, text, done }) —— text 是「到目前为止」的完整文本（非增量）；done=true 在 Finish 时按请求各发一次。
 *   中间增量按 min_gap_ms 节流；content_block_stop 时一定把最终文本发出。
 */
export function CreateReplyStream_(emit, { now = () => Date.now(), min_gap_ms = 60, tools = REPLY_TOOLS } = {}) {
  let saw_stream_event = false;
  let last_emit_ms = 0;
  let blocks = new Map(); // 当前 assistant 消息的 content block index → 捕获状态
  const seen = new Map(); // request_id（可为 null）→ 已发出的完整文本；Finish 时据此发 done
  const push = (request_id, text) => {
    if (typeof text !== "string") return;
    last_emit_ms = now();
    seen.set(request_id ?? null, text);
    try { emit({ request_id: request_id ?? null, text, done: false }); } catch { /* 观测回调失败不影响唤醒 */ }
  };
  const handle_stream = (m) => {
    const ev = m.event;
    if (ev == null || typeof ev !== "object") return;
    if (ev.type === "message_start") { blocks = new Map(); return; }
    if (ev.type === "content_block_start") {
      const cb = ev.content_block;
      if (cb != null && cb.type === "tool_use" && typeof cb.name === "string" && tools[cb.name] != null) {
        blocks.set(ev.index ?? 0, { field: tools[cb.name], partial: "", request_id: null, last_text: "", emitted: "" });
      }
      return;
    }
    if (ev.type === "content_block_delta") {
      const b = blocks.get(ev.index ?? 0);
      if (b == null) return;
      const d = ev.delta;
      if (d == null || d.type !== "input_json_delta" || typeof d.partial_json !== "string") return;
      b.partial += d.partial_json;
      const f = ExtractReplyFields_(b.partial, b.field);
      if (f.request_id != null) b.request_id = f.request_id;
      if (f.text != null && f.text.length > b.last_text.length) {
        b.last_text = f.text;
        if (b.emitted === "" || now() - last_emit_ms >= min_gap_ms) {
          b.emitted = b.last_text;
          push(b.request_id, b.last_text);
        }
      }
      return;
    }
    if (ev.type === "content_block_stop") {
      const idx = ev.index ?? 0;
      const b = blocks.get(idx);
      if (b == null) return;
      blocks.delete(idx);
      if (b.last_text !== "" && b.last_text !== b.emitted) {
        b.emitted = b.last_text;
        push(b.request_id, b.last_text);
      }
    }
  };
  return {
    OnEvent(m) {
      if (m == null || typeof m !== "object") return;
      if (m.type === "stream_event") {
        if (m.parent_tool_use_id != null) return; // 子代理的流不算
        saw_stream_event = true;
        handle_stream(m);
        return;
      }
      // 兜底：CLI 不发递增事件时，在一整条 assistant 消息到达时（比唤醒提交略早）发一次全文。
      if (m.type === "assistant" && !saw_stream_event && m.parent_tool_use_id == null) {
        const content = Array.isArray(m.message?.content) ? m.message.content : [];
        for (const b of content) {
          if (b?.type !== "tool_use" || typeof b.name !== "string" || tools[b.name] == null) continue;
          const input = b.input != null && typeof b.input === "object" ? b.input : null;
          if (input == null) continue;
          const text = typeof input[tools[b.name]] === "string" ? input[tools[b.name]] : null;
          const rid = typeof input.request_id === "string" ? input.request_id : null;
          if (text != null) push(rid, text);
        }
      }
    },
    Finish() {
      for (const [request_id, text] of seen) {
        try { emit({ request_id, text, done: true }); } catch { /* ignore */ }
      }
      seen.clear();
    },
    get saw_stream_event() { return saw_stream_event; },
  };
}
