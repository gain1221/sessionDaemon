// web/server/services/session-respawn.mjs
//
// Shared cold-respawn path (spec 2026-11-11-session-idle-suspend §4 D5).
//
// Both the web activation path (ws/session-handlers.mjs HandleSessionActivate)
// and the relay resume RPC (relay-machine-client resume-happy-session) need
// the same three steps: optionally wrap on_data with the feedback prompt,
// LazyRespawn (--resume + transcript heal; EnsureSession is handled inside),
// and broadcast session-respawned. Single source so the two entry points can
// never drift.
//
// `lazy_respawn` is injectable for unit tests (the real one forks a PTY).

import { LazyRespawn } from "./session-utils.mjs";
import { WrapWithFeedbackPrompt } from "./feedback-prompt.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeSessionRespawnedMessage } from "../protocol.mjs";

/**
 * @param {object} ctx
 * @param {object} session  persisted session row (id / features / feedback / cli_backend_id / ...)
 * @param {{on_data: Function, on_exit: Function, lazy_respawn?: Function}} opts
 */
export function RespawnSession_(ctx, session, { on_data, on_exit, lazy_respawn = LazyRespawn } = {}) {
  if (!ctx || !session || typeof session.id !== "string") {
    throw new Error("RespawnSession_: ctx and a persisted session row are required");
  }
  if (typeof on_data !== "function" || typeof on_exit !== "function") {
    throw new Error("RespawnSession_: on_data and on_exit callbacks are required");
  }
  const use_feedback_wrapper =
    session.feedback === true && session.cli_backend_id === "sessionDae";
  const effective_on_data = use_feedback_wrapper
    ? WrapWithFeedbackPrompt(on_data)
    : on_data;
  lazy_respawn(ctx, session.id, session, effective_on_data, on_exit);
  Broadcast(ctx, MakeSessionRespawnedMessage(session.id));
}
