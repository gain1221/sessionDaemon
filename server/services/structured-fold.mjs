// web/server/services/structured-fold.mjs
//
// Message-level read-side fold kernel (bubble unit unification, MR-A —
// spec 2026-09-18 §5.1/§5.2/§5.6). Pure function: a chrono (line-order)
// event array (raw old-log lines / future batched-increment lines / a mix)
// folds into an F1/F2/verbatim output array, mixed in anchor-line order.
//
// F1/F2 wire shapes (§5.1), per foldable message group:
//   F1 = { ...first-fragment-envelope, type: "assistant_message",
//          status: "streaming",
//          content: 契约⑤修订 —— 逐键回退、积累优先(积累非空键用积累;
//                     积累空键回退终态该键,typeof string 守卫),
//          metadata.truncated: OR(fragments) }        // 双键齐全,缺省空串
//   F2 = the chosen complete event, verbatim (empty shells included)
// Line slots: F1 occupies the group's FIRST fragment line's slot, F2 the
// CHOSEN complete line's slot (non-chosen completes emit nothing — 恒恰
// F1+F2, never one row per extra complete), verbatim rows their own slots —
// overall input line order (v3 anchor-line order; seq is a MIXED domain —
// task_* rows carry time-domain 1.78e12 values, assistant/tool_* carry
// session counters — so seq only orders WITHIN a group, never across rows).
//
// Rules (§5.2, one kernel shared by the read side now and MR-B later):
//   1. foldable ⟺ type === "assistant_message" && non-empty string
//      message_id && object content (client-same criterion) — everything
//      else passes through verbatim (incl. shape-2 string-content rows and
//      message_id-less assistant rows);
//   2. group by message_id (osc_id/agent_id-blind, §5.6); group-internal
//      stable ascending seq (missing/tied → input line order); duplicate
//      event ids count once (server defensive — first sighting wins);
//   3. complete selection is ORDER-INDEPENDENT (R3): the LATEST contentful
//      complete (object content with non-empty text/thinking) wins; empty
//      shells never override a contentful terminal; only shells → the
//      latest shell (status quo: concat fallback);
//   4. no complete → F1 only (streaming, concat) — a terminal is never
//      fabricated;
//   5. isolated complete (no streaming — defensive) → synthesize F1 from c
//      (content = c content or empty) + F2 verbatim: a complete is NEVER
//      orphaned downstream (硬发现 1). A truncated carrier does NOT
//      synthesize — its F1 content would be concat, there is nothing to
//      concat, so c degrades to a verbatim row (rule 6). Shape-2 rows never
//      reach here (rule 1 — not foldable, already verbatim);
//   6. F1.content = 契约⑤修订(逐键回退、积累优先):per key, 积累非空 →
//      积累;积累空 → 终态该键(仅 contentful 且非 truncated 终态,typeof
//      string 守卫);壳/截断载体/无终态 → 纯积累(a truncated terminal is
//      not a lossless source — 该形恒走积累,现状不变);
//   7. F1 envelope = the group's seq-min streaming fragment, field-by-field
//      (incl. metadata.osc_id); metadata.truncated = OR(all fragments).
//
// Error discipline (§5.2 read-side): malformed input never throws —
// non-array → [], non-object elements are skipped. Idempotent: same input,
// same output, no internal state.
//
// Design references:
//   docs/superpowers/specs/2026-09-18-bubble-unit-unification-design.md
//     §5.1 (F1/F2 shapes + anchor-line order) / §5.2 (rules 1-7 + error
//     handling) / §5.6 (osc_id zero-awareness) / §8-1
//   web/client/src/lib/observation-fold.ts — the client's mirror fold
//     (IsFoldableMessageEvent_ criterion, OR-truncated, dual content keys);
//     FoldStructuredEvents output must keep the two arms dual-shape
//     equivalent (§11 parity tests).

import { randomUUID } from "node:crypto";

/**
 * Fold a chrono (line-order) structured-event array into the message-level
 * F1/F2/verbatim output array. Pure; idempotent; never throws.
 *
 * @param {object[]|null|undefined} events
 * @returns {object[]}
 */
export function FoldStructuredEvents(events) {
  if (!Array.isArray(events)) return [];
  // Pass 1 — one slot per output-bearing line, in input line order.
  const groups = new Map();     // message_id → group record
  const slots = [];             // {kind:"row",event} | {kind:"f1",group} | {kind:"c2",group,event}
  const seen_ids = new Set();   // duplicate-line defense (first sighting wins)
  for (const event of events) {
    if (event === null || typeof event !== "object") continue;
    if (typeof event.id === "string" && event.id.length > 0) {
      if (seen_ids.has(event.id)) continue;
      seen_ids.add(event.id);
    }
    const message_id = FoldableMessageId_(event);
    if (message_id === null) {
      slots.push({ kind: "row", event });
      continue;
    }
    let group = groups.get(message_id);
    if (group === undefined) {
      group = { message_id, fragments: [], completes: [], f1_open: false, f2_open: false };
      groups.set(message_id, group);
    }
    if (event.status === "complete") {
      group.completes.push(event);
      slots.push({ kind: "c2", group, event });
    } else {
      group.fragments.push(event);
      if (!group.f1_open) {
        group.f1_open = true;
        slots.push({ kind: "f1", group });
      } // later fragment lines are absorbed — no slot of their own
    }
  }
  // R3 selection per group, BEFORE emission: latest contentful complete,
  // else the latest complete (shells-only status quo).
  for (const group of groups.values()) {
    group.chosen = ChooseComplete_(group.completes);
  }
  // Pass 2 — emit in line-slot order.
  const out = [];
  for (const slot of slots) {
    if (slot.kind === "row") {
      out.push(slot.event);
    } else if (slot.kind === "f1") {
      EmitF1_(slot.group, out);
    } else {
      const group = slot.group;
      // 恒恰 F1+F2: only the chosen complete emits (once), at ITS line slot.
      if (slot.event !== group.chosen || group.f2_open) continue;
      group.f2_open = true;
      if (!group.f1_open) {
        // Rule 5: isolated complete — synthesize F1 so the complete is never
        // orphaned. A truncated carrier degrades to its own verbatim row
        // (rule 6: nothing lossless to synthesize from, nothing to concat).
        if (slot.event.metadata?.truncated !== true) {
          out.push(SynthesizeF1FromComplete_(slot.event));
        }
      }
      out.push(slot.event);
    }
  }
  return out;
}

