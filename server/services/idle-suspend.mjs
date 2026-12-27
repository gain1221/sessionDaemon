// web/server/services/idle-suspend.mjs
//
// Idle auto-suspend (spec 2026-11-11-session-idle-suspend §4 D2).
//
// A session that has been idle long enough, with no viewer, no background
// work, no pending dialog/schedule/run, and no dispatch family, gets its PTY
// killed and is landed in `suspended` (resumable) — NOT `stopped`.
//
// IMPORTANT: pty_manager.Kill() disposes the node-pty exit listeners
// synchronously, so HandlePtyExit does NOT run on this path. The sweep must
// land the state itself via MarkSessionSuspended_ (which runs the same
// per-session teardown a real exit would). This is the real production path.
//
// ctx.suspended_sessions + the HandlePtyExit `suspending` branch are kept as
// defense in depth ONLY: with today's synchronous Kill the intent is added and
// deleted inside the same tick, so no exit callback can observe it. They exist
// so a future async kill path can reuse the same "terminal state wins"
// conversion — not because a reachable race exists today.

import { IsLiveSessionStatus_ } from "./session-status.mjs";
import { MarkSessionSuspended_ } from "./pty-lifecycle.mjs";

const DEFAULT_IDLE_MS = 30 * 60_000;
const DEFAULT_INTERVAL_MS = 60_000;
const INTENT_TIMEOUT_MS = 20_000;

/** Is any live (non node-view) ws client currently interested in this session? */
function HasViewer_(ctx, session_id) {
  const clients = ctx.wss?.clients;
  if (!clients) return false;
  for (const client of clients) {
    if (!client || client._node_view) continue;
    if (client.readyState !== (client.OPEN ?? 1)) continue;
    const interests = client._interest_sessions;
    // Undeclared (legacy client) = it may be viewing anything → conservative.
    if (interests == null) return true;
    if (interests.has(session_id)) return true;
  }
  return false;
}

/** Does this session have any live dispatch child? (never suspend the parent) */
function HasLiveChild_(ctx, session_id) {
  return ctx.session_store.List().some(
    (s) => s.parent_session_id === session_id && IsLiveSessionStatus_(s.status),
  );
}

function IdleMs_(ctx) {
  const n = ctx?.config?.idle_suspend_ms;
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_IDLE_MS;
}

/**
 * Keep-active floor (spec 2026-11-12-idle-suspend-keep-active-floor §3 D1):
 * never suspend while the machine holds at or below N live sessions. Default
 * 10; 0 disables the floor (legacy aggressive sweep). Absent config = 10.
 *
 * Exported so the startup banner (index.mjs) and the sweep share ONE
 * default/off mapping — the banner must never promise a different floor than
 * the sweep enforces.
 */
export function KeepActiveFloor_(ctx) {
  const n = ctx?.config?.idle_suspend_keep_active;
  return Number.isFinite(n) && n >= 0 ? n : 10;
}

function LastActivityMs_(ctx, session) {
  const a = Number(session.last_active_at) || 0;
  let b = 0;
  try { b = Number(ctx.pty_manager?.GetLastOutputTs?.(session.id)) || 0; } catch { b = 0; }
  return Math.max(a, b);
}

function CheapGatesOk_(ctx, session) {
  if (session.status !== "idle") return false;
  if (!IsLiveSessionStatus_(session.status)) return false;
  if (!ctx.pty_manager?.IsAlive?.(session.id)) return false;
  if ((session.bg ?? 0) > 0 || (session.agents ?? 0) > 0) return false;
  if (session.pending_dialog) return false;
  if (["active", "waiting"].includes(session.goal?.status)) return false;
  if ((session.pending_schedules ?? []).length > 0) return false;
  if (session.parent_session_id || session.dispatch_meta) return false;
  if (HasLiveChild_(ctx, session.id)) return false;
  if (ctx.run_registry?.HasPending?.(session.id)) return false;
  return true;
}

