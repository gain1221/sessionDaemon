// web/server/services/long-task-events.mjs
//
// Task event log (events.jsonl in the state dir). It reuses the review ledger's envelope and writer — seq / batch / i /
// of / ts, batch idempotency, torn-tail repair — so every driver action appends under a deterministic batch key and an
// action redone after a crash appends nothing twice (spec §4.3; plan resolved detail 1). The driver is the only writer.
//
// Every value is checked against its type's schema before it is written, in this one place: the projection trusts the
// log, so a malformed value from an executor must never reach it (one bad decision string would otherwise make every
// later fold throw, cancel included).

import { lstatSync } from "node:fs";
import { AppendBatch, ReadLedger } from "../utils/review-ledger.mjs";
import { STAGES, STEP_KINDS, TERMINAL_STATUSES } from "./long-task-state.mjs";

export class EventError extends Error {}

export const OUTCOME_CLASSES = Object.freeze(new Set(["ok", "temporary", "quota", "env", "step_budget", "output", "unclassified", "infeasible"]));
export const GATE_DECISIONS = Object.freeze(new Set(["PASS", "PASS_WITH_DEFERRALS", "CONTINUE", "RETRY", "ESCALATE", "CANCELLED"]));
export const AC_STATUSES = Object.freeze(new Set(["met", "not_met", "manual"]));

const GATED_STAGES = new Set(["contract", "plan", "review"]);
const HEX64 = /^[0-9a-f]{64}$/;
const Hex64 = (v) => typeof v === "string" && HEX64.test(v);

// Field validators. Opt(v) accepts a missing field; everything else must be present and valid (null only where said).
const Str = (v) => typeof v === "string" && v.length > 0;
const Int1 = (v) => Number.isInteger(v) && v >= 1;
const Bool = (v) => typeof v === "boolean";
const Iso = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const OneOf = (set) => (v) => set.has(v);
const In = (...values) => OneOf(new Set(values));
const OrNull = (f) => (v) => v === null || f(v);
const Opt = (f) => Object.assign((v) => f(v), { optional: true });
const Units = (v) => Array.isArray(v) && v.length > 0 && v.every(Str) && new Set(v).size === v.length;
// A reason, when there is one, is never empty: it becomes the cause of a pause, which must say something.
const Outcome = (v) => typeof v === "object" && v !== null && OUTCOME_CLASSES.has(v.class)
  && (v.reason === undefined || Str(v.reason)) && (v.until === undefined || Iso(v.until));
const Results = (v) => Array.isArray(v) && v.length > 0
  && v.every((r) => typeof r === "object" && r !== null && Str(r.ac) && AC_STATUSES.has(r.status));
const Obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
// A ruling's expect pin (form two, §4.15): the escalation it answers, by identity — source, reason, the time of
// the escalation itself.
const Expect = (v) => Obj(v) && (v.source === "gate" || v.source === "driver") && Str(v.reason) && Iso(v.at);
// What a check or a precheck found: a short list for the next step's prompt, each entry a line.
const Lines = (v) => Array.isArray(v) && v.length <= 50 && v.every((x) => Str(x) && x.length <= 500);
// What a step cost, as its result message reported it (a gateway may report 0).
const Usd = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

