// web/server/utils/review-import.mjs — normalize reviewer and fixer outputs into the gate's input shape.

import { IsTrue, NormalizeCategory } from "./review-finding.mjs";

const SEVERITIES = new Set(["P0", "P1", "P2", "P3"]);
const REVIEW_STATUSES = new Set(["ok", "infra_failure", "reviewer_failure"]);
const VERDICTS = new Set(["verified", "not_fixed"]);
const BASES = new Set(["test", "reviewer"]);
const DISPOSITIONS = new Set(["fixed", "rejected", "needs_human"]);
// Single place that maps reviewer wording to a claimed CLAUDE.md iron-law violation (user-session loss, or any
// rule marked 铁律). Only violation wording counts: a passing "铁律-related" or a data-loss test gap does not.
const IRON_LAW_RE =
  /违反铁律|违背铁律|铁律\s*violation|iron[- ]?(?:rule|law)\s+violation|violat\w*\s+(?:the\s+|an?\s+)?(?:iron[- ]?(?:rule|law)|铁律)|会话丢失|丢失会话|丢会话|session[- ]loss|los(?:e|es|ing|t)\s+(?:the\s+)?(?:users?'?\s+)?sessions?\b|sessions?\s+(?:are|is|get|gets|got)\s+lost/i;

export function MentionsIronLaw(...texts) {
  return texts.some((t) => IRON_LAW_RE.test(String(t ?? "")));
}

const PLAN_REVIEWER_CATEGORY = {
  coherence: "consistency",
  feasibility: "feasibility",
  "scope-guardian": "scope",
  "security-lens": "security",
  "design-lens": "design",
  "product-lens": "product",
  adversarial: "correctness",
  "adversarial-document": "correctness",
};

// Mirrors the first dimension of the PR review score dimensions.
const CODE_REVIEWER_CATEGORY = {
  correctness: "correctness",
  adversarial: "correctness",
  reliability: "correctness",
  "api-contract": "correctness",
  "algo-consistency": "correctness",
  "data-migration": "correctness",
  verify: "correctness",
  "julik-frontend-races": "correctness",
  "swift-ios": "correctness",
  testing: "testing",
  maintainability: "maintainability",
  "project-standards": "maintainability",
  performance: "performance",
  security: "security",
};

export class ImportError extends Error {
  constructor(message) {
    super(message);
    this.name = "ImportError";
  }
}

export function NormalizeReviewerName(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/^.*:/, "")
    .replace(/^ce-/, "")
    .replace(/-round-\d+$/, "")
    .replace(/-reviewer$/, "")
    .trim();
}

// When a finding's reviewers map to different categories, the most safety-relevant one wins, so plan-stage blocking
// never depends on the order reviewers were listed in.
const CATEGORY_PRIORITY = [
  "security",
  "data_loss",
  "correctness",
  "feasibility",
  "consistency",
  "testing",
  "performance",
  "maintainability",
  "scope",
  "design",
  "product",
];

function CategoryFor_(reviewers, table) {
  const found = new Set(reviewers.map((r) => table[NormalizeReviewerName(r)]).filter(Boolean));
  return CATEGORY_PRIORITY.find((c) => found.has(c)) ?? [...found][0] ?? null;
}

function IsObject_(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// Wrong-shaped input is malformed output (RETRY, then ESCALATE), never a crash and never an empty review.
function ArrayField_(json, key, where, { required = false } = {}) {
  const v = json?.[key];
  if (v == null && !required) return [];
  if (!Array.isArray(v)) throw new ImportError(`${where}: ${key} must be an array`);
  v.forEach((x, i) => {
    if (!IsObject_(x)) throw new ImportError(`${where}: ${key}[${i}] must be an object`);
  });
  return v;
}

// An unrecognized severity is malformed output, not a P3: "critical" or a missing level must never read as minor.
function Severity_(s, where) {
  const v = String(s ?? "").trim().toUpperCase();
  if (!SEVERITIES.has(v)) throw new ImportError(`${where} has invalid severity ${JSON.stringify(s ?? null)}`);
  return v;
}

function StringList_(v, where) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new ImportError(`${where} must be a list of strings`);
  return v;
}

