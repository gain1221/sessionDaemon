// routes/assistant-setting-api.mjs — the assistant on/off switch (personal-assistant M1; services/assistant-setting.mjs).
//
//   GET  /api/assistant-setting            what is saved, what the environment pins, what runs, restart needed?
//   POST /api/assistant-setting {enabled}  save the switch; takes effect on the next start (POST /api/restart)
//
// Registered on every node (the standby routes exist only while standby runs — this one is how it gets turned
// on). Behind the login gate like every /api route. Portal mode has no assistant: GET says unsupported, POST 403.
//
// Who may save the switch: anyone the login gate let through — the page on this machine among them, signed in
// with the instance token alone (the gate's "local" verdict). This is deliberately wider than standby's own write
// routes, which take the owner token or the owner's login cookie and never a merely local request
// (standby-api CreatorOf_): the page that turns the assistant on restarts the service from the same page, that
// restart is local-only as well, and a standalone node has no owner login to offer. The switch starts or stops the
// assistant as a whole and touches nothing the assistant owns, so the same-process programs that hold the instance
// token can reach it; that is an accepted boundary, not an oversight (review 810 #11).
//
// Every refusal answers { error, code }: `error` is for a person, `code` is a stable name for a program. The codes:
// assistant_setting_unsupported (portal), assistant_setting_cross_origin, assistant_setting_json_required (415),
// assistant_setting_body_too_large (413), assistant_setting_invalid_json, assistant_setting_body_not_object,
// assistant_setting_invalid_request (400), assistant_setting_no_data_dir and assistant_setting_write_failed (500).

import { AssistantSettingView, WriteAssistantSetting } from "../services/assistant-setting.mjs";
import { ReadJsonBodyDrain } from "../utils/json-body.mjs";
import { IsAcceptedBrowserOrigin_ } from "../services/public-origin.mjs";

const MAX_BODY = 4096;

function Json_(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function Refuse_(res, status, error, code) {
  Json_(res, status, { error, code });
}

/** May this request save the switch? The login gate has already run (every /api route). What is left to decide
 *  is the browser's origin, with the login gate's own rule (public origin, or the normalized Host); `by` is who
 *  saved it: the signed-in email, "local" for a page on this machine signed in with the instance token alone, or
 *  null when the gate names neither. */
function SaverOf_(ctx, req) {
  const origin = req.headers?.origin;
  if (typeof origin === "string" && origin !== "" && !IsAcceptedBrowserOrigin_(ctx, req, origin)) {
    return { ok: false, status: 403, error: "cross-origin request refused", code: "assistant_setting_cross_origin" };
  }
  const who = req.gate_auth;
  return { ok: true, by: who?.email ?? (who?.mode === "local" ? "local" : null) };
}

export function AssistantSettingStatus_(ctx, { env = process.env } = {}) {
  const config = ctx?.config ?? {};
  return AssistantSettingView({
    env,
    saved: config.assistant_setting?.saved ?? null,
    boot_saved: config.assistant_setting?.boot_saved,
    running: ctx?.standby != null,
    portal: config.portal === true,
  });
}

export function RegisterAssistantSettingRoutes(router, ctx, { env = process.env, write = WriteAssistantSetting } = {}) {
  router.get("/api/assistant-setting", (req, res) => {
    Json_(res, 200, AssistantSettingStatus_(ctx, { env }));
  });

  router.post("/api/assistant-setting", (req, res) => {
    if (ctx?.config?.portal === true) return Refuse_(res, 403, "the assistant is not available in portal mode", "assistant_setting_unsupported");
    const saver = SaverOf_(ctx, req);
    if (!saver.ok) return Refuse_(res, saver.status, saver.error, saver.code);
    const ct = String(req.headers?.["content-type"] ?? "");
    if (ct.split(";")[0].trim().toLowerCase() !== "application/json") return Refuse_(res, 415, "application/json required", "assistant_setting_json_required");
    // the shared reader (utils/json-body.mjs): 413 over MAX_BODY, 400 when it is not JSON
    ReadJsonBodyDrain(req, res, MAX_BODY, (body) => {
      if (body == null || typeof body !== "object" || Array.isArray(body)) {
        return Refuse_(res, 400, "the body must be a JSON object", "assistant_setting_body_not_object");
      }
      if (typeof body.enabled !== "boolean") return Refuse_(res, 400, "enabled must be true or false", "assistant_setting_invalid_request");
      const data_dir = ctx?.config?.assistant_setting?.data_dir;
      if (typeof data_dir !== "string" || data_dir === "") return Refuse_(res, 500, "no data directory", "assistant_setting_no_data_dir");
      try {
        write(data_dir, body.enabled, { by: saver.by });
      } catch (e) {
        return Refuse_(res, 500, `could not save the setting: ${e?.message ?? e}`, "assistant_setting_write_failed");
      }
      // This process booted with the old value; the view reflects the new saved one (restart_needed says the rest).
      ctx.config.assistant_setting = { ...(ctx.config.assistant_setting ?? {}), saved: body.enabled };
      Json_(res, 200, AssistantSettingStatus_(ctx, { env }));
    }, {
      reject: (_, reason) => (reason === "too_large"
        ? Refuse_(res, 413, "body too large", "assistant_setting_body_too_large")
        : Refuse_(res, 400, "invalid JSON", "assistant_setting_invalid_json")),
      empty: null, // an empty body is "no object": the same 400 as a body that is not one
    });
  });
}
