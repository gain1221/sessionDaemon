// web/server/services/session-import-convert.mjs
//
// Foreign transcript → web structured-event conversion (spec 2026-11-11 §4.6).
// The web renderer consumes structured events (structured-types.ts); imported
// history therefore must be re-expressed in that shape. Conversion is pure,
// lossless where the source carries the data, and never mutates the source.
//
// Both converters emit the same envelope:
//   { id, session_id, turn: "N", time, seq, type, content, status?, message_id?,
//     metadata: { source: "import", import_source } }
// seq is a 1-based, gap-free counter across the emitted stream.

import { randomUUID } from "node:crypto";

export const IMPORT_SOURCE_CLAUDE = "claude-code";
export const IMPORT_SOURCE_CODEX = "codex";

/** Minimum cap before a huge transcript is truncated (spec §4.6). */
export const IMPORT_MAX_EVENTS = 50000;
export const IMPORT_KEEP_EVENTS = 20000;

function MakeCtx_(session_id, import_source, last_active_at) {
  return { session_id, import_source, last_active_at, seq: 0 };
}

function MakeEvent_(ctx, { type, content, status, message_id, time }) {
  ctx.seq += 1;
  const event = {
    id: randomUUID(),
    session_id: ctx.session_id,
    turn: String(ctx.turn || 1),
    time: Number.isFinite(time) ? time : ctx.last_active_at,
    seq: ctx.seq,
    type,
    content,
    metadata: { source: "import", import_source: ctx.import_source },
  };
  if (status) event.status = status;
  if (message_id) event.message_id = message_id;
  return event;
}

function ToString_(value) {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try { return JSON.stringify(value); } catch { return String(value); }
}

function CleanText_(value) {
  return ToString_(value).trim();
}

function CompressWhitespace_(value) {
  return CleanText_(value).replace(/\s+/g, " ");
}

/**
 * Convert Claude Code JSONL lines to structured events.
 * @param {string[]} lines — raw JSONL lines
 * @param {{session_id: string, last_active_at: number}} opts
 * @returns {{events: object[], info: object, warnings: number}}
 */
export function ConvertClaudeCodeLines_(lines, opts) {
  const ctx = MakeCtx_(opts.session_id, IMPORT_SOURCE_CLAUDE, opts.last_active_at);
  ctx.turn = 1;
  const events = [];
  const info = { name: "", workspace: "", created_at: null, turns: 0 };
  let warnings = 0;
  // Real transcripts carry byte-identical duplicate lines and repeated
  // tool_use ids (re-writes after restarts). Import only once: duplicates
  // would render as duplicate user bubbles / tool cards (review 2026-11-11).
  const seen_lines = new Set();
  const seen_tool_ids = new Set();

  for (const line of lines || []) {
    if (!line) continue;
    if (seen_lines.has(line)) continue;
    seen_lines.add(line);
    let record;
    try { record = JSON.parse(line); } catch { warnings += 1; continue; }
    if (!record || typeof record !== "object") continue;
    if (record.isSidechain === true || record.isMeta === true) continue;
    if (record.type !== "user" && record.type !== "assistant") continue;
    if (!record.message || typeof record.message !== "object") continue;

    const time = Date.parse(record.timestamp);
    if (info.created_at === null && Number.isFinite(time)) info.created_at = time;
    if (!info.workspace && typeof record.cwd === "string" && record.cwd) info.workspace = record.cwd;

    if (record.type === "user") {
      const content = record.message.content;
      if (typeof content === "string") {
        const text = CleanText_(content);
        if (text) EmitUser_(ctx, events, info, record, text, time);
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "tool_result") {
          const tid = ToString_(block.tool_use_id);
          const key = `r:${tid}`;
          if (tid && seen_tool_ids.has(key)) continue;
          if (tid) seen_tool_ids.add(key);
          events.push(MakeEvent_(ctx, {
            type: "tool_result",
            content: { tool_result: ToString_(block.content), tool_use_id: tid },
            time,
          }));
        } else if (block.type === "text") {
          const text = CleanText_(block.text);
          if (text) EmitUser_(ctx, events, info, record, text, time);
        }
      }
      continue;
    }

    // assistant: accumulate thinking/text, emit tool calls in-place, then one
    // complete message carrying everything (the fold groups by message_id).
    const blocks = Array.isArray(record.message.content) ? record.message.content : [];
    const message_id = record.uuid || record.message.id || randomUUID();
    let thinking = "";
    let text = "";
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "thinking" && typeof block.thinking === "string") {
        thinking += block.thinking;
      } else if (block.type === "text" && typeof block.text === "string") {
        text += block.text;
      } else if (block.type === "tool_use") {
        const tid = ToString_(block.id);
        const key = `c:${tid}`;
        if (tid && seen_tool_ids.has(key)) continue;
        if (tid) seen_tool_ids.add(key);
        events.push(MakeEvent_(ctx, {
          type: "tool_call",
          content: {
            tool_name: ToString_(block.name),
            tool_args: block.input ?? {},
            tool_use_id: tid,
          },
          status: "complete",
          message_id,
          time,
        }));
      }
    }
    const clean_text = text.trim();
    const clean_thinking = thinking.trim();
    if (clean_text || clean_thinking) {
      EmitAssistantMessage_(ctx, events, {
        text: clean_text,
        thinking: clean_thinking,
        model: typeof record.message.model === "string" ? record.message.model : "",
        message_id,
        time,
      });
    }
  }

  info.name = info.name || `claude-${opts.session_id.slice(0, 8)}`;
  info.created_at = info.created_at ?? opts.last_active_at;
  info.last_active_at = opts.last_active_at;
  return { events, info, warnings };
}

