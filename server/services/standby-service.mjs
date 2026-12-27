// web/server/services/standby-service.mjs
//
// The standby service runtime (spec §4.3, §4.13, §4.14; plan m1-t15): ONE timer per process that drives
// every agent's cycle — CLI deliveries, the sweep (due items + intents + hooks), and a wake when one is
// wired. The loader (standby-loader.mjs) assembles each agent's runtime from the same real pieces the
// routes and the tests use, and hands them here; this module owns the disciplines the pieces share:
//
//   * the agent lock (§4.3) — held the whole run, heartbeated every tick, taken over from a stale holder at
//     boot. A LIVE foreign holder means the agent is skipped (never written beside — a second appender is
//     how a log loses events) and retried the next tick. A lock lost mid-run (we hung past stale and someone
//     took over) stops that agent for the rest of the process: no append, no sweep, no wake. Honest, and the
//     next restart re-folds everything from disk.
//   * boot (§4.13) — take every agent's lock; each FRESH claim stops the coordinator processes the previous
//     holder left behind (the STANDBY_WAKE mark, matched EXACTLY against that agent's own recorded unfinished
//     wake — and only under the lock just taken: a live foreign holder means its healthy wake is never ours),
//     settles a wake left without an outcome (aborted, never a failure — the same RecordUnfinishedWake the
//     wake loop itself uses), then the first tick picks up deliveries and resumes the intents (the executor's
//     executing-first order — 幂等键 replays, nothing re-runs).
//   * the auto-update reads (§4.14) — the installer's countdown state and busy keys are read FRESH on every
//     tick (never latched): a countdown (or an install in flight) holds new wakes and the intents that would
//     put form one to work; a staged update blocked ONLY by long_task_active pauses new dispatches (排空);
//     cancels, notices and reconcile keep running through all of it. The condition gone means the next tick
//     resumes — the hold is DueIntents' one rule, no second bookkeeping to drift.
//   * Stop (§4.14) — bounded, 做法照形态一: the in-flight wake is waited out within a short cap; past the cap
//     the coordinator's process is stopped and the wake recorded aborted under the same batch key a normal
//     finish would use (the loop's own late settlement replays the key and skips). The agent lock is
//     released; what is left half done, the next start settles.
//
// M1 has no real coordinator (M2's standby-coordinator.mjs): the loader wires `wakes: null`, so no wake is
// ever started and the boot settlement above is the only unsettled-wake producer. t16 injects a fake
// coordinator through the loader's deps.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AgentPaths, IsValidAgentName, NewNoticeId } from "./standby-paths.mjs";
import { OpenStandbyLog } from "./standby-log.mjs";
import { ReadCliDeliveries, RemoveCliDelivery, ApplyCliDelivery } from "./standby-cli.mjs";
import { NoticeEvents, HOLD_KINDS } from "./standby-intents.mjs";
import { RecordUnfinishedWake } from "./standby-wakes.mjs";
import { ProcessStat } from "./long-task-lock.mjs";
import { AcquireLock, HeartbeatLock, HoldsLock, ReleaseLock, LockIdentity } from "./long-task-lock.mjs";
import { StopProcesses } from "./long-task-procs.mjs";
import { FindByCommandLinePath, ListProcessesWin32Async } from "./win32-procs.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";

// The work intents (§4.14): only these — waiting on an external call — make the 忙 key true. Cancels,
// notices and cleanups never do, in a countdown or out of one. The set IS the countdown's (standby-intents'
// HOLD_KINDS.countdown, imported): an intent that would put form one to work is one whose external call keeps
// the key busy — one list, so the two rules cannot drift apart.
const WORK_INTENT_KINDS = HOLD_KINDS.countdown;

// How long Stop waits out an in-flight wake before it stops the process and records the abort (做法照形态一:
// long-task-service's Stop caps at 5 s). The wake's own wall bound stays the loop's business.
const STOP_WAIT_MS = 5_000;

/**
 * Linux: live processes whose environment carries the mark of a wake THIS server's previous instance left
 * running — matched EXACTLY against the recorded unfinished wakes (`wakes`: {agent, wake_id}, the same
 * current_wake the boot settles), never the bare STANDBY_WAKE prefix. long-task-procs' FindTagged matches
 * ONE exact LONG_TASK_CALL=<call>; the wake id is dynamic, so this matches both marks of a recorded wake.
 * A wake-marked process no unfinished record names is a foreign one (another standalone instance's healthy
 * wake on this box, a test process in a parallel suite): a bare-prefix sweep would kill such a live wake at
 * every restart beside a second instance — the s53 Linux family smoke caught that exact pairing (one test
 * file's boot swept away another file's in-flight fake coordinator). Elsewhere than Linux none can be found
 * this way, and the boot sweep is a no-op — same as form one's finder.
 *
 * Windows: the process list comes from a powershell run — in a process of its own, awaited (review 810 #45): this
 * runs not only at boot but whenever an initialized agent dir is attached while the server is live (every tick can
 * reach SettleClaimed_), and the blocking form held the event loop — every session's PTY output, WS and HTTP — for
 * the 1 to 30 s the query takes. Resolves to the found processes [{pid, start_time}]; a list that could not be
 * read finds nothing (the sweep is never a boot blocker — same as an unreadable /proc).
 */
