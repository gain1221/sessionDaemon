// sessionDae/server/services/session-context-limit.mjs
//
// 会话上下文上限解析：从模型能力/配置推导 context limit 展示值。

import { GetModelContextLimit, PickModelContextLimit } from "./model-context-limit.mjs";
import { FindModelEntry_ } from "./model-capabilities.mjs";

/**
 * Look up a model's real context window from canon's runtime model list
 * (ctx.providers[].models[].context_length) via the shared exact-match
 * provider lookup FindModelEntry_ (single source, spec 2026-10-29 §5).
 * Canon advertises the model's actual capability (e.g. claude-opus-4.8-vertex
 * → 1000000), so it wins over the hardcoded GetModelContextLimit fallback
 * table. Returns null when no matching model id carries a positive
 * context_length, so callers fall back to the static table. Exact CLI OSC
 * 9999 limit frames still win at runtime.
 */
function LookupCanonContextLength_(ctx, model_id) {
  const entry = FindModelEntry_(ctx, model_id);
  const len = entry?.context_length;
  return Number.isFinite(len) && len > 0 ? len : null;
}

export function PickSessionContextLimit(session, ctx = null) {
  const feature_model = session?.features?.model;
  if (typeof feature_model === "string" && feature_model.trim()) {
    const canon = LookupCanonContextLength_(ctx, feature_model);
    if (canon !== null) return canon;
    return GetModelContextLimit(feature_model);
  }
  const agent_model = session?.agent_model;
  const canon = LookupCanonContextLength_(ctx, agent_model);
  if (canon !== null) return canon;
  return PickModelContextLimit(agent_model);
}

export function HasExplicitModelOverride(session) {
  const feature_model = session?.features?.model;
  return typeof feature_model === "string" && feature_model.trim() !== "";
}

export function ApplySessionContextLimit(ctx, session_id, { reset_parser = false } = {}) {
  const session = ctx.session_store.Get(session_id);
  const explicit_model = HasExplicitModelOverride(session);
  const context_limit = PickSessionContextLimit(session, ctx);
  let initial_context_limit = 0;
  if (context_limit) {
    initial_context_limit = context_limit;
  } else if (!explicit_model) {
    initial_context_limit = GetStoredContextLimit_(session) || 0;
  }

  if (reset_parser) {
    ctx.pty_parser.Init(session_id, initial_context_limit, session?.cli_backend_id || "sessionDae");
    ctx.token_ledger?.SealAndOpenSegment(session_id); // MR-3 §3.2:Init(清 parser)与 Seal 同点,新 CLI 首个 9999 前段必已封(issue #5)
  } else if (context_limit) {
    ctx.pty_parser.SetContextLimit(session_id, context_limit);
  } else if (explicit_model) {
    ctx.pty_parser.SetContextLimit(session_id, 0);
  }

  if (context_limit) {
    ctx.session_store.Update(session_id, { context_limit });
  } else if (explicit_model) {
    // Persist 0 so unknown-model UI state survives restart; readers treat it as unknown, not corrupt.
    ctx.session_store.Update(session_id, { context_limit: 0 });
  }
  return context_limit;
}

function GetStoredContextLimit_(session) {
  const context_limit = session?.context_limit;
  if (!Number.isFinite(context_limit) || context_limit <= 0) return null;
  return context_limit;
}
