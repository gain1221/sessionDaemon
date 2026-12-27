// web/server/ws/auto-update-handlers.mjs
//
// WS message handlers for the auto-update flow. Three client→server
// messages:
//   update-defer        — user dismiss in countdown (UX no-op outside countdown)
//   update-install-now  — trigger install immediately. Body may carry { force:true }
//                         after a >=1h gate-blocked stretch; the installer runs
//                         the truth-check (age >= 1h && some gate busy) before
//                         honoring it. Non-force calls bypass all gates (D6:
//                         user has decided).
//   update-status       — snapshot request from a freshly-connected client.
//
// All handlers go through ctx.auto_updater (set in index.mjs); if it's
// null (auto-update disabled or boot ordering bug), they're no-ops.

import {
  MSG,
  MakeUpdateDownloadingMessage,
  MakeUpdateStagedMessage,
  MakeUpdateCountdownMessage,
  MakeUpdateInstallingMessage,
  MakeAutoUpdateScannerDisabledMessage,
} from "../protocol.mjs";
import { WsSend } from "../utils/broadcast.mjs";
import { AUTO_INSTALL_CONSTANTS } from "../services/auto-update-installer.mjs";

export const AUTO_UPDATE_HANDLERS = {
  [MSG.UPDATE_DEFER]:       (ctx, _ws, _msg) => HandleDefer(ctx),
  [MSG.UPDATE_INSTALL_NOW]: (ctx, ws, msg)   => HandleInstallNow(ctx, ws, msg),
  [MSG.UPDATE_STATUS]:      (ctx, ws, _msg)  => HandleStatus(ctx, ws),
};

function HandleDefer(ctx) {
  const inst = ctx.auto_updater?.installer;
  if (!inst) return;
  inst.HandleDefer();
}

function HandleInstallNow(ctx, ws, msg) {
  const inst = ctx.auto_updater?.installer;
  if (!inst) return;
  // Forward the message verbatim plus the ws — the installer needs ws so it
  // can target a single rejection reply (force-too-early / no-active-gates /
  // already-installing) at the requesting client without disturbing others.
  inst.HandleInstallNow(msg || {}, ws);
}

function HandleStatus(ctx, ws) {
  const inst = ctx.auto_updater?.installer;
  if (!inst) return;
  // Re-emit current state to the requesting client only. Post spec
  // 2026-06-08 (D5) the server only carries 5 banner states; old
  // blocked/stuck branches are gone — the client derives "blocked_1h" from
  // staged_at age + the silence of an auto-install.
  const ui = inst.GetUiState();
  const project_id = ctx.auto_updater.client.PROJECT_ID;
  if (ui.state === "downloading") {
    WsSend(ws, MakeUpdateDownloadingMessage(ui.version, ui.current_version));
  } else if (ui.state === "available") {
    WsSend(ws, MakeUpdateStagedMessage(project_id, ui.version, ui.current_version, ui.staged_at, ui.defer_count));
  } else if (ui.state === "countdown") {
    WsSend(ws, MakeUpdateCountdownMessage(ui.version, ui.countdown_remaining));
  } else if (ui.state === "installing") {
    WsSend(ws, MakeUpdateInstallingMessage(ui.version, AUTO_INSTALL_CONSTANTS.COUNTDOWN_SECONDS));
  }
  // hidden → no message; client default is hidden.

  // Subagent-guard scanner status is a separate top-priority alert, not
  // part of the banner FSM. A client that reconnects after the scanner
  // tripped never receives the original broadcast (it fires once on the
  // disable transition), so re-snapshot here. The flag is sticky on the
  // server until restart, matching the client's sticky reducer.
  const scanner = ctx.agent_busy_scanner;
  if (scanner && scanner.disabled_ === true) {
    WsSend(ws, MakeAutoUpdateScannerDisabledMessage(scanner.disabled_reason_ || "unknown"));
  }
}
