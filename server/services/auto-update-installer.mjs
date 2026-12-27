// web/server/services/auto-update-installer.mjs
//
// Decides WHEN to install (idle + clean gates) and HOW to hand off to the
// trampoline. Owns the banner state machine on the server side; clients
// render whatever GetUiState() reports.
//
// Inputs:
//   - ctx.session_store.List()       — for PTY-running gate AND OSC subagent gate
//   - ctx.team_store.ListTeams()     — for active-team gate
//   - ctx.headless_inflight.size     — for headless gate
//   - ctx.agent_busy_scanner         — lock-file subagent gate (HasActive())
//   - ctx.subagent_guard_on          — kill switch (§11.3)
//   - updater.OnStaged callback      — entry point from polling
//   - HandleDefer / HandleInstallNow — from WS handlers
//   - BumpUserInput                  — from input/input-focus handlers
//
// Outputs:
//   - broadcast(...)                 — to all WS clients
//   - spawn_trampoline(state)        — invoked when the countdown reaches 0
//   - exit_process()                 — schedules supervisor handoff
//
// Gate policy (spec 2026-06-08-autoupdate-backagent-guard-design):
//   ALL four gates (team / headless / pty_running / subagent) are
//   non-overridable for AUTOMATIC install. Idle path waits for a clean
//   window. There is NO ceiling / hard-cap auto-install — replaced by a
//   user-initiated "Force Install" button after staged-age ≥ 1h && busy
//   (server validates the truth, see HandleInstallNow_).
//
//   User-initiated install (non-force) bypasses ALL gates (§9.4 / D6) — the
//   user has already decided. Force install (after 1h block) ALSO bypasses
//   gates but logs an audit line.

import { spawn, execFile } from "node:child_process";
import {
  copyFileSync, mkdtempSync, mkdirSync, writeFileSync, openSync,
  appendFileSync, readFileSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MakeUpdateDownloadingMessage,
  MakeUpdateDownloadProgressMessage,
  MakeUpdateStagedMessage,
  MakeUpdateInstallingMessage,
  MakeUpdateCountdownMessage,
  MakeUpdateCancelledMessage,
  MakeUpdateInstallRejectedMessage,
} from "../protocol.mjs";
import { PreExitDrain } from "../shutdown.mjs";
import { IsLoopbackAddr } from "./headless-runner.mjs";
import {
  CheckTmpCapacity_,
  ResolveStagingRoot_,
  CheckSpawnCooldown_,
  CleanupSpawnTmpDir_,
  IsUnitManagedInstall_,
} from "./auto-update-spawn-helpers.mjs";
import {
  AnyBusy_,
  GateBlockReason_,
  FormatBusyStatus_,
} from "./auto-update-busy-helpers.mjs";
import { CompareVersions_ } from "./auto-update-client-state.mjs";
import { IsLiveSessionStatus_ } from "./session-status.mjs";
import { SnapshotPendingRespawn_ } from "./pending-respawn.mjs";

export const AUTO_INSTALL_CONSTANTS = Object.freeze({
  IDLE_THRESHOLD_MS: 60_000,
  IDLE_POLL_MS: 5_000,
  TICK_MS: 1_000,
  COUNTDOWN_SECONDS: 60,
  // Spec §3.2: sticky window after the parser-emitted running edge.
  // While now - session.last_running_at < this, pty_running stays true so
  // a brief OSC-idle gap inside a long-running agentic task cannot open the
  // gate. §3.3.1 invariant: must not exceed 5 minutes (300_000) without
  // switching to a boot_id-based monotonic clock; sleep/suspend can otherwise
  // make a stale stamp look fresh.
  // Read by /api/busy → DescribeBusy_().min_quiet_secs; install.sh wait_for_idle()
  // takes max(local_default, min_quiet_secs). Bump here propagates to install.sh
  // automatically — no shell-side constant to keep in sync.
  STICKY_RUNNING_MS: 60_000,
  BLOCKED_FORCE_INSTALL_AFTER_MS: 3_600_000,   // 1h truth threshold (§7.6)
  EXIT_DELAY_AFTER_SPAWN_MS: 1500,
  // Safety net: if the trampoline spawn succeeded but for some reason this
  // process is still alive after this long (exit_fn never fired, trampoline
  // crashed before signalling us, hook in tests skipped exit) — drop the
  // banner back to "available" so the user is not stuck staring at a
  // forever-"installing" UI. The real install either completes (and our
  // process is replaced) or fails silently (and the next poll will re-stage).
  INSTALLING_WATCHDOG_MS: 5 * 60_000,
  // §10 (t-3a): wall-clock budget for confirming a systemd-run --user --scope
  // cgroup is live before the parent process exits. The scope is requested
  // when is_unit_managed_fn() returns true (unit-managed install). The
  // trampoline is responsible for honoring this budget when confirming the
  // scope came up — the parent only needs the boolean decision here. Capped
  // at 1s so a hung scope setup cannot stall the install handoff longer
  // than the existing EXIT_DELAY_AFTER_SPAWN_MS window.
  SCOPE_CONFIRM_BUDGET_MS: 1_000,
});

