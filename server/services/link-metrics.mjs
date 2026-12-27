// One bounded rollup per process, never tokens, paths, account IDs or payloads.
import { NewLatencyHistogram_ } from "./latency-histogram.mjs";

const counts = new Map();
let version = "unknown";
export function SetLinkVersion(value) {
  version = /^\d+\.\d+\.\d+$/.test(value) ? value : "unknown";
}
let timer;
let loopMax = 0;
let previous = 0;
let started = 0;
export function LinkMetric(name, ms = 0) {
  if (process.env.SESSIONDAE_LINK_METRICS === "0") return;
  if (!counts.has(name) && counts.size >= 64) name = "other";
  const stat = counts.get(name) ?? { n: 0, max_ms: 0, hist: NewLatencyHistogram_() };
  stat.n++;
  if (typeof ms === "number" && Number.isFinite(ms)) {
    stat.max_ms = Math.max(stat.max_ms, Math.round(ms));
    stat.hist.Observe_(ms);
  }
  counts.set(name, stat);
  if (timer) return;
  started = previous = performance.now();
  timer = setInterval(() => {
    const now = performance.now();
    loopMax = Math.max(loopMax, now - previous - 1000);
    previous = now;
    if (now - started < 30000) return;
    if (!counts.size) {
      clearInterval(timer);
      timer = null;
      return;
    }
    console.info(
      "[link-metrics]",
      JSON.stringify({
        utc: new Date().toISOString(),
        version,
        uptime_s: Math.round(process.uptime()),
        loop_max_ms: Math.round(loopMax),
        samples: Object.fromEntries([...counts].map(([key, stat]) => {
          const snap = stat.hist.Snapshot_();
          return [key, { n: stat.n, max_ms: stat.max_ms, p50_ms: snap.p50_ms, p95_ms: snap.p95_ms, p99_ms: snap.p99_ms }];
        })),
      }),
    );
    counts.clear();
    loopMax = 0;
    started = now;
  }, 1000);
  timer.unref?.();
}

// The samples of the current window, as a copy — the rollup keeps counting.
export function LinkMetricsSnapshot_() {
  const out = {};
  for (const [key, stat] of counts) {
    const snap = stat.hist.Snapshot_();
    out[key] = { n: stat.n, max_ms: stat.max_ms, p50_ms: snap.p50_ms, p95_ms: snap.p95_ms, p99_ms: snap.p99_ms };
  }
  return out;
}

export function TrackSocket(socket, segment) {
  const started = performance.now();
  let opened = started,
    down = started,
    lastPing = 0;
  const connected = () => {
    opened = performance.now();
    lastPing = 0;
    LinkMetric(`${segment}.open`, opened - down);
  };
  const ping = () => {
    const now = performance.now();
    if (lastPing) LinkMetric(`${segment}.ping_interval`, now - lastPing);
    lastPing = now;
  };
  const closed = (reason) => {
    down = performance.now();
    const type = [
      "ping timeout",
      "transport error",
      "transport close",
      "io client disconnect",
      "io server disconnect",
    ].includes(reason)
      ? reason
      : "other";
    LinkMetric(`${segment}.close.${type}`, down - opened);
    if (lastPing) LinkMetric(`${segment}.ping_age`, down - lastPing);
  };
  socket.on("connect", connected);
  socket.on("disconnect", closed);
  socket.io?.on?.("ping", ping);
  return () => {
    socket.off?.("connect", connected);
    socket.off?.("disconnect", closed);
    socket.io?.off?.("ping", ping);
  };
}
