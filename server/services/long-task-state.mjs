// web/server/services/long-task-state.mjs
//
// Pure projection of a task's event log (spec §4.3, §4.4, §4.10). Folding the same events always yields the same
// state, whether from scratch or one event at a time, so the status API and a restarted driver rebuild everything
// from the state dir (reconnect iron law). The driver decides with long-task-machine.mjs on top of this. Events are
// schema-checked before they are written (long-task-events.mjs), so the fold trusts their values.

export const STAGES = Object.freeze(["contract", "plan", "implement", "review", "deliver"]);
export const GATE_STAGE = Object.freeze({ contract: "spec", plan: "plan", review: "code" });
export const TERMINAL_STATUSES = Object.freeze(new Set(["done", "done_with_deferrals", "cancelled"]));
export const STEP_KINDS = Object.freeze(new Set(["contract_write", "plan_write", "doc_review", "doc_fix", "implement", "code_review", "code_fix"]));
export const REVIEW_KINDS = Object.freeze(new Set(["doc_review", "code_review"]));

// Escalations caused by a step failing on its own; a human "retry" reruns that step (spec §4.13).
export const STEP_REASONS = Object.freeze(new Set([
  "infra_unavailable",
  "step_budget_exhausted",
  "step_output_invalid",
  "unclassified_error",
  "env_auth",
  "quota_exhausted",
  "infeasible",
]));

const FIRST_PHASE = { contract: "write", plan: "write", implement: "implement", review: "route_diff", deliver: "deliver" };

// Where a stage goes after a step of this kind succeeds. A fix answering a failed precheck goes straight back to the
// precheck: no gate round was opened, so there is nothing to record a fix against.
function AfterStep_(s, kind) {
  switch (kind) {
    case "contract_write": return "precheck";
    case "plan_write": return "route";
    case "doc_review": return "gate";
    case "code_review": return "gate";
    case "doc_fix": return s.fix_reason === "precheck" ? "precheck" : "record_fix";
    case "implement": return "checks";
    case "code_fix": return "checks";
    default: throw new Error(`unknown step kind: ${kind}`);
  }
}

function Ms_(ts) {
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) throw new Error(`bad event timestamp: ${ts}`);
  return ms;
}

export function InitialState() {
  return {
    status: "new",
    requirement: null,
    profile: null,
    delivery: null,
    task_sha256: null,
    base_sha: null,
    created_at: null,
    prepared: false,
    baseline_sha256: null,
    stage: null,
    phase: null,
    stages: {},
    stage_decision: null,
    round: 1,
    fix_reason: null,
    refix: 0,
    infra_failure_pending: false,
    units: [],
    unit: 0,
    unit_attempts: 0,
    unit_history: [],
    step_n: 0,
    step: null,
    route: { plan: null, diff: null },
    contract: null,
    plan: null,
    commits: [],
    acceptance: null,
    // The acceptance run of this round that could not be judged: { round, outcome, failures } (acceptance_failed).
    acceptance_try: null,
    last_gate: null,
    paused: null,
    pauses: { count: 0, total_ms: 0 },
    active_ms: 0,
    running_since: null,
    // Dollars the steps reported spending; a gateway may report 0, so wall clock stays the main limit (§4.10).
    cost_usd: 0,
    escalation: null,
    pending_ruling: null,
    grants: { task_ms: 0, cost_usd: 0 },
    cancel: false,
    delivered: null,
    // Why the handoff report could not be written, when it could not (task_finished).
    report_error: null,
    last_event_at: null,
    last_progress_at: null,
  };
}

function StopClock_(s, at) {
  if (s.running_since != null) s.active_ms += Math.max(0, at - s.running_since);
  s.running_since = null;
}

function StartClock_(s, at) {
  if (s.running_since == null) s.running_since = at;
}

function FreshFailures_() {
  return { temporary: 0, step_budget: 0, output: 0, unclassified: 0, interrupted: 0 };
}

function Escalate_(s, at, source, reason, detail = null) {
  StopClock_(s, at);
  s.status = "waiting_human";
  s.escalation = { source, reason, at: new Date(at).toISOString(), ...(detail ? { detail } : {}) };
}

