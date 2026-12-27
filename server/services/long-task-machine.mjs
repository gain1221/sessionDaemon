// web/server/services/long-task-machine.mjs
//
// The driver's decision table (spec §4.4, §4.10): given the folded state, what to do next. Pure — the clock comes in
// as an argument — so every transition and every cap is table-tested. Stage budgets are the gate's (rule 1); this
// table owns step retries, unit attempts, refixes, pauses and the task-level budget.

import { STAGES, GATE_STAGE, TERMINAL_STATUSES, ActiveMs } from "./long-task-state.mjs";

// Initial values pending design §7 decision 4; M2's profiles override them.
export const DEFAULT_LIMITS = Object.freeze({
  retries: Object.freeze({ temporary: 3, step_budget: 1, output: 1, unclassified: 1, interrupted: 3 }),
  // A step reruns after its budget ran out to finish what it started: it hears how it ended, and a code step finds its
  // work where it left it (spec §4.10). A review hears nothing — its prompt is the review skill's — so a rerun redoes
  // the same work at the same cost and stops where the first did: it escalates at once (a contract review spent its
  // $10 and was rerun, s53 evaluation 2026-10-28).
  retries_by_kind: Object.freeze({
    doc_review: Object.freeze({ step_budget: 0 }),
    code_review: Object.freeze({ step_budget: 0 }),
  }),
  unit_attempts: 3,
  refix: 2,
  pause_max_count: 6,
  pause_max_total_ms: 6 * 3600e3,
  quota_backoff_ms: 30 * 60e3,
  quota_min_wait_ms: 60e3,
  task_max_active_ms: 8 * 3600e3,
  // A backstop only: a gateway may report no cost at all (spec §4.10).
  task_max_cost_usd: 100,
});

const STEP_FAILURE_ESCALATION = {
  temporary: "infra_unavailable",
  interrupted: "infra_unavailable",
  step_budget: "step_budget_exhausted",
  output: "step_output_invalid",
  unclassified: "unclassified_error",
};

const GATE_ACTIONS = new Set(["continue", "pass", "defer", "reject", "cancel"]);
const DRIVER_ACTIONS = new Set(["retry", "grant", "cancel"]);

// Actions that start new work. The task budget is checked before these only, so a task that ran out of budget still
// records what already happened and still finishes a delivery it completed (spec §4.10). They are also what takes one
// of the instance's task slots (long-task-service.mjs): the rest is bookkeeping, done at once.
export const WORK_ACTIONS = Object.freeze(new Set(["prepare", "run_step", "precheck", "route", "checks", "commit", "acceptance", "gate_decide", "gate_record_fix", "freeze", "deliver"]));
const WORK = WORK_ACTIONS;

function Escalate_(reason) {
  return { type: "escalate", source: "driver", reason };
}

// Two consecutive failed attempts where the last changed nothing, or both failed the same way (spec §4.4).
function NoProgress_(history) {
  if (history.length < 2) return false;
  const [a, b] = history.slice(-2);
  return !b.changed || (a.signature != null && a.signature === b.signature);
}

// Every automated criterion met: no results, or anything but met / manual, blocks delivery (spec §4.6).
function AcceptanceOk_(s) {
  const results = s.acceptance?.results ?? [];
  return results.length > 0 && results.every((r) => r.status === "met" || r.status === "manual");
}

// A pause is bounded twice: by the count and by the time left in the pause budget, whatever the quota error claims.
function Pause_(s, o, L, now_ms) {
  const left_ms = L.pause_max_total_ms - s.pauses.total_ms;
  if (s.pauses.count >= L.pause_max_count || left_ms <= 0) return Escalate_("quota_exhausted");
  const claimed = Date.parse(o.until ?? "");
  const want = Number.isNaN(claimed) ? now_ms + L.quota_backoff_ms : claimed;
  const until = Math.min(Math.max(want, now_ms + L.quota_min_wait_ms), now_ms + left_ms);
  return { type: "pause", until: new Date(until).toISOString(), cause: o.reason || "quota" };
}

// What to do about a failed run — a step's attempt, or the acceptance whose judge failed — by spec §4.10's table: run
// it again (`rerun`), pause for the quota, or escalate. `failures` counts this failure too: cap retries means cap + 1
// runs in total. `retries`: the caps for this run (a step's kind may lower them).
function AfterFailure_(s, o, failures, rerun, L, now_ms, retries = L.retries) {
  switch (o.class) {
    case "resumed":
    case "ruled_retry":
      return rerun;
    case "quota":
      return Pause_(s, o, L, now_ms);
    case "env":
      return Escalate_("env_auth");
    case "infeasible":
      return Escalate_("infeasible");
    default: {
      const cap = retries[o.class];
      if (cap === undefined) return Escalate_("unclassified_error");
      return failures[o.class] <= cap ? rerun : Escalate_(STEP_FAILURE_ESCALATION[o.class]);
    }
  }
}