// --- Internal helpers (mirrors observation-fold.ts criterion) ---------------

// Non-empty message_id of a foldable assistant_message row, else null.
// Shape-2 (string content) rows are NOT foldable — they stay verbatim, the
// exact criterion the client applies (observation-fold.ts:54-61).
// K3 复用令(结构化存储 v2 §5.2):SessionDb 写路由 import 本定义 —— 单一
// 判据同源,禁止两处各写一份。
export function FoldableMessageId_(event) {
  if (event.type !== "assistant_message") return null;
  const message_id = event.message_id;
  if (typeof message_id !== "string" || message_id.length === 0) return null;
  if (typeof event.content !== "object" || event.content === null) return null;
  return message_id;
}

// ===========================================================================
// 零开放反向扫描收集器(spec 2026-09-18 §5.5)+ 分块装配驱动(§5.3 实现纪律)
// ===========================================================================
//
// 诚实不变量声明(§5.5):「seen 消息在 user_message 行之下不再现」是日志
// 结构经验不变量(回合指针语义 + 波并集覆盖实证),反向扫描局部不可判定;
// 本实现以回合边界释放落地,边界为**回合粒度**(全体零开放行的保守子集:
// 每条 user_message 行 / 文件头必零开放)。逐行 partition 测试锁死 fixture
// —— 若未来日志形态违反,partition 断言先红而非静默腐蚀。
//
// 停止线语义(§5.3/§5.4):K(msg_count)/字节(cold_bytes)只是**收集停止
// 线**—— 触到后下探继续,直到 open 集空(零开放行);交错波内无零开放行
// → 必须穿整波,唯一天然终止 = 文件头(hit_head)。advisory_bytes 超出只
// console.warn 一次,不改变语义(裁决①④)。
//
// 冷热切分(§5.3 快照窗):time_cut 传入时 row.time > cut → hot_rows(raw
// 原样原 id,绝不折叠);否则 cold_rows(折叠源)。页调用省略 time_cut →
// 全 cold。
//
// Y1 实现纪律(定案 a):CollectBackward_ 的装配循环在块间 await
// setImmediate 让出事件循环;storage 单调用(ReadChunk_)内全同步、Guard_
// 不跨块持有 —— yield 间隙的 tap flush Append 合法插入(§5.3 Q4),新写入
// time 必 > cut(采样先于预刷/尾读,R1-1),被冷段时间谓词排除。

/**
 * One backward-scan step: process `rows` (NEWEST → OLDEST order, the
 * reader's row order) into the mutable `state`, per §5.5. Pure with respect
 * to the input (mutates only state); chunk-incremental — the same state
 * accumulates across successive calls (the chunk-driven assembly shape).
 *
 * opts: { max_messages?, max_folded_bytes?, advisory_bytes?, time_cut? }
 * state (the MakeScanState_ shape):
 *   open          Map<message_id, lowest_sighting_start_byte>
 *   collected_rows  rows kept for this page/snapshot (newest→oldest order)
 *   msg_count       deduped message count within the collected range
 *   stop_row        boundary row when stopped (belongs to the page); null
 *                   while descending (threshold-crossed but not stopped)
 *   stop_line_hit   true iff a stop line was hit AND open was empty
 *   hot_rows / cold_rows  time_cut split (hot = raw verbatim; cold = fold源)
 *   cold_bytes      summed line_bytes of cold rows (folded-byte stop line)
 *   scan_bytes      summed line_bytes of all processed rows (advisory metric)
 *   warnings        count of advisory threshold breaches (warn once)
 *   stopped         true once a boundary row is taken (further rows ignored)
 */
export function ScanBackwardZeroOpen_(rows, state, opts) {
  if (!Array.isArray(rows) || rows.length === 0) return state;
  const max_messages = typeof opts?.max_messages === "number" ? opts.max_messages : null;
  const max_folded_bytes = typeof opts?.max_folded_bytes === "number" ? opts.max_folded_bytes : null;
  const advisory_bytes = typeof opts?.advisory_bytes === "number" ? opts.advisory_bytes : null;
  const time_cut = typeof opts?.time_cut === "number" ? opts.time_cut : null;
  for (const row of rows) {
    if (state.stopped) break;
    // Cold/hot split first — a hot row never enters the fold source nor the
    // folded-byte stop line (§5.3: hot = raw verbatim, margin-bounded).
    if (time_cut !== null && typeof row.time === "number" && row.time > time_cut) {
      state.hot_rows.push(row);
    } else {
      state.cold_rows.push(row);
      state.cold_bytes += row.line_bytes ?? 0;
    }
    state.scan_bytes += row.line_bytes ?? 0;
    state.collected_rows.push(row);
    const message_id = FoldableMessageId_(row.raw);
    if (message_id !== null) {
      if (!state.open.has(message_id)) {
        state.open.set(message_id, row.start_byte);
        state.msg_count += 1;
      } else {
        // Re-sighting deeper (older): track the LOWEST (oldest) sighting.
        if (row.start_byte < state.open.get(message_id)) {
          state.open.set(message_id, row.start_byte);
        }
      }
    } else if (row.type === "user_message") {
      state.open.clear();   // 回合边界释放 —— §5.5 经验不变量
    }
    // else: mid-stream verbatim (tool_call/task_*/tui_dialog) — no release.
    // 停止判定(每行处理后):停止线触到 且 open 空 → 取边界行(属本页)。
    const stop_line =
      (max_messages !== null && state.msg_count >= max_messages) ||
      (max_folded_bytes !== null && state.cold_bytes >= max_folded_bytes);
    if (stop_line && state.open.size === 0) {
      state.stop_line_hit = true;
      state.stop_row = row;
      state.stopped = true;
    }
  }
  // advisory:只 warn 一次,不改语义 —— warn 文本载明阈值,由 driver 补
  // session id(纯函数无 session 上下文)。
  if (advisory_bytes !== null && state.scan_bytes > advisory_bytes && state.warnings === 0) {
    state.warnings += 1;
  }
  return state;
}

