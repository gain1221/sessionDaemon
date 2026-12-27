// web/server/routes/node-handlers.mjs
//
// Cross-node-access m2-t7b — WS-side node-view handler. SetupWebSocket's
// connection handler (ws/connection.mjs) parses req.url and dispatches
// /node/<machineId>/ws upgrades here via ctx.node_ws_handler (set at boot by
// index.mjs — m2-t9 wiring). The local /ws flow stays byte-identical: same
// gate, same handlers, same heartbeat; node browsers are full wss.clients
// members and get ping-terminated by the same ping sweep.
//
// Isolation contract (CLAUDE.md iron law §5.2 + broadcast.mjs skip):
//   - ws._node_view = machineId is stamped IMMEDIATELY so Broadcast /
//     BroadcastSession skip this client — A's local status / session-list /
//     per-session data would corrupt the remote-node view. The consumer
//     re-emits remote events over this ws directly; local broadcasts NEVER
//     reach it.
//   - ⑫ mismatch → refuse (close 1008). Never throw in connection paths.
//   - Heartbeat: rely on the existing wss ping sweep — node browsers are in
//     wss.clients and ws._is_alive / pong are already initialized by the
//     connection handler before the branch (do NOT add a second sweep).

import { randomUUID } from "node:crypto";
import { CheckNodeGate_ } from "./node-api.mjs";
import { ParseClientMessage, MSG, MACHINE_SCOPE_CONTROL_TYPES, AUTO_ISSUED_CONTROL_TYPES } from "../protocol.mjs";

/**
 * Handle a /node/<machineId>/ws WebSocket connection.
 *
 * @param {object} ctx - AppContext (must carry node_view_consumer; machine_client
 *   is consulted indirectly via CheckNodeGate_ for cookie-mode account
 *   comparison). Portal mode (config.portal===true) callers MUST pass
 *   `consumer_override` — the per-user consumer resolved by the portal WS
 *   handler — since ctx.node_view_consumer is left unset on a portal server.
 * @param {object} ws - The ws.WebSocket instance (already initialized with
 *   _is_alive=true and a pong listener by SetupWebSocket's connection handler).
 * @param {object} req - The upgrade request (carries socket.remoteAddress +
 *   headers for CheckNodeGate_).
 * @param {string} machineId - The decoded <machineId> path segment.
 * @param {object|null} [consumer_override=null] - Optional per-user consumer
 *   (portal mode). When null (default), falls back to ctx.node_view_consumer —
 *   the byte-identical pre-portal path. When provided, used for
 *   RegisterBrowserWs / SendInput / UnregisterBrowserWs instead.
 */
