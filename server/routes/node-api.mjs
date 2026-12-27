// web/server/routes/node-api.mjs
//
// HTTP routes for cross-node access (spec §4):
//   GET    /node/:machineId/api/*path   transparent proxy to the remote node's /api
//   POST   /node/:machineId/api/*path   same handler (POST/PUT/PATCH bodies supported)
//   GET    /api/node-list                local + relay machine roster
//   POST   /api/node-rename              rename the local machine (B's local endpoint;
//                                        remote nodes are renamed via the transparent
//                                        /node/<id>/api/node-rename proxy → this route)
//
// ⑫ Security gate (account-mismatch → 403): anti multi-user-shared-machine privilege
// escalation (spec §4 ⑫).  /node/<id>/api/* paths BYPASS the HTTP entry gate —
// HandleHttpGate_ in services/login-gate.mjs only gates paths starting with "/api/",
// so every handler here must call CheckNodeGate_ itself.  The same helper is exported
// for m2-t7b's WS-side node-input bridge handlers.
import os from "node:os";
import { LinkMetric } from "../services/link-metrics.mjs";
import { ReadBudget, Within } from "../services/node-read-policy.mjs";
import { DecideGate_ } from "../services/login-gate.mjs";
import { PickForwardedHeaders } from "../services/node-api-headers.mjs";
import { RelayDeviceCredentialStore } from "../services/relay-device-credential-store.mjs";
import {
  NodeRosterEntry_, NODE_ROSTER_UPDATE_TYPE,
} from "../services/portal-consumer-pool.mjs";
import { Broadcast } from "../utils/broadcast.mjs";

// attach-overhaul §6.1 闸放宽:对齐三道闸 16MB(relay maxHttpBufferSize +
// B 侧 NODE_API_REQ_BODY_MAX_BYTES 同轮放宽)。跨节点上传走 b64+加密双重
// 膨胀(~×1.78),16MB 闸下有效载荷 ~8.9MB,与 client 自适应片上限 4MB 匹配。
const PROXY_MAX_BODY = 16 * 1024 * 1024;

// ---------- ⑫ shared gate helper (exported for m2-t7b WS handlers) ----------

/**
 * Account-mismatch gate for /node/<id>/api/* and the WS node-input bridge.
 *
 * Loopback mode (email=null) → allowed: a local browser is the same trust
 * level as local /api access.  Cookie mode → cross-check the gate email
 * against the local machine's relay account: the credential file's email
 * first, then the in-memory device-token account; a mismatch is 403
 * account_mismatch, and no account at all is 403 account_unbound (default
 * deny — see DecideCookieAccountGate_).
 *
 * Portal mode (config.portal === true — spec §5.3 isolation iron wall):
 * every node-api request is scoped to the session user's own account.
 * Loopback in portal mode returns verdict.email=null → 401 (portal mode
 * allows NO anonymous access, even from localhost — a co-located attacker
 * on the portal box must not reach /node/<id>/api/* without a cookie).
 * For paths with req.params.machineId (the /node/:machineId/api/* route),
 * the machine must be in this identity's per-account roster from the
 * portal_consumer_pool; an absent machine is cross-account → 403
 * account_mismatch. /api/node-list and /api/node-rename have no machineId
 * — CheckNodeGate_ only verifies the email here; the handler does its own
 * per-identity scoping using the returned email.
 *
 * @returns {Promise<{status: 200} | {status: 200, email: string} | {status: 401, error: "unauthorized"} | {status: 403, error: "account_mismatch"|"account_unbound"|"identity_not_found"}>}
 */
