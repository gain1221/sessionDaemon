// web/server/services/login-gate.mjs
//
// Global server-enforced login gate (issue #20, spec §4.4). Fail closed: any
// error on the verification path (unreadable/corrupt gate-secret, missing owner
// claim, unresolvable home dir) degrades to anonymous → 401, and the secret is
// never regenerated (that would silently invalidate every live session).
//
// Decision table (spec 2026-12-08-shared-node-identity-isolation §4.2):
//   - internal: the per-process `x-sessiondae-internal` header matches
//     ctx.internal_token → allow (the node's OWN relay bridge; checked FIRST so
//     a portal box's own bridge still works)
//   - portal mode (config.portal === true): the self-contained `portal_session`
//     cookie verifies under a secret derived from ctx.portal_master_key (env —
//     survives restarts). Loopback is NOT a bypass here: portal mode allows no
//     anonymous access, even from localhost.
//   - loopback: NOT a trust boundary on its own (TCP carries no uid — on a
//     shared host any OS user can connect to 127.0.0.1:PORT). Requires either
//       (a) the instance's local token — `x-sessiondae-local-token` header or the
//           per-instance `sessionDae_local_<hash>` cookie (mode "local"), or
//       (b) a valid `sessionDae_gate` cookie whose email matches owner.json
//           (mode "cookie" — the pre-existing, strictly stronger credential).
//     Otherwise → 401 `local_token_required`.
//   - non-loopback: ~/.sessionDae/owner.json must exist and a `sessionDae_gate`
//     cookie must VERIFY with owner.email equal to the cookie email. The owner
//     match makes `rm owner.json` a live escape hatch that invalidates issued
//     cookies (spec §4.2).
//
// The claim is checked BEFORE the secret so an unauthenticated remote can never
// make a never-claimed node mint ~/.sessionDae/gate-secret.
//
// Loopback is decided from the kernel-supplied peer address ONLY
// (`req.socket.remoteAddress`) via headless-runner.mjs's IsLoopbackAddr — never
// from Origin/Forwarded/Host headers, which the client controls. The local
// token is likewise loopback-ONLY: it is not a remote credential, so a LAN
// caller presenting it is still anonymous.
//
// The gate reads the same home dir the relay-device credential family writes
// (ctx.config.effective_home || ctx.config.canonical_home, mirroring
// routes/auth-api.mjs RelayDeviceHome_), so the cookie verifies against the
// node the device flow actually provisioned.

import { IsLoopbackAddr } from "./headless-runner.mjs";
import {
  FormatGateCookieHeader_,
  GATE_COOKIE_NAME,
  ParseCookieHeader_,
  ReadOrCreateGateSecret_,
  VerifyGateCookieValue_,
} from "./gate-cookie.mjs";
import {
  FormatPortalCookieHeader_,
  IssuingKeyId_,
  PORTAL_COOKIE_NAME,
  PortalCookieSecretRingForCtx_,
  VerifyPortalCookieValue_,
} from "./portal-cookie.mjs";
import { ReadOwnerClaim_ } from "./owner-claim.mjs";
import { IsAcceptedBrowserOrigin_, IsCrossSiteCookieMode_, IsLoopbackHttpOrigin_ } from "./public-origin.mjs";
import {
  FormatLocalCookieHeader_,
  INTERNAL_TOKEN_HEADER,
  LOCAL_TOKEN_HEADER,
  LOCAL_TOKEN_QUERY,
  LocalCookieName_,
  TokenEquals_,
} from "./local-token.mjs";

