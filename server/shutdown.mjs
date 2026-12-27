// web/server/shutdown.mjs

import { KillAllHeadless } from "./services/headless-runner.mjs";
import { MaybeSnapshotTranscript_ } from "./services/pty-lifecycle.mjs";
import { FlushAllStructuredTaps_ } from "./services/structured-tap.mjs";
import { FlushAllDataBatches } from "./utils/broadcast.mjs";
import { IsLiveSessionStatus_ } from "./services/session-status.mjs";
import { StopCapsRetry_ } from "./services/caps-retry.mjs";
import { StopRelayWatchdog_ } from "./services/relay-watchdog.mjs";
import { StopPetResident } from "./services/standby-pet.mjs";
import { ShouldExitOnUncaught_ } from "./services/listen-error.mjs";
import { RemoveServerPortFile_ } from "./services/server-port-file.mjs";
import { ReleaseInstanceLocks_ } from "./services/data-dir-lock.mjs";

/**
 * D0(a) graceful drain: force a final mirror snapshot for every active
 * (non-stopped) session before PTYs are killed, locking in the last valid
 * transcript state. Best-effort; reuses the guarded MaybeSnapshotTranscript_.
 */
export function DrainTranscripts_(ctx) {
  if (!ctx.transcript_mirror) return;
  for (const session of ctx.session_store.List()) {
    if (!IsLiveSessionStatus_(session.status)) continue;
    MaybeSnapshotTranscript_(ctx, session.id);
  }
}

/**
 * Iron-rule data-preservation drain. Called by Shutdown AND by code paths
 * that intend to `process.exit(0)` outside the signal handler (e.g. the
 * auto-update installer's handoff to the trampoline). The signal handler
 * does additional cleanup (HTTP close, WS terminate, KillAll) appropriate
 * to a normal shutdown; PreExitDrain is the strict minimum to avoid
 * losing user session data.
 *
 * Iron rule (CLAUDE.md): "Any change must not cause user session loss."
 * Flushing session_store + session_storage + transcript mirror before
 * exiting protects in-memory writes that were waiting on the debounce.
 */
export function PreExitDrain(ctx) {
  // Flush any 16ms-batched PTY chunks FIRST so connected browsers get the
  // tail of their terminal output before the process closes its WS
  // sockets. Bytes that already passed through pty-lifecycle.mjs are on
  // disk (Append runs before BatchedBroadcastData), so a missed broadcast
  // is recoverable via reconnect+snapshot. Draining here is a UX polish.
  //
  // Note: this drain is NOT a barrier. PTYs are not paused before
  // session_storage.Shutdown() (below). Any bytes the kernel hands us in
  // the sub-millisecond window between Shutdown() returning and
  // process.exit() will hit the I2 invariant in pty-lifecycle.mjs
  // (Append throws on closed fd → broadcast skipped) and are lost —
  // identical to the SIGKILL exposure. Same gap exists in the SIGTERM
  // path. Documented, accepted.
  try { FlushAllDataBatches(ctx); }
  catch (e) { console.warn(`[shutdown] FlushAllDataBatches failed: ${e.message}`); }
  // H6 (2026-09-17 spec §5.7): drain every pending structured-tap batch —
  // symmetric to FlushAllDataBatches above. Single-source sessions lose
  // their tail permanently without this; mandatory, best-effort.
  try { FlushAllStructuredTaps_(ctx); }
  catch (e) { console.warn(`[shutdown] FlushAllStructuredTaps_ failed: ${e.message}`); }
  // session_store.Flush() persists pending writes (sync).
  if (ctx.session_store && typeof ctx.session_store.Flush === "function") {
    try { ctx.session_store.Flush(); }
    catch (e) { console.warn(`[shutdown] session_store.Flush failed: ${e.message}`); }
  }
  // ui_prefs flush.
  if (ctx.ui_prefs && typeof ctx.ui_prefs.Flush === "function") {
    try { ctx.ui_prefs.Flush(); }
    catch (e) { console.warn(`[shutdown] ui_prefs.Flush failed: ${e.message}`); }
  }
  // fsync + close every open SessionStorage fd.
  if (ctx.session_storage && typeof ctx.session_storage.Shutdown === "function") {
    try { ctx.session_storage.Shutdown(); }
    catch (e) { console.warn(`[shutdown] session_storage.Shutdown failed: ${e.message}`); }
  }
  // fsync + close every open structured-storage fd (fd sweep, §5.7).
  if (ctx.structured_storage && typeof ctx.structured_storage.CloseAllFds === "function") {
    try { ctx.structured_storage.CloseAllFds(); }
    catch (e) { console.warn(`[shutdown] structured_storage.CloseAllFds failed: ${e.message}`); }
  }
  // Structured storage v2 (issue #6 / t-b13): WAL-checkpoint + close every
  // open session.db handle. Sits after the fd sweep so the structured.log
  // tail is already flushed (log is the recovery source of truth; the DB is
  // its derived twin — wal_checkpoint(TRUNCATE) + close leaves the twin at
  // its last committed transaction). Best-effort, symmetric to the slots
  // above; the existing slot order is otherwise unchanged.
  if (ctx.session_db && typeof ctx.session_db.CheckpointAndClose_ === "function") {
    try { ctx.session_db.CheckpointAndClose_(); }
    catch (e) { console.warn(`[shutdown] session_db.CheckpointAndClose_ failed: ${e.message}`); }
  }
  // Lock in last transcript snapshot for every live session.
  try { DrainTranscripts_(ctx); }
  catch (e) { console.warn(`[shutdown] DrainTranscripts_ failed: ${e.message}`); }
}

