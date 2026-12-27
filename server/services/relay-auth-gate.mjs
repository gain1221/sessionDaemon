// web/server/services/relay-auth-gate.mjs
//
// HTTP and WebSocket origin gate.
//
// Post-canon (spec 2026-11-16 §3.4): the node no longer accepts Canon JWTs or
// canon cookies — identity is the relay device credential, enforced by the
// login gate (login-gate.mjs) and the per-route handlers. What remains here is
// the ORIGIN posture:
//
//   - No Origin header (loopback / local curl) → accepted as local.
//   - Same-origin browser requests (no Origin mismatch) → accepted as local.
//   - Any other origin → 403.
//
// Function names (ValidateRelayHttpRequest / ValidateRelayWsRequest) are kept
// to minimise churn at call sites.
//
// Credential values are never logged or returned in error responses.

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Return true if the request originated from a loopback address (127.x or ::1)
 * or has no Origin header.  This is a best-effort check; real IP pinning is the
 * caller's responsibility at the network boundary.
 *
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
export function IsLoopback_(req) {
  return !req.headers["origin"];
}

/**
 * Return true when the browser Origin matches the request target origin.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {string|undefined} origin
 * @returns {boolean}
 */
export function IsSameOriginBrowserRequest_(req, origin) {
  if (!origin) return false;
  try {
    const host = req.headers["host"];
    if (typeof host !== "string" || host.length === 0) return false;
    const origin_url = new URL(origin);
    const forwarded_proto = req.headers["x-forwarded-proto"];
    let protocols = new Set([req.socket?.encrypted ? "https:" : "http:"]);
    if (typeof forwarded_proto === "string") {
      const first_proto = forwarded_proto.split(",")[0].trim().toLowerCase();
      if (first_proto === "https" || first_proto === "http") {
        protocols = new Set([`${first_proto}:`]);
      }
    }

    for (const protocol of protocols) {
      if (origin_url.protocol !== protocol) continue;
      if (new URL(`${protocol}//${host}`).host === origin_url.host) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// URL redaction
// ---------------------------------------------------------------------------

/**
 * Return a copy of the URL string with sensitive query parameters
 * (canon_token / relay_token / relay_ticket) replaced by the literal string
 * "REDACTED".  All other query params and the rest of the URL are preserved.
 *
 * Safe to call even when the URL contains none of these params; the URL is
 * returned unchanged in that case.
 *
 * @param {string} url
 * @returns {string}
 */
// `canon_token` stays in the redact list: an old client may still send it and
// it must never appear in logs even though it is no longer honoured.
const REDACT_PARAMS = ["canon_token", "relay_token", "relay_ticket", "access_token"];
export function RedactRelayTicketFromUrl_(url) {
  if (typeof url !== "string") return url;
  let hits = false;
  for (const p of REDACT_PARAMS) { if (url.includes(p)) { hits = true; break; } }
  if (!hits) return url;
  try {
    const parsed = new URL(url, "ws://localhost");
    let changed = false;
    for (const p of REDACT_PARAMS) {
      if (parsed.searchParams.has(p)) {
        parsed.searchParams.set(p, "REDACTED");
        changed = true;
      }
    }
    if (!changed) return url;
    const had_host = url.startsWith("ws://") || url.startsWith("wss://")
      || url.startsWith("http://") || url.startsWith("https://");
    if (had_host) return parsed.toString();
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validate an incoming HTTP request's origin.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {object} [ctx]
 * @returns {Promise<{ ok: true, mode: "local" }
 *                  |{ ok: false, status: number, error: string }>}
 */
export async function ValidateRelayHttpRequest(req, ctx) {
  const origin = req.headers["origin"];

  // --- Local / loopback: no Origin header ---
  if (!origin) {
    return { ok: true, mode: "local" };
  }

  // --- Same-origin browser request: trusted (no cross-site exposure) ---
  if (IsSameOriginBrowserRequest_(req, origin)) {
    return { ok: true, mode: "local" };
  }

  // --- Cross-origin: reject ---
  return { ok: false, status: 403, error: "origin not allowed" };
}

// ---------------------------------------------------------------------------
// WebSocket gate
// ---------------------------------------------------------------------------

/**
 * Validate an incoming WebSocket upgrade request's origin. Socket credential
 * checks happen in the socket layer; this only enforces the origin posture.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {object} [ctx]
 * @returns {Promise<{ ok: true, mode: "local" }
 *                  |{ ok: false, status: number, error: string }>}
 */
export async function ValidateRelayWsRequest(req, ctx) {
  const origin = req.headers["origin"];

  // --- Local / loopback: no Origin header ---
  if (!origin) {
    return { ok: true, mode: "local" };
  }

  // --- Same-origin browser request: trusted ---
  if (IsSameOriginBrowserRequest_(req, origin)) {
    return { ok: true, mode: "local" };
  }

  // --- Cross-origin: reject ---
  return { ok: false, status: 403, error: "origin not allowed" };
}
