// web/server/services/session-snapshot.mjs
//
// Build outbound session-snapshot messages. A snapshot bundles the session
// metadata with the rendered tail of the session's raw byte stream.
//
// Design reference:
//   docs/superpowers/specs/2026-06-02-session-management-redesign-design.md
//     §4.3 Snapshot pipeline
//     §4.5.4 Protocol changes
//     §4.7 Reconnect / batched-data race handling
//   docs/superpowers/specs/2026-09-18-bubble-unit-unification-design.md
//     §5.3 (cold/hot two-segment window + triple bounds + R1-1 cut
//     sampling) / §8-1 / §11-1
//
// Behavior:
//   - storage_gen "structured" sessions (2026-09-17 spec §5.4 / H4 + §5.3
//     2026-09-18): the structured.log window IS the snapshot — collected
//     backward through CollectBackward_ with a time_cut, data="", after
//     draining the session's pending 16ms structured tap batch (Y1). Every
//     other session reads bytes from SessionStorage.ReadTail (the boot
//     migration populated raw.log for legacy sessions; fresh compat sessions
//     populate it via Append). There is no scrollback fallback.
//   - MakeSnapshot calls DrainPendingData first (§4.3 / §4.7) so the tail
//     reflects bytes that the 16ms batch hasn't flushed yet.
//   - MakeSnapshot re-parses the ORIGINAL raw tail (before RenderForClient)
//     for OSC 9997 structured events and attaches them behind the §4.3
//     threshold (tail yielded events OR the live tap ever saw one), gated to
//     the sessionDae backend + structured_render flag. The raw `data` render is
//     untouched (no-session-loss iron rule); the attach is capped (8000
//     events / 512KB serialized, newest kept, oldest dropped — 裁决 5: the
//     byte bound dominates on real streams, the count bound binds only on
//     tiny-event streams).
//   - structured.history ({ has_more }) rides ONLY the stamped path —
//     has_more = !reached_begin: the backward window stopped on a stop line
//     with content below (whole messages beyond the window). The raw path
//     attaches no hint: unstamped sessions are never served history (t-8).
//     bubble_history masks ONLY the hint, never the attach.

import { WithRunProjection } from "../utils/broadcast.mjs";
import { Buffer } from "node:buffer";
import { DrainPendingData } from "./pty-lifecycle.mjs";
import { StripTerminalNoise } from "./session-utils.mjs";
import { GetDialogState_, HasSeenStructured_, ParseRawTailStructured_ } from "./structured-tap.mjs";
import { FlushStructuredTap_, GetStructuredHotEvents_ } from "./structured-tap.mjs";
import { CollectBackward_, SerializedEventBytes_ } from "./structured-fold.mjs";
import { MaybeMigrateGen0_ } from "./gen0-migration.mjs";
import { ReconcileTokenTotals_ } from "./token-ledger.mjs";
import { LoopMark_, LoopMarkExit_ } from "./loop-stall.mjs";
import { YieldLoop_ } from "../utils/yield-loop.mjs";
import { IsLiveSessionStatus_ } from "./session-status.mjs";
import { MakeSessionSnapshotMessage } from "../protocol.mjs";
import { DEEP_TAIL_MAX_BYTES } from "./session-storage.mjs";

/**
 * Parse the raw tail for the compat/raw arm, escalating to a bounded DEEP read
 * when the standard 2MB window comes back empty (2026-11-25 blank-session
 * incident).
 *
 * Why: unstamped sessions rebuild structured events by re-parsing raw.log.
 * A long streaming session pushes its OSC 9997 frames past 2MB (measured: the
 * last frame 2.9MB from EOF on a real session), so the shallow parse yields 0
 * events and the bubble column renders nothing. The escalation reads up to
 * DEEP_TAIL_MAX_BYTES (8MB — aligned with the compaction trigger) straight
 * from disk.
 *
 * Guards:
 *   - Stamped sessions never enter (their events come from structured storage).
 *   - Only when the shallow parse is EMPTY and raw.log actually filled the
 *     2MB window (a shorter file was already fully covered — no extra read).
 *   - Results memoized by (session_id → raw.log size) in a bounded map, so a
 *     re-opened session pays the 8MB read once, not per snapshot. File growth
 *     invalidates the entry (size key).
 *   - Failure (missing storage / read error) degrades to the shallow result.
 */
const DEEP_PARSE_MEMO_MAX = 64;
const deep_parse_memo_ = new Map();   // session_id → { size, events (capped) }

/** Test-only peek: the memo retains events across requests, so its stored
 *  length is the only observable of cap-before-memoize. */
export function PeekDeepParseMemoForTest_(session_id) {
  const memo = deep_parse_memo_.get(session_id);
  return memo === undefined ? null : { size: memo.size, events: memo.events.length };
}

function ParseUnstampedRawTail_(ctx, session, raw_tail) {
  const shallow = ParseRawTailStructured_(raw_tail);
  if (shallow.length > 0) return shallow;
  if (session.ui_generation != null) return shallow;            // stamped → not our path
  if (raw_tail.length < RAW_TAIL_BYTES) return shallow;         // whole file already covered
  const storage = ctx.session_storage;
  if (!storage || typeof storage.ReadTailDeep_ !== "function") return shallow;

  const size = typeof storage.GetRawLogSize_ === "function"
    ? storage.GetRawLogSize_(session.id)
    : 0;
  if (size > 0) {
    const memo = deep_parse_memo_.get(session.id);
    if (memo && memo.size === size) return memo.events;
  }
  let events;
  try {
    const wide = storage.ReadTailDeep_(session.id, DEEP_TAIL_MAX_BYTES);
    if (wide === null || wide.length <= raw_tail.length) return shallow;
    // Cap BEFORE memoizing: the memo outlives the request, so an uncapped
    // parse (tens of thousands of fragments on a runaway session) would pin
    // memory per entry. The caller caps again — idempotent.
    events = CapStructuredEvents_(ParseRawTailStructured_(wide));
    console.warn(`[snapshot] ${session.id} wide-window reparse: ${events.length} events (${wide.length} bytes)`);
  } catch (err) {
    console.warn(`[snapshot] ${session.id} wide-window reparse failed: ${err?.message || err}`);
    return shallow;
  }
  if (size > 0) {
    if (deep_parse_memo_.size >= DEEP_PARSE_MEMO_MAX) {
      // FIFO eviction: insertion order is Map iteration order.
      const oldest = deep_parse_memo_.keys().next().value;
      if (oldest !== undefined) deep_parse_memo_.delete(oldest);
    }
    deep_parse_memo_.set(session.id, { size, events });
  }
  return events;
}

