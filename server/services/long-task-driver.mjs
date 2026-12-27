// web/server/services/long-task-driver.mjs
//
// One Tick drives a task as far as it can go right now (spec §4.1, §4.11): take the lock, settle the executor call the
// last Tick left open, fold the events, ask the machine for the next action, perform it, record what happened,
// repeat. Every action is safe to redo after a crash:
//   - an executor call runs inside a guard (long-task-integrity.mjs) that stays open until the call's outcome is
//     recorded. A call that threw, or a driver that died, leaves it open; the next Tick first stops whatever the call
//     left running, then checks the owned files, then records how the call ended — a step is never silently run twice,
//     and nothing planted while it ran survives;
//   - everything else re-runs and appends under a key derived from the log it was decided on, so its events land at
//     most once — and an action whose record already exists means the task stopped moving, which is an error, not a
//     silent loop.
// The driver writes nothing — not an event, not a restore — unless it still holds the lock. External requests
// (cancel, rulings) arrive through the inbox and are appended here, under the lock: the driver stays the event log's
// only writer.
// The service can cut a Tick short (`signal`): to stop — the server is going down — or to cancel — a cancel arrived
// while a call ran. The call in progress is not recorded then: its guard stays open, noting why, and the next Tick
// settles it like any call a crash cut short; until then no new action starts. A Tick also never starts new work
// (a step, a check, the gate) without one of the instance's task slots (`may_work`, long-task-service.mjs).

import { mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { AppendEvents, ReadEvents, ValidateEvent, EventError, OUTCOME_CLASSES } from "./long-task-events.mjs";
import { Fold, TERMINAL_STATUSES } from "./long-task-state.mjs";
import { NextAction, DEFAULT_LIMITS, ValidateRuling, WORK_ACTIONS } from "./long-task-machine.mjs";
import { AcquireLock, HeartbeatLock, ReleaseLock, HoldsLock } from "./long-task-lock.mjs";
import {
  FileKind,
  FrozenDocOk,
  RestoreFrozen,
  EnsureFrozenBackups,
  Sha256File,
  OpenGuard,
  ReadGuard,
  UpdateGuard,
  CloseGuard,
  GuardCheck,
  GuardAppend,
} from "./long-task-integrity.mjs";

export class LostLockError extends Error {}
export class StuckError extends Error {}
// The service cut the Tick short; `why` is "stop" or "cancel".
export class InterruptedError extends Error {
  constructor(why) {
    super(`interrupted: ${why}`);
    this.why = why;
  }
}
class ResultError extends Error {}
class PlanWithoutUnitsError extends Error {}

// Shorter silences between Ticks count as execution time; recording them would only bloat the log.
const GAP_MIN_MS = 60e3;
// How a call the service cut short is recorded once it is settled.
const INTERRUPT_CAUSE = Object.freeze({ stop: "driver_stop", cancel: "cancelled" });
const MAX_REQUEST_ID = 128;
// An executor that throws instead of answering runs this many times in all before the task escalates (spec §4.10,
// "其他": once more, then a human).
const EXECUTOR_TRIES = 2;

// The task.json text of a validated spec: what CreateTask writes, byte for byte, so a caller's repeated create
// with the same spec compares equal against what the first one stored (form two, §4.15).
export function TaskFileText(spec) {
  const core = {
    requirement: spec.requirement,
    repo: spec.repo,
    base_sha: spec.base_sha,
    delivery: spec.delivery ?? "local",
    profile: spec.profile ?? "default",
    ...(spec.client_key !== undefined ? { client_key: spec.client_key } : {}),
    ...(spec.owner !== undefined ? { owner: spec.owner } : {}),
  };
  // The configuration snapshot rides along in task.json (long-task-taskfile.mjs validated it); the event carries the
  // core and the file's hash.
  const config = Object.fromEntries(["identity", "checks", "init", "budget", "push", "model", "effort"].filter((k) => spec[k] !== undefined).map((k) => [k, spec[k]]));
  return `${JSON.stringify({ ...core, ...config }, null, 2)}\n`;
}

export function CreateTask(paths, spec, now = () => new Date().toISOString()) {
  mkdirSync(paths.state, { recursive: true });
  // Written once: a repeated create keeps the first one, and the event below is then skipped by its batch key.
  if (!existsSync(paths.task)) writeFileSync(paths.task, TaskFileText(spec));
  const core = {
    requirement: spec.requirement,
    repo: spec.repo,
    base_sha: spec.base_sha,
    delivery: spec.delivery ?? "local",
    profile: spec.profile ?? "default",
  };
  return AppendEvents(paths.events, "create", [{ type: "task_created", ...core, task_sha256: Sha256File(paths.task) }], now);
}

function Show_(v) {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

// Only the fields the driver understands survive; anything else an executor attached is dropped, and an empty reason
// says nothing, so it is dropped too.
function NormalizeOutcome_(o) {
  if (!o || !OUTCOME_CLASSES.has(o.class)) return { class: "unclassified", reason: `bad outcome: ${Show_(o)}`.slice(0, 300) };
  const out = { class: o.class };
  if (typeof o.reason === "string" && o.reason !== "") out.reason = o.reason.slice(0, 500);
  if (typeof o.until === "string" && !Number.isNaN(Date.parse(o.until))) out.until = new Date(Date.parse(o.until)).toISOString();
  return out;
}

// The step's closing event: its outcome, and what it cost when the executor knows.
function StepFinished_(step, attempt, o) {
  const cost = o?.cost_usd;
  return {
    type: "step_finished",
    step,
    attempt,
    outcome: NormalizeOutcome_(o),
    ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { cost_usd: cost } : {}),
  };
}

// Owned files an executor may change itself: the gate writes the ledger; freezing writes the doc it freezes; preparing
// writes the checks' baseline.
function Exempt_(action) {
  if (action.type === "prepare") return ["baseline"];
  if (action.type === "gate_decide" || action.type === "gate_record_fix" || action.type === "apply_ruling") return ["ledger"];
  if (action.type === "freeze") return [action.doc];
  return [];
}

// A list an executor returned, as the event keeps it: at most 50 lines of at most 500 characters; none when empty.
function Lines_(v) {
  if (!Array.isArray(v) || v.length === 0) return null;
  return v.slice(0, 50).map((x) => String(x).slice(0, 500)).filter((x) => x.trim() !== "");
}

// The events an executor-backed action records, built from the action and what the executor returned. Values are
// checked against the event schema before anything is appended.
// What an executor reports it could not do — a repository or base commit not to be had, the gate failing, a push
// refused — is a human's to look at: trying again would fail the same way. A gate-level ruling that could not be
// applied goes back to the human at the gate's level instead (spec §4.13).
const ERROR_REASON = Object.freeze({
  prepare: "workspace_unavailable",
  checks: "workspace_unavailable",
  commit: "workspace_unavailable",
  acceptance: "workspace_unavailable",
  precheck: "gate_error",
  route: "gate_error",
  gate_decide: "gate_error",
  gate_record_fix: "gate_error",
  deliver: "delivery_failed",
});

function ResultEvents_(action, out, state) {
  if (typeof out.error === "string" && out.error !== "") {
    if (action.type === "apply_ruling") return [{ type: "ruling_failed", action: action.ruling.action, error: out.error.slice(0, 500) }];
    return [{ type: "escalated", source: "driver", reason: ERROR_REASON[action.type] ?? "executor_invalid", detail: `${action.type}: ${out.error}`.slice(0, 300) }];
  }
  const Cost = () => (typeof out.cost_usd === "number" && Number.isFinite(out.cost_usd) && out.cost_usd >= 0 ? { cost_usd: out.cost_usd } : {});
  switch (action.type) {
    case "prepare":
      return [{ type: "workspace_prepared", base_sha: out.base_sha, baseline_sha256: out.baseline_sha256 }];
    case "precheck": return [{ type: "precheck_recorded", stage: action.stage, passed: out.passed, ...(Lines_(out.problems) ? { problems: Lines_(out.problems) } : {}) }];
    case "route": return [{ type: "route_decided", basis: action.basis, route: out.route }];
    case "checks": return [{ type: "checks_recorded", passed: out.passed, signature: out.signature ?? null, changed: out.changed ?? true, ...(Lines_(out.failures) ? { failures: Lines_(out.failures) } : {}) }];
    case "commit": return [{ type: "commit_recorded", sha: out.sha, unit: action.unit ?? null }];
    case "acceptance":
      // Its judge failed: the outcome goes through the step table, and what the judge spent is counted all the same.
      if (out.failed !== undefined) return [{ type: "acceptance_failed", round: action.round, outcome: NormalizeOutcome_(out.failed), ...Cost() }];
      return [{ type: "acceptance_recorded", round: action.round, results: out.results, ...Cost() }];
    case "gate_decide":
      return [{ type: "gate_decision", stage: action.stage, round: action.round, decision: out.decision, reason: out.reason, ...(out.decision_id ? { decision_id: out.decision_id } : {}) }];
    case "gate_record_fix": return [{ type: "fix_recorded", stage: action.stage, round: action.round }];
    case "freeze":
      // No units, or none listed: the plan cannot be implemented — escalated while writing it again is still possible.
      if (action.doc === "plan" && (out.units === undefined || (Array.isArray(out.units) && out.units.length === 0))) {
        throw new PlanWithoutUnitsError("the plan has no units");
      }
      return [{ type: "doc_frozen", doc: action.doc, version: out.version, sha256: out.sha256, ...(action.doc === "plan" ? { units: out.units } : {}) }];
    case "apply_ruling":
      // The gate refused the ruling (a usage or input error, for example a waiver date already past).
      if (typeof out.rejected === "string" && out.rejected !== "") return [{ type: "ruling_failed", action: action.ruling.action, error: out.rejected.slice(0, 500) }];
      if (out.decision !== undefined) {
        return [{ type: "gate_decision", stage: action.stage, round: state.round, decision: out.decision, reason: out.reason ?? `human_${action.ruling.action}`, ...(out.decision_id ? { decision_id: out.decision_id } : {}) }];
      }
      // The gate's defer / reject waive or reject findings and answer with no decision: the stage stays escalated.
      if (action.ruling.action === "defer" || action.ruling.action === "reject") {
        return [{ type: "ruling_applied", action: action.ruling.action, changed: out.changed ?? [], ignored: out.ignored ?? [] }];
      }
      throw new ResultError(`the gate gave no decision for ${action.ruling.action}`);
    case "deliver": return [{ type: "delivered", mode: out.mode ?? action.mode, ...(out.ref ? { ref: out.ref } : {}) }];
    default: throw new ResultError(`no events for action ${action.type}`);
  }
}

// What to record when an executor's answer cannot be: why the task stops, never the bad value. A gate-level ruling
// the gate could not take goes back to the human at the gate's level (spec §4.13).
function InvalidResult_(action, e) {
  if (e instanceof PlanWithoutUnitsError) return [{ type: "escalated", source: "driver", reason: "plan_without_units" }];
  if (!(e instanceof EventError || e instanceof ResultError)) throw e;
  const detail = `${action.type}: ${e.message}`.slice(0, 300);
  if (action.type === "apply_ruling") return [{ type: "ruling_failed", action: action.ruling.action, error: detail }];
  return [{ type: "escalated", source: "driver", reason: "executor_invalid", detail }];
}

// What is wrong with a request (a cancel, a ruling) before anything acts on it, or null. The service checks it too,
// before a cancel stops the running call: a malformed request must not interrupt anything.
export function RequestProblem(req) {
  if (!req || typeof req !== "object") return "a request must be an object";
  if (typeof req.id !== "string" || req.id === "") return "id required";
  if (req.id.length > MAX_REQUEST_ID) return `id longer than ${MAX_REQUEST_ID} characters`;
  if (req.type !== "cancel" && req.type !== "ruling") return `unknown request type ${JSON.stringify(req.type)}`;
  if (typeof req.by !== "string" || req.by === "") return "by required";
  if (typeof req.reason !== "string" || req.reason === "") return "reason required";
  if (req.type === "ruling" && (typeof req.action !== "string" || req.action === "")) return "action required";
  if (req.extra !== undefined && (typeof req.extra !== "object" || req.extra === null || Array.isArray(req.extra))) return "extra must be an object";
  // An expect pin (form two, §4.15): which escalation the ruling answers. Its shape is checked here, before
  // anything acts on the request; whether it names THIS task's escalation is the driver's own check, under the lock.
  if (req.type === "ruling" && req.expect !== undefined) {
    const e = req.expect;
    if (typeof e !== "object" || e === null || Array.isArray(e)) return "expect must be an object";
    if (e.source !== "gate" && e.source !== "driver") return "expect.source must be gate or driver";
    if (typeof e.reason !== "string" || e.reason === "") return "expect.reason required";
    if (typeof e.at !== "string" || Number.isNaN(Date.parse(e.at))) return "expect.at must be a time";
  }
  return null;
}

function Canonical_(v) {
  if (Array.isArray(v)) return v.map(Canonical_);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, Canonical_(v[k])]));
  return v;
}