/**
 * Graceful shutdown — stop all PTYs, flush state, close connections.
 */
export function RegisterShutdown(ctx) {
  async function Shutdown(signal) {
    // Guard against double shutdown (e.g. SIGINT then SIGTERM in quick succession).
    if (ctx.shutting_down) return;
    ctx.shutting_down = true;

    console.log(`[server] ${signal} received, shutting down...`);

    // Stop heartbeat.
    if (ctx.ws_ping_timer) clearInterval(ctx.ws_ping_timer);

    // Stop pending CLI-capability retries (2026-11-25): they are unref'd, but
    // clearing explicitly avoids a stray probe spawn during drain.
    if (ctx.caps_retry) {
      try { StopCapsRetry_(ctx.caps_retry); } catch { /* ignore */ }
      ctx.caps_retry = null;
    }

    // Stop the relay health watchdog (2026-12-10): unref'd and a no-op once
    // the machine client is stopped, but clearing it keeps shutdown quiet.
    try { StopRelayWatchdog_(ctx); } catch { /* ignore */ }

    // Stop the models auto-retry loop (if a preload failed earlier and the
    // 60s recovery interval is still pending). unref'd so it won't block exit,
    // but clearing it explicitly avoids a stray tick during drain.
    if (ctx.models_retry_timer) {
      clearInterval(ctx.models_retry_timer);
      ctx.models_retry_timer = null;
    }

    // Stop Agent Teams stale scanner + file watchers.
    if (ctx.team_stale_scanner) {
      try { ctx.team_stale_scanner.Stop(); } catch { /* ignore */ }
    }
    if (ctx.team_watcher) {
      // StopAll returns a promise but we don't await — shutdown is sync;
      // chokidar handles will be released when the process exits.
      try { ctx.team_watcher.StopAll(); } catch { /* ignore */ }
    }

    // Stop UI prefs file watcher — must run BEFORE PreExitDrain's Flush so the
    // watcher doesn't fire mid-flush (self-write suppression by hash would catch
    // it anyway, but stopping first is belt-and-suspenders + frees the fd).
    // Fire-and-forget:StopWatcher 是 async,但 shutdown 是同步路径,不 await;
    // 与上方 team_watcher.StopAll 对称,5s forced exit timer 兜底(spec §3.7.2 / §4.11)。
    if (ctx.ui_prefs && typeof ctx.ui_prefs.StopWatcher === "function") {
      try { ctx.ui_prefs.StopWatcher(); } catch { /* ignore */ }
    }
    if (ctx.agent_watcher && typeof ctx.agent_watcher.StopWatcher === "function") {
      try { ctx.agent_watcher.StopWatcher(); } catch { /* ignore */ }
    }

    // Stop auto-update polling + installer tick timer.
    if (ctx.auto_updater) {
      try { ctx.auto_updater.client.Stop(); } catch { /* ignore */ }
      try { ctx.auto_updater.installer.Stop(); } catch { /* ignore */ }
    }

    // Stop subagent guard scanner.
    if (ctx.agent_busy_scanner) {
      try { ctx.agent_busy_scanner.Stop(); } catch { /* ignore */ }
    }

    // Stop process janitor (orphan/zombie defense Layer 3, spec §4.3).
    // unref'd timer so it wouldn't block exit, but Stop() clears it cleanly.
    if (ctx.process_janitor) {
      try { ctx.process_janitor.Stop(); } catch { /* ignore */ }
    }

    // Stop session true-state scanner (LED accuracy). Timers are unref()'d so
    // they wouldn't keep the process alive, but Stop() clears the pending-reads
    // set + notify timer for cleanliness. Mirrors the agent_busy_scanner block.
    if (ctx.session_state_scanner) {
      try { ctx.session_state_scanner.Stop(); } catch { /* ignore */ }
    }
    if (ctx.idle_suspend) {
      try { ctx.idle_suspend.Stop(); } catch { /* ignore */ }
    }
    // Send-to-wake queue timers (spec 2026-11-12 §3 D2): clear them so a
    // shutdown never leaves a pending flush racing the exit.
    if (ctx.wake_submits) {
      try { ctx.wake_submits.Stop(); } catch { /* ignore */ }
    }
    // Stop dispatch completion reconciliation (2026-11-12 spec §3.2):
    // unref'd 2s sweep, Stop() clears it for cleanliness.
    if (ctx.dispatch_registry) {
      try { ctx.dispatch_registry.Stop?.(); } catch { /* ignore */ }
    }

    // Iron-rule persistence drain (session store, ui prefs, session storage
    // fds, transcript mirror). Single-sourced in PreExitDrain so the
    // auto-update installer's exit path can run the same sequence.
    PreExitDrain(ctx);

    // Stop the relay machine client (closes Socket.IO to relay-server, emits
    // shutting-down state). Must run before KillAll so relay-server sees the
    // final daemonState. Best-effort.
    try { ctx.machine_client?.Stop?.(); }
    catch (err) { console.error("[shutdown] machine_client stop failed:", err.message); }

    // Stop cross-node-access services (m2-t9). Best-effort, never throws —
    // symmetric with machine_client above. node_view_consumer closes its
    // user-scoped socket.io to relay-server; virtual_connection_manager
    // tears down its idle sweep + virtual-connection pool. Both are
    // bounded-cleanup niceties; the process exit handles the rest.
    try { ctx.node_view_consumer?.Stop?.(); } catch { /* ignore */ }
    try { ctx.virtual_connection_manager?.Stop?.(); } catch { /* ignore */ }

    // Kill all PTY processes — tree-aware wait. KillAllTrees_ awaits every
    // session's KillSessionTree_ (leaf→root SIGTERM→grace→SIGKILL) so the
    // process tree dies before we exit. Iron rule: PreExitDrain above ran
    // strictly before this; machine_client.Stop also ran above.
    await ctx.pty_manager.KillAllTrees_();

    // Kill all in-flight headless API child processes so the process tree
    // doesn't leak zombies after we exit.
    KillAllHeadless(ctx);

    // Stop standby (issue #49) BEFORE long tasks: it may be mid-call into form
    // one, so it settles first — the current wake is waited out within bounds,
    // else recorded as aborted and its process stopped (design §4.14). Absent
    // unless the instance enabled standby. Best-effort, never throws.
    try { await ctx.standby?.Stop(); }
    catch (err) { console.error("[shutdown] standby stop failed:", err.message); }
    // The desktop companions are no longer brought back; the ones on the desktop stay there.
    StopPetResident(ctx);

    // Stop long tasks (issue #42): their step, check and gate processes are
    // stopped (TERM → grace → KILL) and their Ticks given a bounded wait; what
    // is left half done, the next start settles. Absent unless the instance
    // enabled long tasks. Best-effort, never throws.
    try { await ctx.long_tasks?.Stop(); }
    catch (err) { console.error("[shutdown] long_tasks stop failed:", err.message); }


    // 清理 server-port 文件（spec 2026-12-10 §4.3）：它的生命周期与本进程的监听
    // 一致；残留会被 nudge 的身份校验兜住，但主动删掉让「无服务」的判定更直接。
    try {
      const home = ctx?.config?.effective_home || ctx?.config?.canonical_home;
      if (home) RemoveServerPortFile_(home);
      // 数据目录锁同理：只释放本进程写的那一把（身份目录 + 会话目录）。
      if (home) ReleaseInstanceLocks_({ home_dir: home, data_dir: ctx?.config?.data_dir });
    } catch { /* 尽力而为 */ }

    // Terminate all WebSocket connections so http_server.close() can complete promptly.
    // Use terminate() (immediate TCP destroy) instead of close() (handshake that may
    // block up to 30s waiting for the browser to respond).
    for (const client of ctx.wss.clients) {
      client.terminate();
    }

    // Close HTTP server.
    ctx.http_server.close(() => {
      process.exit(0);
    });

    // Force exit after 5s if http_server.close still hangs.
    setTimeout(() => {
      console.error("[server] Forced exit after timeout");
      process.exit(1);
    }, 5000).unref();
  }

  process.on("SIGINT", () => Shutdown("SIGINT"));
  process.on("SIGTERM", () => Shutdown("SIGTERM"));

  // Global safety net — log unexpected errors instead of crashing the process.
  // A crash kills ALL active PTY sessions, which is far worse than one bad request.
  //
  // 例外（spec 2026-12-08-shared-node-identity-isolation §4.5）：**尚未监听**时的
  // 未捕获异常必须致命退出 —— 那时本进程还没有活着的 PTY，而进程无法服务，留着
  // 只会变成「在线但本地 HTTP 已死」的半死节点（issue #73 的第二根因：EADDRINUSE
  // 被这里吞掉，systemd 显示 running，还照常向 relay 注册）。
  process.on("uncaughtException", (err) => {
    if (ShouldExitOnUncaught_({ ctx, err })) {
      console.error("[server] FATAL: uncaught exception before listen completed:", err);
      process.exit(1);
    }
    console.error("[server] Uncaught exception (process kept alive):", err);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[server] Unhandled rejection (process kept alive):", reason);
  });
}