export async function CheckNodeGate_(ctx, req, targetId = null) {
  const verdict = DecideGate_(ctx, req);
  if (!verdict.ok) return { status: 401, error: "unauthorized" };

  // 本进程自己的 relay 桥接（进程内凭证，relay 已按账号路由）→ 直接放行。
  // 必须排在 portal 分支之前：portal 机器自身的桥接 verdict.email 为 null，
  // 会被下面的 `if (!email) return 401` 打死（spec 2026-12-08 §4.2）。
  if (verdict.mode === "internal") return { status: 200 };

  // Portal mode (standalone browser node v2): per-identity scoping. The pool
  // list is per-identity; a machine absent from it is someone else's row.
  if (ctx?.config?.portal === true) {
    const email = verdict.email;
    if (!email) return { status: 401, error: "unauthorized" };
    const machine_id = targetId || req?.params?.machineId || null;
    if (machine_id) {
      const pool = ctx.portal_consumer_pool;
      const roster = pool?.GetRoster ? await pool.GetRoster(email) : null;
      if (roster && roster.state !== "fresh" && roster.state !== "cached") {
        return { status: 503, error: "roster_unavailable" };
      }
      const nodes = pool?.GetRoster ? roster?.nodes : await pool?.GetMachineList(email);
      if (nodes === null || nodes === undefined) {
        return { status: 403, error: "identity_not_found" };
      }
      if (!Array.isArray(nodes) || !nodes.some((n) => n.id === machine_id)) {
        return { status: 403, error: "account_mismatch" };
      }
      if (roster?.consumer) return {status:200, email, consumer:roster.consumer};
    }
    return { status: 200, email };
  }

  // 本实例自己的操作者（本机 token）：roster 本来就来自本节点自己的 relay 账号，
  // 与 loopback 时代的语义一致，只是现在需要凭证（spec 2026-12-08 §4.2）。
  if (verdict.mode === "local") return { status: 200 };

  if (verdict.mode === "cookie") {
    const gate = await DecideCookieAccountGate_(ctx, verdict.email);
    if (gate !== null) return gate;
  }
  return { status: 200 };
}

// Cookie-mode account cross-check. The relay credential file is the local
// source of truth, so the verdict does not depend on relay reachability:
//   1. relay-device.json carries an email → compare it with the cookie email.
//   2. It carries none → compare the in-memory account instead.
//   3. No account is found anywhere, or the lookup throws → deny. This node
//      has no relay account, so there is nothing a cross-node proxy could
//      reach; the old behaviour (allow) only moved the failure downstream.
// Returns null when the request may pass.
async function DecideCookieAccountGate_(ctx, cookie_email) {
  const home = ctx?.config?.effective_home || ctx?.config?.canonical_home;
  // Without a configured home the store would fall back to the OS home
  // directory; do not consult a node this ctx does not name.
  let account_email = home ? new RelayDeviceCredentialStore(home).Email() : null;
  if (!account_email) {
    try {
      account_email = (await ctx.machine_client?.GetDeviceTokenAccount?.())?.email ?? null;
    } catch {
      account_email = null;
    }
  }
  if (!account_email) return { status: 403, error: "account_unbound" };
  if (account_email !== cookie_email) return { status: 403, error: "account_mismatch" };
  return null;
}

// ---------- response helpers ----------

function SendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

// ---------- body reader (best-effort JSON; raw string fallback) ----------

function ReadBody(req, res, cb) {
  const chunks = [];
  let size = 0;
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > PROXY_MAX_BODY) {
      aborted = true;
      SendJson(res, 413, { error: "payload_too_large" });
      req.resume();
      return;
    }
    chunks.push(chunk);
  });
  req.on("error", () => { /* client aborted */ });
  req.on("end", () => {
    if (aborted) return;
    const buf = Buffer.concat(chunks);
    if (buf.length === 0) return cb(null);
    try {
      return cb(JSON.parse(buf.toString("utf8")));
    } catch {
      // Best-effort: pass raw string if JSON.parse fails.
      return cb(buf.toString("utf8"));
    }
  });
}

// ---------- shared proxy handler (GET + POST share one path) ----------

