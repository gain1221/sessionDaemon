// web/server/services/pty-lifecycle.mjs
import { ForgetInterruptWaiters_, OnRunStateAdvanced_ } from "./run-control.mjs";
import { ForgetShellKillWaiters_ } from "./shell-kill.mjs";
import { BatchedBroadcastData, ThrottledBroadcastStatus, Broadcast, BroadcastSession } from "../utils/broadcast.mjs";
import { MSG, MakeDataMessage, MakeSessionEndedMessage, MakeStatusMessage } from "../protocol.mjs";
import { IsLiveSessionStatus_ } from "./session-status.mjs";
import {
  MaybeRequestRename_,
  MaybeScheduleIntentCheck_,
  CancelIntentCheck_,
} from "./session-title.mjs";
import { HandleStructuredTapData, CleanupStructuredTap_ } from "./structured-tap.mjs";
import { IsStructuredGen_ } from "./storage-gen.mjs";
import { resolve } from "node:path";
import { FindResumableOwnTranscript_, GetSessionCwd_, OrderCandidatesByCliKey_, ProjectLookupRoots_ } from "./session-utils.mjs";
import { LoopMark_, LoopMarkExit_, LOOP_MARK_MIN_BYTES, LoopTraceAll_ } from "./loop-stall.mjs";
// t-4 chain-2 root fix: residual sid sweep on PTY exit. KillSessionTree_ is
// fire-and-forget on the natural-exit path (b); the in-flight guard (D7/D10)
// dedupes with path (a) Kill() when both fire on the same cli_pid.
import { KillSessionTree_ } from "./session-killtree.mjs";

/**
 * Flush any pending 16ms-batched PTY data for a session immediately. Used
 * before MakeSnapshot so the snapshot's tail covers bytes the batch hasn't
 * broadcast yet (resolves the §4.7 reconnect / batched-data race).
 *
 * Only the broadcast target is supported (§4.7.1 approach b). The per-client
 * exclusion approach (a) requires Broadcast-level rework — N-5 mandates an
 * explicit throw so a future caller passing a different target is forced to
 * revisit this function rather than silently broadcasting a payload they
 * expected to be per-client.
 *
 * @param {object} ctx — AppContext
 * @param {string} session_id
 * @param {"broadcast"} [target="broadcast"] — must be "broadcast"; other values throw.
 */
export function DrainPendingData(ctx, session_id, target = "broadcast") {
  if (target !== "broadcast") {
    throw new Error(`DrainPendingData: target ${String(target)} not supported under approach (b)`);
  }
  const batch = ctx.data_batch.get(session_id);
  if (!batch || batch.chunks.length === 0) return;
  const merged = batch.chunks.join("");
  batch.chunks.length = 0;
  if (batch.timer) {
    clearTimeout(batch.timer);
    batch.timer = null;
  }
  if (merged) BroadcastSession(ctx, session_id, MakeDataMessage(session_id, merged), "data");
}

/**
 * D1 capture trigger: snapshot this session's own <id>.jsonl into the mirror
 * if it is a resumable transcript. Best-effort + fully guarded — never throws
 * into the PTY data path. No-op when the mirror is not wired (tests/fixtures).
 */
export function MaybeSnapshotTranscript_(ctx, session_id, platform = process.platform) {
  if (!ctx.transcript_mirror) return;
  try {
    const session = ctx.session_store.Get(session_id);
    if (!session || !session.workspace) return;
    const bases = ProjectLookupRoots_(ctx);
    // Normalize once: a persisted "/ws/" would otherwise be probed as "-ws-"
    // and the mirror would silently capture nothing (data-protection path).
    const workspace = resolve(session.workspace);
    // Try the CLI's own key encoding FIRST (Windows: the session-cwd junction),
    // then the real workspace. Mirroring the wrong copy would snapshot a stale
    // transcript the CLI never reads (issue #69). `platform` is an injection
    // seam so the win32 ordering is testable on POSIX CI.
    const candidates = [];
    let session_cwd = null;
    try { session_cwd = GetSessionCwd_(ctx, session_id, workspace); } catch { /* ignore */ }
    if (session_cwd) {
      candidates.push(...OrderCandidatesByCliKey_(
        [workspace], session_cwd, workspace, platform,
      ));
    } else {
      candidates.push(workspace);
    }
    const own = FindResumableOwnTranscript_(candidates, bases, session_id);
    if (own) ctx.transcript_mirror.SnapshotIfValid_(session_id, own);
  } catch (err) {
    console.warn(`[transcript-mirror] snapshot ${session_id} failed: ${err.message}`);
  }
}