/** Fresh scan state (the ScanBackwardZeroOpen_ state shape). */
export function MakeScanState_() {
  return {
    open: new Map(),
    collected_rows: [],
    msg_count: 0,
    stop_row: null,
    stop_line_hit: false,
    hot_rows: [],
    cold_rows: [],
    cold_bytes: 0,
    scan_bytes: 0,
    warnings: 0,
    stopped: false,
  };
}

/**
 * Backward-scan page/snapshot assembly driver (§5.5 + §5.3 Y1). Opens its
 * own reader when given storage + session_id (from_byte = Infinity → EOF;
 * a byte anchor → strictly before by line start), or accepts a ready reader
 * for injected tests. opts: { max_messages, max_folded_bytes,
 * advisory_bytes, time_cut?, session_id? }. Returns:
 *   { cold_events, hot_rows, next_offset, reached_begin, warnings }
 *   - cold_events: FoldStructuredEvents(cold rows reversed to line order);
 *   - hot_rows: rows in scan order (newest→oldest), raw verbatim ids;
 *   - next_offset: the boundary row's start_byte (null on head);
 *   - reached_begin: head_reached from the reader (file head semantics).
 * The assembly loop yields (setImmediate) between chunks — Y1 discipline.
 */
export async function CollectBackward_(source, opts = {}) {
  const reader = typeof source?.ReadChunk_ === "function" ? source : source.OpenBackwardLineReader_(opts.session_id, opts.from_byte ?? Infinity);
  const session_id = reader.session_id ?? opts.session_id ?? "unknown";
  const state = MakeScanState_();
  let hit_head = false;
  let last_chunk = null;
  try {
    for (;;) {
      const chunk = reader.ReadChunk_();
      last_chunk = chunk;
      ScanBackwardZeroOpen_(chunk.rows, state, opts);
      if (chunk.head_reached) hit_head = true;
      if (state.stopped || chunk.head_reached) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (state.warnings > 0) {
      console.warn(`CollectBackward_: scan bytes ${state.scan_bytes} exceeded advisory ${opts.advisory_bytes} (session ${session_id})`);
    }
  } finally {
    reader.Close_();
  }
  // Plan §5.5 optimization hint semantics: the boundary row is the file's
  // oldest data row (nothing earlier remains — the reader reached head and
  // the stop row is the oldest row it emitted) → hit_head-equivalent: the
  // two-state page semantics with next_offset null + reached_begin true,
  // avoiding a guaranteed-empty next-page round trip.
  const rows_emitted = last_chunk === null ? [] : last_chunk.rows;
  const stopped_at_head = state.stopped
    && hit_head
    && state.stop_row !== null
    && rows_emitted.length > 0
    && state.stop_row === rows_emitted[rows_emitted.length - 1];
  const cold_events = FoldStructuredEvents(ReverseRows_(state.cold_rows).map((row) => row.raw));
  return {
    cold_events,
    hot_rows: state.hot_rows,
    next_offset: state.stopped && !stopped_at_head ? state.stop_row.start_byte : null,
    // reached_begin: the scan consumed the whole window (nothing earlier
    // remains to page) — stopped mid-window by a stop line with content
    // below means more pages exist, even when the small-file reader reached
    // byte 0 in the same single chunk.
    reached_begin: (!state.stopped && hit_head) || stopped_at_head,
    warnings: state.warnings,
  };
}

// Line order = old → new; the scan collects newest → oldest → reverse.
function ReverseRows_(rows) {
  const out = [];
  for (let i = rows.length - 1; i >= 0; i -= 1) out.push(rows[i]);
  return out;
}

// A complete is contentful when its object content carries a non-empty
// text/thinking — empty shells are not (§5.2 rule 3).
// K3 复用令(结构化存储 v2 §5.2 终态化/覆盖):SessionDb import 本定义。
export function IsContentfulComplete_(event) {
  if (event.status !== "complete") return false;
  const content = event.content;
  if (typeof content !== "object" || content === null) return false;
  const text = typeof content.text === "string" ? content.text : "";
  const thinking = typeof content.thinking === "string" ? content.thinking : "";
  return text.length > 0 || thinking.length > 0;
}

// R3 order-independent selection: the latest contentful complete wins; an
// empty shell never overrides it; shells-only → the latest shell. Both
// "latest" trackers advance monotonically in line (chronological) order, so
// the result never depends on the carrier/shell interleaving.
function ChooseComplete_(completes) {
  let latest_contentful = null;
  let latest_shell = null;
  for (const candidate of completes) {
    if (IsContentfulComplete_(candidate)) latest_contentful = candidate;
    else latest_shell = candidate;
  }
  return latest_contentful ?? latest_shell;
}

// F1 at the group's first-fragment line slot: envelope = the seq-min
// streaming fragment verbatim; content = terminal ?? concat; truncated OR.
function EmitF1_(group, out) {
  const fragments = StableSortBySeq_(group.fragments);
  const envelope = fragments[0];
  out.push({
    ...envelope,
    type: "assistant_message",
    status: "streaming",
    content: F1Content_(fragments, group.chosen),
    metadata: OrTruncated_(envelope, fragments),
  });
}

// Rule 5 synthesis for an isolated complete: F1 from c's own envelope,
// status streaming, content = c content (dual keys, defaults "").
function SynthesizeF1FromComplete_(complete) {
  const content = complete.content;
  return {
    ...complete,
    type: "assistant_message",
    status: "streaming",
    content: {
      text: typeof content.text === "string" ? content.text : "",
      thinking: typeof content.thinking === "string" ? content.thinking : "",
    },
  };
}

// 契约⑤修订:逐键回退、积累优先 —— 积累非空键用积累;积累空键回退终态该键
// (typeof string 守卫);壳/截断载体/无终态 → 纯积累(规则 6,现状)。
function F1Content_(fragments, chosen) {
  let accumulated_text = "";
  let accumulated_thinking = "";
  for (const fragment of fragments) {
    const content = fragment.content;
    if (typeof content?.text === "string") accumulated_text += content.text;
    if (typeof content?.thinking === "string") accumulated_thinking += content.thinking;
  }
  const terminal_usable = chosen !== null
    && IsContentfulComplete_(chosen)
    && chosen.metadata?.truncated !== true; // 终态可用谓词不变,一字不改
  if (!terminal_usable) {
    return { text: accumulated_text, thinking: accumulated_thinking }; // 壳/截断/无终态 → 纯积累(现状)
  }
  const content = chosen.content;
  return {
    text: accumulated_text.length > 0 ? accumulated_text
      : (typeof content.text === "string" ? content.text : ""), // 积累空 → 终态该键(Y4 typeof string 守卫)
    thinking: accumulated_thinking.length > 0 ? accumulated_thinking
      : (typeof content.thinking === "string" ? content.thinking : ""),
  };
}

// metadata.truncated OR-union over ALL fragments, on the envelope's metadata
// (immutable by construction — only synthesize when some fragment carries it).
function OrTruncated_(envelope, fragments) {
  let truncated = false;
  for (const fragment of fragments) {
    if (fragment.metadata?.truncated === true) truncated = true;
  }
  if (!truncated) return envelope.metadata;
  return { ...envelope.metadata, truncated: true };
}

// Stable sort ascending by seq (missing/tied keep input order).
function StableSortBySeq_(rows) {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const sa = typeof a.row.seq === "number" ? a.row.seq : null;
      const sb = typeof b.row.seq === "number" ? b.row.seq : null;
      if (sa === null && sb === null) return a.index - b.index;
      if (sa === null) return 1;                  // missing seq sorts last
      if (sb === null) return -1;
      if (sa === sb) return a.index - b.index;    // tie → input order
      return sa - sb;
    })
    .map((entry) => entry.row);
}

