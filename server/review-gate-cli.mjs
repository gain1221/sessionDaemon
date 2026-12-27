// web/server/review-gate-cli.mjs — review convergence gate CLI; the only writer of the review ledger.

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  AppendBatch,
  ApplyEvent,
  ExpectedRound,
  ExportSnapshot,
  ImportSnapshot,
  LastHumanSeq,
  LedgerCorruptError,
  NextFindingId,
  Project,
  ReadLedger,
  Sha256,
  StageDecisions,
  StageFindings,
  StageGrants,
  SyncLedger,
  TERMINAL_STATUSES,
} from "./utils/review-ledger.mjs";
import { ClassifyFinding } from "./utils/review-critic.mjs";
import { AnchorsOverlap, DedupSameRound } from "./utils/review-identity.mjs";
import { ChangedCodeRegions, ChangedSections, InChangedRegions, MapCodeAnchor, ParseUnifiedDiff } from "./utils/review-regions.mjs";
import { Decide, IsActive, MergeGateConfig } from "./utils/review-gate.mjs";
import {
  ImportAcceptance,
  ImportCeFindings,
  ImportError,
  ImportFixResult,
  ImportNormalized,
  ImportPlanReview,
} from "./utils/review-import.mjs";
import { BuildContext, BuildDecisionPrimer, BuildEscalation, RenderContextMarkdown } from "./utils/review-context.mjs";
import { LedgerMetrics, StageMetrics } from "./utils/review-metrics.mjs";
import { RouteDiff, RoutePlan } from "./utils/review-route.mjs";
import { PrecheckPlan } from "./utils/review-precheck.mjs";

const STAGES = new Set(["spec", "plan", "code", "arch"]);
const FORMATS = new Set(["plan-review", "ce-findings", "normalized"]);
const HUMAN_ACTIONS = new Set(["continue", "pass", "cancel", "defer", "reject"]);
const STAGE_ENDED = new Set(["PASS", "PASS_WITH_DEFERRALS", "CANCELLED"]);
const EXIT = { OK: 0, FAIL: 1, USAGE: 2, CORRUPT: 3, INPUT: 4 };
const FLAG_OPTIONS = new Set(["require-trace"]);

const USAGE = `usage:
  review-gate-cli decide --ledger FILE --stage spec|plan|code|arch --round N --review FILE
      [--format plan-review|ce-findings|normalized] [--extra-review FILE] [--mr-diff FILE] [--round-diff FILE]
      [--old-doc FILE --new-doc FILE] [--config FILE] [--elapsed-min N] [--cost-usd N] [--score N]
      [--best-ref REF] [--review-id ID] [--require-trace] [--acceptance FILE]
  review-gate-cli record-fix --ledger FILE --stage S --round N --fix FILE [--round-diff FILE]
  review-gate-cli human --ledger FILE --stage S --action continue|pass|cancel|defer|reject --by NAME --reason TEXT
      [--ids ID,ID] [--until YYYY-MM-DD] [--extra-rounds N] [--extra-min N] [--extra-cost-usd N]
      --until (defer / pass only) records the waiver's last day (UTC); it does not end the waiver (spec §4.7)
  review-gate-cli context --ledger FILE --stage S [--window N] [--max-items N] [--as json|md|primer] [--config FILE]
  review-gate-cli metrics --ledger FILE [--stage S] [--config FILE]
  review-gate-cli route (--diff FILE | --plan FILE) [--config FILE]
  review-gate-cli precheck --plan FILE [--stage plan|spec] [--repo DIR] [--config FILE]
  review-gate-cli replay --ledger FILE [--stage S]
  review-gate-cli snapshot-export --ledger FILE
  review-gate-cli snapshot-import --ledger FILE --snapshot FILE`;

export class UsageError extends Error {}
export class InputError extends Error {}

export function ParseArgs_(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) throw new UsageError(`unexpected argument: ${a}`);
    const key = a.slice(2);
    if (FLAG_OPTIONS.has(key)) {
      opts[key] = true;
      continue;
    }
    const v = rest[i + 1];
    if (v === undefined || v.startsWith("--")) throw new UsageError(`missing value for --${key}`);
    opts[key] = v;
    i++;
  }
  return { command, opts };
}

function Need_(opts, key) {
  if (opts[key] == null) throw new UsageError(`--${key} is required`);
  return opts[key];
}

function Num_(v, key) {
  if (v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UsageError(`--${key} must be a number`);
  return n;
}

function Count_(v, key, { min = 0 } = {}) {
  const n = Num_(v, key);
  if (n != null && (!Number.isInteger(n) || n < min)) throw new UsageError(`--${key} must be an integer >= ${min}`);
  return n;
}

function Stage_(opts) {
  const stage = Need_(opts, "stage");
  if (!STAGES.has(stage)) throw new UsageError(`--stage must be one of ${[...STAGES].join("|")}`);
  return stage;
}

function Round_(opts) {
  const round = Num_(Need_(opts, "round"), "round");
  if (!Number.isInteger(round) || round < 1) throw new UsageError("--round must be a positive integer");
  return round;
}

// Waiver dates are UTC calendar days, so a ledger restored on another machine (snapshot-import) reads the same.
function Today_(deps) {
  return deps.now().slice(0, 10);
}

// "2026-02-31" has the right shape but is no day. Recorded dates must be real ones: a later version may act on them.
function IsDate_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

// Writing cut off the ledger's unfinished last write; it was never acted on, but the file changed, so say so and where
// the file as it was is kept (damage that only looks like a cut write would otherwise disappear without a word).
function RepairWarnings_(res) {
  return res.repaired_torn_tail ? [`ledger: dropped an unfinished last write; the file as it was is kept at ${res.torn_backup}`] : [];
}

function ParseJson_(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new ImportError(`${label}: invalid JSON`);
  }
}

function Config_(opts, deps) {
  return MergeGateConfig(opts.config ? ParseJson_(deps.read(opts.config), "config") : {});
}