/**
 * Standard PTY on_data handler — shared by HandleSessionCreate and LazyRespawn.
 *
 * @param {object} ctx
 * @param {string} session_id
 * @param {string|Buffer} data
 * @param {boolean} [is_replay=false] — true when this call replays historical
 *   bytes (e.g. scrollback restore). Spec §3.1 forbids stamping
 *   last_running_at on the replay path: replaying an old OSC running frame is
 *   not "real activity now" and would put every restored session into a 60s
 *   sticky window after server restart, jamming auto-install for 60s.
 */
export function HandlePtyData(ctx, session_id, data, is_replay = false) {
  // Y1 (agent-teams stale detection): record PTY activity timestamp.  The
  // team stale-task scanner uses this as a second-check before rolling back
  // a teammate's claim — if the PTY produced output recently, the teammate
  // is alive even if the heartbeat is overdue (likely blocked on a
  // tool-approval prompt).
  const pty_session = ctx.pty_manager.GetSession(session_id);
  if (pty_session) {
    pty_session.last_output_ts = Date.now();
    // First REAL output of this CLI process. services/pty-submit.mjs holds
    // submits until it is old enough: bytes written while the CLI is still
    // starting up get mangled (measured on macOS — a bracketed-paste frame
    // written in the first ~300ms leaked its marker tails into the message).
    // Replay is historical output, not this process's startup.
    if (!is_replay && pty_session.first_output_ts == null) {
      pty_session.first_output_ts = Date.now();
    }
  }

  // SessionStorage is the sole on-disk sink. We still defend against missing
  // storage (tests / fixtures without injection) so legacy callers don't
  // break — production wiring always has session_storage set.
  //
  // I2 invariant — disk is the source of truth. If the persistence layer is
  // wired and Append throws (ENOSPC, EBADF, fs revoked), do NOT broadcast
  // these bytes or advance parser state. Broadcasting would let clients see
  // output that the next snapshot won't contain — exactly the "vanishing
  // content on reconnect" bug class the redesign was built to eliminate.
  // The user observes a frozen terminal; reactivating triggers
  // EnsureSession's IntegrityCheck_ + a fresh snapshot to recover.
  if (ctx.session_storage) {
    // storage_gen stamped sessions (2026-09-17 spec §5.2): structured.log is
    // the single source of truth — skip the raw.log write. The stamp is
    // immutable but this gate is runtime-config aware: structured_render=0
    // (flip-window) falls back to raw writes so persistence never gaps
    // (R2); those events land in raw.log only.
    const structured_only =
      IsStructuredGen_(ctx, session_id) && ctx.config?.structured_render !== false;
    if (!structured_only) {
      try {
        ctx.session_storage.Append(session_id, data);
      } catch (err) {
        console.error(`[session-storage] Append ${session_id} failed, dropping ${data.length} bytes from broadcast to preserve I2: ${err.message}`);
        return;
      }
    }
  }
  BatchedBroadcastData(ctx, session_id, data);
  // 事件循环停顿取证(2026-11-08 卡死事故):大 chunk(≥16KB,典型是 CLI 启动
  // 横幅/大段重绘/71KB param_change)才打 mark —— 小 chunk 是每 16ms 的热路径。
  const trace_big = (data.length >= LOOP_MARK_MIN_BYTES || LoopTraceAll_()) ? data.length : 0;
  const trace_parse = trace_big ? LoopMark_("pty.parse", `${session_id} ${trace_big}B`) : 0;
  const update = ctx.pty_parser.Parse(session_id, data);
  // Send-to-wake readiness is FRAME-level (2026-11-12 review F1): a cold
  // respawn re-Init's the parser at last_status "idle" and the CLI's mount
  // frame is status=idle, which dedupes out of update.status. Consume the
  // flag even on replay so a historical frame can never arm a live chunk.
  let wake_status_frame = false;
  try {
    wake_status_frame = ctx.pty_parser?.TakeStatusFrameSeen_?.(session_id) === true;
  } catch { /* never harm the PTY path */ }
  LoopMarkExit_("pty.parse", trace_parse, `${session_id} ${trace_big}B`);
  // D2 structured tap (spec §4.2): feed the SAME live chunk to the OSC 9997
  // tap — purely additive, the raw `data` broadcast above is untouched. The
  // tap gates itself (config kill-switch → replay → missing Map) with zero
  // per-chunk allocations here; is_replay passes through so historical bytes
  // are never tapped.
  const trace_tap = trace_big ? LoopMark_("pty.tap", `${session_id} ${trace_big}B`) : 0;
  HandleStructuredTapData(ctx, session_id, data, is_replay);
  LoopMarkExit_("pty.tap", trace_tap, `${session_id} ${trace_big}B`);
  // Notify the session-state scanner that an OSC frame arrived — triggers a
  // debounced re-read of the CLI's state file so the server converges to
  // true state without waiting for the 2s polling cycle.
  ctx.session_state_scanner?.NotifyOsc_(session_id);
  if (update) {
    // Extract bypass_permissions before passing to session_store — it needs
    // special handling (stored inside features, not as a top-level field).
    const bypass_update = update.bypass_permissions;
    delete update.bypass_permissions;

    // Run identity (2026-10-14 interrupt spec §6.1): every new-protocol OSC
    // 9998 frame of this chunk goes to the in-memory run registry, in order.
    // Never into session_store (it persists the session object), and never
    // from replayed bytes (a replay must not create aliases / move run_rev).
    const run_observations = update.run_observations;
    delete update.run_observations;
    let run_changed = false;
    if (run_observations && !is_replay && ctx.run_registry) {
      for (const obs of run_observations) {
        run_changed = ctx.run_registry.ObserveCli(session_id, obs, "osc").changed || run_changed;
      }
      // A pending stop may now name its turn (or learn the turn ended).
      if (run_changed) OnRunStateAdvanced_(ctx, session_id);
    }

    // Capture prior status BEFORE Update so we can detect the running→idle
    // edge for the AI auto-rename hook. The Get is only paid when the parser
    // actually produced an update, so the per-chunk hot path is unaffected.
    const prior = ctx.session_store.Get(session_id);
    const prior_status = prior ? prior.status : null;

    // Y4 PTY data resurrection guard (D15, spec §4.1): if the session is
    // already in a terminal state (stopped OR suspended), late OSC frames from
    // in-flight PTY data (buffered during KillSessionTree_'s async wait) must
    // NOT flip status back to "running". Strip the status field — other fields
    // (tokens, cost, bg) still sync to the store (correct terminal values).
    // All status-keyed side effects below naturally extinguish:
    //   - last_running_at stamp requires update.status === "running"
    //   - NotifyStatusChange requires update.status non-empty AND ≠ prior
    //   - MaybeRequestRename_/MaybeSnapshotTranscript_ require idle edge
    // ThrottledBroadcastStatus will broadcast the store's authoritative
    // "stopped" + terminal numeric values (correct data, not stale).
    // NOT a full early-return: storage Append / BatchedBroadcastData /
    // structured tap / NotifyOsc_ already ran above and MUST run —
    // dropping in-flight transcript bytes violates the no-session-loss
    // iron law. Only status-keyed paths are suppressed.
    if (prior && !IsLiveSessionStatus_(prior.status) && update.status) {
      delete update.status;
    }

    // Pending overlay (2026-10-14 interrupt §6.1): while a semantic submit is
    // registered but no CLI turn has claimed it, an idle frame (e.g. the
    // previous turn's late idle) must not end the optimistic running state.
    // The pending ends on the CLI's own claim / no_turn / 30s TTL.
    if (update.status === "idle" && !is_replay && ctx.run_registry?.HasPending(session_id)) {
      delete update.status;
      ctx.pty_parser.SetStatus?.(session_id, "running");
    }

    // Spec §3.1 sticky pty_running gate: stamp running-edge timestamp on
    // live-data path. Replay path (is_replay=true, see signature change below)
    // must NOT stamp — replaying old OSC frames is not "real activity now".
    if (update.status === "running" && !is_replay) {
      update.last_running_at = Date.now();
    }

    ctx.session_store.Update(session_id, update);
    const session = ctx.session_store.Get(session_id);
    // Force-broadcast when status changed OR bg changed — never let throttle
    // swallow a state transition. bg matters because a 0 → N → 0 burst inside
    // one throttle window would otherwise leave the LED stuck on cyan.
    // run_changed: a turn/revision/capability change with an unchanged
    // status must still reach clients (running A → running B).
    const has_status_change = !!update.status || update.bg !== undefined || run_changed;
    // Always send current session state for numeric display fields — when
    // throttle drops intermediate broadcasts, partial `update` objects cause
    // the client to show stale values (e.g. context jumps 70k→4k→70k).
    const status_extras = {
      context_tokens: session?.context_tokens,
      context_limit: session?.context_limit,
      cost_usd: session?.cost_usd,
      bg: session?.bg,
      cache_read: session?.cache_read,
      cache_creation: session?.cache_creation,
      input_tokens: session?.input_tokens,
      output_tokens: session?.output_tokens,
    };
    // Relay-machine-client status push: when PTY status transitions (e.g.
    // running→idle), immediately fire session-alive with the new status so
    // relay-app sees real-time state (sub-second) instead of the coarse
    // 10-min-timeout active/inactive flip. Optional chain guards dev
    // environments where machine_client isn't injected (e.g. local web/server
    // run without relay connection won't crash here).
    if (update.status && update.status !== prior_status) {
      ctx.machine_client?.NotifyStatusChange?.(session_id, update.status);
    }
    ThrottledBroadcastStatus(ctx, session_id, update.status || (session && session.status) || "idle", status_extras, has_status_change);

    // Idle-edge hook: when status transitions running→idle (any non-idle →
    // idle qualifies), kick off the fire-and-forget AI rename attempt.
    //
    // Since spec 2026-11-25-session-intent §5.5 this immediate call is for
    // DEFAULT-named sessions only (first naming must be fast, and it is the
    // tap-absent fallback). AI-named refresh goes through the quiet-window
    // intent judge below instead of the legacy "≥3 messages" blind refresh.
    // Rename/snapshot stay keyed on the STORE edge.
    if (update.status === "idle" && prior_status && prior_status !== "idle") {
      const session_now = ctx.session_store.Get(session_id);
      if (session_now && session_now.name_source === "default") {
        MaybeRequestRename_(ctx, session_id);
      }
      MaybeSnapshotTranscript_(ctx, session_id); // D1: capture the completed turn
      // Settled-turn intent check (spec 2026-11-25-session-intent §5.1):
      // judge whether the topic changed only after the conversation has been
      // quiet for INTENT_QUIET_MS, so several messages typed in a row collapse
      // into one judgement. Emitter-side: never harms the PTY path.
      try { MaybeScheduleIntentCheck_(ctx, session_id); } catch { /* never harm the PTY path */ }
    }
    // 子会话完成回调(2026-11-08 spec §3.2):派发子会话进入 idle → 2s 去抖
    // 后发 child_idle 唤醒主会话。replay 的历史帧不是"现在完成了"。
    //
    // 2026-11-12 事故修复:边沿只看 **parser 自己的** idle 迁移
    // (ApplyOsc9998Payload_ 仅在 status 真变化时产出 update.status),不能
    // 依赖 store 的 prior_status —— status 有两个独立写方(本路径 + session-
    // state 文件扫描器),扫描器抢先落 idle 会把 store 边沿吃掉,导致完成
    // 信号永久丢失(父会话 idle 待命,再无唤醒源)。OnChildIdle 自带单槽
    // 重 arm + 2s 复核,重复调用无副作用。
    // try/catch 与 OnChildExit/OnDialogOpened 同款:发射侧永不连累主路径。
    if (update.status === "idle" && !is_replay) {
      try { ctx.dispatch_registry?.OnChildIdle?.(session_id); } catch { /* never harm the PTY path */ }
    }
    // 离开 idle(任何非 idle 状态:running/error/stopped)即取消未到期的
    // 完成回调;stop/delete/respawn 另有 CleanupSessionResources_ 统一兜底。
    if (!is_replay && update.status && update.status !== "idle") {
      try { ctx.dispatch_registry?.OnChildActive?.(session_id); } catch { /* never harm the PTY path */ }
      // A new turn started before the quiet window elapsed — drop the pending
      // judgement; the next idle edge re-arms it with the merged inputs.
      try { CancelIntentCheck_(ctx, session_id); } catch { /* never harm the PTY path */ }
    }

    // Sync bypass_permissions from CLI actual output — overrides the web-side
    // toggle state to prevent desync (e.g. toggle sent while CLI was busy).
    if (bypass_update !== undefined && session) {
      const current = session.features.bypass_permissions;
      if (current !== bypass_update) {
        ctx.session_store.Update(session_id, { features: { bypass_permissions: bypass_update } });
        Broadcast(ctx, { type: MSG.FEATURE_UPDATE, session_id, features: { bypass_permissions: bypass_update } });
      }
    }
  }
  // Send-to-wake readiness (spec 2026-11-12 §3 D4): a status FRAME (not just
  // a status VALUE change — the boot frame is idle and deduped) proves the CLI
  // TUI is up, so any queued submit may land now. Replay bytes never count.
  // Emitter-side: never throws, never blocks the hot path.
  if ((wake_status_frame || update?.status) && !is_replay) {
    try { ctx.wake_submits?.OnLiveFrame_?.(session_id); } catch { /* never harm the PTY path */ }
  }
}

