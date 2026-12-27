// web/server/routes/router.mjs
//
// Routes are registered as either exact paths ("/api/models") or templated
// paths with `:param` segments ("/api/teams/:id/tasks/:tid/claim").  When a
// templated path matches, the captured values are exposed as `req.params`.
// Exact paths take precedence in registration order; templates are tried
// only when no exact match is found, so adding a `/api/teams` exact route
// will not shadow a more specific `/api/teams` exact route.
//
// Wildcard segments: a trailing segment of the form `*<name>` (e.g.
// `/node/:machineId/api/*path`) captures everything after its prefix,
// including slashes, into req.params[<name>].  The wildcard MUST be the
// last segment — earlier `*<name>` segments are treated as escaped literals
// (preserving pre-existing behavior for paths that happen to contain `*`).
//
// Constructor accepts an optional config object:
//   new Router({ cors: { allowed_origins: ["https://example.com"] } })
//
// CORS policy for /api/ paths:
//   - Origin in allowed_origins  → echo origin, set Vary: Origin,
//                                   Access-Control-Allow-Credentials: true,
//                                   allow Content-Type + Authorization headers.
//   - No Origin header           → wildcard (*), no credentials (same-origin / curl).
//   - Unknown Origin             → no CORS headers set (OPTIONS still 204).
//
// Route options (third argument to get/post):
//   { relay_auth: true }  — run ValidateRelayHttpRequest before invoking the
//                           handler.  Requires ctx to be passed to handle().
//
// handle(req, res, ctx) — ctx is optional; required only when relay_auth routes
//                         are registered.  Existing callers that pass only two
//                         arguments remain fully compatible.
function CompileTemplate(path) {
  if (!path.includes(":") && !path.includes("*")) return null;
  const segs = path.split("/");
  const keys = [];
  const re_parts = segs.map((s, i) => {
    if (s.startsWith(":")) { keys.push(s.slice(1)); return "([^/]+)"; }
    // Trailing `*<name>` wildcard captures the rest of the path, including
    // slashes.  Earlier `*<name>` segments (and bare `*`) fall through to the
    // escaped-literal branch below, preserving pre-existing behavior.
    if (s.startsWith("*") && s.length > 1 && i === segs.length - 1) {
      keys.push(s.slice(1));
      return "(.*)";
    }
    // Escape any regex-special chars in literal segments.
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return { re: new RegExp("^" + re_parts.join("/") + "$"), keys };
}

/**
 * Apply CORS headers to a /api/ response based on the request Origin and the
 * configured allowed_origins list.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse}  res
 * @param {string[]} allowed_origins  - list of origins that get credentialed CORS
 * @param {"set"|"writeHead"} mode    - "set" uses res.setHeader; "writeHead" returns header object
 * @returns {object|undefined}        - header object when mode==="writeHead", else undefined
 */
function ApplyCorsHeaders_(req, res, allowed_origins, mode) {
  const origin = req.headers["origin"];

  let headers;
  if (!origin) {
    // No Origin — same-origin request or plain curl. Keep permissive wildcard.
    headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
  } else if (allowed_origins.includes(origin)) {
    // Known relay portal origin — echo it with credentials support.
    headers = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Credentials": "true",
      "Vary": "Origin",
    };
  } else {
    // Unknown origin — omit CORS headers entirely.
    headers = {};
  }

  if (mode === "writeHead") return headers;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
}

// Lazy import so the module graph stays clean for tests that do not use relay auth.
let validate_relay_http_request_ = null;
async function GetRelayAuthValidator_() {
  if (!validate_relay_http_request_) {
    const mod = await import("../services/relay-auth-gate.mjs");
    validate_relay_http_request_ = mod.ValidateRelayHttpRequest;
  }
  return validate_relay_http_request_;
}

export class Router {
  #routes = [];
  #allowed_origins = [];

  constructor(config = {}) {
    this.#allowed_origins = config?.cors?.allowed_origins ?? [];
  }

  get(path, handler, opts = {}) { this.#routes.push({ method: "GET", path, handler, tpl: CompileTemplate(path), opts }); }
  post(path, handler, opts = {}) { this.#routes.push({ method: "POST", path, handler, tpl: CompileTemplate(path), opts }); }
  // PUT/PATCH: form two's standby surface (spec 2026-11-02 §4.15) is the first caller — no existing route
  // changes; the methods register into the same table handle() already matches by string.
  put(path, handler, opts = {}) { this.#routes.push({ method: "PUT", path, handler, tpl: CompileTemplate(path), opts }); }
  patch(path, handler, opts = {}) { this.#routes.push({ method: "PATCH", path, handler, tpl: CompileTemplate(path), opts }); }
  delete(path, handler, opts = {}) { this.#routes.push({ method: "DELETE", path, handler, tpl: CompileTemplate(path), opts }); }

  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse}  res
   * @param {object} [ctx]  AppContext — required when relay_auth routes are registered.
   * @returns {boolean} true if a route matched, false otherwise.
   */
  handle(req, res, ctx) {
    const parsed = new URL(req.url, `http://${req.headers.host}`);
    req.pathname = parsed.pathname;
    req.query = Object.fromEntries(parsed.searchParams);

    // CORS preflight — only for /api/ paths.
    if (req.method === "OPTIONS" && parsed.pathname.startsWith("/api/")) {
      const cors_headers = ApplyCorsHeaders_(req, res, this.#allowed_origins, "writeHead");
      res.writeHead(204, cors_headers);
      res.end();
      return true;
    }

    // 1. Exact match first.
    let route = this.#routes.find(
      (r) => r.method === req.method && !r.tpl && parsed.pathname === r.path
    );
    let params = null;

    // 2. Fall back to templated routes.
    if (!route) {
      for (const r of this.#routes) {
        if (r.method !== req.method || !r.tpl) continue;
        const m = r.tpl.re.exec(parsed.pathname);
        if (!m) continue;
        params = {};
        for (let i = 0; i < r.tpl.keys.length; i++) params[r.tpl.keys[i]] = decodeURIComponent(m[i + 1]);
        route = r;
        break;
      }
    }

    if (route) {
      req.params = params || {};
      if (parsed.pathname.startsWith("/api/")) {
        ApplyCorsHeaders_(req, res, this.#allowed_origins, "set");
      }

      if (route.opts?.relay_auth) {
        // If ctx is missing the relay auth infrastructure is unavailable — fail closed.
        if (!ctx) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "internal server error" }));
          return true;
        }
        // Run relay ticket gate asynchronously; send JSON error and return if denied.
        GetRelayAuthValidator_().then((validate) => {
          validate(req, ctx).then((result) => {
            if (!result.ok) {
              res.writeHead(result.status, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: result.error }));
              return;
            }
            route.handler(req, res);
          }).catch(() => {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "internal auth error" }));
          });
        }).catch(() => {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "internal auth error" }));
        });
        return true;
      }

      route.handler(req, res);
      return true;
    }
    return false;
  }
}
