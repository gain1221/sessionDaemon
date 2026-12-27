// web/server/services/run-control.mjs
//
// Semantic run control (2026-10-14 interrupt spec §6.2). Two server-side
// paths, both through the OSC 9996 framing the CLI's App.tsx bypass already
// consumes (the CLI routes frames carrying `op` away from the AUQ slot):
//
//   submit     {op:"submit", seq, submission_id, text}
//              one atomic frame: text + identity; no trailing raw \r, no
//              800-char paste split. Used only when the client sent a
//              submission_id AND the CLI advertised semantic_submit.
//   interrupt  {op:"interrupt", seq, intent_id, turn_id, key}
//              cancel EXACTLY turn_id; the CLI re-verifies at its cancel
//              point and answers via OSC 9997 metadata.run_control.
//
// Interrupt results (ack to the requesting ws only):
//   pending           target is a registered submission no turn claimed yet
//   forwarded         frame written, waiting for the CLI result
//   accepted / stale / not_running   CLI result (correlated by intent_id)
//   rejected          protocol/capability says no (never a raw-key fallback)
//   timeout           no CLI result within the budget
//   dead              PTY not alive
//   legacy_forwarded  pi backend: raw key written (no turn-safety claim)
//
// New-protocol sessions NEVER fall back to raw Esc / Ctrl+C.
// Exception: win32 — Windows ConPTY drops ALL input-direction OSC, so win32
// sessions are demoted to legacy raw-key mode (spec 2026-10-16 §3.2/§3.4);
// permanent fix = out-of-band run-control channel off the PTY stdin.

import { Buffer } from "node:buffer";
import { WsSend } from "../utils/broadcast.mjs";
import { MakeInterruptAckMessage } from "../protocol.mjs";
import { IsWin32_ } from "./win32-gate.mjs";

export const INTERRUPT_MAX_BUDGET_MS = 10_000;
const LEGACY_KEY_BYTES = { esc: "\x1b", button: "\x1b", ctrl_c: "\x03" };
const VALID_KEYS = new Set(Object.keys(LEGACY_KEY_BYTES));

export function BuildRunControlFrame_(payload) {
  return `\x1b]9996;${Buffer.from(JSON.stringify(payload), "utf8").toString("base64")}\x07`;
}

/**
 * Semantic whole-line submit. Returns:
 *   "sent"      — the OSC 9996 frame carrying `submission_id` was written
 *   "duplicate" — same id + same text already written earlier; NO new write
 *   "conflict"  — same id reused with different text; the input is dropped
 *                 (console.warn) and NO write happens
 *   false       — caller must use the legacy SubmitText_ path
 * Truthiness means "the semantic path owned it, do not fall back"; only
 * "sent" proves the id reached the CLI on THIS call (2026-10-27 F3: the
 * caller arms the W2 probe with the id only for "sent").
 */
export function TrySemanticSubmit_(ctx, sid, submission_id, text) {
  const registry = ctx.run_registry;
  // win32 门禁(spec §3.1): Windows ConPTY 丢弃所有输入向 OSC —— 9996 submit
  // 永远到不了 CLI(1.0.67 Windows 全量复现,输入 100% 丢失)。回落调用方的
  // SubmitText_ 原始路径(纯文本 + \r,ConPTY 输入安全)。run-control 迁到
  // PTY 之外带外通道后删除本门禁。证据:
  // 用户机器 ~/sessionDae-input-stall-root-cause-20261016.md
  if (IsWin32_()) return false;
  if (!registry || typeof submission_id !== "string" || submission_id.length === 0) return false;
  if (!registry.Caps(sid).semantic_submit) return false;
  const reg = registry.RegisterSubmission(sid, submission_id, text);
  if (reg === "duplicate") return "duplicate"; // same id + same text: already written
  if (reg === "conflict") {
    console.warn(`[run-control] ${sid}: submission ${submission_id} reused with different text — dropped`);
    return "conflict";
  }
  ctx.pty_manager.Write(sid, BuildRunControlFrame_({
    op: "submit",
    seq: registry.NextSeq(sid),
    submission_id,
    text,
  }));
  return "sent";
}

// ---- interrupt -------------------------------------------------------------

/** Per (sid, intent_id): sockets waiting for the final result + its timer. */
function Waiters_(ctx) {
  if (!ctx.interrupt_waiters) ctx.interrupt_waiters = new Map();
  return ctx.interrupt_waiters;
}