// Minimal public surface (spec §4.4): what an UNauthenticated client must be
// able to reach to log in / probe liveness. `/api/auth/logout` is deliberately
// absent — an unauthenticated logout would let a LAN attacker wipe all three
// credential stores with one request (spec-review R2-Y2, spec §5 #17).
// `/api/auth/feishu/code` (channel A feishu JSAPI forward, spec §4 [A2]) is
// pre-login by design: the user lands inside Feishu's in-app browser without
// a gate cookie, and the whole point is to forward the JSAPI auth code to
// relay so the login session completes.
export const PUBLIC_API_PATHS_ = Object.freeze(new Set([
  "/api/auth/status",
  "/api/auth/device/start",
  "/api/auth/device/complete",
  "/api/auth/feishu/code",
  "/api/health",
  // 「我连的是谁的实例」必须在登录之前可见（spec 2026-12-08-shared-node-identity-isolation §4.6）。
  // 披露面只有 os_user / hostname / machine_id_prefix / version。
  "/api/instance",
]));

export function IsPublicApiPath_(pathname) {
  return PUBLIC_API_PATHS_.has(pathname);
}

// Pre-auth login surface for LOOPBACK peers only (spec
// 2026-12-13-loopback-key-login-preauth §3.3). A business-key user who never
// logs in through SSO holds no cookie at all, so a key login placed behind the
// instance-token gate could never be reached from the machine itself. The key
// login route is therefore reachable WITHOUT a session — but only from
// loopback, since it writes this node's credentials. Portal mode allows no
// anonymous access at all, loopback included.
export const LOOPBACK_PUBLIC_API_PATHS_ = Object.freeze(new Set([
  "/api/auth/key/verify",
]));

function IsLoopbackPreAuthPath_(ctx, req, pathname, deps) {
  if (ctx?.config?.portal === true) return false;
  return LOOPBACK_PUBLIC_API_PATHS_.has(pathname) && IsLoopbackRequest_(req, deps);
}

// Form two's standby surface (2026-11-02 standby spec §4.9/§4.15): while the standby service is active,
// the /api/standby family carries its OWN credential layer — the per-agent owner token (a header, hash
// compare) or the owner's login cookie — and must stay reachable for token-bearing scripts from ANY
// origin; the blanket 401 below would kill a remote script before the standby route could check its
// token. Only the blanket rejection is conditionally lifted, and ONLY when ctx.standby exists (standby
// off → the gate stays byte-identical, plan's 现有行为零变化). The gate still computes and attaches
// req.gate_auth for these paths — the standby routes consume that verdict for reads (读接口在登录门之后).
// Cookie renewal keeps applying on them (they are private paths, not PUBLIC_API_PATHS_ members).
export const STANDBY_API_PREFIX_ = "/api/standby";

function IsStandbyBypassPath_(ctx, pathname) {
  return ctx?.standby != null && typeof pathname === "string"
    && (pathname === STANDBY_API_PREFIX_ || pathname.startsWith(`${STANDBY_API_PREFIX_}/`));
}

function NowMs_(deps) {
  return Number.isFinite(deps?.now_ms) ? deps.now_ms : Date.now();
}

function IsLoopbackRequest_(req, deps) {
  // `is_loopback` is a test seam ONLY: production callers pass no deps and the
  // verdict comes from the real socket address.
  const override = deps?.is_loopback;
  if (typeof override === "function") return Boolean(override(req));
  if (typeof override === "boolean") return override;
  return IsLoopbackAddr(req?.socket?.remoteAddress);
}

// Home dir holding .sessionDae/{gate-secret,owner.json}. Same precedence as
// routes/auth-api.mjs RelayDeviceHome_ so the gate reads the node the device
// flow writes. No homedir() fallback: an unresolvable ctx is a misconfiguration
// and must fail closed, not silently consult some other node's home.
// Exported for routes/standby-api.mjs, which reads the same claim for the
// owner-cookie credential (2026-11-02 standby spec §4.9) — one precedence rule.
export function ResolveHomeDir_(ctx) {
  const home = ctx?.config?.effective_home || ctx?.config?.canonical_home;
  return typeof home === "string" && home.length > 0 ? home : null;
}

function AnonymousVerdict_(code = null) {
  return { ok: false, mode: "anonymous", status: 401, code };
}

