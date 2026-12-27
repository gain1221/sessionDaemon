// web/server/pty-manager-pi-args.mjs
//
// Pure builder for the pi CLI's PTY spawn args. Extracted from PtyManager so
// it is unit-testable without spawning a real PTY. Keep this module pure —
// stateful spawn orchestration stays in pty-manager.mjs.
//
// pi differs from sessionDae (see docs/superpowers/plans/2026-06-18-pi-backend-
// integration-plan.md):
//   - no --bare / --add-dir / --plugin-dir (pi has no --bare mode)
//   - no --dangerously-skip-permissions (pi uses --approve, different
//     semantics — not wired in P1)
//   - no --agent / --agents (pi has no inline-agent concept)
//   - --effort → --thinking (pi's thinking levels differ from sessionDae's)
//   - resume: --continue (most-recent in cwd) or --session-id <exact-uuid>

import { StripRelaySidPrefixForCli } from "./services/session-id.mjs";

// Map sessionDae's three thinking states onto pi's six-level scale.
//   enabled  → high     (default productive level)
//   adaptive → xhigh    (most thinking headroom, mirrors "adaptive/max")
//   disabled → minimal  (least thinking, but not fully off to keep replies usable)
const PI_THINKING_MAP = Object.freeze({
  enabled: "high",
  adaptive: "xhigh",
  disabled: "minimal",
});

/**
 * Build the argv array for spawning a pi session.
 *
 * @param {object} features — session features (model, thinking, ...)
 * @param {boolean} continue_session — restore an existing conversation
 * @param {string} _workspace — cwd is set on the PTY spawn, not passed as arg
 * @param {string} [session_id] — web session UUID (used for --session-id)
 * @returns {string[]}
 */
export function BuildPiArgs_(features = {}, continue_session, _workspace, session_id) {
  const args = [];

  // Session identity & resume strategy. pi's --session-id is an exact UUID
  // match (creates if absent), matching sessionDae's semantics — so a fresh web
  // session passes --session-id <web-uuid> and a reactivation passes the
  // same uuid again. --continue picks the most-recent session in cwd.
  //
  // web-server sid carries a "happy-" prefix on RPC-spawned sessions (relay-
  // server protocol marker, see services/session-id.mjs). pi's --session-id
  // also expects a pure UUID, so the prefix is stripped at this boundary.
  if (continue_session && session_id) {
    args.push("--session-id", StripRelaySidPrefixForCli(session_id));
  } else if (continue_session) {
    args.push("--continue");
  } else if (session_id) {
    args.push("--session-id", StripRelaySidPrefixForCli(session_id));
  }

  if (features.model && typeof features.model === "string" && features.model.trim()) {
    // Pass the provider explicitly alongside --model. Without --provider, pi's
    // model resolver falls through to the first built-in provider whose
    // defaultModelPerProvider entry matches the id (e.g. azure-openai-responses
    // for gpt-5.4, opencode-go as the table's first fallback) — none of which
    // have auth configured here, so the spawn dies with "No API key found for
    // <built-in>". Forcing the configured provider keeps the request on it.
    args.push("--provider", "sessionDae", "--model", features.model.trim());
  }

  // sessionDae exposes a 3-state thinking selector; pi accepts a 6-level scale.
  // Translate rather than pass through so a sessionDae-shaped feature payload
  // doesn't yield an invalid --thinking value on the pi side.
  const thinking_in = features.thinking;
  let thinking_val = null;
  if (typeof thinking_in === "string" && thinking_in.trim()) {
    thinking_val = PI_THINKING_MAP[thinking_in] || thinking_in;
  }
  if (thinking_val) {
    args.push("--thinking", thinking_val);
  }

  return args;
}

// Exported for tests / future FeatureBar thinking-button mapping.
export const PI_THINKING_MAP_ = PI_THINKING_MAP;