function EmitUser_(ctx, events, info, record, text, time) {
  ctx.turn = (ctx.turn || 1);
  info.turns += 1;
  if (!info.name) info.name = text.length > 50 ? text.slice(0, 50) + "..." : text;
  const content = { text };
  if (record && typeof record.uuid === "string" && record.uuid) content.input_id = record.uuid;
  events.push(MakeEvent_(ctx, { type: "user_message", content, time }));
  ctx.turn += 1;
}

/**
 * Convert Codex rollout JSONL lines to structured events + a deterministic
 * handoff brief (spec §4.6 / §4.9).
 *
 * Display text comes from event_msg (user_message/agent_message); the model-
 * facing response_item.message copies are skipped to avoid duplicates. Tool
 * calls/results and reasoning come from response_item. Files that predate the
 * event_msg contract fall back to response_item.message for text.
 *
 * @param {string[]} lines
 * @param {{session_id: string, last_active_at: number, display_name?: string}} opts
 */
export function ConvertCodexLines_(lines, opts) {
  const ctx = MakeCtx_(opts.session_id, IMPORT_SOURCE_CODEX, opts.last_active_at);
  ctx.turn = 1;
  const events = [];
  const info = { name: opts.display_name || "", workspace: "", created_at: null, turns: 0 };
  let warnings = 0;
  const seen_lines = new Set();
  let model = "";
  let pending_thinking = "";

  // Decide the text source once: event_msg if the file uses it at all.
  const has_event_text = (lines || []).some((line) => {
    try {
      const rec = JSON.parse(line);
      return rec?.type === "event_msg"
        && (rec.payload?.type === "user_message" || rec.payload?.type === "agent_message");
    } catch { return false; }
  });

  for (const line of lines || []) {
    if (!line) continue;
    if (seen_lines.has(line)) continue;
    seen_lines.add(line);
    let rec;
    try { rec = JSON.parse(line); } catch { warnings += 1; continue; }
    if (!rec || typeof rec !== "object") continue;
    const time = Date.parse(rec.timestamp);
    if (info.created_at === null && Number.isFinite(time)) info.created_at = time;

    if (rec.type === "session_meta" && rec.payload && typeof rec.payload === "object") {
      if (!info.workspace && typeof rec.payload.cwd === "string") info.workspace = rec.payload.cwd;
      if (info.created_at === null) {
        const meta_time = Date.parse(rec.payload.timestamp);
        if (Number.isFinite(meta_time)) info.created_at = meta_time;
      }
      continue;
    }
    if (rec.type === "turn_context" && rec.payload && typeof rec.payload === "object") {
      if (!info.workspace && typeof rec.payload.cwd === "string") info.workspace = rec.payload.cwd;
      if (typeof rec.payload.model === "string" && rec.payload.model) model = rec.payload.model;
      continue;
    }

    if (rec.type === "event_msg" && rec.payload && typeof rec.payload === "object") {
      const type = rec.payload.type;
      if (type === "user_message" && typeof rec.payload.message === "string") {
        EmitUser_(ctx, events, info, null, CleanText_(rec.payload.message), time);
      } else if (type === "agent_message" && typeof rec.payload.message === "string") {
        EmitAssistant_(ctx, events, info, rec.payload.message, pending_thinking, model, time);
        pending_thinking = "";
      }
      continue;
    }

    if (rec.type !== "response_item" || !rec.payload || typeof rec.payload !== "object") continue;
    const payload = rec.payload;
    if (payload.type === "reasoning") {
      const summary = ExtractReasoning_(payload);
      if (summary) pending_thinking = pending_thinking ? `${pending_thinking}\n${summary}` : summary;
      continue;
    }
    if (!has_event_text && payload.type === "message") {
      const text = ExtractResponseMessageText_(payload);
      if (!text) continue;
      if (payload.role === "user") {
        EmitUser_(ctx, events, info, null, text, time);
      } else if (payload.role === "assistant") {
        EmitAssistant_(ctx, events, info, text, pending_thinking, model, time);
        pending_thinking = "";
      }
      continue;
    }
    if (payload.type === "function_call") {
      let args = payload.arguments;
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { /* keep raw string */ }
      }
      events.push(MakeEvent_(ctx, {
        type: "tool_call",
        content: { tool_name: ToString_(payload.name), tool_args: args ?? {}, tool_use_id: ToString_(payload.call_id) },
        status: "complete",
        time,
      }));
      continue;
    }
    if (payload.type === "function_call_output") {
      events.push(MakeEvent_(ctx, {
        type: "tool_result",
        content: { tool_result: ToString_(payload.output), tool_use_id: ToString_(payload.call_id) },
        time,
      }));
    }
  }

  const files = ExtractHandoffFiles_(events);
  const goal = FirstTextOfType_(events, "user_message");
  const last_status = LastTextOfType_(events, "assistant_message");
  const handoff = BuildHandoff_(goal, last_status, files, opts.last_active_at);

  info.name = CleanText_(info.name) || `codex-${opts.session_id.slice(0, 8)}`;
  info.created_at = info.created_at ?? opts.last_active_at;
  info.last_active_at = opts.last_active_at;
  return { events, info, handoff, warnings };
}

