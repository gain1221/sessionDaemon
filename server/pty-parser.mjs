// web/server/pty-parser.mjs

/**
 * Parse structured information from CLI PTY output.
 *
 * The CLI (Claude Code) outputs status information in specific formats:
 *   - Cost summary on exit:  "Total cost:            $X.XXXX"
 *   - Per-model usage:       "model-name:  NNk input, NNk output ... ($X.XX)"
 *   - Status transitions:    spinner activity → idle prompt
 *
 * This parser scans each PTY data chunk for these patterns and extracts
 * context_tokens, context_limit, cost_usd, and running status.
 *
 * Since CLI uses Ink (React for terminals), the output contains heavy ANSI
 * sequences. We strip them before matching.
 */

import {
  CONTEXT_SOURCE_RANK,
  ParseFiniteNumber_,
  ApplyContextUpdate_,
  ApplyContextLimit_,
  StripAnsi_,
  DetectBypass_,
  ExtractLastOsc9999Payload_,
  RemoveOsc9999Frames_,
  ApplyOsc9999Payload_,
  ApplyCostText_,
  ApplyTextContextFallback_,
  ExtractLastOsc9998Payload_,
  ExtractOsc9998RunObservations_,
  RemoveOsc9998Frames_,
  ApplyOsc9998Payload_,
} from "./pty-parser-helpers.mjs";

/**
 * False-candidate confirmation frame count for the bypass detection streak
 * state machine (issue #46 spec §3.2 D2).
 *
 * A single false frame may be a literal document quote of the status-bar
 * complete form (e.g. the spec/issue's own body text). The 2-frame gate
 * requires a false candidate to repeat across two consecutive parse frames
 * with no intervening bypass bar re-render or prose frame — extremely
 * unlikely for prose, natural for real CLI mode switches (the Ink viewport
 * re-renders the status bar every frame, so a real plan-mode switch sustains
 * the false candidate across consecutive frames).
 *
 * True candidates emit immediately (no gate) — true is the safe direction;
 * residual risk recorded as DEBT-4 in spec §6.
 */
export const BYPASS_FALSE_CONFIRM_FRAMES = 2;

/**
 * Per-session parser state.
 * Tracks accumulated cost and estimated context usage.
 */
export class PtyParser {
  constructor() {
    /** @type {Map<string, SessionParseState>} */
    this.sessions_ = new Map();
  }

  /** Initialize parser state for a new session.
   * @param {string} backend_id — which CLI backend drives this session.
   *   "sessionDae" runs the full OSC 9999/9998 + cost/context parser.
   *   Any other value (e.g. "pi") is treated as a passthrough session:
   *   PTY bytes still flow to xterm.js, but no status/cost/context is
   *   extracted because those backends don't emit sessionDae's OSC sequences.
   */
  Init(session_id, context_limit = 0, backend_id = "sessionDae") {
    this.sessions_.set(session_id, {
      cost_usd: 0,
      context_tokens: 0,
      context_limit,
      context_source_rank: CONTEXT_SOURCE_RANK.default,
      context_limit_source_rank: CONTEXT_SOURCE_RANK.default,
      cache_read: 0,       // cumulative cache_read_input_tokens (OSC 9999 cr=)
      cache_creation: 0,    // cumulative cache_creation_input_tokens (OSC 9999 cc=)
      input_tokens: 0,     // cumulative input_tokens (OSC 9999 it=)
      output_tokens: 0,    // cumulative output_tokens (OSC 9999 ot=)
      last_status: "idle",
      status_frame_seen: false, // a valid OSC 9998 status frame arrived since the last take
      last_bg: 0,
      last_agents: 0,   // sticky subagent count from OSC 9998 agents=N
      last_bypass: null, // null = unknown, true/false = detected from CLI output
      bypass_false_streak: 0, // consecutive false-candidate frames (issue #46 D2 streak gate)
      backend: backend_id,
      buffer: "", // Partial line buffer for cross-chunk matching.
    });
  }

