// web/server/startup/http-server.mjs
//
// Gated HTTP handler + WebSocketServer composition (issue #20, spec §4.4).
//
// index.mjs used to inline the (ungated) router/ServeStatic dispatch and build
// a bare WebSocketServer; these two factories replace both so the login gate
// runs at the ONE request entry point — before any route dispatch and before
// any WS upgrade. Everything else is unchanged:
//
//   - the HTTP handler mirrors index.mjs verbatim: router.handle first, then
//     the JSON 404 for unmatched /api paths, then ServeStatic (SPA fallback);
//   - the WSS keeps maxPayload 256KB + verifyClient (whose `done(false, 401,
//     ...)` aborts the handshake with a REAL HTTP 401, spec §5 #8) but DROPS
//     the previous `path: "/ws"` filter (cross-node-access m2-t7b): node-view
//     browsers upgrade at /node/<id>/ws and must reach this same gated server
//     so the login gate covers every upgrade. SetupWebSocket's connection
//     handler branches on req.url — /ws falls through to the local session
//     flow unchanged; /node/<id>/ws dispatches to ctx.node_ws_handler (set
//     up by m2-t9's index.mjs wiring); any other path closes 1008.
//
// `deps` is a test seam only (mirrors login-gate.mjs): production callers pass
// nothing and the loopback verdict comes from the kernel-supplied peer address.

import { WebSocketServer } from "ws";
import { HandleHttpGate_, HandleLocalTokenExchange_, MakeWsVerifyClient_ } from "../services/login-gate.mjs";
import { ServeStatic } from "../routes/static.mjs";

// Same idiom as login-gate.mjs PathnameOf_ (and Router.handle): a request
// target is not always origin-form — `GET http://host:3000/api/nope HTTP/1.1`
// is legal for any client, and a raw string prefix check collapses it to "/",
// serving SPA HTML for an API path instead of the JSON 404.
function PathnameOf_(req) {
  const raw = typeof req?.url === "string" ? req.url : "";
  try {
    return new URL(raw, "http://placeholder.invalid").pathname;
  } catch {
    // Unparseable target: this branch is only reachable after Router.handle
    // (which parses the same string and would have thrown) returned false.
    return "/api/";
  }
}

/**
 * Build the http.createServer request listener.
 *
 * ctx.shape: AppContext (config.client_dist for ServeStatic).
 * deps (test seam only): { now_ms?, is_loopback?: boolean|((req)=>boolean) }
 */
export function CreateGatedHttpHandler(ctx, router, deps = {}) {
  return (req, res) => {
    // `?local_token=` 交换必须在门与静态派发之前（spec 2026-12-08 §4.3）：
    // SPA 外壳本身不走门，引导页要能渲染，而这是浏览器唯一出示 token 的地方。
    if (HandleLocalTokenExchange_(ctx, req, res, deps)) return;
    if (HandleHttpGate_(ctx, req, res, deps)) return;
    if (!router.handle(req, res, ctx)) {
      // /api/* 404 JSON gate: unmatched API routes return JSON 404 instead of
      // falling through to SPA index.html (old clients calling removed
      // endpoints must not get an HTML 200).
      if (PathnameOf_(req).startsWith("/api/")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      ServeStatic(ctx, req, res);
    }
  };
}

/**
 * Portal-only permessage-deflate options for the browser-facing WSS
 * (2026-11-11-webai-ux-perf spec §4.3).
 *
 * The portal box is a pure viewer/proxy with idle CPU — compressing the
 * browser↔portal JSON frames (session-list follow-ups, structured-event,
 * history-reply up to 512KB) trades that CPU for bandwidth, which is where
 * weak-network clients pay. Scoped to portal only BY USER DECISION: the
 * local/standalone server keeps its byte-identical uncompressed wire shape.
 *
 * SESSIONDAE_WS_DEFLATE=0 is a hard kill-switch (read once at WSS creation;
 * takes effect on process restart) so a bad rollout can be rolled back
 * without redeploying. Never throws.
 */
export function ResolvePerMessageDeflate_(ctx, env = process.env) {
  try {
    if (ctx?.config?.portal !== true) return false;
    if (env?.SESSIONDAE_WS_DEFLATE === "0") return false;
    return {
      // <1KB frames are control/small events: compressing them costs more
      // CPU per byte than it saves on the wire.
      threshold: 1024,
      zlibDeflateOptions: { level: 4, memLevel: 8 },
      zlibInflateOptions: { chunkSize: 10 * 1024 },
      concurrencyLimit: 10,
      // Context takeover ON both sides: the cross-frame dictionary is the
      // main win for streaming JSON events. Per-connection zlib memory is
      // ~256KB deflate (memLevel 8 / windowBits 15) + ~40KB inflate —
      // negligible for portal's connection counts.
      clientNoContextTakeover: false,
      serverNoContextTakeover: false,
    };
  } catch {
    return false;
  }
}

/**
 * Build the WebSocketServer attached to `http_server`.
 *
 * maxPayload 256KB — spec §8.5 / §16: refuse oversize agent_def_cache before it
 * reaches HandleSessionCreate, preventing OOM via crafted WS frames. For
 * permessage-deflate connections ws applies this bound to the INFLATED
 * payload, so compression does not widen the frame-size attack surface.
 * deps (test seam only): same shape as CreateGatedHttpHandler.
 */
export function CreateGatedWebSocketServer(ctx, http_server, deps = {}) {
  // Fail fast instead of silently bypassing the gate: an upgrade is completed
  // by whichever "upgrade" listener runs first, so a stray (e.g. legacy
  // ungated) WebSocketServer already attached to this http server would win
  // the race and skip verifyClient entirely.
  if (http_server.listenerCount("upgrade") > 0) {
    throw new Error(
      "CreateGatedWebSocketServer: http server already has an \"upgrade\" listener " +
        "(possibly an ungated WebSocketServer); refusing to attach a gated WSS " +
        "that would be silently bypassed",
    );
  }
  const deflate_opts = ResolvePerMessageDeflate_(ctx);
  return new WebSocketServer({
    server: http_server,
    maxPayload: 256 * 1024,
    verifyClient: MakeWsVerifyClient_(ctx, deps),
    ...(deflate_opts ? { perMessageDeflate: deflate_opts } : {}),
  });
}