// Plan units (U-n), requirements (R-n) and the contract's acceptance criteria (AC-n) a section names.
export function TraceFromSection(section) {
  const out = new Set();
  for (const m of String(section ?? "").matchAll(/\b(AC|U|R)\s?-?(\d+)\b/g)) out.add(`${m[1]}-${m[2]}`);
  return [...out];
}

const ACCEPTANCE_STATUSES = new Set(["met", "not_met", "manual"]);

function OptText_(v, where) {
  if (v == null) return null;
  if (typeof v !== "string") throw new ImportError(`${where} must be a string`);
  return v.trim() || null;
}

// A long task's run acceptance (long-task spec §4.6): { version: 1, results: [{ ac: "AC-n", status: met | not_met |
// manual, evidence?, failure_scenario? }] }. It comes from the driver's own checks, so anything malformed is an input
// error, never a reviewer failure. An unmet criterion must say what showed it.
export function ImportAcceptance(json) {
  if (!IsObject_(json) || json.version !== 1 || !Array.isArray(json.results)) {
    throw new ImportError('acceptance must be { "version": 1, "results": [...] }');
  }
  const seen = new Set();
  return json.results.map((r, i) => {
    const where = `acceptance results[${i}]`;
    if (!IsObject_(r)) throw new ImportError(`${where} must be an object`);
    if (typeof r.ac !== "string" || !/^AC-\d+$/.test(r.ac)) throw new ImportError(`${where} ac must look like AC-1, got ${JSON.stringify(r.ac ?? null)}`);
    if (seen.has(r.ac)) throw new ImportError(`${where}: ${r.ac} is listed twice`);
    seen.add(r.ac);
    if (!ACCEPTANCE_STATUSES.has(r.status)) throw new ImportError(`${where} status must be met, not_met or manual`);
    const evidence = OptText_(r.evidence, `${where} evidence`);
    const failure_scenario = OptText_(r.failure_scenario, `${where} failure_scenario`);
    if (r.status === "not_met" && !evidence) throw new ImportError(`${where}: ${r.ac} is not_met without evidence`);
    return { ac: r.ac, status: r.status, evidence, failure_scenario };
  });
}

// The title of a prior-decisions entry (§4.3) that a report says it repeats. The gate resolves it to a ledger ID and
// applies C4 / C5 to that finding, so the link must be well-formed when present.
function PriorTitle_(v, where, { required = false } = {}) {
  if (v == null && !required) return null;
  if (typeof v !== "string" || !v.trim()) throw new ImportError(`${where} prior_title must be a non-empty string`);
  return v;
}