// What to do about the last step's failure, or null when the step succeeded or its failure was routed elsewhere.
function StepFailure_(s, L, now_ms) {
  const step = s.step;
  const o = step?.outcome;
  if (!o || o.class === "ok" || o.routed) return null;
  const retries = { ...L.retries, ...(L.retries_by_kind?.[step.kind] ?? {}) };
  return AfterFailure_(s, o, step.failures, { type: "run_step", step: step.n, attempt: step.attempt + 1, kind: step.kind, unit: step.unit, rerun_of: o.class }, L, now_ms, retries);
}

// The acceptance of this round, again or after its last failure.
function Acceptance_(s, L, now_ms) {
  const run = { type: "acceptance", round: s.round };
  const t = s.acceptance_try;
  return t?.outcome && t.round === s.round ? AfterFailure_(s, t.outcome, t.failures, run, L, now_ms) : run;
}

function PhaseAction_(s, L, now_ms) {
  const st = s.stage;
  const NewStep = (kind, extra = {}) => ({ type: "run_step", step: s.step_n + 1, attempt: 1, kind, ...extra });
  const Gate = () => ({ type: "gate_decide", stage: st, gate_stage: GATE_STAGE[st], round: s.round, infra_failure: s.infra_failure_pending });
  const RecordFix = () => ({ type: "gate_record_fix", stage: st, gate_stage: GATE_STAGE[st], round: s.round });
  switch (st) {
    case "contract":
    case "plan":
      switch (s.phase) {
        case "write": return NewStep(st === "contract" ? "contract_write" : "plan_write");
        case "route": return { type: "route", basis: "plan" };
        case "precheck": return { type: "precheck", stage: st, round: s.round };
        case "review": return NewStep("doc_review", { round: s.round });
        case "gate": return Gate();
        case "fix":
          if (s.refix > L.refix) return Escalate_("checks_failing");
          return NewStep("doc_fix", { round: s.round, fix_reason: s.fix_reason });
        case "record_fix": return RecordFix();
        case "freeze": return { type: "freeze", doc: st };
        case "done": return { type: "finish_stage", stage: st, decision: s.stage_decision ?? "PASS" };
        default: return null;
      }
    case "implement":
      switch (s.phase) {
        case "implement":
          // Unreachable through the driver: the event schema refuses a plan frozen without units. Kept as a guard.
          if (s.units.length === 0) return Escalate_("plan_without_units");
          if (s.unit_attempts >= L.unit_attempts) return Escalate_("checks_failing");
          if (NoProgress_(s.unit_history)) return Escalate_("unit_no_progress");
          return NewStep("implement", { unit: s.units[s.unit] });
        case "checks": return { type: "checks", stage: st, unit: s.units[s.unit] };
        case "commit": return { type: "commit", stage: st, unit: s.units[s.unit] };
        case "done": return { type: "finish_stage", stage: st, decision: "DONE" };
        default: return null;
      }
    case "review":
      switch (s.phase) {
        case "route_diff": return { type: "route", basis: "diff" };
        case "acceptance": return Acceptance_(s, L, now_ms);
        case "review": return NewStep("code_review", { round: s.round });
        case "gate": return Gate();
        case "fix":
          if (s.refix > L.refix) return Escalate_("checks_failing");
          return NewStep("code_fix", { round: s.round });
        case "checks": return { type: "checks", stage: st };
        case "commit": return { type: "commit", stage: st };
        case "record_fix": return RecordFix();
        case "done":
          // Automated acceptance is a hard condition for delivery, whatever the gate said (spec §4.6).
          if (!AcceptanceOk_(s)) return Escalate_("acceptance_failed");
          return { type: "finish_stage", stage: st, decision: s.stage_decision ?? "PASS" };
        default: return null;
      }
    case "deliver":
      if (s.phase === "deliver") return { type: "deliver", mode: s.delivery };
      if (s.phase === "done") return { type: "finish_stage", stage: st, decision: "DONE" };
      return null;
    default:
      return null;
  }
}

