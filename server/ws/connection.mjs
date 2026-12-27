// web/server/ws/connection.mjs
import { CanOpenLocalDocuments } from "../services/workspace-files.mjs";
import { hostname } from "node:os";
import {
  ParseClientMessage,
  MSG,
  MakeSessionListMessage,
  MakeServerHelloMessage,
  MakeCliBackendCaps_,
  MakeUiPrefsSnapshotMessage,
  MakeSessionStatusSnapshotMessage,
} from "../protocol.mjs";
import { WsSend, Broadcast, WithRunProjection } from "../utils/broadcast.mjs";
import { MakeProviderListPayload, PreloadAllProviderModels } from "../services/provider.mjs";
import {
  HandleSessionCreate, HandleSessionStop, HandleSessionDelete,
  HandleSessionSwitch, HandleSessionActivate, HandleSessionRestore,
  HandleSessionRename, HandleHistoryRequest,
} from "./session-handlers.mjs";
// D3(spec 2026-09-23 §4)agent-reconcile-request handler。独立 import 语句:
// 既有 import 块被 ws-history-registration.test.mjs 精确钉(协同不翻转),
// 同 module 双 import 是合法 ESM,保持既有钉零改。
import { HandleAgentReconcile } from "./session-handlers.mjs";
import { INPUT_HANDLERS } from "./input-handlers.mjs";
import { TEAM_HANDLERS } from "./team-handlers.mjs";
import { AUTO_UPDATE_HANDLERS } from "./auto-update-handlers.mjs";
import { UI_PREFS_HANDLERS } from "./ui-prefs-handlers.mjs";
import { WHEEL_DEBUG_HANDLERS } from "./wheel-debug-handlers.mjs";
import { SHELL_HANDLERS } from "./shell-handlers.mjs";
import {
  ValidateRelayWsRequest,
  RedactRelayTicketFromUrl_,
} from "../services/relay-auth-gate.mjs";

const WS_HANDLERS = {
  [MSG.SESSION_CREATE]:   HandleSessionCreate,
  [MSG.SESSION_STOP]:     HandleSessionStop,
  [MSG.SESSION_DELETE]:   HandleSessionDelete,
  [MSG.SESSION_SWITCH]:   HandleSessionSwitch,
  [MSG.SESSION_ACTIVATE]: HandleSessionActivate,
  [MSG.SESSION_RESTORE]:  HandleSessionRestore,
  [MSG.SESSION_RENAME]:   HandleSessionRename,
  [MSG.HISTORY_REQUEST]: HandleHistoryRequest,
  [MSG.AGENT_RECONCILE_REQUEST]: HandleAgentReconcile,
  [MSG.CLIENT_INTERESTS]: HandleClientInterests,
  ...INPUT_HANDLERS,
  ...TEAM_HANDLERS,
  ...AUTO_UPDATE_HANDLERS,
  ...UI_PREFS_HANDLERS,
  ...WHEEL_DEBUG_HANDLERS,
  ...SHELL_HANDLERS,
};

const WS_PING_INTERVAL_MS = 30_000;

// §4.2.2 — HandleClientInterests: 客户端声明当前查看的会话集合。
// replace 语义：每次声明替换全量。cap 64 / 类型校验。
// null = 未声明（旧客户端兼容，全量）；Set<string> = 已声明。
// 内容校验（array 形状 / cap 64 / 非空字符串过滤）集中在此处，
// parser 只做 type-only whitelist（见 protocol-interests.test.mjs）。
//
// Exported (cross-node-access m2-t7b): routes/node-handlers.mjs's
// HandleNodeInterests_ is an inline copy with a comment pointing here; keeping
// the interests state on the browser ws is what the consumer's _EmitToBrowsers
// filters on, so node-view browsers reuse the SAME ws._interest_sessions state
// shape as local-session browsers. routes/ must not import ws/ lateral modules
// (AppContext dependency direction), so the body is duplicated, not shared.
export function HandleClientInterests(ctx, ws, msg) {
  const sessions = msg.sessions;
  if (!Array.isArray(sessions)) {
    console.warn("[server] client-interests: sessions is not an array");
    return;
  }
  if (sessions.length > 64) {
    console.warn(`[server] client-interests: sessions cap 64 exceeded (${sessions.length})`);
    return;
  }
  const next = new Set();
  for (const sid of sessions) {
    if (typeof sid === "string" && sid.length > 0) next.add(sid);
  }
  ws._interest_sessions = next;
}

