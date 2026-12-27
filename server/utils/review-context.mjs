// web/server/utils/review-context.mjs — windowed ledger summaries: next-round prompt context and escalation briefs.

import { ExpectedRound, StageDecisions, StageFindings } from "./review-ledger.mjs";
import { IsActive, IsBlocking, IsBlockingKind, MergeGateConfig } from "./review-gate.mjs";
import { SEVERITY_RANK } from "./review-finding.mjs";

// Reasons whose decision carries a meaningful blocking_ids list (budget / failure escalations skip the count).
const COUNTED_REASONS = new Set(["clean", "non_blocking_only", "blocking_remaining", "needs_human", "round_cap", "no_progress", "oscillation"]);

function IdNumber_(id) {
  return Number(/-(\d+)$/.exec(String(id ?? ""))?.[1] ?? 0);
}

function ById_(a, b) {
  return IdNumber_(a.id) - IdNumber_(b.id);
}

function BySeverity_(a, b) {
  return (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || ById_(a, b);
}

function Brief_(f) {
  return { id: f.id, severity: f.severity, category: f.category ?? null, title: f.title, anchor: f.anchor };
}

// Fixes that a later verdict or re-report sent back: what was tried, and the evidence that it did not hold.
export function FailedAttempts(f) {
  const out = [];
  let pending = null;
  for (const h of f.history ?? []) {
    if (h.to === "fixed") {
      pending = { round: h.round, change_ref: h.reason ?? null, summary: h.summary ?? null };
    } else if (h.to === "reopened") {
      if (pending) out.push({ ...pending, reopened_round: h.round, evidence: h.evidence ?? [] });
      pending = null;
    } else if (h.to !== "verified") {
      pending = null;
    }
  }
  return out;
}

function Cap_(list, n) {
  return { items: list.slice(0, n), omitted: Math.max(0, list.length - n) };
}

// What the next reviewer / fixer needs from the ledger; older history stays in the ledger, not in the prompt.
export function BuildContext(p, stage, { config = MergeGateConfig(), window = 2, max_items = 20 } = {}) {
  const findings = StageFindings(p, stage);
  const last = StageDecisions(p, stage).at(-1) ?? null;
  const round = ExpectedRound(p, stage).expected ?? null;
  const horizon = (round ?? (last ? last.round + 1 : 1)) - window;

  const blocking = findings
    .filter((f) => IsBlocking(f, stage, config))
    .sort(BySeverity_)
    .map((f) => ({
      ...Brief_(f),
      status: f.status,
      failure_scenario: f.failure_scenario ?? null,
      needs_human: Boolean(f.needs_human),
      failed_attempts: FailedAttempts(f),
    }));
  // A reviewer verifies a fix by ID; an acceptance criterion is verified by the next run of the acceptance only.
  const pending = findings
    .filter((f) => f.status === "fixed" && !f.acceptance)
    .sort(ById_)
    .map((f) => {
      const fix = (f.history ?? []).filter((h) => h.to === "fixed").at(-1);
      return { ...Brief_(f), fixed_round: fix?.round ?? null, change_ref: fix?.reason ?? null, test_ref: f.test_ref ?? null };
    });
  const closed = findings
    .filter((f) => (f.status === "rejected" || f.status === "deferred") && (f.round_closed ?? 0) >= horizon)
    .sort(ById_)
    .map((f) => {
      const h = (f.history ?? []).at(-1);
      return { ...Brief_(f), status: f.status, by: h?.by ?? null, reason: h?.reason ?? f.defer_reason ?? h?.rule ?? null };
    });
  const non_blocking_open = findings.filter((f) => (f.status === "open" || f.status === "reopened") && !IsBlocking(f, stage, config)).length;

  const b = Cap_(blocking, max_items);
  const v = Cap_(pending, max_items);
  const c = Cap_(closed, max_items);
  return {
    stage,
    round,
    last_decision: last ? { decision: last.decision, reason: last.reason, round: last.round, by: last.by ?? "gate" } : null,
    blocking: b.items,
    pending_verification: v.items,
    do_not_reraise: c.items,
    non_blocking_open,
    // Where the last fix went beyond the findings it was handed (spec §4.3 / §4.6); those areas are reviewed this round.
    fix_outside_targets: last?.fix_outside_targets ?? null,
    omitted: { blocking: b.omitted, pending_verification: v.omitted, do_not_reraise: c.omitted },
  };
}

function AnchorText_(a) {
  if (a?.kind === "code") return a.end != null && a.end !== a.start ? `${a.file}:${a.start}-${a.end}` : `${a.file}:${a.start}`;
  if (a?.kind === "doc") return `§ ${a.section}`;
  if (a?.kind === "acceptance") return `acceptance ${a.ac}`;
  return "(no anchor)";
}

export function RenderContextMarkdown(ctx) {
  const out = [`## Review ledger — ${ctx.stage}${ctx.round != null ? `, round ${ctx.round}` : " (stage ended)"}`];
  const d = ctx.last_decision;
  if (d) out.push(`Last decision: ${d.decision} (${d.reason}) at round ${d.round}${d.by === "human" ? " by a human" : ""}`);
  const More = (n) => (n > 0 ? [`- … ${n} more in the ledger`] : []);

  out.push("", "### Open blocking findings — fix these");
  if (ctx.blocking.length === 0) out.push("- none");
  for (const f of ctx.blocking) {
    out.push(`- **${f.id}** ${f.severity}${f.category ? ` [${f.category}]` : ""} ${f.title} — ${AnchorText_(f.anchor)}`);
    if (f.failure_scenario) out.push(`  - Failure scenario: ${f.failure_scenario}`);
    if (f.needs_human) out.push("  - Disputed; waiting for a human ruling");
    for (const a of f.failed_attempts) {
      const what = [a.change_ref, a.summary].filter(Boolean).join(": ") || "fix";
      const why = a.evidence.length ? `: ${a.evidence.join("; ")}` : "";
      out.push(`  - Tried in round ${a.round} (${what}); reopened in round ${a.reopened_round}${why}`);
    }
  }
  out.push(...More(ctx.omitted.blocking));

  out.push("", "### Fixed, awaiting verification — answer verified / not_fixed by ID");
  if (ctx.pending_verification.length === 0) out.push("- none");
  for (const f of ctx.pending_verification) {
    const refs = [f.change_ref, f.test_ref && `test ${f.test_ref}`].filter(Boolean).join(", ");
    out.push(`- **${f.id}** ${f.title} — ${AnchorText_(f.anchor)}${refs ? ` (${refs})` : ""}`);
  }
  out.push(...More(ctx.omitted.pending_verification));

  if (ctx.fix_outside_targets?.length) {
    out.push("", "### Changed outside the findings the fix was given — reviewed this round");
    for (const r of ctx.fix_outside_targets) out.push(`- ${AnchorText_(r)}`);
  }

  out.push("", "### Do not re-raise without new evidence");
  if (ctx.do_not_reraise.length === 0) out.push("- none");
  for (const f of ctx.do_not_reraise) out.push(`- ${f.id} (${f.status}${f.reason ? `: ${f.reason}` : ""}) ${f.title}`);
  out.push(...More(ctx.omitted.do_not_reraise));

  if (ctx.non_blocking_open > 0) out.push("", `Non-blocking open findings: ${ctx.non_blocking_open} (not listed)`);
  return out.join("\n");
}

// The ledger rendered as ce-doc-review's `<prior-decisions>` block (its SKILL.md "Decision primer"), so a reviewer
// that only takes a primer still learns what earlier rounds fixed, rejected or kept on record, and does the semantic
// matching a deterministic matcher cannot do safely: a reworded re-raise of a known problem. Each rejected-class entry
// says when raising it again is still worth it (new evidence, or a severity at which the gate would act), because the
// gate treats such a re-raise as new information (§4.2). What ce-doc-review still drops (R29) or flags (R30) comes
// back through the result file's `suppressed` and `fix_not_landed` lists, so the gate, not the filter, decides.
const DEFER_REASONS = {
  out_of_scope: "it is not traced to the requirement contract",
  pre_existing: "it lies outside this change (pre-existing)",
  outside_changed_region: "it lies outside the sections changed this round",
};
const PRIMER_SNIPPET_CHARS = 120;
const SEVERITY_ORDER = ["P0", "P1", "P2", "P3"];

function PrimerText_(s) {
  return (
    String(s ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      // A title cannot close the block early.
      .replace(/</g, "‹")
      .replace(/>/g, "›")
  );
}

// First evidence quote, cut at a word boundary near 120 characters (SKILL.md: the overlap check needs it). Counted in
// code points, so an emoji at the cut is not split into a lone surrogate.
function Snippet_(f) {
  const chars = Array.from(String(f.evidence?.[0] ?? "").replace(/\s+/g, " ").trim());
  if (chars.length <= PRIMER_SNIPPET_CHARS) return PrimerText_(chars.join(""));
  const cut = chars.slice(0, PRIMER_SNIPPET_CHARS).join("");
  const space = cut.lastIndexOf(" ");
  return PrimerText_(space > PRIMER_SNIPPET_CHARS / 2 ? cut.slice(0, space) : cut);
}

function PrimerSection_(a) {
  if (a?.kind === "doc") return PrimerText_(a.section);
  if (a?.kind === "code") return a.end != null && a.end !== a.start ? `${a.file}:${a.start}-${a.end}` : `${a.file}:${a.start}`;
  if (a?.kind === "acceptance") return `acceptance ${a.ac}`;
  return "(no location)";
}

// The first severity at which a re-raise would make the gate act: C4 lets a rejected or deferred finding back when
// the report is more severe, and a merged report lifts an open one; either way only a blocking severity changes the
// outcome. Below that, only new evidence is worth a re-raise.
function ReraiseHint_(f, stage, config) {
  const more_severe = SEVERITY_ORDER.slice(0, Math.max(0, SEVERITY_ORDER.indexOf(f.severity))).reverse();
  const act = more_severe.find((s) => IsBlockingKind({ ...f, severity: s, non_blocking: false }, stage, config));
  if (!act) return "raise it again only with new evidence";
  return `raise it again only with new evidence, or if you rate it ${act}${act === "P0" ? "" : " or higher"}`;
}

export function BuildDecisionPrimer(p, stage, { config = MergeGateConfig() } = {}) {
  const rounds = new Map();
  const Add = (round, kind, f, text) => {
    if (!rounds.has(round)) rounds.set(round, { applied: [], rejected: [] });
    rounds.get(round)[kind].push({ id: f.id, text });
  };
  // One entry per finding, for the decision that stands now: a fix that was reopened is an open problem again, not
  // an applied one, and the reviewer should look at it afresh.
  for (const f of StageFindings(p, stage)) {
    const head = `- ${PrimerSection_(f.anchor)}: "${PrimerText_(f.title)}"`;
    const evidence = `  Evidence: "${Snippet_(f)}"`;
    const Last = (to) => (f.history ?? []).filter((h) => h.to === to).at(-1);
    const When = (h) => h?.round ?? f.round_closed ?? f.round_opened;
    if (f.status === "fixed" || f.status === "verified") {
      const h = Last("fixed");
      const who = (f.reviewers ?? []).join("+") || "reviewer";
      if (h) Add(h.round, "applied", f, [`${head} (${who}, ${f.confidence ?? "unknown"})`, evidence]);
    } else if (f.status === "rejected") {
      const h = Last("rejected");
      const why = PrimerText_(h?.reason) || "no reason provided";
      Add(When(h), "rejected", f, [`${head} — Skipped because ${why}; ${ReraiseHint_(f, stage, config)}`, evidence]);
    } else if (f.status === "deferred") {
      const h = Last("deferred");
      const why = PrimerText_(h?.reason ?? (h?.rule === "non_blocking_only" ? "it does not block this stage" : DEFER_REASONS[f.defer_reason])) || "no reason provided";
      Add(When(h), "rejected", f, [`${head} — Deferred to Open Questions because ${why}; ${ReraiseHint_(f, stage, config)}`, evidence]);
    } else if ((f.status === "open" || f.status === "reopened") && !IsBlocking(f, stage, config)) {
      // Open but non-blocking: on record, and not worth another round unless the problem got worse.
      const hint = ReraiseHint_(f, stage, config);
      Add(f.round_opened, "rejected", f, [`${head} — Acknowledged without applying because it does not block the ${stage} stage; ${hint}`, evidence]);
    }
  }
  const out = ["<prior-decisions>"];
  if (rounds.size === 0) {
    const done = StageDecisions(p, stage).at(-1)?.round ?? 1;
    out.push(done <= 1 ? "Round 1 — no prior decisions." : `Rounds 1–${done} — no prior decisions.`);
  }
  const groups = [];
  for (const round of [...rounds.keys()].sort((a, b) => a - b)) {
    for (const kind of ["applied", "rejected"]) {
      const entries = rounds.get(round)[kind].sort(ById_);
      if (entries.length === 0) continue;
      groups.push([`Round ${round} — ${kind} (${entries.length} ${entries.length === 1 ? "entry" : "entries"}):`, ...entries.flatMap((e) => e.text)].join("\n"));
    }
  }
  out.push(groups.join("\n\n"));
  out.push("</prior-decisions>");
  return out.filter((l) => l !== "").join("\n");
}

export function HumanOptions(last) {
  const retry = last.review_status != null && last.review_status !== "ok";
  return [
    {
      action: "continue",
      effect: retry
        ? "re-run this round's review; the automatic retry budget starts over"
        : "one more fix/review round (+1 to the round cap); clears needs_human flags",
      requires: last.reason === "budget_exhausted" ? ["--extra-min N or --extra-cost-usd N"] : [],
    },
    { action: "pass", effect: "end the stage; every open finding is deferred under a waiver", requires: [] },
    { action: "defer", effect: "waive specific findings; the stage stays where it is", requires: ["--ids"] },
    { action: "reject", effect: "mark specific findings invalid", requires: ["--ids"] },
    { action: "cancel", effect: "end the stage without passing", requires: [] },
  ];
}

// What a human needs to rule on an escalation without reading the ledger.
export function BuildEscalation(p, stage, decision) {
  const ids = new Set(decision.blocking_ids ?? []);
  const blocking = StageFindings(p, stage)
    .filter((f) => ids.has(f.id))
    .sort(BySeverity_)
    .map((f) => ({
      ...Brief_(f),
      status: f.status,
      // A human rules on the escalation from this brief, without opening the ledger.
      failure_scenario: f.failure_scenario ?? null,
      reopen_count: f.reopen_count ?? 0,
      needs_human: Boolean(f.needs_human),
      dispute: f.dispute ?? null,
      failed_attempts: FailedAttempts(f),
      history: (f.history ?? []).map((h) => ({ round: h.round, to: h.to, by: h.by, ...(h.reason ? { reason: h.reason } : {}) })),
    }));
  const decisions = StageDecisions(p, stage);
  let fewest = null;
  for (const d of decisions) {
    if (d.by === "human" || !COUNTED_REASONS.has(d.reason)) continue;
    if (!fewest || d.blocking_ids.length <= fewest.blocking_ids.length) fewest = d;
  }
  // Unmet acceptance criteria by AC: whatever the ruling, a long task does not deliver while one is unmet (long-task
  // spec §4.6).
  const unmet = StageFindings(p, stage)
    .filter((f) => f.acceptance && IsActive(f))
    .map((f) => f.acceptance)
    .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  return {
    reason: decision.reason,
    round: decision.round,
    blocking,
    ...(unmet.length ? { acceptance_not_met: unmet } : {}),
    fix_outside_targets: decision.fix_outside_targets ?? null,
    best: {
      last_good_ref: decisions.filter((d) => d.best_ref).at(-1)?.best_ref ?? null,
      fewest_blocking_round: fewest?.round ?? null,
      fewest_blocking: fewest ? fewest.blocking_ids.length : null,
    },
    options: HumanOptions(decision),
  };
}