// ===========================================================================
// (t-b1) MR-B 写侧增量累积器 —— spec 2026-09-18 §5.2 签名块 / §7 机制段
// (D1 全文)。与 FoldStructuredEvents 同一条规则内核:吸收判据 =
// FoldableMessageId_(本模块单一定义,禁止两处各写一份)—— 内核会折叠的行,
// 累积器吸收;内核 verbatim 直通的行,累积器同引用原样直通。
//
// Append(events) 按到达序返回**当次需落盘的行数组**;TakeSnapshot() 产出当前
// 折叠视图(每活跃消息一条 minted 增量形态行,纯视图不改内部状态 —— shutdown
// / session-stop drain 落盘用,t-b5)。
//
// 增量行形态(D1/§7):同 message_id、status "streaming"、content={text:增量段,
// thinking:增量段} 双键、fresh id + 单调续接 seq、time=now_()(≥ 全部被吸收
// 片段时间 —— 冷段时间谓词零骑跨)、metadata = 信封 metadata + 本段 truncated
// OR。增量行即 streaming 片段,读侧同一条规则消化(D2 结构性:零格式检测、
// 零迁移标记)。
//
// 阈值落盘(≥32KB / 距上次落盘 ≥10s,先触即落,t-b3);终态路径(t-b4:载体
// verbatim / 空壳合成 / 重复 no-op / 孤立直通);消费式 drain(t-b5:shutdown 链
// 与会话停把每活跃消息 pending 落成尾部增量行,无终态);raw 环(t-b6:热段源
// 切 tap 侧 —— 增量行携带 minted id + 聚合内容,不含客户端 id 闸需要的原始
// 片段 id;pending 段盘上无行,环是其唯一快照通道)。
// ===========================================================================

// 增量行内存 bound 默认值(D1「每 ~10s 或累计 ~32KB」,§14-5 参数定案)。
const ACCUMULATOR_MAX_PENDING_BYTES = 32 * 1024;
const ACCUMULATOR_FLUSH_INTERVAL_MS = 10_000;
// 已落盘环单元保留窗(t-b6,§7 咬合块):默认 2s ≫ 250ms 快照热 margin ——
// margin 窗内的原事件在环上必然仍在(修剪只回收远老于 margin 的单元)。
const ACCUMULATOR_RING_RETENTION_MS = 2_000;
// pending 单元墙钟陈旧界(2026-11-19 幽灵消息事故):pending 单元「恒热」的
// 前提是它仍在流 —— 完成帧丢失的消息会永久 pending,环是其唯一快照通道,于是
// 每次快照都把几小时前的旧文本当「最新热段」重演,客户端 open-tail 折叠把它
// 拼进当前气泡(实测:10:39 的 MR 报告混进 16:33 的答复尾)。5 分钟与项目既有
// COMPACT_STALE_MS 同档 —— 远长于任何真实落盘/心跳间隔(10s 落盘窗),又远短于
// 一次跨时段的会话停顿。越界只约束**热段可见性**(环单元与累积状态原样保留,
// drain 仍按「不丢数据」落盘);新片段到达刷新 wall-clock 即恢复。
const ACCUMULATOR_PENDING_STALE_MS = 5 * 60 * 1000;