function HandleNodeProxy_(ctx, req, res) {
  (async () => {
    // Count authorization against the same deadline as the RPC. A slow
    // shared roster refresh may finish, but must not trigger a late dispatch.
    const route = "/api/" + (req.params.path || "").replace(/^\/+/, "").replace(/^api\//, "");
    const budget = ctx.config?.portal && process.env.PORTAL_SHORT_LOOKUP !== "0" && ReadBudget(req.method,route);
    const start = performance.now();
    const deadline = budget ? start + budget : undefined;
    res.once?.("finish", () => LinkMetric(`proxy.${Math.floor(res.statusCode / 100)}xx`, performance.now()-start));
    const cancel = new AbortController();
    res.once?.("close", () => cancel.abort());
    const gate = budget ? await Within(CheckNodeGate_(ctx,req),budget,{status:503,error:"roster_unavailable"},cancel.signal)
      : await CheckNodeGate_(ctx, req);
    if (res.destroyed || cancel.signal.aborted) return;
    if (budget) LinkMetric("proxy.gate_ms", performance.now() - start);
    if (gate.status !== 200) {
      if (gate.status === 403) res.setHeader?.("X-Node-Gate", "denied");
      LinkMetric(`gate.${gate.status}`, performance.now() - start);
      return SendJson(res, gate.status, { error: gate.error });
    }
    // ② path reconstruction.  req.params.path is everything after
    // /node/<id>/api/ WITHOUT a leading slash; the browser's remote fetch
    // convention is nodeApiFetch("/api/foo") → /node/<id>/api/foo, so the
    // canonical remote path is "/api/" + params.path (mirrors the plan sketch:
    // req.url.replace(/^\/node\/[^/]+/, "") which keeps the /api/ segment).
    // A remote path that already carries its own /api/ prefix (legacy
    // double-prefix form /node/<id>/api/api/foo) is normalized back to the
    // single-prefix form so both conventions hit B's /api/foo.
    const { machineId } = req.params;
    const raw_path = (req.params.path || "").replace(/^\/+/, "");
    const path = raw_path.startsWith("api/") || raw_path === "api"
      ? "/" + raw_path
      : "/api/" + raw_path;
    // ②-bis raw query forwarding (spec §5.3): req.params.path captures the
    //    PATH ONLY (Router.handle matches against parsed.pathname — query is
    //    stripped). The portal→B proxy must forward the byte-for-byte raw
    //    query string so /api/browse-dir?path=/x reaches B as
    //    /api/browse-dir?path=/x (without it, portal directory browsing
    //    silently fell back to B's default home dir — zero UI change, zero
    //    error). Slice after the FIRST '?' so a value containing '?' stays
    //    byte-identical; a bare trailing '?' yields "" → no append (byte-
    //    identical to a no-query request).
    const q_index = typeof req.url === "string" ? req.url.indexOf("?") : -1;
    const raw_query = q_index >= 0 ? req.url.slice(q_index + 1) : "";
    const dispatch_path = raw_query
      ? path + "?" + raw_query
      : path;
    // ②-ter URI length cap (spec §5.3): full dispatched path+query > 16KB
    //    (16384 UTF-8 bytes) → 400 uri_too_long, fail BEFORE consumer dispatch
    //    (a >16KB path is either an abusive client or a misrouted upload —
    //    either way B would reject it, so fail closed at the portal).
    if (Buffer.byteLength(dispatch_path, "utf8") > 16384) {
      return SendJson(res, 400, { error: "uri_too_long" });
    }
    // ④ consumer selection — portal mode routes through THIS identity's
    //    per-user consumer from the pool (NOT the global ctx.node_view_consumer).
    //    Iron wall (spec §5.3): cross-identity traffic must NOT leak through
    //    the global consumer. CheckNodeGate_ already verified the machine is
    //    in this identity's roster; GetOrCreate returns the same entry across
    //    browsers (shared per identity).
    let consumer = ctx.node_view_consumer;
    if (ctx?.config?.portal === true) {
      const email = gate.email || req?.gate_auth?.email;
      if (!email) return SendJson(res, 401, { error: "unauthorized" });
      const entry = await ctx.portal_consumer_pool?.GetOrCreate(email);
      if (gate.consumer && gate.consumer !== entry?.consumer) return SendJson(res,503,{error:"roster_unavailable"});
      if (!entry?.consumer) {
        return SendJson(res, 403, { error: "identity_not_found" });
      }
      consumer = entry.consumer;
    }
    // ④-bis forwarded headers (personal-assistant §10 item 6 a): only the named ones, only on their paths —
    //    today the standby owner token on /api/standby* — and only to a node this caller's own roster names
    //    (ForwardedHeaders_ below). Everything else crosses exactly as before. A WRITE the token would have
    //    authorized but the roster does not carry is refused HERE (review 810 round 2): sent on bare, the
    //    target's reader-role 403 is indistinguishable from an invalid token to the client (which would then
    //    point its owner at re-pairing, the wrong remedy); a 403 of this proxy's own, with a code the client
    //    can name, says what actually happened. Reads keep their old pass-through shape.
    const { headers: fwd_headers, withheld } = ForwardedHeaders_(ctx, gate, machineId, dispatch_path, req.headers);
    if (withheld && (req.method === "POST" || req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE")) {
      return SendJson(res, 403, {
        error: "the owner credential is not carried to a node the caller's node list does not name",
        code: "STANDBY_TOKEN_NOT_FORWARDED",
      });
    }
    // ⑤ body for state-changing methods
    const hasBody = req.method === "POST" || req.method === "PUT" || req.method === "PATCH";
    if (!hasBody) {
      try {
        await DispatchNodeProxy_({ consumer, res, machineId, method: req.method, path: dispatch_path, body: null, deadline, signal: cancel.signal, fwd_headers });
      } catch (err) {
        console.error(`[node-api] proxy ${req.method} ${path}:`, err.message);
        SendJson(res, 500, { error: "node_api_failed" });
      }
      return;
    }
    ReadBody(req, res, async (body) => {
      try {
        await DispatchNodeProxy_({ consumer, res, machineId, method: req.method, path: dispatch_path, body, fwd_headers });
      } catch (err) {
        console.error(`[node-api] proxy ${req.method} ${path}:`, err.message);
        try { SendJson(res, 500, { error: "node_api_failed" }); } catch { /* already sent */ }
      }
    });
  })().catch((err) => {
    console.error(`[node-api] proxy ${req.method} outer:`, err.message);
    try { SendJson(res, 500, { error: "node_api_failed" }); } catch { /* already sent */ }
  });
}

// Whether `machineId` is a node this caller's own roster names — the only nodes a CREDENTIAL header is
// carried to (review 810 #4). Portal mode: the gate matched the machine against the caller's per-account
// roster (CheckNodeGate_ answers 403 for a machine outside it), which is the case iff it answered with the
// caller's email; its "internal" pass (this process's own relay bridge, no identity) names no node. The
// single-user modes: this node itself, or a node this account's consumer folded — the same map
// /api/node-list shows the caller, so the page can only be looking at one of these. An unknown target still
// gets its request, exactly as before; it just carries no credential (ForwardedHeaders_). Fail closed: a
// consumer that cannot say (no GetMachineStatus, a throw) names no node.
function TargetInRoster_(ctx, gate, machineId) {
  if (typeof machineId !== "string" || machineId === "") return false;
  if (ctx?.config?.portal === true) return gate?.status === 200 && typeof gate.email === "string" && gate.email !== "";
  try {
    const local_id = ctx.machine_client?.GetMachineId?.() ?? null;
    if (local_id != null && machineId === local_id) return true;
    return Object.hasOwn(ctx.node_view_consumer?.GetMachineStatus?.() ?? {}, machineId);
  } catch {
    return false;
  }
}

// The headers of this proxied call that cross to the target (personal-assistant §10 item 6 a): the named
// ones on their own paths — today the standby owner token on /api/standby* — and only when the target is in
// the caller's roster. The owner token is a WRITE credential valid from any origin and the viewer cannot
// tell which node's assistant it was minted for, so it is never handed to a node the viewer does not know as
// the caller's own. A READ to any other target still goes without it and lands there as a bare local
// request, which standby answers as a reader (reads serve — the viewer's read of another node's standby
// surface stays allowed). A WRITE does not go at all: sent bare it would be refused by the target as a
// reader's "owner credentials required" — a response the client cannot tell from an invalid token (review
// 810 round 2) — so the proxy itself refuses it with a code of its own ({ withheld: true } below).
function ForwardedHeaders_(ctx, gate, machineId, path, headers) {
  const picked = PickForwardedHeaders(path, headers);
  if (Object.keys(picked).length === 0 || TargetInRoster_(ctx, gate, machineId)) return { headers: picked, withheld: false };
  console.warn(`[node-api] owner credential not forwarded: node ${machineId} is not in the caller's node list`);
  return { headers: {}, withheld: true };
}

/**
 * @param {{ consumer: object, res: object, machineId: string, method: string, path: string, body: unknown,
 *            deadline?: number, signal?: AbortSignal, fwd_headers?: object }} call
 */
async function DispatchNodeProxy_({ consumer, res, machineId, method, path, body, deadline, signal, fwd_headers = null }) {
  // ⑥ consumer — duck-typed via NodeApiRequest. The consumer is chosen by the
  // caller: ctx.node_view_consumer in v1 mode, the per-identity entry.consumer
  // in portal mode (HandleNodeProxy_ resolves this before dispatching).
  if (!consumer?.NodeApiRequest) {
    return SendJson(res, 503, { error: "node_view_unavailable" });
  }
  let result;
  try {
    if (signal?.aborted || res.destroyed) return;
    const fast = deadline && consumer.HasShortLookup?.();
    // the forwardable headers only, and only when there are any: every other call keeps its exact old shape
    const fwd = fwd_headers != null && Object.keys(fwd_headers).length > 0 ? fwd_headers : null;
    result = await consumer.NodeApiRequest(machineId, { method, path, body, ...(fast ? {deadline, signal} : {}), ...(fwd != null ? {headers: fwd} : {}) });
    if (signal?.aborted || res.destroyed) return;
  } catch (err) {
    console.error(`[node-api] NodeApiRequest ${method} ${path}:`, err.message);
    return SendJson(res, 500, { error: "node_api_failed" });
  }
  // ⑦ response — pass through the consumer's status/body on ok, 502 on !ok.
  if (result.ok) {
    const status = result.result?.status ?? 200;
    const responseBody = result.result?.body ?? "";
    // attach-overhaul §6.1 A 侧闸值透传(V2 定论):成功代理响应携带
    // x-relay-max-envelope-bytes —— consumer 从 engine.io 握手读 relay 权威
    // maxPayload,换算成安全二进制上限(floor(maxPayload/2.09))下发浏览器,
    // client 自适应片上限 = min(4MB, 该值)。未知/未握手 → 头缺省(浏览器
    // 走保守默认)。只在 ok 分支带头:502/错误分支不带(浏览器只在成功
    // chunk 响应上消费该头)。
    const headers = { "Content-Type": "application/json" };
    if (/^\/api\/workspace-files(?:\/chunk)?(?:\?|$)/.test(path)) {
      headers["Cache-Control"] = "private, no-store";
    }
    try {
      const max_env = consumer?.GetRelayMaxEnvelopeBytes_?.();
      if (typeof max_env === "number" && max_env > 0) {
        headers["x-relay-max-envelope-bytes"] = String(max_env);
      }
    } catch { /* 透传头绝不连累代理主路径 */ }
    res.writeHead(status, headers);
    res.end(typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody));
    return;
  }
  const kind = result.code;
  if (!kind) return SendJson(res, 502, { error: result.error });
  const status = kind === "not_available" || kind === "lookup_unavailable" ? 503 :
    kind === "timeout" || kind === "target_disconnected" ? 504 : 502;
  if (status === 503) res.setHeader?.("Retry-After", "2");
  if (status !== 502) {
    res.setHeader?.("X-Node-Rpc", kind);
    LinkMetric(`proxy.${kind}`);
  }
  SendJson(res, status, {error:result.error, ...(kind ? {code:kind,source:"relay"} : {})});
}

// ---------- mock-page proxy (feature/webai-mock-page t-3, spec §5.5/§5.6) ----------
//
// GET /node/<id>/mock/*path → node's /mock/<path>. Deliberately a separate
// handler from HandleNodeProxy_:
//   - path reconstruction NEVER prepends /api/, and
//   - DispatchNodeProxy_ hardcodes Content-Type: application/json, while the
//     node's /mock/:token always answers HTML — the RPC envelope only carries
//     {status, body}, so the portal is the authoritative MIME source.
// The roster gate is identical (CheckNodeGate_ — same iron wall as /api/*).
function HandleNodeMockProxy_(ctx, req, res) {
  (async () => {
    // ① gate — same CheckNodeGate_ as HandleNodeProxy_ (roster iron wall).
    const gate = await CheckNodeGate_(ctx, req);
    if (gate.status !== 200) return SendJson(res, gate.status, { error: gate.error });
    const { machineId } = req.params;
    // ② path = "/mock/" + wildcard capture, never "/api/".
    const raw_path = (req.params.path || "").replace(/^\/+/, "");
    const path = "/mock/" + raw_path;
    // Forward the raw query byte-for-byte (Router strips it from params.path).
    const q_index = typeof req.url === "string" ? req.url.indexOf("?") : -1;
    const raw_query = q_index >= 0 ? req.url.slice(q_index + 1) : "";
    const dispatch_path = raw_query ? path + "?" + raw_query : path;
    if (Buffer.byteLength(dispatch_path, "utf8") > 16384) {
      return SendJson(res, 400, { error: "uri_too_long" });
    }
    // ③ consumer selection — portal mode routes through this identity's
    //    per-user consumer (iron wall: same as HandleNodeProxy_).
    let consumer = ctx.node_view_consumer;
    if (ctx?.config?.portal === true) {
      const email = gate.email || req?.gate_auth?.email;
      if (!email) return SendJson(res, 401, { error: "unauthorized" });
      const entry = await ctx.portal_consumer_pool?.GetOrCreate(email);
      if (!entry?.consumer) return SendJson(res, 403, { error: "identity_not_found" });
      if (gate.consumer && gate.consumer !== entry.consumer) return SendJson(res,503,{error:"roster_unavailable"});
      consumer = entry.consumer;
    }
    if (!consumer?.NodeApiRequest) return SendJson(res, 503, { error: "node_view_unavailable" });
    // ④ dispatch — GET, no body (mock pages are read-only).
    try {
      const result = await consumer.NodeApiRequest(machineId, { method: "GET", path: dispatch_path, body: null });
      if (!result.ok) return SendJson(res, 502, { error: result.error });
      const status = result.result?.status ?? 200;
      const html = result.result?.body ?? "";
      res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8", // §5.5 portal hardcodes MIME
        "X-Content-Type-Options": "nosniff",        // §5.6 Y4
        "Referrer-Policy": "no-referrer",
      });
      return res.end(typeof html === "string" ? html : String(html));
    } catch (err) {
      console.error(`[node-api] mock proxy GET ${dispatch_path}:`, err.message);
      try { SendJson(res, 500, { error: "node_api_failed" }); } catch { /* already sent */ }
    }
  })().catch((err) => {
    console.error(`[node-api] mock proxy outer:`, err.message);
    try { SendJson(res, 500, { error: "node_api_failed" }); } catch { /* already sent */ }
  });
}

