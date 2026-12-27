// web/server/services/latency-histogram.mjs
//
// Issue #116-4: a fixed-bucket latency histogram with bounded state
// (bounds.length + 1 counters). Percentiles report the upper bound of the
// bucket the rank falls in; a sample past the last bound is reported as the
// observed maximum. Non-finite, negative and non-number samples are ignored.

export const DEFAULT_LATENCY_BOUNDS_ = [25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000];

export function NewLatencyHistogram_(bounds = DEFAULT_LATENCY_BOUNDS_) {
  const edges = Array.isArray(bounds)
    ? bounds.filter((b) => typeof b === "number" && Number.isFinite(b) && b > 0).slice().sort((a, b) => a - b)
    : [];
  const counts = new Array(edges.length + 1).fill(0);
  let n = 0;
  let max_ms = 0;

  function Observe_(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return;
    n++;
    if (ms > max_ms) max_ms = ms;
    let i = 0;
    while (i < edges.length && ms > edges[i]) i++;
    counts[i]++;
  }

  function Quantile_(p) {
    if (n === 0) return 0;
    const rank = Math.ceil(p * n);
    let seen = 0;
    for (let i = 0; i < counts.length; i++) {
      seen += counts[i];
      if (seen >= rank) return Math.round(i < edges.length ? edges[i] : max_ms);
    }
    return Math.round(max_ms);
  }

  function Snapshot_() {
    return {
      n,
      max_ms: Math.round(max_ms),
      p50_ms: Quantile_(0.5),
      p95_ms: Quantile_(0.95),
      p99_ms: Quantile_(0.99),
    };
  }

  function Reset_() {
    counts.fill(0);
    n = 0;
    max_ms = 0;
  }

  return { Observe_, Snapshot_, Reset_ };
}