// Case-insensitive single header read (Node lowercases incoming header names,
// but tests and the internal bridge build `req` by hand).
function HeaderValue_(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== "object") return null;
  const direct = headers[name];
  if (typeof direct === "string") return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (typeof key === "string" && key.toLowerCase() === lower && typeof value === "string") {
      return value;
    }
  }
  return null;
}

/**
 * Internal bridge principal: the node's OWN relay RPC handler fetching its own
 * HTTP server. The token is per-process random, never persisted, never logged —
 * so nothing outside this process can present it.
 */
function DecideInternal_(ctx, req, deps) {
  const expected = deps?.internal_token ?? ctx?.internal_token ?? null;
  if (typeof expected !== "string" || expected.length === 0) return { ok: false };
  const presented = HeaderValue_(req, INTERNAL_TOKEN_HEADER);
  if (typeof presented !== "string" || presented.length === 0) return { ok: false };
  return TokenEquals_(presented, expected) ? { ok: true } : { ok: false };
}

/**
 * Local-token principal (loopback only — the caller guarantees that).
 * Accepts either the `x-sessiondae-local-token` header (scripts / CLI) or the
 * per-instance cookie the `?local_token=` exchange mints (browsers).
 */
function DecideLocalPrincipal_(ctx, req, deps) {
  const expected = deps?.local_token ?? ctx?.local_token ?? null;
  if (typeof expected !== "string" || expected.length === 0) return { ok: false };

  const header_value = HeaderValue_(req, LOCAL_TOKEN_HEADER);
  if (typeof header_value === "string" && TokenEquals_(header_value, expected)) return { ok: true };

  const cookies = ParseCookieHeader_(req?.headers?.cookie);
  const cookie_value = cookies[LocalCookieName_(expected)];
  if (typeof cookie_value === "string" && TokenEquals_(cookie_value, expected)) return { ok: true };

  return { ok: false };
}

/**
 * Owner-claim + gate-cookie chain (the pre-existing non-portal decision).
 * Extracted verbatim so loopback and non-loopback share ONE implementation.
 */
// Exported (personal-assistant M1): creating an assistant from the page needs the node owner's browser login —
// standby-api CreatorOf_ asks this directly (a worker session on the same box has no browser cookie).
export function DecideOwnerCookie_(ctx, req, deps) {
  const home_dir = ResolveHomeDir_(ctx);
  if (!home_dir) return AnonymousVerdict_();

  // Owner claim BEFORE any secret handling: an unauthenticated remote on a
  // never-claimed node must not reach ReadOrCreateGateSecret_ (that would
  // CREATE ~/.sessionDae/gate-secret on a node nobody owns). Unclaimed is
  // 401 with zero disk writes, which also keeps `rm owner.json` a live escape
  // hatch for issued cookies.
  const claim = ReadOwnerClaim_(home_dir);
  if (!claim.claimed) return AnonymousVerdict_();

  // Node is claimed from here on: read-or-create is the gate-cookie contract
  // (create only when absent; a corrupt file throws → anonymous below and is
  // NEVER regenerated).
  const cookie_header = req?.headers?.cookie;
  const raw_value = ParseCookieHeader_(cookie_header)[GATE_COOKIE_NAME];
  if (typeof raw_value !== "string" || raw_value.length === 0) return AnonymousVerdict_();

  const secret = ReadOrCreateGateSecret_(home_dir);

  const verified = VerifyGateCookieValue_({ value: raw_value, secret, now_ms: NowMs_(deps) });
  if (!verified.ok) return AnonymousVerdict_();
  if (claim.email !== verified.email) return AnonymousVerdict_();

  return { ok: true, mode: "cookie", email: verified.email, renew: verified.renew, secret };
}