  /** Remove parser state for a session. */
  Remove(session_id) {
    this.sessions_.delete(session_id);
  }

  /** Get the current status for a session (idle/running). Returns null if not initialized.
   * Used by SessionSyncClient to derive session-alive `thinking` flag. */
  GetStatus(session_id) {
    const state = this.sessions_.get(session_id);
    return state ? state.last_status : null;
  }

  /**
   * Consume "a valid OSC 9998 status frame arrived" (dedupe-independent).
   *
   * Readiness gates (send-to-wake) cannot use update.status: a cold respawn
   * re-Init's at last_status "idle" and the CLI's mount frame is status=idle,
   * so the VALUE never transitions and Parse returns null. The frame itself is
   * still the proof the TUI is up. Exactly-once per take.
   */
  TakeStatusFrameSeen_(session_id) {
    const state = this.sessions_.get(session_id);
    if (!state?.status_frame_seen) return false;
    state.status_frame_seen = false;
    return true;
  }

  /** Externally override last_status (e.g. when user sends input). */
  SetStatus(session_id, status) {
    const state = this.sessions_.get(session_id);
    if (state) {
      state.last_status = status;
      state.buffer = ""; // Clear buffer so stale spinner chars don't block idle detection.
      // NOTE: bypass_false_streak is intentionally NOT reset here.
      // The streak measures temporal continuity of DetectBypass_ candidates
      // across parse frames, NOT buffer content continuity (spec §3.2).
    }
  }

  /** Update parser context-window limit without resetting other parse state. */
  SetContextLimit(session_id, context_limit, source = "model_limit_map") {
    const state = this.sessions_.get(session_id);
    if (!state) return null;
    if (!Number.isInteger(context_limit) || context_limit < 0) return null;
    if (context_limit === 0 && source !== "model_limit_map") return null;
    const update = {};
    // Explicit unknown-model switches must clear stale exact/model limits; 0 is
    // still inert for statusline percentage estimates because context_limit <= 0.
    const force = context_limit === 0 && source === "model_limit_map";
    return ApplyContextLimit_(state, update, context_limit, source, { force }) ? update : null;
  }