// A request's batch key: its id and what it asks. The same request sent again is recorded once; an id used again for
// another request does not swallow it.
function RequestBatch_(id, ev) {
  return `inbox:${id}:${createHash("sha256").update(JSON.stringify(Canonical_(ev))).digest("hex").slice(0, 16)}`;
}

export async function Tick(paths, deps) {
  const d = { limits: DEFAULT_LIMITS, max_actions: 500, stale_ms: 5 * 60e3, heartbeat_ms: 30e3, inbox: [], signal: null, may_work: null, answer: null, ...deps };
  const ex = d.executors;
  const NowMs = () => Date.parse(d.now());
  const Iso = (ms) => new Date(ms).toISOString();
  // Why the service cut this Tick short, if it did.
  const Interruption = () => (d.signal?.aborted ? (typeof d.signal.reason === "string" ? d.signal.reason : "stop") : null);
  const lock = AcquireLock(paths.lock, d.identity, { now_ms: NowMs(), stale_ms: d.stale_ms, is_alive: d.is_alive });
  if (!lock.acquired) return { result: lock.busy ? "busy" : "locked", holder: lock.holder };

  const performed = [];
  const inbox_results = [];
  const OWNED = { events: paths.events, ledger: paths.ledger, contract: paths.contract, plan: paths.plan, task: paths.task, baseline: paths.baseline };
  const FrozenDocs = (state) => [
    { name: "contract", file: paths.contract, sha256: state.contract?.sha256 ?? null },
    { name: "plan", file: paths.plan, sha256: state.plan?.sha256 ?? null },
    { name: "task", file: paths.task, sha256: state.task_sha256 },
    // What counts as a new failure is decided against it: a step must not be able to rewrite it.
    { name: "baseline", file: paths.baseline, sha256: state.baseline_sha256 ?? null },
  ];
  // The guard of the executor call in progress in this Tick, if any.
  let guard = null;

  const Own = () => {
    if (!HoldsLock(paths.lock, d.identity)) throw new LostLockError(`lost the lock on ${paths.task_id}`);
  };
  // While a guard is open the append is announced in it, so a crash mid-write cannot pass for tampering, and
  // tampering cannot pass for the driver's write.
  const Append = (batch, events) => {
    Own();
    for (const ev of events) ValidateEvent(ev);
    const Write = (b, e) => AppendEvents(paths.events, b, e, d.now);
    return guard ? GuardAppend(paths.guard, OWNED, guard, batch, events, Write, { now: d.now }) : Write(batch, events);
  };
  // An action's record already in the log means the machine proposed something that is already done: stop, loudly.
  const AppendNew = (batch, events) => {
    const r = Append(batch, events);
    if (r.skipped) throw new StuckError(`${batch} was already recorded: the task did not move`);
    return r;
  };
  const Escalate = (batch, reason, detail) => AppendNew(batch, [{ type: "escalated", source: "driver", reason, ...(detail ? { detail } : {}) }]);
  // Events the driver builds itself can carry a value an executor returned earlier: one the schema refuses stops the
  // task with a reason, instead of failing every Tick on the same proposal.
  const Record = (batch, events, last_seq) => {
    try {
      for (const ev of events) ValidateEvent(ev);
    } catch (e) {
      if (!(e instanceof EventError)) throw e;
      return Escalate(`invalid@${last_seq}`, "executor_invalid", `${events[0]?.type}: ${e.message}`.slice(0, 300));
    }
    return AppendNew(batch, events);
  };
  const WithHeartbeat = async (fn) => {
    const beat = setInterval(() => {
      try {
        HeartbeatLock(paths.lock, d.identity, NowMs());
      } catch {
        // a missed beat is caught by the ownership checks before any write
      }
    }, d.heartbeat_ms);
    beat.unref?.();
    try {
      return await fn();
    } finally {
      clearInterval(beat);
    }
  };

  const Open = (id, action) => {
    Own();
    guard = OpenGuard(paths.guard, OWNED, { id, action, exempt: Exempt_(action) });
  };
  // Once the call's outcome is recorded.
  const Close = () => {
    CloseGuard(paths.guard, guard);
    guard = null;
  };
  // The call threw or the lock is gone: the guard stays open on disk for the next Tick to settle.
  const Leave = (e) => {
    guard = null;
    throw e;
  };
  // A call the service cut short is not recorded, whatever it returned or threw — a process killed for a stop or a
  // cancel fails, and that is not the step's failure: the guard notes why, and the next Tick settles the call as
  // interrupted (Settle). Otherwise, what the call threw.
  const CutShort = (thrown) => {
    const why = Interruption();
    if (!why) return thrown;
    UpdateGuard(paths.guard, guard, { interrupted: why });
    return new InterruptedError(why);
  };
  const Tampered = (what) => `changed while ${what} ran: ${guard.repaired.join(", ")}`;
  // A step recorded as interrupted — cut short, tampering, found without its guard — leaves work nobody checked: it is
  // kept aside and the clone goes back to the last recorded commit, so the next attempt starts clean (spec §4.11).
  // Events to record: the step's end, and an escalation when the clone could not be put back — a clone the driver
  // cannot restore fails the same way on every Tick, so it waits for a human instead.
  const Interrupted = async (a, state, cause) => {
    const ev = { type: "step_interrupted", step: a.step, attempt: a.attempt, cause };
    try {
      await ex.reset_workspace?.({ type: "run_step", step: a.step, attempt: a.attempt, kind: a.kind, state, paths });
      return [ev];
    } catch (e) {
      if (e instanceof LostLockError) throw e;
      return [ev, { type: "escalated", source: "driver", reason: "workspace_unavailable", detail: `putting the clone back after step ${a.step}: ${e?.message ?? e}`.slice(0, 300) }];
    }
  };
  // The tag every process of one call carries in its environment (long-task-isolation.mjs): recovery finds what a
  // call left running by it, even a process the guard never heard of.
  const CallTag = (guard_id) => `${paths.task_id}/${guard_id}`;
  // What a call reports as its process goes into the guard first: a driver that dies right after must still be able to
  // stop it.
  const RecordProc = (proc) => {
    const p = { pid: proc?.pid, pgid: proc?.pgid, start_time: proc?.start_time ?? null };
    if (!Number.isInteger(p.pid) || p.pid < 1 || !Number.isInteger(p.pgid) || p.pgid < 1) throw new EventError(`invalid process ${Show_(proc)}`);
    // Cut short while it started: the runner stops it at once (long-task-step-runner.mjs).
    const why = Interruption();
    if (why) throw new InterruptedError(why);
    Own();
    UpdateGuard(paths.guard, guard, { proc: p });
    return p;
  };

  // Before any code the driver does not control runs: the frozen docs must be the ones that froze. Between calls
  // only the driver writes them, and only while freezing.
  const FrozenChanged = (state, last_seq) => {
    const changed = FrozenDocs(state).filter((f) => f.sha256 && !FrozenDocOk(f.file, f.sha256));
    if (changed.length === 0) return null;
    Own();
    for (const f of changed) RestoreFrozen(f.file, f.sha256, d.now);
    return Escalate(`tampered-before@${last_seq}`, "state_tampered", `changed between calls: ${changed.map((f) => f.name).join(", ")}`);
  };

  const RunStep = async (action, state, last_seq) => {
    const sid = `step:${action.step}:${action.attempt}`;
    const before = FrozenChanged(state, last_seq);
    if (before) return before;
    // The guard opens before the step is recorded as started: an open step always has its guard.
    Open(sid, { type: "run_step", step: action.step, attempt: action.attempt, kind: action.kind });
    AppendNew(`${sid}:start`, [{
      type: "step_started",
      step: action.step,
      kind: action.kind,
      attempt: action.attempt,
      stage: state.stage,
      phase: state.phase,
      round: state.round,
      unit: action.unit ?? null,
    }]);
    let outcome;
    let thrown = null;
    try {
      outcome = await ex.run_step({ ...action, state, paths, call: CallTag(sid), signal: d.signal }, {
        on_process: (proc) => {
          const p = RecordProc(proc);
          Append(`${sid}:proc`, [{ type: "step_process", step: action.step, attempt: action.attempt, ...p }]);
        },
      });
    } catch (e) {
      thrown = e;
    }
    // A driver that lost the lock touches nothing: what changed may be the new holder's own writes.
    if (thrown instanceof LostLockError) Leave(thrown);
    Own();
    GuardCheck(paths.guard, OWNED, guard, { now: d.now });
    if (guard.repaired.length > 0) {
      const r = AppendNew(`${sid}:tampered`, [
        ...(await Interrupted(action, state, "tampered")),
        { type: "escalated", source: "driver", reason: "state_tampered", detail: Tampered(`step ${action.step}`) },
      ]);
      Close();
      return r;
    }
    // The step's process may still be running: the next Tick stops it, checks, and records the step as interrupted —
    // an attempt like any other, so a step executor that keeps throwing runs out of attempts. The guard says it threw.
    thrown = CutShort(thrown);
    if (thrown) {
      if (!(thrown instanceof InterruptedError)) UpdateGuard(paths.guard, guard, { thrown: String(thrown?.message ?? thrown).slice(0, 300) });
      Leave(thrown);
    }
    const r = AppendNew(`${sid}:finish`, [StepFinished_(action.step, action.attempt, outcome)]);
    Close();
    return r;
  };

  // An executor that throws instead of answering runs once more, after whatever it left running is stopped; thrown
  // again, the task escalates (spec §4.10, "其他") — an action that fails the same way on every Tick would otherwise
  // loop forever, and every task ends or waits for a human. A call cut short, or a driver that lost its lock, is not
  // a failure of the action: those leave the guard open as before.
  const RunExecutor = async (action, state, last_seq) => {
    const key = (k) => `${k}@${last_seq}`;
    const fn = ex[action.type];
    if (typeof fn !== "function") throw new Error(`no executor for ${action.type}`);
    const before = FrozenChanged(state, last_seq);
    if (before) return before;
    Open(key(action.type), { type: action.type, ...(action.doc ? { doc: action.doc } : {}) });
    const call = CallTag(key(action.type));
    const StopLeftovers = async () => {
      try {
        await ex.recover({ type: action.type, proc: guard.proc ?? null, call, paths });
      } catch (e) {
        // Something of the call survived TERM and KILL: the next Tick settles the call, as after a crash.
        Leave(e);
      }
    };
    let out;
    let thrown = null;
    for (let tries = 1; ; tries++) {
      thrown = null;
      try {
        out = await fn({ ...action, state, paths, call, signal: d.signal }, { on_process: RecordProc });
      } catch (e) {
        thrown = e;
      }
      if (!thrown || thrown instanceof LostLockError || Interruption() || tries >= EXECUTOR_TRIES) break;
      Own();
      await StopLeftovers();
    }
    if (thrown instanceof LostLockError) Leave(thrown);
    Own();
    GuardCheck(paths.guard, OWNED, guard, { now: d.now });
    if (guard.repaired.length > 0) {
      const r = Escalate(key("tampered"), "state_tampered", Tampered(action.type));
      Close();
      return r;
    }
    // Whatever a call cut short started may still be running: the next Tick stops it, checks, and the action is redone.
    thrown = CutShort(thrown);
    if (thrown instanceof InterruptedError) Leave(thrown);
    let events;
    if (thrown) {
      // What an executor reports it could not do has its reason (ERROR_REASON); what it throws twice is a failure
      // nobody foresaw: executor_failed, the error in the detail. A retry runs the action again.
      await StopLeftovers();
      const detail = `${action.type}: ${thrown?.message ?? thrown}`.slice(0, 300);
      events = action.type === "apply_ruling"
        ? [{ type: "ruling_failed", action: action.ruling.action, error: detail }]
        : [{ type: "escalated", source: "driver", reason: "executor_failed", detail }];
    } else {
      try {
        events = ResultEvents_(action, out ?? {}, state);
        for (const ev of events) ValidateEvent(ev);
      } catch (e) {
        try {
          events = InvalidResult_(action, e);
        } catch (bug) {
          Leave(bug);
        }
      }
    }
    const r = AppendNew(key(action.type), events);
    Close();
    if (action.type === "freeze" || action.type === "prepare") EnsureFrozenBackups(FrozenDocs(Fold(ReadEvents(paths.events))));
    return r;
  };

  // The time no driver held the running task — since the previous driver let go, or since its last heartbeat if it
  // died — is not execution time (spec §4.10). `released.json` says where the next driver starts counting.
  const ReadReleased = () => {
    try {
      if (FileKind(paths.released) === "file") return JSON.parse(readFileSync(paths.released, "utf8")).at;
    } catch {
      // no release recorded: a first Tick, or a driver that died
    }
    return null;
  };
  const released_at = ReadReleased();
  // Set once this Tick has recorded the gap since the last driver (or found none due).
  let gap_recorded = false;
  const GapEvent = (state) => {
    if (state.status !== "running") return null;
    const known = [Date.parse(state.last_event_at), lock.took_over?.heartbeat_at, released_at].filter(Number.isFinite);
    if (known.length === 0) return null;
    const from = Math.max(...known);
    const to = NowMs();
    return to - from >= GAP_MIN_MS ? { type: "service_gap", from: Iso(from), to: Iso(to) } : null;
  };

  // Settles the executor call the last Tick left open — it threw, or its driver died (spec §4.11): first stop what it
  // may have left running (a check made while it still writes proves nothing), then check the owned files, then
  // record how the call ended. The service gap goes first, so the downtime before the outcome is not counted.
  const Settle = async () => {
    const open = ReadGuard(paths.guard);
    if (!open?.open) return;
    Own();
    const a = open.action ?? {};
    const r = await ex.recover({ ...a, proc: open.proc ?? null, call: CallTag(String(open.id)), paths });
    Own();
    guard = open;
    guard.repaired ??= [];
    GuardCheck(paths.guard, OWNED, guard, { now: d.now, after_crash: true });
    const state = Fold(ReadEvents(paths.events));
    const events = [];
    const gap = GapEvent(state);
    if (gap) events.push(gap);
    const step_open = a.type === "run_step" && state.step?.n === a.step && state.step.attempt === a.attempt && state.step.open;
    const tampered = guard.repaired.length > 0;
    if (step_open) {
      if (tampered) events.push(...(await Interrupted(a, state, "tampered")));
      else if (r?.outcome) events.push(StepFinished_(a.step, a.attempt, r.outcome));
      else events.push(...(await Interrupted(a, state, INTERRUPT_CAUSE[open.interrupted] ?? (typeof open.thrown === "string" ? "executor_error" : typeof r?.cause === "string" && r.cause ? r.cause : "driver_restart"))));
    }
    if (tampered) events.push({ type: "escalated", source: "driver", reason: "state_tampered", detail: Tampered(`${a.type ?? "a call"} (unattended)`) });
    if (events.length > 0) Append(`${String(open.id)}:settled`, events);
    gap_recorded = true;
    Close();
  };

  const Perform = async (action, state, last_seq) => {
    const key = (k) => `${k}@${last_seq}`;
    switch (action.type) {
      case "start_stage": return Record(key(`stage-start:${action.stage}`), [{ type: "stage_started", stage: action.stage }], last_seq);
      case "finish_stage": return Record(key(`stage-finish:${action.stage}`), [{ type: "stage_finished", stage: action.stage, decision: action.decision }], last_seq);
      case "escalate": return Escalate(key(`escalate:${action.reason}`), action.reason);
      case "pause": return Record(key("pause"), [{ type: "task_paused", until: action.until, cause: action.cause }], last_seq);
      case "resume": return Record(key("resume"), [{ type: "task_resumed" }], last_seq);
      case "run_step": return RunStep(action, state, last_seq);
      case "recover_step": {
        // Settle closes every step it guarded, so a step still open here lost its guard to someone else. Its process
        // is stopped all the same, and the task waits for a human.
        const sid = `step:${action.step}:${action.attempt}`;
        await ex.recover({ type: "run_step", step: action.step, attempt: action.attempt, kind: action.kind, proc: action.proc ?? null, call: CallTag(sid), paths });
        return AppendNew(`${sid}:unguarded`, [
          ...(await Interrupted(action, state, "tampered")),
          { type: "escalated", source: "driver", reason: "state_tampered", detail: `step ${action.step} was open without its guard` },
        ]);
      }
      case "finish": {
        // The handoff report is the task's last word, not a condition of its end: one that cannot be written is noted
        // on the end it would have described, and the task ends all the same.
        let report_error = null;
        try {
          await ex.finish({ ...action, state, paths });
        } catch (e) {
          if (e instanceof LostLockError) throw e;
          report_error = String(e?.message ?? e).slice(0, 300) || "the report failed";
        }
        return Record("finish", [{ type: "task_finished", status: action.status, ...(report_error ? { report_error } : {}) }], last_seq);
      }
      default:
        return RunExecutor(action, state, last_seq);
    }
  };

  // One request: its answer, and its event appended when it is accepted. Throws only when recording it fails.
  const Request = (req, state) => {
    const bad = RequestProblem(req);
    if (bad) return { id: req?.id ?? null, accepted: false, status: 400, error: bad };
    const Refuse = (status, error) => ({ id: req.id, accepted: false, status, error });
    if (state.status === "new") return Refuse(409, "the task was never created");
    if (TERMINAL_STATUSES.has(state.status)) return Refuse(409, `task is ${state.status}`);
    let ev;
    if (req.type === "cancel") {
      ev = { type: "cancel_requested", by: req.by, reason: req.reason };
    } else {
      const v = ValidateRuling(state, req);
      if (!v.ok) return Refuse(v.status, v.error);
      // The expect pin rides into the event as given (form two, §4.15): form two's own reconciliation reads it
      // back to check that the request it sent is the one that was recorded.
      ev = { type: "ruling", level: v.level, action: req.action, by: req.by, reason: req.reason, ...(req.extra ? { extra: req.extra } : {}), ...(req.expect ? { expect: req.expect } : {}) };
    }
    try {
      ValidateEvent(ev);
    } catch (e) {
      if (e instanceof EventError) return Refuse(400, e.message);
      throw e;
    }
    Append(RequestBatch_(req.id, ev), [ev]);
    return { id: req.id, accepted: true };
  };
  // Each request is answered as soon as it is decided, and leaves the inbox only then: one whose recording failed (the
  // disk, the lock) is still there for whoever answers it next.
  const TakeInbox = (state) => {
    while (d.inbox.length > 0) {
      const res = Request(d.inbox[0], state);
      d.inbox.shift();
      inbox_results.push(res);
      try {
        d.answer?.(res);
      } catch {
        // delivering the answer is the service's business; the request is recorded either way
      }
      if (res.accepted) state = Fold(ReadEvents(paths.events));
    }
  };

  const Run = async () => {
    await WithHeartbeat(Settle);
    let events = ReadEvents(paths.events);
    let state = Fold(events);
    EnsureFrozenBackups(FrozenDocs(state));
    if (!gap_recorded) {
      const gap = GapEvent(state);
      if (gap) AppendNew(`gap@${events.length}`, [gap]);
      gap_recorded = true;
    }
    for (let n = 0; n < d.max_actions; n++) {
      // Cut short: no request is taken and nothing new starts.
      const why = Interruption();
      if (why) return { result: "interrupted", why, state, performed, inbox_results };
      TakeInbox(Fold(ReadEvents(paths.events)));
      events = ReadEvents(paths.events);
      state = Fold(events);
      const action = NextAction(state, d.limits, NowMs());
      if (action.type === "none") return { result: action.why, state, performed, inbox_results };
      if (action.type === "wait") return { result: "wait", until: action.until, state, performed, inbox_results };
      // New work waits for a task slot: the service runs the next Tick once it has one.
      if (WORK_ACTIONS.has(action.type) && d.may_work && !d.may_work()) return { result: "needs_slot", action, state, performed, inbox_results };
      performed.push(action);
      await WithHeartbeat(() => Perform(action, state, events.length));
      Own();
      HeartbeatLock(paths.lock, d.identity, NowMs());
    }
    return { result: "max_actions", state: Fold(ReadEvents(paths.events)), performed, inbox_results };
  };

  let out;
  try {
    out = await Run();
  } catch (e) {
    // Nothing half-done is recorded: the next Tick settles an open guard and decides again from the log.
    out = e instanceof InterruptedError ? { result: "interrupted", why: e.why, performed, inbox_results } : { result: "error", error: e, performed, inbox_results };
  }
  if (!(out.error instanceof LostLockError)) {
    try {
      if (HoldsLock(paths.lock, d.identity)) {
        // Where the next driver starts counting downtime: now, if this Tick recorded the gap since the last driver;
        // otherwise where that gap began, which this Tick could not record before it failed.
        const from = gap_recorded ? NowMs() : Math.max(...[released_at, lock.took_over?.heartbeat_at].filter(Number.isFinite));
        try {
          if (Number.isFinite(from)) writeFileSync(paths.released, JSON.stringify({ at: from }));
        } catch {
          // without it the next Tick falls back to the last event's time
        }
        ReleaseLock(paths.lock, d.identity);
      }
    } catch (e) {
      // The lock stays behind until it is stale; this process then takes it back (long-task-lock.mjs).
      out = { ...out, release_error: e };
    }
  }
  return out;
}