/**
 * §8.4 (spec 2026-10-29): attach the tap's authoritative open-dialog record to
 * a structured snapshot. Exactly one home for the contract so a future fourth
 * assembly arm cannot silently miss it.
 *
 * Ghost-dialog fix (spec 2026-12-11 §3.3): the field is TRI-STATE on the wire:
 *   - `{request_id, kind, payload}` — the tap has an open dialog and the
 *     served event window does NOT already carry its exact frame;
 *   - absent — either the replayed window already covers the open frame
 *     (the client's replay recreates it; re-sending would duplicate the
 *     option table), or the session has no structured traces at all (raw
 *     arm / old-server contract — the client must treat both as no-op);
 *   - `null` — AUTHORITATIVE "no open dialog": the session is dialog-capable
 *     (tap ever saw structured events / the window carries tui_dialog frames /
 *     the session is generation-stamped) yet the tap tracks NO open. The
 *     client uses this to deactivate ghosts that event replay fabricates from
 *     leaked `open` frames whose `closed` never arrived (process died
 *     mid-dialog — the 2026-12-11 ide-onboarding blank-card incident).
 *
 * Review !439: coverage is content-aware, not rid-only. The tap keeps the
 * LATEST payload of a same-rid re-open (structured-tap: re-open with changed
 * content overwrites `dialog_.payload`), while the served window may still
 * hold the OLDER same-rid frame. A rid-only test would treat that stale frame
 * as coverage and omit the authoritative block — the client would then render
 * the stale option table. Identity = request_id AND the full open content.
 */
function AttachDialogBlock_(ctx, session_id, structured, events, session, dialog_known = false) {
  const dialog = GetDialogState_(ctx, session_id);
  if (dialog !== undefined) {
    // The served window already carries the identical open frame — the
    // client's replay recreates it; an explicit block would duplicate it.
    if (HasServedOpenFrame_(events, dialog)) return;
    structured.dialog = dialog;
    return;
  }
  // No tracked open. Only an explicitly-known dialog-capable session may
  // claim "authoritatively no dialog"; anything else (raw arm, unstamped
  // session with zero structured traces) stays absent = no-op.
  const known =
    dialog_known ||
    HasSeenStructured_(ctx, session_id) ||
    session?.ui_generation != null ||
    events.length > 0;
  if (known) structured.dialog = null;
}

/**
 * Is this served event content the SAME complete open frame as the
 * authoritative dialog record? (`dialog.payload` is the tap's open-event
 * content, i.e. the exact wire shape served in the window.)
 */
function IsCompleteOpenFrame_(content, dialog) {
  if (content === null || typeof content !== "object") return false;
  if (content.status !== "open") return false;
  if (content.request_id !== dialog.request_id) return false;
  return JsonValuesEqual_(content, dialog.payload);
}

/** Structural equality for parsed JSON values (key order irrelevant). Both
 *  sides are wire JSON — no undefined/NaN/cycles to consider; a mismatch on
 *  serialization asymmetry resolves toward re-sending the authoritative
 *  block, never toward trusting a stale frame. */
function JsonValuesEqual_(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const a_is_array = Array.isArray(a);
  if (a_is_array !== Array.isArray(b)) return false;
  if (a_is_array) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!JsonValuesEqual_(a[i], b[i])) return false;
    }
    return true;
  }
  const a_keys = Object.keys(a);
  if (a_keys.length !== Object.keys(b).length) return false;
  for (const key of a_keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!JsonValuesEqual_(a[key], b[key])) return false;
  }
  return true;
}

function HasServedOpenFrame_(events, dialog) {
  return events.some(
    (ev) => ev?.type === "tui_dialog" && IsCompleteOpenFrame_(ev?.content, dialog),
  );
}

const RAW_TAIL_BYTES = 2 * 1024 * 1024;            // 2MB raw → see §4.3
const RENDERED_TAIL_BYTES = 512 * 1024;             // ~512KB after rendering

// Structured attach bounds (§4.3): the re-parsed event window rides along on
// the session-snapshot message, so it needs the same class of wire-size
// guards as the rendered tail. 8000 events (裁决 5, live-arm spec §4.6):
// symptom-stream deltas are char-granularity, so the old 500-event
// calibration (event≈message era) mis-sized the attach — 8000 lets the
// 512KB byte bound dominate on real streams (~322B/event ⇒ ~1600 events);
// the count bound binds only on tiny-event streams whose bytes fit. The
// single constant covers BOTH paths: the compat CapStructuredEvents_ trim.
// I7 (2026-12-19 refactor program §5, target architecture §5.3 item 2): the
// snapshot carries roughly ONE SCREEN of recent content. The client's
// open-time fill pages the rest in to three screens through the same
// history-request contract, so a session opens with a small snapshot instead
// of paying for the old 8000-event window on every switch. The count bound
// only binds on tiny-event streams; the byte bound is what limits a heavy
// stream. The byte cap stays 512KB on purpose: a single event above it is
// dropped whole, and real sessions carry events of 150KB and more.
export const STRUCTURED_SNAPSHOT_MAX_EVENTS = 1500;
export const STRUCTURED_SNAPSHOT_MAX_BYTES = 512 * 1024;