/**
 * Pure-ish gate decision (reads gate-secret + owner.json from disk).
 *
 * ctx.shape: {
 *   config: { effective_home?: string, canonical_home?: string, portal?: boolean },
 *   portal_master_key?: Buffer (32 bytes; required when config.portal === true),
 *   internal_token?: string (per-process relay-bridge credential),
 *   local_token?: string|null (instance local token; null = fail closed)
 * }
 * deps (test seam only): { now_ms?, is_loopback?: boolean|((req)=>boolean),
 *                          internal_token?, local_token? }
 *
 * @returns {{ ok: true, mode: "internal", email: null, renew: false }
 *         | { ok: true, mode: "local", email: null, renew: false }
 *         | { ok: true, mode: "portal", email: string, renew: boolean, secret: string, key_id: string|null }
 *         | { ok: true, mode: "cookie", email: string, renew: boolean, secret: string }
 *         | { ok: false, mode: "anonymous", status: 401, code: string|null }}
 */
export function DecideGate_(ctx, req, deps = {}) {
  try {
    // 1. internal bridge — checked FIRST so a portal box's own relay bridge
    //    (whose verdict carries no email) still passes.
    if (DecideInternal_(ctx, req, deps).ok) {
      return { ok: true, mode: "internal", email: null, renew: false };
    }

    // 2. Portal mode (standalone browser node v2): per-user sessions via the
    //    self-contained portal_session cookie; signing secret derives from
    //    ctx.portal_master_key (env — survives restarts). No instance owner
    //    claim, no gate-secret file: both are 方案1 concepts the portal
    //    replaces. Loopback is NOT a bypass here (portal allows no anonymous
    //    access, even from localhost).
    if (ctx?.config?.portal === true) {
      const cookie_header = req?.headers?.cookie;
      const raw_value = ParseCookieHeader_(cookie_header)[PORTAL_COOKIE_NAME];
      if (typeof raw_value !== "string" || raw_value.length === 0) {
        return AnonymousVerdict_("portal_cookie_required");
      }
      // Fail closed on misconfiguration (missing/malformed master key). The
      // ring holds the current key and the optional previous one, so cookies
      // issued before a key rotation still pass and are reported for renewal.
      const ring = PortalCookieSecretRingForCtx_(ctx);
      if (ring === null) {
        return AnonymousVerdict_("portal_cookie_required");
      }
      const verified = VerifyPortalCookieValue_({ value: raw_value, secret: ring, now_ms: NowMs_(deps) });
      if (!verified.ok) return AnonymousVerdict_("portal_cookie_required");
      return { ok: true, mode: "portal", email: verified.email, renew: verified.renew, secret: ring.current, key_id: IssuingKeyId_(ring) };
    }

    // 3. loopback — position, NOT identity. Needs the local token or a valid
    //    owner gate cookie; a bare loopback peer is anonymous.
    //    Exception — local mode (SESSIONDAE_AUTH_MODE=local, the default): the
    //    node is a single-user local app bound to 127.0.0.1, so loopback may
    //    pass as "local-open" without a token (SESSIONDAE_LOCAL_OPEN=0 restores
    //    the token requirement). Still loopback-only: the decision uses the
    //    kernel-supplied peer address; non-loopback keeps the owner chain.
    if (ctx?.config?.auth_mode === "local" && ctx.config.local_open !== false && IsLoopbackRequest_(req, deps)) {
      return { ok: true, mode: "local-open", email: null, renew: false };
    }
    if (IsLoopbackRequest_(req, deps)) {
      if (DecideLocalPrincipal_(ctx, req, deps).ok) {
        return { ok: true, mode: "local", email: null, renew: false };
      }
      const owner = DecideOwnerCookie_(ctx, req, deps);
      if (owner.ok) return owner;
      return AnonymousVerdict_("local_token_required");
    }

    // 4. non-loopback: owner claim → gate cookie chain (unchanged).
    return DecideOwnerCookie_(ctx, req, deps);
  } catch {
    return AnonymousVerdict_();
  }
}

// The verdict carries the raw HMAC signing secret for the renewal Set-Cookie
// ONLY; req.gate_auth is read by every downstream route/WS handler and must
// never expose the key that mints every session (spec-review Y3).
function WithoutSecret_(verdict) {
  const { secret, ...public_verdict } = verdict;
  return public_verdict;
}

