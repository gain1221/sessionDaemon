// One per standalone node. Machine and viewer have distinct authenticated
// sockets, never a shared packet buffer. Only transport recovery is coordinated.
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { LinkMetric } from './link-metrics.mjs';

function NetworkKey_() {
  // Local comparison only. Never include interface names or addresses in logs.
  return Object.values(networkInterfaces()).flat().filter(a => !a.internal)
    .map(a => a.address).sort().join(';');
}

const CLOSE_REASONS = {
  'ping timeout': 'ping_timeout',
  'transport close': 'transport_close',
  'transport error': 'transport_error',
  'io client disconnect': 'client_disconnect',
  'io server disconnect': 'server_disconnect',
};
const TRACE_WINDOW_MS = 300_000;
const SIGNAL_THRESHOLD_MS = 5000;
function TraceId_() { return randomBytes(16).toString('hex'); }

export function NewRelayLinkSupervisor({ now = Date.now, monotonic = () => performance.now(), random = Math.random,
  evidence, build, network = NetworkKey_, later = setTimeout, cancel = clearTimeout, metric = LinkMetric } = {}) {
  let previous = now(), lastNetwork, lastDial = -Infinity;
  const links = new Map();
  // Random, ephemeral process-local pairing token. Neither host addresses nor
  // machine identity leave the node. Relay limits exported tags to time buckets.
  const pair = TraceId_();
  function sampleLink(since, baseline) {
    let summary;
    try { summary = evidence?.(since); } catch { summary = { sample: 'failed' }; }
    let changed = false;
    try { changed = baseline !== undefined && network() !== baseline; } catch {}
    const sample = summary?.sample ?? 'unavailable';
    const loop_ms = summary?.loop_ms;
    const clock_ms = summary?.clock_ms;
    return { sample, loop_ms, clock_ms, network_change: changed,
      signal: clock_ms >= SIGNAL_THRESHOLD_MS ? 'clock_gap'
        : loop_ms >= SIGNAL_THRESHOLD_MS ? 'event_loop_stall'
          : changed ? 'network_change' : sample === 'sampled' ? 'no_local_signal' : 'unknown' };
  }
  function lane(name) {
    let failures = 0, downAt, opened, lastPing, lastPingMono, retry, grace, current, previousLoss;
    let retryAt, accelerateRetry, accelerationUsed = false;
    const clear = () => {
      if (retry) cancel(retry);
      if (grace) cancel(grace);
      retry = grace = accelerateRetry = null;
    };
    function schedule(dial) {
      if (retry) return;
      downAt ??= now();
      // Reset only on sustained ping traffic, not a TCP open or a laptop
      // sleeping through the stability threshold. Keep jitter at the cap.
      const base = Math.min(30000, 3000 * 2 ** Math.min(failures++, 4));
      const delay = Math.round(base * (0.8 + random() * 0.2));
      const run = () => {
        const wait = 500 - (now() - lastDial);
        if (wait > 0 && wait <= 500) return arm(wait);
        retry = accelerateRetry = null;
        lastDial = now();
        metric(`${name}.retry`, lastDial - downAt);
        try { dial(); } catch { schedule(dial); }
      };
      function arm(ms) {
        retryAt = now() + ms;
        retry = later(run, ms);
        retry.unref?.();
      }
      accelerateRetry = () => {
        // A changed interface can restore a path while transport backoff
        // still has many seconds left. Advance one already-budgeted dial;
        // an unstable network cannot replenish the budget or bypass auth.
        if (accelerationUsed || retryAt - now() < 5000) return;
        accelerationUsed = true;
        cancel(retry);
        arm(500 + Math.round(random() * 500));
      };
      arm(delay);
    }
    function bind(socket) {
      current?.detach();
      clear();
      const id = TraceId_();
      let live = false;
      let baseline;
      let reportedLoss;
      const open = () => {
        clear();
        live = true;
        try { baseline = network(); } catch {}
        opened = lastPing = now();
        lastPingMono = monotonic();
        if (downAt != null) metric(`${name}.recovery`, opened - downAt);
        downAt = null;
        previousLoss = null;
      };
      const recordLoss = (reason) => {
        if (!live) return;
        live = false;
        const at = monotonic();
        // A reconnect may be much later than the original diagnostic window.
        // Freeze the evidence at loss, and carry it across failed attempts.
        previousLoss = { id, at, reason, ...sampleLink(lastPingMono, baseline) };
      };
      const disconnect = reason => recordLoss(Object.hasOwn(CLOSE_REASONS, reason) ? CLOSE_REASONS[reason] : 'other');
      const ping = () => {
        const t = now();
        if (t - lastPing > 45000 || t < lastPing) opened = t;
        lastPing = t;
        lastPingMono = monotonic();
        try { baseline = network(); } catch {}
        if (t - opened >= 30000) {
          failures = 0;
          accelerationUsed = false;
        }
        if (grace) cancel(grace);
        grace = null;
      };
      const detach = () => {
        socket.off?.('connect', open);
        socket.off?.('disconnect', disconnect);
        socket.io?.off?.('ping', ping);
        if (grace) cancel(grace);
        grace = null;
        current = null;
      };
      const check = changed => {
        // The regular Engine.IO heartbeat is the probe. Never add a ping per
        // session or tear down a healthy socket merely because the host woke.
        if (!socket.connected || grace || !socket.io?.on || lastPing == null) return;
        const age = now() - lastPing;
        if (age >= 0 && age < (changed ? 15000 : 60000)) return;
        const owner = current;
        grace = later(() => {
          grace = null;
          if (current !== owner || !socket.connected) return;
          metric(`${name}.stale`, now() - lastPing);
          recordLoss('stale_transport');
          try { socket.disconnect(); } catch { metric(`${name}.disconnect_error`); }
        }, 18000);
        grace.unref?.();
      };
      current = { detach, check, plannedDeparture: () => recordLoss('release') };
      opened = lastPing = now();
      socket.on('connect', open);
      socket.on('disconnect', disconnect);
      socket.io?.on?.('ping', ping);
      return {
        auth() {
          reportedLoss = previousLoss;
          let previous;
          if (reportedLoss) {
            const elapsed_ms = Math.max(0, Math.round(monotonic() - reportedLoss.at));
            const { at, id: priorId, ...loss } = reportedLoss;
            previous = elapsed_ms > TRACE_WINDOW_MS ? { ...loss, censored: true } : { ...loss, id: priorId, elapsed_ms };
          }
          return { v: 1, id, pair, ...(build ? { build } : {}), ...(previous ? { previous } : {}) };
        },
        readyMs() {
          if (!live || !reportedLoss) return null;
          const duration = Math.round(monotonic() - reportedLoss.at);
          return duration >= 0 && duration <= TRACE_WINDOW_MS ? duration : null;
        }
      };
    }
    const link = { bind, schedule, pending: () => !!retry, clear,
      check(changed, networkChanged) {
        if (networkChanged) accelerateRetry?.();
        current?.check(changed);
      },
      plannedDeparture: () => current?.plannedDeparture(),
      stop() { current?.detach(); clear(); failures = 0; accelerationUsed = false; downAt = null; previousLoss = null; } };
    links.set(name, link);
    return link;
  }
  return {
    machine: lane('machine'), viewer: lane('node-viewer'),
    check() {
      const t = now(), gap = t - previous;
      previous = t;
      const clockChanged = gap >= 45000 || gap < 0;
      let networkChanged = false;
      if (clockChanged) metric('host.clock_gap', Math.max(0, gap));
      try {
        const key = network();
        if (lastNetwork !== undefined && key !== lastNetwork) {
          networkChanged = true;
          metric('host.network_change');
        }
        lastNetwork = key;
      } catch { /* network enumeration is best effort */ }
      for (const link of links.values()) link.check(clockChanged || networkChanged, networkChanged);
    },
  };
}