export async function HandleNodeWsConnection(ctx, ws, req, machineId, consumer_override = null) {
  // 1. Stamp _node_view FIRST so any concurrent Broadcast / BroadcastSession
  //    on A's local sessions skips this client BEFORE the async gate await
  //    yields. The consumer's _EmitToBrowsers writes directly to ws.send — it
  //    does NOT go through Broadcast, so the stamp is what isolates the view.
  ws._node_view = machineId;

  try {
    // 2. ⑫ gate — same gate /node/<id>/api/* uses. Loopback (email=null) is
    //    allowed; cookie mode cross-checks the device-token account email.
    const gate = await CheckNodeGate_(ctx, req, machineId);
    if (ws.readyState > 1) return;
    if (gate.status !== 200) {
      console.warn(`[node-ws] gate refused machineId=${machineId} status=${gate.status}`);
      try { ws.close(gate.status === 503 ? 1013 : 1008, gate.error || "forbidden"); } catch {}
      return;
    }

    // 3. Consumer — provides RegisterBrowserWs (sends folded snapshot),
    //    SendInput (browser → remote node), UnregisterBrowserWs (cleanup).
    //    Portal mode passes consumer_override (the per-user consumer resolved
    //    by HandlePortalWsConnection_); non-portal falls back to the global
    //    ctx.node_view_consumer (byte-identical to the pre-portal path).
    if (gate.consumer && gate.consumer !== consumer_override) {
      ws.close(1013,"roster_unavailable");
      return;
    }
    const consumer = consumer_override ?? ctx.node_view_consumer;
    if (!consumer) {
      try { ws.close(1008, "node view unavailable"); } catch {}
      return;
    }
    consumer.RegisterBrowserWs(ws, machineId);

    // 4. Message handler — parse + dispatch. client-interests is handled
    //    inline (routes/ must not import ws/ lateral modules: AppContext
    //    dependency direction is routes/ + ws/ → services/ → utils/, never
    //    routes/ → ws/). The inline copy mirrors ws/connection.mjs's
    //    HandleClientInterests semantics verbatim (array check, cap 64,
    //    non-empty-string filter, replace semantics on ws._interest_sessions).
    //    Keeping the interests state on A's browser ws is what the consumer's
    //    _EmitToBrowsers filters on (same shape as local-session browsers).
    ws.on("message", (raw) => {
      try {
        const msg = ParseClientMessage(typeof raw === "string" ? raw : raw.toString("utf8"));
        if (!msg) return;
        // 1. client-interests → existing inline intercept, FIRST, unchanged.
        if (msg.type === MSG.CLIENT_INTERESTS) {
          // A capability-gated presence update never changes subscriptions,
          // goes to a target node, or affects authorization/liveness.
          if (msg.link_state !== undefined && msg.sessions === undefined) {
            if (ctx.config?.portal && ["hidden", "visible", "offline"].includes(msg.link_state)) {
              ws._portal_visibility = msg.link_state;
            }
            return;
          }
          HandleNodeInterests_(ws, msg);
          return;
        }
        // 2. Machine-scope control-plane ops → ack'd RPC control plane
        //    (spec §4 R1/R3 + §5.2 #2/#4). The consumer's SendControl_ resolves
        //    to a synthesized error frame {type:"error", code, message} | null;
        //    when non-null, send it back on the ORIGINATING browser ws (case ④
        //    success → null → no frame). Fire-and-forget at the routing layer
        //    for the RPC itself — the RPC result IS the receipt, so the
        //    SendControl_ promise is .catch()'d (log-only, never throw) to keep
        //    the emit side from contaminating the ws message handler.
        if (MACHINE_SCOPE_CONTROL_TYPES.has(msg.type)) {
          // D8 (spec round-4): auto-issued control sends (connect-time
          // update-status snapshot request — AUTO_ISSUED_CONTROL_TYPES) never
          // surface browser error frames. B-offline / B-restart (update-install-
          // now's own window) / DEK rewrap would otherwise toast on every
          // portal open with zero user action; those states are already visible
          // via offline-gray row + dek_pending banner. Log-only.
          const auto_issued = AUTO_ISSUED_CONTROL_TYPES.has(msg.type);
          consumer
            .SendControl_(machineId, msg)
            .then((frame) => {
              if (!frame) return;
              if (auto_issued) {
                console.warn(
                  `[node-ws] auto control op ${msg.type} failed (log-only, D8): ${frame.code} ${frame.message}`
                );
                return;
              }
              // `for`: additive attribution tag — which client operation this reply is for.
              // MapControlAckError_ returns a type-less frame; the routing
              // layer is the only place that knows which client operation it
              // belongs to. Old clients ignore the extra field.
              try { ws.send(JSON.stringify({ ...frame, for: msg.type })); } catch {}
            })
            .catch((e) => {
              console.warn("[node-ws] SendControl_ error:", e?.message || e);
            });
          return;
        }
        // 2b. history-request → the consumer's C5 path (I7, 2026-12-19
        //     refactor program §4.3): the ack'd RPC when the node declares
        //     `caps.history_rpc`, node-input otherwise. The consumer owns that
        //     choice and never throws; it resolves to exactly one outcome.
        //     Only two outcomes produce a frame — the reply (stamped with the
        //     request's id so the browser can match it) and `offline` (the
        //     same frame the node-input branch sends when it cannot emit).
        //     A dropped / timed-out request stays silent, exactly like the
        //     local view, and the browser's own reply timeout re-arms it.
        if (msg.type === MSG.HISTORY_REQUEST && typeof consumer.HistoryRequest === "function") {
          const request_id =
            typeof msg.request_id === "string" && msg.request_id.length > 0
              ? msg.request_id
              : randomUUID();
          Promise.resolve(consumer.HistoryRequest(machineId, { ...msg, request_id }))
            .then((outcome) => {
              if (!outcome) return;
              if (outcome.reply) {
                try { ws.send(JSON.stringify({ ...outcome.reply, request_id: outcome.request_id ?? request_id })); } catch {}
                // The reply came from the session's archive and asks for an
                // agent's latest page, which may be behind the node (I12). The
                // reply frame itself stays the node's own shape; this frame
                // says where the page came from, so the browser can show it.
                if (outcome.may_be_stale === true) {
                  try { ws.send(JSON.stringify({ type: "history-source", session_id: outcome.reply.session_id, agent_id: outcome.reply.agent_id, source: "archive" })); } catch {}
                }
              } else if (outcome.offline) {
                try { ws.send(JSON.stringify({ type: "node-link-state", offline: true })); } catch {}
              }
            })
            .catch((e) => {
              console.warn("[node-ws] HistoryRequest error:", e?.message || e);
            });
          return;
        }
        // 2c. numbered user input (I8, 2026-12-19 refactor program §4.3 C7):
        //     an `input` / `input-submit` carrying client_id + seq goes through
        //     the consumer's acknowledged path. The consumer resolves to the
        //     frames for THIS browser ws (input-ack, a draft-restore error, or
        //     the offline frame) and never sends them itself. Its first relay
        //     write happens synchronously, so inputs keep the browser's order.
        //     A consumer without SendUserInput keeps the envelope below.
        if (typeof consumer.SendUserInput === "function" && IsNumberedUserInput_(msg)) {
          Promise.resolve(consumer.SendUserInput(machineId, msg.session_id, msg))
            .then((frames) => {
              if (!Array.isArray(frames)) return;
              for (const frame of frames) {
                try { ws.send(JSON.stringify(frame)); } catch {}
              }
            })
            .catch((e) => {
              console.warn("[node-ws] SendUserInput error:", e?.message || e);
            });
          return;
        }
        // 3. Every other C→S message → existing node-input envelope, UNCHANGED.
        //    session_id is null when the message has no session binding (e.g.
        //    team-dissolve) — the consumer's SendInput passes it through
        //    verbatim. The remote node's local /ws handler decides what to do
        //    with each type.
        if (consumer.SendInput(machineId, msg.session_id ?? null, msg) === false) {
          ws.send(JSON.stringify({type:"node-link-state",offline:true}));
        }
      } catch (e) {
        console.warn("[node-ws] message error:", e?.message || e);
      }
    });

    // 5. Close — best-effort unregister. RegisterBrowserWs also installs its
    //    own close listener inside the consumer; UnregisterBrowserWs is
    //    idempotent (deletes matching set entries; second call no-ops).
    ws.on("close", () => {
      try { consumer.UnregisterBrowserWs(ws); } catch (e) {
        console.warn("[node-ws] close handler error:", e?.message || e);
      }
    });
  } catch (e) {
    console.warn("[node-ws] handler error:", e?.message || e);
    try { ws.close(1011, "node view error"); } catch {}
  }
}