/**
 * Idempotent cleanup of per-session resources (batch timers, scrollback, parser).
 * Safe to call multiple times — all operations are no-ops on missing keys.
 */
export function CleanupSessionResources_(ctx, session_id) {
  // Send-to-wake (spec 2026-11-12 §3 D4, review F2): stop/delete call
  // pty_manager.Kill, which disposes the node-pty exit listeners — HandlePtyExit
  // never runs on that path. Fail a pending wake queue here, the deterministic
  // teardown point, so a mid-wake stop hands the text back immediately instead
  // of waiting for the 8s fallback. Idempotent (HandlePtyExit already failed it).
  try { ctx.wake_submits?.OnSessionTeardown_?.(session_id); } catch { /* never harm cleanup */ }
  // Run registry (2026-10-14 interrupt §6.1): exit / respawn / delete ends
  // this CLI process's owner — aliases, pending stops, intents and seq go
  // with it. A respawned CLI rebinds from its first live OSC frame.
  ForgetInterruptWaiters_(ctx, session_id);
  // 派发完成回调(2026-11-08 spec §3.3):stop/delete/respawn 也走本清理，
  // 未到期的 idle 计时器必须丢弃 —— HandlePtyExit 在"已 stopped"时会早退，
  // 不能只靠 OnChildExit 取消。
  ctx.dispatch_registry?.CancelChildIdle?.(session_id);
  // Settled-turn intent check (spec 2026-11-25-session-intent §5.1): a
  // stop/delete/respawn must drop the pending quiet-window timer — the PTY
  // is gone and there is nothing left to judge.
  try { CancelIntentCheck_(ctx, session_id); } catch { /* never harm cleanup */ }
  // 2026-11-12 spec F10:stop/suspend/delete 在清理点确定性进入抑制态 ——
  // 不能赌 sweep 恰好观察到 PTY 死亡(同一 tick 内 Stop→reactivate 会让
  // 下一拍 PTY 已复活)。
  ctx.dispatch_registry?.OnChildDead?.(session_id);
  // bubble-shells §5.1/§5.3: pending shell kills end with `dead`; nothing in
  // the shells list can still be running once the CLI process is gone.
  ForgetShellKillWaiters_(ctx, session_id);
  ctx.shell_state?.ForceTerminal_(session_id);
  ctx.run_registry?.Forget(session_id);
  // Flush any pending batched data.
  const batch = ctx.data_batch.get(session_id);
  if (batch) {
    if (batch.timer) clearTimeout(batch.timer);
    const merged = batch.chunks.join("");
    batch.chunks.length = 0;
    batch.timer = null;
    ctx.data_batch.delete(session_id);
    if (merged) BroadcastSession(ctx, session_id, MakeDataMessage(session_id, merged), "data");
  }
  ctx.status_last_ts.delete(session_id);
  const resize_timer = ctx.resize_timers.get(session_id);
  if (resize_timer) { clearTimeout(resize_timer); ctx.resize_timers.delete(session_id); }
  // Also clean up force-resize nudge timer (keyed as session_id + ":force").
  const force_timer = ctx.resize_timers.get(session_id + ":force");
  if (force_timer) { clearTimeout(force_timer); ctx.resize_timers.delete(session_id + ":force"); }
  // The pending final dims for an in-flight force probe are a plain {cols,rows}
  // value (not a timer) — drop it so stale dims don't leak into a respawn.
  ctx.resize_timers.delete(session_id + ":force-dims");
  // Clean up SIGWINCH rate-limit timer and timestamp (issue #351).
  const rate_limited = ctx.resize_timers.get(session_id + ":rate-limited");
  if (rate_limited) { clearTimeout(rate_limited); ctx.resize_timers.delete(session_id + ":rate-limited"); }
  ctx.resize_timers.delete(session_id + ":last-sigwinch");
  // Release the SessionStorage append fd. File stays on disk for snapshots;
  // full removal happens via SessionStore.Delete → SessionStorage.DeleteSession.
  if (ctx.session_storage) {
    try { ctx.session_storage.CloseSession(session_id); }
    catch (err) { console.warn(`[session-storage] CloseSession ${session_id} failed: ${err.message}`); }
  }
  // D2 structured tap teardown (before parser removal): cancel the tap's
  // batch timer, flush its pending batch (last events are broadcast, not
  // dropped), dispose its parser, delete the entry. No-op without a tap Map.
  CleanupStructuredTap_(ctx, session_id);
  // Release the structured-storage fd (bubble history spec §5.1 fd lifecycle).
  // MUST run after CleanupStructuredTap_: the tap's final batch flush (and its
  // retention append) has to land on disk before the fd closes. Best-effort
  // twin of the session_storage release above; absent in test/fixture ctxs.
  if (ctx.structured_storage) {
    try { ctx.structured_storage.CloseSession(session_id); }
    catch (err) { console.warn(`[structured-storage] CloseSession ${session_id} failed: ${err?.message}`); }
  }
  ctx.pty_parser.Remove(session_id);
  ctx.token_ledger?.CloseSegment(session_id); // MR-3 §3.2:封存留表,历史会话快照对账续查(C13,issue #5)
}

