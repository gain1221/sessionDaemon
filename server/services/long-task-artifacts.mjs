// web/server/services/long-task-artifacts.mjs
//
// Where a task's work lives, derived from its event log alone (a pure function of the events, so a restarted driver
// finds the same thing): which step wrote the current draft of a document, which review a gate call judges, which fix
// it records, what HEAD the gate saw in a round. A step keeps its files in its attempt directory (AttemptDir); any
// other executor call has an action directory named by what it acts on, so a call redone after a crash finds the
// inputs it archived the first time (spec §4.7).

import { existsSync } from "node:fs";
import { join } from "node:path";
import { AttemptDir } from "./long-task-paths.mjs";

export const STEP_FILES = Object.freeze({
  system: "system.md",
  prompt: "prompt.md",
  stream: "stream.jsonl",
  // What the executor saw when the process ended: { outcome, cost_usd? } (long-task-recovery.mjs ReadAttemptResult).
  result: "result.json",
  // A write or fix step's document, copied out of the scratch HOME and checked.
  doc: "doc.md",
  // The draft a document review read.
  reviewed: "reviewed.md",
  // A review step's result in a format the gate reads (normalized, or ce-findings).
  review: "review.json",
  // A fix step's dispositions, in the gate's record-fix format.
  fix: "fix.json",
});

export const WRITE_KIND = Object.freeze({ contract: "contract_write", plan: "plan_write" });
export const DOC_OF_STAGE = Object.freeze({ contract: "contract", plan: "plan" });

export function StepDir(paths, step) {
  return AttemptDir(paths, step.n, step.kind, step.attempt);
}

export function StepFile(paths, step, name) {
  if (!Object.hasOwn(STEP_FILES, name)) throw new Error(`no step file ${name}`);
  return join(StepDir(paths, step), STEP_FILES[name]);
}

export function ActionDir(paths, name) {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error(`invalid action dir name: ${name}`);
  return join(paths.steps, "actions", name);
}

// Every step attempt the log knows, in order: { n, kind, attempt, stage, round, unit, outcome } — outcome null while
// the attempt is open, { class: "interrupted" } once it was.
export function StepAttempts(events) {
  const out = [];
  const open = new Map();
  for (const e of events) {
    if (e.type === "step_started") {
      const a = { n: e.step, kind: e.kind, attempt: e.attempt, stage: e.stage ?? null, round: e.round ?? null, unit: e.unit ?? null, outcome: null };
      out.push(a);
      open.set(`${e.step}/${e.attempt}`, a);
    } else if (e.type === "step_finished" || e.type === "step_interrupted") {
      const a = open.get(`${e.step}/${e.attempt}`);
      if (a && !a.outcome) a.outcome = e.type === "step_finished" ? e.outcome : { class: "interrupted", reason: e.cause };
    }
  }
  return out;
}

const Ok_ = (a) => a.outcome?.class === "ok";

// The current draft of a stage's document: what the last successful write or fix step of the stage left.
export function CurrentDraft(events, stage) {
  return StepAttempts(events).filter((a) => a.stage === stage && (a.kind === WRITE_KIND[stage] || a.kind === "doc_fix") && Ok_(a)).at(-1) ?? null;
}

// The file holding the current draft — what the next fix step or review works on. A document review that applied the
// skill's mechanical fixes leaves its own version (doc.md in its attempt directory), which then is the draft; a review
// that applied none leaves none.
export function CurrentDraftFile(paths, events, stage, exists = existsSync) {
  const candidates = StepAttempts(events).filter((a) => a.stage === stage && (a.kind === WRITE_KIND[stage] || a.kind === "doc_fix" || a.kind === "doc_review") && Ok_(a));
  for (const a of candidates.reverse()) {
    const file = StepFile(paths, a, "doc");
    if (exists(file)) return file;
  }
  return null;
}

// The draft that freezes: the one the gate judged — the copy the stage's last finished document review read
// (reviewed.md), which passed the precheck before that review. Never that review's own edits: nobody judged those. A
// stage that skipped its review (a quick plan) has the last written or fixed draft, the one its precheck passed.
export function JudgedDraftFile(paths, events, stage, exists = existsSync) {
  const review = StepAttempts(events).filter((a) => a.stage === stage && a.kind === "doc_review" && a.outcome && a.outcome.class !== "interrupted").at(-1);
  const draft = review ? null : CurrentDraft(events, stage);
  const file = review ? StepFile(paths, review, "reviewed") : draft ? StepFile(paths, draft, "doc") : null;
  return file && exists(file) ? file : null;
}

// The review a gate call judges: the last finished review step of the stage and round. Its outcome may be a failure:
// the gate then hears of an infrastructure failure (spec §4.7).
export function LastReview(events, stage, round) {
  return StepAttempts(events).filter((a) => a.stage === stage && a.round === round && (a.kind === "doc_review" || a.kind === "code_review") && a.outcome && a.outcome.class !== "interrupted").at(-1) ?? null;
}

// The successful review of an earlier round: what --old-doc compares against.
export function ReviewOfRound(events, stage, round) {
  return StepAttempts(events).filter((a) => a.stage === stage && a.round === round && (a.kind === "doc_review" || a.kind === "code_review") && Ok_(a)).at(-1) ?? null;
}

// The fix a record-fix call records: the last successful fix step of the stage and round.
export function LastFix(events, stage, round) {
  return StepAttempts(events).filter((a) => a.stage === stage && a.round === round && (a.kind === "doc_fix" || a.kind === "code_fix") && Ok_(a)).at(-1) ?? null;
}

// The commit HEAD was at when the gate decided a round of a stage: where the next round's diff starts. Falls back to
// the base when the driver had committed nothing yet.
export function HeadAtGate(events, stage, round, base_sha) {
  let head = base_sha;
  for (const e of events) {
    if (e.type === "commit_recorded") head = e.sha;
    if (e.type === "gate_decision" && e.stage === stage && e.round === round) return head;
  }
  return null;
}

// The last commit the driver recorded, or the base.
export function LastCommit(events, base_sha) {
  let head = base_sha;
  for (const e of events) if (e.type === "commit_recorded") head = e.sha;
  return head;
}