export async function FindWakeMarked({ wakes = [], proc_root = "/proc", process_stat = ProcessStat, platform = process.platform, find_by_path = FindByCommandLinePath, list = ListProcessesWin32Async } = {}) {
  // Windows (M8): no environment to read — the wake's own directory is on the coordinator's command line
  // (--mcp-config <wake dir>/mcp-config.json, standby-coordinator.mjs), exactly as narrow as the two marks: one
  // recorded wake of one agent. Its MCP shim goes with it (the stop kills the CLI's tree).
  if (platform === "win32") {
    const out = [];
    const dirs = [...new Set(wakes.filter((w) => typeof w?.dir === "string" && w.dir !== "").map((w) => w.dir))];
    if (dirs.length === 0) return out;
    // The process list is read ONCE per call and every wake is looked up in that one snapshot: the listing is a
    // powershell run, and a per-wake listing made the sweep cost one per wake.
    // At least one dir is known to be looked up (the return above), so the read needs no lazy memo.
    const procs = await list();
    if (procs == null) return out;
    const list_once = () => procs;
    for (const dir of dirs) {
      // Exactly the coordinator's own argument (review fix): its --mcp-config file in this wake's dir — never any process
      // that merely names the dir (an editor, a tail on a wake file), whose whole tree the stop would take.
      for (const p of find_by_path(join(dir, "mcp-config.json"), { require_token: "--mcp-config", list: list_once })) if (!out.some((q) => q.pid === p.pid)) out.push(p);
    }
    return out;
  }
  const want = new Set(
    wakes
      .filter((w) => w != null && typeof w.agent === "string" && w.agent !== "" && typeof w.wake_id === "string" && w.wake_id !== "")
      .map((w) => `${w.agent}\u0000${w.wake_id}`),
  );
  if (want.size === 0) return [];
  const out = [];
  let names;
  try {
    names = readdirSync(proc_root);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let env;
    try {
      env = readFileSync(join(proc_root, name, "environ"), "latin1");
    } catch {
      continue;
    }
    let agent = null;
    let wake = null;
    for (const entry of env.split("\0")) {
      if (entry.startsWith("STANDBY_AGENT=")) agent = entry.slice("STANDBY_AGENT=".length);
      else if (entry.startsWith("STANDBY_WAKE=")) wake = entry.slice("STANDBY_WAKE=".length);
    }
    if (agent == null || wake == null || !want.has(`${agent}\u0000${wake}`)) continue;
    const pid = Number(name);
    const st = process_stat(pid);
    if (!st || st.state === "Z") continue;
    out.push({ pid, start_time: st.start_time });
  }
  return out;
}

/**
 * `agents` is the loader's per-agent runtimes (see standby-loader.mjs for the shape); `hold_state` is the
 * object the executors' hold closures read ({mode: "countdown"|"drain"|null} — one installer, one mode for
 * every agent). `installer` is the auto-update installer (GetUiState + GatesOpen_) — null when the instance
 * has none; every read is try-guarded, an installer that throws is no installer at all. `build_agent`
 * (loader-provided) attaches a runtime for an agent a CLI `init` delivery just created. `find_wake_marked` /
 * `stop_processes` are the boot process sweep (injectable; 复用 StopCall's TERM → grace → KILL discipline) —
 * the finder receives the recorded unfinished wakes ({agent, wake_id}) and matches marks EXACTLY.
 */
