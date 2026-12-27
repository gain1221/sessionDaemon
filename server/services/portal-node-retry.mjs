// Old tabs fetch /api/agents on *open*, before the roster gate closes the WS.
// Throttle their upgrades, not HTTP permissions or live connections. A protocol
// marker can skip pacing, NEVER login, Origin, membership or the node gate.
import { LinkMetric } from './link-metrics.mjs';

// Wait before the next upgrade after the 1st, 2nd, … consecutive denial of
// one account + target. Denials add up across windows: a window that expires
// without the target becoming visible starts the next rung instead of
// restarting (issue #114 — an old page otherwise reopens every 30s forever).
export const LEGACY_RETRY_LADDER_MS = [10_000, 20_000, 40_000, 80_000, 160_000, 300_000];
export const LEGACY_RETRY_MAX_MS = LEGACY_RETRY_LADDER_MS.at(-1);
// A target nobody is dialing for this long is forgiven its rung.
export const LEGACY_RETRY_IDLE_MS = 15 * 60_000;

export function NewPortalNodeRetry({ now = Date.now, capacity = 2048 } = {}) {
  const entries = new Map();
  const key = (email, id) => JSON.stringify([email, id]);
  function beforeUpgrade(req) {
    const email = req.gate_auth?.email;
    if (!email) return 0;
    const url = new URL(req.url, 'http://localhost');
    const match = url.pathname.match(/^\/node\/([^/]+)\/ws$/);
    if (!match) return 0;
    req.nodeHelloAware = url.searchParams.get('node_link') === '2';
    if (req.nodeHelloAware) return 0;
    const id = decodeURIComponent(match[1]);
    const state = entries.get(key(email, id));
    if (!state) return 0;
    const remaining = state.until - now();
    if (remaining <= 0) return 0;
    if (remaining > LEGACY_RETRY_MAX_MS) {
      entries.delete(key(email, id));
      return 0;
    }
    LinkMetric('browser.legacy_limited');
    return Math.ceil(remaining / 1000);
  }
  function denied(email, id, aware) {
    LinkMetric(aware ? 'browser.denied_v2' : 'browser.denied_unmarked');
    if (aware || id.length > 256) return;
    const k = key(email, id), t = now();
    const prev = entries.get(k);
    const count = prev && t - prev.last <= LEGACY_RETRY_IDLE_MS ? prev.count + 1 : 1;
    const rung = Math.min(count, LEGACY_RETRY_LADDER_MS.length);
    entries.delete(k);
    entries.set(k, { count: rung, last: t, until: t + LEGACY_RETRY_LADDER_MS[rung - 1] });
    if (entries.size > capacity) entries.delete(entries.keys().next().value);
  }
  return { beforeUpgrade, denied, allow: (email, id) => entries.delete(key(email, id)) };
}
