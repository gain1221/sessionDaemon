// web/server/services/node-event-publish-policy.mjs
//
// Outgoing node-event publish policy (spec 2026-11-07-relay-write-amplification-
// log-noise-design §4.3):
//
//   1. Content-hash dedupe — an identical payload for the same
//      (type, sessionId) is not republished inside the dedupe window. The
//      observed duplicate pattern is a full session-snapshot (~674KB) reposted
//      every ~10 minutes with unchanged content (42-55 repeats/day).
//   2. Large-payload gzip — plaintext JSON above the threshold is gzipped
//      BEFORE encryption. The consumer detects the gzip magic after decrypt
//      (node-view-decrypt.mjs), so the wire schema is unchanged.
//
// Pure + injectable (now/gzip) so the policy is unit-testable without timers.

import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

export const DEFAULT_NODE_EVENT_DEDUPE_MS = 60 * 60 * 1000; // 60 min
export const DEFAULT_NODE_EVENT_GZIP_MIN_BYTES = 4096;
const DEFAULT_MAX_ENTRIES = 512;

function ParseNonNegative_(raw, fallback) {
  // 0 is meaningful (disables dedupe); negative/NaN/undefined fall back.
  const n = typeof raw === "number" ? raw : Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function ParsePositive_(raw, fallback) {
  const n = typeof raw === "number" ? raw : Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function NewNodeEventPublishPolicy({
  dedupe_window_ms,
  gzip_min_bytes,
  max_entries,
  now = Date.now,
  gzip = gzipSync,
} = {}) {
  const dedupe_window_ms_ = ParseNonNegative_(dedupe_window_ms, DEFAULT_NODE_EVENT_DEDUPE_MS);
  const gzip_min_bytes_ = ParsePositive_(gzip_min_bytes, DEFAULT_NODE_EVENT_GZIP_MIN_BYTES);
  const max_entries_ = ParsePositive_(max_entries, DEFAULT_MAX_ENTRIES);
  // key -> { hash, at }. Insertion order = last-publish order only when we
  // delete + re-set on every publish; we do (Map preserves insertion order,
  // so the first key IS the oldest publish).
  const cache_ = new Map();

  function EvictOldest_() {
    while (cache_.size > max_entries_) {
      const oldest = cache_.keys().next();
      if (oldest.done) break;
      cache_.delete(oldest.value);
    }
  }

  /**
   * @param {string} type        node-event type (whitelist or reply type)
   * @param {string|null} session_id
   * @param {string} json        already-serialized plaintext payload
   * @param {{dedupe?: boolean, defer_large?: boolean}} [opts]  dedupe:false bypasses the content-hash
   *   dedupe (user-action replies such as `error` must surface every time);
   *   gzip still applies. Default true.
   * @returns {{skip: true} | {buffer: Buffer, compress?: boolean}}
   */
  function Process(type, session_id, json, { dedupe = true, defer_large = false } = {}) {
    const key = `${type}\u0000${session_id ?? ""}`;
    const raw = Buffer.from(json, "utf8");
    const at = now();

    if (dedupe && dedupe_window_ms_ > 0) {
      const hash = createHash("sha256").update(raw).digest("hex");
      const prev = cache_.get(key);
      if (prev && prev.hash === hash && at - prev.at < dedupe_window_ms_) {
        return { skip: true };
      }
      // Refresh recency so the eviction order tracks publish order.
      cache_.delete(key);
      cache_.set(key, { hash, at });
      EvictOldest_();
    }

    if (defer_large && raw.length >= 64 * 1024) return { buffer: raw, compress: raw.length >= gzip_min_bytes_ };
    return { buffer: raw.length >= gzip_min_bytes_ ? gzip(raw) : raw };
  }

  return {
    Process,
    Forget: event => cache_.delete(`${event.type}\u0000${event.sessionId ?? ""}`),
    Reset: () => cache_.clear(),
  };
}