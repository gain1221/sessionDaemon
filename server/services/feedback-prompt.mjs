// web/server/services/feedback-prompt.mjs
//
// Feedback-session system prompt + the one-shot injector wrapper.
//
// Extracted from ws/session-handlers.mjs so the shared respawn path
// (services/session-respawn.mjs) can re-inject the prompt without a
// services → ws reverse dependency. The ws layer re-exports it for existing
// callers/tests.
//
// Injected as the first user message after the first PTY data chunk arrives —
// event-driven, not a fixed delay, so slow/fast machines behave identically.
// The prompt instructs the agent to greet, ask for the problem, repro steps,
// expected vs actual, and signal readiness for submission. sessionDae-only; pi
// has no prompt-injection mechanism.

export const FEEDBACK_SYSTEM_PROMPT = [
  "You are now in FEEDBACK COLLECTION mode for the sessionDae project.",
  "",
  "Your job is to guide the user through describing a problem they encountered,",
  "then summarize it so they can submit a structured GitHub issue.",
  "",
  "Steps:",
  "1. Greet the user briefly (one sentence).",
  "2. Ask what problem they encountered. Wait for their answer.",
  "3. Ask for steps to reproduce, expected behavior, and actual behavior.",
  "4. Once the user signals they are done (e.g., types 'done' or '提交'),",
  "   summarize the issue in 2-3 sentences and tell the user to click",
  "   \"提交反馈\" in the toolbar to generate the GitHub issue draft.",
  "",
  "Rules:",
  "- Do NOT write code or attempt to fix the problem. This is a feedback",
  "  collection session, not a coding session.",
  "- Keep your responses short. The user is reporting a bug, not pairing.",
  "- If the user asks to cancel, tell them to close the session.",
].join("\n");

/**
 * Wrap an on_data PTY callback so the feedback system prompt is injected
 * after the first PTY data chunk arrives — event-driven, not a fixed delay.
 *
 * Used by both HandleSessionCreate (fresh spawn) and the shared respawn path
 * (HandleSessionActivate / relay resume) so a feedback session that is
 * respawned after a server restart still gets its prompt re-injected. Without
 * this wrapper on the cold-respawn path, a feedback session restarted after
 * kill -9 / reboot would lose its prompt injection (round-2 P1 finding #18).
 *
 * The wrapper mirrors the HandlePtyData signature `(ctx, session_id, data)`
 * so it can be passed to LazyRespawn (which internally adapts it to Spawn's
 * `(data) => ...` shape) AND to HandleSessionCreate's Spawn call site
 * (which wraps it the same way).
 *
 * Pre-conditions (caller checks):
 *   - session.feedback === true
 *   - session.cli_backend_id === "sessionDae" (pi has no prompt-injection
 *     mechanism)
 *
 * The wrapper is idempotent: the prompt is written exactly once per
 * wrapper instance. A second activation creates a fresh wrapper with a
 * fresh `injected` flag, so a re-activated session gets the prompt again
 * (correct — the respawned CLI lost its in-memory conversation state).
 *
 * @param {Function} on_data_inner  HandlePtyData or equivalent (ctx, session_id, data) => void
 * @returns {Function} Wrapped callback with the same (ctx, session_id, data) signature
 */
export function WrapWithFeedbackPrompt(on_data_inner) {
  let injected = false;
  return (ctx, session_id, data) => {
    // P1 fix: wrap on_data_inner in try/catch so a throw here doesn't gate
    // the feedback prompt injection below. If on_data_inner throws, log and
    // continue — the injection check must run regardless.
    try {
      on_data_inner(ctx, session_id, data);
    } catch (err) {
      console.error(`[session-handlers] on_data threw for ${session_id}: ${err.message}`);
    }
    if (!injected) {
      injected = true;
      // Defer the Write to the next tick so the on_data pipeline (parser +
      // broadcast) completes before the prompt lands in stdin. The CLI is
      // now confirmed alive (it just produced output).
      setImmediate(() => {
        try {
          ctx.pty_manager.Write(session_id, FEEDBACK_SYSTEM_PROMPT + "\n");
        } catch (err) {
          console.warn(`[feedback] prompt injection failed for ${session_id}: ${err.message}`);
        }
      });
    }
  };
}