// ---------- /api/node-list ----------

// Nodes from a source that carries no `state`: keep the fields as they are
// and add the two-state fallback (an online node counts as ready).
function WithNodeState_(nodes) {
  const out = [];
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || typeof node.id !== "string") continue;
    const entry = NodeRosterEntry_(node.id, { display_name: node.display_name, online: node.online,
      last_seen: node.last_seen, state: node.state }, node);
    if (entry) out.push(entry);
  }
  return out;
}

// The node list of a single-user server: the local entry first (always
// usable — it is serving the request), then the relay machines.
function BuildStandaloneNodeList_(ctx) {
  const standalone = ctx.config?.standalone === true;
  const localId = ctx.machine_client?.GetMachineId?.() ?? null;
  const localName = ctx.machine_client?.GetMachineDisplayName?.() ?? null;
  const nodes = [];
  // Skipped in standalone mode: the relay's self echo is skipped by the
  // continue below, so self never appears at all.
  if (!standalone) {
    nodes.push({
      id: localId,
      display_name: localName ?? os.hostname(),
      online: true,
      is_self: true,
      state: "ready",
    });
  }
  // Relay machines. The consumer folds this server's OWN mirrored node-events
  // too — the local node is already the authoritative first entry above, so
  // its relay echo is skipped here or the sidebar renders it twice.
  const status_map = ctx.node_view_consumer?.GetMachineStatus?.() ?? {};
  for (const [id, info] of Object.entries(status_map)) {
    if (!id) continue;
    if (localId && id === localId) continue;
    const node = NodeRosterEntry_(id, info, { is_self: id === localId });
    if (node) nodes.push(node);
  }
  return nodes;
}