  /**
   * Parse a PTY data chunk. Returns an update object if new info was extracted,
   * or null if nothing changed.
   *
   * @param {string} session_id
   * @param {string} data — raw PTY output (may contain ANSI codes)
   * @returns {{ cost_usd?: number, context_tokens?: number, context_limit?: number, status?: string } | null}
   */
  Parse(session_id, data) {
    const state = this.sessions_.get(session_id);
    if (!state) return null;

    // Backends that emit OSC 9999/9998 frames (sessionDae always; pi when
    // running under the web adapter) get full status/cost/context parsing.
    // Other backends stay passthrough: we drain the buffer so it can't grow
    // unbounded but report no status change — the UI renders cost/context
    // as "—" for these sessions.
    const is_osc_backend = state.backend === "sessionDae" || state.backend === "pi";
    if (!is_osc_backend) {
      state.buffer += data;
      if (state.buffer.length > 2048) state.buffer = state.buffer.slice(-2048);
      const last_nl = state.buffer.lastIndexOf("\n");
      if (last_nl !== -1) state.buffer = state.buffer.slice(last_nl + 1);
      return null;
    }

    let changed = false;
    const update = {};

    // Append to buffer, then strip ANSI for pattern matching.
    state.buffer += data;

    // --- Extract OSC 9999 sequences (emitted by CLI cost-tracker) BEFORE stripping ---
    // Format: \x1b]9999;used=N;limit=N;remaining=N;cost=N\x07
    //   used      = exact current context tokens
    //   limit     = exact context window limit
    //   remaining = exact tokens remaining; used may be derived as limit - remaining
    //   cost      = cumulative session cost in USD
    // Legacy format: \x1b]9999;cw=N;cost=N\x07
    //   cw = exact current context window usage from older CLI versions.
    let has_osc_data = false;
    const osc9999_payload = ExtractLastOsc9999Payload_(state.buffer);
    if (osc9999_payload !== null) {
      changed = ApplyOsc9999Payload_(state, update, osc9999_payload) || changed;
      has_osc_data = true;
      // Strip the OSC sequences from buffer so they don't interfere with other parsing.
      state.buffer = RemoveOsc9999Frames_(state.buffer);
    }

    // --- Extract OSC 9998 sequences (emitted by CLI for session status) ---
    // Format: \x1b]9998;status=<idle|running|error>[;bg=<N>]\x07
    //   - status= and bg= are independent: a frame may carry either, both, or
    //     neither. Missing/invalid fields leave parser state untouched (spec §3.1).
    //   - Unknown keys are ignored so future extensions don't break old servers.
    //   - bg is clamped to [0, 9999] to defend against malformed CLI output.
    const osc9998_payload = ExtractLastOsc9998Payload_(state.buffer);
    if (osc9998_payload !== null) {
      changed = ApplyOsc9998Payload_(state, update, osc9998_payload) || changed;
      // Run identity (2026-10-14 interrupt §6.1): hand every new-protocol
      // frame to the caller (run registry) — a turn-only change with the
      // same status is still a change.
      const run_observations = ExtractOsc9998RunObservations_(state.buffer);
      if (run_observations.length > 0) {
        update.run_observations = run_observations;
        changed = true;
      }
      // Strip OSC 9998 sequences from buffer.
      state.buffer = RemoveOsc9998Frames_(state.buffer);
    }

    // Keep buffer from growing unbounded — only last 2KB matters.
    if (state.buffer.length > 2048) {
      state.buffer = state.buffer.slice(-2048);
    }

    const clean = StripAnsi_(state.buffer);

    // The text-based fallbacks below (cost summary, bypass-permissions mode,
    // context-percent) are tuned to sessionDae's Ink viewport and would only
    // produce noise for pi. pi emits authoritative values via OSC, so for it
    // we rely exclusively on the OSC frames extracted above.
    if (state.backend === "sessionDae") {
      changed = ApplyCostText_(state, update, clean) || changed;

      // --- Detect bypass permissions state from CLI status bar ---
      // CLI renders "⏵⏵ bypass permissions on (shift+tab to cycle)" or similar
      // in its Ink viewport. DetectBypass_ is a pure function (form-tightened,
      // issue #46 D1); the streak state machine below gates false candidates
      // across consecutive parse frames (D2) to reject single-frame prose noise.
      const candidate = DetectBypass_(clean);
      if (candidate === true) {
        // True is the safe direction — emit immediately (no gate).
        state.bypass_false_streak = 0;
        if (state.last_bypass !== true) {
          state.last_bypass = true;
          update.bypass_permissions = true;
          changed = true;
        }
      } else if (candidate === false) {
        // False requires N consecutive frames (BYPASS_FALSE_CONFIRM_FRAMES).
        state.bypass_false_streak += 1;
        if (
          state.bypass_false_streak >= BYPASS_FALSE_CONFIRM_FRAMES
          && state.last_bypass !== false
        ) {
          state.last_bypass = false;
          update.bypass_permissions = false;
          changed = true;
        }
      } else {
        // candidate === null: prose/neutral frame resets the streak.
        state.bypass_false_streak = 0;
      }

      // --- Text-based context token fallbacks (only when OSC data is not available) ---
      if (!has_osc_data) {
        changed = ApplyTextContextFallback_(state, update, clean) || changed;
      }
    }

    // After parsing, keep only the tail after the last newline (partial line).
    // This prevents re-matching old content while preserving cross-chunk lines.
    const last_nl = state.buffer.lastIndexOf("\n");
    if (last_nl !== -1) {
      state.buffer = state.buffer.slice(last_nl + 1);
    }

    return changed ? update : null;
  }

  /** Get current state for a session. */
  GetState(session_id) {
    return this.sessions_.get(session_id) || null;
  }
}