// A driver-level ruling restarts what stopped the task, and nothing else (spec §4.13): a step that failed by itself
// runs again with fresh failure counts; a plan without units is written again; failed acceptance is run again; for
// the rest, a retry gives the counters that ran out a fresh start. A grant adds budget; it resets no counter.
function ApplyDriverRuling_(s, ev, reason) {
  if (ev.action === "grant") {
    s.grants.task_ms += Number(ev.extra?.task_ms) || 0;
    s.grants.cost_usd += Number(ev.extra?.cost_usd) || 0;
    return;
  }
  if (STEP_REASONS.has(reason)) {
    if (reason === "quota_exhausted") s.pauses = { count: 0, total_ms: 0 };
    // The acceptance's judge failed on its own: the acceptance runs again, not the step before it.
    if (s.stage === "review" && s.phase === "acceptance" && s.acceptance_try?.outcome) {
      s.acceptance_try.outcome = { class: "ruled_retry" };
      s.acceptance_try.failures = FreshFailures_();
      return;
    }
    // Only a step of this stage: an older stage's step is history.
    if (s.step && !s.step.open && s.step.stage === s.stage) {
      s.step.outcome = { class: "ruled_retry" };
      s.step.failures = FreshFailures_();
    }
    return;
  }
  if (reason === "plan_without_units" && s.stage === "plan") {
    s.phase = "write";
    return;
  }
  if (reason === "acceptance_failed" && s.stage === "review") {
    s.phase = "acceptance";
    return;
  }
  if (ev.action === "retry") {
    s.unit_attempts = 0;
    s.unit_history = [];
    s.refix = 0;
  }
}

