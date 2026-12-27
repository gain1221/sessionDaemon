// web/server/services/public-origin.mjs
//
// Policy verdicts for the operator-declared public origin
// (SESSIONDAE_PUBLIC_ORIGIN). Pure functions — zero I/O.
//
// Setting SESSIONDAE_PUBLIC_ORIGIN declares "browser traffic reaches this node
// only through this single https origin" (HTTPS reverse proxy, or the webai
// portal embedded in a Feishu workbench iframe). One switch arms two things:
//
//   (a) cross-site cookie attributes — portal_session / sessionDae_gate must be
//       SameSite=None; Secure in third-party iframe contexts, which never send
//       SameSite=Lax cookies;
//   (b) an Origin backstop for non-GET API writes and WS handshakes, because
//       SameSite=None re-opens CSRF / CSWSH.
//
// Semantics (design 2026-11-02-feishu-iframe-cookie §3.2 / §3.7):
//   - unset / blank  → public_origin = null → every verdict false →
//     byte-identical to the pre-config behaviour (zero regression);
//   - https origin   → arms both (a) and (b);
//   - http origin    → parses, but does NOT arm the mode (Secure cookies on
//     plain http would silently log every browser out — R11);
//   - malformed      → ParsePublicOrigin_ throws at startup (R10: loud
//     failure, never a silent degradation — the failure mode this spec exists
//     to eliminate).

import { IsSameOriginBrowserRequest_ } from "./relay-auth-gate.mjs";

/**
 * Parse the SESSIONDAE_PUBLIC_ORIGIN value into a bare origin string.
 *
 * - undefined / null / non-string / blank → null (feature off)
 * - absolute http(s) URL with no path/query/hash → url.origin (the shape of a
 *   browser `Origin` header: scheme + host + port, no trailing slash)
 * - anything else → throw (LoadConfig fails, the server never boots silently
 *   misconfigured)
 *
 * @param {unknown} raw
 * @returns {string|null}
 */
export function ParsePublicOrigin_(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.trim() === "") return null;

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      `SESSIONDAE_PUBLIC_ORIGIN is not a valid absolute URL: ${JSON.stringify(raw)}`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `SESSIONDAE_PUBLIC_ORIGIN scheme must be http or https: ${JSON.stringify(raw)}`,
    );
  }
  if ((url.pathname !== "/" && url.pathname !== "") || url.search !== "" || url.hash !== "") {
    throw new Error(
      `SESSIONDAE_PUBLIC_ORIGIN must be a bare origin (no path/query/hash): ${JSON.stringify(raw)}`,
    );
  }
  return url.origin;
}

/**
 * True when the deployment must emit cross-site cookies (SameSite=None;
 * Secure). Only an https public_origin arms the mode: an http:// value parses
 * (the operator may use it for Origin checking) but Secure cookies on plain
 * http would be dropped by the browser on every request.
 *
 * @param {object|null} ctx AppContext (or a { config } stand-in)
 * @returns {boolean}
 */
export function IsCrossSiteCookieMode_(ctx) {
  const public_origin = ctx?.config?.public_origin;
  return typeof public_origin === "string"
    && public_origin.length > 0
    && public_origin.startsWith("https:");
}

// Loopback origins a LOCAL node may legitimately serve to its own browser:
// plain http on 127.0.0.1 / localhost / [::1], any port. installers listen on
// 127.0.0.1 by default (PORT, typically 3000); localhost and [::1] are the
// user-typed spellings of the same machine. Case-insensitive: browsers
// lowercase the Origin header, but hand-typed `LOCALHOST` must not resurrect
// the login loop this fix targets.
const LOOPBACK_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

/**
 * True when `origin` is a bare loopback http origin (`http://127.0.0.1:PORT`,
 * `http://localhost:PORT`, `http://[::1]:PORT`).
 *
 * The local node forwards its own origin as `client_origin` on the top-level
 * feishu authorize flow (browser-side Safari/Firefox fix): the relay callback
 * then 302s the whole tab back to `http://127.0.0.1:PORT/?login=ok`. Without
 * this the local node has no https public origin to forward, relay keeps its
 * "return to the terminal" page, and the user's login never reaches the node.
 *
 * Loopback-only on purpose: a public http origin must NOT be forwarded (relay
 * refuses it; the 302 would leak to the network), and the local node has no
 * business redirecting browsers anywhere else.
 *
 * Canonicalized via URL() so `:99999` and other invalid ports fail closed.
 *
 * @param {unknown} origin
 * @returns {boolean}
 */
export function IsLoopbackHttpOrigin_(origin) {
  if (typeof origin !== "string") return false;
  const trimmed = origin.trim();
  if (!LOOPBACK_ORIGIN_RE.test(trimmed)) return false;
  try {
    // URL() lowercases the host; compare against the lowercased input so a
    // hand-typed `http://LOCALHOST:3000` canonicalizes instead of failing.
    return new URL(trimmed).origin === trimmed.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * The `client_origin` this /device/start request may forward to relay, or
 * undefined for "legacy, nothing to forward".
 *
 * Precedence:
 *   1. An https SESSIONDAE_PUBLIC_ORIGIN (webai portal & any reverse-proxied
 *      deployment) — unchanged pre-existing behaviour.
 *   2. No public origin + the request itself came from a loopback http origin
 *      (browser Origin header, same-machine install): forward that origin so
 *      the top-level authorize flow can round-trip back.
 *   3. Anything else → undefined (byte-identical legacy behaviour).
 *
 * @param {(string|null|undefined)} public_origin
 * @param {(string|null|undefined)} request_origin
 * @returns {string|undefined}
 */
export function ResolveDeviceStartClientOrigin_(public_origin, request_origin) {
  if (typeof public_origin === "string" && public_origin.startsWith("https://")) {
    return public_origin;
  }
  if (IsLoopbackHttpOrigin_(request_origin)) {
    // Canonical lowercase form (URL() normalizes the host): a hand-typed
    // `LOCALHOST` origin must still round-trip identically.
    return request_origin.trim().toLowerCase();
  }
  return undefined;
}

/**
 * True when a browser Origin is acceptable for a credentialed request.
 *
 * Accepted:
 *   - empty / absent Origin → non-browser client (curl, CLI) — the same
 *     fail-open trade-off as relay-auth-gate.mjs (D5);
 *   - Origin === configured public_origin → the operator-declared browser
 *     entry point; this branch is independent of Host / X-Forwarded-Proto, so
 *     an upstream proxy rewriting either cannot produce a site-wide 403 (R2/R3);
 *   - the request self-attests the same origin (shared proxy-host logic).
 *
 * Never throws: a malformed Origin or a broken req must fail closed, not take
 * the request path down.
 *
 * @param {object|null} ctx
 * @param {import("node:http").IncomingMessage|null} req
 * @param {string|undefined|null} origin
 * @returns {boolean}
 */
export function IsAcceptedBrowserOrigin_(ctx, req, origin) {
  try {
    if (!origin) return true;
    const public_origin = ctx?.config?.public_origin;
    if (typeof public_origin === "string" && public_origin.length > 0
      && origin === public_origin) {
      return true;
    }
    return IsSameOriginBrowserRequest_(req, origin);
  } catch {
    return false;
  }
}