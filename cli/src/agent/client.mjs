// sessionDae/cli/src/agent/client.mjs
//
// Anthropic Messages API 兼容客户端：
//   - POST {base_url}/v1/messages，支持 SSE 流式（text / thinking / signature / tool_use
//     input_json_delta）与非流式 JSON 兜底；
//   - 429/5xx/网络错误指数退避重试（不重试 4xx 鉴权/参数错误）；
//   - 可读中文错误信息；支持 AbortSignal 取消与超时。

import { randomUUID } from "node:crypto";

export class ApiError extends Error {
  constructor(message, { status = 0, retryable = false, retry_after_ms = 0, body = "", url = "" } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryable = retryable;
    this.retry_after_ms = retry_after_ms;
    this.body = body;
    this.url = url;
  }
}

export function IsAbortError_(err) {
  return !!err && (err.name === "AbortError" || err.code === "ABORT_ERR" || err.message === "aborted");
}

function SleepAbortable_(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("aborted");
      err.name = "AbortError";
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error("aborted");
      err.name = "AbortError";
      reject(err);
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function LinkedSignal_(signal, timeout_ms) {
  const ctrl = new AbortController();
  let timed_out = false;
  const timer = timeout_ms > 0 ? setTimeout(() => {
    timed_out = true;
    try { ctrl.abort(); } catch { /* ignore */ }
  }, timeout_ms) : null;
  timer?.unref?.();
  const onAbort = () => { try { ctrl.abort(); } catch { /* ignore */ } };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    timed_out: () => timed_out,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    },
  };
}

function ParseRetryAfterMs_(resp) {
  const raw = resp?.headers?.get?.("retry-after");
  if (!raw) return 0;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(30_000, Math.round(secs * 1000));
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.min(30_000, Math.max(0, date - Date.now()));
  return 0;
}

function IsRetryableStatus_(status) {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

export function FormatHttpError_(status, body, url = "") {
  const text = String(body || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const lower = text.toLowerCase();
  if (status === 400 && /context|prompt is too long|max.*token|too many tokens/.test(lower)) {
    return `上下文或请求内容过长（HTTP 400）：${text || "请压缩对话或减少输入"}`;
  }
  if (status === 400) return `请求参数错误（HTTP 400）：${text || "请检查模型与参数"}`;
  if (status === 401) return `API Key 无效或未授权（HTTP 401）。请检查本地配置中的 api_key。${text ? `（${text}）` : ""}`;
  if (status === 403) return `没有权限访问该模型网关（HTTP 403）。${text ? `（${text}）` : ""}`;
  if (status === 404) return `模型网关接口不存在（HTTP 404）。请检查 base_url 是否为兼容 Anthropic Messages API 的地址（通常以 /anthropic 结尾，不要带 /v1）。${text ? `（${text}）` : ""}`;
  if (status === 429) return `请求被限流或额度不足（HTTP 429）。${text ? `（${text}）` : ""}`;
  if (status >= 500) return `模型网关暂时不可用（HTTP ${status}）。${text ? `（${text}）` : ""}`;
  return `模型请求失败（HTTP ${status}）。${text ? `（${text}）` : ""}`;
}

export function CreateRound_(msgId = `msg-${randomUUID()}`) {
  return {
    msgId,
    text: "",
    thinking: "",
    thinkingSignature: "",
    toolBlocks: [],
    blocks: new Map(),
    stopReason: "",
    usage: {},
    saw_content: false,
  };
}

function EnsureToolBlock_(round, index) {
  let tb = round.toolBlocks.find((t) => t.index === index);
  if (!tb) {
    tb = {
      index,
      id: `toolu_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      name: "",
      initial_input: null,
      json: "",
    };
    round.toolBlocks.push(tb);
  }
  return tb;
}

/** 应用一个 Messages API 流事件到 round（处理 text/thinking/tool_use/usage/stop_reason）。 */
export function ApplySseEvent_(round, ev, hooks = {}) {
  if (!ev || typeof ev !== "object") return;
  switch (ev.type) {
    case "message_start": {
      if (ev.message?.usage) Object.assign(round.usage, ev.message.usage);
      if (typeof ev.message?.id === "string" && ev.message.id) round.api_message_id = ev.message.id;
      return;
    }
    case "content_block_start": {
      const idx = Number.isInteger(ev.index) ? ev.index : round.blocks.size;
      const cb = ev.content_block || {};
      if (cb.type === "text") round.blocks.set(idx, { kind: "text" });
      else if (cb.type === "thinking") round.blocks.set(idx, { kind: "thinking" });
      else if (cb.type === "redacted_thinking") round.blocks.set(idx, { kind: "redacted_thinking", data: cb.data });
      else if (cb.type === "tool_use") {
        round.blocks.set(idx, { kind: "tool_use" });
        round.toolBlocks.push({
          index: idx,
          id: typeof cb.id === "string" && cb.id ? cb.id : `toolu_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          name: cb.name || "",
          initial_input: cb.input && typeof cb.input === "object" && Object.keys(cb.input).length > 0 ? cb.input : null,
          json: "",
        });
      } else {
        round.blocks.set(idx, { kind: String(cb.type || "unknown") });
      }
      return;
    }
    case "content_block_delta": {
      const d = ev.delta || {};
      const idx = Number.isInteger(ev.index) ? ev.index : -1;
      const blk = round.blocks.get(idx);
      if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
        round.text += d.text;
        round.saw_content = true;
        hooks.onTextDelta?.(d.text, round);
      } else if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
        round.thinking += d.thinking;
        round.saw_content = true;
        hooks.onThinkingDelta?.(d.thinking, round);
      } else if (d.type === "signature_delta" && typeof d.signature === "string") {
        round.thinkingSignature += d.signature;
      } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
        let tb = blk && blk.kind === "tool_use" ? round.toolBlocks.find((t) => t.index === idx) : null;
        if (!tb) tb = round.toolBlocks[round.toolBlocks.length - 1] || null;
        if (!tb) tb = EnsureToolBlock_(round, idx);
        tb.json += d.partial_json;
        round.saw_content = true;
      }
      return;
    }
    case "content_block_stop":
      return;
    case "message_delta": {
      if (typeof ev.delta?.stop_reason === "string") round.stopReason = ev.delta.stop_reason;
      if (ev.usage) Object.assign(round.usage, ev.usage);
      return;
    }
    case "message_stop":
      return;
    case "ping":
      return;
    case "error": {
      const msg = ev.error?.message || ev.error?.type || JSON.stringify(ev.error || {});
      const err = new Error(`模型网关返回错误：${msg}`);
      err.name = "StreamError";
      throw err;
    }
    default:
      return;
  }
}

