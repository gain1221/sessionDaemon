// web/server/utils/review-finding.mjs — shared finding predicates: severity order, categories and the C0 non-blocking rule.

export const SEVERITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 };

export const KNOWN_CATEGORIES = new Set([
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
  "style",
  "wording",
]);

export function MoreSevere(a, b) {
  return (SEVERITY_RANK[a] ?? 9) <= (SEVERITY_RANK[b] ?? 9) ? a : b;
}

export function IsMoreSevere(a, b) {
  return (SEVERITY_RANK[a] ?? 9) < (SEVERITY_RANK[b] ?? 9);
}

// Reviewer spellings vary ("Security", "data-loss"). Anything outside the known set is unknown, and an unknown
// category stays blocking, so a typo can never turn a blocker into an implementation note.
export function NormalizeCategory(c) {
  if (c == null) return null;
  const v = String(c).trim().toLowerCase().replace(/[\s-]+/g, "_");
  return KNOWN_CATEGORIES.has(v) ? v : null;
}

// Only an explicit yes counts: the string "false" is truthy, and must not mark a blocker as pre-existing.
export function IsTrue(v) {
  return v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
}

// C0, defined once for the whole chain; same rule as the PR review "actionable" filter.
export function IsNonBlocking(f) {
  return f.pre_existing === true || f.autofix_class === "advisory" || f.owner === "release";
}