function PathnameOf_(req) {
  const raw = typeof req?.url === "string" ? req.url : "";
  // Parse EXACTLY like Router.handle (`new URL(req.url, base)`): a request
  // target is not always origin-form — `GET http://host:3000/api/models
  // HTTP/1.1` is legal for any client, and string-slicing collapses it to "/",
  // letting the router dispatch to private routes the gate never saw.
  try {
    return new URL(raw, "http://placeholder.invalid").pathname;
  } catch {
    // Unparseable target: take the gated branch below (`/api/` prefix) so the
    // failure mode is 401, never a silent pass-through.
    return "/api/";
  }
}

// CSRF backstop (spec §3.4): browsers attach Origin to all non-simple
// requests and WS handshakes; only GET/HEAD/OPTIONS are exempt (OPTIONS
// preflight carries no cookies and must reach the router's CORS branch).
const SAFE_METHODS_ = new Set(["GET", "HEAD", "OPTIONS"]);

function IsUnsafeMethod_(method) {
  return typeof method !== "string" || !SAFE_METHODS_.has(method);
}

// The API surface includes /node/<id>/api/* which BYPASSES this gate's
// "/api/" prefix branch below (node-api.mjs) — must be covered here.
function IsApiSurfacePathname_(pathname) {
  return pathname.startsWith("/api/") || /^\/node\/[^/]+\/api(?:\/|$)/.test(pathname);
}

/**
 * HTTP gate, called at the request entry point before route dispatch.
 * @returns {true} when the request was fully handled (401/403 emitted)
 * @returns {false} to let the request continue through the router
 *
 * `req.gate_auth` is attached for EVERY /api request (public paths and OPTIONS
 * preflight included) so downstream handlers can read a single verdict
 * (e.g. anonymous → serve the reduced `/api/auth/status` shape).
 */