// Applies one event; mutates and returns s. Events that do not match the current step are history, not news.
export function ApplyEvent(s, ev) {
  const at = Ms_(ev.ts);
  s.last_event_at = ev.ts;
  // A service gap is the driver's bookkeeping, not progress: the watchdog must still see a task that stopped moving.
  if (ev.type !== "service_gap") s.last_progress_at = ev.ts;
  // A step's records only apply while it is open: closing a closed step again would count its failure twice.
  const OpenStep = () => s.step?.n === ev.step && s.step.attempt === ev.attempt && s.step.open;
  switch (ev.type) {
    case "task_created":
      s.status = "running";
      s.requirement = ev.requirement;
      s.profile = ev.profile;
      s.delivery = ev.delivery;
      s.task_sha256 = ev.task_sha256 ?? null;
      s.base_sha = ev.base_sha;
      s.created_at = ev.ts;
      StartClock_(s, at);
      break;
    case "workspace_prepared":
      s.prepared = true;
      // The clone's own name for the base: the full commit id.
      s.base_sha = ev.base_sha;
      s.baseline_sha256 = ev.baseline_sha256;
      break;
    case "stage_started":
      s.stage = ev.stage;
      s.phase = FIRST_PHASE[ev.stage];
      s.stage_decision = null;
      s.round = 1;
      s.fix_reason = null;
      s.refix = 0;
      s.infra_failure_pending = false;
      s.unit = 0;
      s.unit_attempts = 0;
      s.unit_history = [];
      break;
    case "stage_finished":
      s.stages[ev.stage] = ev.decision;
      s.stage = null;
      s.phase = null;
      break;
    case "step_started":
      s.step_n = Math.max(s.step_n, ev.step);
      if (s.step?.n !== ev.step) {
        s.step = {
          n: ev.step,
          kind: ev.kind,
          attempt: ev.attempt,
          stage: ev.stage ?? s.stage,
          unit: ev.unit ?? null,
          open: true,
          outcome: null,
          proc: null,
          failures: FreshFailures_(),
        };
      } else {
        s.step.attempt = ev.attempt;
        s.step.open = true;
        s.step.outcome = null;
        s.step.proc = null;
      }
      break;
    case "step_process":
      if (OpenStep()) s.step.proc = { pid: ev.pid, pgid: ev.pgid, start_time: ev.start_time };
      break;
    case "step_interrupted":
      if (OpenStep()) {
        s.step.open = false;
        s.step.outcome = { class: "interrupted", reason: ev.cause };
        s.step.failures.interrupted += 1;
      }
      break;
    case "step_finished": {
      if (!OpenStep()) break;
      s.cost_usd += ev.cost_usd ?? 0;
      s.step.open = false;
      s.step.outcome = { ...ev.outcome };
      const cls = ev.outcome.class;
      if (cls === "ok") {
        s.phase = AfterStep_(s, s.step.kind);
      } else if (cls === "output" && REVIEW_KINDS.has(s.step.kind)) {
        // A review without a usable result still goes to the gate, as an infrastructure failure (spec §4.7).
        s.step.outcome.routed = true;
        s.infra_failure_pending = true;
        s.phase = "gate";
      } else if (cls in s.step.failures) {
        s.step.failures[cls] += 1;
      }
      break;
    }
    case "precheck_recorded":
      if (ev.passed) {
        // A quick plan skips its review, not its precheck (spec §4.4): what passed the precheck freezes.
        s.phase = s.stage === "plan" && s.route.plan === "quick" ? "freeze" : "review";
      } else {
        s.refix += 1;
        s.fix_reason = "precheck";
        s.phase = "fix";
      }
      break;
    case "route_decided":
      s.route[ev.basis] = ev.route;
      if (ev.basis === "plan") s.phase = "precheck";
      else s.phase = "acceptance";
      break;
    case "checks_recorded":
      if (s.stage === "implement") {
        if (ev.passed) {
          s.phase = "commit";
        } else {
          s.unit_attempts += 1;
          s.unit_history.push({ signature: ev.signature ?? null, changed: ev.changed !== false });
          s.phase = "implement";
        }
      } else if (ev.passed) {
        s.phase = "commit";
      } else {
        s.refix += 1;
        s.phase = "fix";
      }
      break;
    case "commit_recorded":
      s.commits.push(ev.sha);
      if (s.stage === "implement") {
        s.unit += 1;
        s.unit_attempts = 0;
        s.unit_history = [];
        s.phase = s.unit >= s.units.length ? "done" : "implement";
      } else {
        s.phase = "record_fix";
      }
      break;
    case "fix_recorded":
      s.round = ev.round + 1;
      s.refix = 0;
      s.fix_reason = null;
      s.phase = s.stage === "review" ? "acceptance" : "precheck";
      break;
    case "acceptance_recorded":
      s.cost_usd += ev.cost_usd ?? 0;
      s.acceptance = { round: ev.round, results: ev.results };
      s.acceptance_try = null;
      // Run again after the gate passed the stage (a retry of acceptance_failed): the gate has nothing left to judge,
      // and delivery waits only on the acceptance itself.
      s.phase = s.stage_decision ? "done" : "review";
      break;
    case "acceptance_failed": {
      // Judged like a step's attempt (spec §4.10): counted by class, and the machine decides — run it again, pause,
      // escalate. The phase stays at the acceptance.
      s.cost_usd += ev.cost_usd ?? 0;
      const t = s.acceptance_try?.round === ev.round ? s.acceptance_try : { round: ev.round, failures: FreshFailures_(), outcome: null };
      if (ev.outcome.class in t.failures) t.failures[ev.outcome.class] += 1;
      t.outcome = ev.outcome;
      s.acceptance_try = t;
      break;
    }
    case "gate_decision":
      s.last_gate = { stage: ev.stage, round: ev.round, decision: ev.decision, reason: ev.reason, decision_id: ev.decision_id ?? null, at: ev.ts };
      s.infra_failure_pending = false;
      s.pending_ruling = null;
      switch (ev.decision) {
        case "PASS":
        case "PASS_WITH_DEFERRALS":
          s.stage_decision = ev.decision;
          s.phase = s.stage === "review" ? "done" : "freeze";
          break;
        case "CONTINUE":
          s.fix_reason = "gate";
          s.refix = 0;
          s.phase = "fix";
          break;
        case "RETRY":
          s.phase = "review";
          break;
        case "ESCALATE":
          Escalate_(s, at, "gate", ev.reason);
          break;
        case "CANCELLED":
          s.cancel = true;
          break;
      }
      break;
    case "ruling_applied":
      // The gate waived or rejected findings, but the stage is still escalated: back to waiting for a decision.
      s.pending_ruling = null;
      Escalate_(s, at, "gate", s.last_gate?.reason ?? "escalated");
      break;
    case "ruling_failed":
      // The gate refused the ruling or could not apply it: drop it and wait for the human to rule again, at the same
      // level, with the gate's answer in view.
      s.pending_ruling = null;
      Escalate_(s, at, "gate", s.last_gate?.reason ?? "escalated", `ruling ${ev.action} failed: ${ev.error}`);
      break;
    case "doc_frozen":
      if (ev.doc === "contract") {
        s.contract = { version: ev.version, sha256: ev.sha256 };
      } else {
        s.plan = { version: ev.version, sha256: ev.sha256, units: ev.units ?? [] };
        s.units = s.plan.units;
      }
      s.phase = "done";
      break;
    case "task_paused":
      StopClock_(s, at);
      s.status = "paused";
      s.paused = { until: ev.until, cause: ev.cause, since: at };
      s.pauses.count += 1;
      break;
    case "task_resumed":
      // Charged up to the planned end of the pause: resuming late (the driver was down) is not the quota's doing.
      if (s.paused) s.pauses.total_ms += Math.max(0, Math.min(at, Ms_(s.paused.until)) - s.paused.since);
      s.paused = null;
      s.status = "running";
      StartClock_(s, at);
      // The step that hit the quota runs again; waiting out a quota is not a failed attempt. So does the acceptance.
      if (s.step && !s.step.open && s.step.outcome?.class === "quota") s.step.outcome = { class: "resumed" };
      if (s.acceptance_try?.outcome?.class === "quota") s.acceptance_try.outcome = { class: "resumed" };
      break;
    case "service_gap":
      if (s.running_since != null) {
        StopClock_(s, Math.max(s.running_since, Ms_(ev.from)));
        StartClock_(s, Ms_(ev.to));
      }
      break;
    case "escalated":
      Escalate_(s, at, ev.source, ev.reason, ev.detail ?? null);
      break;
    case "ruling": {
      if (ev.level === "driver" && ev.action === "cancel") {
        s.cancel = true;
        break;
      }
      const reason = s.escalation?.reason ?? null;
      s.status = "running";
      s.escalation = null;
      StartClock_(s, at);
      if (ev.level === "gate") {
        // Applied through the gate's own human command; the gate's answer arrives as a gate_decision.
        s.pending_ruling = { action: ev.action, by: ev.by, reason: ev.reason, extra: ev.extra ?? null, at: ev.ts };
      } else {
        ApplyDriverRuling_(s, ev, reason);
      }
      break;
    }
    case "cancel_requested":
      s.cancel = true;
      break;
    case "delivered":
      s.delivered = { mode: ev.mode, ref: ev.ref ?? null };
      s.phase = "done";
      break;
    case "task_finished":
      StopClock_(s, at);
      s.status = ev.status;
      s.stage = null;
      s.phase = null;
      s.report_error = ev.report_error ?? null;
      break;
    default:
      throw new Error(`unknown event type: ${ev.type}`);
  }
  return s;
}

export function Fold(events) {
  const s = InitialState();
  for (const ev of events) ApplyEvent(s, ev);
  return s;
}

// Execution time only: paused, waiting for a human and driver downtime do not count (spec §4.10).
export function ActiveMs(s, now_ms) {
  return s.active_ms + (s.running_since != null ? Math.max(0, now_ms - s.running_since) : 0);
}

// Derived, never stored (spec §4.4): a stored flag could be missed or go stale; event time plus the clock cannot.
export function IsStalled(s, now_ms, limit_ms) {
  return s.status === "waiting_human" && s.escalation != null && now_ms - Ms_(s.escalation.at) > limit_ms;
}

// Running but without progress too long: the lock heartbeat only proves the process is alive, not that the task
// moves (§4.3). Service gaps do not count as progress, so a driver that fails every Tick still shows up here.
export function IsStale(s, now_ms, limit_ms) {
  return s.status === "running" && s.last_progress_at != null && now_ms - Ms_(s.last_progress_at) > limit_ms;
}