// Stamped-path cold/hot window bounds (2026-09-18 spec §5.3 triple-bounds
// table). The K and byte lines are COLLECTION STOP LINES only — on trigger
// the backward scan keeps descending to a zero-open line (a user_message row
// / file head), so a wave never straddles the bottom boundary; advisory
// bytes warn without changing semantics (裁决①④: 200 marathon messages ≈
// 60MB tail read).
// I7: about one screen of folded messages (was 200). The byte line keeps its
// 512KB value (a larger single message must still be served whole). Both stay
// COLLECTION STOP LINES; the backfill chain pages older content in.
export const SNAPSHOT_MAX_MESSAGES = 20;
export const SNAPSHOT_MAX_FOLDED_BYTES = 512 * 1024;
const SNAPSHOT_SCAN_ADVISORY_BYTES = 64 * 1024 * 1024;
// MR-4 §4.3 per-slot 快照窗常量(2026-09-20 spec §4.3/§4.7):多 agent 并发
// 不再共享单桶 A_max(根因 §2.2 单桶饥饿)—— roster 界 + 每 agent 独立
// F1 槽停线 + ND-12 ev 轴双停线;ev 截断点 S 经 agent_ev_floors 原子发射
// (ND-16)。页侧限额常量(AGENT_PAGE_*)在 session-db.mjs §4.7。
export const SNAPSHOT_AGENT_SLOT_MESSAGES = 12;              // a_slot,界 [6,50]
export const SNAPSHOT_AGENT_SLOT_FOLDED_BYTES = 24 * 1024;   // a_slot_bytes,界 [16KB,128KB](v2:32KB→24KB,ND-7 让位事件带字节)
export const SNAPSHOT_AGENT_SLOT_EVENTS = 300;               // a_slot_ev,界 [150,500](ND-12)
export const SNAPSHOT_AGENT_SLOT_EVENTS_BYTES = 16 * 1024;   // a_slot_ev_bytes,界 [8KB,64KB](ND-12)
export const SNAPSHOT_MAX_ACTIVE_AGENTS = 12;                // 界 [6,32]
// D2(spec §4.D2)ended 摘要界:块内第 4 键的最大条数(wire 成本
// ~128×200B≈26KB ≪ 512KB structured 预算;本事故 74 终态全覆盖)。
export const ENDED_SUMMARY_MAX_AGENTS = 128;                 // 界 [32,256]
// §3.2.5 cap 级 agent 预算(允许界不变):总量界 = 两类预算之和;ND-7 v2
// 联算 —— 满员冷窗按构造 ≤ 12×(24KB F1 + 16KB 事件带)= 480KB,512KB 后
// cap 回归纯洪泛背压(256KB 会在每个满员快照上裁健康冷窗的最老边)。
export const AGENT_CAP_EVENTS = 4000;       // 允许界 [1000, 8000];冷侧构造界 288+3600 = 3888 ≤ 4000
export const AGENT_CAP_BYTES = 512 * 1024;  // 允许界 [128KB, 512KB];冷侧构造界 480KB ≤ 512KB
// §14-② implementation-period-tunable hot margin; tests lock it via clock
// injection, never a hidden clock. Sampled at request arrival, BEFORE the
// FlushStructuredTap_ pre-flush and the tail read (R1-1): anything written
// during the pre-flush/assembly carries time > cut and lands in the hot
// segment (or live), never silently dropped (v4 pre-arm wipe falsification).
export const SNAPSHOT_HOT_MARGIN_MS = 250;
// Hot-segment budget (drift Y1 fix, 2026-09-18): B's hot segment = margin
// window + ALL pending segments — each ≤32KB content but ~200KB serialized
// under char-granularity flood (~936 events × ~180B envelope), so N concurrent
// pending flood segments can push the hot segment ALONE past the full-window
// caps, and CapStructuredEvents_'s newest-suffix trim would then cut INTO the
// hot segment event-by-event, tearing pending segments apart (shed fragments
// have no disk rows → mid-segment payload gaps recurring every snapshot while
// ring pressure lasts). The budget sheds whole ring units from the OLDEST end
// instead: bounded, explicit, self-healing (shed segments flush ≤10s/32KB or
// are already on disk, folding into a later snapshot's cold side). Budget =
// the cap values (same SerializedEventBytes_ ruler) ⇒ when over limit the
// cold side yields first (the cap trims from the oldest = cold end), and an
// in-budget hot segment never reaches the cap's trim surface — §5.3's
// "hot newest side is never dropped" holds in the B era.
const HOT_SEGMENT_BUDGET = {
  max_events: STRUCTURED_SNAPSHOT_MAX_EVENTS,
  max_bytes: STRUCTURED_SNAPSHOT_MAX_BYTES,
};

