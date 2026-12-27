// web/server/ws/shell-handlers.mjs
//
// WS handlers for the bubble shells panel (spec 2026-10-15
// bubble-shells-entry §5.2 / §5.3). Thin: validation of the security-
// relevant inputs lives in the services (shell-output / shell-kill).

import { MSG, MakeShellOutputMessage } from "../protocol.mjs";
import { WsSend } from "../utils/broadcast.mjs";
import { ReadShellOutput_ } from "../services/shell-output.mjs";
import { HandleShellKill_ } from "../services/shell-kill.mjs";

export async function HandleShellOutputRequest(ctx, ws, msg) {
  const sid = msg?.session_id;
  if (typeof sid !== "string" || sid === "" || !ctx.session_store.Get(sid)) return;
  const req_seq = Number.isFinite(msg.req_seq) ? msg.req_seq : 0;
  const task_id = typeof msg.task_id === "string" ? msg.task_id : "";
  // The dispatcher does not await handlers: this async body must never reject.
  try {
    const r = await ReadShellOutput_(ctx, sid, task_id, msg.offset);
    WsSend(ws, MakeShellOutputMessage(sid, task_id, req_seq, r));
  } catch (err) {
    console.warn(`[shell-output] ${sid}: ${err?.message}`);
  }
}

export function HandleShellKill(ctx, ws, msg) {
  const sid = msg?.session_id;
  if (typeof sid !== "string" || sid === "" || !ctx.session_store.Get(sid)) return;
  HandleShellKill_(ctx, ws, msg);
}

export const SHELL_HANDLERS = {
  [MSG.SHELL_OUTPUT_REQUEST]: HandleShellOutputRequest,
  [MSG.SHELL_KILL]: HandleShellKill,
};
