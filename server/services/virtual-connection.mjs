// web/server/services/virtual-connection.mjs
//
// Virtual ws drop-in for the cross-node-access reverse-input bridge
// (plan builder-decision D2). Machine A's browser input is forwarded to
// machine B's existing WS_HANDLERS consumers (ws/input-handlers.mjs,
// ws/session-handlers.mjs) WITHOUT a real socket —
// replies route back via the `on_send` callback instead of Broadcast fanout.
//
// Shape contract verified against the consumers:
//   - send(payload): broadcast.mjs does `ws.send(JSON.stringify(msg))`;
//     virtual send parses the string and routes the object to on_send.
//   - readyState/OPEN: broadcast.mjs guards `ws.readyState === ws.OPEN`
//     before send; both are 1.
//   - _active_session_id: input-handlers.mjs / session-handlers.mjs read
//     `msg.session_id || ws._active_session_id` and write it on session start.
//   - _interest_sessions: null = undeclared (full fanout). session-handlers
//     guards `if (ws._interest_sessions) ws._interest_sessions.add(id)` —
//     null skips the add, matching the full-fanout semantic.
//   - _feedback_session_count: session-handlers.mjs seeds/reads the feedback
//     throttle counter; starts at 0.
//   - on(event, cb): backed by EventEmitter so close can be emitted internally
//     by the bridge via _emitClose() when the remote browser disconnects
//     (pool eviction).
//   - _socket.remoteAddress: auto-update-installer.mjs reads
//     `ws._socket?.remoteAddress` for peer_ip. Stubbed to loopback — the
//     virtual connection's "peer" is the relay, never an untrusted network.
//
// NOT added to ctx.wss.clients by design (connection.mjs heartbeat _is_alive
// + auth-gate _relay_auth would touch a machine that never pings; replies
// flow through on_send explicitly instead of Broadcast fanout). No handler
// calls ws.close() on the consumer ws, so no close() method is exposed —
// only _emitClose() for the bridge to signal remote-disconnect to listeners.

import { EventEmitter } from "node:events";

export function NewVirtualConnection_({ session_id = null, on_send = null } = {}) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  const ws = {
    readyState: 1, // WebSocket.OPEN
    OPEN: 1,
    _active_session_id: session_id,
    _interest_sessions: null,
    _feedback_session_count: 0,
    _socket: { remoteAddress: "127.0.0.1" },
    send(payload) {
      try {
        on_send?.(typeof payload === "string" ? JSON.parse(payload) : payload);
      } catch {
        // Swallow — fire-and-forget symmetry with broadcast.mjs's try/catch.
      }
    },
    on(event, cb) {
      emitter.on(event, cb);
      return ws;
    },
    _emitClose() {
      emitter.emit("close");
    },
  };
  return ws;
}
