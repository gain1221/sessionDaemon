// web/server/services/model-default-effort.mjs
//
// Single semantic source for "what effort does a session get for this model"
// once the user's per-model default (settings.json `modelDefaultEffort`,
// spec 2026-12-10 §3.1) is layered over the canon chain.
//
// Both callers go through ResolveSessionEffort_ — session creation
// (ws/apply-model-defaults.mjs) and the runtime model switch
// (ws/input-handlers.mjs) — so neither re-implements the read.
//
// NEVER throws: a missing / unparseable settings.json, a junk key, or a ctx
// without config all degrade to the unchanged canon chain. Session creation
// must not fail because a settings file is broken.

import { ResolveEffortWithUserDefault_ } from "./model-capabilities.mjs";
import {
  ReadModelEffortDefaults_,
  ResolveModelSettingsPath_,
} from "./model-settings-store.mjs";

/**
 * @param {object|null|undefined} ctx — AppContext (reads `config.model_settings_path`
 *        / `config.data_dir` / `config.effective_home` and `providers`).
 * @param {string} model_id — the session's model; "" / unknown is a canon miss.
 * @returns {string} the effort tier to store on `features.effort`.
 */
export function ResolveSessionEffort_(ctx, model_id) {
  let map = {};
  try {
    const path = ctx?.config ? ResolveModelSettingsPath_(ctx.config) : "";
    if (path) map = ReadModelEffortDefaults_(path);
  } catch {
    map = {};
  }
  // hasOwn, not `map[model_id]`: a model id like "constructor" must read as
  // "not configured", never as an inherited Object.prototype member.
  const user_default =
    typeof model_id === "string" && Object.hasOwn(map, model_id) ? map[model_id] : undefined;
  return ResolveEffortWithUserDefault_(ctx, model_id, user_default);
}