function ImportReview_(format, json) {
  if (format === "plan-review") return ImportPlanReview(json);
  if (format === "ce-findings") return ImportCeFindings(json);
  return ImportNormalized(json);
}

function StripFinding_(f) {
  // same_as links an incoming report to a known finding; it is not part of the finding itself.
  const { initial_status, same_as, ...rest } = f;
  return rest;
}

// A report as the gate takes it from a reviewer or a deterministic check: the run acceptance's identity — its field,
// its fingerprint — is the gate's to give, from --acceptance only. No report can pose as an acceptance criterion.
function Unclaimed_(r) {
  const { acceptance, ...rest } = r;
  if (typeof rest.fingerprint === "string" && rest.fingerprint.startsWith("acceptance:")) delete rest.fingerprint;
  return rest;
}

// What a human ruling answered when it was applied, rebuilt from its batch in the ledger: a ruling applied again
// (the driver did not record the first answer — a crash, a stop) answers the same.
function HumanReplay_(events, work, action, stage, ids, batch) {
  const out = { action, stage, skipped: true };
  if (action === "defer" || action === "reject") {
    const mine = events.filter((e) => e.batch === batch);
    const changed = new Set(mine.filter((e) => e.type === "finding_status").map((e) => e.id));
    return { ...out, round: mine[0]?.round ?? null, changed: ids.filter((id) => changed.has(id)), ignored: ids.filter((id) => !changed.has(id)) };
  }
  const d = work.decisions.find((x) => x.batch === batch);
  return d ? { ...out, ...DecisionOutput_(d) } : out;
}