function Key_(sid, intent_id) {
  return `${sid}\u0000${intent_id}`;
}

function Ack_(ws, sid, intent, run_owner, result) {
  WsSend(ws, MakeInterruptAckMessage({
    session_id: sid,
    intent_id: intent.intent_id,
    run_owner,
    run_id: intent.run_id,
    target_turn_id: intent.turn_id ?? (intent.target.kind === "turn" ? intent.target.turn_id : null),
    result,
  }));
}

function Wait_(ctx, sid, intent, ws, run_owner, budget_ms, setTimeout_, clearTimeout_) {
  const waiters = Waiters_(ctx);
  const key = Key_(sid, intent.intent_id);
  let w = waiters.get(key);
  if (!w) {
    w = { sockets: new Set(), run_owner, intent, timer: null };
    // Deadline fixed by the FIRST request; a resend never extends it.
    w.timer = setTimeout_(() => {
      const cur = ctx.run_registry.GetIntent(sid, intent.intent_id);
      if (cur && cur.result === null) ctx.run_registry.FinishIntent(sid, intent.intent_id, "timeout");
      Settle_(ctx, sid, intent.intent_id, clearTimeout_);
    }, budget_ms);
    w.timer?.unref?.();
    waiters.set(key, w);
  }
  w.sockets.add(ws);
}

/** Deliver the intent's final result to every waiting socket, once. */
function Settle_(ctx, sid, intent_id, clearTimeout_ = clearTimeout) {
  const waiters = Waiters_(ctx);
  const key = Key_(sid, intent_id);
  const w = waiters.get(key);
  const intent = ctx.run_registry.GetIntent(sid, intent_id);
  if (!w || !intent || intent.result === null) return;
  waiters.delete(key);
  if (w.timer) clearTimeout_(w.timer);
  for (const ws of w.sockets) Ack_(ws, sid, intent, w.run_owner, intent.result);
}

function WriteInterruptFrame_(ctx, sid, intent, turn_id, key) {
  ctx.goals?.pause(sid, "用户中断");
  intent.turn_id = turn_id;
  intent.forwarded = true;
  ctx.pty_manager.Write(sid, BuildRunControlFrame_({
    op: "interrupt",
    seq: ctx.run_registry.NextSeq(sid),
    intent_id: intent.intent_id,
    turn_id,
    key,
  }));
}

/**
 * Called after every accepted CLI observation / run_control result: forward
 * interrupts whose pending target just got bound to a turn, and settle
 * intents that reached a final result.
 */
export function OnRunStateAdvanced_(ctx, sid, finished_intents = []) {
  const registry = ctx.run_registry;
  if (!registry) return;
  for (const it of finished_intents) Settle_(ctx, sid, it.intent_id);
  const waiters = ctx.interrupt_waiters;
  if (!waiters) return;
  for (const [key] of waiters) {
    if (!key.startsWith(`${sid}\u0000`)) continue;
    const intent_id = key.slice(sid.length + 1);
    const intent = registry.GetIntent(sid, intent_id);
    if (!intent || intent.result !== null || intent.forwarded) continue;
    if (intent.target.kind !== "pending") continue;
    const now_target = registry.ResolveTarget(sid, `pending:${intent.target.submission_id}`);
    if (now_target.kind === "turn") {
      // Bound to exactly this submission's turn. Only interrupt it while it
      // is still the running turn; otherwise it already ended.
      const p = registry.Projection(sid);
      if (registry.CliStatus(sid) === "running" && p.run_id === now_target.turn_id) {
        WriteInterruptFrame_(ctx, sid, intent, now_target.turn_id, intent.key);
      } else {
        registry.FinishIntent(sid, intent_id, "not_running", now_target.turn_id);
        Settle_(ctx, sid, intent_id);
      }
    } else if (now_target.kind === "unknown") {
      // Pending expired / owner changed without a claim.
      registry.FinishIntent(sid, intent_id, "not_running");
      Settle_(ctx, sid, intent_id);
    }
  }
}

/**
 * WS `interrupt` {session_id, intent_id, run_owner, run_id, key, budget_ms}.
 */