/**
 * Land a live session in the resumable `suspended` state.
 *
 * Terminal state ALWAYS wins: a user Stop (or a prior suspend) already landed
 * a non-live status, so a stale intent can never relabel it. Otherwise run the
 * per-session teardown (unless the caller already did), write suspended, clear
 * the scanner cache, and broadcast a status message — NOT SESSION_ENDED, which
 * clients fold into "ended" and drop the pane.
 *
 * Why this helper exists: pty_manager.Kill() disposes the node-pty exit
 * listeners synchronously, so HandlePtyExit does NOT run on the kill path.
 * The idle-suspend sweep must land the state itself (2026-11-11 chunk-1 review
 * RED: relying on the exit callback left zombies marked idle).
 */
export function MarkSessionSuspended_(ctx, session_id, { skip_cleanup = false } = {}) {
  const session = ctx.session_store.Get(session_id);
  if (!session) return false;
  if (!IsLiveSessionStatus_(session.status)) return false;
  if (!skip_cleanup) {
    MaybeSnapshotTranscript_(ctx, session_id);
    CleanupSessionResources_(ctx, session_id);
  }
  ctx.session_store.Update(session_id, {
    status: "suspended",
    pid: null,
    exit_code: null,
    agents: 0,
    bg: 0,
    pending_schedules: [],
  });
  ctx.session_state_scanner?.ForceClear_(session_id);
  Broadcast(ctx, MakeStatusMessage(session_id, "suspended", {
    bg: 0,
    agents: 0,
    pending_schedules: [],
  }));
  return true;
}