export function HandleHttpGate_(ctx, req, res, deps = {}) {
  const pathname = PathnameOf_(req);
  const is_api_surface = IsApiSurfacePathname_(pathname);

  // CSRF Origin backstop (cross-site cookie mode only, spec §3.4): with
  // SameSite=None every cross-site request carries the login cookie, so an
  // unaccepted Origin on a non-GET API write is rejected. MUST run BEFORE the
  // static bypass below so /node/<id>/api/* write paths (which skip this
  // gate's "/api/" branch entirely) are covered too.
  if (IsUnsafeMethod_(req?.method) && is_api_surface && IsCrossSiteCookieMode_(ctx)) {
    const origin = req?.headers?.origin;
    if (origin && !IsAcceptedBrowserOrigin_(ctx, req, origin)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end('{"error":"origin not allowed"}');
      return true;
    }
  }

  // The verdict is computed for the WHOLE API surface (incl. /node/<id>/api/*,
  // which skips the "/api/" branch below and self-gates in node-api.mjs) because
  // the local-token CSRF constraint needs to know the principal.
  const verdict = is_api_surface ? DecideGate_(ctx, req, deps) : null;

  // Pre-auth login CSRF (spec 2026-12-13-loopback-key-login-preauth §3.3): an
  // anonymous caller on the loopback pre-auth surface is about to present a
  // credential — and unlike a device flow, which is bound to one browser by a
  // one-time secret, a key is something any attacker already owns. Without
  // this check any web page open on this machine could re-key the instance
  // (or claim a fresh one) with the attacker's own key.
  //
  // "Same origin" alone is not enough here: Origin and Host are BOTH supplied
  // by the client, so a page served from an attacker's domain that resolves
  // to 127.0.0.1 (DNS rebinding) sends an Origin that matches its own Host
  // header. The origin is therefore anchored on the server's real position —
  // it must name a loopback host — and must still agree with the Host header.
  if (verdict !== null && !verdict.ok && IsUnsafeMethod_(req?.method)
      && IsLoopbackPreAuthPath_(ctx, req, pathname, deps)) {
    const origin = req?.headers?.origin;
    if (typeof origin !== "string" || origin.length === 0
        || !IsLoopbackHttpOrigin_(origin)
        || !IsSameOrigin_(origin, req?.headers?.host)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end('{"error":"origin not allowed"}');
      return true;
    }
  }

  // Local-token CSRF constraint (spec 2026-12-08-shared-node-identity-isolation §4.10):
  // the local cookie is SameSite=Lax + HttpOnly, but a same-machine browser is
  // ALREADY inside the loopback boundary, so a cross-site page could otherwise
  // drive writes. Require the Origin (when present) to be this node's own
  // origin. Non-browser callers (installer scripts) send no Origin → unaffected.
  if (verdict?.mode === "local" && IsUnsafeMethod_(req?.method)) {
    const origin = req?.headers?.origin;
    if (typeof origin === "string" && origin.length > 0 && !IsSameOrigin_(origin, req?.headers?.host)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end('{"error":"origin not allowed"}');
      return true;
    }
  }

  // Static assets / SPA shell bypass: the bundle is code, not user data; the
  // login view is client-rendered and all data lives behind /api + /ws.
  // /node/<id>/api/* also lands here — it keeps its pre-existing shape (no
  // gate_auth attach, no renewal) and self-gates in node-api.mjs.
  if (!pathname.startsWith("/api/")) return false;

  // Spec §5 #13 is literal: a status poll response never carries Set-Cookie.
  // Renewing on the public whitelist would also stamp a renewal onto the
  // unauthenticated-reachable status/health/device-complete responses (the
  // renewal used to be emitted BEFORE the bypass below). Sliding renewal
  // therefore rides PRIVATE /api paths only.
  if (verdict.ok && verdict.renew && !IsPublicApiPath_(pathname)) {
    // Sliding renewal re-issues the session cookie, so it must mirror the
    // deployment's cookie mode: falling back to Lax here would silently
    // downgrade a None cookie after the first renewal window (24h).
    const cross_site = IsCrossSiteCookieMode_(ctx);
    res.setHeader("Set-Cookie", verdict.mode === "portal"
      ? FormatPortalCookieHeader_({
        email: verdict.email,
        secret: verdict.secret,
        now_ms: NowMs_(deps),
        cross_site,
        key_id: verdict.key_id ?? null,
      })
      : FormatGateCookieHeader_({
        email: verdict.email,
        secret: verdict.secret,
        now_ms: NowMs_(deps),
        cross_site,
      }));
  }

  req.gate_auth = WithoutSecret_(verdict);

  // CORS preflight carries no credentials by design; it must reach the router.
  if (req?.method === "OPTIONS") return false;

  if (IsPublicApiPath_(pathname)) return false;

  // Loopback-only pre-auth routes fall through with an anonymous verdict
  // attached; the route itself decides whether the presented credential
  // proves ownership (see HandleKeyVerifyBody_ in routes/auth-api.mjs).
  if (verdict !== null && !verdict.ok && !IsLoopbackPreAuthPath_(ctx, req, pathname, deps)) {
    // The standby surface owns its own 401 (the route layer checks the owner token / reader verdict
    // there) — see STANDBY_API_PREFIX_ above. Everything else fails closed right here.
    if (IsStandbyBypassPath_(ctx, pathname)) return false;
    res.writeHead(verdict.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized", code: verdict.code ?? null }));
    return true;
  }

  // Local-token CSRF constraint lives above (needs the verdict, and must cover
  // /node/<id>/api/* which never reaches this branch).

  return false;
}

// Origin must be THIS node's own origin: host:port equal to the request's Host header,
// and an http(s) scheme (file:/data:/chrome-extension: 等一律不算自己人).
// Unparseable Origin or missing Host → not same origin (fail closed).
// 协议只做白名单而不强制等于本请求的 scheme：本地节点是明文 http，但有人在
// loopback 前面挂 TLS 终结时 Origin 会是 https —— 那仍然是自己人（review A YELLOW）。
function IsSameOrigin_(origin, host) {
  if (typeof host !== "string" || host.length === 0) return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return url.host === host;
  } catch {
    return false;
  }
}