// Titles as a prior-decisions entry repeats them: case, punctuation and the primer's escaping do not matter.
function PriorKey_(s) {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function Counts_(p, stage) {
  const counts = { open: 0, reopened: 0, fixed: 0, verified: 0, deferred: 0, rejected: 0 };
  for (const f of StageFindings(p, stage)) counts[f.status] = (counts[f.status] ?? 0) + 1;
  counts.suppressed = p.suppressed.filter((s) => s.stage === stage).length;
  return counts;
}

function DecisionOutput_(d) {
  return {
    decision: d.decision,
    reason: d.reason,
    stage: d.stage,
    round: d.round,
    next_round: d.next_round,
    blocking_ids: d.blocking_ids,
    defer_ids: d.defer_ids,
    decision_id: d.decision_id,
    by: d.by ?? "gate",
    fix_outside_targets: d.fix_outside_targets ?? null,
    ...(d.by === "human" ? { actor: d.actor, note: d.note, grants: d.grants } : {}),
  };
}

function DecideOutput_(work, stage, d) {
  return { ...DecisionOutput_(d), ...(d.decision === "ESCALATE" ? { escalation: BuildEscalation(work, stage, d) } : {}) };
}

// Spec §4.3 / §4.6: what the last fix changed beyond the findings it was handed (the previous round's blocking set
// and whatever the fixer disposed of, at their current positions — an earlier position of a moved finding now holds
// other code). Informational: those areas are part of this round's changed regions, so the review covers them; the
// brief makes the spill visible. Null when there is no earlier fix or nothing to compare against.
function FixOutsideTargets_(work, stage, round, changed, line_tolerance) {
  if (round < 2 || changed == null) return null;
  const ids = new Set(
    StageDecisions(work, stage)
      .filter((d) => d.round === round - 1)
      .flatMap((d) => d.blocking_ids ?? []),
  );
  for (const f of StageFindings(work, stage)) {
    if ((f.history ?? []).some((h) => h.round === round - 1 && h.by === "fixer")) ids.add(f.id);
  }
  const anchors = [...ids].map((id) => work.findings[id]?.anchor).filter(Boolean);
  return changed
    .filter((region) => !anchors.some((a) => InChangedRegions(a, [region], line_tolerance)))
    .map((r) => (r.kind === "code" ? { kind: "code", file: r.file, start: r.start, end: r.end } : { kind: "doc", section: r.section, ...(r.removed ? { removed: true } : {}) }));
}

// Events are applied with the seq / batch / i AppendBatch will give them, so the state a decision is computed from
// equals the state a replay of the ledger rebuilds (single writer: nothing else appends in between).
function MakeEmitter_(work, stage, round, batch) {
  const events = [];
  const Emit = (ev) => {
    const full = { stage, round, ...ev };
    ApplyEvent(work, { ...full, seq: work.last_seq + 1, batch, i: events.length });
    events.push(full);
  };
  return { events, Emit };
}

export function RunDecide(opts, deps) {
  const ledger = Need_(opts, "ledger");
  const stage = Stage_(opts);
  const round = Round_(opts);
  const format = opts.format ?? "normalized";
  if (!FORMATS.has(format)) throw new UsageError(`--format must be one of ${[...FORMATS].join("|")}`);
  const review_text = deps.read(Need_(opts, "review"));
  const extra_text = opts["extra-review"] != null ? deps.read(opts["extra-review"]) : null;
  const config = Config_(opts, deps);
  if (opts["require-trace"]) config.require_trace = true;
  const mr_diff = opts["mr-diff"] != null ? deps.read(opts["mr-diff"]) : null;
  const round_diff = opts["round-diff"] != null ? deps.read(opts["round-diff"]) : null;
  const old_doc = opts["old-doc"] != null ? deps.read(opts["old-doc"]) : null;
  const new_doc = opts["new-doc"] != null ? deps.read(opts["new-doc"]) : null;
  if ((old_doc == null) !== (new_doc == null)) throw new UsageError("--old-doc and --new-doc must be given together");
  const elapsed_min = Num_(opts["elapsed-min"], "elapsed-min");
  const cost_usd = Num_(opts["cost-usd"], "cost-usd");
  const score = Num_(opts.score, "score");
  const best_ref = opts["best-ref"] ?? null;
  const review_id = opts["review-id"] ?? null;
  // Our own deterministic checks (precheck) must be well-formed: a broken one is an input error, not a reviewer failure.
  const extra = extra_text != null ? ImportNormalized(ParseJson_(extra_text, "extra-review")) : null;
  // A long task's run acceptance (long-task spec §4.6): the driver's own checks too, so malformed is an input error.
  const acceptance_text = opts.acceptance != null ? deps.read(opts.acceptance) : null;
  if (acceptance_text != null && stage !== "code") throw new UsageError("--acceptance is for the code stage only");
  const acceptance = acceptance_text != null ? ImportAcceptance(ParseJson_(acceptance_text, "acceptance")) : null;

  const H = (t) => (t == null ? null : Sha256(t));
  const { events } = ReadLedger(ledger);
  const work = Project(events);
  let review;
  try {
    review = ImportReview_(format, ParseJson_(review_text, "review"));
  } catch (e) {
    if (!(e instanceof ImportError)) throw e;
    review = { status: "reviewer_failure", malformed: true, error: e.message, findings: [], verifications: [] };
  }
  const stage_decisions = StageDecisions(work, stage);
  const human_seq = LastHumanSeq(work, stage);
  const human_epoch = stage_decisions.filter((d) => d.by === "human").length;
  // Retry budgets start over after a human ruling.
  const RoundRetries = (reason) =>
    stage_decisions.filter((d) => d.seq > human_seq && d.round === round && d.decision === "RETRY" && d.reason === reason).length;
  const infra_retries_used = RoundRetries("infra_unavailable");
  const malformed_retries_used = RoundRetries("malformed_output");
  const attempt = review.status === "infra_failure" ? infra_retries_used : review.malformed ? malformed_retries_used : 0;
  // Idempotency: a completed review is keyed by its content alone, so re-running the same gate step returns the
  // recorded decision even later, with a fresher clock or after a human ruling. A failed review needs a per-attempt
  // identity, or identical failure outputs from separate review runs would dedupe: the driver's --review-id, else the
  // retry count since the last ruling (a re-run of the gate step itself then counts as one more attempt).
  const review_key = review_id ?? (review.status === "ok" ? null : [human_epoch, attempt]);
  const batch = `decide:${Sha256(
    JSON.stringify([
      stage,
      round,
      format,
      H(review_text),
      H(extra_text),
      H(mr_diff),
      H(round_diff),
      H(old_doc),
      H(new_doc),
      config,
      review_key,
      // Only when given: every ledger written without acceptance keeps the keys it was written with.
      ...(acceptance_text != null ? [H(acceptance_text)] : []),
    ]),
  )}`;

  const prior = work.decisions.find((d) => d.batch === batch);
  if (prior) {
    SyncLedger(ledger);
    return { ...DecideOutput_(work, stage, prior), skipped: true };
  }

  const expect = ExpectedRound(work, stage);
  if (expect.terminal) throw new InputError(`stage ${stage} already ended with ${expect.terminal.decision} at round ${expect.terminal.round}`);
  if (round !== expect.expected) throw new InputError(`stage ${stage} expects round ${expect.expected}, got ${round}`);

  const mr_regions = mr_diff != null ? ChangedCodeRegions(ParseUnifiedDiff(mr_diff)) : null;
  const code_changed = round_diff != null ? ChangedCodeRegions(ParseUnifiedDiff(round_diff)) : null;
  let round_regions = code_changed;
  let doc_changed = null;
  let doc_change_ratio = null;
  let doc_sections = null;
  if (old_doc != null) {
    const cs = ChangedSections(old_doc, new_doc);
    doc_change_ratio = cs.ratio;
    doc_changed = cs.changed;
    round_regions = cs.ratio > config.doc_rewrite_ratio ? null : cs.changed;
    doc_sections = cs.sections;
  }
  const changed = doc_changed == null && code_changed == null ? null : [...(doc_changed ?? []), ...(code_changed ?? [])];

  const { events: new_events, Emit } = MakeEmitter_(work, stage, round, batch);
  const warnings = [];
  const reviewed = review.status === "ok";
  // Findings a report can be matched against: an acceptance criterion's finding is closed or reopened by the run
  // acceptance only (long-task spec §4.6), never by a report that resembles it.
  const Matchable = () => StageFindings(work, stage).filter((f) => !f.acceptance);
  // A report that names a prior-decisions entry (§4.3) is tied to the one finding with that title; the gate's rules,
  // not the reviewer's filter, then judge it. A title that resolves to no single finding is judged on its own.
  const PriorId = (title, what) => {
    const key = PriorKey_(title);
    const hits = Matchable().filter((f) => PriorKey_(f.title) === key);
    if (hits.length === 1) return hits[0].id;
    warnings.push(`${what} "${title}" ${hits.length ? "matches several findings" : "matches no finding"}; judged on its own`);
    return null;
  };
  const verifications = [...(reviewed ? review.verifications : [])];
  const unplaced_fixes = [];
  for (const x of reviewed ? review.fix_not_landed ?? [] : []) {
    const id = PriorId(x.prior_title, "fix_not_landed for");
    if (id) {
      verifications.push({ id, verdict: "not_fixed", basis: "reviewer", evidence: x.evidence[0] ?? null });
      continue;
    }
    // Fail closed: a regression the gate cannot place still blocks, as a new finding.
    unplaced_fixes.push({
      stage,
      severity: x.severity ?? "P1",
      category: null,
      anchor: { kind: "doc", section: x.section },
      title: `Fix did not land: ${x.prior_title}`,
      claim: null,
      failure_scenario: `A reviewer reports that the fix for "${x.prior_title}" did not land.`,
      evidence: x.evidence.length ? x.evidence : [`fix_not_landed: ${x.prior_title}`],
      reviewers: x.reviewers,
      confidence: null,
      initial_status: "open",
    });
  }
  if (reviewed) {
    // A test verdict outranks a reviewer verdict for the same finding; within one basis the last entry wins.
    const chosen = new Map();
    for (const v of verifications) {
      if (chosen.get(v.id)?.basis === "test" && v.basis !== "test") continue;
      chosen.set(v.id, v);
    }
    for (const v of chosen.values()) {
      const f = work.findings[v.id];
      if (!f || f.stage !== stage) {
        warnings.push(`verification for unknown finding ${v.id}`);
        continue;
      }
      // Only the run acceptance closes or reopens what it found (long-task spec §4.6).
      if (f.acceptance) {
        warnings.push(`verification for ${v.id} ignored: ${f.acceptance} is judged by the run acceptance only`);
        continue;
      }
      const evidence = v.evidence ? [String(v.evidence)] : undefined;
      if (v.verdict === "verified") {
        // Only a recorded fix can be confirmed: "verified" on a finding nobody fixed would close it unexamined.
        if (f.status === "fixed") Emit({ type: "finding_status", id: v.id, to: "verified", by: "reviewer", basis: v.basis, evidence });
        else if (!TERMINAL_STATUSES.has(f.status)) warnings.push(`verified verdict for ${v.id} ignored: no fix was recorded (status ${f.status})`);
      } else if (f.status === "fixed" || (f.status === "verified" && (v.basis === "test" || f.verified_basis !== "test"))) {
        // A failing check reopens a fix; a reviewer's word cannot overturn what a test confirmed.
        Emit({ type: "finding_status", id: v.id, to: "reopened", by: "reviewer", basis: v.basis, evidence });
      }
    }
  }
  // Deterministic findings (precheck) count even when the LLM review failed this time; a failed review adds none.
  const reports = [...(reviewed ? [...review.findings, ...unplaced_fixes] : []), ...(extra?.findings ?? [])].map(Unclaimed_).map((r) =>
    r.prior_title ? { ...r, same_as: PriorId(r.prior_title, r.primer_suppressed ? "suppressed re-raise of" : "re-raise of") } : r,
  );
  // Findings a report touched this round (merged, reopened or suppressed into) were re-raised, so they cannot be
  // confirmed by absence below.
  const reraised = new Set();
  if (reports.length) {
    const ctx = {
      stage,
      round,
      mr_regions,
      round_regions,
      doc_sections,
      require_trace: config.require_trace,
      similarity: config.title_similarity,
      line_tolerance: config.line_tolerance,
      corroboration: config.corroboration,
    };
    // In-scope reports go first: when two reports are one problem, the in-scope copy must open it, or a copy a scope
    // rule deferred would absorb it and the order of the reviewer's list would decide whether it blocks.
    const ordered = DedupSameRound(reports.map((f) => ({ ...f, stage })))
      .map((nf, i) => ({ nf, i, deferred: ClassifyFinding(nf, { ...ctx, existing: [] }).action === "defer" }))
      .sort((a, b) => Number(a.deferred) - Number(b.deferred) || a.i - b.i)
      .map((x) => x.nf);
    for (const nf of ordered) {
      const c = ClassifyFinding(nf, { ...ctx, existing: Matchable() });
      // What this report says about the problem; merging it can only raise the finding's severity (ApplyEvent).
      const claim = {
        severity: c.severity,
        non_blocking: c.non_blocking,
        iron_law: Boolean(nf.iron_law),
        category: nf.category ?? null,
        ...(nf.fingerprint ? { fingerprint: nf.fingerprint } : {}),
      };
      if (c.matched_id && (c.action === "suppress" || c.action === "merge" || c.action === "reopen")) reraised.add(c.matched_id);
      if (c.action === "suppress") {
        Emit({ type: "finding_suppressed", matched_id: c.matched_id, rule: c.rule, finding: StripFinding_(nf) });
      } else if (c.action === "merge") {
        Emit({ type: "finding_merged", id: c.matched_id, rule: c.rule, reviewers: nf.reviewers, evidence: nf.evidence, ...claim });
      } else if (c.action === "reopen") {
        Emit({ type: "finding_status", id: c.matched_id, to: "reopened", by: "reviewer", rule: c.rule, evidence: nf.evidence, ...claim });
      } else {
        const status = c.action === "defer" ? "deferred" : nf.initial_status ?? "open";
        Emit({
          type: "finding_opened",
          rule: c.rule,
          finding: {
            ...StripFinding_(nf),
            id: NextFindingId(work, stage),
            stage,
            severity: c.severity,
            non_blocking: c.non_blocking,
            critic: c.reasons,
            relates_to: c.relates_to ?? nf.relates_to ?? null,
            defer_reason: c.defer_reason ?? null,
            status,
          },
        });
      }
    }
  }
  // The run acceptance (long-task spec §4.6): an unmet criterion is a blocking finding whose identity is its AC. It
  // bypasses the critic — no downgrade (C1), no scope deferral (C2 / C3 / C7): it has no location in the diff, and a
  // failing criterion is never pre-existing. Only a later run that shows it met closes it. A criterion checked by
  // hand (manual) is the handoff report's to list, not the gate's.
  for (const r of acceptance ?? []) {
    const f = StageFindings(work, stage).find((x) => x.acceptance === r.ac);
    const evidence = r.evidence ? [r.evidence] : undefined;
    if (r.status === "not_met") {
      if (!f) {
        Emit({
          type: "finding_opened",
          rule: "acceptance",
          finding: {
            id: NextFindingId(work, stage),
            stage,
            severity: "P1",
            non_blocking: false,
            category: "correctness",
            anchor: { kind: "acceptance", ac: r.ac },
            title: `${r.ac} is not met`,
            claim: null,
            failure_scenario: r.failure_scenario ?? `The run acceptance shows ${r.ac} not met.`,
            evidence,
            reviewers: ["acceptance"],
            confidence: null,
            trace: [r.ac],
            acceptance: r.ac,
            fingerprint: `acceptance:${r.ac}`,
            critic: [],
            relates_to: null,
            defer_reason: null,
            status: "open",
          },
        });
      } else if (f.status === "fixed" || f.status === "verified") {
        Emit({ type: "finding_status", id: f.id, to: "reopened", by: "acceptance", basis: "test", rule: "acceptance", evidence });
      } else if (f.status === "open" || f.status === "reopened") {
        Emit({ type: "finding_merged", id: f.id, rule: "acceptance", reviewers: ["acceptance"], evidence, severity: "P1", non_blocking: false, iron_law: false, category: "correctness" });
      }
      // Deferred or rejected: a human ruled on it. The handoff report still lists the criterion as unmet.
    } else if (r.status === "met" && f && (f.status === "open" || f.status === "reopened" || f.status === "fixed")) {
      Emit({ type: "finding_status", id: f.id, to: "verified", by: "acceptance", basis: "test", rule: "acceptance", evidence });
    }
  }
  if (reviewed) {
    // A fix from an earlier round that this full review neither verified, refuted nor re-raised is confirmed by
    // absence (basis not_reraised). Reviewers that cannot answer by ID would otherwise never show progress (rule 6).
    // A fix some report merged into stays unconfirmed even when that report was too mild to reopen it; an acceptance
    // finding waits for the run acceptance.
    for (const f of StageFindings(work, stage)) {
      if (f.status !== "fixed" || reraised.has(f.id) || f.acceptance) continue;
      const fixed_round = f.history.filter((h) => h.to === "fixed").at(-1)?.round ?? f.round_opened;
      if (fixed_round < round) Emit({ type: "finding_status", id: f.id, to: "verified", by: "gate", basis: "not_reraised" });
    }
  }

  const decision = Decide({
    stage,
    round,
    findings: StageFindings(work, stage),
    config,
    review: { status: review.status, malformed: Boolean(review.malformed) },
    budget: { elapsed_min, cost_usd },
    score,
    infra_retries_used,
    malformed_retries_used,
    grants: StageGrants(work, stage),
    human_seq,
  });
  for (const id of decision.defer_ids) Emit({ type: "finding_status", id, to: "deferred", by: "gate", rule: "non_blocking_only" });
  const decision_id = Sha256(`${batch}|${decision.decision}|${decision.reason}`).slice(0, 16);
  Emit({
    type: "decision",
    decision: decision.decision,
    reason: decision.reason,
    decision_id,
    next_round: decision.next_round,
    blocking_ids: decision.blocking_ids,
    defer_ids: decision.defer_ids,
    review_status: review.status,
    best_ref,
    doc_change_ratio,
    fix_outside_targets: FixOutsideTargets_(work, stage, round, changed, config.line_tolerance),
  });
  const res = AppendBatch(ledger, batch, new_events, deps.now);
  warnings.push(...RepairWarnings_(res));
  return {
    ...DecideOutput_(work, stage, work.decisions.at(-1)),
    skipped: res.skipped,
    counts: Counts_(work, stage),
    warnings,
    ...(review.malformed ? { review_error: review.error } : {}),
  };
}

export function RunRecordFix(opts, deps) {
  const ledger = Need_(opts, "ledger");
  const stage = Stage_(opts);
  const round = Round_(opts);
  const fix_text = deps.read(Need_(opts, "fix"));
  const round_diff = opts["round-diff"] != null ? deps.read(opts["round-diff"]) : null;
  const batch = `fix:${Sha256(JSON.stringify([stage, round, Sha256(fix_text), round_diff == null ? null : Sha256(round_diff)]))}`;

  const { events, batches } = ReadLedger(ledger);
  if (batches.has(batch)) {
    SyncLedger(ledger);
    return { stage, round, skipped: true };
  }
  const work = Project(events);
  const last = StageDecisions(work, stage).at(-1);
  if (!last || last.decision !== "CONTINUE" || last.round !== round) {
    throw new InputError(`stage ${stage} has no CONTINUE decision at round ${round} to record a fix against`);
  }
  const fix = ImportFixResult(ParseJson_(fix_text, "fix"));
  const { events: new_events, Emit } = MakeEmitter_(work, stage, round, batch);
  const counts = { fixed: 0, rejected: 0, needs_human: 0, rebound: 0, ignored: 0 };
  const warnings = [];

  for (const d of fix.dispositions) {
    const f = work.findings[d.id];
    if (!f || f.stage !== stage || !(f.status === "open" || f.status === "reopened")) {
      counts.ignored++;
      // The fixer was handed IDs from this ledger; one it cannot use points at a fixer error worth seeing.
      warnings.push(`disposition for ${d.id} ignored: ${!f || f.stage !== stage ? `no such finding in stage ${stage}` : `status is ${f.status}`}`);
      continue;
    }
    if (d.disposition === "fixed") {
      Emit({ type: "finding_status", id: d.id, to: "fixed", by: "fixer", reason: d.change_ref, test_ref: d.test_ref, summary: d.summary });
      counts.fixed++;
    } else if (d.disposition === "rejected" && f.severity !== "P0" && !f.acceptance) {
      Emit({ type: "finding_status", id: d.id, to: "rejected", by: "fixer", reason: d.rationale });
      counts.rejected++;
    } else {
      // A fixer that disputes a P0, or an unmet acceptance criterion, takes it to a human: it cannot close it.
      Emit({ type: "finding_flagged", id: d.id, flags: { needs_human: true, dispute: d.rationale } });
      counts.needs_human++;
    }
  }

  // Anchors follow the code for every finding, closed ones included: a rejected or deferred finding left at its old
  // line would no longer match its own re-raise, and C4 would let it back in.
  const rebound = new Set();
  for (const m of fix.moved_anchors) {
    const named = m.id ? work.findings[m.id] : null;
    if (m.id && (!named || named.stage !== stage)) {
      warnings.push(`moved anchor for ${m.id} ignored: no such finding in stage ${stage}`);
      continue;
    }
    const targets = named ? [named] : StageFindings(work, stage).filter((f) => AnchorsOverlap(f.anchor, m.from, 0));
    if (targets.length === 0) warnings.push(`moved anchor from ${JSON.stringify(m.from)} matched no finding`);
    for (const f of targets) {
      if (rebound.has(f.id)) continue;
      Emit({ type: "anchor_rebound", id: f.id, from: f.anchor, to: m.to, source: "fixer" });
      rebound.add(f.id);
      counts.rebound++;
    }
  }
  // --round-diff is this fix's own change. Several record-fix calls in a round each bring their own diff; the same
  // diff twice (two fixers handed the cumulative diff, or a retried driver) would move every anchor twice.
  const diff_sha = round_diff != null ? Sha256(round_diff) : null;
  if (diff_sha && work.applied_diffs.has(`${stage}:${round}:${diff_sha}`)) {
    warnings.push("this round diff was already applied; anchors not moved again");
  } else if (diff_sha) {
    const diffs = ParseUnifiedDiff(round_diff);
    for (const f of StageFindings(work, stage)) {
      if (rebound.has(f.id) || f.anchor?.kind !== "code") continue;
      const r = MapCodeAnchor(diffs, f.anchor);
      if (!r.moved) continue;
      Emit({ type: "anchor_rebound", id: f.id, from: f.anchor, to: r.anchor, source: "git-diff", approx: r.approx });
      counts.rebound++;
    }
    Emit({ type: "round_diff_applied", diff_sha });
  }
  const res = AppendBatch(ledger, batch, new_events, deps.now);
  warnings.push(...RepairWarnings_(res));
  return { stage, round, ...counts, warnings, skipped: res.skipped };
}

// Human rulings are the only way past an ESCALATE; every one records who decided, why, and (for waivers) until when.
export function RunHuman(opts, deps) {
  const ledger = Need_(opts, "ledger");
  const stage = Stage_(opts);
  const action = Need_(opts, "action");
  if (!HUMAN_ACTIONS.has(action)) throw new UsageError(`--action must be one of ${[...HUMAN_ACTIONS].join("|")}`);
  const actor = Need_(opts, "by");
  const note = Need_(opts, "reason");
  const until = opts.until ?? null;
  if (until != null && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new UsageError("--until must be a date (YYYY-MM-DD)");
  const ids = opts.ids != null ? String(opts.ids).split(",").map((s) => s.trim()).filter(Boolean) : [];
  if ((action === "defer" || action === "reject") && ids.length === 0) throw new UsageError(`--ids is required for ${action}`);
  const requested = {
    rounds: Count_(opts["extra-rounds"], "extra-rounds"),
    wall_min: Num_(opts["extra-min"], "extra-min") ?? 0,
    cost_usd: Num_(opts["extra-cost-usd"], "extra-cost-usd") ?? 0,
  };
  if (requested.wall_min < 0 || requested.cost_usd < 0) throw new UsageError("--extra-min / --extra-cost-usd must be >= 0");

  const { events, batches } = ReadLedger(ledger);
  const work = Project(events);
  const decisions = StageDecisions(work, stage);
  // Keyed to the gate decision being ruled on, so a re-run is a no-op but the same ruling on a later escalation is not.
  const ruled_on = decisions.filter((d) => d.by !== "human").at(-1) ?? null;
  const batch = `human:${Sha256(JSON.stringify([stage, action, ids, actor, note, until, requested, ruled_on?.decision_id ?? null]))}`;
  if (batches.has(batch)) {
    SyncLedger(ledger);
    return HumanReplay_(events, work, action, stage, ids, batch);
  }
  // Only a deferral carries a waiver; on any other ruling the date would be recorded nowhere and mean nothing.
  if (until != null && action !== "defer" && action !== "pass") {
    throw new UsageError("--until only applies to defer and pass");
  }
  const last = decisions.at(-1);
  if (!last) throw new InputError(`stage ${stage} has no decisions to rule on`);
  // An unmet acceptance criterion is no human's to waive at the gate: the task does not deliver while one fails
  // (long-task spec §4.6), whatever the gate says. It is fixed (continue), or the task is cancelled.
  const Unwaivable = (fs, what) => {
    if (fs.length) throw new InputError(`${what} cannot waive acceptance criteria: ${fs.map((f) => `${f.id} (${f.acceptance})`).join(", ")}; continue to fix them, or cancel`);
  };
  if (action === "defer" || action === "reject") Unwaivable(ids.map((id) => work.findings[id]).filter((f) => f?.stage === stage && f.acceptance), action);
  if (action === "pass") Unwaivable(StageFindings(work, stage).filter((f) => f.acceptance && IsActive(f)), action);

  const { events: new_events, Emit } = MakeEmitter_(work, stage, last.round, batch);
  const waiver = { by: actor, reason: note, until };
  const Waive = (id) => Emit({ type: "finding_status", id, to: "deferred", by: "human", actor, reason: note, waiver });
  const out = { action, stage, round: last.round };
  const defer_ids = [];

  if (action === "defer" || action === "reject") {
    out.changed = [];
    out.ignored = [];
    for (const id of ids) {
      const f = work.findings[id];
      if (!f || f.stage !== stage || !(f.status === "open" || f.status === "reopened")) {
        out.ignored.push(id);
        continue;
      }
      if (action === "defer") Waive(id);
      else Emit({ type: "finding_status", id, to: "rejected", by: "human", actor, reason: note });
      out.changed.push(id);
    }
  } else {
    if (STAGE_ENDED.has(last.decision)) throw new InputError(`stage ${stage} already ended with ${last.decision}`);
    let decision;
    let reason;
    let next_round = null;
    let grants = null;
    if (action === "continue") {
      if (last.decision !== "ESCALATE") throw new InputError(`continue rules on an ESCALATE; stage ${stage} is at ${last.decision}`);
      if (last.reason === "budget_exhausted" && !(requested.wall_min > 0 || requested.cost_usd > 0)) {
        throw new UsageError("continuing after budget_exhausted needs --extra-min or --extra-cost-usd");
      }
      // A round whose review never completed is re-run; otherwise the loop gets one more fix/review round.
      const retry = last.review_status != null && last.review_status !== "ok";
      decision = retry ? "RETRY" : "CONTINUE";
      reason = retry ? "human_retry" : "human_continue";
      next_round = retry ? null : last.round + 1;
      grants = { rounds: retry ? 0 : requested.rounds ?? 1, wall_min: requested.wall_min, cost_usd: requested.cost_usd };
      for (const f of StageFindings(work, stage)) {
        if (f.needs_human && (f.status === "open" || f.status === "reopened")) {
          Emit({ type: "finding_flagged", id: f.id, flags: { needs_human: false } });
        }
      }
    } else if (action === "pass") {
      decision = "PASS_WITH_DEFERRALS";
      reason = "human_override";
      for (const f of StageFindings(work, stage)) {
        if (f.status === "open" || f.status === "reopened") {
          Waive(f.id);
          defer_ids.push(f.id);
        }
      }
    } else {
      decision = "CANCELLED";
      reason = "human_cancel";
    }
    const decision_id = Sha256(`${batch}|${decision}|${reason}`).slice(0, 16);
    Emit({ type: "decision", decision, reason, decision_id, next_round, blocking_ids: [], defer_ids, by: "human", actor, note, grants });
    Object.assign(out, DecisionOutput_(work.decisions.at(-1)));
  }
  // The day belongs to what the waiver records, so it is checked only when this run waives something (defer: the ids
  // it moved; pass: the findings it waived). A ruling that waives nothing records no day — nothing is written at all —
  // so re-running it after the day stays the no-op promised in §4.7, whatever date it is given.
  if (until != null) {
    const waived = action === "defer" ? out.changed.length : defer_ids.length;
    if (waived > 0) {
      if (!IsDate_(until)) throw new UsageError(`--until ${until} is not a calendar day`);
      if (until < Today_(deps)) throw new UsageError(`--until ${until} has already passed`);
    }
  }
  const res = AppendBatch(ledger, batch, new_events, deps.now);
  return { ...out, skipped: res.skipped, warnings: RepairWarnings_(res) };
}

export function RunContext(opts, deps) {
  const stage = Stage_(opts);
  const as = opts.as ?? "json";
  if (as !== "json" && as !== "md" && as !== "primer") throw new UsageError("--as must be json, md or primer");
  const window = Count_(opts.window, "window") ?? 2;
  const max_items = Count_(opts["max-items"], "max-items", { min: 1 }) ?? 20;
  const p = Project(ReadLedger(Need_(opts, "ledger")).events);
  // The primer is the whole decision history by design (ce-doc-review matches re-raises against every prior round).
  if (as === "primer") return BuildDecisionPrimer(p, stage, { config: Config_(opts, deps) });
  const ctx = BuildContext(p, stage, { config: Config_(opts, deps), window, max_items });
  return as === "md" ? RenderContextMarkdown(ctx) : ctx;
}

export function RunMetrics(opts, deps) {
  const config = Config_(opts, deps);
  const p = Project(ReadLedger(Need_(opts, "ledger")).events);
  return opts.stage ? StageMetrics(p, Stage_(opts), config) : LedgerMetrics(p, config);
}

export function RunRoute(opts, deps) {
  if ((opts.diff == null) === (opts.plan == null)) throw new UsageError("give exactly one of --diff or --plan");
  const config = Config_(opts, deps).route;
  return opts.diff != null ? RouteDiff(deps.read(opts.diff), config) : RoutePlan(deps.read(opts.plan), config);
}

function Lines_(text) {
  return String(text ?? "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

// Tracked files (with checked-out submodules) plus untracked, non-ignored files; git cannot list both in one call.
function RepoScope_(deps, repo) {
  const tracked = deps.git(["ls-files", "--recurse-submodules"], { cwd: repo });
  const others = deps.git(["ls-files", "--others", "--exclude-standard"], { cwd: repo });
  const staged = deps.git(["ls-files", "--stage"], { cwd: repo });
  if ([tracked, others, staged].some((r) => r.status !== 0)) return null;
  const files = [...new Set([...Lines_(tracked.stdout), ...Lines_(others.stdout)])];
  const gitlinks = Lines_(staged.stdout)
    .filter((l) => l.startsWith("160000 "))
    .map((l) => l.split("\t")[1]);
  const opaque_dirs = gitlinks.filter((g) => !files.some((f) => f.startsWith(`${g}/`)));
  return { files, opaque_dirs, gitlinks };
}

const PCRE_META_RE = /[\\^$.*+?()[\]{}|]/g;
const ALT_MAX_CHARS = 8000;

// Pass 1: one PCRE alternation per scope (git -F with many patterns tries each one per line and gets slow on big
// trees). Pass 2: confirm every needle pass 1 did not see with an early-exit -q search; this keeps the result exact
// when -o reports only one of two overlapping needles, and does all the work when git lacks PCRE.
function GitSearch_(deps, repo, needles, { exclude = [] } = {}) {
  if (needles.length === 0) return new Set();
  // --untracked and --recurse-submodules are mutually exclusive, so every search runs in both scopes.
  const scopes = ["--recurse-submodules", "--untracked"];
  const pathspec = ["--", ".", ...exclude.map((g) => `:(exclude,glob)${g}`)];
  const found = new Set();
  const chunks = [];
  for (const n of [...needles].sort((a, b) => b.length - a.length)) {
    const e = n.replace(PCRE_META_RE, "\\$&");
    const last = chunks.at(-1);
    if (last && last.join("|").length + e.length < ALT_MAX_CHARS) last.push(e);
    else chunks.push([e]);
  }
  for (const scope of scopes) {
    for (const chunk of chunks) {
      const r = deps.git(["grep", "-P", "-o", "-h", "-I", scope, "-e", chunk.join("|"), ...pathspec], { cwd: repo });
      if (r.status === 0 || r.status === 1) for (const m of Lines_(r.stdout)) found.add(m);
    }
  }
  for (const n of needles) {
    if (found.has(n) || [...found].some((x) => x.includes(n))) continue;
    for (const scope of scopes) {
      const r = deps.git(["grep", "-q", "-F", "-I", scope, "-e", n, ...pathspec], { cwd: repo });
      if (r.status === 0) {
        found.add(n);
        break;
      }
      if (r.status !== 1) return null;
    }
  }
  return found;
}

// A child of p is ignored exactly when p or one of its directories is, which also covers directory-only patterns
// (node_modules/). Asking about "p/" instead is unreliable: git 2.55 matches any trailing-slash path against a blank
// .gitignore line. git also refuses paths inside a submodule, so those are asked inside that submodule.
const IGNORE_PROBE = "__review_gate_probe__";

function GitIgnored_(deps, repo, paths, gitlinks = []) {
  const groups = new Map();
  for (const p of paths) {
    const q = p.replace(/\/$/, "");
    const sub = gitlinks.filter((g) => q.startsWith(`${g}/`)).sort((a, b) => b.length - a.length)[0] ?? "";
    if (!groups.has(sub)) groups.set(sub, []);
    groups.get(sub).push({ p, rel: sub ? q.slice(sub.length + 1) : q });
  }
  const out = new Set();
  for (const [sub, items] of groups) {
    const forms = items.flatMap((x) => [x.rel, `${x.rel}/${IGNORE_PROBE}`]);
    const r = deps.git(["check-ignore", "--stdin"], { cwd: sub ? `${repo}/${sub}` : repo, input: `${forms.join("\n")}\n` });
    if (r.status !== 0 && r.status !== 1) return null;
    const hit = new Set(Lines_(r.stdout));
    for (const x of items) if (hit.has(x.rel) || hit.has(`${x.rel}/${IGNORE_PROBE}`)) out.add(x.p);
  }
  return out;
}

export function RunPrecheck(opts, deps) {
  const plan = deps.read(Need_(opts, "plan"));
  const stage = opts.stage ?? "plan";
  if (stage !== "plan" && stage !== "spec") throw new UsageError("--stage must be plan or spec");
  const repo = opts.repo ?? deps.cwd();
  const config = Config_(opts, deps).precheck;
  const scope = RepoScope_(deps, repo);
  return PrecheckPlan(plan, {
    files: scope?.files ?? null,
    opaque_dirs: scope?.opaque_dirs ?? [],
    search: (needles, search_opts) => GitSearch_(deps, repo, needles, search_opts),
    ignored: (paths) => GitIgnored_(deps, repo, paths, scope?.gitlinks ?? []),
    stage,
    config,
  });
}

export function RunReplay(opts) {
  const { events, torn } = ReadLedger(Need_(opts, "ledger"));
  const p = Project(events);
  const stages = opts.stage
    ? [opts.stage]
    : [...new Set([...Object.values(p.findings).map((f) => f.stage), ...p.decisions.map((d) => d.stage)])];
  // A torn tail is a write a crash cut off; it is left out here and dropped (with a backup) by the next write.
  const out = {
    last_seq: p.last_seq,
    torn_tail: torn ? { batch: torn.batch, events: torn.count, of: torn.of, cut_line: torn.cut_line } : null,
    stages: {},
  };
  for (const s of stages) {
    out.stages[s] = {
      counts: Counts_(p, s),
      decisions: StageDecisions(p, s).map(DecisionOutput_),
      findings: StageFindings(p, s).map((f) => ({
        id: f.id,
        severity: f.severity,
        status: f.status,
        non_blocking: Boolean(f.non_blocking),
        title: f.title,
        anchor: f.anchor,
        round_opened: f.round_opened,
        round_closed: f.round_closed,
        reopen_count: f.reopen_count,
        verified_basis: f.verified_basis ?? null,
        test_ref: f.test_ref ?? null,
        waiver: f.waiver ?? null,
      })),
    };
  }
  return out;
}

const COMMANDS = {
  decide: RunDecide,
  "record-fix": RunRecordFix,
  human: RunHuman,
  context: RunContext,
  metrics: RunMetrics,
  route: RunRoute,
  precheck: RunPrecheck,
  replay: RunReplay,
  "snapshot-export": (opts) => ExportSnapshot(Need_(opts, "ledger")),
  "snapshot-import": (opts, deps) =>
    ImportSnapshot(Need_(opts, "ledger"), ParseJson_(deps.read(Need_(opts, "snapshot")), "snapshot")),
};

function Git_(args, { cwd, input } = {}) {
  const r = spawnSync("git", args, { cwd, input, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { status: r.error ? -1 : r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export async function Main(argv = process.argv.slice(2), deps = {}) {
  const d = {
    read: (p) => readFileSync(p, "utf8"),
    print: (s) => process.stdout.write(`${s}\n`),
    error: (s) => process.stderr.write(`${s}\n`),
    now: () => new Date().toISOString(),
    cwd: () => process.cwd(),
    git: Git_,
    ...deps,
  };
  try {
    const { command, opts } = ParseArgs_(argv);
    const run = COMMANDS[command];
    if (!run) throw new UsageError(`unknown command: ${command ?? "(none)"}\n${USAGE}`);
    const out = run(opts, d);
    d.print(typeof out === "string" ? out : JSON.stringify(out));
    return EXIT.OK;
  } catch (e) {
    if (e instanceof UsageError) {
      d.error(e.message);
      return EXIT.USAGE;
    }
    if (e instanceof LedgerCorruptError) {
      d.error(`ledger corrupt: ${e.message}`);
      return EXIT.CORRUPT;
    }
    if (e instanceof ImportError || e instanceof InputError) {
      d.error(e.message);
      return EXIT.INPUT;
    }
    if (e?.code === "ENOENT") {
      d.error(`file not found: ${e.path}`);
      return EXIT.INPUT;
    }
    d.error(e?.stack ?? String(e));
    return EXIT.FAIL;
  }
}

if (
  typeof import.meta.url === "string" &&
  typeof process.argv[1] === "string" &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  Main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