export function SetupWebSocket(ctx) {
  ctx.wss.on("connection", async (ws, req) => {
    // Heartbeat tracking must be initialised before the async auth await so
    // that the ping interval never sees an undefined _is_alive value on this
    // socket and so auth-pending sockets are treated as alive rather than
    // silently escaping termination.
    ws._is_alive = true;
    ws.on("pong", () => { ws._is_alive = true; });

    // Cross-node-access m2-t7b: with the `path: "/ws"` filter dropped (so
    // /node/<id>/ws upgrades reach this same gated WSS), branch on the URL
    // pathname BEFORE the local /ws flow. /ws → fall through unchanged;
    // /node/<id>/ws → dispatch to ctx.node_ws_handler (set up by m2-t9's
    // index.mjs wiring); any other path → close 1008 so stray upgrades are
    // terminated here, not left hanging. Parse failure → "/ws" (safe fall-
    // through; parse failure on a real /ws would have collapsed to "/" and
    // closed 1008 below — but only an unparseable req.url reaches here, and
    // such a request could not have completed the upgrade handshake, so the
    // branch is defense-in-depth).
    let pathname = "/ws";
    try {
      pathname = new URL(req?.url || "/", "http://placeholder.invalid").pathname;
    } catch {
      pathname = "/ws";
    }
    const m = pathname.match(/^\/node\/([^/]+)\/ws$/);
    if (m) {
      if (typeof ctx.node_ws_handler === "function") {
        try {
          await ctx.node_ws_handler(ws, req, decodeURIComponent(m[1]));
        } catch (e) {
          console.warn("[server] node ws handler error:", e?.message || e);
          try { ws.close(1011, "node view error"); } catch {}
        }
      } else {
        try { ws.close(1008, "node view unavailable"); } catch {}
      }
      return;
    }
    if (pathname !== "/ws") {
      try { ws.close(1008, "unknown websocket path"); } catch {}
      return;
    }

    // Log connection URL with relay_ticket redacted so the value never
    // appears in server logs. The peer IP is the kernel-supplied socket
    // address — the operator's only way to spot a bogus loopback verdict in
    // container deployments (spec §5 #10).
    const safe_url = RedactRelayTicketFromUrl_(req?.url || "");
    console.log(`[server] Client connected ${safe_url} (ip=${req?.socket?.remoteAddress || "unknown"})`);

    // Gate: validate relay ticket before sending any session data.
    // Wrap in try/catch so that any unexpected throw during validation
    // terminates the socket rather than leaving it open unauthenticated.
    let auth;
    try {
      auth = await ValidateRelayWsRequest(req, ctx);
    } catch (err) {
      console.error("[server] Unexpected error in relay auth gate:", err);
      ws.terminate();
      return;
    }
    if (!auth.ok) {
      // auth.error is always a static string (never contains the ticket).
      ws.close(1008, auth.error);
      return;
    }

    // Attach auth result so downstream handlers can inspect it if needed.
    ws._relay_auth = auth;

    // ④-a(spec 2026-09-22 §4.4):新认证连接可能错过了断线期间的 OSC 9999
    // token 帧 —— scanner 的 last-broadcast 七键缓存会把重播吞进早退门。重
    // 置后下一次 2s 扫描对每个 alive 会话无条件重播当前值(对其他在线客户端
    // MONOTONE 幂等无害)。认证成功后才会到达此行(未认证连接在上方 return)。
    ctx.session_state_scanner?.ResetBroadcastCache_();

    // Track which session this WS is viewing.
    ws._active_session_id = null;

    // §4.2.2 — null = 未声明（旧客户端兼容，全量）; Set<string> = 已声明。
    // BroadcastSession reads this: null → send to all; Set → check membership.
    ws._interest_sessions = null;

    // Send server-hello first so the client has version + hostname before
    // any other messages. Hostname is used to label which sessionDae the
    // user is currently connected to in the auto-update banner. The 3rd arg
    // is the S→C capability channel (spec 2026-10-05 §7.5): additive field,
    // wholly absent until a CLI backend probe has stamped caps on ctx.
    // 6th arg = server dist build fingerprint (attach-overhaul MR-A, spec
    // §6.6): computed once at boot; null (test/bare env) → field absent.
    // Only the serving node knows its own capabilities. A portal synthesizing
    // a remote hello must never advertise its own desktop or API on behalf of a node.
    WsSend(ws, {
      ...MakeServerHelloMessage(
        ctx.config.server_version || "unknown", hostname(), MakeCliBackendCaps_(ctx),
        false, false, ctx.config.server_build_id,
      ),
      workspace_files: true,
      side_sessions: true,
      local_open: CanOpenLocalDocuments(),
    });

    // Send current session list on connect.
    WsSend(ws, MakeSessionListMessage(ctx.session_store.List().map((s) => WithRunProjection(ctx, s.id, s)), ctx.config));

    // Push authoritative status/bg/agents snapshot so a reconnecting browser
    // gets the true bg without depending on catching mid-stream status
    // broadcasts. Without this, a reconnect leaves bg=0 (yellow LED) until
    // the CLI emits a fresh OSC 9998 — could be never if the session is idle.
    WsSend(ws, MakeSessionStatusSnapshotMessage(ctx.session_store.List()));

    // Push UI prefs snapshot so first paint has authoritative state without
    // waiting for the client's explicit ui-prefs-get.
    if (ctx.ui_prefs) {
      WsSend(ws, MakeUiPrefsSnapshotMessage(ctx.ui_prefs.Get()));
    }

    // Send provider list (capability list — no models; spec 2026-07-30 §3.5)
    // on connect.
    const any_loaded = ctx.providers.some((p) => p.models.length > 0);
    if (any_loaded) {
      WsSend(ws, MakeProviderListPayload(ctx));
    } else {
      // Preload failed — try fetching now (proxy may be ready by the time a user opens the page).
      PreloadAllProviderModels(ctx)
        .then(() => {
          Broadcast(ctx, MakeProviderListPayload(ctx));
        })
        .catch((err) => {
          console.error(`[server] Lazy provider model fetch failed:`, err.message);
        });
    }

    ws.on("message", (raw_msg) => {
      try {
        const str = typeof raw_msg === "string" ? raw_msg : raw_msg.toString("utf-8");
        const msg = ParseClientMessage(str);
        if (!msg) return; // Invalid or unknown message — ignore.

        const handler = WS_HANDLERS[msg.type];
        if (handler) handler(ctx, ws, msg);
      } catch (err) {
        console.error("[server] Error handling WS message:", err);
      }
    });

    ws.on("close", () => {
      console.log("[server] Client disconnected");
      // Don't kill PTYs on disconnect — they run in background.
    });
  });

  // Ping-pong heartbeat (detect dead connections).
  ctx.ws_ping_timer = setInterval(() => {
    for (const client of ctx.wss.clients) {
      if (client._is_alive === false) {
        // No pong received since last ping — terminate.
        client.terminate();
        continue;
      }
      client._is_alive = false;
      client.ping();
    }
  }, WS_PING_INTERVAL_MS);
  // Clean up on server close.
  ctx.wss.on("close", () => clearInterval(ctx.ws_ping_timer));
}
