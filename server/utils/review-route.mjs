// web/server/utils/review-route.mjs — deterministic quick/full review routing from change size and risk (feeds dev-cycle --quick).

import { posix } from "node:path";
import { ParseUnifiedDiff, SplitSections } from "./review-regions.mjs";
import { ExtractPlanRefs } from "./review-precheck.mjs";

// Markers are case-insensitive substrings. Paths cover the CLAUDE.md iron law (session persistence and migration)
// and the other surfaces where a mistake reaches users directly: install/update/release, credentials, wire protocol.
export const DEFAULT_ROUTE_CONFIG = {
  quick_max_files: 3,
  quick_max_lines: 150,
  quick_max_units: 2,
  risky_paths: [
    "services/session-",
    "session-store",
    "storage",
    "gen0-",
    "history-scanner",
    "transcript",
    "migration",
    "pty-lifecycle",
    // Startup resets stranded sessions and imports history before anything else runs.
    "web/server/index.mjs",
    "web/server/startup/",
    "runtime-roots",
    "auto-update",
    "installer",
    "package-all",
    "publish",
    "release",
    "versions/manifest.json",
    "bump-versions",
    "credential",
    "auth",
    "protocol.mjs",
  ],
  // Off by default: plans quote the iron law and its vocabulary as boilerplate, so free-text terms flag nearly every
  // plan. The files a plan touches (risky_paths) are the signal.
  risky_terms: [],
};

// Size and risk are about code; docs and tests are counted but do not push a change to the full route.
const DOC_RE = /(^|\/)docs\/|\.md$/i;
const TEST_RE = /(^|\/)(__tests__|tests?|e2e|spec)\/|\.(test|spec)\.[a-z]+$/i;
const UNIT_TITLE_RE = /^(?:t-[\w-]+|task\s*\d+|u-?\d+\b|unit\s*\d+|任务\s*\d+)/i;

function Config_(override) {
  return { ...DEFAULT_ROUTE_CONFIG, ...(override ?? {}) };
}

function Hits_(haystack, markers) {
  const h = haystack.toLowerCase();
  return markers.filter((m) => h.includes(String(m).toLowerCase()));
}

function Kind_(path) {
  return DOC_RE.test(path) ? "docs" : TEST_RE.test(path) ? "tests" : "code";
}

// Path-like words outside inline code spans (prose, file lists in code blocks); backticked ones are read with their cues.
function PlainPaths_(text) {
  const bare = String(text ?? "").replace(/`[^`\n]+`/g, " ");
  const out = new Set();
  for (const m of bare.matchAll(/(?:^|[\s(（"'|>:：])((?:[\w@.-]+\/)+[\w@-][\w@.-]*\.[A-Za-z0-9]{1,5})(?=$|[\s)）"'|,，。;；:：])/gm)) {
    const p = posix.normalize(m[1]);
    if (!p.startsWith("../")) out.add(p);
  }
  return [...out];
}

function Decision_(cfg, stats, extra_reasons = []) {
  const reasons = [];
  if (stats.risky.length) reasons.push(`touches risky paths: ${stats.risky.join(", ")}`);
  reasons.push(...extra_reasons);
  if (stats.files > cfg.quick_max_files) reasons.push(`${stats.files} code files > ${cfg.quick_max_files}`);
  if (stats.lines != null && stats.lines > cfg.quick_max_lines) reasons.push(`${stats.lines} changed code lines > ${cfg.quick_max_lines}`);
  return { route: reasons.length ? "full" : "quick", reasons, stats };
}

export function RouteDiff(diff_text, override) {
  const cfg = Config_(override);
  const stats = { files: 0, lines: 0, tests: 0, docs: 0, risky: [] };
  const risky = new Set();
  for (const d of ParseUnifiedDiff(diff_text)) {
    const kind = Kind_(d.new_path ?? d.old_path);
    if (kind !== "code") {
      stats[kind] += 1;
      continue;
    }
    stats.files += 1;
    stats.lines += d.hunks.reduce((n, h) => n + [...h.ops].filter((o) => o !== " ").length, 0);
    for (const p of [d.old_path, d.new_path]) if (p && Hits_(p, cfg.risky_paths).length) risky.add(p);
  }
  stats.risky = [...risky].sort();
  return Decision_(cfg, stats);
}

export function RoutePlan(plan_text, override) {
  const cfg = Config_(override);
  const units = SplitSections(plan_text).filter((s) => UNIT_TITLE_RE.test(s.title.replace(/[*_`]/g, "").trim())).length;
  const { refs, created_paths } = ExtractPlanRefs(plan_text);
  // Routing errs toward full: files named outside backticks or listed in code blocks count as touched too.
  const touched = new Set([...refs.filter((r) => r.kind === "path").map((r) => r.text), ...created_paths, ...PlainPaths_(plan_text)]);
  const code = [...touched].filter((p) => Kind_(p) === "code");
  const stats = {
    units,
    files: code.filter((p) => /\.\w+$/.test(p)).length,
    lines: null,
    risky: code.filter((p) => Hits_(p, cfg.risky_paths).length).sort(),
    terms: Hits_(String(plan_text ?? ""), cfg.risky_terms),
  };
  const extra = [];
  if (stats.terms.length) extra.push(`mentions risky areas: ${stats.terms.join(", ")}`);
  if (units > cfg.quick_max_units) extra.push(`${units} implementation units > ${cfg.quick_max_units}`);
  return Decision_(cfg, stats, extra);
}