/**
 * 事件序列化字节计量 —— 热预算(HotEvents_ budget)与快照全窗 cap
 * (session-snapshot.mjs CapStructuredEvents_)必须用**同一把尺**:预算用近似
 * 值而 cap 用精确 JSON 序列化,则预算放行的热段仍会被 cap 逐事件裁剪,界就
 * 白设。由 session-snapshot.mjs 导入复用(依赖方向:snapshot → fold 已存在)。
 */
export function SerializedEventBytes_(event) {
  return Buffer.byteLength(JSON.stringify(event), "utf8");
}

/**
 * MR-B 写侧增量累积器:按 message_id 聚合;Append 吸收直播事件;TakeSnapshot()
 * 产出当前折叠视图(drain/终态合成用);内部持有每消息待落盘增量。
 *
 * opts: { now_?, make_id_?, max_pending_bytes?, flush_interval_ms?,
 *          ring_retention_ms?, pending_stale_ms? } —
 *   now_/make_id_:调度注入(tap 侧捕获进 entry,测试注入假钟/定 id),
 *   缺省 Date.now / randomUUID;max_pending_bytes / flush_interval_ms:增量
 *   落盘阈值(先触即落),缺省 32KB / 10s(§14-5);ring_retention_ms:已落盘
 *   环单元保留窗,缺省 2s(≫ 250ms 快照热 margin);pending_stale_ms:pending
 *   单元热段陈旧界(静默越界不再热服),缺省 5min(见常量注释)。
 *
 * @returns {{ Append(events: object[]): object[], TakeSnapshot(): object[], Drain_(): object[], HotEvents_(cut: number, budget?: {max_events: number, max_bytes: number} | null, suppress?: Set<string> | null): object[] }}
 */
