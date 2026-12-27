// web/server/utils/review-critic.mjs — deterministic calibration of reviewer findings before they enter the ledger.

import { FindMatch } from "./review-identity.mjs";
import { AnchorFullyResolved, InChangedRegions } from "./review-regions.mjs";
import { IsMoreSevere, IsNonBlocking, NormalizeCategory, SEVERITY_RANK } from "./review-finding.mjs";

export { IsNonBlocking };

export const QUALITY_CATEGORIES = new Set(["security", "correctness", "data_loss", "feasibility", "consistency"]);
const STYLE_CATEGORIES = new Set(["style", "wording"]);

export function HasTrace(f) {
  return (Array.isArray(f.trace) && f.trace.length > 0) || QUALITY_CATEGORIES.has(NormalizeCategory(f.category));
}

export function IsCorroborated(f, { min_confidence = 75, min_reviewers = 2 } = {}) {
  if (f.refutation === "refuted") return false;
  if (f.refutation === "survived") return true;
  if ((f.reviewers?.length ?? 0) >= min_reviewers) return true;
  // Unknown confidence stays blocking, like unknown categories in the gate: a schema without scores must not fail open.
  return typeof f.confidence !== "number" || f.confidence >= min_confidence;
}

// C7 may call a document finding "outside the changed region" only when every part of its anchor names a heading of
// the current document. An anchor it cannot fully place has no known location, so the finding stays in scope.
function UnknownDocAnchor_(anchor, doc_sections) {
  if (anchor?.kind !== "doc" || !Array.isArray(doc_sections)) return false;
  return !AnchorFullyResolved(anchor.section, doc_sections);
}

// Identity rules (C4/C5) run before scope rules (C2/C3/C7) so duplicates merge instead of piling up as deferrals.
export function ClassifyFinding(finding, ctx) {
  const {
    stage,
    round,
    existing = [],
    mr_regions = null,
    round_regions = null,
    doc_sections = null,
    require_trace = false,
    similarity = 0.5,
    line_tolerance = 3,
    corroboration = null,
  } = ctx;
  const reasons = [];
  let severity = finding.severity;
  const category = NormalizeCategory(finding.category);
  const non_blocking = IsNonBlocking(finding);
  if (non_blocking) reasons.push({ rule: "C0", note: "pre_existing / advisory / owner=release" });
  // C8 promotes what the reviewer already rated blocking; it never turns a P2/P3 mention into a blocker.
  const iron_law = finding.iron_law === true || category === "data_loss";
  if (iron_law && severity === "P1") {
    severity = "P0";
    reasons.push({ rule: "C8", note: "iron-law / data-loss risk" });
  }
  if ((severity === "P0" || severity === "P1") && (!finding.evidence?.length || !finding.failure_scenario)) {
    severity = "P2";
    reasons.push({ rule: "C1", note: "P0/P1 without evidence or failure scenario" });
  }
  // Missing an iron-law risk costs far more than one extra round, so C1b never downgrades one.
  if (corroboration?.enabled && !iron_law && (severity === "P0" || severity === "P1") && !IsCorroborated(finding, corroboration)) {
    severity = "P2";
    reasons.push({ rule: "C1b", note: "single low-confidence report without refutation check" });
  }
  if (STYLE_CATEGORIES.has(category) && SEVERITY_RANK[severity] < SEVERITY_RANK.P3) {
    severity = "P3";
    reasons.push({ rule: "C6", note: "style / wording" });
  }
  const base = { severity, non_blocking, reasons };

  let relates_to = null;
  const match = FindMatch({ ...finding, stage }, existing, { similarity, line_tolerance });
  if (match) {
    const m = existing.find((x) => x.id === match.id);
    if (m.status === "rejected" || m.status === "deferred") {
      // Deferred earlier in this same round (a scope rule on another copy): a duplicate, not a re-raise.
      if (m.round_closed === round) return { ...base, action: "merge", matched_id: m.id, rule: "C5" };
      // Reporting a dismissed problem as more severe than before is new information, not a re-raise.
      if (!finding.new_evidence && !IsMoreSevere(severity, m.severity)) return { ...base, action: "suppress", matched_id: m.id, rule: "C4" };
      relates_to = m.id;
    } else if (m.status === "fixed" || m.status === "verified") {
      // Only a report that would itself block reopens a fix, and never one a test confirmed (a test outranks a reviewer).
      const blocking_grade = (severity === "P0" || severity === "P1") && !non_blocking;
      const test_confirmed = m.status === "verified" && m.verified_basis === "test";
      if (!blocking_grade || test_confirmed) return { ...base, action: "merge", matched_id: m.id, rule: "C5" };
      return { ...base, action: "reopen", matched_id: m.id, rule: "C5" };
    } else {
      return { ...base, action: "merge", matched_id: m.id, rule: "C5" };
    }
  }

  // P0 is exempt from every scope rule: a blocker that is out of scope or outside the diff is still a blocker.
  const exempt = severity === "P0";
  if (require_trace && !exempt && !HasTrace(finding)) {
    return { ...base, action: "defer", rule: "C2", relates_to, defer_reason: "out_of_scope" };
  }
  if (stage === "code" && Array.isArray(mr_regions) && !exempt && !InChangedRegions(finding.anchor, mr_regions, line_tolerance)) {
    return { ...base, action: "defer", rule: "C3", relates_to, defer_reason: "pre_existing" };
  }
  if (round >= 2 && Array.isArray(round_regions) && !exempt && !UnknownDocAnchor_(finding.anchor, doc_sections) && !InChangedRegions(finding.anchor, round_regions, line_tolerance)) {
    return { ...base, action: "defer", rule: "C7", relates_to, defer_reason: "outside_changed_region" };
  }
  return { ...base, action: "open", rule: null, relates_to };
}