// Broadcast skips node-view sockets on purpose: a browser that is viewing a
// node must not see this server's own session events. The roster is not a
// session event, and that browser is the one that polls the roster, so it is
// sent the frame directly.
function SendToNodeViewSockets_(ctx, frame) {
  const payload = JSON.stringify(frame);
  for (const client of ctx.wss?.clients ?? []) {
    if (!client._node_view || client.readyState !== client.OPEN) continue;
    try { client.send(payload); } catch (err) { console.error("[node-api] roster send:", err.message); }
  }
}

// Contract C9 (single-user server): when the consumer reports a roster change,
// send the list to every local browser. Every /ws connection here belongs to
// the same user, so a broadcast reaches exactly the right sockets; node-view
// sockets are excluded by Broadcast itself and sent the frame directly. One
// subscription per server.
const roster_subscribed_ = new WeakSet();
// Contexts whose roster subscription is live, i.e. whose browsers will be
// pushed roster changes and may slow their poll.
const roster_push_ready_ = new WeakSet();

function EnsureRosterSubscription_(ctx) {
  const consumer = ctx.node_view_consumer;
  if (roster_subscribed_.has(ctx) || typeof consumer?.OnRosterChange !== "function") return;
  roster_subscribed_.add(ctx);
  let last_sent = null;
  try {
    consumer.OnRosterChange(() => {
      const nodes = BuildStandaloneNodeList_(ctx);
      const key = JSON.stringify(nodes);
      if (key === last_sent) return;
      last_sent = key;
      const frame = { type: NODE_ROSTER_UPDATE_TYPE, nodes };
      try {
        Broadcast(ctx, frame);
        SendToNodeViewSockets_(ctx, frame);
      } catch (err) { console.error("[node-api] roster broadcast:", err.message); }
    });
    roster_push_ready_.add(ctx);
  } catch (err) {
    roster_subscribed_.delete(ctx);
    roster_push_ready_.delete(ctx);
    console.error("[node-api] roster subscription:", err.message);
  }
}

