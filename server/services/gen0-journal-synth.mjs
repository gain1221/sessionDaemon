// web/server/services/gen0-journal-synth.mjs — 纯函数,无 ctx 无 fs(输入
// journal 文本)。gen-0 迁移的 journal 数据面:解析 + user-authored 门 +
// 三路合并(spec §5.3,synthesize.py pass0/1 同口径)+ 事件合成
// (spec §5.4/§3-2 事件形状铁律,synthesize.py pass2/3 同口径)。

import { randomUUID } from "node:crypto";

const JUNK_TAGS = [
  "local-command-stdout", "local-command-stderr", "bash-stdout",
  "bash-stderr", "task-notification", "tick",
];                                  // 与 observation-grouping.ts:82-89 / synthesize.py:57 同集
const TEAMMATE_MESSAGE_TAG = "teammate-message";   // 前缀匹配,无闭括号 ">"(grouping.ts:92)

export function IsUserAuthoredJournalText_(text) {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (t.length === 0) return false;
  if (JUNK_TAGS.some((tag) => t.includes(`<${tag}>`))) return false;
  if (t.includes(`<${TEAMMATE_MESSAGE_TAG}`)) return false;
  return true;
}

/** 逐行 JSON.parse;坏行计数跳过,永不抛。 */
export function ParseJournalEntries_(journal_text) {
  const entries = [];
  let bad_lines = 0;
  if (typeof journal_text !== "string") return { entries, bad_lines: 0 };
  for (const line of journal_text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rec;
    try { rec = JSON.parse(trimmed); } catch { bad_lines += 1; continue; }
    if (rec && typeof rec === "object") entries.push(rec);
    else bad_lines += 1;
  }
  return { entries, bad_lines };
}

function ParseTimeMs_(iso) {          // D8:Date.parse 已验证与 Python ts_ms 逐 ms 一致
  if (typeof iso !== "string") return NaN;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
}

function ToolResultText_(cc) {        // synthesize.py:141-148 同规则
  if (typeof cc === "string") return cc;
  if (Array.isArray(cc)) {
    return cc.filter((x) => x && typeof x === "object" && x.type === "text")
      .map((x) => x.text || "").join("\n");
  }
  return String(cc);
}

/**
 * 三路合并输出(synthesize.py pass1/pass2 数据面,不做 wire 成形)。
 * @returns {{ user_messages: {time,text}[],
 *             tool_results: {time,tool_use_id,text}[],   // text 未 StripAnsi(发射期才 strip)
 *             assistant_messages: {mid,time,text,thinking,tool_uses}[],
 *             bad_lines: number }}
 * assistant.time = 该 mid 最后一有效行 ts(synthesize.py:171);
 * text/thinking = 各块按行序 ''.join;tool_uses 原块收集;mid 首见序保序。
 */