function PlanFinding_(f, where) {
  if (!IsObject_(f)) throw new ImportError(`${where} is not an object`);
  const reviewers = String(f.reviewer ?? "")
    .split(/[+,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const applied =
    f.applied === true ||
    f.fix_applied === true ||
    /^(fixed|applied|auto[-_ ]?applied|resolved)/i.test(String(f.status ?? f.disposition ?? ""));
  const quotes = Array.isArray(f.evidence) ? f.evidence.map(String).filter((s) => s.trim()) : [];
  const section = String(f.section ?? "");
  return {
    stage: "plan",
    severity: Severity_(f.severity, where),
    category: CategoryFor_(reviewers, PLAN_REVIEWER_CATEGORY),
    anchor: { kind: "doc", section },
    title: String(f.title ?? f.section ?? "(untitled)"),
    claim: f.why_it_matters ?? null,
    failure_scenario: f.why_it_matters ?? null,
    // Like file:line in ImportCeFindings, the section is the minimum evidence, so a reviewer schema
    // without quotes cannot silently turn every P0/P1 into a P2 through C1.
    evidence: quotes.length > 0 ? quotes : section.trim() ? [`§ ${section}`] : [],
    confidence: typeof f.confidence === "number" ? f.confidence : null,
    reviewers,
    autofix_class: f.autofix_class ?? null,
    owner: f.owner ?? null,
    pre_existing: IsTrue(f.pre_existing),
    trace: TraceFromSection(f.section),
    iron_law: MentionsIronLaw(f.title, f.why_it_matters),
    initial_status: applied ? "fixed" : "open",
    prior_title: PriorTitle_(f.prior_title, where),
  };
}

export function ImportPlanReview(json) {
  if (!IsObject_(json)) throw new ImportError("plan-review: expected an object");
  // A caller that could not read the review's own output says so (long-task spec §4.8): malformed, with its reason.
  if (typeof json.unreadable === "string") throw new ImportError(`plan-review: ${json.unreadable}`);
  let status = "ok";
  if (json.completed === false) status = "reviewer_failure";
  const dispatched = Array.isArray(json.reviewers_dispatched) ? json.reviewers_dispatched : [];
  if (Array.isArray(json.reviewers_completed) && dispatched.length > 0 && json.reviewers_completed.length === 0) {
    status = "reviewer_failure";
  }
  // A completed review without a findings array is not "no findings": the schema changed or the output broke.
  const findings = ArrayField_(json, "findings", "plan-review", { required: status === "ok" }).map((f, i) =>
    PlanFinding_(f, `plan-review: finding ${i}`),
  );
  // ce-doc-review drops a re-raise of a prior-decisions entry (R29) and turns a fix that did not land into a flag
  // (R30); neither is a finding in its own output. They come back here so the gate, not the reviewer's filter,
  // decides: a re-raise is judged by C4 / C5 against the finding it repeats (a more severe one is new information),
  // and a fix that did not land reopens that finding instead of being confirmed by its absence.
  const suppressed = ArrayField_(json, "suppressed", "plan-review").map((f, i) => {
    const where = `plan-review: suppressed ${i}`;
    return { ...PlanFinding_(f, where), prior_title: PriorTitle_(f?.prior_title, where, { required: true }), primer_suppressed: true };
  });
  const fix_not_landed = ArrayField_(json, "fix_not_landed", "plan-review").map((x, i) => {
    const where = `plan-review: fix_not_landed ${i}`;
    if (!IsObject_(x)) throw new ImportError(`${where} is not an object`);
    return {
      prior_title: PriorTitle_(x.prior_title, where, { required: true }),
      severity: x.severity == null ? null : Severity_(x.severity, where),
      section: String(x.section ?? ""),
      evidence: StringList_(x.evidence, `${where} evidence`),
      reviewers: String(x.reviewer ?? "")
        .split(/[+,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    };
  });
  return { stage: "plan", status, findings: [...findings, ...suppressed], verifications: [], fix_not_landed };
}

function HasReviewerEvidence_(json) {
  return ["residual_risks", "testing_gaps"].some(
    (k) => Array.isArray(json?.[k]) && json[k].some((x) => String(x ?? "").trim().length >= 20),
  );
}

export function ImportCeFindings(json) {
  const raw = Array.isArray(json) ? json : Array.isArray(json?.findings) ? json.findings : null;
  if (!raw) throw new ImportError("ce-findings: expected a findings array");
  let status = REVIEW_STATUSES.has(json?.status) ? json.status : "ok";
  if (json?.engine_missing === true) status = "infra_failure";
  const failed = Array.isArray(json?.failed_reviewers) ? json.failed_reviewers : [];
  if (status === "ok" && raw.length === 0 && failed.length > 0 && !HasReviewerEvidence_(json)) status = "reviewer_failure";
  const findings = raw.map((f, i) => {
    if (!IsObject_(f) || !f.file || !Number.isInteger(Number(f.line))) throw new ImportError(`ce-findings: finding ${i} lacks file/line`);
    const reviewers = Array.isArray(f.reviewers) ? f.reviewers.map(String) : [];
    const line = Number(f.line);
    return {
      stage: "code",
      severity: Severity_(f.severity, `ce-findings: finding ${i}`),
      category: CategoryFor_(reviewers, CODE_REVIEWER_CATEGORY),
      anchor: { kind: "code", file: String(f.file), start: line, end: Number(f.end_line ?? line) },
      title: String(f.title ?? "(untitled)"),
      claim: f.detail ?? null,
      failure_scenario: f.detail ?? null,
      evidence: [`${f.file}:${line}`],
      confidence: typeof f.confidence === "number" ? f.confidence : null,
      reviewers,
      autofix_class: f.autofix_class ?? null,
      owner: f.owner ?? null,
      pre_existing: IsTrue(f.pre_existing),
      trace: [],
      iron_law: MentionsIronLaw(f.title, f.detail),
      initial_status: "open",
    };
  });
  return { stage: "code", status, findings, verifications: [] };
}

function ValidateAnchor_(a, where) {
  if (a?.kind === "code" && typeof a.file === "string" && Number.isInteger(a.start)) return;
  if (a?.kind === "doc" && typeof a.section === "string") return;
  throw new ImportError(`${where}: invalid anchor`);
}

export function ImportNormalized(json) {
  if (!IsObject_(json)) throw new ImportError("normalized: expected an object");
  const status = json.status ?? "ok";
  if (!REVIEW_STATUSES.has(status)) throw new ImportError(`normalized: unknown status ${status}`);
  // A completed review must state its findings, even an empty list: a review that lost them (or renamed the key)
  // would otherwise read as clean and confirm every open fix by absence.
  const findings = ArrayField_(json, "findings", "normalized", { required: status === "ok" }).map((f, i) => {
    const where = `normalized: finding ${i}`;
    const severity = Severity_(f.severity, where);
    if (typeof f.title !== "string" || !f.title) throw new ImportError(`${where} lacks title`);
    ValidateAnchor_(f.anchor, where);
    if (f.confidence != null && typeof f.confidence !== "number") throw new ImportError(`${where} confidence must be a number`);
    return {
      ...f,
      severity,
      category: NormalizeCategory(f.category),
      evidence: StringList_(f.evidence, `${where} evidence`),
      reviewers: StringList_(f.reviewers, `${where} reviewers`),
      trace: StringList_(f.trace, `${where} trace`),
      pre_existing: IsTrue(f.pre_existing),
      iron_law: f.iron_law === true || MentionsIronLaw(f.title, f.claim, f.failure_scenario),
      initial_status: "open",
      prior_title: PriorTitle_(f.prior_title, where),
    };
  });
  const verifications = ArrayField_(json, "verifications", "normalized").map((v, i) => {
    if (typeof v?.id !== "string" || !VERDICTS.has(v.verdict)) throw new ImportError(`normalized: verification ${i} invalid`);
    const basis = v.basis ?? "reviewer";
    if (!BASES.has(basis)) throw new ImportError(`normalized: verification ${i} has unknown basis ${basis}`);
    return { id: v.id, verdict: v.verdict, basis, evidence: v.evidence ?? null };
  });
  return { stage: json.stage ?? null, status, findings, verifications };
}

export function ImportFixResult(json) {
  if (!IsObject_(json)) throw new ImportError("fix: expected an object");
  // Required even when empty: a fix result that lost its dispositions (or misspelled the key) must not record nothing
  // silently and leave every blocker as it was.
  const dispositions = ArrayField_(json, "dispositions", "fix", { required: true }).map((d, i) => {
    if (typeof d?.id !== "string" || !DISPOSITIONS.has(d.disposition)) throw new ImportError(`fix: disposition ${i} invalid`);
    return {
      id: d.id,
      disposition: d.disposition,
      rationale: d.rationale ?? null,
      change_ref: d.change_ref ?? null,
      test_ref: d.test_ref ?? null,
      summary: d.summary ?? null,
    };
  });
  const moved_anchors = ArrayField_(json, "moved_anchors", "fix").map((m, i) => {
    ValidateAnchor_(m?.from, `fix: moved_anchors ${i} from`);
    ValidateAnchor_(m?.to, `fix: moved_anchors ${i} to`);
    return { id: typeof m.id === "string" ? m.id : null, from: m.from, to: m.to };
  });
  return { dispositions, moved_anchors };
}
