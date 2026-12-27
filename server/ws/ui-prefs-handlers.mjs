// web/server/ws/ui-prefs-handlers.mjs
//
// WebSocket handlers for UI preferences.  Two client→server messages:
//
//   ui-prefs-get    → reply UI_PREFS_SNAPSHOT to caller only
//   ui-prefs-update → merge patch + broadcast UI_PREFS_CHANGED to all
//
// Validation: msg.patch must be a plain object (not array/null/primitive).
// Malformed input is silently ignored — a stale or buggy client should not
// crash the WS connection or trigger noisy error frames.
import { WsSend, Broadcast } from "../utils/broadcast.mjs";
import {
  MSG,
  MakeUiPrefsSnapshotMessage,
  MakeUiPrefsChangedMessage,
} from "../protocol.mjs";
import { IsPlainObject } from "../services/ui-prefs-store.mjs";

export function HandleUiPrefsGet(ctx, ws, _msg) {
  if (!ctx.ui_prefs) return;
  WsSend(ws, MakeUiPrefsSnapshotMessage(ctx.ui_prefs.Get()));
}

export function HandleUiPrefsUpdate(ctx, ws, msg) {
  if (!ctx.ui_prefs) return;
  if (!IsPlainObject(msg.patch)) return;
  ctx.ui_prefs.Update(msg.patch);
  Broadcast(ctx, MakeUiPrefsChangedMessage(ctx.ui_prefs.Get()));
}

export const UI_PREFS_HANDLERS = {
  [MSG.UI_PREFS_GET]: HandleUiPrefsGet,
  [MSG.UI_PREFS_UPDATE]: HandleUiPrefsUpdate,
};