// Spinner-frame detector (same constants as scrollback.mjs IsSpinnerFrame).
// Lives here so the storage layer (raw bytes) stays free of render concerns.
const RE_SYNC_BEGIN = /\x1b\[\?2026h/;
const RE_CURSOR_UP = /\x1b\[\d+A/;
const SYNC_MARKER = "\x1b[?2026h";
const ENTER_ALT_SCREEN = "\x1b[?1049h";
const EXIT_ALT_SCREEN = "\x1b[?1049l";

/**
 * Minimal ANSI stripper — enough to measure visible text length.
 */
function StripAnsiQuick_(str) {
  return str
    .replace(/\x1b\[\?[0-9;]*[a-zA-Z]/g, "")
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/\x1b\][^\x07]*\x07/g, "")
    .replace(/[\x00-\x09\x0b-\x1f]/g, "");
}

function IsSpinnerFrame_(frame) {
  if (!RE_SYNC_BEGIN.test(frame)) return false;
  if (!RE_CURSOR_UP.test(frame)) return false;
  const text = StripAnsiQuick_(frame).trim();
  return text.length < 50;
}

/**
 * Render raw stored bytes for client display. Filters spinner frames, strips
 * terminal noise, and aligns the truncation cut to a sync-output frame
 * boundary so xterm.js never receives a partial Ink frame.
 *
 * This is the ONLY place the spinner filter runs in the steady-state flow.
 *
 * @param {Buffer|string|null|undefined} raw_bytes
 * @returns {string}
 */
export function RenderForClient(raw_bytes) {
  if (!raw_bytes) return "";
  const text = Buffer.isBuffer(raw_bytes) ? raw_bytes.toString("utf-8") : String(raw_bytes);
  if (text.length === 0) return "";

  // Drop spinner frames at render time. Only relevant if the bytes contain
  // any sync-output markers; non-Ink output passes through untouched.
  let rendered = text;
  if (RE_SYNC_BEGIN.test(text)) {
    const frames = text.split(/(?=\x1b\[\?2026h)/);
    const kept = [];
    for (const f of frames) {
      if (!IsSpinnerFrame_(f)) kept.push(f);
    }
    rendered = kept.join("");
  }

  // Truncate to RENDERED_TAIL_BYTES and align to a sync boundary so the
  // client doesn't see a partial frame. Best-effort: if no marker exists
  // in the truncated window, send as-is (xterm.js handles arbitrary bytes).
  if (rendered.length > RENDERED_TAIL_BYTES) {
    // We only know terminal mode state within RAW_TAIL_BYTES; older mode
    // transitions are outside the snapshot window and intentionally unknown.
    const pre_truncate_rendered = rendered;
    const sliced = rendered.slice(-RENDERED_TAIL_BYTES);
    const first_sync = sliced.indexOf(SYNC_MARKER);
    rendered = first_sync > 0 ? sliced.slice(first_sync) : sliced;

    // If truncation cut off the active alt-screen enter, replay after xterm.reset()
    // lands in the normal buffer while sessionDae still renders as alt-screen.
    const last_enter_alt = pre_truncate_rendered.lastIndexOf(ENTER_ALT_SCREEN);
    const last_exit_alt = pre_truncate_rendered.lastIndexOf(EXIT_ALT_SCREEN);
    if (last_enter_alt !== -1 && last_enter_alt > last_exit_alt && !rendered.includes(ENTER_ALT_SCREEN)) {
      rendered = ENTER_ALT_SCREEN + rendered;
    }
  }

  // Strip terminal queries/responses (DA1, focus events, Kitty kb, DCS).
  return StripTerminalNoise(rendered);
}

/**
 * Keep the newest structured events within both snapshot attach caps: at most
 * STRUCTURED_SNAPSHOT_MAX_EVENTS events AND a total serialized size of at
 * most STRUCTURED_SNAPSHOT_MAX_BYTES bytes. Oldest events are dropped first;
 * a single event that alone exceeds the byte cap is dropped too — the cap is
 * a hard wire-size guard on the snapshot message, not a keep-at-least-one
 * floor.
 *
 * @param {object[]} events
 * @returns {object[]}  the newest suffix of `events` fitting both caps
 */
export function CapStructuredEvents_(events) {
  const start = Math.max(0, events.length - STRUCTURED_SNAPSHOT_MAX_EVENTS);
  const end = events.length;
  let kept_from = start;
  let total_bytes = 0;
  for (let i = start; i < end; i += 1) {
    total_bytes += SerializedEventBytes_(events[i]);
  }
  while (kept_from < end && total_bytes > STRUCTURED_SNAPSHOT_MAX_BYTES) {
    total_bytes -= SerializedEventBytes_(events[kept_from]);
    kept_from += 1;
  }
  return events.slice(kept_from, end);
}

/** §3.2.2 单类 cap(索引形):保该类最新 suffix 入预算(oldest 先裁,现状
 * 语义);单事件独越界亦裁(无 keep-at-least-one,现状镜像)。返回保留的
 * 原数组下标集 —— 外层按原序 filter,chrono 全局序保持(契约②)。 */
function CapIndexClass_(indices, events, max_events, max_bytes) {
  const end = indices.length;
  let kept_pos = Math.max(0, end - max_events);
  let total_bytes = 0;
  for (let p = kept_pos; p < end; p += 1) {
    total_bytes += SerializedEventBytes_(events[indices[p]]);
  }
  while (kept_pos < end && total_bytes > max_bytes) {
    total_bytes -= SerializedEventBytes_(events[indices[kept_pos]]);
    kept_pos += 1;
  }
  return indices.slice(kept_pos, end);
}

/** §3.2.2 按类分区 cap(MR-4 t-10 root 判据,裁决 5):agent_id != null 即
 * agent_routed(旧六类 type 镜像谓词已随 ND-13 退役 —— 非六类带
 * agent_id 的事件不再漏裁进主类);主类预算 = STRUCTURED_SNAPSHOT_MAX_EVENTS/
 * MAX_BYTES(值不动,语义改主类独享 —— 主类不因 agent 洪泛被裁;主类自身越界
 * 仍 oldest 先裁,§5-8);agent 类预算 = AGENT_CAP_*;两类独立计量;输出保持
 * 原全局 chrono 序。compat 臂继续用原 CapStructuredEvents_(:410,零改)。 */
export function CapStructuredEventsByClass_(events) {
  const main_idx = [];
  const agent_idx = [];
  for (let i = 0; i < events.length; i += 1) {
    (events[i].agent_id != null ? agent_idx : main_idx).push(i);
  }
  const keep = new Set([
    ...CapIndexClass_(agent_idx, events, AGENT_CAP_EVENTS, AGENT_CAP_BYTES),
    ...CapIndexClass_(main_idx, events, STRUCTURED_SNAPSHOT_MAX_EVENTS, STRUCTURED_SNAPSHOT_MAX_BYTES),
  ]);
  return events.filter((_, i) => keep.has(i));
}

/**
 * MR③ t-c5 读门(spec §7.1 三级链,导出供 t-c6 history 复用):kill-switch
 * (ctx.session_db 缺席)→ meta.db_ready=1(DbState_ "ready";disabled 实例
 * 一律 absent)→ session.db 可开(Open_ 幂等)。任一环失败 → null = 调用方
 * 留在既有文件路径 VERBATIM(降级不是新路径,是「留在今天」)。探查全程
 * try/catch 包裹 —— 门自身永不抛;Open_ 幂等(dbs_.has 短路,cross-instance
 * re-open 续 seq 计数,台账 #10)。
 */
export function DbGate_(ctx, session_id) {
  const sdb = ctx.session_db;
  if (sdb === null || sdb === undefined) return null;
  try {
    if (sdb.DbState_(session_id) !== "ready") return null;
    sdb.Open_(session_id);
    return sdb;
  } catch (err) {
    console.warn(`[snapshot] DbGate_ ${session_id} failed: ${err?.message}`);
    return null;
  }
}

/**
 * Build a session-snapshot message for the given session_id.
 * Returns null when the session does not exist.
 *
 * Pre-flush invariant: drains the pending 16ms batch first so the tail
 * reflects bytes the client may not have received yet (§4.7).
 *
 * Async per Y1 (2026-09-18 §5.3 实现纪律): the stamped path's backward
 * window assembly yields (setImmediate) between storage chunks — a large
 * snapshot read never blocks the event loop. MaybeMigrateGen0_ + Get +
 * DrainPendingData stay fully synchronous ahead of the first await, so the
 * gen-0 same-tick migration semantics are unchanged (裁决⑨).
 *
 * @param {object} ctx
 * @param {string} session_id
 * @param {() => number} [now]  clock injection (tests lock the cut; no hidden clock)
 * @returns {Promise<ReturnType<typeof MakeSessionSnapshotMessage>|null>}
 */
export async function MakeSnapshot(ctx, session_id, now = Date.now) {
  // 事件循环停顿取证(2026-11-08 卡死事故):enter 行在进入任何同步段之前同步
  // 落盘 —— 若快照装配里某段同步代码卡死,磁盘上会出现没有对应 exit 的
  // `[loop-mark] enter snapshot ...`,直接指认元凶。包装不改变任何行为
  // (异常/返回值原样透传)。
  const trace_t0 = LoopMark_("snapshot", session_id);
  try {
    return await MakeSnapshotInner_(ctx, session_id, now);
  } finally {
    LoopMarkExit_("snapshot", trace_t0, session_id);
  }
}

async function MakeSnapshotInner_(ctx, session_id, now) {
  // gen-0 lazy first-open migration (2026-09-18 spec §5.1/H1): MUST run before
  // the Get below — Get returns a copy, so stamps landed after it would leave
  // THIS snapshot on the stale pre-migration copy (H1 stale-copy trap). Fully
  // synchronous + never throws (its own outer catch).
  MaybeMigrateGen0_(ctx, session_id);
  // spec 2026-11-18 §4.4:前置段细粒度取证 —— 长停顿出现在「同步前缀」时，
  // 缺 exit 的那一段直接指认元凶。
  const trace_reconcile = LoopMark_("snapshot.pre.reconcile", session_id);
  ReconcileTokenTotals_(ctx, session_id); // MR-3 §3.5:DB 权威聚合,Get 前落值(cap 机器之前,与 MR-1 零交叠)
  LoopMarkExit_("snapshot.pre.reconcile", trace_reconcile, session_id);
  const session = ctx.session_store.Get(session_id);
  if (!session) return null;
  // Run projection (2026-10-14 interrupt §6.1): the snapshot's session
  // carries the same run_owner / run_version / run_id / aliases / pending
  // as status broadcasts, so a reconnecting client can re-verify an
  // interrupt target. Get() returns a copy — the store is never touched.
  Object.assign(session, WithRunProjection(ctx, session_id, {}));

  // Flush any pending batched data so the snapshot's tail covers bytes
  // that haven't been broadcast yet. Always uses target="broadcast" — the
  // requesting client suppresses the resulting double-write via the
  // session-store snapshot-pending flag.
  const trace_drain = LoopMark_("snapshot.pre.drain", session_id);
  try {
    DrainPendingData(ctx, session_id, "broadcast");
  } catch (err) {
    // DrainPendingData throws by design on non-"broadcast" targets (N-5).
    // It should not throw here, but if it does we log and continue — a stale
    // snapshot is better than no snapshot.
    console.warn(`[snapshot] DrainPendingData ${session_id} failed: ${err.message}`);
  }
  LoopMarkExit_("snapshot.pre.drain", trace_drain, session_id);

  // storage_gen stamped path (2026-09-17 spec §5.4 / H4 + 2026-09-18 §5.3):
  // structured.log is the snapshot's source of truth — read the cold/hot
  // two-segment window directly instead of re-parsing raw bytes. Entry gate
  // mirrors the old :206 structured_render gate (R2 port): structured_render=0
  // flips a stamped session onto the raw path below (data=""-path never taken,
  // compat/xterm arms). Kill-switch mask semantics ported with the replaced
  // code (R2/R3): bubble_history=0 masks ONLY the history hint (never the attach).
  // storage_gen ⇒ ui_generation==="bubble" (nested Create stamp), so the
  // marker needs no extra lookup.
  if (session.storage_gen === "structured" && ctx.config?.structured_render !== false) {
    // R1-1: the cut is sampled at REQUEST ARRIVAL, BEFORE the FlushStructuredTap_
    // pre-flush and the tail read — events written during the pre-flush or in
    // the assembly yields carry time > cut and land in the hot segment (or
    // live), never silently dropped (v4 pre-arm wipe falsification).
    const cut = now() - SNAPSHOT_HOT_MARGIN_MS;
    // spec 2026-11-18 §4.3:分片让出 —— 每片仍是一次同步调用(典型
    // 10–500ms),片间把事件循环还给其他会话的 PTY/WS 工作。`cut` 已在
    // 入口采样,片间新到事件 time > cut 落热段(既有语义);同步前缀
    // (MaybeMigrateGen0_/Get/DrainPendingData)与 lazy-migration 触发器
    // 仍保持零 await(裁决⑨ / §6.1 第三触发同 tick 契约)。
    // Y1: flush this session's pending 16ms tap batch FIRST so the tail is
    // deterministic (window/has_more/0-event all need it) — through the
    // normal FlushBatch_ persistence path, same mechanism as §5.7 shutdown.
    const trace_tapflush = LoopMark_("snapshot.pre.tapflush", session_id);
    try { FlushStructuredTap_(ctx, session_id); }
    catch (err) { console.warn(`[snapshot] FlushStructuredTap_ ${session_id} failed: ${err.message}`); }
    LoopMarkExit_("snapshot.pre.tapflush", trace_tapflush, session_id);
    // MR③ t-c5 (issue #6 §7.1/§7.3): DB 读切换分支 —— DbGate_ 三级链通过即
    // 从 session.db 装配窗口,失败(任一环或分支内读抛)则 warn + 落穿到
    // 下方 t-b6 文件臂 VERBATIM(三级回落同一流:降级不是新路径,是「留在
    // 今天」)。分支全同步(ReadWindow_ 无 yield)—— DB 分支不存在 R1-1
    // 竞态窗,cut 采样后无任何 await。装配次序:
    //   - cold = ReadWindow_(MR-4 §4.3 per-slot:主槽 K=200/512KB 停线与文件臂
    //     同值 + roster 界 12 + per-agent 槽独立停线 a_slot=12/a_slot_bytes=
    //     24KB + ND-12 ev 双停线 300 行/16KB + time_cut)—— 多 agent 并发不再
    //     共享单桶 A_max(§2.2 单桶饥饿根因);ev 槽截断点 S 随 agent_ev_floors
    //     原子发射(ND-16);
    //   - hot = 环入口优先(t-b6:pending 段的唯一快照通道 + 客户端 id 门需
    //     原始片段 id)带 S3 suppress(该 Set = messages 组键全集:已落库
    //     消息的环侧 flushed seg/term 单元整体抑制 = 零双服;pending 单元
    //     永不抑制;非 foldable raw 事件不受抑制 —— 不可变 events 时间
    //     谓词);null(重启后无环)→ HotEventsAfter_ 盘上热行回落(seq 下
    //     界 main_floor 键控,与 ReadWindow_ events 槽同式);
    //   - merged → CapStructuredEventsByClass_(§3.2.2 按类分区 cap:主类预算
    //     独享 8000/512KB,agent 类 AGENT_CAP_*;agent 洪泛不再挤掉主类事件)
    //     → bubble/bubble_history 掩码语义与文件臂逐字同款(R2/R3 port)。
    const trace_dbgate = LoopMark_("snapshot.pre.dbgate", session_id);
    const db = DbGate_(ctx, session_id);
    LoopMarkExit_("snapshot.pre.dbgate", trace_dbgate, session_id);
    if (db !== null) {
      try {
        await YieldLoop_();
        // 铁律 / 断线重连(§4.3):suppress 采集 + 冷窗读取 + 热段抑制装配必须
        // 在**同一个同步块**内完成 —— 两次让出之间若插入新消息，"已落库清单"
        // 与冷窗就会不一致(冷窗行已服务、环单元不在 suppress → 同一内容双服)。
        // 让出点只能放在本块之前，以及不共享该一致性的 session_state 之前。
        // DB 分支各同步子段取证(loop-mark):卡死时缺 exit 的那一段即元凶。
        const trace_ids = LoopMark_("snapshot.db.ids", session_id);
        const suppress = new Set(db.SelectAllMessageIds_(session_id));
        LoopMarkExit_("snapshot.db.ids", trace_ids, session_id);
        const trace_window = LoopMark_("snapshot.db.window", session_id);
        const cold = db.ReadWindow_(session_id, {
          max_messages: SNAPSHOT_MAX_MESSAGES,
          max_folded_bytes: SNAPSHOT_MAX_FOLDED_BYTES,
          max_active_agents: SNAPSHOT_MAX_ACTIVE_AGENTS,
          agent_slot_messages: SNAPSHOT_AGENT_SLOT_MESSAGES,
          agent_slot_folded_bytes: SNAPSHOT_AGENT_SLOT_FOLDED_BYTES,
          agent_slot_events: SNAPSHOT_AGENT_SLOT_EVENTS,
          agent_slot_events_bytes: SNAPSHOT_AGENT_SLOT_EVENTS_BYTES,
          time_cut: cut,
        });
        LoopMarkExit_("snapshot.db.window", trace_window, session_id);
        const trace_hot = LoopMark_("snapshot.db.hot", session_id);
        const tap_hot = GetStructuredHotEvents_(ctx, session_id, cut, HOT_SEGMENT_BUDGET, suppress);
        const hot_events = tap_hot !== null
          ? tap_hot
          : db.HotEventsAfter_(session_id, cut, cold.main_floor, cold.reached_begin);
        LoopMarkExit_("snapshot.db.hot", trace_hot, session_id);
        const merged_parts = [...cold.cold_events, ...hot_events];
        const trace_cap = LoopMark_("snapshot.db.cap", session_id);
        const merged = CapStructuredEventsByClass_(merged_parts);
        LoopMarkExit_("snapshot.db.cap", trace_cap, session_id);
        const structured = {
          events: merged,
        };
        // DB arm: a seated DB window means the session is structured-gen —
        // authoritatively dialog-capable even when the tap is cold (restart).
        AttachDialogBlock_(ctx, session_id, structured, merged, session, true);
        if (ctx.config?.bubble_history !== false) structured.history = { has_more: !cold.reached_begin };
        // MR-4 §4.3/ND-5/ND-16:read_partition 标志(客户端 per-agent arm 门
        // 的权威事件)+ agent_ev_floors(仅截断 agent 的 entry,S 原值)——
        // DB 分支原子发射;文件臂/compat 臂缺省(缺席 = 解除武装语义)。
        structured.read_partition = true;
        structured.agent_ev_floors = Object.fromEntries(cold.agent_ev_floors);
        // MR-5:session_state 块 —— 独立 try/catch(ND-5):状态读失败只缺块,
        // 不落穿文件臂(外层 catch :387-389 是 DB 窗装配的护栏,不是本块的)。
        // ReadSessionState_ 恒返形状(空库 = 正常空形)→ 增量直挂,无 null 门;
        // 仅 DB 分支(文件臂/raw 臂 = ND-4 诚实缺省);非掩码数据(两开关只掩
        // 自己 payload)。
        // 事故 5ea93215:liveness 第三参 = 会话级存活(session_store 的 status !==
        // "stopped",不读 pid —— stopped 写点并非全部同步置 pid:null);裸漏 =
        // undefined → falsy → 非终态条目全军 interrupted,由 t-4 电池接线锁拦截。
        // agent-roster-reconcile t-6(D2):第 4 参 ENDED_SUMMARY_MAX_AGENTS
        // 显式注入(ended 摘要界;session-db 侧 backstop 默认值仅兜底直连调用,
        // 快照臂不隐式依赖)。仍在本独立 try/catch 内 —— 读失败缺整块(ND-5)。
        await YieldLoop_();
        try {
          structured.session_state = db.ReadSessionState_(
            session_id, SNAPSHOT_MAX_ACTIVE_AGENTS,
            IsLiveSessionStatus_(session.status),
            ENDED_SUMMARY_MAX_AGENTS,
          );
        } catch (err) {
          console.warn(`[snapshot] session_state ${session_id} failed: ${err.message}`);
        }
        const seq = ctx.session_storage
          ? ctx.session_storage.NextSnapshotSeq(session_id)
          : 0;
        return MakeSessionSnapshotMessage(session, "", seq, ctx.config, structured, ctx.shell_state?.Get_(session_id));
      } catch (err) {
        console.warn(`[snapshot] DB branch ${session_id} failed: ${err.message}`);
      }
    }
    // MR③ t-c7(§6.1 第三触发/裁决 6「② 读不动 ⇒ 触发归 ③」):DbGate_ 不过
    // 且盘上形态 = migration-pending(存量 structured.log、无 db_ready 库)→
    // 派同 per-session 懒迁移 worker(共享 t-b10 单 in-flight 守卫 —— 写侧
    // 自愈已 spawn 则本入口只等待,永不双跑)。本次快照照走下方文件臂
    // (读降级 = 今天行为,读不被迁移阻塞),迁移提交后下次快照走 DB 分支。
    // gen-0 会话已由上方 MaybeMigrateGen0_ 先行转换(序沿用 t-b11)。
    if (db === null) ctx.session_db?.MaybeSpawnLazyMigration_(session_id);
    // spec 2026-11-18 §4.3:文件臂的分片边界。懒迁移触发（上一行）必须与
    // 首读同 tick —— 既有测试锁定「首读派 worker」，因此让出只能排在它之后；
    // 同步前缀 + tap 预刷 + DbGate_ 保持连续（残余风险记入 spec §7 债务）。
    await YieldLoop_();
    // t-b6 (spec 2026-09-18 §7): the hot segment's source switches to the tap
    // side. B's disk tail lags ≤10s/32KB for in-progress messages and its
    // increment rows carry minted ids + aggregated content — the client's id
    // gate needs the ORIGINAL fragment ids, and a pending segment has no disk
    // rows at all (the ring is its only snapshot path). Taken AFTER the
    // pre-flush (the ring covers the flushed batch) and BEFORE the tail read
    // (bytes arriving during the assembly ride live + the id gate, never this
    // window). Non-null = authoritative; null (no live tap entry, e.g. after
    // a restart) falls back to disk hot_rows below. Pending segments are
    // served only while streaming (the accumulator drops units silent past
    // its pending staleness bound — 2026-11-19 ghost-message incident).
    const tap_hot = GetStructuredHotEvents_(ctx, session_id, cut, HOT_SEGMENT_BUDGET);
    // §5.3 window: cold segment (time ≤ cut) folds via FoldStructuredEvents
    // (F1/F2/verbatim anchor-line order, inside CollectBackward_); hot segment
    // (cut < time) serves raw verbatim with ORIGINAL ids (never folded — the
    // client's id gate needs the raw ids). Unwired storage (tests / fixtures)
    // degrades to the empty-head shape.
    // MR-1 §5.1 (RC3): file-arm read-error symmetry — mirror the DB branch
    // catch above (:397) but fall through to the UNWIRED EMPTY SHAPE, never
    // the raw path (falling to raw = the snapshot flipping arms itself, the
    // exact behavior this design kills). The degraded snapshot then walks
    // the NORMAL assembly below (cap → bubble stamp → history hint) so the
    // arm identity survives the degradation — no bare early return.
    let page = { cold_events: [], hot_rows: [], next_offset: null, reached_begin: true, warnings: 0 };
    if (ctx.structured_storage) {
      try {
        page = await CollectBackward_(ctx.structured_storage, {
          session_id,
          from_byte: Infinity,
          max_messages: SNAPSHOT_MAX_MESSAGES,
          max_folded_bytes: SNAPSHOT_MAX_FOLDED_BYTES,
          advisory_bytes: SNAPSHOT_SCAN_ADVISORY_BYTES,
          time_cut: cut,
        });
      } catch (err) {
        console.warn(`[snapshot] CollectBackward_ ${session_id} failed: ${err.message}`);
      }
    }
    // Hot events: tap-side ring when a live entry exists (t-b6); disk hot_rows
    // otherwise (scan order newest→oldest → line order for the merge).
    const hot_events = tap_hot !== null
      ? tap_hot
      : [...page.hot_rows].reverse().map((row) => row.raw);
    // Globally anchor-line order: cold rows (folded) before hot rows (raw).
    const merged_parts = [...page.cold_events, ...hot_events];
    // Whole-window cap, newest kept, PER CLASS (§3.2.2): main budget is the
    // main class's own (an agent flood never trims main events); agent budget
    // = AGENT_CAP_*; global chrono order preserved (index-keep filter).
    const merged = CapStructuredEventsByClass_(merged_parts);
    const structured = {
      events: merged,
    };
    AttachDialogBlock_(ctx, session_id, structured, merged, session);
    if (ctx.config?.bubble_history !== false) structured.history = { has_more: !page.reached_begin };
    const seq = ctx.session_storage
      ? ctx.session_storage.NextSnapshotSeq(session_id)
      : 0;
    return MakeSessionSnapshotMessage(session, "", seq, ctx.config, structured, ctx.shell_state?.Get_(session_id));
  }

  // SessionStorage is the sole source of truth for the tail bytes. An
  // unwired ctx.session_storage (tests / fixtures) produces an empty tail
  // rather than throwing.
  const raw_tail = ctx.session_storage
    ? ctx.session_storage.ReadTail(session_id, RAW_TAIL_BYTES)
    : Buffer.alloc(0);

  // Structured attach (MR-2 §6.7): re-parse the ORIGINAL raw tail —
  // BEFORE RenderForClient, whose spinner filter / 512KB window / noise
  // strip would silently drop 9997 frames. Attach behind the two-arm
  // threshold: parse yielded events OR the live tap ever saw one (R6:
  // both disjuncts kept — "which sessions carry a structured block" is
  // arm-independent), PLUS the MR-2 legacy disjunct: unstamped
  // (ui_generation == null) && parsed == 0 && no tap → a true
  // gen-0 (migration failed / kill-switch skipped) attaches
  // { events: [], legacy_raw: true } — the honest-state signal the
  // one-arm client turns into Gen0LegacyCard. Stamped sessions reaching
  // the raw arm (structured_render=0 flips gen-2 here; gen-1 never
  // gains storage_gen) are excluded by the stamp clause — never a
  // false legacy — and the clause is doubly safe for pi: an unstamped
  // pi never passes the outer gate below, so the legacy branch is
  // unreachable for pi. Outer gate (pi bubble arm spec 2026-10-05
  // §7.3): the old "pi emits no 9997" premise is dead — pi ≥0.79.12
  // under SESSIONDAE_WEB=1 DOES emit 9997 — so a pi session stamped
  // ui_generation "bubble" (= pi_caps.bubble at Create) attaches
  // structured history like sessionDae, while unstamped pi (old pi /
  // probe failure / kill-switch) stays excluded → the client's honest
  // card. The structured_render kill-switch (write-side gate) is kept.
  // Purely additive: the raw `data` path below is untouched.
  let structured;
  if (
    ((session.cli_backend_id ?? "sessionDae") !== "pi" || session.ui_generation === "bubble") &&
    ctx.config?.structured_render !== false
  ) {
    const parsed = ParseUnstampedRawTail_(ctx, session, raw_tail);
    // §6.7 legacy 析取项 + 2026-11-25 §4.3 修正 —— gen-0 诚实态信号。
    //
    // 原判定是 `!HasSeenStructured_(ctx, session_id)`,把「本进程没见过 9997」
    // 当成「从没流出 9997」。该状态是进程内的:服务重启后必然为 false,于是
    // 「无戳 + 尾窗读不到」会落进 { events: [] } 且无 legacy_raw —— 客户端既
    // 没有内容也没有卡片,对话区纯白(本次事故)。现在判据只看不可变的会话
    // 形态:无戳 + 读不到结构化 ⇒ 诚实态。有戳会话(gen-1/gen-2)永不进这一支。
    const legacy =
      session.ui_generation == null &&
      parsed.length === 0;
    if (parsed.length > 0 || HasSeenStructured_(ctx, session_id) || legacy) {
      const capped = CapStructuredEvents_(parsed);
      structured = {
        events: capped,
        ...(legacy ? { legacy_raw: true } : {}),
      };
      AttachDialogBlock_(ctx, session_id, structured, capped, session);
    }
  }

  const rendered = RenderForClient(raw_tail);
  const seq = ctx.session_storage
    ? ctx.session_storage.NextSnapshotSeq(session_id)
    : 0;

  return MakeSessionSnapshotMessage(session, rendered, seq, ctx.config, structured, ctx.shell_state?.Get_(session_id));
}
