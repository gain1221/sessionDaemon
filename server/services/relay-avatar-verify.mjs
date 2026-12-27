// web/server/services/relay-avatar-verify.mjs
//
// Single source for relay avatar enrichment (spec
// 2026-11-03-login-avatar-vanish-design §5.2): the 60s wall-clock cooldown
// table plus the POST {relay}/v1/auth/relay/device/verify fetch.
//
// Consumers:
//   - routes/auth-api.mjs EnrichAvatarFromRelay_ (standalone credential
//     store; cooldown key = account_id || email)
//   - routes/auth-api.mjs portal /api/auth/status branch (identity pool;
//     cooldown key = email)
//
// Spec §12 decision: both arms share this one module-level cooldown map.
// Key namespaces differ (immutable account ids vs email addresses) and do
// not collide in practice.

export const AVATAR_ENRICHMENT_COOLDOWN_MS = 60_000;
export const AVATAR_ENRICHMENT_FETCH_TIMEOUT_MS = 5_000;
// Boundary defense (compromised-relay hardening, spec §5.2): cap accepted
// field lengths. An oversized or wrong-typed field is treated as null.
export const AVATAR_URL_MAX_LENGTH = 2048;
export const DISPLAY_NAME_MAX_LENGTH = 256;

// Module-level: cooldown key (account_id || email) -> last_attempt_ms.
const avatar_enrichment_cooldown_ = new Map();

export function IsAvatarEnrichmentCoolingDown_(key, now_ms = Date.now()) {
  if (!key) return false;
  const last = avatar_enrichment_cooldown_.get(key);
  if (!last) return false;
  return now_ms - last < AVATAR_ENRICHMENT_COOLDOWN_MS;
}

export function ArmAvatarEnrichmentCooldown_(key, now_ms = Date.now()) {
  if (key) avatar_enrichment_cooldown_.set(key, now_ms);
}

export function _ResetAvatarEnrichmentCooldownForTests_() {
  avatar_enrichment_cooldown_.clear();
}

// POST {server_url}/v1/auth/relay/device/verify with Bearer token.
// Returns {avatar_url, display_name} on success, null on any failure (network /
// non-200 / missing or oversized avatar_url). Never throws.
//
// Spec §5.2 step 3/4: enrichment SUCCEEDS only when a valid avatar_url is
// obtained. A display_name-only "success" would write back without setting
// avatar_url, so the next status poll would re-enter enrichment forever (no
// cooldown armed on the non-null path) — a hidden churn bug. Return null
// here when avatar_url is missing/oversized → cooldown arms, original
// credential returned as-is. Display_name piggybacks only when avatar_url
// is also valid.
export async function FetchRelayVerifyAvatar_({
  server_url,
  token,
  fetch_impl,
  timeout_ms = AVATAR_ENRICHMENT_FETCH_TIMEOUT_MS,
}) {
  const url = `${server_url}/v1/auth/relay/device/verify`;
  let resp;
  try {
    resp = await fetch_impl(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeout_ms),
    });
  } catch {
    return null;
  }
  if (!resp.ok) return null;
  let body;
  try { body = await resp.json(); } catch { return null; }
  const user = body?.user && typeof body.user === "object" ? body.user : {};
  const raw_avatar = typeof user.avatarUrl === "string" ? user.avatarUrl : null;
  const avatar_url = raw_avatar !== null && raw_avatar.length > 0 && raw_avatar.length <= AVATAR_URL_MAX_LENGTH
    ? raw_avatar : null;
  const raw_name = typeof user.displayName === "string" ? user.displayName : null;
  const display_name = raw_name !== null && raw_name.length > 0 && raw_name.length <= DISPLAY_NAME_MAX_LENGTH
    ? raw_name : null;
  if (!avatar_url) return null;
  return { avatar_url, display_name };
}