function ExtractReasoning_(payload) {
  const summary = payload.summary;
  if (!Array.isArray(summary)) return "";
  return summary
    .map((item) => (item && typeof item.text === "string" ? item.text.trim() : ""))
    .filter(Boolean)
    .join("\n");
}

function ExtractResponseMessageText_(payload) {
  const content = payload.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (block && typeof block.text === "string" ? block.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function EmitAssistant_(ctx, events, _info, raw_text, thinking, model, time) {
  const text = CleanText_(raw_text);
  const clean_thinking = CleanText_(thinking);
  if (!text && !clean_thinking) return;
  EmitAssistantMessage_(ctx, events, {
    text,
    thinking: clean_thinking,
    model,
    message_id: randomUUID(),
    time,
  });
}

/**
 * Emit one assistant message as a streaming fragment + a complete seal.
 * The client fold drops an unmatched `complete` marker (it only seals an
 * existing record), so a lone complete carrier would render NOTHING — the
 * streaming fragment is the renderable row (review 2026-11-11 P1).
 */
function EmitAssistantMessage_(ctx, events, { text, thinking, model, message_id, time }) {
  const content = {};
  if (text) content.text = text;
  if (thinking) content.thinking = thinking;
  if (model) content.model = model;
  events.push(MakeEvent_(ctx, {
    type: "assistant_message",
    content,
    status: "streaming",
    message_id,
    time,
  }));
  events.push(MakeEvent_(ctx, {
    type: "assistant_message",
    content: {},
    status: "complete",
    message_id,
    time,
  }));
}

function FirstTextOfType_(events, type) {
  for (const event of events) {
    if (event.type === type && typeof event.content?.text === "string" && event.content.text) {
      return event.content.text;
    }
  }
  return "";
}

function LastTextOfType_(events, type) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event.type === type && typeof event.content?.text === "string" && event.content.text) {
      return event.content.text;
    }
  }
  return "";
}


