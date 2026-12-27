// web/server/services/model-context-window.mjs
//
// Shared model → context-window mapping. The SINGLE source of truth for the
// "1M for glm-* / 200k default" override that previously lived in two
// separate places:
//   - model-context-limit.mjs (GetModelContextLimit) — the statusbar fallback
//     the server uses when no exact OSC 9999 limit frame has arrived.
//   - pi-models-sync.mjs (ContextWindowForModelId_) — what gets stamped into
//     ~/.pi/agent/models.json so the pi CLI agrees.
//
// They drifted: pi-models-sync stamped glm-* with 1M (its real capability),
// but GetModelContextLimit still returned the 200k default for unknown ids
// like glm-5.2, so the statusbar showed 200k while pi ran with a 1M window.
// Centralising the table here closes that gap.

export const DEFAULT_CONTEXT_WINDOW = 200000;

// Per-model context-window overrides keyed by model-id prefix. Upstream
// /v1/models advertises only ids (no capability metadata), so we stamp each
// model with a known-good context window here; otherwise both the server
// fallback and pi fall back to a conservative value and trigger premature
// compaction / show a low '?/NNk' indicator for models that actually hold
// far more (GLM ships 1M).
//
// Order matters: more specific prefixes first. Keep conservative — only list
// models whose real capability is well above the default.
export const CONTEXT_WINDOW_BY_PREFIX = Object.freeze([
  { prefix: "glm-", contextWindow: 1_000_000 },
]);

/**
 * Resolve the context window for a model id by prefix match, falling back to
 * DEFAULT_CONTEXT_WINDOW when no prefix matches. Case-insensitive.
 * @param {string} model_id
 * @returns {number}
 */
export function ContextWindowForModelId(model_id) {
  const id = String(model_id || "").toLowerCase();
  for (const { prefix, contextWindow } of CONTEXT_WINDOW_BY_PREFIX) {
    if (id.startsWith(prefix)) return contextWindow;
  }
  return DEFAULT_CONTEXT_WINDOW;
}
