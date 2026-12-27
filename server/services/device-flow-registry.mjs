// web/server/services/device-flow-registry.mjs
//
// In-flight device-flow registry (spec 2026-10-21 §4.2b, §5 #13).
//
// `device_code` travels through the relay's public SSE path, so it is NOT a
// secret. The browser that called `/api/auth/device/start` also receives a
// server-generated `client_secret` (never through relay, never on disk) and
// `/api/auth/device/complete` requires BOTH factors. This map is the
// `device_code → { client_secret, created_at, expires_at, verdict }` record
// set backing that check, plus the verdict slot the background SSE
// subscription writes when relay terminal lands.
//
// Process-local by design: in-flight flows are short-lived (10 min default)
// and a restart means the browser re-runs start; nothing here is persisted.
//
// The verdict is stored on the record, never returned by the SSE/status path —
// only `/complete` (after both factors match) may read it.

import { timingSafeEqual } from "node:crypto";

export const DEVICE_FLOW_DEFAULT_TTL_MS = 10 * 60 * 1000;

// Default in-flight cap. Existing imports of MAX_INFLIGHT_FLOWS_ keep
// resolving (alias below); new callers should pass `max_inflight` per-register.
export const DEFAULT_MAX_INFLIGHT_FLOWS_ = 32; // evict oldest on overflow

// Portal default (MR-1 m1t3): the progressive 600-user rollout can spike
// first-login concurrent device flows past 32; portal registers with this cap.
export const PORTAL_MAX_INFLIGHT_FLOWS_ = 64;

// Backward-compat alias for pre-configurable-cap imports. Prefer passing
// `max_inflight` to RegisterDeviceFlow_ over reading this constant.
export const MAX_INFLIGHT_FLOWS_ = DEFAULT_MAX_INFLIGHT_FLOWS_;

// device_code → record. Map preserves insertion order = registration order,
// so "oldest" = first key.
const flows = new Map();

// Warn-once flag for invalid `max_inflight` values. Reset by
// _ResetDeviceFlowsForTests_ so each test starts with a clean warn slate.
let warned_invalid_max_inflight_ = false;

// Resolve a per-register cap. undefined ⇒ DEFAULT; positive integer ⇒ as-is;
// any other value ⇒ DEFAULT + warn-once. Never throws — registration must
// survive a misconfigured cap (the caller maps the symptom to a 503-equivalent
// upstream, not to a registry crash).
function ResolveMaxInflight_(max_inflight) {
  if (max_inflight === undefined) return DEFAULT_MAX_INFLIGHT_FLOWS_;
  if (Number.isInteger(max_inflight) && max_inflight > 0) return max_inflight;
  if (!warned_invalid_max_inflight_) {
    warned_invalid_max_inflight_ = true;
    console.warn(
      `[device-flow-registry] invalid max_inflight=${JSON.stringify(max_inflight)}, ` +
      `falling back to default ${DEFAULT_MAX_INFLIGHT_FLOWS_}`
    );
  }
  return DEFAULT_MAX_INFLIGHT_FLOWS_;
}

// Registration: sweep expired first (stale entries are not "in-flight" and
// must never push a live flow out of the cap), then refresh recency for a
// re-registered code (delete + re-insert, so the fresh record is newest), then
// evict oldest while at the cap. Re-registration replaces the whole record —
// a stale verdict from the previous attempt can never be replayed.
//
// `max_inflight` (optional) overrides the in-flight cap for this register;
// portal uses PORTAL_MAX_INFLIGHT_FLOWS_, default callers omit it.
export function RegisterDeviceFlow_(device_code, { client_secret, ttl_ms = DEVICE_FLOW_DEFAULT_TTL_MS, now_ms = Date.now(), max_inflight } = {}) {
  SweepDeviceFlows_(now_ms);
  const cap = ResolveMaxInflight_(max_inflight);
  flows.delete(device_code);
  while (flows.size >= cap) {
    flows.delete(flows.keys().next().value);
  }
  const record = { client_secret, created_at: now_ms, expires_at: now_ms + ttl_ms, verdict: null };
  flows.set(device_code, record);
  return record;
}

// Lookup for `/complete`: expired ⇒ swept + null (fail closed). `>=` on
// expires_at — the flow is dead at its expiry instant, same convention as the
// cookie verifier.
export function GetDeviceFlow_(device_code, now_ms = Date.now()) {
  SweepDeviceFlows_(now_ms);
  return flows.get(device_code) ?? null;
}

// Timing-safe secret compare. Byte-length mismatch, missing record/secrets, or
// non-string input all return false WITHOUT throwing (the caller maps false to
// a 401). Length is inherently observable here; the values are not.
export function CheckDeviceFlowSecret_(record, presented) {
  const expected = record && typeof record === "object" ? record.client_secret : undefined;
  if (typeof expected !== "string" || typeof presented !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(presented, "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// Terminal verdict from the background SSE subscription (fire-and-forget):
// `{ ok, code, email }`. Returns whether a live record absorbed it; unknown /
// already-swept codes are a no-op (never resurrect a flow).
export function RecordDeviceFlowVerdict_(device_code, verdict) {
  const record = flows.get(device_code);
  if (record === undefined) return false;
  record.verdict = verdict;
  return true;
}

// Removes every entry with `expires_at <= now_ms`; returns the removed count.
export function SweepDeviceFlows_(now_ms = Date.now()) {
  let removed = 0;
  for (const [device_code, record] of flows) {
    if (record.expires_at <= now_ms) {
      flows.delete(device_code);
      removed++;
    }
  }
  return removed;
}

export function _ResetDeviceFlowsForTests_() {
  flows.clear();
  warned_invalid_max_inflight_ = false;
}