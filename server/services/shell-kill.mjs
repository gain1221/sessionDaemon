// web/server/services/shell-kill.mjs
//
// Bubble shells panel "停止" (spec 2026-10-15 bubble-shells-entry §5.3).
//
// Path: client shell-kill → server gate → OSC 9996 {op:"kill_task"} → CLI
// HandleKillTaskFrame_ (kills only a running local_bash) → OSC 9997
// metadata.run_control {op:"kill_task", result} → structured-tap →
// OnKillTaskResult_ → shell-kill-ack to the requesting ws.
//
// Results: forwarded (frame written) → accepted | not_running | not_found
// (CLI) | rejected (gate) | timeout (no CLI answer within 5s) | dead (PTY
// gone). Never a raw-key fallback. (win32 exception: rejected immediately —
// the 9996 frame cannot survive ConPTY input; spec 2026-10-16 §3.5.) The
// shell's displayed status changes
// ONLY via the next shells-state (single source of truth) — an accepted ack
// is not a status claim.
//
// Waiters: ctx.shell_kill_waiters_ sid → Map<intent_id, {sockets, task_id,
// timer}>. A duplicate intent_id (reconnect resend / second tab) joins the
// existing wait and never re-writes the PTY. PTY exit answers every waiter
// with dead (ForgetShellKillWaiters_, run-control precedent).

import { BuildRunControlFrame_ } from "./run-control.mjs";
import { WsSend } from "../utils/broadcast.mjs";
import { MakeShellKillAckMessage } from "../protocol.mjs";
import { TASK_ID_RE } from "./shell-output.mjs";
import { IsWin32_ } from "./win32-gate.mjs";

export const SHELL_KILL_TIMEOUT_MS = 5_000;
const CLI_RESULTS_ = new Set(["accepted", "not_running", "not_found"]);

function Waiters_(ctx, sid, create) {
  if (!ctx.shell_kill_waiters_) ctx.shell_kill_waiters_ = new Map();
  let m = ctx.shell_kill_waiters_.get(sid);
  if (!m && create) {
    m = new Map();
    ctx.shell_kill_waiters_.set(sid, m);
  }
  return m;
}

function Ack_(ws, sid, task_id, intent_id, result) {
  try { WsSend(ws, MakeShellKillAckMessage(sid, task_id, intent_id, result)); } catch { /* ws gone */ }
}

function Settle_(ctx, sid, intent_id, result, clearTimeout_) {
  const m = Waiters_(ctx, sid, false);
  const w = m?.get(intent_id);
  if (!w) return false;
  if (w.timer) clearTimeout_(w.timer);
  m.delete(intent_id);
  if (m.size === 0) ctx.shell_kill_waiters_.delete(sid);
  for (const ws of w.sockets) Ack_(ws, sid, w.task_id, intent_id, result);
  return true;
}

export function HandleShellKill_(ctx, ws, msg, opts = {}) {
  const { setTimeout_ = setTimeout, clearTimeout_ = clearTimeout } = opts;
  const sid = msg?.session_id;
  const task_id = msg?.task_id;
  const intent_id = msg?.intent_id;
  if (typeof sid !== "string" || sid === "") return;
  if (typeof intent_id !== "string" || intent_id === "" || intent_id.length > 128) return;
  if (typeof task_id !== "string" || !TASK_ID_RE.test(task_id)) {
    Ack_(ws, sid, String(task_id ?? ""), intent_id, "rejected");
    return;
  }
  if (!ctx.pty_manager?.IsAlive(sid)) {
    Ack_(ws, sid, task_id, intent_id, "dead");
    return;
  }
  const existing = Waiters_(ctx, sid, false)?.get(intent_id);
  if (existing) {
    existing.sockets.add(ws);
    Ack_(ws, sid, task_id, intent_id, "forwarded");
    return;
  }
  const backend = ctx.session_store?.Get(sid)?.cli_backend_id;
  const gate = ctx.shell_state?.KillGate_(sid, task_id);
  if (backend === "pi" || !ctx.run_registry || !gate || !gate.shell_control || !gate.running || gate.stale
      // win32 门禁(spec §3.5): kill_task 的 9996 输入帧被 ConPTY 丢弃,
      // 写了也永远等不到 CLI 应答 —— 直接 rejected,省掉 5s 干等。
      || IsWin32_()) {
    Ack_(ws, sid, task_id, intent_id, "rejected");
    return;
  }
  const w = { sockets: new Set([ws]), task_id, timer: null };
  Waiters_(ctx, sid, true).set(intent_id, w);
  w.timer = setTimeout_(() => Settle_(ctx, sid, intent_id, "timeout", clearTimeout_), SHELL_KILL_TIMEOUT_MS);
  try {
    ctx.pty_manager.Write(sid, BuildRunControlFrame_({
      op: "kill_task",
      seq: ctx.run_registry.NextSeq(sid),
      intent_id,
      task_id,
    }));
  } catch {
    Settle_(ctx, sid, intent_id, "dead", clearTimeout_);
    return;
  }
  Ack_(ws, sid, task_id, intent_id, "forwarded");
}

/** structured-tap hook for a live `metadata.run_control.op === "kill_task"`. */
export function OnKillTaskResult_(ctx, sid, rc, clearTimeout_ = clearTimeout) {
  if (!rc || rc.op !== "kill_task" || typeof rc.intent_id !== "string") return;
  if (!CLI_RESULTS_.has(rc.result)) return;
  // Only the CLI process this server is bound to may answer (a retired
  // process's late ack must not settle a newer intent).
  const bound = ctx.run_registry?.BoundNonce?.(sid) ?? null;
  if (bound === null || rc.process_nonce !== bound) return;
  Settle_(ctx, sid, rc.intent_id, rc.result, clearTimeout_);
}

/** PTY exit / respawn / delete: every waiter ends explicitly with `dead`. */
export function ForgetShellKillWaiters_(ctx, sid, clearTimeout_ = clearTimeout) {
  const m = Waiters_(ctx, sid, false);
  if (!m) return;
  for (const intent_id of [...m.keys()]) Settle_(ctx, sid, intent_id, "dead", clearTimeout_);
}