export function NextAction(s, limits = DEFAULT_LIMITS, now_ms = Date.now()) {
  if (TERMINAL_STATUSES.has(s.status)) return { type: "none", why: "terminal" };
  if (s.status === "new") return { type: "none", why: "not_created" };
  // Started but neither finished nor interrupted: the process may still be alive, so recovery goes first (§4.11) —
  // before a cancel, an escalation or a pause could leave it running unseen.
  if (s.step?.open) return { type: "recover_step", step: s.step.n, attempt: s.step.attempt, kind: s.step.kind, proc: s.step.proc };
  if (s.cancel) return { type: "finish", status: "cancelled" };
  if (s.status === "waiting_human") return { type: "none", why: "waiting_human" };
  if (s.status === "paused") {
    return now_ms < Date.parse(s.paused.until) ? { type: "wait", until: s.paused.until } : { type: "resume" };
  }
  if (s.pending_ruling) return { type: "apply_ruling", stage: s.stage, gate_stage: GATE_STAGE[s.stage] ?? null, ruling: s.pending_ruling };
  let action;
  if (s.stage === null && !s.prepared) {
    // The clone, its init and the checks' baseline, before the first stage: every step works in the clone.
    action = { type: "prepare" };
  } else if (s.stage === null) {
    const next = STAGES.find((st) => !(st in s.stages));
    if (!next) return { type: "finish", status: Object.values(s.stages).includes("PASS_WITH_DEFERRALS") ? "done_with_deferrals" : "done" };
    action = { type: "start_stage", stage: next };
  } else {
    action = StepFailure_(s, limits, now_ms) ?? PhaseAction_(s, limits, now_ms);
    if (!action) throw new Error(`no action for stage ${s.stage} phase ${s.phase}`);
  }
  if (WORK.has(action.type) && OverBudget_(s, limits, now_ms)) return Escalate_("task_budget_exhausted");
  return action;
}

function OverBudget_(s, limits, now_ms) {
  return ActiveMs(s, now_ms) > limits.task_max_active_ms + s.grants.task_ms
    || s.cost_usd > (limits.task_max_cost_usd ?? Infinity) + s.grants.cost_usd;
}

const Positive_ = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

// A ruling is only accepted while the task waits for one, only with an action of the escalation's own level, and
// only with the arguments that action needs (spec §4.13).
export function ValidateRuling(s, ruling) {
  if (s.status !== "waiting_human") return { ok: false, status: 409, error: `task is ${s.status}, not waiting_human` };
  const level = s.escalation?.source === "gate" ? "gate" : "driver";
  const allowed = level === "gate" ? GATE_ACTIONS : DRIVER_ACTIONS;
  if (!allowed.has(ruling.action)) {
    return { ok: false, status: 400, error: `${ruling.action} does not answer a ${level} escalation (${[...allowed].join(", ")})` };
  }
  if (ruling.action === "grant") {
    // A grant adds budget and changes nothing else: it answers only an escalation for want of budget.
    if (s.escalation?.reason !== "task_budget_exhausted") {
      return { ok: false, status: 400, error: `grant answers task_budget_exhausted only; this escalation is ${s.escalation?.reason} (retry or cancel)` };
    }
    const { task_ms, cost_usd } = ruling.extra ?? {};
    const given = [task_ms, cost_usd].filter((v) => v !== undefined);
    if (given.length === 0 || !given.every(Positive_)) {
      return { ok: false, status: 400, error: "grant needs extra.task_ms (milliseconds) or extra.cost_usd (dollars), each a positive number" };
    }
  }
  if (ruling.action === "defer" || ruling.action === "reject") {
    const ids = ruling.extra?.ids;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string" && id !== "")) {
      return { ok: false, status: 400, error: `${ruling.action} needs extra.ids, the findings it applies to` };
    }
  }
  // An expect pin names the escalation this ruling answers (form two, §4.15): form one refuses a stale one itself,
  // not just on the caller's say-so. The identity is source + reason + the escalation's own time (form-two §3).
  if (ruling.expect !== undefined) {
    const e = ruling.expect;
    const iso = (x) => new Date(Date.parse(x)).toISOString();
    const cur = s.escalation;
    const same = cur != null && e.source === cur.source && e.reason === cur.reason && iso(e.at) === iso(cur.at);
    if (!same) {
      return {
        ok: false,
        status: 400,
        error: `expect does not match the escalation the task is waiting on (${cur ? `${cur.source}: ${cur.reason}` : "none"})`,
      };
    }
  }
  return { ok: true, level };
}
