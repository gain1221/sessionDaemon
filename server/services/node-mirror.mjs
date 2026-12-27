// web/server/services/node-mirror.mjs
// Node-mirror tap (cross-node-access plan §5.2 + builder-decision D1 +
// plan addendum #3: the whitelist filter is a HARD requirement and lives
// in ONE place — here, the publisher-side gate).
//
// ctx.node_mirror_publish is installed by InstallNodeMirrorTap_ at boot
// (index.mjs wiring, m2-t9) and called from broadcast.mjs WsSend /
// Broadcast / BroadcastSession + 4 bypass helpers (m2-t3). Contract:
//   - fire-and-forget: NEVER throws, NEVER blocks local send (iron law
//     §5.2). A tap failure must never break or delay local broadcast.
//   - whitelist gate: only NODE_EVENT_TYPES members are published. This
//     is the ≤1-publish iron law AND prevents per-connection on-connect
//     unicasts (session-list / server-hello / ui-prefs-snapshot /
//     structured-event / data) from polluting the relay DB.
//   - machine_client.PublishNodeEvent(type, sessionId, payload) is added
//     by m2-t5; until then (and whenever the machine client is absent)
//     the tap is a silent no-op — duck-typed, no import-time dependency.

import { NODE_EVENT_TYPES } from "./node-events-schema.mjs";
import { SetWsSendTap_ } from "../utils/broadcast.mjs";

// Simple every-100th suppress for the warn log so a chronic relay outage
// does not fill server logs. The iron law already guarantees the failure
// is silently absorbed; the log is purely for operator visibility.
let warn_suppress_counter_ = 0;

export function InstallNodeMirrorTap_(ctx) {
  ctx.node_mirror_publish = (msg, session_id) => {
    try {
      if (!msg) return;

      // Some call sites may pass an already-serialized string. Parse it;
      // parse failure = silent return (never throw, iron law).
      let obj = msg;
      if (typeof msg === "string") {
        try {
          obj = JSON.parse(msg);
        } catch {
          return;
        }
      }
      if (typeof obj !== "object") return;

      const type = obj.type;
      // Whitelist gate (addendum #3): single source of truth is
      // NODE_EVENT_TYPES in node-events-schema.mjs.
      if (!type || !NODE_EVENT_TYPES.has(type)) return;

      // m2-t5 not landed yet, or machine client absent: silent no-op.
      const publish = ctx.machine_client?.PublishNodeEvent;
      if (typeof publish !== "function") return;

      // Strip the wire `type` from the payload — it is passed separately
      // as the first positional argument to PublishNodeEvent. Keep all
      // other fields (including session_id, which relay treats as
      // optional routing metadata).
      const payload = { ...obj };
      delete payload.type;

      const sid = session_id ?? payload.session_id ?? null;
      publish.call(ctx.machine_client, type, sid, payload);
    } catch (e) {
      // fire-and-forget iron law: 永不抛
      warn_suppress_counter_ = (warn_suppress_counter_ + 1) % 100;
      if (warn_suppress_counter_ === 0) {
        console.warn(
          "[node-mirror] publish failed (suppressed, every 100th):",
          e?.message || e
        );
      }
    }
  };

  // Wire the WsSend unicast tap (m2-t3). WsSend cannot receive ctx, so the
  // tap is installed as a module-level hook in broadcast.mjs. The whitelist
  // gate inside node_mirror_publish filters on-connect unicasts (session-list,
  // server-hello, etc.) per addendum #3 — they never reach relay.
  SetWsSendTap_(ctx.node_mirror_publish);
}