const NUMBERED_USER_INPUT_TYPES = new Set([MSG.INPUT, MSG.INPUT_SUBMIT]);

/**
 * Whether a browser frame is a user input the browser numbers for delivery
 * confirmation (contract C7): an `input` / `input-submit` for a session that
 * carries a non-empty client_id and an integer seq. A frame with a partial or
 * malformed number is not one — it takes the unnumbered envelope.
 */
function IsNumberedUserInput_(msg) {
  return NUMBERED_USER_INPUT_TYPES.has(msg.type) &&
    typeof msg.session_id === "string" &&
    typeof msg.client_id === "string" && msg.client_id.length > 0 &&
    typeof msg.seq === "number" && Number.isInteger(msg.seq);
}

/**
 * Inline copy of ws/connection.mjs HandleClientInterests semantics. Kept inline
 * (not imported) because routes/ must not import ws/ lateral modules
 * (AppContext dependency direction: routes/ + ws/ → services/ → utils/).
 * The canonical version is in ws/connection.mjs — keep this in sync if that
 * changes. The interests state on ws._interest_sessions is what the consumer's
 * _EmitToBrowsers filters on when deciding which sessions to relay to A's
 * browser.
 */
function HandleNodeInterests_(ws, msg) {
  const sessions = msg.sessions;
  if (!Array.isArray(sessions)) {
    console.warn("[node-ws] client-interests: sessions is not an array");
    return;
  }
  if (sessions.length > 64) {
    console.warn(`[node-ws] client-interests: sessions cap 64 exceeded (${sessions.length})`);
    return;
  }
  const next = new Set();
  for (const sid of sessions) {
    if (typeof sid === "string" && sid.length > 0) next.add(sid);
  }
  ws._interest_sessions = next;
}
