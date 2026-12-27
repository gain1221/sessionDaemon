// web/server/services/wake-submit.mjs
//
// Send-to-wake queue (spec 2026-11-12-suspended-send-wake §3 D2).
//
// A suspended session has no PTY. Instead of dropping an input-submit, the WS
// input handler enqueues it here: the service cold-respawns the session and
// delivers the text once the CLI proves it is up (first parser-produced status
// frame) or after a bounded fallback. Failures (cap / spawn throw / PTY exit /
// hard timeout) are reported back to the submitting socket with the original
// text so the client can restore the draft.
//
// Ordering: multiple sends during one wake are delivered in FIFO with a small
// gap (the paste-threshold splitter must not merge two submissions).
//
// The queue is intentionally in-memory only: a browser disconnect/reload does
// not cancel it (the server keeps delivering). A server restart inside the
// wake window loses it — carried-forward debt (spec §6).

import { Broadcast, WsSend } from "../utils/broadcast.mjs";
import { MSG, MakeInputWakeMessage } from "../protocol.mjs";
import { RespawnSession_ } from "./session-respawn.mjs";
import { HandlePtyData, HandlePtyExit } from "./pty-lifecycle.mjs";
import { IsLiveSessionStatus_ } from "./session-status.mjs";

export const WAKE_READY_FALLBACK_MS = 8000;
export const WAKE_HARD_TIMEOUT_MS = 30000;
export const WAKE_ITEM_GAP_MS = 250;

const DEFAULT_MAX_ACTIVE = 50;

/**
 * @param {object} ctx AppContext
 * @param {{ deliver: Function, respawn?: Function, set_timeout?: Function, clear_timeout?: Function }} opts
 *   deliver(ctx, session_id, text, submission_id) — the WS-layer submit core.
 */
