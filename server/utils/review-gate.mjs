// web/server/utils/review-gate.mjs — pure convergence gate: PASS / PASS_WITH_DEFERRALS / CONTINUE / RETRY / ESCALATE.

import { NormalizeCategory } from "./review-finding.mjs";

const DEFAULT_GATE_CONFIG = {
  max_rounds: { spec: 2, plan: 2, code: 3, arch: 1 },
  blocking_severities: { spec: ["P0", "P1"], plan: ["P0", "P1"], code: ["P0", "P1"], arch: ["P0"] },
  blocking_categories: { plan: ["security", "correctness", "feasibility", "data_loss"] },
  corroboration: { enabled: true, min_confidence: 75, min_reviewers: 2 },
  infra_retries: 2,
  malformed_retries: 1,
  stage_max_wall_min: { spec: 50, plan: 50, code: 75, arch: 40 },
  stage_max_cost_usd: null,
  doc_rewrite_ratio: 0.5,
  title_similarity: 0.5,
  line_tolerance: 3,
  require_trace: false,
  score_gate: { enabled: false, threshold: 8 },
};

function IsPlainObject_(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function DeepMerge_(base, override) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(override ?? {})) {
    out[k] = IsPlainObject_(v) && IsPlainObject_(out[k]) ? DeepMerge_(out[k], v) : structuredClone(v);
  }
  return out;
}

export function MergeGateConfig(override = {}) {
  return DeepMerge_(DEFAULT_GATE_CONFIG, override);
}

function ByIdNumber_(a, b) {
  const n = (id) => Number(/-(\d+)$/.exec(id)?.[1] ?? 0);
  return n(a) - n(b) || String(a).localeCompare(String(b));
}

// Severity/category test regardless of status; unknown categories stay blocking.
export function IsBlockingKind(f, stage, config) {
  const severities = config.blocking_severities?.[stage] ?? ["P0", "P1"];
  if (f.non_blocking || !severities.includes(f.severity)) return false;
  if (f.severity === "P0") return true;
  const categories = config.blocking_categories?.[stage];
  const category = NormalizeCategory(f.category);
  if (!Array.isArray(categories) || category == null) return true;
  return categories.includes(category);
}

// Open for the gate: open or reopened — and an unmet acceptance criterion a fix claims to have fixed, until a run of
// the acceptance shows it met (long-task spec §4.6): a fixer's word does not close what a check found.
export function IsActive(f) {
  return f.status === "open" || f.status === "reopened" || (Boolean(f.acceptance) && f.status === "fixed");
}

export function IsBlocking(f, stage, config) {
  return IsActive(f) && IsBlockingKind(f, stage, config);
}

// Reopens after a human ruling; without history (or before any ruling) the projection's total counts.
function ReopensSince_(f, human_seq) {
  if (!human_seq || !Array.isArray(f.history)) return f.reopen_count ?? 0;
  return f.history.filter((h) => h.to === "reopened" && h.seq > human_seq).length;
}

export function Decide({
  stage,
  round,
  findings,
  config = MergeGateConfig(),
  review = { status: "ok" },
  budget = {},
  score = null,
  infra_retries_used = 0,
  malformed_retries_used = 0,
  grants = {},
  human_seq = 0,
}) {
  const Result = (decision, reason, extra = {}) => ({
    decision,
    reason,
    stage,
    round,
    next_round: decision === "CONTINUE" ? round + 1 : null,
    blocking_ids: [],
    defer_ids: [],
    ...extra,
  });
  const extra = { rounds: 0, wall_min: 0, cost_usd: 0, ...grants };
  const active = findings.filter(IsActive);
  const blocking = active.filter((f) => IsBlockingKind(f, stage, config));
  const blocking_ids = blocking.map((f) => f.id).sort(ByIdNumber_);
  // Every escalation names the open blockers, whatever its reason: a human must see them before waiving anything.
  const Escalate = (reason) => Result("ESCALATE", reason, { blocking_ids });

  const max_wall = config.stage_max_wall_min?.[stage];
  if (max_wall != null && budget.elapsed_min != null && budget.elapsed_min > max_wall + extra.wall_min) {
    return Escalate("budget_exhausted");
  }
  if (config.stage_max_cost_usd != null && budget.cost_usd != null && budget.cost_usd > config.stage_max_cost_usd + extra.cost_usd) {
    return Escalate("budget_exhausted");
  }
  if (review.status === "infra_failure") {
    return infra_retries_used < config.infra_retries ? Result("RETRY", "infra_unavailable") : Escalate("infra_unavailable");
  }
  if (review.status === "reviewer_failure") {
    if (review.malformed && malformed_retries_used < config.malformed_retries) return Result("RETRY", "malformed_output");
    return Escalate("reviewers_failed");
  }

  if (blocking.length === 0) {
    if (config.score_gate?.enabled && score != null && score < config.score_gate.threshold) {
      return Escalate("score_below_threshold");
    }
    const defer_ids = active.map((f) => f.id).sort(ByIdNumber_);
    return defer_ids.length === 0
      ? Result("PASS", "clean")
      : Result("PASS_WITH_DEFERRALS", "non_blocking_only", { defer_ids });
  }
  if (blocking.some((f) => f.needs_human)) return Escalate("needs_human");
  if (round >= (config.max_rounds?.[stage] ?? 2) + extra.rounds) return Escalate("round_cap");
  if (round >= 2) {
    const progressed = findings.some(
      (f) => f.verified_round === round && f.round_opened < round && IsBlockingKind(f, stage, config),
    );
    if (!progressed) return Escalate("no_progress");
  }
  if (blocking.some((f) => ReopensSince_(f, human_seq) >= 2)) return Escalate("oscillation");
  return Result("CONTINUE", "blocking_remaining", { blocking_ids });
}