export function HandleInterrupt(ctx, ws, msg, opts = {}) {
  const { setTimeout_ = setTimeout, clearTimeout_ = clearTimeout } = opts;
  const registry = ctx.run_registry;
  const sid = msg?.session_id;
  if (!registry || typeof sid !== "string" || sid.length === 0) return;
  if (typeof msg.intent_id !== "string" || msg.intent_id.length === 0) return;
  if (!VALID_KEYS.has(msg.key)) return;
  const run_id = typeof msg.run_id === "string" ? msg.run_id : "";
  const owner = registry.Owner(sid);
  const budget_ms = Math.max(0, Math.min(
    Number.isFinite(msg.budget_ms) ? msg.budget_ms : INTERRUPT_MAX_BUDGET_MS,
    INTERRUPT_MAX_BUDGET_MS,
  ));
  const stub = { intent_id: msg.intent_id, run_id, target: { kind: "unknown" }, turn_id: null };

  if (!ctx.pty_manager.IsAlive(sid)) {
    Ack_(ws, sid, stub, owner, "dead");
    return;
  }
  // The client's view is from an older CLI process: its run id cannot name
  // anything in this one. Explicit stale, nothing written.
  if (typeof msg.run_owner === "string" && msg.run_owner !== owner) {
    Ack_(ws, sid, stub, owner, "stale");
    return;
  }

  const mode = registry.InterruptMode(sid);
  if (mode === "legacy") {
    // pi: raw key only, no turn-safety claim (spec §6.2 有限兼容).
    // win32(spec §3.4): 单发 \x1b 过 ConPTY 输入端不稳定(用户机器
    // conpty-test3: 一次被吞、一次到达),\x03 稳定 —— esc/button 意图一律
    // 映射 ctrl_c 落 \x03。mac/Linux(pi 后端)保持原键不动。
    const key = IsWin32_() && msg.key !== "ctrl_c" ? "ctrl_c" : msg.key;
    ctx.pty_manager.Write(sid, LEGACY_KEY_BYTES[key]);
    Ack_(ws, sid, stub, owner, "legacy_forwarded");
    return;
  }
  if (mode !== "semantic") {
    // Capability unknown is NOT legacy: never send a raw key.
    Ack_(ws, sid, stub, owner, "rejected");
    return;
  }

  const { intent, is_new } = registry.BeginIntent(sid, msg.intent_id, run_id);
  if (!is_new) {
    // Resend after reconnect / multi-tab: reuse the original result or join
    // the wait — never re-write the PTY.
    if (intent.result !== null) {
      Ack_(ws, sid, intent, owner, intent.result);
      return;
    }
    Wait_(ctx, sid, intent, ws, owner, budget_ms, setTimeout_, clearTimeout_);
    Ack_(ws, sid, intent, owner, intent.forwarded ? "forwarded" : "pending");
    return;
  }
  intent.key = msg.key;

  if (intent.target.kind === "unknown") {
    registry.FinishIntent(sid, intent.intent_id, run_id.startsWith("pending:") ? "not_running" : "stale");
    Ack_(ws, sid, intent, owner, intent.result);
    return;
  }
  if (intent.target.kind === "pending") {
    Wait_(ctx, sid, intent, ws, owner, budget_ms, setTimeout_, clearTimeout_);
    Ack_(ws, sid, intent, owner, "pending");
    return;
  }
  // Exact turn (or explicit alias). Cache check only rejects early; the CLI
  // re-verifies at its cancel point.
  if (registry.CliStatus(sid) !== "running") {
    registry.FinishIntent(sid, intent.intent_id, "not_running", intent.target.turn_id);
    Ack_(ws, sid, intent, owner, "not_running");
    return;
  }
  if (registry.Projection(sid).run_id !== intent.target.turn_id) {
    registry.FinishIntent(sid, intent.intent_id, "stale", intent.target.turn_id);
    Ack_(ws, sid, intent, owner, "stale");
    return;
  }
  WriteInterruptFrame_(ctx, sid, intent, intent.target.turn_id, msg.key);
  Wait_(ctx, sid, intent, ws, owner, budget_ms, setTimeout_, clearTimeout_);
  Ack_(ws, sid, intent, owner, "forwarded");
}

/**
 * Session exit / respawn / delete: every waiting intent ends explicitly with
 * `dead` (spec §7 — an old intent never silently disappears).
 */
export function ForgetInterruptWaiters_(ctx, sid, clearTimeout_ = clearTimeout) {
  const waiters = ctx.interrupt_waiters;
  if (!waiters) return;
  for (const [key, w] of waiters) {
    if (!key.startsWith(`${sid}\u0000`)) continue;
    if (w.timer) clearTimeout_(w.timer);
    waiters.delete(key);
    for (const ws of w.sockets) Ack_(ws, sid, w.intent, w.run_owner, "dead");
  }
}

