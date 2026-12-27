// web/server/ws/apply-model-defaults.mjs
//
// Apply per-model effort/thinking defaults at session creation (spec
// 2026-10-11 §4.4, revised by spec 2026-10-20 §4.1/§4.5, then by spec
// 2026-12-10 §3.1). The sessionDae-backend effort defers to ResolveSessionEffort_
// (model-default-effort.mjs): the user's per-model default from settings.json
// `modelDefaultEffort` when it is legal for the model, otherwise the canon
// chain (default_effort ?? default -> "medium" -> top tier -> "medium").
// The pi-backend thinking="adaptive" force uses the same shared domestic
// determination (canon tags OR vendor prefix).
//
// Pure: does not mutate the input. Returns a new features object. (The effort
// lookup reads settings.json, but it never throws and never mutates ctx.)
//
// DOMESTIC_MODEL_PREFIXES is re-exported from model-capabilities.mjs (single
// source) for any existing importers; do not duplicate the array here.

import {
  DOMESTIC_MODEL_PREFIXES,
  IsDomesticModel_,
  FindModelEntry_,
} from "../services/model-capabilities.mjs";
import { ResolveSessionEffort_ } from "../services/model-default-effort.mjs";

export { DOMESTIC_MODEL_PREFIXES };

export function ApplyModelDefaults(ctx, features, backend_id) {
  const model = features?.model;
  if (!model) return features;
  const out = { ...features };
  if (backend_id === "sessionDae") {
    out.effort = ResolveSessionEffort_(ctx, model);
  } else if (backend_id === "pi") {
    if (IsDomesticModel_(model, FindModelEntry_(ctx, model)) && out.thinking !== "disabled") {
      out.thinking = "adaptive";
    }
  }
  return out;
}