/** 处理非流式 JSON 响应（部分网关忽略 stream:true 时返回完整 message）。 */
export function ApplyJsonMessage_(round, json, hooks = {}) {
  if (!json || typeof json !== "object") return;
  if (json.usage) Object.assign(round.usage, json.usage);
  if (typeof json.stop_reason === "string") round.stopReason = json.stop_reason;
  if (typeof json.id === "string") round.api_message_id = json.id;
  const blocks = Array.isArray(json.content) ? json.content : [];
  let full_text = "";
  let full_thinking = "";
  for (let idx = 0; idx < blocks.length; idx++) {
    const b = blocks[idx];
    if (!b || typeof b !== "object") continue;
    if (b.type === "text" && typeof b.text === "string") {
      full_text += b.text;
    } else if (b.type === "thinking" && typeof b.thinking === "string") {
      full_thinking += b.thinking;
      if (typeof b.signature === "string") round.thinkingSignature += b.signature;
    } else if (b.type === "tool_use") {
      round.toolBlocks.push({
        index: idx,
        id: typeof b.id === "string" && b.id ? b.id : `toolu_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        name: b.name || "",
        initial_input: b.input && typeof b.input === "object" ? b.input : {},
        json: "",
      });
    }
  }
  if (full_thinking) {
    round.thinking = full_thinking;
    round.saw_content = true;
    hooks.onThinkingDelta?.(full_thinking, round);
  }
  if (full_text) {
    round.text = full_text;
    round.saw_content = true;
    hooks.onTextDelta?.(full_text, round);
  }
  if (round.toolBlocks.length > 0) round.saw_content = true;
}

async function ConsumeSse_(body, round, hooks = {}, signal = null) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const onAbort = () => { try { reader.cancel?.(); } catch { /* ignore */ } };
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const data_lines = [];
        for (const raw_line of block.split("\n")) {
          if (raw_line.startsWith(":")) continue;
          const line = raw_line.startsWith("data:") ? raw_line.slice(5) : (raw_line.startsWith("data: ") ? raw_line.slice(6) : null);
          if (line === null) continue;
          data_lines.push(line.startsWith(" ") ? line.slice(1) : line);
        }
        if (data_lines.length === 0) continue;
        const data = data_lines.join("\n").trim();
        if (!data || data === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(data); } catch { continue; }
        hooks.onSseEvent_?.(ev);
        ApplySseEvent_(round, ev, hooks);
      }
    }
    // flush trailing block
    if (buffer.trim()) {
      const data_lines = [];
      for (const raw_line of buffer.split("\n")) {
        if (raw_line.startsWith("data:")) {
          const line = raw_line.slice(5);
          data_lines.push(line.startsWith(" ") ? line.slice(1) : line);
        }
      }
      const data = data_lines.join("\n").trim();
      if (data && data !== "[DONE]") {
        let ev;
        try { ev = JSON.parse(data); } catch { ev = null; }
        if (ev) {
          hooks.onSseEvent_?.(ev);
          try { ApplySseEvent_(round, ev, hooks); } catch (err) { if (err?.name === "StreamError") throw err; }
        }
      }
    }
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    try { reader.releaseLock?.(); } catch { /* ignore */ }
  }
}

/**
 * @param {{ base_url: string, token?: string, timeout_ms?: number, max_retries?: number, fetch_impl?: typeof fetch, logger?: object }} opts
 */
export function CreateMessagesClient_({
  base_url,
  token = "",
  timeout_ms = 600_000,
  max_retries = 3,
  fetch_impl = globalThis.fetch,
  logger = null,
} = {}) {
  const base = String(base_url || "").replace(/\/+$/, "");
  if (!base) throw new Error("CreateMessagesClient_: base_url 不能为空");
  const url = `${base}/v1/messages`;

  function Headers_(stream) {
    const headers = {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      accept: stream ? "text/event-stream" : "application/json",
    };
    if (token) {
      headers["x-api-key"] = token;
      headers["authorization"] = `Bearer ${token}`;
    }
    return headers;
  }

  async function FetchWithRetry_(body, { signal = null, stream = true, hooks = {} } = {}) {
    let last_err = null;
    for (let attempt = 0; attempt <= max_retries; attempt++) {
      const linked = LinkedSignal_(signal, timeout_ms);
      let resp;
      try {
        resp = await fetch_impl(url, {
          method: "POST",
          headers: Headers_(stream),
          body: JSON.stringify(body),
          signal: linked.signal,
        });
      } catch (err) {
        linked.cleanup();
        if (IsAbortError_(err) && signal?.aborted) {
          const abort_err = new Error("aborted");
          abort_err.name = "AbortError";
          throw abort_err;
        }
        if (linked.timed_out()) {
          throw new ApiError(`模型请求超时（timeout，超过 ${Math.round(timeout_ms / 1000)}s）`, { url });
        }
        const net_err = new ApiError(`无法连接模型网关（${url}）：${err?.message || err}。请检查网络与 base_url。`, { retryable: true, url });
        last_err = net_err;
        if (attempt < max_retries && !signal?.aborted) {
          const delay = Math.min(8000, 500 * 2 ** attempt);
          hooks.onRetry_?.({ attempt: attempt + 1, delay_ms: delay, reason: net_err.message });
          await SleepAbortable_(delay, signal);
          continue;
        }
        throw net_err;
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        linked.cleanup();
        const retry_after = ParseRetryAfterMs_(resp);
        const api_err = new ApiError(FormatHttpError_(resp.status, text, url), {
          status: resp.status,
          retryable: IsRetryableStatus_(resp.status),
          retry_after_ms: retry_after,
          body: text,
          url,
        });
        last_err = api_err;
        if (api_err.retryable && attempt < max_retries && !signal?.aborted) {
          const delay = retry_after > 0 ? retry_after : Math.min(8000, 500 * 2 ** attempt);
          hooks.onRetry_?.({ attempt: attempt + 1, delay_ms: delay, reason: api_err.message });
          await SleepAbortable_(delay, signal);
          continue;
        }
        throw api_err;
      }
      return { resp, linked };
    }
    throw last_err || new ApiError("模型请求失败", { url });
  }

  /**
   * 执行一轮流式 Messages API 请求。
   * @returns {Promise<ReturnType<typeof CreateRound_>>}
   */
  async function StreamRound_(body, { signal = null, hooks = {}, msgId } = {}) {
    const round = CreateRound_(msgId);
    const { resp, linked } = await FetchWithRetry_({ ...body, stream: true }, { signal, stream: true, hooks });
    try {
      const ctype = String(resp.headers?.get?.("content-type") || "");
      if (ctype.includes("text/event-stream") && resp.body) {
        try {
          await ConsumeSse_(resp.body, round, hooks, linked.signal);
        } catch (err) {
          if (err?.name === "StreamError") throw new ApiError(err.message, { status: 502, retryable: false, url });
          if (IsAbortError_(err) && signal?.aborted) {
            const abort_err = new Error("aborted");
            abort_err.name = "AbortError";
            throw abort_err;
          }
          if (linked.timed_out()) throw new ApiError(`模型响应超时（timeout，超过 ${Math.round(timeout_ms / 1000)}s）`, { url });
          throw new ApiError(`读取模型流式响应失败：${err?.message || err}`, { status: 0, retryable: false, url });
        }
      } else {
        const json = await resp.json();
        if (json?.type === "error" || json?.error) {
          const msg = json.error?.message || JSON.stringify(json.error || json);
          throw new ApiError(`模型网关返回错误：${msg}`, { status: 502, url });
        }
        ApplyJsonMessage_(round, json, hooks);
      }
      return round;
    } finally {
      linked.cleanup();
    }
  }

  /** 非流式请求（用于上下文压缩摘要等内部调用）。 */
  async function CompleteText_(body, { signal = null } = {}) {
    const { resp, linked } = await FetchWithRetry_({ ...body, stream: false }, { signal, stream: false, hooks: {} });
    try {
      const json = await resp.json();
      if (json?.type === "error" || json?.error) {
        const msg = json.error?.message || JSON.stringify(json.error || json);
        throw new ApiError(`模型网关返回错误：${msg}`, { status: 502, url });
      }
      const blocks = Array.isArray(json?.content) ? json.content : [];
      const text = blocks.filter((b) => b?.type === "text").map((b) => String(b.text || "")).join("");
      return { text, usage: json?.usage || {}, stop_reason: json?.stop_reason || null };
    } finally {
      linked.cleanup();
    }
  }

  return {
    url,
    StreamRound_,
    CompleteText_,
  };
}
