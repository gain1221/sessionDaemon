// web/server/routes/auto-update-api.mjs
//
// GET /api/auto-update/status — loopback-only debug endpoint.
//
// No POST endpoints by design (spec §4.3). Install triggers go through WS
// so they're tied to UI state.

import { IsLoopbackAddr } from "../services/headless-runner.mjs";

export function RegisterAutoUpdateRoutes(router, ctx) {
  router.get("/api/auto-update/status", (req, res) => {
    if (!IsLoopbackAddr(req.socket.remoteAddress)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "loopback only" }));
      return;
    }
    const updater = ctx.auto_updater;
    if (!updater) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ enabled: false, error: "auto-update not initialized" }));
      return;
    }
    const snap = updater.client.GetSnapshot();
    const ui = updater.installer.GetUiState();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      enabled: snap.enabled,
      project: snap.project,
      hostname: snap.hostname,
      current_version: snap.current_version,
      staged: snap.staged,
      last_check_at: snap.last_check_at,
      ui_state: ui.state,
      countdown_remaining: ui.countdown_remaining,
      defer_count: ui.defer_count,
      defers_remaining: ui.defers_remaining,
    }));
  });
}