export const EVENT_SCHEMA = Object.freeze({
  task_created: { requirement: Str, repo: Str, base_sha: Str, delivery: In("local", "push", "mr"), profile: Str, task_sha256: Opt(Hex64) },
  // The task's clone exists at its base, initialized, and the checks' baseline is recorded (baseline.json, its hash).
  workspace_prepared: { base_sha: Str, baseline_sha256: Hex64 },
  stage_started: { stage: OneOf(new Set(STAGES)) },
  stage_finished: { stage: OneOf(new Set(STAGES)), decision: In("PASS", "PASS_WITH_DEFERRALS", "DONE") },
  step_started: { step: Int1, kind: OneOf(STEP_KINDS), attempt: Int1, stage: Opt(OrNull(OneOf(new Set(STAGES)))), phase: Opt(OrNull(Str)), round: Opt(Int1), unit: Opt(OrNull(Str)) },
  step_process: { step: Int1, attempt: Int1, pid: Int1, pgid: Int1, start_time: OrNull(Str) },
  step_finished: { step: Int1, attempt: Int1, outcome: Outcome, cost_usd: Opt(Usd) },
  step_interrupted: { step: Int1, attempt: Int1, cause: Str },
  precheck_recorded: { stage: In("contract", "plan"), passed: Bool, problems: Opt(Lines) },
  route_decided: { basis: In("plan", "diff"), route: In("quick", "full") },
  checks_recorded: { passed: Bool, signature: Opt(OrNull(Str)), changed: Opt(Bool), failures: Opt(Lines) },
  commit_recorded: { sha: Str, unit: Opt(OrNull(Str)) },
  acceptance_recorded: { round: Int1, results: Results, cost_usd: Opt(Usd) },
  // The acceptance could not be judged (its model judge failed): the outcome goes through the step table (spec §4.10).
  acceptance_failed: { round: Int1, outcome: Outcome, cost_usd: Opt(Usd) },
  gate_decision: { stage: OneOf(GATED_STAGES), round: Int1, decision: OneOf(GATE_DECISIONS), reason: Str, decision_id: Opt(Str) },
  // A gate-level defer / reject: findings were waived or rejected, the stage is still escalated (spec §4.13).
  ruling_applied: { action: In("defer", "reject"), changed: Opt(Array.isArray), ignored: Opt(Array.isArray) },
  // The gate refused or could not apply a gate-level ruling: the stage is still escalated, the human rules again.
  ruling_failed: { action: Str, error: Str },
  fix_recorded: { stage: OneOf(GATED_STAGES), round: Int1 },
  doc_frozen: { doc: In("contract", "plan"), version: Int1, sha256: Hex64, units: Opt(Units) },
  task_paused: { until: Iso, cause: Str },
  task_resumed: {},
  // The driver was not running between these instants: not execution time (spec §4.10).
  service_gap: { from: Iso, to: Iso },
  escalated: { source: In("gate", "driver"), reason: Str, detail: Opt(Str) },
  ruling: { level: In("gate", "driver"), action: Str, by: Str, reason: Str, extra: Opt(Obj), expect: Opt(Expect) },
  cancel_requested: { by: Str, reason: Str },
  // A delivery answered by request number (form two's supplement, §4.15): which request pushed, and the MR it
  // opened when the remote said so.
  delivered: { mode: Str, ref: Opt(Str), request: Opt(Str), mr_url: Opt(Str) },
  task_finished: { status: OneOf(TERMINAL_STATUSES), report_error: Opt(Str) },
});

// Rules across fields. A plan freezes with its units, never without: a frozen plan with none would strand the task
// in the implement stage, where writing the plan again is no longer possible.
const CROSS_CHECKS = {
  service_gap: (ev) => (Date.parse(ev.from) > Date.parse(ev.to) ? "service_gap ends before it starts" : null),
  doc_frozen: (ev) => {
    if (ev.doc === "plan" && ev.units === undefined) return "doc_frozen of the plan needs its units";
    if (ev.doc === "contract" && ev.units !== undefined) return "doc_frozen of the contract has no units";
    return null;
  },
};

export function ValidateEvent(ev) {
  const schema = EVENT_SCHEMA[ev?.type];
  if (!schema) throw new EventError(`unknown event type: ${JSON.stringify(ev?.type)}`);
  for (const [field, valid] of Object.entries(schema)) {
    const v = ev[field];
    if (v === undefined && valid.optional) continue;
    if (v === undefined) throw new EventError(`${ev.type} is missing "${field}"`);
    if (!valid(v)) throw new EventError(`${ev.type}.${field} is invalid: ${JSON.stringify(v)?.slice(0, 120)}`);
  }
  const cross = CROSS_CHECKS[ev.type]?.(ev);
  if (cross) throw new EventError(cross);
  return ev;
}

export function AppendEvents(file, batch, events, now) {
  if (typeof batch !== "string" || batch === "") throw new EventError("batch key required");
  for (const ev of events) ValidateEvent(ev);
  return AppendBatch(file, batch, events, now);
}

// Events without a torn tail; a torn tail is cut on the next append, after being copied aside. Anything but a regular
// file is refused unread: reading a FIFO would block the whole server.
export function ReadEvents(file) {
  let st = null;
  try {
    st = lstatSync(file);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (st && !st.isFile()) throw new EventError(`${file} is not a regular file`);
  return ReadLedger(file).events;
}
