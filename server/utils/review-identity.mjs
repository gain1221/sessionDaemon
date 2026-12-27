// web/server/utils/review-identity.mjs — decide whether a reported finding is one the ledger already knows.

import { createHash } from "node:crypto";
import { SectionMatches } from "./review-regions.mjs";
import { IsNonBlocking, MoreSevere } from "./review-finding.mjs";

// CJK Unified Ideographs (incl. Extension A) and CJK Compatibility Ideographs.
const CJK_RUN_RE = /[㐀-鿿豈-﫿]+/g;

export function NormalizeText(s) {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function TitleTokens(s) {
  const t = NormalizeText(s);
  const tokens = new Set();
  for (const w of t.match(/[a-z0-9_]+/g) ?? []) if (w.length >= 2) tokens.add(w);
  for (const run of t.match(CJK_RUN_RE) ?? []) {
    if (run.length === 1) tokens.add(run);
    for (let i = 0; i + 1 < run.length; i++) tokens.add(run.slice(i, i + 2));
  }
  return tokens;
}

export function TitleSimilarity(a, b) {
  const x = TitleTokens(a);
  const y = TitleTokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter++;
  return inter / (x.size + y.size - inter);
}

export function AnchorKey(anchor) {
  if (!anchor) return "none";
  if (anchor.kind === "code") return `code:${anchor.file}:${anchor.start}-${anchor.end ?? anchor.start}`;
  if (anchor.kind === "doc") return `doc:${NormalizeText(anchor.section)}`;
  return "none";
}

export function AnchorsOverlap(a, b, tolerance = 3) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "code") {
    if (a.file !== b.file) return false;
    const a_end = a.end ?? a.start;
    const b_end = b.end ?? b.start;
    return a.start <= b_end + tolerance && b.start <= a_end + tolerance;
  }
  if (a.kind === "doc") {
    if (NormalizeText(a.section) === NormalizeText(b.section)) return true;
    return SectionMatches(a.section, b.section) || SectionMatches(b.section, a.section);
  }
  return false;
}

// A fingerprint (set by deterministic checks such as the plan precheck) is an exact identity and wins over content.
export function ContentKey(f) {
  const raw = f.fingerprint
    ? `${f.stage}|fp:${f.fingerprint}`
    : `${f.stage}|${f.category ?? ""}|${AnchorKey(f.anchor)}|${NormalizeText(f.title)}`;
  return createHash("sha256").update(raw).digest("hex");
}

function Union_(a, b) {
  return [...new Set([...(a ?? []), ...(b ?? [])])];
}

// Several reviewers reporting the same thing in one round collapse into one finding. Collapsing must never weaken
// it: the most severe report wins, an iron-law claim survives, one blocking copy outweighs pre_existing / advisory
// ones, an unknown confidence (which C1b treats as corroborated) wins over any score, a refutation the report
// survived counts, new evidence from any copy counts, and an open copy outweighs one that says "already applied".
export function DedupSameRound(findings) {
  const by_key = new Map();
  for (const f of findings) {
    const key = ContentKey(f);
    const prev = by_key.get(key);
    if (!prev) {
      by_key.set(key, { ...f, reviewers: [...(f.reviewers ?? [])], evidence: [...(f.evidence ?? [])] });
      continue;
    }
    prev.reviewers = Union_(prev.reviewers, f.reviewers);
    prev.evidence = Union_(prev.evidence, f.evidence);
    prev.confidence = prev.confidence == null || f.confidence == null ? null : Math.max(prev.confidence, f.confidence);
    prev.severity = MoreSevere(prev.severity, f.severity);
    prev.iron_law = Boolean(prev.iron_law || f.iron_law);
    prev.new_evidence = Boolean(prev.new_evidence || f.new_evidence);
    prev.refutation =
      prev.refutation === "survived" || f.refutation === "survived"
        ? "survived"
        : prev.refutation === "refuted" && f.refutation === "refuted"
          ? "refuted"
          : null;
    if (f.initial_status === "open") prev.initial_status = "open";
    if (IsNonBlocking(prev) && !IsNonBlocking(f)) {
      Object.assign(prev, { pre_existing: f.pre_existing, autofix_class: f.autofix_class, owner: f.owner });
    }
    prev.failure_scenario = prev.failure_scenario || f.failure_scenario;
    prev.trace = Union_(prev.trace, f.trace);
  }
  return [...by_key.values()];
}

// relates_to / distinct_from name a different problem (spec §4.2 split_from), so neither is ever a match.
// same_as is the reviewer's own statement that a report is a known finding (by ID, or by the exact title of a
// prior-decisions entry the gate resolved to an ID); it outranks every inference below. There is deliberately no
// looser deterministic link: matching on a shared reference name or shared evidence quotes merged different problems
// in calibration and review, and C4 then suppressed a blocker as a "re-raise".
export function FindMatch(finding, candidates, { similarity = 0.5, line_tolerance = 3 } = {}) {
  if (finding.same_as) {
    const c = candidates.find((x) => x.id === finding.same_as && x.stage === finding.stage);
    if (c) return { id: c.id, via: "explicit", score: 1 };
  }
  if (finding.fingerprint) {
    const c = candidates.find((x) => x.fingerprint === finding.fingerprint && x.stage === finding.stage);
    if (c) return { id: c.id, via: "fingerprint", score: 1 };
  }
  let best = null;
  for (const c of candidates) {
    if (c.stage !== finding.stage) continue;
    // Templated titles from one deterministic check look alike; differing fingerprints mean different problems.
    if (finding.fingerprint && c.fingerprint) continue;
    if (c.id === finding.distinct_from || c.id === finding.relates_to) continue;
    if (finding.category && c.category && finding.category !== c.category) continue;
    const anchors = [c.anchor, ...(c.aliases ?? [])];
    if (!anchors.some((a) => AnchorsOverlap(finding.anchor, a, line_tolerance))) continue;
    const score = TitleSimilarity(finding.title, c.title);
    if (score >= similarity && (!best || score > best.score)) best = { id: c.id, via: "similarity", score };
  }
  return best;
}
