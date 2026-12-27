// web/server/services/relay-identity.mjs
// t-03 (spec §4.2 / §5 #7): the ONE place the login gate asks "who is this?".
// The email returned by relay's authenticated device verify is the identity
// authority — an email carried by the credential blob or by any caller is
// never trusted (the browser hand-off path is tamperable). Every failure
// fails closed with a machine-readable code; this module never throws.

import { RELAY_DEVICE_SERVER_URL } from "./relay-device-flow.mjs";

export const RELAY_VERIFY_TIMEOUT_MS = 5000;
export const RELAY_VERIFY_EMAIL_MAX_LENGTH = 320;

// Boundary defense (compromised-relay hardening — same rule as the avatar
// enrichment in routes/auth-api.mjs): oversized or wrong-typed fields degrade
// to null instead of flowing into the credential / owner claim.
const ID_MAX_LENGTH = 128;
const DISPLAY_NAME_MAX_LENGTH = 256;
const AVATAR_URL_MAX_LENGTH = 2048;

function OptionalString_(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function BoundedString_(value, max_length) {
  const s = OptionalString_(value);
  return s !== null && s.length <= max_length ? s : null;
}

/**
 * POST `${base}/v1/auth/relay/device/verify` — identical endpoint, method,
 * headers and body to `FetchRelayVerifyAvatar_` (services/relay-avatar-verify.mjs),
 * but consumed here as the identity authority rather than avatar enrichment.
 * Guest device tokens resolve on this same route; their response is rejected
 * as `relay_rejected` (a guest is not an owner).
 *
 * @param {{server_url?: string, token?: string, fetch_impl?: Function, timeout_ms?: number}} opts
 * @returns {Promise<{ok: true, identity: {id: string|null, email: string,
 *                    displayName: string|null, avatarUrl: string|null}}
 *                 | {ok: false, code: "relay_unreachable"|"relay_rejected"|"identity_email_missing"}>}
 */
export async function FetchRelayVerifyIdentity_({
  server_url,
  token,
  fetch_impl,
  timeout_ms = RELAY_VERIFY_TIMEOUT_MS,
} = {}) {
  const fetch_fn = fetch_impl || globalThis.fetch;
  const base = (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");

  let resp;
  try {
    resp = await fetch_fn(`${base}/v1/auth/relay/device/verify`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeout_ms),
    });
  } catch {
    // network failure / timeout / abort — relay never answered
    return { ok: false, code: "relay_unreachable" };
  }
  if (!resp?.ok) return { ok: false, code: "relay_rejected" };

  let body;
  try { body = await resp.json(); } catch { return { ok: false, code: "relay_rejected" }; }
  if (body?.ok !== true) return { ok: false, code: "relay_rejected" };

  const user = body.user && typeof body.user === "object" ? body.user : {};
  // The verify route is dual-purpose: guest device tokens resolve here too and
  // come back as `{ok:true, user:{email:"guest-<id>@guest.local", guest:true}}`
  // (relay/packages/relay-server/sources/app/api/routes/relayAuthRoutes.ts).
  // A guest is not an owner — fail closed before its placeholder email is
  // mistaken for an authoritative one.
  if (user.guest === true) return { ok: false, code: "relay_rejected" };

  const raw_email = typeof user.email === "string" ? user.email.trim() : "";
  const email = BoundedString_(raw_email, RELAY_VERIFY_EMAIL_MAX_LENGTH);
  if (!email) return { ok: false, code: "identity_email_missing" };

  return {
    ok: true,
    identity: {
      id: BoundedString_(user.id, ID_MAX_LENGTH),
      email,
      displayName: BoundedString_(user.displayName, DISPLAY_NAME_MAX_LENGTH),
      avatarUrl: BoundedString_(user.avatarUrl, AVATAR_URL_MAX_LENGTH),
    },
  };
}