function HandleNodeList_(ctx, req, res) {
  (async () => {
    const gate = await CheckNodeGate_(ctx, req);
    if (gate.status !== 200) {
      if (gate.status === 403) res.setHeader?.("X-Node-Gate", "denied");
      return SendJson(res, gate.status, { error: gate.error });
    }
    // Portal mode (config.portal === true — spec §5.3): the response carries
    // only this identity's nodes (per-account scoping). The pool filters the
    // portal identity's own machine out — we just return what it gives us.
    // standalone:true mirrors the slim-deployment contract (no local session
    // engine in portal mode); portal_mode:true lets the client branch its UI.
    if (ctx?.config?.portal === true) {
      const email = gate.email || req?.gate_auth?.email;
      if (!email) return SendJson(res, 401, { error: "unauthorized" });
      const pool = ctx.portal_consumer_pool;
      const force = req.headers?.["x-node-roster-refresh"] === "1";
      const roster = pool?.GetRoster ? await pool.GetRoster(email, { force }) : null;
      const raw_nodes = pool?.GetRoster ? roster?.nodes : await pool?.GetMachineList(email);
      if (raw_nodes === null || raw_nodes === undefined) {
        return SendJson(res, 403, { error: "identity_not_found" });
      }
      // The roster path already carries `state`; the older machine-list path
      // does not, so it is derived here (two states when none is known).
      const nodes = pool?.GetRoster ? raw_nodes : WithNodeState_(raw_nodes);
      res.setHeader?.("Cache-Control", "private, no-store");
      // `roster_push` tells the browser whether roster changes will be pushed
      // to it; without it the browser keeps its short poll.
      return SendJson(res, 200, { nodes, standalone: true, portal_mode: true,
        roster_push: roster?.push === true,
        ...(roster ? { roster_state: roster.state, roster_age_ms: roster.age,
          ...(roster.reason === "credential" ? { rebind: true } : {}) } : {}) });
    }
    try {
      // Standalone browser node (slim deployment, no local session engine):
      // the response carries standalone:true so clients can hide self UI, and
      // the local entry is omitted entirely — it has no sessions. Non-
      // standalone servers answer standalone:false with the nodes shape
      // unchanged (backward compat for existing installs).
      const standalone = ctx.config?.standalone === true;
      const localId = ctx.machine_client?.GetMachineId?.() ?? null;
      // 2026-10-25 rename fix: the self entry must reflect a rename. The name
      // is persisted by RenameMachine / cli-rename (machine-display-name file);
      // GetMachineDisplayName returns null when never renamed → hostname
      // default (pre-rename behavior preserved).
      const nodes = BuildStandaloneNodeList_(ctx);
      EnsureRosterSubscription_(ctx);
      return SendJson(res, 200, { nodes, standalone, roster_push: roster_push_ready_.has(ctx) });
    } catch (err) {
      console.error("[node-api] /api/node-list:", err.message);
      return SendJson(res, 500, { error: "node_list_failed" });
    }
  })().catch((err) => {
    console.error("[node-api] /api/node-list outer:", err.message);
    try { SendJson(res, 500, { error: "node_list_failed" }); } catch { /* already sent */ }
  });
}