export function CreateIdleSuspendService(ctx, opts = {}) {
  const now_ = opts.now_ ?? Date.now;
  const interval_ms = opts.interval_ms ?? DEFAULT_INTERVAL_MS;
  const suspend_fn_ = opts.suspend_fn ?? MarkSessionSuspended_;
  let timer = null;
  /** @type {Map<string, number>} intent id → add timestamp (defense-in-depth bookkeeping; the synchronous Kill path deletes the intent in the same tick) */
  const intent_at_ = new Map();

  // Defense-in-depth cleanup for the intent set. The production kill path is
  // synchronous and clears its own intent before the next tick, so this only
  // matters if a future async kill path starts leaving intents behind.
  function PruneIntents_(now) {
    const set = ctx.suspended_sessions;
    if (!set) return;
    for (const sid of [...set]) {
      const alive = (() => { try { return ctx.pty_manager?.IsAlive?.(sid); } catch { return false; } })();
      if (!alive) { set.delete(sid); intent_at_.delete(sid); continue; }
      const at = intent_at_.get(sid);
      if (at != null && now - at > INTENT_TIMEOUT_MS) {
        set.delete(sid);
        intent_at_.delete(sid);
        console.warn(`[idle-suspend] ${sid} still alive ${INTENT_TIMEOUT_MS}ms after kill intent; retrying later`);
      }
    }
    // Exit handler deletes from the set; drop any orphaned timestamps.
    for (const sid of intent_at_.keys()) if (!set.has(sid)) intent_at_.delete(sid);
  }

  function SweepOnce_() {
    const idle_ms = IdleMs_(ctx);
    if (!(idle_ms > 0)) return 0;
    const now = now_();
    PruneIntents_(now);

    // Keep-active floor (spec 2026-11-12 §3 D1/D3): live = non stopped /
    // non suspended. At or below the floor nothing is suspended at all; above
    // it only the excess is released. Light users (2-3 sessions) never lose a
    // PTY; heavy users still free memory beyond N.
    const keep = KeepActiveFloor_(ctx);
    const sessions = ctx.session_store.List();
    const live_n = sessions.filter((s) => IsLiveSessionStatus_(s.status)).length;
    let excess = keep > 0 ? live_n - keep : Infinity;
    if (excess <= 0) return 0;

    // Collect the eligible candidates first, then release the LEAST recently
    // active ones — protection favors sessions the user touched recently.
    const candidates = [];
    for (const session of sessions) {
      if (ctx.suspended_sessions?.has(session.id)) continue;
      if (!CheapGatesOk_(ctx, session)) continue;
      if (now - LastActivityMs_(ctx, session) < idle_ms) continue;
      if (HasViewer_(ctx, session.id)) continue;
      candidates.push(session);
    }
    candidates.sort((a, b) => LastActivityMs_(ctx, a) - LastActivityMs_(ctx, b));

    let suspended_n = 0;
    for (const session of candidates) {
      if (excess <= 0) break;
      // Re-read right before killing: the session may have started a turn or
      // gained a viewer since List() was taken (idle→running is optimistic).
      const fresh = ctx.session_store.Get(session.id);
      if (!fresh || !CheapGatesOk_(ctx, fresh)) continue;
      const idle_for_ms = now - LastActivityMs_(ctx, fresh);
      if (idle_for_ms < idle_ms) continue;
      if (HasViewer_(ctx, session.id)) continue;

      ctx.suspended_sessions?.add(session.id);
      intent_at_.set(session.id, now);
      try {
        ctx.pty_manager.Kill(session.id);
      } catch (err) {
        ctx.suspended_sessions?.delete(session.id);
        intent_at_.delete(session.id);
        console.warn(`[idle-suspend] Kill ${session.id} failed: ${err?.message || err}`);
        continue;
      }
      // Kill disposes the exit listener, so the intent will never be consumed
      // by HandlePtyExit on this path. Drop it and land the state here.
      ctx.suspended_sessions?.delete(session.id);
      intent_at_.delete(session.id);
      try {
        if (suspend_fn_(ctx, session.id)) {
          suspended_n += 1;
          // Only a LANDED suspension consumes the excess budget: a failed
          // landing must never push live below the keep-active floor.
          excess -= 1;
          // Observable success path: before this line, a suspension was only
          // inferable from a missing exit log + the persisted status (the
          // 2026-11-12 incident had to be reconstructed from timestamps).
          console.log(
            `[idle-suspend] suspended ${session.id} (idle ${Math.round(idle_for_ms / 60_000)}min)`,
          );
        }
      } catch (err) {
        console.warn(`[idle-suspend] land suspended ${session.id} failed: ${err?.message || err}`);
      }
    }
    return suspended_n;
  }

  function Start() {
    if (!(IdleMs_(ctx) > 0) || timer) return;
    timer = setInterval(() => {
      try { SweepOnce_(); } catch (err) {
        console.warn(`[idle-suspend] sweep failed: ${err?.message || err}`);
      }
    }, interval_ms);
    timer.unref?.();
  }

  function Stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return { SweepOnce_, Start, Stop };
}