// §3.3.1 invariant enforcement. Comments alone are weak — a future PR could
// silently bump STICKY_RUNNING_MS past the 5min ceiling and pass tests, then
// regress the iron rule (sleep/suspend can resurrect a stale stamp inside
// any window > ~5min). Fail at module-load instead.
if (AUTO_INSTALL_CONSTANTS.STICKY_RUNNING_MS > 300_000) {
  throw new Error(
    `STICKY_RUNNING_MS=${AUTO_INSTALL_CONSTANTS.STICKY_RUNNING_MS} violates spec §3.3.1 (≤300_000 ms). ` +
    `Bumping past this ceiling requires switching to a boot_id-based monotonic clock first.`
  );
}

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * @param {object} ctx
 * @param {ReturnType<import("./auto-update-client.mjs").CreateAutoUpdater>} updater
 * @param {object} [hooks] testing hooks
 * @param {(state: object) => boolean} [hooks.spawn_trampoline] — return true on success
 * @param {(msg: object) => void} [hooks.broadcast]
 * @param {() => void} [hooks.exit_process]
 * @param {() => number} [hooks.now]
 * @param {() => boolean} [hooks.is_unit_managed_fn] — override unit-managed detection (default: IsUnitManagedInstall_)
 * @param {() => Promise<boolean>} [hooks.scope_status_fn] — override scope-active probe (default: DefaultScopeStatusFn_); true = scope is active
 */