export function CreateWakeSubmitService(ctx, opts = {}) {
  const deliver = opts.deliver;
  if (typeof deliver !== "function") {
    throw new Error("CreateWakeSubmitService: deliver is required");
  }
  const respawn = opts.respawn ?? RespawnSession_;
  const set_timeout_ = opts.set_timeout ?? setTimeout;
  const clear_timeout_ = opts.clear_timeout ?? clearTimeout;

  /** @type {Map<string, {items: Array<{text:string,submission_id:any,ws:any,on_phase?:Function}>, flushing:boolean, fallback:any, timeout:any, gap:any}>} */
  const queues_ = new Map();

  function ActiveCount_() {
    // Same predicate as the WS create path (session-handlers ActiveSessionCount_);
    // suspended sessions never consume a slot.
    return (ctx.session_store?.List?.() || []).filter((s) => IsLiveSessionStatus_(s.status)).length;
  }

  function MaxActive_() {
    const n = ctx?.config?.max_active_sessions;
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_ACTIVE;
  }

  function BroadcastPhase_(session_id, submission_id, phase, on_phase) {
    try { on_phase?.(phase); } catch { /* state bookkeeping must never break delivery */ }
    try {
      Broadcast(ctx, MakeInputWakeMessage(session_id, submission_id, phase));
    } catch { /* observability must never break the input path */ }
  }

  function ClearTimers_(q) {
    if (!q) return;
    for (const key of ["fallback", "timeout", "gap"]) {
      if (q[key] != null) {
        try { clear_timeout_(q[key]); } catch { /* ignore */ }
        q[key] = null;
      }
    }
  }

  /** True while at least one submit is waiting for this session to become ready. */
  function HasPending_(session_id) {
    const q = queues_.get(session_id);
    return !!q && q.items.length > 0;
  }

  /** Fail every queued item: broadcast the phase, then send the text back to its socket. */
  function Fail_(session_id, reason) {
    const q = queues_.get(session_id);
    if (!q) return;
    ClearTimers_(q);
    queues_.delete(session_id);
    const items = q.items.splice(0);
    for (const item of items) {
      BroadcastPhase_(session_id, item.submission_id, "failed", item.on_phase);
      if (!item.ws) continue;
      try {
        WsSend(item.ws, {
          type: MSG.ERROR,
          code: "WAKE_SUBMIT_FAILED",
          session_id,
          submission_id: item.submission_id,
          text: item.text,
          message: `会话唤醒失败，消息未发送${reason ? `：${reason}` : ""}`,
        });
      } catch { /* a dead socket must not break the sweep */ }
    }
  }

  /** Deliver queued items FIFO. Called by the first live CLI frame or the fallback timer. */
  function Flush_(session_id) {
    const q = queues_.get(session_id);
    if (!q || q.flushing) return;
    ClearTimers_(q);
    q.flushing = true;

    const step = () => {
      const cur = queues_.get(session_id);
      if (!cur) return;
      if (cur.items.length === 0) { queues_.delete(session_id); return; }
      const live = ctx.session_store?.Get?.(session_id);
      let alive = true;
      try { alive = ctx.pty_manager?.IsAlive?.(session_id) !== false; } catch { alive = true; }
      if (!live || !IsLiveSessionStatus_(live.status) || !alive) {
        Fail_(session_id, "会话未就绪");
        return;
      }
      const item = cur.items.shift();
      try {
        deliver(ctx, session_id, item.text, item.submission_id);
      } catch (err) {
        // A throwing write must never be reported as 'delivered'. Put the item
        // back so Fail_ hands the text to its socket (draft restore); the
        // watchdog probe may also fire — both say "this may not have landed".
        console.warn(`[wake-submit] deliver ${session_id} failed: ${err?.message || err}`);
        cur.items.unshift(item);
        Fail_(session_id, "投递失败");
        return;
      }
      BroadcastPhase_(session_id, item.submission_id, "delivered", item.on_phase);
      if (cur.items.length === 0) { queues_.delete(session_id); return; }
      cur.gap = set_timeout_(step, WAKE_ITEM_GAP_MS);
    };
    step();
  }

  /**
   * Enqueue one input-submit. The first item triggers the cold respawn; further
   * items while the queue exists just append (the CLI may already be spawning).
   * @returns {{ok:true} | {ok:false, code:string, limit?:number, message?:string}}
   */
  function QueueSubmit_(session_id, item) {
    if (!session_id || !item || typeof item.text !== "string") {
      return { ok: false, code: "NOT_WAKEABLE" };
    }
    const pending = queues_.get(session_id);
    if (pending) {
      pending.items.push({ text: item.text, submission_id: item.submission_id, ws: item.ws ?? null, on_phase: item.on_phase });
      return { ok: true };
    }
    const session = ctx.session_store?.Get?.(session_id);
    if (!session || session.status !== "suspended" || session.read_only === true) {
      return { ok: false, code: "NOT_WAKEABLE" };
    }
    const max = MaxActive_();
    if (ActiveCount_() >= max) {
      return { ok: false, code: "MAX_ACTIVE_SESSIONS", limit: max };
    }
    // Re-read right before the respawn: a Stop / delete may have landed since
    // the first read (same guard as the idle-suspend sweep).
    const fresh = ctx.session_store?.Get?.(session_id);
    if (!fresh || fresh.status !== "suspended" || fresh.read_only === true) {
      return { ok: false, code: "NOT_WAKEABLE" };
    }
    try {
      respawn(ctx, fresh, { on_data: HandlePtyData, on_exit: HandlePtyExit });
    } catch (err) {
      return { ok: false, code: "WAKE_RESPAWN_FAILED", message: err?.message || String(err) };
    }
    const q = {
      items: [{ text: item.text, submission_id: item.submission_id, ws: item.ws ?? null, on_phase: item.on_phase }],
      flushing: false,
      fallback: null,
      timeout: null,
      gap: null,
    };
    queues_.set(session_id, q);
    BroadcastPhase_(session_id, item.submission_id, "queued", item.on_phase);
    q.fallback = set_timeout_(() => Flush_(session_id), WAKE_READY_FALLBACK_MS);
    q.timeout = set_timeout_(() => Fail_(session_id, "唤醒超时"), WAKE_HARD_TIMEOUT_MS);
    return { ok: true };
  }

  /**
   * Enqueue-only entry for a session that is already being activated
   * (spec 2026-12-11 §4.3). No respawn, no `suspended` requirement — the
   * activation path owns spawning; this only gates DELIVERY on readiness (first
   * live frame / fallback / hard timeout). Read-only rows and unknown sessions
   * are still refused.
   * @returns {{ok:true} | {ok:false, code:string}}
   */
  function QueueReady_(session_id, item) {
    if (!session_id || !item || typeof item.text !== "string") {
      return { ok: false, code: "NOT_WAKEABLE" };
    }
    const session = ctx.session_store?.Get?.(session_id);
    if (!session || session.read_only === true) {
      return { ok: false, code: "NOT_WAKEABLE" };
    }
    const pending = queues_.get(session_id);
    if (pending) {
      pending.items.push({ text: item.text, submission_id: item.submission_id, ws: item.ws ?? null, on_phase: item.on_phase });
      return { ok: true };
    }
    const q = {
      items: [{ text: item.text, submission_id: item.submission_id, ws: item.ws ?? null, on_phase: item.on_phase }],
      flushing: false,
      fallback: null,
      timeout: null,
      gap: null,
    };
    queues_.set(session_id, q);
    BroadcastPhase_(session_id, item.submission_id, "queued", item.on_phase);
    q.fallback = set_timeout_(() => Flush_(session_id), WAKE_READY_FALLBACK_MS);
    q.timeout = set_timeout_(() => Fail_(session_id, "唤醒超时"), WAKE_HARD_TIMEOUT_MS);
    return { ok: true };
  }

  /** First real CLI frame after the respawn proves the TUI is consuming input. */
  function OnLiveFrame_(session_id) {
    if (HasPending_(session_id)) Flush_(session_id);
  }

  /** PTY died before the queued text landed (stop / crash / spawn failure). */
  function OnPtyExit_(session_id) {
    if (HasPending_(session_id)) Fail_(session_id, "PTY 已退出");
  }

  /**
   * Deterministic teardown (stop / delete / idle-suspend / model-provider
   * reconfigure). Those paths call pty_manager.Kill, which disposes the
   * node-pty exit listeners — OnPtyExit_ never runs there. Failing from the
   * cleanup point is the only way a mid-wake stop hands the text back before
   * the fallback timer. Idempotent.
   */
  function OnSessionTeardown_(session_id) {
    if (HasPending_(session_id)) Fail_(session_id, "会话已关闭");
  }

  function Stop() {
    for (const q of queues_.values()) {
      ClearTimers_(q);
      // Items still queued have never entered deliver(). On shutdown persist
      // that fact without waking clients or returning drafts to dying sockets.
      for (const item of q.items) {
        try { item.on_phase?.("failed"); } catch { /* drain the remaining sessions */ }
      }
    }
    queues_.clear();
  }

  return { QueueSubmit_, QueueReady_, HasPending_, OnLiveFrame_, OnPtyExit_, OnSessionTeardown_, Stop, Fail_ };
}
