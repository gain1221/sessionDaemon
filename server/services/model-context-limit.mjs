// web/server/services/model-context-limit.mjs

import { ContextWindowForModelId, DEFAULT_CONTEXT_WINDOW } from "./model-context-window.mjs";

const ONE_MILLION = 1000000;
const CLAUDE_DEFAULT = DEFAULT_CONTEXT_WINDOW; // 200000

/**
 * Return the known context-window limit for a model id, or null when unknown.
 * This is a fallback only; exact CLI OSC 9999 limit frames win at runtime.
 *
 * Resolution:
 *   1. Explicit 1m / 1000000 markers in the id.
 *   2. The shared CONTEXT_WINDOW_BY_PREFIX table (glm-* → 1M, ...) — the same
 *      table pi-models-sync stamps into ~/.pi/agent/models.json, so the
 *      statusbar and pi agree on the window before the first OSC frame lands.
 *   3. CLAUDE_DEFAULT (200000) for everything else.
 */
export function GetModelContextLimit(model) {
  if (typeof model !== "string") return null;
  const id = model.trim().toLowerCase();
  if (!id) return null;

  if (/(^|[-_.\/])(?:1m|1000000|1-million)(?:$|[-_.\/])/.test(id)) {
    return ONE_MILLION;
  }

  if (/(^|\/)claude-(?:opus|sonnet|haiku)-4(?:$|[-_.\/])/.test(id)) {
    return CLAUDE_DEFAULT;
  }

  if (/(^|[-_.\/])gpt-\d+(?:\.\d+)?(?:$|[-_.\/])/.test(id)) {
    return CLAUDE_DEFAULT;
  }

  // Shared prefix table — keeps the statusbar fallback in sync with the
  // contextWindow pi-models-sync writes into pi's models.json.
  return ContextWindowForModelId(id);
}

/** Pick the first known limit from preferred model strings. */
export function PickModelContextLimit(...models) {
  for (const model of models) {
    const limit = GetModelContextLimit(model);
    if (limit !== null) return limit;
  }
  return null;
}
