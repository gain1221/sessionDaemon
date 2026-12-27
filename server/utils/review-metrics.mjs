// web/server/utils/review-metrics.mjs — convergence metrics from the ledger projection (recorded first; rules come later).

import { StageDecisions, StageFindings } from "./review-ledger.mjs";
import { IsBlockingKind, MergeGateConfig } from "./review-gate.mjs";

const COUNTED = ["fixed", "verified", "reopened", "rejected", "deferred"];

function Ratio_(n, d) {
  return d > 0 ? Math.round((n / d) * 1000) / 1000 : null;
}

function Bump_(obj, key, n = 1) {
  obj[key] = (obj[key] ?? 0) + n;
}

function Row_(rows, round) {
  if (!rows.has(round)) {
    rows.set(round, {
      round,
      opened: 0,
      opened_blocking: 0,
      fixed: 0,
      verified: 0,
      verified_blocking: 0,
      reopened: 0,
      reopened_blocking: 0,
      rejected: 0,
      deferred: 0,
      suppressed: 0,
      decisions: [],
    });
  }
  return rows.get(round);
}

export function StageMetrics(p, stage, config = MergeGateConfig()) {
  const findings = StageFindings(p, stage);
  const decisions = StageDecisions(p, stage);
  const rows = new Map();
  const by_status = {};
  const by_category = {};
  const verified_basis = {};
  const critic = {};
  const scope_deferrals = {};
  const human_findings = {};
  let entered = 0;
  let verified = 0;
  let fixed = 0;
  let merges = 0;

  for (const f of findings) {
    const blocking = IsBlockingKind(f, stage, config);
    const first = f.history?.[0];
    // Findings deferred on arrival (C2/C3/C7) never entered the blocking set.
    const entered_blocking = blocking && (first?.to === "open" || first?.to === "fixed");
    Bump_(by_status, f.status);
    const cat = (by_category[f.category ?? "unknown"] ??= { total: 0, dismissed: 0 });
    cat.total += 1;
    if (f.status === "rejected" || f.status === "deferred") cat.dismissed += 1;
    if (f.status === "verified") Bump_(verified_basis, f.verified_basis ?? "reviewer");
    for (const r of f.critic ?? []) Bump_(critic, r.rule);
    if (first?.rule) Bump_(scope_deferrals, first.rule);
    merges += f.merge_count ?? 0;
    if (entered_blocking) {
      entered += 1;
      if (f.status === "verified") verified += 1;
      if (f.status === "fixed") fixed += 1;
    }

    const opened = Row_(rows, f.round_opened);
    opened.opened += 1;
    if (entered_blocking) opened.opened_blocking += 1;
    for (const h of (f.history ?? []).slice(1)) {
      if (!COUNTED.includes(h.to)) continue;
      const row = Row_(rows, h.round);
      row[h.to] += 1;
      if (blocking && (h.to === "verified" || h.to === "reopened")) row[`${h.to}_blocking`] += 1;
      if (h.by === "human") Bump_(human_findings, h.to);
    }
  }
  for (const s of p.suppressed.filter((x) => x.stage === stage)) Row_(rows, s.round).suppressed += 1;

  const escalations = {};
  const retries = {};
  const human_rulings = {};
  for (const d of decisions) {
    Row_(rows, d.round).decisions.push(`${d.decision}:${d.reason}`);
    if (d.by === "human") Bump_(human_rulings, d.reason);
    else if (d.decision === "ESCALATE") Bump_(escalations, d.reason);
    else if (d.decision === "RETRY") Bump_(retries, d.reason);
  }
  const suppressed = {};
  for (const s of p.suppressed.filter((x) => x.stage === stage)) Bump_(suppressed, s.rule ?? "unknown");
  for (const row of Object.values(by_category)) row.dismissal_ratio = Ratio_(row.dismissed, row.total);

  const per_round = [...rows.values()]
    .sort((a, b) => a.round - b.round)
    .map((r) => ({
      ...r,
      // After round 1 a new blocking finding was either missed earlier or introduced by a fix; both mean the loop is not closing.
      introduced_blocking: r.round >= 2 ? r.opened_blocking + r.reopened_blocking : null,
    }));
  const total = findings.length;
  const dismissed = (by_status.rejected ?? 0) + (by_status.deferred ?? 0);
  const last = decisions.at(-1);
  return {
    stage,
    outcome: last ? `${last.decision}:${last.reason}` : null,
    rounds_used: decisions.reduce((n, d) => Math.max(n, d.round), 0),
    findings: { total, by_status, entered_blocking: entered },
    resolution_rate: Ratio_(verified, entered),
    resolved_or_fixed_rate: Ratio_(verified + fixed, entered),
    dismissal_ratio: Ratio_(dismissed, total),
    by_category,
    verified_basis,
    calibration: { critic, scope_deferrals, suppressed, merges },
    escalations,
    retries,
    human: { rulings: human_rulings, findings: human_findings },
    per_round,
  };
}

export function LedgerMetrics(p, config = MergeGateConfig()) {
  const stages = [...new Set([...Object.values(p.findings).map((f) => f.stage), ...p.decisions.map((d) => d.stage)])];
  return Object.fromEntries(stages.map((s) => [s, StageMetrics(p, s, config)]));
}