export function CreateStandbyService({
  cfg,
  agents,
  hold_state = { mode: null },
  installer = null,
  build_agent = null,
  // Writes fault.json for an agent that does not load (the loader's MarkAgentFault — injected, the loader
  // imports this module). Used by the attach of agents initialized while the service runs.
  mark_fault = null,
  now = () => new Date().toISOString(),
  new_notice_id = null,
  find_wake_marked = FindWakeMarked,
  stop_processes = StopProcesses,
  log = console,
}) {
  const mint_notice = new_notice_id ?? (() => NewNoticeId(new Date(now())));
  const map = new Map([...(agents ?? [])].map((rt) => [rt.name, rt]));
  // Pseudo-runtimes for unattached init dirs, keyed by name and REUSED across ticks: a fresh identity per
  // tick made the second tick's claim a "held by self" for stale_ms — after one failed delivery the agent
  // could not be retried for five minutes (review M3).
  const pending_runtimes = new Map();
  let timer = null;
  let tick_run = null;
  let kick_again_ = false;
  let started = false;
  let stopped = false;

  // ---- the auto-update reads (§4.14, re-read every tick — never latched) ---------------------------------------

  function ComputeHold_() {
    if (installer == null || typeof installer.GetUiState !== "function" || typeof installer.GatesOpen_ !== "function") return null;
    let ui;
    let gates;
    try {
      ui = installer.GetUiState();
      gates = installer.GatesOpen_();
    } catch {
      return null;
    }
    if (ui == null) return null;
    // A countdown, or the install already in flight: no new wake, and no intent that would put form one to
    // work (DueIntents' "countdown" set). The countdown's own re-check cancels when any key goes busy, so
    // this deferral is bounded by the countdown itself.
    if (ui.state === "countdown" || ui.state === "installing") return "countdown";
    // 排空: a staged update, not yet installing, whose ONLY blocker (besides this service's own key) is a
    // running long task — pause new dispatches so the tasks can end and the update through. Any other key
    // busy (a user session, a subagent) means pausing dispatch buys nothing: the update is not waiting on us.
    if (ui.state === "available" && ui.version != null
      && gates?.long_task_active === true
      && gates?.team_active !== true && gates?.headless_active !== true
      && gates?.pty_running !== true && gates?.subagent_active !== true) return "drain";
    return null;
  }

  // ---- the 忙 key (§4.14): a wake in flight, or a work intent awaiting an external call — nothing else ------

  function Busy() {
    // The wake leg is wall-clock bounded (§4.14): a hung wake must never pin the busy key — and through it
    // the auto-update — forever. The coordinator's own wall budget is the bound; past it the wake no longer
    // counts as running (the Stop's own wait_ms covers actually shutting it down).
    const wake_wall_ms = cfg.wake?.wall_ms ?? 10 * 60 * 1000;
    for (const rt of map.values()) {
      if (rt.wake_run != null) {
        const started = rt.wake_started_ms;
        if (started == null || Date.parse(now()) - started < wake_wall_ms) return true;
      }
      const b = rt.executor?.Busy?.();
      if (b != null && b.external === true && WORK_INTENT_KINDS.has(b.kind)) return true;
    }
    return false;
  }

  // ---- the agent lock (§4.3) -----------------------------------------------------------------------------------

  // Acquire (or retry) the lock; on a fresh claim, stop the coordinator processes the previous holder left
  // behind (the wake mark, matched EXACTLY against THIS agent's recorded unfinished wake) and settle the
  // wake as aborted. The lock IS the ownership check — the sweep runs only after the acquire: a live
  // foreign holder was just refused above, and its healthy wake is never ours to stop. A fresh claim after
  // a takeover sweeps exactly what the dead holder left. A live foreign holder answers false — the caller
  // skips the agent for this tick. The identity is minted HERE (not only in Start): Tick() drives agents on
  // its own, and a claim without an identity would write an identity-less lock the next tick's HoldsLock can
  // never match.
  async function ClaimAgent_(rt) {
    if (rt.lock_acquired) return true;
    try {
      rt.lock_identity ??= LockIdentity(`standby:${rt.name}`);
      const got = AcquireLock(rt.paths.lock, rt.lock_identity);
      if (!got.acquired) {
        log.error?.(`[standby] ${rt.name}: agent lock held by pid ${got.holder?.pid ?? "?"} — not driving it`);
        return false;
      }
      rt.lock_acquired = true;
      if (got.took_over != null) log.log?.(`[standby] ${rt.name}: took over a stale agent lock`);
      await SettleClaimed_(rt);
      return true;
    } catch (e) {
      log.error?.(`[standby] ${rt.name}: agent lock acquire failed: ${e?.message ?? e}`);
      return false;
    }
  }

  // What a FRESH claim does once the lock is ours (split out of ClaimAgent_ so a runtime built AFTER the
  // claim — the attach of an agent initialized while the service ran — gets the same treatment).
  async function SettleClaimed_(rt) {
      // §4.13's leftover sweep, scoped by the record AND the lock: the candidates are this agent's own
      // recorded unfinished wake (so a foreign instance's or a parallel test's marks never match), and the
      // moment is the fresh claim (so a LIVE foreign holder's healthy wake is never touched). What is not
      // swept here, the next start after the holder dies sweeps — the takeover claim runs this same code.
      const cw = rt.projection?.Get().current_wake;
      if (cw?.wake_id != null) {
        try {
          const found = await find_wake_marked({ wakes: [{ agent: rt.name, wake_id: cw.wake_id, dir: rt.paths?.wake?.(cw.wake_id) ?? null }] });
          if (found.length > 0) {
            await stop_processes(found);
            log.log?.(`[standby] ${rt.name}: stopped ${found.length} leftover coordinator process(es) at boot`);
          }
        } catch (e) {
          // A survivor is the next start's problem — same as form one. Never a boot blocker.
          log.warn?.(`[standby] ${rt.name}: leftover coordinator sweep at boot: ${e?.message ?? e}`);
        }
      }
      // A pseudo-runtime (an unattached init dir) has no folded state — there is nothing to settle; only a
      // runtime with a projection can have a wake without an outcome.
      const stale = rt.projection != null
        ? RecordUnfinishedWake({ log: rt.log, projection: rt.projection, reason: "unfinished at restart" })
        : null;
      if (stale != null) log.log?.(`[standby] ${rt.name}: wake ${stale} was unfinished at restart — recorded aborted`);
  }

  // A lock we held and lost (this process hung past stale, someone took over): NEVER append beside the new
  // holder — the appender would repair the segment back to its own end and truncate their events away. The
  // agent stops for the rest of this process; the next restart re-folds everything from disk.
  function CheckLock_(rt) {
    try {
      if (!HoldsLock(rt.paths.lock, rt.lock_identity)) {
        rt.lock_acquired = false;
        rt.faulted = { reason: "lock lost", at: now() };
        log.error?.(`[standby] ${rt.name}: agent lock was taken over — agent stopped for this process`);
        return false;
      }
      HeartbeatLock(rt.paths.lock, rt.lock_identity);
      return true;
    } catch (e) {
      log.error?.(`[standby] ${rt.name}: agent lock heartbeat failed: ${e?.message ?? e}`);
      return false;
    }
  }

  // ---- CLI deliveries (§4.3: 处理投递 — every tick, the files can arrive any moment) --------------------------

  // One agent's deliveries, in id order, through the agent's OWN log (the append seam — never a second
  // appender). An init that creates an agent the loader never saw attaches its runtime right here.
  function Deliveries_(rt) {
    let deliveries;
    try {
      deliveries = ReadCliDeliveries(rt.paths);
    } catch (e) {
      log.warn?.(`[standby] ${rt.name}: cli-requests unreadable: ${e?.message ?? e}`);
      return;
    }
    for (const d of deliveries) {
      // An agent with no config yet (its dir carries only an init delivery): only init applies; the rest
      // wait for it — reset and set-owner need a config to read, and applying them to nothing would record
      // events for an agent that does not exist.
      if (rt.config == null && d.kind !== "init") {
        log.error?.(`[standby] ${rt.name}: delivery ${d.id} (${d.kind}) waits — no agent config; init first`);
        continue;
      }
      // init is once-only, the SAME rule the CLI's direct path enforces (CliInit refuses an existing
      // agent.json): a delivery that would re-init an existing agent is refused and removed — init is the
      // one command that may never clobber.
      if (d.kind === "init" && (rt.config != null || existsSync(rt.paths.agent_json))) {
        RemoveCliDelivery(rt.paths, d.file);
        log.error?.(`[standby] ${rt.name}: init delivery ${d.id} refused — the agent already exists (init is once-only)`);
        continue;
      }
      try {
        // A pseudo-runtime (an unattached dir) has no log: a THROWAWAY appender writes this one delivery,
        // and the runtime the init then attaches opens its own instance over the file as it now stands.
        const writer = rt.log ?? OpenStandbyLog(rt.paths);
        const r = ApplyCliDelivery(rt.paths, d, {
          read_config: () => rt.config,
          append_events: (batch, events) => {
            const w = writer.Append(batch, events);
            if (w.appended > 0 && rt.projection != null) {
              rt.projection.Apply(w.events.map((e) => ({ ...e, segment: w.segment })));
            }
          },
        });
        // The fold keeps only the config hash; the runtime's config (what the routes read) is re-read from
        // what was just persisted. Repos and model cannot change through a delivery — the CLI has no command
        // for them — so the dispatch/commit services' init-time copies stay honest.
        if (r.config != null) rt.config = r.config;
        // 通知新旧两位主人 (§4.3): the notice carries both addresses and the channel (M3) fans it out. No
        // channel in M1 — the outbox row and its notify intent retry on the backoff, never dropped. The
        // batch rides the delivery's own id: a crash between the two appends replays both keys and lands
        // each exactly once.
        if (d.kind === "set_owner") {
          const old_email = r.events?.find((e) => e.type === "owner_changed")?.old_email ?? null;
          const notice = NoticeEvents({
            new_notice_id: mint_notice,
            paths: rt.paths,
            now,
            kind: "owner_changed",
            urgency: "immediate",
            dedupe_key: `owner-change:${d.id}`,
            body: { kind: "owner_changed", agent: rt.name, from: old_email, to: r.config?.owner?.email ?? null, summary: r.summary },
          });
          const w = rt.log.Append(`cli:${d.id}:notice`, notice);
          if (w.appended > 0) rt.projection.Apply(w.events.map((e) => ({ ...e, segment: w.segment })));
        }
        RemoveCliDelivery(rt.paths, d.file);
        log.log?.(`[standby] ${rt.name}: applied ${d.kind} delivery ${d.id}`);
        // An agent the loader never saw (its agent.json did not exist at boot): attach its runtime now. The
        // lock this pseudo-runtime claimed is the same process's — inherited, not re-acquired.
        if (d.kind === "init" && !map.has(rt.name) && typeof build_agent === "function") {
          try {
            const fresh = build_agent(rt.name);
            if (fresh != null) {
              fresh.lock_identity = rt.lock_identity;
              fresh.lock_acquired = rt.lock_acquired === true;
              map.set(fresh.name, fresh);
              pending_runtimes.delete(rt.name);
              log.log?.(`[standby] ${fresh.name}: agent attached (init delivery)`);
            }
          } catch (e) {
            log.error?.(`[standby] ${rt.name}: attaching the new agent's runtime: ${e?.message ?? e}`);
          }
        }
      } catch (e) {
        // A delivery that does not apply stays for the fault path — the next tick retries it, visibly.
        log.error?.(`[standby] ${rt.name}: cli delivery ${d.id} (${d.kind}) failed: ${e?.message ?? e}`);
      }
    }
  }

  // Agent dirs the loader has no runtime for: only an `init` delivery can apply (reset/set_owner need a
  // config to read), and a successful one attaches the runtime above.
  function UnattachedDirs_() {
    if (typeof build_agent !== "function") return [];
    let names;
    try {
      names = readdirSync(cfg.state_root);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (map.has(name) || !IsValidAgentName(name)) continue;
      const paths = AgentPaths(cfg, name);
      let has_delivery = false;
      try {
        has_delivery = ReadCliDeliveries(paths).some((d) => d.kind === "init");
      } catch {
        continue;
      }
      if (has_delivery) out.push({ name, paths });
    }
    return out;
  }

  // Agent dirs that are INITIALIZED (agent.json written) yet have no runtime in this process (personal-assistant
  // M1, the "init needs a restart" gap): `standby-cli init` takes the direct path for a brand-new agent — nobody
  // holds a lock that does not exist yet — so the delivery path's attach above never sees it, and before this the
  // agent appeared only after a restart. Each tick now attaches such a dir the way the init-delivery path does:
  //   1. CLAIM FIRST, with this name's pseudo-runtime (kept in pending_runtimes across ticks, one identity —
  //      review M3's rule). Building opens the log appender, and opening repairs a torn tail: only the lock
  //      holder may do that, never beside another writer mid-append (M1 review round 2, P2-2).
  //   2. BUILD under the lock and hand the claim to the runtime, then settle it like any fresh claim
  //      (leftover sweep, unfinished wake).
  //   3. A build that throws under the lock is a deterministic failure (a bad agent.json, a damaged log):
  //      fault the dir exactly as boot does (fault.json — listed by GET /api/standby, skipped until a human
  //      clears it) and release the lock. Never a silent in-memory skip (round 2, P2-1).
  // Skipped: a faulted dir, a dir whose init delivery is still waiting (the delivery path owns it). A claim
  // refused (someone else holds the lock) retries next tick without touching the files.
  async function AttachInitialized_() {
    if (typeof build_agent !== "function") return;
    let names;
    try {
      names = readdirSync(cfg.state_root);
    } catch {
      return;
    }
    for (const name of names) {
      if (stopped) return;
      if (map.has(name) || !IsValidAgentName(name)) continue;
      const paths = AgentPaths(cfg, name);
      if (!existsSync(paths.agent_json) || existsSync(paths.fault)) continue;
      try {
        if (ReadCliDeliveries(paths).some((d) => d.kind === "init")) continue;
      } catch {
        continue;
      }
      let pseudo = pending_runtimes.get(name);
      if (pseudo == null) {
        pseudo = {
          name, paths, config: null, log: null, projection: null,
          lock_identity: LockIdentity(`standby:${name}`), lock_acquired: false, faulted: null, wake_run: null,
        };
        pending_runtimes.set(name, pseudo);
      }
      if (!(await ClaimAgent_(pseudo))) continue; // held elsewhere: next tick
      let fresh = null;
      try {
        fresh = build_agent(name);
      } catch (e) {
        // The fault write is guarded like the loader's boot path: the record can fail on an unwritable dir, and
        // that failure is logged in its own right — never shown as "fault written" when nothing was. `recorded`
        // reflects the WRITE, not the absence of a throw: no mark_fault injected at all (the create-time default)
        // also wrote nothing (review 810, round 3 #20 — it used to read true there, and the log claimed a fault
        // file that did not exist while every tick actually retried the same doomed dir).
        let recorded = false;
        try {
          if (typeof mark_fault === "function") {
            mark_fault(paths, e);
            recorded = true;
          }
        } catch (fe) {
          recorded = false;
          log.error?.(`[standby] ${name}: writing the fault record failed: ${fe?.message ?? fe}`);
        }
        log.error?.(`[standby] ${name}: did not load while the service ran: ${e?.message ?? e} (${recorded ? `fault written; the agent stays out until ${paths.fault} is cleared` : "no fault record on disk — the dir is looked at again on a later tick"})`);
      }
      if (fresh == null || stopped || map.has(name)) {
        try { ReleaseLock(paths.lock, pseudo.lock_identity); } catch { /* the stale path covers it */ }
        pending_runtimes.delete(name);
        continue;
      }
      fresh.lock_identity = pseudo.lock_identity;
      fresh.lock_acquired = true;
      pending_runtimes.delete(name);
      await SettleClaimed_(fresh);
      map.set(fresh.name, fresh);
      log.log?.(`[standby] ${fresh.name}: agent attached (initialized while the service ran)`);
    }
  }

  // ---- one agent's tick ----------------------------------------------------------------------------------------

  async function TickAgent_(rt) {
    if (stopped) return; // the Stop fence (§4.14): a tick that starts after Stop writes nothing
    if (rt.faulted != null) return;
    if (rt.lock_acquired) {
      if (!CheckLock_(rt)) return;
    } else if (!(await ClaimAgent_(rt))) {
      return;
    }
    Deliveries_(rt);
    // The sweep: due items, the intents (the executor reads the hold fresh on every pass), the hooks.
    // Failures are the sweep's own business (one item never breaks the pass) — a throw here is a system
    // fault; it is logged and the wake below still runs: 调度不连累执行.
    try {
      if (rt.sweep != null) await rt.sweep.RunOnce(); // a pseudo-runtime (an init dir) has none
    } catch (e) {
      log.error?.(`[standby] ${rt.name}: sweep failed: ${e?.message ?? e}`);
    }
    // M2.2 (design §5.4): every tick looks at every work item that may still move — the registry's events only
    // make a look come sooner; a lost one never strands an item. Observe never throws.
    if (!stopped && rt.work_items != null) await rt.work_items.ObserveAll();
    // M6 (design §2): the owner's scheduled tasks — due ones open their request (the wake lane below picks it up).
    if (!stopped && rt.scheduler != null) {
      try {
        rt.scheduler.RunOnce();
      } catch (e) {
        log.error?.(`[standby] ${rt.name}: scheduler failed: ${e?.message ?? e}`);
      }
    }
    // M2.4 (design §6.1): the egress token's health — a rejection holds every delivery, a replaced token (or GitLab
    // accepting it again) lifts it; the expiry date feeds the owner's reminder. Never breaks the tick.
    if (!stopped && rt.egress?.HealthCheck != null && rt.egress_health == null) {
      const now_ms = Date.parse(now());
      rt.egress_health = Promise.resolve()
        .then(() => rt.egress.HealthCheck({ token_state: rt.projection.Get().egress?.token ?? null, now_ms }))
        .then((ev) => {
          if (ev == null || stopped || !rt.lock_acquired) return;
          // The lock is re-checked under the result: the check ran outside the tick, and a lock taken over meanwhile
          // (this process hung past stale) means the agent is no longer ours to append for.
          let held;
          try {
            held = HoldsLock(rt.paths.lock, rt.lock_identity);
          } catch {
            held = false;
          }
          if (stopped || !held) return;
          // The one append-then-apply bridge, shared with every standby writer (review 810 #42: this inline
          // copy was the third new duplicate of the same batch the module exists to end).
          CommitBatch(rt.log, rt.projection, `egress-health:${now_ms}:${ev.fingerprint}:${ev.state}`, [ev]);
        })
        .catch((e) => log.error?.(`[standby] ${rt.name}: egress health failed: ${e?.message ?? e}`))
        .finally(() => {
          rt.egress_health = null;
        });
    }
    // The model lane (personal-assistant spec §6.14, §10 item 7): the agent's model calls — the idle ones
    // (digest → consolidate → extract) and then the wake — in the order the tick always ran them, but in ONE
    // background lane the tick never awaits. Before, the sweep awaited the idle calls (each up to wake.wall_ms),
    // and a slow or hung one held THIS tick — and with it every agent's CLI deliveries, intents, notices,
    // inbound and reconcile — for minutes. One lane per agent at a time: while it runs, the next tick starts
    // none (§4.5 单循环 — one model call at a time, the wake still after the idle calls, as before).
    if (!stopped && rt.model_lane == null && (rt.wakes != null || (rt.model_runners?.length ?? 0) > 0)) {
      rt.model_lane = Promise.resolve()
        .then(() => RunModelLane_(rt))
        .catch((e) => log.error?.(`[standby] ${rt.name}: model lane failed: ${e?.message ?? e}`))
        .finally(() => {
          rt.model_lane = null;
        });
    }
  }

  async function RunModelLane_(rt) {
    // 1. the idle model calls, each its own single-flight; a stop between them ends the lane
    for (const run of rt.model_runners ?? []) {
      if (stopped) return;
      try {
        await run();
      } catch (e) {
        log.error?.(`[standby] ${rt.name}: idle model call failed: ${e?.message ?? e}`);
      }
    }
    // 2. a wake, unless the countdown holds it (§4.14 倒计时里不起唤醒). Drain does NOT hold wakes: the
    //    coordinator's reconcile and digest work is the service's eyes; only the dispatches it records are
    //    held, in the executor. No coordinator wired (M1 production): never.
    if (stopped || rt.wakes == null || rt.wake_run != null || hold_state.mode === "countdown") return;
    rt.wake_started_ms = Date.parse(now()); // the Busy wall bound's anchor (§4.14)
    rt.wake_run = Promise.resolve()
      .then(() => rt.wakes.RunOne())
      .catch((e) => log.error?.(`[standby] ${rt.name}: wake failed: ${e?.message ?? e}`))
      .finally(() => {
        rt.wake_run = null;
        rt.wake_started_ms = null;
      });
    await rt.wake_run;
  }

  // ---- the tick: one cycle, coalescing -------------------------------------------------------------------------

  function Tick() {
    if (stopped) return null;
    if (tick_run != null) return tick_run;
    tick_run = (async () => {
      // The hold is set FIRST, from the installer's own state — the sweep below (and the executor inside
      // it) reads it through the closure; a hold that lifted resumes on this very tick (§4.14 每次扫描重新判断).
      hold_state.mode = ComputeHold_();
      // Initialized-but-unattached agents join first, so they tick in this very cycle.
      try {
        await AttachInitialized_();
      } catch (e) {
        log.error?.(`[standby] attaching initialized agents failed: ${e?.message ?? e}`);
      }
      const attached = [...map.values()];
      // Agents with no runtime yet: their init deliveries run beside the attached ones, through a temporary
      // pseudo-runtime the successful init turns into a real one (Deliveries_ above).
      // The pseudo-runtimes are kept ACROSS ticks (review M3: one identity per waiting dir, so its claim is
      // re-used, never fought by a fresh identity of this very process), and claimed one by one with an
      // AWAIT — ClaimAgent_ is async (M2), and a filter over its Promises would keep every candidate (each
      // Promise is truthy), a refused claim included.
      const unattached = UnattachedDirs_().map(({ name, paths }) => {
        let rt = pending_runtimes.get(name);
        if (rt == null) {
          rt = {
            name, paths, config: null, log: null, projection: null,
            lock_identity: LockIdentity(`standby:${name}`), lock_acquired: false, faulted: null, wake_run: null,
          };
          pending_runtimes.set(name, rt);
        }
        return rt;
      });
      const pending = [];
      for (const cand of unattached) {
        if (await ClaimAgent_(cand)) pending.push(cand);
      }
      const results = await Promise.allSettled(
        [...attached, ...pending].map((rt) => TickAgent_(rt)),
      );
      for (const r of results) {
        if (r.status === "rejected") log.error?.(`[standby] agent tick failed: ${r.reason?.message ?? r.reason}`);
      }
    })();
    tick_run = tick_run.finally(() => {
      tick_run = null;
      // 本轮扫描期间又落了新的触发器（Kick 被合并进来）：立刻补一轮，别等 30s 周期。
      if (kick_again_ && !stopped) {
        kick_again_ = false;
        Tick();
      }
    });
    return tick_run;
  }

  /**
   * 即时唤醒：新的 trigger_fired 落进事件日志后由写入方（loader 对 log.Append 的包装）调用，
   * 立刻跑一轮 Tick 扫描（不等 30s 的周期 tick）。正在扫描时合并为「本轮结束后补一轮」。
   */
  function Kick() {
    if (stopped) return null;
    if (tick_run != null) { kick_again_ = true; return tick_run; }
    return Tick();
  }

  // ---- Start / Stop --------------------------------------------------------------------------------------------

  /**
   * Boot (§4.13): take every agent's lock — each fresh claim stops the coordinator processes the previous
   * holder left behind (the wake mark, scoped to that agent's OWN recorded unfinished wake and under the
   * lock just taken) and settles its unfinished wake (aborted, never a failure), then the first tick
   * (deliveries, intent resume, sweep) and the cadence. Idempotent; a Stop after it is honored.
   */
  async function Start() {
    if (started || stopped) return;
    started = true;
    for (const rt of map.values()) {
      await ClaimAgent_(rt);
    }
    Tick();
    timer = setInterval(() => {
      Tick();
    }, cfg.sweep_interval_ms);
    if (typeof timer.unref === "function") timer.unref();
  }

  /**
   * Bounded stop (§4.14, 做法照形态一): the timer stops, each agent's in-flight wake is waited out within
   * `wait_ms`, past the cap the coordinator's process is stopped and the wake recorded aborted (`reason`
   * names the caller — 「自动更新」 for the installer's exit, "service stop" for shutdown). The agent lock is
   * released; an executor call cut short by the exit is the designed crash window — the executing marker
   * replays it after restart. Idempotent.
   */
  async function Stop({ reason = "service stop", wait_ms = STOP_WAIT_MS } = {}) {
    if (stopped) return;
    stopped = true;
    if (timer != null) {
      clearInterval(timer);
      timer = null;
    }
    const deadline = Date.now() + Math.max(0, wait_ms);
    // Drain the in-flight tick FIRST (review M2): it may still be inside a sweep/append. Releasing the agent
    // lock under it lets the next process repair a segment this one keeps writing. Past the cap the tick may
    // never finish — fence every log so its late commits are no-ops instead of writes through a released lock.
    if (tick_run != null) {
      let bound = null;
      const settled = await Promise.race([
        Promise.resolve(tick_run).then(() => true, () => true),
        new Promise((res) => {
          bound = setTimeout(() => res(false), Math.max(0, deadline - Date.now()));
        }),
      ]);
      if (bound != null) clearTimeout(bound);
      if (!settled) {
        for (const rt of map.values()) rt.log?.Fence?.();
        for (const rt of pending_runtimes.values()) rt.log?.Fence?.();
        log.warn?.("[standby] stop: the in-flight tick outlived the drain cap — logs fenced");
      }
    }
    await Promise.all([...map.values(), ...pending_runtimes.values()].map((rt) => StopAgent_(rt, { reason, wait_ms: Math.max(0, deadline - Date.now()) })));
  }

  async function StopAgent_(rt, { reason, wait_ms }) {
    const deadline = Date.now() + wait_ms;
    // The idle model calls are cut short first (§6.14: their Stop aborts the in-flight call; an aborted call
    // writes nothing — a benign miss the next start redoes). Before this the service never called them and
    // leaned on the tick's drain cap alone. `stopped` is already set, so the lane starts no wake after them.
    for (const runner of [rt.digest, rt.consolidate, rt.extract]) {
      try {
        runner?.Stop?.();
      } catch (e) {
        log.warn?.(`[standby] ${rt.name}: stopping an idle model call: ${e?.message ?? e}`);
      }
    }
    if (rt.wake_run != null) {
      let bound = null;
      const settled = await Promise.race([
        Promise.resolve(rt.wake_run).then(
          () => true,
          () => true, // the loop's own failure path records its outcome — settled either way
        ),
        // Not unref'd (form one's own discipline, long-task-service Stop): this bound must fire even when
        // nothing else keeps the process up — an unref'd bound hangs the stop in a quiet process.
        new Promise((res) => {
          bound = setTimeout(res, wait_ms);
        }),
      ]);
      if (bound != null) clearTimeout(bound);
      if (!settled) {
        // The Stop fence (§4.14): past this point the wake loop may not commit — the agent lock below is
        // released, and the abort recorded here is the wake's one outcome. Fence first: the late settlement
        // then skips both its commit and its outcome steps (standby-wakes' Fence).
        rt.wakes?.Fence?.();
        // 停进程、记中止: the coordinator's process first, then the abort under the same batch key a normal
        // finish would use — the still-running loop's late settlement replays the key and skips.
        try {
          await rt.stop_wake?.();
        } catch (e) {
          log.warn?.(`[standby] ${rt.name}: stopping the coordinator: ${e?.message ?? e}`);
        }
        try {
          const wake_id = RecordUnfinishedWake({ log: rt.log, projection: rt.projection, reason });
          if (wake_id != null) log.log?.(`[standby] ${rt.name}: wake ${wake_id} aborted (${reason})`);
        } catch (e) {
          log.error?.(`[standby] ${rt.name}: recording the aborted wake: ${e?.message ?? e}`);
        }
      }
    }
    // The lane itself (an aborted idle call settling, or a wake handled above), within what is left of the bound.
    if (rt.model_lane != null) {
      let bound = null;
      const settled = await Promise.race([
        Promise.resolve(rt.model_lane).then(() => true, () => true),
        new Promise((res) => { bound = setTimeout(() => res(false), Math.max(0, deadline - Date.now())); }),
      ]);
      if (bound != null) clearTimeout(bound);
      if (!settled) {
        rt.log?.Fence?.(); // whatever still runs may not append beside the next holder
        log.warn?.(`[standby] ${rt.name}: stop: the model lane outlived the bound — log fenced`);
      }
    }
    if (rt.lock_acquired && rt.faulted == null) {
      try {
        ReleaseLock(rt.paths.lock, rt.lock_identity);
      } catch {
        // a release that failed is the stale path — the next start takes over
      }
      rt.lock_acquired = false;
    }
  }

  return {
    cfg,
    agents: map,
    Start,
    Stop,
    Busy,
    Tick,
    Kick,
    /** M2.2: the dispatch registry's hint that a work item's session moved (fire-and-forget; never throws). */
    OnWorkItemEvent(owner) {
      try {
        if (stopped || owner?.kind !== "standby") return;
        const rt = map.get(owner.agent);
        if (rt == null || rt.faulted != null || !rt.lock_acquired || rt.work_items == null) return;
        void rt.work_items.Observe(owner.work_item_id);
      } catch { /* the sink never breaks the registry */ }
    },
    /** The hold the last tick computed — for the tests; the sweep reads it live through the closure. */
    Hold_() {
      return hold_state.mode;
    },
    get started() {
      return started;
    },
    get stopped() {
      return stopped;
    },
  };
}
