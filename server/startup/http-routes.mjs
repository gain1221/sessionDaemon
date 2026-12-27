// web/server/startup/http-routes.mjs
//
// Pure HTTP route wiring for startup. This module intentionally only builds a
// Router and registers route families; it must not touch session recovery,
// migration, reconcile, auto-respawn, or any persisted data.

import { Router } from "../routes/router.mjs";
import { RegisterApiRoutes } from "../routes/api.mjs";
import { RegisterBrowseRoutes } from "../routes/browse.mjs";
import { RegisterMockRoutes } from "../routes/mock.mjs";
import { RegisterTeamApiRoutes } from "../routes/team-api.mjs";
import { RegisterDispatchApiRoutes } from "../routes/dispatch-api.mjs";
import { RegisterAutoUpdateRoutes } from "../routes/auto-update-api.mjs";
import { RegisterAuthApiRoutes } from "../routes/auth-api.mjs";
import { RegisterFeedbackRoutes } from "../routes/feedback-api.mjs";
import { RegisterModelApiRoutes } from "../routes/model-api.mjs";
import { RegisterNodeApiRoutes } from "../routes/node-api.mjs";
import { RegisterLongTaskApiRoutes } from "../routes/long-task-api.mjs";
import { RegisterStandbyApiRoutes } from "../routes/standby-api.mjs";
import { RegisterAssistantSettingRoutes } from "../routes/assistant-setting-api.mjs";
import { RegisterPetShellRoutes } from "../routes/pet-shell-api.mjs";
import { RegisterImportRoutes } from "../routes/import.mjs";
import { SessionImportService } from "../services/session-import.mjs";

// CORS: allow the Canon host (same-domain reverse-proxy SSO) and localhost
// origins. The relay portal origins are gone with the relay migration.
const CANON_ORIGINS = [
  "https://canon.sessiondae.invalid",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

export function CreateHttpRouter(ctx, history_scanner, claude_dirs = []) {
  const router = new Router({ cors: { allowed_origins: CANON_ORIGINS } });
  RegisterApiRoutes(router, ctx);
  RegisterBrowseRoutes(router, ctx, history_scanner);
  RegisterMockRoutes(router, ctx);
  RegisterTeamApiRoutes(router, ctx);
  RegisterDispatchApiRoutes(router, ctx);
  RegisterAutoUpdateRoutes(router, ctx);
  RegisterAuthApiRoutes(router, ctx);
  RegisterFeedbackRoutes(router, ctx);
  RegisterModelApiRoutes(router, ctx);
  RegisterNodeApiRoutes(router, ctx);
  RegisterLongTaskApiRoutes(router, ctx);
  // External-session migration import (spec 2026-11-11). The service owns the
  // scan/convert/create transaction; routes are thin HTTP adapters.
  ctx.session_import = new SessionImportService(ctx, { claude_dirs });
  RegisterImportRoutes(router, ctx, ctx.session_import);
  // Registers nothing unless ctx.standby exists (the loader set it before this router was built, standby-api.mjs).
  RegisterStandbyApiRoutes(router, ctx);
  // The assistant switch (personal-assistant M1) — on every node: it is how standby gets turned on.
  RegisterAssistantSettingRoutes(router, ctx);
  // The desktop companion of THIS machine (desktop-pet design §5) — on every node: it is shown for whichever
  // assistant the owner is looking at, this machine's own or another node's.
  RegisterPetShellRoutes(router, ctx);
  return router;
}