export function MergeJournalMessages_(entries) {
  const user_messages = [];
  const tool_results = [];
  const assistant_messages = [];
  let bad_lines = 0;
  const asst_lines = new Map();      // mid -> group
  const asst_order = [];             // mid 首见序

  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    if (e.type === "user") {
      const content = e.message?.content;
      if (typeof content === "string") {
        if (!IsUserAuthoredJournalText_(content)) continue;
        const time = ParseTimeMs_(e.timestamp);
        if (!Number.isFinite(time)) { bad_lines += 1; continue; }
        user_messages.push({ time, text: content });
      } else if (Array.isArray(content)) {
        const time = ParseTimeMs_(e.timestamp);
        if (!Number.isFinite(time)) { bad_lines += 1; continue; }
        for (const b of content) {
          if (!b || typeof b !== "object" || b.type !== "tool_result") continue;
          tool_results.push({ time, tool_use_id: b.tool_use_id, text: ToolResultText_(b.content) });
        }
      }
    } else if (e.type === "assistant") {
      const mid = e.message?.id;
      if (!mid) continue;                          // 无 mid 行静默跳过(synthesize.py:121)
      const time = ParseTimeMs_(e.timestamp);
      if (!Number.isFinite(time)) { bad_lines += 1; continue; }
      let group = asst_lines.get(mid);
      if (!group) {
        group = { times: [], text_parts: [], think_parts: [], tool_uses: [] };
        asst_lines.set(mid, group);
        asst_order.push(mid);
      }
      group.times.push(time);
      const blocks = e.message?.content;
      if (!Array.isArray(blocks)) continue;
      for (const b of blocks) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "text" && b.text) group.text_parts.push(b.text);
        else if (b.type === "thinking" && b.thinking) group.think_parts.push(b.thinking);
        else if (b.type === "tool_use") group.tool_uses.push(b);
      }
    }
    // system / queue-operation / last-prompt / attribution-snapshot /
    // file-history-snapshot / summary 等:静默跳过
  }

  for (const mid of asst_order) {
    const g = asst_lines.get(mid);
    assistant_messages.push({
      mid,
      time: g.times[g.times.length - 1],
      text: g.text_parts.join(""),
      thinking: g.think_parts.join(""),
      tool_uses: g.tool_uses,
    });
  }
  return { user_messages, tool_results, assistant_messages, bad_lines };
}

// --- t-2:事件合成 + StripAnsi + 稳定排序(spec §5.4/§3-2,D1/D11/D12) ----

// synthesize.py:65 逐字移植:CSI / OSC(bel 终止) / 单 ESC
const ANSI_RE = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b./g;

export function StripAnsi_(text) {
  if (typeof text !== "string") return "";
  return text.replace(ANSI_RE, "");
}

/**
 * journal 文本 → 全量 wire 形事件列表。事件字面 key 序 {id, session_id,
 * turn:"0", time, seq, type, content, …extras}(synthesize.py ev() 同序)。
 * seq 发射期赋值 0..N-1,先赋后排(D1 ⇒ 文件内不单调)。永不抛。
 * metadata 仅 assistant_message / tool_call 携带(D11)。
 */
export function SynthesizeJournalEvents_(journal_text, session_id) {
  const { entries, bad_lines: parse_bad } = ParseJournalEntries_(journal_text);
  const merged = MergeJournalMessages_(entries);
  const bad_lines = parse_bad + merged.bad_lines;

  const items = [];                    // {time, order, event}
  let order = 0;
  let seq = 0;
  const add = (time, event) => { items.push({ time, order, event }); order += 1; };
  const ev = (type_, time, content, extras) => {
    const e = { id: randomUUID(), session_id, turn: "0", time, seq, type: type_, content };
    seq += 1;
    return Object.assign(e, extras || {});
  };

  // pass 1(D12 发射序):user + tool_result,文件序
  for (const u of merged.user_messages) {
    add(u.time, ev("user_message", u.time, { text: u.text }));
  }
  for (const tr of merged.tool_results) {
    add(tr.time, ev("tool_result", tr.time, { tool_result: StripAnsi_(tr.text), tool_use_id: tr.tool_use_id }));
  }
  // pass 2:assistant 消息,mid 首见序;fragment 先 marker 后(D11/D12)
  for (const m of merged.assistant_messages) {
    if (m.text || m.thinking) {
      add(m.time, ev("assistant_message", m.time, { text: m.text, thinking: m.thinking },
        { message_id: m.mid, status: "streaming", metadata: { source: "claude_cli" } }));
      add(m.time, ev("assistant_message", m.time, {},
        { message_id: m.mid, status: "complete", metadata: { source: "claude_cli" } }));
    }
    for (const b of m.tool_uses) {
      add(m.time, ev("tool_call", m.time, { tool_name: b.name, tool_args: {}, tool_use_id: b.id },
        { metadata: { source: "claude_cli" } }));
    }
  }

  items.sort((a, b) => a.time - b.time || a.order - b.order);   // ES2019 稳定
  return { events: items.map((x) => x.event), bad_lines };
}
