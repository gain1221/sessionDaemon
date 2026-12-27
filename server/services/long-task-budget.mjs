// web/server/services/long-task-budget.mjs
//
// Profiles and the budgets they set (spec §4.10; the values below are the plan's initial ones, pending decision 4).
// Every budget derives from the task's profile, in one place:
//   - step: the CLI's own caps (--max-turns, --max-budget-usd) and the driver's wall clock;
//   - stage: the gate's to enforce (its rule 1) — the driver writes a --config that overrides the gate's defaults
//     (50 / 50 / 75 minutes are too short for a whole stage) and passes the stage's execution time and cost;
//   - task: the machine's caps on execution time, cost and pauses.

import { writeFileSync } from "node:fs";
import { Fold, ActiveMs } from "./long-task-state.mjs";
import { DEFAULT_LIMITS } from "./long-task-machine.mjs";

const MIN = 60e3;

export const PROFILES = Object.freeze({
  default: Object.freeze({
    step: Object.freeze({ wall_min: 60, cost_usd: 10, max_turns: 200 }),
    // Keyed by gate stage (contract → spec, plan → plan, review → code). 90 was too short for the contract stage on a
    // real mid-sized requirement: two doc-review rounds already ran 73 active minutes (!417 eval, 2026-10-30) and the
    // stage clock expired before round 3 could run — the gate escalated budget_exhausted with the loop still healthy.
    stage_wall_min: Object.freeze({ spec: 150, plan: 120, code: 240 }),
    // Dollars are a backstop only: a gateway may report none (spec §4.10). null leaves the gate without a cost cap.
    stage_cost_usd: null,
    // Review rounds per gate stage before escalating (the gate's own default is 2/2/3/1); widened from that after
    // the !413 evals — 2026-10-29 run stopped at round_cap with one blocking finding left after round 2.
    max_rounds: Object.freeze({ spec: 3, plan: 3, code: 3 }),
    task: Object.freeze({ wall_min: 8 * 60, cost_usd: 100 }),
    pauses: Object.freeze({ max_count: 6, max_total_min: 6 * 60 }),
    max_concurrent_tasks: 1,
  }),
});

function IsPlain_(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// Every budget is a positive number, or null where the profile allows none; overrides replace values, never add keys.
function Merge_(base, over, path) {
  if (over === undefined) return base;
  if (IsPlain_(base)) {
    if (!IsPlain_(over)) throw new Error(`${path} must be an object`);
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) {
      if (!(k in base)) throw new Error(`${path}.${k} is not a budget`);
      out[k] = Merge_(base[k], v, `${path}.${k}`);
    }
    // An empty override on a plain object means "no cap of this kind" (a null leaf in a plain object is a value, not a drop).
    return Object.keys(over).length ? out : null;
  }
  if (over === null) return null;
  if (typeof over !== "number" || !Number.isFinite(over) || over <= 0) throw new Error(`${path} must be a positive number`);
  return over;
}

// The profile a task runs with: a named profile, with the task's own overrides (from the start request) on top.
// An override of null on a section (or {} where null is not a legal value) drops that cap entirely.
export function ResolveProfile(name = "default", overrides = {}) {
  const base = PROFILES[name];
  if (!base) throw new Error(`unknown profile: ${JSON.stringify(name)}`);
  const entries = Object.entries(overrides ?? {});
  const p = { ...base };
  for (const [k, v] of entries) {
    if (!(k in base)) throw new Error(`budget.${k} is not a budget`);
    p[k] = v === null ? null : Merge_(base[k], v, `budget.${k}`);
  }
  if (!Number.isInteger(p.max_concurrent_tasks)) throw new Error("budget.max_concurrent_tasks must be a whole number");
  return p;
}

// The caps the decision table enforces.
export function MachineLimits(profile) {
  return {
    ...DEFAULT_LIMITS,
    task_max_active_ms: profile.task.wall_min * MIN,
    task_max_cost_usd: profile.task.cost_usd,
    pause_max_count: profile.pauses.max_count,
    pause_max_total_ms: profile.pauses.max_total_min * MIN,
  };
}

// What a step process is started with.
export function StepLimits(profile) {
  return { wall_ms: profile.step.wall_min * MIN, max_turns: profile.step.max_turns, max_budget_usd: profile.step.cost_usd };
}

// The gate's --config, merged by the gate over its own defaults: the task profile's stage clocks and money; after a
// quick diff route, the code stage gets one round (spec §4.4: "3；quick 1").
export function GateConfig(profile, route = null) {
  return {
    stage_max_wall_min: { ...profile.stage_wall_min },
    ...(profile.stage_cost_usd != null ? { stage_max_cost_usd: profile.stage_cost_usd } : {}),
    ...(profile.max_rounds ? { max_rounds: { ...profile.max_rounds } } : {}),
    ...(route?.diff === "quick" ? { max_rounds: { ...(profile.max_rounds ?? {}), code: 1 } } : {}),
  };
}

export function WriteGateConfig(file, profile) {
  writeFileSync(file, `${JSON.stringify(GateConfig(profile), null, 2)}\n`);
  return file;
}

// What the gate is told a stage has used so far: its execution time (the task clock since the stage started, so
// pauses, waiting for a human and driver downtime do not count) and what its steps cost.
export function StageUsage(events, stage, now_ms) {
  const start = events.findLastIndex((e) => e.type === "stage_started" && e.stage === stage);
  if (start < 0) return { elapsed_min: 0, cost_usd: 0 };
  const at_start = ActiveMs(Fold(events.slice(0, start + 1)), Date.parse(events[start].ts));
  const now = Fold(events);
  const before = Fold(events.slice(0, start + 1)).cost_usd;
  return {
    elapsed_min: Math.round(((ActiveMs(now, now_ms) - at_start) / MIN) * 10) / 10,
    cost_usd: Math.round((now.cost_usd - before) * 100) / 100,
  };
}
