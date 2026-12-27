// web/server/services/agent-resolve.mjs
//
// §4.2 file map row 2 + spec §4.7.4 + YELLOW Y2 fix: NormalizeSourceWorkspace_
// + ResolveAgentDef were originally defined inside web/server/ws/
// session-handlers.mjs:224, 248. The shared SpawnSession pipeline (services/
// session-spawn.mjs) lives at the services layer and must call these helpers;
// defining them in ws/ would force services → ws reverse-dependence, breaking
// the CLAUDE.md architecture rule (dependency direction: ws/ → services/ →
// utils/, reverse forbidden).
//
// This module is the new home. ws/session-handlers.mjs re-exports them via
// re-import so HandleSessionCreate keeps working unchanged.

import { GetAgent } from "./agent-registry.mjs";
import { ValidateAndSanitizeSnapshot_ } from "./agent-cli-serializer.mjs";

/**
 * §8.3 — normalize the client-supplied agent_source_workspace.
 *
 * Rule: only accept paths that already appear as some session's workspace
 * (IsKnownWorkspace whitelist). This blocks side-channel filesystem probing
 * via crafted source_workspace values. When the field is missing (legacy
 * client) we fall back to msg.workspace, which reproduces pre-B1 behaviour.
 */
export function NormalizeSourceWorkspace_(ctx, msg) {
  const candidate = msg.agent_source_workspace || msg.workspace || "";
  if (!candidate) return "";
  if (!ctx.session_store.IsKnownWorkspace(candidate)) {
    console.warn(`[agent-resolve] reject unknown source_workspace=${candidate}`);
    return "";
  }
  return candidate;
}

/**
 * §8.3 — Resolve an agent definition through three tiers:
 *   1. source_workspace project-level (after path whitelist)
 *   2. user-level
 *   3. client cache snapshot (last-resort, validated via
 *      ValidateAndSanitizeSnapshot_; emits a warn log)
 *
 * Returns `{ def, resolved_via }` on hit, or `null` on total miss.
 * Total miss is the caller's responsibility to translate into hard error +
 * session delete (HandleSessionCreate keeps that behaviour).
 *
 * MUST stay synchronous so the spawn-prep code path doesn't introduce a
 * microtask edge between the two session_store.Update calls (§10.2.1).
 */
export function ResolveAgentDef(ctx, msg) {
  // Tier 1: project-level via whitelisted source_workspace.
  const source_ws = NormalizeSourceWorkspace_(ctx, msg);
  let def = source_ws ? GetAgent(ctx, msg.agent, source_ws) : null;
  if (def) {
    console.log(`[agent-resolve] resolved name=${msg.agent} via=source_ws`);
    return { def, resolved_via: "source_ws" };
  }

  // Tier 2: user-level (no workspace).
  def = GetAgent(ctx, msg.agent, "");
  if (def) {
    console.log(`[agent-resolve] resolved name=${msg.agent} via=user_level`);
    return { def, resolved_via: "user_level" };
  }

  // Tier 3: client cache snapshot — localhost trust model + size caps.
  if (msg.agent_def_cache !== undefined && msg.agent_def_cache !== null) {
    const sanitized = ValidateAndSanitizeSnapshot_(msg.agent_def_cache);
    if (sanitized) {
      console.warn(
        `[agent-resolve] resolved via client_cache, file likely deleted name=${msg.agent} source_ws=${msg.agent_source_workspace || msg.workspace || ""}`,
      );
      return { def: sanitized, resolved_via: "client_cache" };
    }
  }

  console.warn(`[agent-resolve] failed to resolve name=${msg.agent}`);
  return null;
}