/**
 * Standard PTY on_exit handler — shared by HandleSessionCreate and LazyRespawn.
 */
export function HandlePtyExit(ctx, session_id, exit_code) {
  ctx.goals?.pause(session_id, "进程退出，请对账后恢复");
  console.log(`[server] Session ${session_id} PTY exited (code ${exit_code})`);
  // Send-to-wake failure path (spec 2026-11-12 §3 D4): a PTY that dies before
  // the queued text landed must fail the queue BEFORE any early return below
  // (the session may already be stopped/deleted). Emitter-side: never throws.
  try { ctx.wake_submits?.OnPtyExit_?.(session_id); } catch { /* never harm the exit path */ }
  MaybeSnapshotTranscript_(ctx, session_id); // D1: final snapshot before teardown
  CleanupSessionResources_(ctx, session_id);

  // Idle auto-suspend race (spec 2026-11-11-session-idle-suspend §4 D3): if an
  // intent is outstanding when a natural exit lands, convert it to suspended.
  // Consume it exactly once, before any early return, so it can never leak.
  const suspending = ctx.suspended_sessions?.delete(session_id) === true;

  // Guard: if session was already stopped/deleted by HandleSessionStop or
  // HandleSessionDelete, don't send duplicate events or trigger a duplicate
  // residual sweep. Path (a) Kill() already fired KillSessionTree_ on this
  // cli_pid; the in-flight guard (D7/D10) would dedupe anyway, but skipping
  // here also avoids a duplicate session_ended broadcast.
  const session = ctx.session_store.Get(session_id);
  if (!session) return;
  // Terminal state wins over a stale suspend intent (spec §5): a user Stop
  // must never be relabeled suspended.
  if (!IsLiveSessionStatus_(session.status)) return;
  if (suspending) {
    // Cleanup already ran at the top of this handler.
    MarkSessionSuspended_(ctx, session_id, { skip_cleanup: true });
    return;
  }

  // D2 (spec §4.1 path b): capture cli_pid BEFORE Update nulls it.
  // CleanupSessionResources_ doesn't touch session_store, so session.pid is
  // still the live CLI pid here. The Update below sets pid=null.
  const cli_pid = session.pid;

  // §6.4.1 fallback: CLI abnormal exit may skip OSC agents=0; force zero here
  // to prevent sticky last_agents from jamming subagent_via_osc forever. The
  // real exit state is "stopped" (not the spec's "exited" typo, see D2).
  // Also force bg=0: a dead PTY has no running background tasks. The state
  // file scanner would otherwise keep reading a stale bg from the
  // now-orphaned state file.
  // Also clear pending_schedules: the ⏰ badge is a liveness claim, and the
  // scanner's ScanOnce_ skips non-alive sessions — a dead PTY never gets the
  // [] overwrite from ApplyTrueState_, so the terminal Update must be the
  // authority here (LED table ranks pending over stopped ⇒ stale list would
  // paint a dead session amber instead of grey).
  ctx.session_store.Update(session_id, { status: "stopped", pid: null, exit_code, agents: 0, bg: 0, pending_schedules: [] });
  // Drop the state file + scanner cache so a future respawn (different
  // cli_pid) doesn't inherit stale bg from this session's residue.
  ctx.session_state_scanner?.ForceClear_(session_id);
  Broadcast(ctx, MakeSessionEndedMessage(session_id, exit_code));

  // 派发级联(spec 2026-12-06 §4.2):父会话自然退出 → 它派发的存活子会话一并停。
  // 放在父 SESSION_ENDED 之后(父先子后),且在 !session / 已终态 / suspending
  // 三个早退之后 —— 已终态说明 stop/delete 路径已级联过,suspending 是挂起不级联。
  // fire-and-forget + try/catch:级联失败永不连累退出主路径。
  try {
    ctx.dispatch_registry?.StopChildren?.(session_id);
  } catch { /* never break the exit path */ }

  // dispatch-orchestration hook (spec 2026-11-07 §4.3): dispatched child
  // exit → child_exit event to the parent. fire-and-forget + try/catch ——
  // 派发监控失败永不连累退出主路径;registry 侧判 parent_session_id,
  // 非子会话零事件。
  try {
    ctx.dispatch_registry?.OnChildExit?.(session_id, exit_code);
  } catch { /* never break the exit path */ }

  // chain-2 root fix (spec §4.1 path b): PTY exited but in-session agent
  // background process groups spawned via `run_in_background` may still live
  // in the same session (node-pty setsid ⇒ pid==sid; master close only
  // SIGHUPs the leader, which is already dead). Fire-and-forget the residual
  // sid sweep — KillSessionTree_ scans /proc for session==cli_pid and
  // SIGTERM→SIGKILL leaf→root. The in-flight guard dedupes with path (a)
  // Kill() if both fire on the same cli_pid. .catch never throws into the
  // exit path; failures are warned for janitor follow-up.
  //
  // ctx.kill_session_tree_fn is a test-injection override (defaults to the
  // imported KillSessionTree_) so unit tests can spy on the cli_pid capture
  // without running real /proc scans — the sid-sweep algorithm itself is
  // covered by session-killtree.test.mjs with a fake /proc tmp dir.
  if (cli_pid) {
    const killTree = ctx.kill_session_tree_fn ?? KillSessionTree_;
    killTree(ctx, session_id, { cli_pid })
      .catch((e) => console.warn(`[pty-lifecycle] KillSessionTree_ residual sweep ${session_id} (pid ${cli_pid}) failed: ${e?.message}`));
  }
}