function LooksLikePath_(token) {
  if (!token || token.length > 200) return false;
  if (token.startsWith("/")) return token.length > 1;
  return /^[\w.@%+\-]+\/[\w.@%+\-/]+\.[a-z0-9]+$/i.test(token);
}

function CollectPathsFromValue_(value, out, depth) {
  if (depth > 6 || out.length >= 20) return;
  if (typeof value === "string") {
    for (const token of value.split(/\s+/)) {
      const cleaned = token.replace(/^["'`(\[{]+|["'`)\]}.,;:]+$/g, "");
      if (LooksLikePath_(cleaned)) out.push(cleaned);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) CollectPathsFromValue_(item, out, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (/path|file/i.test(key) && typeof item === "string" && LooksLikePath_(item)) out.push(item);
      else CollectPathsFromValue_(item, out, depth + 1);
    }
  }
}

/** Deterministic file list from tool-call args (spec §4.9), max 5 unique. */
export function ExtractHandoffFiles_(events) {
  const raw = [];
  for (const event of events || []) {
    if (event.type !== "tool_call") continue;
    CollectPathsFromValue_(event.content?.tool_args, raw, 0);
  }
  const seen = new Set();
  const out = [];
  for (const path of raw) {
    if (seen.has(path)) continue;
    seen.add(path);
    out.push(path);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Deterministic handoff brief (spec §4.9). No model call; the user edits the
 * draft before sending it in the new session.
 */
export function BuildHandoff_(goal, last_status, files, now) {
  const clean_goal = CompressWhitespace_(goal).slice(0, 300) || "（无用户消息）";
  const clean_status = CompressWhitespace_(last_status).slice(0, 600) || "（无助手回复）";
  const file_list = Array.isArray(files) ? files.slice(0, 5) : [];
  const draft = [
    "接着之前在 Codex 里的工作继续。",
    `目标：${clean_goal}`,
    `最近状态：${clean_status}`,
    `相关文件：${file_list.length ? file_list.join("、") : "（无）"}`,
    "请先确认当前代码状态，再继续未完成的部分。",
  ].join("\n").slice(0, 1500);
  return {
    goal: clean_goal,
    last_status: clean_status,
    files: file_list,
    draft,
    generated_at: now,
  };
}

/** Prepend a system notice (size-based truncation) and renumber seq. */
export function PrependImportNotice_(events, ctx, text) {
  if (!Array.isArray(events) || events.length === 0) return events;
  const notice = {
    id: randomUUID(),
    session_id: ctx.session_id,
    turn: String(ctx.turn || 1),
    time: events[0]?.time ?? ctx.last_active_at,
    seq: 1,
    type: "system",
    content: { text },
    metadata: { source: "import", import_source: ctx.import_source },
  };
  return [notice, ...events].map((event, index) => ({ ...event, seq: index + 1 }));
}

/** Cap the emitted stream: keep the most recent KEEP events + a notice. */
export function CapEvents_(events, ctx) {
  if (!Array.isArray(events) || events.length <= IMPORT_MAX_EVENTS) {
    return { events, truncated: false };
  }
  const kept = events.slice(-IMPORT_KEEP_EVENTS);
  const notice = {
    id: randomUUID(),
    session_id: ctx.session_id,
    turn: String(ctx.turn || 1),
    time: kept[0]?.time ?? ctx.last_active_at,
    seq: 1,
    type: "system",
    content: { text: `导入时截断：仅保留最近 ${IMPORT_KEEP_EVENTS} 条事件` },
    metadata: { source: "import", import_source: ctx.import_source },
  };
  const renumbered = [notice, ...kept].map((event, index) => ({ ...event, seq: index + 1 }));
  return { events: renumbered, truncated: true };
}