// ---------- /api/node-rename ----------

function HandleNodeRename_(ctx, req, res) {
  (async () => {
    const gate = await CheckNodeGate_(ctx, req);
    if (gate.status !== 200) {
      if (gate.status === 403) res.setHeader?.("X-Node-Gate", "denied");
      return SendJson(res, gate.status, { error: gate.error });
    }
    ReadBody(req, res, async (body) => {
      try {
        const name = body && typeof body === "object" && typeof body.name === "string"
          ? body.name.trim()
          : "";
        if (name.length < 1 || name.length > 64) {
          return SendJson(res, 400, { ok: false, message: "invalid_name" });
        }
        // Portal mode: rename via THIS identity's per-user rmc from the pool
        // (iron wall — spec §5.3). The pool's GetOrCreate returns the same
        // entry across calls; entry.rmc is the per-identity relay-machine-
        // client (its RenameMachine registers the new name on the relay).
        if (ctx?.config?.portal === true) {
          const email = gate.email || req?.gate_auth?.email;
          if (!email) return SendJson(res, 401, { error: "unauthorized" });
          // Symmetric to HandleNodeProxy_ (L162-164): entry null (identity not
          // in pool) → 403 identity_not_found; entry exists but rmc missing →
          // 503 machine_client_unavailable. The previous lumped `!entry?.rmc`
          // path made both cases 503, masking identity_not_found as a service
          // outage (caller couldn't distinguish "you don't exist" from "your
          // relay-machine-client is down").
          const entry = await ctx.portal_consumer_pool?.GetOrCreate(email);
          if (!entry) {
            return SendJson(res, 403, { error: "identity_not_found" });
          }
          if (!entry.rmc) {
            return SendJson(res, 503, { error: "machine_client_unavailable" });
          }
          const result = await entry.rmc.RenameMachine?.(name);
          if (!result) {
            return SendJson(res, 503, { error: "machine_client_unavailable" });
          }
          if (result.ok) {
            return SendJson(res, 200, { ok: true, name: result.name ?? name });
          }
          return SendJson(res, 400, { ok: false, message: result.message ?? "rename_failed" });
        }
        const result = await ctx.machine_client?.RenameMachine?.(name);
        if (!result) {
          return SendJson(res, 503, { error: "machine_client_unavailable" });
        }
        if (result.ok) {
          return SendJson(res, 200, { ok: true, name: result.name ?? name });
        }
        return SendJson(res, 400, { ok: false, message: result.message ?? "rename_failed" });
      } catch (err) {
        console.error("[node-api] /api/node-rename:", err.message);
        return SendJson(res, 500, { error: "node_rename_failed" });
      }
    });
  })().catch((err) => {
    console.error("[node-api] /api/node-rename outer:", err.message);
    try { SendJson(res, 500, { error: "node_rename_failed" }); } catch { /* already sent */ }
  });
}