export function CreateInstaller(ctx, updater, hooks = {}) {
  const C = AUTO_INSTALL_CONSTANTS;
  const now_fn = hooks.now || Date.now;
  // §10 (t-3a): unit-managed detection drives whether the trampoline spec
  // requests a systemd-run --user --scope cgroup (decouples the trampoline
  // from the parent's cgroup so systemd KillMode=control-group cannot reap
  // it during the parent's shutdown sweep). Default to the cgroup-content
  // detector; tests inject a stub to pin the boolean without touching /proc.
  const is_unit_managed_fn = hooks.is_unit_managed_fn || IsUnitManagedInstall_;
  // §10 (t-3c): scope-active probe used by StartInstall_'s async confirm
  // loop to close the spawn-vs-exit race on systemd hosts (systemd-run may
  // take ≤100ms to establish sessionDae-autoupdate.scope; without confirmation
  // web could exit and trigger the unit cgroup final-sweep before the scope
  // exists). Default wraps `systemctl --user is-active --quiet`; tests inject
  // a stub returning true/false without touching the bus.
  const scope_status_fn = hooks.scope_status_fn || DefaultScopeStatusFn_;
  const broadcast_fn = hooks.broadcast || ((msg) => {
    if (!ctx.wss) return;
    const payload = JSON.stringify(msg);
    for (const client of ctx.wss.clients) {
      if (client.readyState === client.OPEN) client.send(payload);
    }
    try { ctx?.node_mirror_publish?.(msg, msg?.session_id ?? null); } catch {}
  });
  const exit_fn = hooks.exit_process || (() => {
    // Iron rule (CLAUDE.md): never lose user session data. The default
    // exit path here bypasses the SIGTERM/SIGINT Shutdown handler entirely
    // — it just calls process.exit(0). Without PreExitDrain, any
    // session_store / ui_prefs / transcript writes still sitting in the
    // debounce queue would be lost, and SessionStorage fds would never
    // fsync. Run the same drain the signal handler runs, then exit.
    // process.exit() delivers no signal, so the Shutdown handler's
    // KillAllTrees_ (shutdown.mjs:186) never runs on this path — PTY trees
    // would be adopted by PID 1 and keep writing session files after the
    // old server dies. Mirror the Shutdown order exactly: drain (lock tail
    // frames / fsync) → await KillAllTrees_ (leaf→root reap, ≤~9s bounded)
    // → exit. Drain and kill sit in independent try/catch blocks: a drain
    // failure must not orphan PTYs, and a kill failure must never hang the
    // autoupdate handoff.
    // Standby (issue #49) stops first: it may be mid-call into form one,
    // and its Stop is bounded (waits out the current wake, else stops the
    // process and records the abort — design §4.14). Long tasks (issue #42)
    // stop once standby has settled, as in Shutdown: their step, check and
    // gate processes must not outlive the server, and no new one may start
    // during the exit delay. Both bounded; absent unless the instance
    // enabled them. Both START here — the exit delay below only waits.
    const all_stopped = Promise.resolve()
      .then(() => ctx.standby?.Stop({ reason: "auto update" }))
      .catch((e) => console.warn(`[server] AutoUpdate standby stop failed: ${e.message}`))
      .then(async () => {
        try { await ctx.long_tasks?.Stop(); }
        catch (e) { console.warn(`[server] AutoUpdate long-task stop failed: ${e.message}`); }
      });
    setTimeout(async () => {
      await all_stopped;
      try { PreExitDrain(ctx); }
      catch (e) { console.warn(`[server] AutoUpdate pre-exit drain failed: ${e.message}`); }
      try { await ctx.pty_manager?.KillAllTrees_?.(); }
      catch (e) { console.warn(`[server] AutoUpdate pty tree kill failed: ${e.message}`); }
      process.exit(0);
    }, C.EXIT_DELAY_AFTER_SPAWN_MS).unref();
  });
  const spawn_fn = hooks.spawn_trampoline || DefaultSpawnTrampoline_;

  // --- State ---
  let state = "hidden";          // hidden | downloading | available | countdown | installing
  let countdown_remaining = 0;
  let countdown_trigger = null;  // only "idle" remains
  let last_user_input_ts = now_fn();
  let staged_version = null;
  let current_version = null;
  let staged_at = 0;
  let block_reason = null;       // last reason a gate blocked install (for snapshot)
  let tick_timer = null;
  let installing_watchdog = null;

  function Broadcast_(msg) { try { broadcast_fn(msg); } catch (e) { console.error("[server] AutoUpdate broadcast error:", e); } }

  function GatesOpen_() {
    const team_active = (ctx.team_store?.ListTeams() || []).some((t) => t.status === "active");
    const headless_active = (ctx.headless_inflight?.size || 0) > 0;
    // A long task is busy while its driver loop runs: a step, a check or the gate may be running, or about to
    // (long-task spec §4.11). Always false unless the instance enabled long tasks.
    const long_task_active = ctx.long_tasks?.HasRunningTasks?.() === true;
    // Standby (issue #49, design §4.14): busy only while a wake is in flight or a work intent is awaiting an
    // external call. Always false unless the instance enabled standby.
    const standby_active = ctx.standby?.Busy?.() === true;
    // Spec §3.2 sticky pty_running gate. Cases per §3.3 lifecycle table:
    //   1. status === "stopped"  →  short-circuit false (B1: dead session must
    //      never re-open the gate via stale last_running_at).
    //   2. status === "running"  →  true.
    //   3. status === "idle"     →  sticky: true while 0 ≤ now - last_running_at
    //      < STICKY_RUNNING_MS. Time-rewind (now < last) yields a negative
    //      delta and is explicitly rejected (spec §3.3.1) — without the ≥ 0
    //      guard, JS's `<` would happily accept -50000 < 60000 and deadlock
    //      the gate forever after a clock rewind.
    //   4. status === "error"    →  also takes the sticky branch. Defensible:
    //      an errored CLI may still be doing work, and the worst case is that
    //      the gate stays closed for STICKY_RUNNING_MS, deferring auto-install
    //      — never killing a session.
    //
    // NTP-rewind self-heal: if the wall clock jumps backward, `delta < 0`
    // briefly opens the gate (fail-open is safe — the stamp itself can't kill
    // a session, only the installer can, and the installer waits for the
    // stamp to be fresh). The next OSC running edge unconditionally
    // overwrites last_running_at = Date.now() (pty-lifecycle.mjs), so the
    // stamp re-anchors to the current (rewound) wallclock and the gate
    // resumes normal sticky behavior. There is no path that leaves the gate
    // permanently stuck closed.
    const sessions = ctx.session_store?.List() || [];
    const sticky_now = now_fn();
    const pty_running = sessions.some((s) => {
      // Terminal (stopped) AND suspended sessions have no PTY — neither may
      // re-open the sticky gate via a stale last_running_at.
      if (!IsLiveSessionStatus_(s.status)) return false;
      if (s.status === "running") return true;
      const last = s.last_running_at || 0;
      if (last <= 0) return false;
      const delta = sticky_now - last;
      return delta >= 0 && delta < C.STICKY_RUNNING_MS;
    });

    // §11.3 kill switch: when ctx.subagent_guard_on === false, short-circuit
    // BOTH OSC and lock paths.
    let subagent_active = false;
    if (ctx.subagent_guard_on !== false) {
      // D7: filter non-live (stopped/suspended) so a stuck legacy `agents=N` on an
      // old record can't jam the gate forever.
      const subagent_via_osc = (ctx.session_store?.List() || [])
        .some((s) => IsLiveSessionStatus_(s.status) && (s.agents || 0) > 0);
      const subagent_via_lock = ctx.agent_busy_scanner?.HasActive() === true;
      subagent_active = subagent_via_osc || subagent_via_lock;
    }
    return { team_active, headless_active, long_task_active, standby_active, pty_running, subagent_active };
  }

  // /api/busy backing accessor. Reuses GatesOpen_() + FormatBusyStatus_() so
  // there is a single source of truth for "what does the installer think is
  // active right now". install.sh wait_for_idle() polls this through HTTP and
  // blocks the destructive stop_existing_service step until busy stays false
  // for ≥ min_quiet_secs. last_activity_ts is derived here from current gates:
  // when busy, stamp = now_fn(); when idle, return null. Read-only status only
  // — no state machine impact.
  function DescribeBusy_() {
    return FormatBusyStatus_(GatesOpen_(), {
      scanner_disabled: ctx?.agent_busy_scanner?.disabled_ === true,
      sticky_running_ms: C.STICKY_RUNNING_MS,
      now_fn,
    });
  }

  function HandleStaged_(payload) {
    // Don't clobber an active install or in-flight countdown if the updater
    // emits a duplicate stage event (e.g. snapshot-on-reconnect). Mirrors
    // the guard in HandleDownloadStart_. State machine truth wins over a
    // stale stage echo.
    if (state === "installing" || state === "countdown") return;
    staged_version = payload.version;
    current_version = payload.current_version;
    block_reason = null;
    staged_at = payload.staged_at || now_fn();
    state = "available";
    Broadcast_(MakeUpdateStagedMessage(updater.PROJECT_ID, staged_version, current_version, staged_at));
  }

  function HandleDownloadStart_(payload) {
    // Don't override an active install or countdown.
    if (state === "installing" || state === "countdown") return;
    staged_version = payload.version;
    current_version = payload.current_version;
    block_reason = null;
    state = "downloading";
    Broadcast_(MakeUpdateDownloadingMessage(staged_version, current_version));
  }

  function HandleDownloadProgress_(payload) {
    // Only forward progress while we are actually downloading; once we've
    // moved to available/countdown/installing the byte count is stale.
    if (state !== "downloading") return;
    if (!payload || typeof payload.received !== "number") return;
    Broadcast_(MakeUpdateDownloadProgressMessage(
      payload.version || staged_version,
      payload.received,
      typeof payload.total === "number" ? payload.total : 0,
    ));
  }

  function HandleDownloadFailed_(payload) {
    if (state !== "downloading") return;
    state = "hidden";
    staged_version = null;
    Broadcast_(MakeUpdateCancelledMessage(`download-failed:${payload && payload.reason ? payload.reason : "unknown"}`));
  }

  // Check at both countdown and handoff. The old server may be restarted
  // before the installer exits, and boot restores staged metadata even when
  // the poller has not contacted the update service yet.
  function AlreadyAttempted_(meta) {
    if (!meta || !updater.state_dir) return false;
    try {
      const last = JSON.parse(readFileSync(resolve(updater.state_dir, "installer_attempt.json"), "utf8"));
      return last.version === meta.remote_version && last.artifact === meta.artifact_name &&
        (!meta.expected_md5 || !last.md5 || last.md5 === meta.expected_md5);
    } catch { return false; }
  }

  function EnterCountdown_(trigger) {
    if (state === "installing") return;
    if (AlreadyAttempted_(updater.ReadStagedMeta_())) {
      block_reason = "installer-attempted";
      return;
    }
    // §7.1 entrance gate recheck: any gate closed → don't enter countdown.
    if (AnyBusy_(GatesOpen_())) return;
    countdown_trigger = trigger;             // only "idle" remains
    countdown_remaining = C.COUNTDOWN_SECONDS;
    state = "countdown";
    Broadcast_(MakeUpdateCountdownMessage(staged_version, countdown_remaining));
  }

  function CancelCountdown_(reason) {
    state = "available";
    countdown_remaining = 0;
    countdown_trigger = null;
    Broadcast_(MakeUpdateCancelledMessage(reason));
  }

  function StartInstall_(opts = {}) {
    if (state === "installing") return;
    const bypass = opts.bypass_gates === true;
    // User-initiated installs bypass the spawn cool-down (which exists only to
    // cap automatic trampoline storms after a supervisor restart). When the
    // user explicitly clicks Install, blocking them for up to 5 minutes makes
    // the button appear dead — it returns spawn-failed, the banner reverts to
    // available, and the user clicks again to the same refusal.
    const bypass_cooldown = opts.bypass_cooldown === true;
    if (!bypass) {
      if (AlreadyAttempted_(updater.ReadStagedMeta_())) {
        block_reason = "installer-attempted";
        CancelCountdown_("installer-attempted");
        return;
      }
      const gates = GatesOpen_();
      const reason = GateBlockReason_(gates);
      if (reason) {
        // automatic path blocked → fall back to "available", wait for next
        // idle window. Ceiling/hard-cap auto-fire is removed; user can use
        // Force Install after staged-age ≥ 1h.
        state = "available";
        block_reason = reason;
        return;
      }
    }
    // Spawn the trampoline. On failure, drop back to available — DO NOT exit.
    let spec = null;
    let ok = false;
    try {
      spec = BuildTrampolineSpec_({ bypass_cooldown });
      ok = spawn_fn(spec);  // spec may be null (no staged meta) — spawn hook
                            // returning false falls through to the spawn-failed
                            // broadcast below. Do NOT add an early return for
                            // null spec (would silently swallow the broadcast).
    } catch (err) {
      console.error("[server] AutoUpdate trampoline spawn threw:", err);
      ok = false;
    }
    if (!ok) {
      state = "available";
      Broadcast_(MakeUpdateCancelledMessage("spawn-failed"));
      return;
    }
    // Pending-respawn handoff (spec 2026-11-09-autoupdate-session-restore):
    // capture the sessions that are alive right now BEFORE exit_fn kills every
    // PTY tree. The PTY-exit handlers stamp them stopped, which empties the
    // next boot's D0(b) was_active set; the new version consumes this snapshot
    // (version-gated) and auto-respawns them via LazyRespawn. Best-effort —
    // a failed write only costs the auto-restore for this round, never the
    // install itself.
    try {
      SnapshotPendingRespawn_(ctx, { target_version: staged_version });
    } catch (err) {
      console.warn(`[server] AutoUpdate pending-respawn snapshot failed: ${err?.message}`);
    }
    state = "installing";
    Broadcast_(MakeUpdateInstallingMessage(staged_version, C.COUNTDOWN_SECONDS));
    // Watchdog: if we're somehow still in "installing" 5 minutes from now,
    // the trampoline never came back to replace us. Drop the banner so the
    // user can try again (or another updater poll cycle restages).
    if (installing_watchdog) clearTimeout(installing_watchdog);
    installing_watchdog = setTimeout(() => {
      installing_watchdog = null;
      if (state !== "installing") return;
      console.warn("[server] AutoUpdate watchdog: still installing after 5m, reverting to hidden");
      // Revert to "hidden" (not "available") so a follow-up Install or
      // Force click can't spawn a SECOND trampoline while the first may
      // still be live. StartInstall_'s `state === "installing"` guard
      // protected us; we just reset it. Dropping staged_version too
      // short-circuits HandleInstallNow_'s "no staged artifact" branch
      // (which broadcasts no-staged-artifact and bails). The next
      // updater poll (60 s) will restage if the original install really
      // did fail, and the banner comes back through downloading→available.
      state = "hidden";
      staged_version = null;
      countdown_remaining = 0;
      countdown_trigger = null;
      block_reason = null;
      Broadcast_(MakeUpdateCancelledMessage("install-watchdog"));
    }, C.INSTALLING_WATCHDOG_MS);
    installing_watchdog.unref?.();
    if (spec.systemd_scope === true) {
      // systemd --user host: close the spawn-vs-exit race. systemd-run may
      // need ≤100ms to establish sessionDae-autoupdate.scope; if web exits
      // before the scope exists, the unit's cgroup final-sweep would still
      // catch the trampoline. Poll is-active up to SCOPE_CONFIRM_BUDGET_MS
      // (1s); on confirm, arm the exit timer; on budget exhaustion, revert
      // banner to available (do NOT exit — install didn't establish).
      // The watchdog above remains armed; its first tick (5m later) sees
      // state !== "installing" and returns harmlessly if we reverted here.
      ConfirmScopeAndExit_();
    } else {
      // Non-systemd (macOS / container / dev / start.sh fallback): no
      // manager ⇒ no cgroup final-sweep ⇒ no spawn-vs-exit race. Existing
      // synchronous behavior preserved.
      exit_fn();
    }
  }

  async function ConfirmScopeAndExit_() {
    const budget = C.SCOPE_CONFIRM_BUDGET_MS;
    const deadline = now_fn() + budget;
    let confirmed = false;
    while (now_fn() < deadline) {
      let active = false;
      try { active = await scope_status_fn() === true; }
      catch { /* transient — retry within budget */ }
      if (active) { confirmed = true; break; }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (confirmed) {
      exit_fn();
    } else {
      // Budget exhausted: scope never came up. The watchdog remains armed
      // (5min) but its first tick sees state !== "installing" and returns.
      // Revert banner so the user can retry on the next idle cycle.
      state = "available";
      Broadcast_(MakeUpdateCancelledMessage("spawn-failed"));
    }
  }

  function BuildTrampolineSpec_(opts = {}) {
    const meta = updater.ReadStagedMeta_();
    if (!meta || meta.remote_version !== staged_version) return null;
    const tarball_path = resolve(updater.project_staging, meta.artifact_name);
    return {
      tarball_path,
      project_staging: updater.project_staging,
      parent_pid: process.pid,
      port: ctx.config.port,
      home_dir: ctx.config.home_dir,
      version: staged_version,
      state_dir: updater.state_dir,
      project_id: updater.PROJECT_ID,
      // §10 (t-3a): boolean — when true the trampoline requests a
      // systemd-run --user --scope cgroup to decouple from the parent's
      // cgroup (parent's KillMode=control-group otherwise reaps the
      // trampoline mid-handoff on systemd hosts). Replaces the old
      // systemd_unit_name string field; t-3b/t-3c will consume this on the
      // spawn side. is_unit_managed_fn closes over the captured hook.
      systemd_scope: is_unit_managed_fn(),
      // Optional integrity hints — present when the autoupdate server
      // populated artifact_details. Trampoline rejects (and wipes staging)
      // if bytes on disk don't match these.
      expected_size: meta.expected_size || 0,
      expected_md5: meta.expected_md5 || "",
      // When true, DefaultSpawnTrampoline_ skips the 5-min cool-down. Set by
      // user-initiated installs; automatic countdown installs keep the cap.
      bypass_cooldown: opts.bypass_cooldown === true,
    };
  }

  // --- Tick (1 Hz). Drives idle countdown entry and 1Hz countdown gate-recheck. ---
  function Tick_() {
    if (state === "installing") return;
    if (state === "downloading") return;
    // Self-heal: if we believe an artifact is staged but the meta file has
    // vanished (e.g. shell check_update.sh did the install and cleaned
    // staging while we slept), drop back to hidden so the client banner
    // clears instead of getting stuck on a phantom version.
    if (
      (state === "available" || state === "countdown") &&
      !updater.ReadStagedMeta_()
    ) {
      state = "hidden";
      staged_version = null;
      countdown_remaining = 0;
      countdown_trigger = null;
      block_reason = null;
      Broadcast_(MakeUpdateCancelledMessage("staging-vanished"));
      return;
    }
    if (!staged_version) return;
    const now = now_fn();

    if (state === "available") {
      // Idle path — only if ALL gates clear (incl. subagent). No ceiling:
      // blocked → just keep waiting.
      const idle_for = now - last_user_input_ts;
      if (idle_for >= C.IDLE_THRESHOLD_MS && !AnyBusy_(GatesOpen_())) {
        EnterCountdown_("idle");
      }
      return;
    }

    if (state === "countdown") {
      // §7.3 in-flight monitor: 1Hz gate recheck, any gate on → cancel.
      const g = GatesOpen_();
      if (AnyBusy_(g)) { CancelCountdown_("gate-reactivated"); return; }
      countdown_remaining -= 1;
      if (countdown_remaining > 0) {
        Broadcast_(MakeUpdateCountdownMessage(staged_version, countdown_remaining));
        return;
      }
      StartInstall_(); // automatic still gate-checked (double-check, non-bypass)
    }
  }

  function BumpUserInput_() {
    last_user_input_ts = now_fn();
    if (state === "countdown" && countdown_trigger === "idle") {
      CancelCountdown_("input-detected");
    }
  }

  function HandleDefer_() {
    // Degraded to UX no-op: defer in countdown cancels back to available.
    // Outside countdown → no-op. Old ceiling/defer math removed (no ceiling).
    if (state === "countdown") {
      CancelCountdown_("user-deferred");
    }
  }

  function HandleInstallNow_(msg = {}, ws = null) {
    const force = msg && msg.force === true;

    // M5 idempotency: already installing → reject (don't double-spawn).
    if (state === "installing") {
      if (ws) WsReject_(ws, "already-installing");
      return;
    }
    // No staged artifact → clear banner (existing semantics preserved).
    if (!staged_version || !updater.ReadStagedMeta_()) {
      state = "hidden";
      staged_version = null;
      countdown_remaining = 0;
      countdown_trigger = null;
      block_reason = null;
      Broadcast_(MakeUpdateCancelledMessage("no-staged-artifact"));
      return;
    }

    if (force) {
      // §7.6 server-side authoritative truth check (don't trust client banner).
      const age_ms = now_fn() - (staged_at || 0);
      const gates = GatesOpen_();
      // Force Install kills running agent work. Restrict to loopback
      // clients so an attacker that somehow reaches the WS port from a
      // LAN/WAN address cannot trip the user's subagents on demand. Same
      // posture as the loopback-only team-spawn endpoints in routes/api.mjs.
      const peer = ws?._socket?.remoteAddress;
      if (!IsLoopbackAddr(peer)) {
        if (ws) WsReject_(ws, "force-requires-loopback");
        return;
      }
      if (age_ms < C.BLOCKED_FORCE_INSTALL_AFTER_MS) {
        if (ws) WsReject_(ws, "force-too-early");
        return;
      }
      if (!AnyBusy_(gates)) {
        // gates have actually opened → user should use non-force install.
        if (ws) WsReject_(ws, "no-active-gates");
        return;
      }
      // Audit BEFORE StartInstall_ (spec §7f). The install schedules
      // process.exit 1500 ms later (replacing this process with the
      // trampoline). If appendFileSync is slow (network mount), an
      // audit record of a destructive force-install can be lost while the
      // kill is already in flight. The audit log is the only forensic
      // trace of a user killing their own subagents — it must be durable
      // before the process can be replaced.
      AuditForceInstall_(ws, gates, age_ms);
      StartInstall_({ bypass_gates: true, bypass_cooldown: true });
      return;
    }

    // Non-force: user-initiated install bypasses ALL gates (§9.4 / D6) AND
    // the spawn cool-down (which exists only to cap automatic storms — a
    // user explicitly clicking Install must not be refused for up to 5 min,
    // which made the button appear dead).
    StartInstall_({ bypass_gates: true, bypass_cooldown: true });
  }

  function WsReject_(ws, reason) {
    try { ws.send(JSON.stringify(MakeUpdateInstallRejectedMessage(reason))); } catch { /* ignore */ }
  }

  function AuditForceInstall_(ws, gates, age_ms) {
    const requester = ws ? {
      peer_ip: ws._socket?.remoteAddress || null,
      ws_session_id: ws.session_id || null,
      user_agent: ws.user_agent || null,
    } : null;
    const line = JSON.stringify({
      event: "force-install", age_ms, gates_at_kill: gates, requester,
      ts: new Date().toISOString(),
    }) + "\n";
    try {
      const p = resolve(updater.state_dir, "force-install.audit.log");
      mkdirSync(updater.state_dir, { recursive: true });
      appendFileSync(p, line);
    } catch (e) {
      console.warn(`[server] force-install audit write failed: ${e.message}`);
    }
  }

  function GetUiState_() {
    return {
      state,
      version: staged_version,
      current_version,
      staged_at,
      countdown_remaining,
      block_reason,
    };
  }

  function Start_() {
    if (tick_timer) return;
    tick_timer = setInterval(Tick_, C.TICK_MS);
    tick_timer.unref();
    updater.OnStaged((p) => HandleStaged_(p));
    if (typeof updater.OnDownloadStart === "function") {
      updater.OnDownloadStart((p) => HandleDownloadStart_(p));
    }
    if (typeof updater.OnDownloadProgress === "function") {
      updater.OnDownloadProgress((p) => HandleDownloadProgress_(p));
    }
    if (typeof updater.OnDownloadFailed === "function") {
      updater.OnDownloadFailed((p) => HandleDownloadFailed_(p));
    }
    // If a meta file already exists at boot (server restart with leftover
    // staging), synthesize a Stage event so we resume the banner. BUT: if
    // local version >= staged remote_version, the install already happened
    // (or local is even newer — e.g. user manually installed a newer version
    // than what's staged). Clean staging and skip to avoid a phantom "ready"
    // banner AND avoid trampolining a downgrade (issue: manual install 1.0.18
    // with stale 1.0.17 staging → trampoline tried to install 1.0.17, killed
    // the service, and leaked the Restart=no handoff drop-in).
    const existing = updater.ReadStagedMeta_();
    if (existing) {
      const cur = updater.GetSnapshot().current_version;
      if (cur && CompareVersions_(cur, existing.remote_version) >= 0) {
        try { rmSync(updater.project_staging, { recursive: true, force: true }); } catch {}
      } else {
        HandleStaged_({
          version: existing.remote_version,
          current_version: cur,
          staged_at: updater.StagedAt_(),
        });
      }
    }
  }

  function Stop_() {
    if (tick_timer) { clearInterval(tick_timer); tick_timer = null; }
    if (installing_watchdog) { clearTimeout(installing_watchdog); installing_watchdog = null; }
  }

  return {
    Start: Start_, Stop: Stop_,
    HandleStaged: HandleStaged_,
    HandleDownloadStart: HandleDownloadStart_,
    HandleDownloadProgress: HandleDownloadProgress_,
    HandleDownloadFailed: HandleDownloadFailed_,
    HandleDefer: HandleDefer_,
    HandleInstallNow: HandleInstallNow_,
    BumpUserInput: BumpUserInput_,
    GetUiState: GetUiState_,
    GatesOpen_,
    AnyBusy_,
    DescribeBusy_,
    GateBlockReason_,
    EnterCountdown_,
    Tick_,
    get last_user_input_ts_() { return last_user_input_ts; },
    get state_() { return state; },
  };
}

/** Production default for hooks.scope_status_fn. Returns true iff the
 *  sessionDae-autoupdate.scope unit is active. Used by StartInstall_'s
 *  async confirm loop to close the spawn-vs-exit race (systemd-run may
 *  take ≤100ms to establish the scope; without confirmation, web could
 *  exit and trigger unit cgroup final-sweep before the scope exists). */
function DefaultScopeStatusFn_() {
  return new Promise((resolve) => {
    execFile("systemctl",
      ["--user", "is-active", "--quiet", "sessionDae-autoupdate.scope"],
      (err) => resolve(!err));
  });
}

/**
 * Default trampoline spawner — used in production. Returns true on success.
 * Must NOT throw across the WS event loop; callers wrap in try/catch.
 *
 * @param {object} spec - trampoline spec from BuildTrampolineSpec_
 * @param {object} [opts] - testing hooks
 * @param {Function} [opts.spawn_fn] - override spawn (tests inject a stub)
 */
export function DefaultSpawnTrampoline_(spec, opts = {}) {
  if (!spec) return false;
  const spawn_fn = opts.spawn_fn || spawn;
  const staging_root = ResolveStagingRoot_({ home_dir: spec.home_dir });
  let tmp;
  try {
    mkdirSync(staging_root, { recursive: true });
    const cap = CheckTmpCapacity_(staging_root);
    if (!cap.ok) {
      console.warn(`[server] AutoUpdate spawn refused: ${staging_root} has only ${cap.free_bytes} bytes free`);
      return false;
    }
    const cd = CheckSpawnCooldown_(spec.state_dir, { bypass: spec.bypass_cooldown === true });
    if (!cd.ok) {
      console.log(`[server] AutoUpdate spawn cool-down active, ${Math.round(cd.wait_ms / 1000)}s remaining`);
      return false;
    }
    tmp = mkdtempSync(resolve(staging_root, "sessionDae-update-"));
    const is_win = process.platform === "win32";
    const node_name = is_win ? "node.exe" : "node";
    copyFileSync(process.execPath, resolve(tmp, node_name));
    const trampoline_src = resolve(__dirname, "auto-update-trampoline.mjs");
    copyFileSync(trampoline_src, resolve(tmp, "trampoline.mjs"));
    const log_path = resolve(spec.state_dir, `trampoline-${process.pid}.log`);
    mkdirSync(spec.state_dir, { recursive: true });
    const log_fd = openSync(log_path, "a");
    const state = {
      tarball_path: spec.tarball_path,
      project_staging: spec.project_staging,
      parent_pid: spec.parent_pid,
      port: spec.port,
      home_dir: spec.home_dir,
      version: spec.version,
      state_dir: spec.state_dir,
      tmp_dir: tmp,
      project_id: spec.project_id || "sessionDae-submodule",
      expected_size: spec.expected_size || 0,
      expected_md5: spec.expected_md5 || "",
    };
    writeFileSync(resolve(tmp, "state.json"), JSON.stringify(state, null, 2));
    let child;
    if (spec.systemd_scope === true) {
      // systemd --user host: spawn trampoline inside an independent scope
      // cgroup so the unit's KillMode=control-group final sweep on web exit
      // cannot reach it. env is inherited verbatim from web via spawn
      // default — install.sh sees the same environment as today. Fixed
      // unit name = cross-restart double-spawn lock (systemd rejects a
      // second --unit=sessionDae-autoupdate while the first scope is still
      // alive). --collect: scope is GC'd the moment trampoline exits, so
      // the name is reusable next round.
      child = spawn_fn("systemd-run",
        ["--user", "--scope", "--collect", "--unit=sessionDae-autoupdate",
         resolve(tmp, node_name), resolve(tmp, "trampoline.mjs"), resolve(tmp, "state.json")],
        { detached: true, stdio: ["ignore", log_fd, log_fd] });
    } else {
      // Non-systemd (macOS / Windows / container / start.sh fallback / dev
      // manual run): existing path. No manager ⇒ no cgroup final-sweep ⇒
      // detached(setsid) is safe.
      // windowsHide (spec 2026-10-22 §4.4.1): on Windows `detached: true`
      // otherwise allocates a VISIBLE console; closing it delivers
      // CTRL_C_EVENT → the whole install chain dies with 0xC000013A (#22
      // incident). CREATE_NO_WINDOW also makes install.ps1's inherited stdio
      // windowless. No-op on non-Windows.
      child = spawn_fn(resolve(tmp, node_name),
        [resolve(tmp, "trampoline.mjs"), resolve(tmp, "state.json")],
        { detached: true, stdio: ["ignore", log_fd, log_fd], windowsHide: true });
    }
    child.once("error", (err) => {
      console.error(`[server] AutoUpdate trampoline spawn error: ${err.message}`);
      // Only clean if the child never got a pid — once the OS assigned one,
      // the child may have already memory-mapped its node binary from this
      // tmp dir. Linux unlink-while-mapped is harmless but pointless; on
      // macOS a live mapping can keep the inode alive anyway. The bad-pid /
      // outer-catch paths below cover the "before pid" case.
      if (typeof child.pid !== "number" || child.pid <= 0) {
        CleanupSpawnTmpDir_(tmp);
      }
    });
    if (typeof child.pid !== "number" || child.pid <= 0) {
      CleanupSpawnTmpDir_(tmp);
      return false;
    }
    child.unref();
    return true;
  } catch (err) {
    console.error("[server] AutoUpdate trampoline spawn threw:", err.message);
    CleanupSpawnTmpDir_(tmp);
    return false;
  }
}