export function CreateFoldAccumulator(opts = {}) {
  const now_ = typeof opts?.now_ === "function" ? opts.now_ : Date.now;
  const make_id_ = typeof opts?.make_id_ === "function" ? opts.make_id_
    : () => randomUUID();
  const max_pending_bytes = typeof opts?.max_pending_bytes === "number"
    ? opts.max_pending_bytes : ACCUMULATOR_MAX_PENDING_BYTES;
  const flush_interval_ms = typeof opts?.flush_interval_ms === "number"
    ? opts.flush_interval_ms : ACCUMULATOR_FLUSH_INTERVAL_MS;
  const ring_retention_ms = typeof opts?.ring_retention_ms === "number"
    ? opts.ring_retention_ms : ACCUMULATOR_RING_RETENTION_MS;
  const pending_stale_ms = typeof opts?.pending_stale_ms === "number"
    ? opts.pending_stale_ms : ACCUMULATOR_PENDING_STALE_MS;

  // t-b6 raw 环(到达序单元序列,§7 咬合块)—— 快照热段的原始事件源:
  //   raw  { event, ring_at }             verbatim/载体/迟到/孤立:盘行 = 事件
  //                                       自身,热 iff typeof time === "number"
  //                                       && time > cut(镜像 ScanBackwardZeroOpen_
  //                                       冷热谓词,非数 time 走冷侧);
  //   seg  { events, flushed_at, ring_at, touched_at }
  //                                       一条增量行的 foldable 片段;
  //                                       flushed_at = 覆盖增量行 time
  //                                       (null = pending)。热 iff
  //                                       (pending && 未越 pending_stale_ms)
  //                                       || flushed_at > cut —— 整行粒度:增量行
  //                                       在 cut 热侧 ⇔ 盘上同侧 ⇔ 冷段必不含,
  //                                       跨 cut 不可拆分(同一碎片冷热双服 =
  //                                       读侧双拼接);pending 在**流**期间恒热
  //                                       (盘上无行,环是其唯一快照通道),静默
  //                                       越界即视作完成帧丢失的僵尸、退出热段
  //                                       (touched_at = 最近一次吸收片段的
  //                                       wall-clock)。
  //   term { event, flushed_at, ring_at }  空壳 complete 的合成终态组;覆盖行 =
  //                                       合成终态行(flushed_at = 其 time);
  //                                       直服 CLI shell 原事件(id 闸输入面)。
  // 修剪:非 pending 单元按 ring_retention_ms 回收;pending 单元豁免 —— 盘上
  // 无行(其量已被 32KB 阈值界定)。ring_at = 单元到达 wall-clock(修剪判据)。
  const ring = [];

  // message_id → per-message 状态(交错并发消息各自独立累积,§5.5 波):
  //   envelope            首片段 verbatim 引用(信封逐字段来源;绝不改动)
  //   pending_text/thinking     本段增量拼接(阈值/终态时清零)
  //   pending_bytes       本段 UTF-8 字节数(32KB bound 的计量,吸收后计)
  //   segment_truncated   本段被吸收片段的 truncated OR
  //   last_flush_at       上次落盘 wall-clock(10s 窗计量;消息起步=首片段)
  //   last_seq / has_seq_domain / last_inc_seq   seq 单调续接记账
  //   terminated          终态已落(其后 complete no-op / 迟到片段直通)
  const messages = new Map();

  function Absorb_(state, event) {
    // t-b6:片段进当前开放 seg 单元(无则开新单元 —— 上一次 FlushPending_ 已
    // 关闭旧单元)。单元与 pending 段同生命周期:段落盘时整单元关閉。
    if (state.ring_unit === null) {
      state.ring_unit = {
        kind: "seg", events: [], flushed_at: null, ring_at: now_(), touched_at: now_(),
      };
      ring.push(state.ring_unit);
    }
    state.ring_unit.events.push(event);
    state.ring_unit.touched_at = now_();   // pending 陈旧界判据(见常量注释)
    const content = event.content;
    if (typeof content?.text === "string" && content.text.length > 0) {
      state.pending_text += content.text;
      state.pending_bytes += Buffer.byteLength(content.text, "utf8");
    }
    if (typeof content?.thinking === "string" && content.thinking.length > 0) {
      state.pending_thinking += content.thinking;
      state.pending_bytes += Buffer.byteLength(content.thinking, "utf8");
    }
    if (event.metadata?.truncated === true) state.segment_truncated = true;
    if (typeof event.seq === "number") {
      state.has_seq_domain = true;
      if (state.last_seq === null || event.seq > state.last_seq) {
        state.last_seq = event.seq;
      }
    }
  }

  // 本段先行落盘:mint 增量行 + 清段(pending/字节/OR 归零、续接记账、
  // 10s 窗重置)。空段自 no-op —— 字节/时间/终态/drain 四路共用。
  function FlushPending_(state, rows) {
    if (state.pending_text.length === 0 && state.pending_thinking.length === 0) {
      return;
    }
    const row = MintRow_(state);
    rows.push(row);
    // t-b6:覆盖单元以增量行 time 关闭 —— 冷侧谓词(盘行 time ≤ cut 入冷折叠)
    // 与环排除谓词(flushed_at ≤ cut 不热服)完全镜像,零双服零丢片。
    if (state.ring_unit !== null) {
      state.ring_unit.flushed_at = row.time;
      state.ring_unit = null;
    }
    state.pending_text = "";
    state.pending_thinking = "";
    state.pending_bytes = 0;
    state.segment_truncated = false;
    if (row.seq !== undefined) state.last_inc_seq = row.seq;
    state.last_flush_at = row.time;
  }

  // 本段增量行(也是 TakeSnapshot 的折叠视图行形态)。
  function MintRow_(state) {
    const row = {
      ...state.envelope,
      id: make_id_(),
      status: "streaming",
      content: { text: state.pending_text, thinking: state.pending_thinking },
      time: now_(),
      metadata: SegmentMetadata_(state),
    };
    if (state.has_seq_domain) row.seq = NextSeq_(state);
    return row;
  }

  // 合成终态行(空壳唯一 complete,旧 CLI/中断尾):content=尾部段、恒标注
  // truncated:true(尾部段非全文,读侧规则 6 回退拼接全部增量行=全文)。
  // 尾部段参数显式传入 —— 调用方在 FlushPending_ 清段前捕获。
  function MintTerminal_(state, tail_text, tail_thinking) {
    const base = state.envelope.metadata;
    const { truncated: _dropped, ...rest } = base ?? {};
    const row = {
      ...state.envelope,
      id: make_id_(),
      status: "complete",
      content: { text: tail_text, thinking: tail_thinking },
      time: now_(),
      metadata: { ...rest, truncated: true },
    };
    if (state.has_seq_domain) row.seq = NextSeq_(state);
    return row;
  }

  // 信封 metadata + 本段 truncated OR。信封自身(首片段)的 truncated 已随
  // 首段计入 OR;后续段剥离该继承,只携带自己的 OR —— 全组 OR 由读侧
  // OrTruncated_ 在增量行集合上重组,语义等价(§5.2 规则 7)。
  function SegmentMetadata_(state) {
    const base = state.envelope.metadata;
    if (!state.segment_truncated) {
      if (base?.truncated === true) {
        const { truncated: _dropped, ...rest } = base;
        return rest;
      }
      return base;
    }
    return { ...base, truncated: true };
  }

  // 单调续接:片段 seq 域与已发增量行 seq 之上的下一个值(t-b3 落盘时记账
  // last_inc_seq;视图 mint 纯读不推进)。
  function NextSeq_(state) {
    const base = Math.max(
      state.last_seq ?? -Infinity,
      state.last_inc_seq ?? -Infinity,
    );
    return base + 1;
  }

  // t-b6:verbatim/载体/迟到/孤立直通行入环(raw 单元 —— 盘行 = 事件自身)。
  function PushRawUnit_(event) {
    ring.push({ kind: "raw", event, ring_at: now_() });
  }

  // t-b6 修剪:非 pending 单元按保留窗回收(2s ≫ 250ms margin,热窗覆盖充
  // 裕);pending 单元豁免 —— 盘上无行,环是其唯一快照通道。Append 尾部单
  // 点调用;HotEvents_ 纯读不隐式改环。
  function PruneRing_() {
    const horizon = now_() - ring_retention_ms;
    for (let i = ring.length - 1; i >= 0; i -= 1) {
      const unit = ring[i];
      if (unit.kind !== "raw" && unit.flushed_at === null) continue;
      if (unit.ring_at < horizon) ring.splice(i, 1);
    }
  }

  /**
   * 吸收一批直播事件(到达序),返回当次需落盘的行数组。非 foldable 事件
   * 同引用 verbatim 直通(D1:逐条 verbatim 落盘路径不动);foldable streaming
   * 吸收不出行(阈值/终态时以增量行/终态行出);foldable complete 走终态
   * 路径(载体 verbatim / 空壳合成 / 重复 no-op / 孤立直通)。畸形输入不抛:
   * 非数组 → [];null/非对象元素跳过。
   */
  function Append(events) {
    if (!Array.isArray(events)) return [];
    const rows = [];
    for (const event of events) {
      if (event === null || typeof event !== "object") continue;
      const message_id = FoldableMessageId_(event);
      if (message_id === null) {
        rows.push(event);
        PushRawUnit_(event);
        continue;
      }
      let state = messages.get(message_id);
      if (event.status === "complete") {
        // 孤立 complete(未跟踪消息):verbatim 直通 —— 消息片段可能在前一
        // 进程的盘上日志(重启跨进程),读侧与旧片段组内拼接/规则 5 合成,
        // 终态永不孤儿。本进程累积器外无状态可合成。
        if (state === undefined) {
          rows.push(event);
          PushRawUnit_(event);
          continue;
        }
        // 终态后重复 complete(实证序:载体先/空壳后;合成后再到)→ no-op
        // 不落盘 —— 每消息恰一条终态行(纵深防御:即使各落一行,读侧规则
        // 3 contentful 恒胜也使其无害)。
        if (state.terminated) continue;
        // complete 自身 seq 域记账(合成终态续接在其上)。
        if (typeof event.seq === "number") {
          state.has_seq_domain = true;
          if (state.last_seq === null || event.seq > state.last_seq) {
            state.last_seq = event.seq;
          }
        }
        // 末段先行落盘(防御:载体 truncated 时读侧规则 6 拼接的完整底料)。
        const tail_text = state.pending_text;
        const tail_thinking = state.pending_thinking;
        FlushPending_(state, rows);
        const term_row = IsContentfulComplete_(event)
          // 载体(MR-C):CLI 终态行 verbatim(原始 id/内容,不截断 —— CLI
          // 标注 truncated 则读侧规则 6 回退拼接增量行)。
          ? event
          // 空壳(旧 CLI/中断尾):累积器合成终态 —— content=尾部段、恒标注
          // truncated:true。全文=已累积拼接的 D1 语义由读侧规则 6 拼接全部
          // 增量行达成(32KB 内存 bound 禁止累积器持有全文);尾部段在盘上
          // 另有增量行,双写有界 ≤32KB 且读侧忽略。B 日志永不落 CLI 原始
          // 空壳行(无标注空壳 complete 只存在于 B 上线前存量日志)。
          : MintTerminal_(state, tail_text, tail_thinking);
        rows.push(term_row);
        // t-b6 环单元:载体 → raw(盘行 = 事件自身,time 谓词);空壳 → term
        // (覆盖行 = 合成终态,flushed_at 谓词;直服 CLI shell 原事件)。
        if (term_row === event) {
          PushRawUnit_(event);
        } else {
          ring.push({ kind: "term", event, flushed_at: term_row.time, ring_at: now_() });
        }
        // 防御:空段终态(FlushPending_ no-op)下残留的开放 seg 单元随终态行
        // 关闭 —— 恒 pending 会豁免修剪(泄漏);其片段盘上无行,关闭后热窗
        // 仍按终态行侧直服。
        if (state.ring_unit !== null) {
          state.ring_unit.flushed_at = term_row.time;
          state.ring_unit = null;
        }
        state.terminated = true;
        continue;
      }
      if (state === undefined) {
        state = {
          envelope: event,
          pending_text: "",
          pending_thinking: "",
          pending_bytes: 0,
          segment_truncated: false,
          last_flush_at: now_(),
          last_seq: null,
          has_seq_domain: false,
          last_inc_seq: null,
          terminated: false,
          ring_unit: null,
        };
        messages.set(message_id, state);
      } else if (state.terminated) {
        // 终态后迟到片段:verbatim 直通保数据(直播已见,盘不缺 —— 铁律);
        // 读侧组内吸收无害(载体非 truncated 恒胜 / 合成态拼接含它)。
        rows.push(event);
        PushRawUnit_(event);
        continue;
      } else if (now_() - state.last_flush_at >= flush_interval_ms) {
        // 10s 先触即落:距上次落盘 ≥ 间隔 → 旧段在新事件到达位**先行**落盘
        // (段-窗对齐,新事件不混入旧段);空段自 no-op。
        FlushPending_(state, rows);
      }
      Absorb_(state, event);
      if (state.pending_bytes >= max_pending_bytes) {
        // 32KB 先触即落:吸收后计量,≥ 阈值 → 含本事件的整段落盘
        // (per-message 内存 bound:每次 Append 后 pending 恒 < 阈值)。
        FlushPending_(state, rows);
      }
    }
    PruneRing_();
    return rows;
  }

  /**
   * 当前折叠视图:每活跃(未终态)消息(有待落盘增量)一条 minted 增量形态
   * 行,按首片段到达序。纯视图 —— 不改内部状态、不消耗 pending(重复调用
   * 产出等价视图,仅 id 不同);drain 把返回行落盘(t-b5)。已终态消息排除
   * (终态行已落,尾部已清)。
   */
  function TakeSnapshot() {
    const rows = [];
    for (const state of messages.values()) {
      if (state.terminated) continue;
      if (state.pending_text.length === 0 && state.pending_thinking.length === 0) {
        continue;
      }
      rows.push(MintRow_(state));
    }
    return rows;
  }

  /**
   * 消费式 drain(t-b5,§7 正常重启段):每活跃(未终态)消息的 pending 段
   * 落成恰一条尾部增量行(无终态 —— 消息未完,读侧按 streaming 折叠,与
   * 今日中断消息渲染一致),按首片段到达序;pending 清零。**消费式**是防
   * 双写关键:shutdown 链 drain(FlushAllStructuredTaps_)后 KillAll 触发的
   * session teardown 再 drain(CleanupStructuredTap_)零产出(双写 = 读侧
   * 重复拼接);drain 后新到字节起新段照常累积(对新数据无损)。已终态
   * 消息跳过(终态行已落,尾部已清)。SIGKILL/断电丢 ≤10s/32KB 尾巴是
   * D1 已裁决接受项 —— drain 只覆盖正常关闭路径。
   */
  function Drain_() {
    const rows = [];
    for (const state of messages.values()) {
      if (state.terminated) continue;
      FlushPending_(state, rows);
    }
    return rows;
  }

  /**
   * t-b6 快照热段视图:margin 窗(cut = 请求到达 − 250ms)的原始事件,到达
   * 序。raw 单元按事件自身 time 谓词(镜像 ScanBackwardZeroOpen_ 冷热切分,
   * 非数 time 走冷侧);seg/term 单元按增量行粒度 —— pending 在流期间恒热
   * (盘上无行),静默超过 pending_stale_ms 判为完成帧丢失的僵尸、退出热段;
   * flushed_at > cut 整行热(盘上覆盖行同侧,冷段必不含 ⇒ 零双服),跨 cut
   * 增量行不可拆分(同一碎片冷热双服 = 读侧双拼接)。minted id 永不出现 ——
   * 直服原事件(id 闸输入面)。纯读:不改环、不修剪、不消耗 pending。
   *
   * budget(drift Y1 修复,2026-09-18):{ max_events, max_bytes } —— 热段单独
   * 不得超过快照全窗 cap 两界。B 后热段 = margin 窗 + 全部 pending 段:每段
   * content ≤32KB,但 char 粒度洪泛下 ~936 事件/段、serialized ≈200KB,N 并发
   * pending 可使热段独占越界,全窗 cap 的 newest 后缀将在热段内部逐事件盲裁
   * (劈开 pending 段 —— 被裁片段盘上无行,载荷中段缺口)。预算在**环单元粒度**
   * 从最老端整段丢弃:有界、显式、自愈(被丢段 ≤10s/32KB 或已落盘,下次快照
   * 冷段折出)。预算 = cap 值(同一 SerializedEventBytes_ 计量)⇒ 超限时冷段先
   * 让位(cap 恒从最老 = 冷侧裁起),预算内热段永不进 cap 裁剪面 —— §5.3
   * 「热段在最新侧永不丢」在 B 世代保持。单单元独越预算 → 整单元丢弃(镜像
   * cap「单事件独越界亦丢」,无 keep-at-least-one 下限)。null = 不设预算。
   *
   * suppress(MR③ t-c4,spec v2 §7.3 S3 —— 快照 DB 分支的消息接缝 = 读时
   * 行边界):Set<message_id> = messages 表组键全集(t-c5 调用方 SELECT
   * message_id FROM messages)。组键 ∈ suppress 的消息其**已 flush** 单元
   * (seg/term)与 foldable raw 单元(载体/孤立 complete/迟到片段)一律抑制
   * —— 覆盖行已在 DB(messages.text/thinking/complete_json),冷段整行冷服,
   * 热服即双拼;**pending 单元(flushed_at === null)恒保留** —— 盘上无行,
   * 环是其唯一快照通道;非 foldable raw 事件(user/tool 等)不受 suppress
   * 影响 —— events 接缝 = 不可变 time 谓词(DB events 轨按行 time 冷热切
   * 分,镜像零双服零丢片);truncated 孤立载体在 DB 走 events 轨(§5.2
   * rule-5 例外)→ 组键不在 messages 全集 → 不受影响。抑制不看 flushed_at
   * vs cut:行级接缝取代段级时间接缝(消息在 DB 无时间谓词,整行冷服)。
   * null = 不抑制(现行为,additive —— drift-Y1 budget 参数同形)。
   */
  function HotEvents_(cut, budget = null, suppress = null) {
    // 到达序热单元(raw/seg/term → 片段数组),最老 → 最新。
    const units = [];
    for (const unit of ring) {
      if (unit.kind === "raw") {
        const time = unit.event.time;
        if (!(typeof time === "number" && time > cut)) continue;
        // S3:foldable raw(载体/孤立/迟到)组键 ∈ suppress → 抑制(内容在
        // messages 行);非 foldable(组键 null,has 恒 false)不受影响。
        if (suppress !== null && suppress.has(FoldableMessageId_(unit.event))) {
          continue;
        }
        units.push([unit.event]);
      } else {
        // 墙钟陈旧界(2026-11-19 幽灵消息事故):pending 单元的「恒热」是有
        // 条件的 —— 它必须在流。完成帧丢失的消息永远收不到终态,若照旧恒热,
        // 每次快照都会把这份几小时前的旧文本当作热段尾部的最新内容重演
        // (客户端 open-tail 折叠 ⇒ 拼进当前气泡)。判据是 wall-clock(不是
        // event.time:CLI 时钟与服务器时钟无关),新片段到达即刷新。
        if (unit.flushed_at === null) {
          if (now_() - (unit.touched_at ?? unit.ring_at) > pending_stale_ms) continue;
        } else if (!(unit.flushed_at > cut)) {
          continue;
        }
        // S3:已 flush 的 seg/term,组键 ∈ suppress → 抑制(覆盖行在 DB);
        // pending(flushed_at === null)保留(盘上无行 —— 已在上方过陈旧界)。
        // 组键:seg 取首片段(同段同消息),term 取其直服 shell 原事件。
        if (suppress !== null && unit.flushed_at !== null
          && suppress.has(FoldableMessageId_(unit.kind === "seg" ? unit.events[0] : unit.event))) {
          continue;
        }
        units.push(unit.kind === "seg" ? unit.events : [unit.event]);
      }
    }
    if (budget !== null) {
      // 双界计量(事件数 + SerializedEventBytes_),从最老端整段 shed 至界内。
      let total_events = 0;
      let total_bytes = 0;
      const unit_bytes = [];
      for (const unit_events of units) {
        total_events += unit_events.length;
        let bytes = 0;
        for (const e of unit_events) bytes += SerializedEventBytes_(e);
        unit_bytes.push(bytes);
        total_bytes += bytes;
      }
      let kept_from = 0;
      while (
        kept_from < units.length &&
        (total_events > budget.max_events || total_bytes > budget.max_bytes)
      ) {
        total_events -= units[kept_from].length;
        total_bytes -= unit_bytes[kept_from];
        kept_from += 1;
      }
      if (kept_from > 0) units.splice(0, kept_from);
    }
    const out = [];
    for (const unit_events of units) out.push(...unit_events);
    return out;
  }

  return { Append, TakeSnapshot, Drain_, HotEvents_ };
}