// ---------- /api/node-link-diagnostics ----------

// Issue #116-4: read-only diagnostics for this consumer's link verdicts
// (standalone) or this portal identity's consumer (never the global one —
// same iron wall as the proxy). Same gate as /api/node-list.
function HandleNodeLinkDiagnostics_(ctx, req, res) {
  (async () => {
    const gate = await CheckNodeGate_(ctx, req);
    if (gate.status !== 200) {
      if (gate.status === 403) res.setHeader?.("X-Node-Gate", "denied");
      return SendJson(res, gate.status, { error: gate.error });
    }
    res.setHeader?.("Cache-Control", "private, no-store");
    let consumer = ctx.node_view_consumer;
    if (ctx?.config?.portal === true) {
      const email = gate.email || req?.gate_auth?.email;
      if (!email) return SendJson(res, 401, { error: "unauthorized" });
      const entry = await ctx.portal_consumer_pool?.GetOrCreate?.(email);
      consumer = entry?.consumer ?? null;
    }
    const diag = typeof consumer?.GetLinkDiagnostics === "function" ? consumer.GetLinkDiagnostics() : null;
    return SendJson(res, 200, diag && typeof diag === "object" ? diag : { machines: {}, read_targets: {} });
  })().catch((err) => {
    console.error("[node-api] /api/node-link-diagnostics outer:", err.message);
    try { SendJson(res, 500, { error: "node_link_diagnostics_failed" }); } catch { /* already sent */ }
  });
}

// ---------- registration ----------

export function RegisterNodeApiRoutes(router, ctx) {
  // opts {} — no relay_auth; gate is enforced inside each handler because
  // /node/<id>/api/* bypasses the HTTP entry gate (spec §4 ⑫).
  router.get("/node/:machineId/api/*path", (req, res) => HandleNodeProxy_(ctx, req, res));
  router.post("/node/:machineId/api/*path", (req, res) => HandleNodeProxy_(ctx, req, res));
  // mock-page proxy (spec §5.5) — must stay AFTER the /api/* templates but is
  // an independent prefix, never shadowing them.
  router.get("/node/:machineId/mock/*path", (req, res) => HandleNodeMockProxy_(ctx, req, res));
  router.get("/api/node-list", (req, res) => HandleNodeList_(ctx, req, res));
  router.get("/api/node-link-diagnostics", (req, res) => HandleNodeLinkDiagnostics_(ctx, req, res));
  router.post("/api/node-rename", (req, res) => HandleNodeRename_(ctx, req, res));
}