/**
 * `GET /?local_token=<token>` → 302 `/` + per-instance cookie
 * (spec 2026-12-08-shared-node-identity-isolation §4.3).
 *
 * Runs BEFORE the gate / static dispatch: the SPA shell is served unauthenticated
 * so the guidance page can render, and this is the one place a browser presents
 * the token. 302 clears the token from the address bar/history; `Referrer-Policy:
 * no-referrer` keeps it out of any outbound referrer.
 *
 * @returns {true} when the exchange was handled; {false} to fall through.
 */
export function HandleLocalTokenExchange_(ctx, req, res, deps = {}) {
  if (req?.method !== "GET") return false;
  const token = deps?.local_token ?? ctx?.local_token ?? null;
  if (typeof token !== "string" || token.length === 0) return false;

  let pathname;
  let presented;
  try {
    const url = new URL(req.url, "http://placeholder.invalid");
    pathname = url.pathname;
    presented = url.searchParams.get(LOCAL_TOKEN_QUERY);
  } catch {
    return false;
  }
  if (pathname !== "/") return false;
  if (typeof presented !== "string" || presented.length === 0) return false;
  if (!TokenEquals_(presented, token)) return false;
  // The token is a LOOPBACK credential: a remote caller must never be able to
  // mint the cookie, even if the token leaked.
  if (!IsLoopbackRequest_(req, deps)) return false;

  res.writeHead(302, {
    Location: "/",
    "Set-Cookie": FormatLocalCookieHeader_({ token }),
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.end();
  return true;
}

/**
 * WebSocketServer `verifyClient` (2-arg form). `done(false, 401, "Unauthorized")`
 * makes the `ws` library abort the handshake with a REAL HTTP 401 response
 * (no 101 upgrade, no close(1008)) — spec §5 #8.
 *
 * Known design property: a 101 handshake cannot carry Set-Cookie, so a WS-only
 * client never renews — the gate cookie slides exclusively on /api HTTP
 * requests (HandleHttpGate_); the original 30-day expiry stands otherwise.
 */
export function MakeWsVerifyClient_(ctx, deps = {}) {
  return function VerifyClient_(info, done) {
    // Exactly one verdict: `done` is only ever called outside the guarded
    // region, so a throwing callback can never produce a second call.
    let verdict;
    let origin_forbidden = false;
    let retryAfter = 0;
    try {
      const req = info?.req;
      // CSWSH Origin backstop BEFORE DecideGate_ (spec §3.4): once SameSite=None
      // ships, a cross-site page's WS connect carries the login cookie — reject
      // it exactly like a cross-site write. IsCrossSiteCookieMode_ /
      // IsAcceptedBrowserOrigin_ never throw; the flag keeps the single-done
      // invariant even if one ever did.
      if (IsCrossSiteCookieMode_(ctx)) {
        const origin = req?.headers?.origin;
        if (origin && !IsAcceptedBrowserOrigin_(ctx, req, origin)) {
          origin_forbidden = true;
        }
      }
      if (!origin_forbidden) {
        verdict = DecideGate_(ctx, req, deps);
        if (verdict.ok && req) {
          req.gate_auth = WithoutSecret_(verdict);
          if (ctx?.config?.portal) retryAfter = ctx.node_retry?.beforeUpgrade(req) ?? 0;
        }
      }
    } catch {
      done(false, 401, "Unauthorized");
      return;
    }
    if (origin_forbidden) {
      done(false, 403, "Forbidden");
      return;
    }
    if (retryAfter > 0) {
      done(false, 429, "Too Many Requests", { "Retry-After": String(retryAfter) });
      return;
    }
    if (verdict.ok) {
      done(true);
      return;
    }
    done(false, 401, "Unauthorized");
  };
}