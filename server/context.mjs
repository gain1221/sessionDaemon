// web/server/context.mjs

import { TeamAcl } from "./services/team-acl.mjs";
import { CreateRunRegistry } from "./services/run-registry.mjs";
import { CreateShellState } from "./services/shell-state.mjs";

/**
 * AppContext — centralized shared state container.
 * All extracted modules receive ctx as a parameter instead of using module-level vars.
 */
export class AppContext {
  constructor({ session_store, pty_manager, pty_parser, config, session_storage = null, structured_storage = null, session_db = null, token_ledger = null }) {
    // Existing module instances (constructor signatures unchanged)
    this.session_store = session_store;
    this.pty_manager = pty_manager;
    this.pty_parser = pty_parser;
    this.config = config;
    // Per-session append-only storage (sole on-disk sink for raw PTY bytes).
    // See services/session-storage.mjs and
    // docs/superpowers/specs/2026-06-02-session-management-redesign-design.md §4.2.
    this.session_storage = session_storage;
    // Bubble history retention (spec 2026-09-16 §5.1): per-session
    // structured.log sink + backfill reader. Null in tests/fixtures — every
    // consumer null-guards (structured-tap, pty-lifecycle, session-snapshot,
    // session-history).
    this.structured_storage = structured_storage;
    // Structured storage v2 (issue #6, spec 2026-09-19 §5.1): per-session
    // session.db writer (services/session-db.mjs), fed from the structured
    // log append path. Null in tests/fixtures — consumers null-guard, and
    // the kill-switch (ledger #20) disables inside the instance.
    this.session_db = session_db;
    // MR-3(spec §3.7,issue #5)token 段账 ledger(services/token-ledger.mjs)。
    // Null in tests/fixtures —— 消费方一律 ?. 守卫(seam 三处 + reconcile)。
    this.token_ledger = token_ledger;

    // Mutable state (was module-level vars in index.mjs)
    this.providers = [];
    this.data_batch = new Map();
    // D2 structured tap per-session state (spec §4.2): Map<session_id,
    // {parser, batch, timer, seen_any_, setTimeout_, clearTimeout_}>. Lives
    // next to data_batch because both batch on the same 16ms window. Owned by
    // services/structured-tap.mjs; HandlePtyData feeds it the same live chunk
    // the raw path sees (purely additive — raw `data` path stays byte-identical).
    this.structured_tap = new Map();
    this.status_last_ts = new Map();
    this.resize_timers = new Map();
    // AI auto-rename inflight guard: Map<session_id, Promise> ensuring at most
    // one rename call per session at a time. See dynamic-session-name spec §4.
    this.rename_inflight = new Map();
    // Settled-turn intent check timers (spec 2026-11-25-session-intent §5.1):
    // Map<session_id, {timer, scheduled_at}>. Armed on running→idle, cancelled
    // when a new turn starts or the session is torn down. Owned by
    // services/session-title.mjs.
    this.intent_timers = new Map();
    // Agent registry cache (user-level agents, populated on first access)
    this.agent_cache = null;
    // Signature of the on-disk agent files at last scan — lets GetAgentList
    // self-heal after external writes (manual edits).
    this.agent_cache_signature = null;
    // Headless API: Map<run_id, {child, started_at, kind, cancel?}>
    this.headless_inflight = new Map();
    this.shutting_down = false;

    // Agent Teams: in-memory ACL + per-team mutex registry.
    // Re-hydrated from disk during startup by team-store boot scan.
    this.team_acl = new TeamAcl();
    // Disk-backed team metadata store + orchestrator (set by index.mjs after
    // config load so we can pass effective_home).
    this.team_store = null;
    this.team_watcher = null;
    this.team_lifecycle = null;
    this.team_stale_scanner = null;

    // Auto-update client (set in index.mjs after config load).
    this.auto_updater = null;

    // Subagent guard scanner (set in index.mjs after config load).
    this.agent_busy_scanner = null;
    // Kill switch (spec §11.3): when false, GatesOpen_ short-circuits BOTH
    // subagent_via_osc AND subagent_via_lock paths. Set once at boot from env.
    this.subagent_guard_on = true;

    // Session true-state scanner (set in index.mjs after config load).
    // Reads CLI's per-session state file (~/.claude/session-state/<sid>.json)
    // and cross-checks against OSC 9998 sticky state. When fresh + cli_pid
    // matches, the state file wins — eliminates LED mismatch from lost/stale
    // OSC frames. See services/session-state-scanner.mjs.
    this.session_state_scanner = null;

    // Idle auto-suspend intent set (spec 2026-11-11-session-idle-suspend §4
    // D2/D3): a session id here means "the next PTY exit is an idle suspend,
    // land `suspended` instead of `stopped`". Consumed by HandlePtyExit.
    // In-memory only — boot starts empty.
    this.suspended_sessions = new Set();
    // Idle-suspend sweep service (set in index.mjs after config load).
    this.idle_suspend = null;

    // In-memory run registry (2026-10-14 interrupt spec §6.1): CLI run
    // identity, pending semantic submissions, interrupt intents. Never
    // persisted — server restart starts empty.
    this.run_registry = CreateRunRegistry();

    // Bubble shells panel cache (spec 2026-10-15 bubble-shells-entry §5.1).
    // In-memory, fed by session_state_scanner; never persisted.
    this.shell_state = CreateShellState(this);
    // Pending shell-kill intents (§5.3): sid → Map<intent_id, {ws, task_id, timer}>.
    this.shell_kill_waiters_ = new Map();

    // UI preferences store (set in index.mjs after config load).
    this.ui_prefs = null;
    // Transcript mirror (D1 never-lose). Set in index.mjs after config load.
    this.transcript_mirror = null;

    // CLI capability cache (native bubble UI spec §5.1 / D2): the eager
    // startup probe result — or the conservative { bubble:false } fallback.
    // Assigned once in index.mjs BEFORE http_server.listen; synchronous
    // consumers read it via GetCliCaps_ (services/cli-capability.mjs).
    // Unset ⇒ GetCliCaps_ stays on the conservative fallback.
    this.cli_caps = null;

    // pi capability cache(spec 2026-10-05 §7.1):pi 探测结果或保守 {bubble:false}。
    // 与 cli_caps 同一生成期(index.mjs、listen 前);同步读经 GetPiCaps_。
    this.pi_caps = null;

    // Set during startup
    this.ws_ping_timer = null;
    this.wss = null;
    this.http_server = null;
  }
}
