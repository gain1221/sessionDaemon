// web/server/services/codex-catalog-template.mjs
//
// Builtin template for codex catalog entries (sessionDae sync spec §5.4).
//
// codex CLI refuses a model_catalog_json outright when any entry lacks a
// required field (`failed to parse model_catalog_json ... missing field
// <name>`), so the fallback template must be COMPLETE for the codex version
// it was captured from. Shape captured from `codex debug models`
// (codex-cli 0.169.0-alpha.11.1, 2026-11-18). When a future codex adds
// required fields, update this file — the sync's post-write validation
// (`codex debug models` re-read) turns the mismatch into a refused write
// instead of a broken codex install.
//
// Preferred source is always the LOCAL codex's own catalog (see
// codex-catalog-sync.mjs); this template only covers hosts without codex.

/** Effort name → user-facing description, mirroring codex's own catalog text. */
export const EFFORT_DESCRIPTIONS = Object.freeze({
  none: "No extra reasoning",
  low: "Fast responses with lighter reasoning",
  medium: "Balances speed and reasoning depth for everyday tasks",
  high: "Greater reasoning depth for complex problems",
  xhigh: "Extra high reasoning depth for complex problems",
  max: "Maximum reasoning depth",
});

/**
 * Complete entry shape for codex 0.169. Deliberately frozen: every consumer
 * mutates a CLONE (`CloneTemplate_`), never this object.
 */
export const BUILTIN_CODEX_ENTRY_TEMPLATE = Object.freeze({
  slug: "template",
  display_name: "Template",
  description: "",
  default_reasoning_level: "medium",
  supported_reasoning_levels: Object.freeze([
    Object.freeze({ effort: "none", description: EFFORT_DESCRIPTIONS.none }),
    Object.freeze({ effort: "low", description: EFFORT_DESCRIPTIONS.low }),
    Object.freeze({ effort: "medium", description: EFFORT_DESCRIPTIONS.medium }),
    Object.freeze({ effort: "high", description: EFFORT_DESCRIPTIONS.high }),
    Object.freeze({ effort: "xhigh", description: EFFORT_DESCRIPTIONS.xhigh }),
    Object.freeze({ effort: "max", description: EFFORT_DESCRIPTIONS.max }),
  ]),
  shell_type: "unified_exec",
  visibility: "list",
  supported_in_api: true,
  priority: 0,
  additional_speed_tiers: Object.freeze([]),
  service_tiers: Object.freeze([]),
  availability_nux: null,
  upgrade: null,
  model_messages: Object.freeze({
    instructions_template: "{{ personality }}",
    approvals: null,
    collaboration_modes: null,
    auto_review: null,
    permissions: null,
    multi_agent: null,
  }),
  include_skills_usage_instructions: false,
  include_plugin_usage_instructions: false,
  include_apps_usage_instructions: true,
  default_reasoning_summary: "none",
  support_verbosity: true,
  default_verbosity: "low",
  apply_patch_tool_type: "freeform",
  web_search_tool_type: "text_and_image",
  truncation_policy: Object.freeze({ mode: "tokens", limit: 10000 }),
  supports_image_detail_original: true,
  context_window: 200000,
  max_context_window: 200000,
  effective_context_window_percent: 95,
  experimental_supported_tools: Object.freeze([]),
  input_modalities: Object.freeze(["text", "image"]),
  supports_search_tool: false,
  supports_experimental_context: false,
  use_responses_lite: false,
  supports_reasoning_effort_updates: false,
  node_repl_auto_review_required: false,
  node_repl_disabled: false,
  base_instructions: "{{ personality }}",
});

/** Deep clone for JSON-shaped values (plain objects / arrays / primitives). */
function DeepClone_(value) {
  if (Array.isArray(value)) return value.map(DeepClone_);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = DeepClone_(v);
    return out;
  }
  return value;
}

/** A fresh, fully-unfrozen copy of the builtin template. */
export function CloneTemplate_() {
  return DeepClone_(BUILTIN_CODEX_ENTRY_TEMPLATE);
}

export const _Internal = { DeepClone_ };