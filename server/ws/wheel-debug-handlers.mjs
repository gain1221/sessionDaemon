// web/server/ws/wheel-debug-handlers.mjs
//
// WS handler for the passive wheel anomaly recorder (issue #323).
// Client drains its in-memory ring via `wheel-debug-event` messages; this
// handler validates and forwards to WheelDebugLogger.

import { MSG } from "../protocol.mjs";

function HandleWheelDebugEvent(ctx, ws, msg) {
  const logger = ctx.wheel_debug_logger;
  if (!logger) return;
  const sid = typeof msg.session_id === "string" ? msg.session_id : null;
  const events = Array.isArray(msg.events) ? msg.events : [];
  if (events.length === 0) return;
  logger.Append(events, sid);
}

export const WHEEL_DEBUG_HANDLERS = {
  [MSG.WHEEL_DEBUG_EVENT]: HandleWheelDebugEvent,
};
