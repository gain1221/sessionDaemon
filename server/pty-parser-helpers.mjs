// web/server/pty-parser-helpers.mjs
//
// Small parser primitives extracted from PtyParser after contract coverage was
// added. Keep this module limited to pure helpers; stateful parse orchestration
// stays in pty-parser.mjs.

export const CONTEXT_SOURCE_RANK = Object.freeze({
  default: 0,
  model_limit_map: 1,
  text_fallback: 1,
  statusline_percent: 2,
  exact_osc: 3,
});

export function ParseFiniteNumber_(value) {
  if (value === undefined || value === "") return null;
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function ParsePositiveInt_(value, options = {}) {
  const n = ParseFiniteNumber_(value);
  if (n === null || n < 0) return null;
  const rounded = Math.round(n);
  if (rounded === 0 && !options.allow_zero) return null;
  return rounded;
}

export function ApplyContextUpdate_(state, update, context_tokens, source) {
  const source_rank = CONTEXT_SOURCE_RANK[source];
  if (
    source_rank === undefined ||
    (state.context_source_rank === CONTEXT_SOURCE_RANK.exact_osc &&
      source_rank < CONTEXT_SOURCE_RANK.exact_osc)
  ) {
    return false;
  }
  if (context_tokens === state.context_tokens && source_rank === state.context_source_rank) {
    return false;
  }
  state.context_tokens = context_tokens;
  state.context_source_rank = source_rank;
  update.context_tokens = context_tokens;
  return true;
}

export function ApplyContextLimit_(state, update, context_limit, source, { force = false } = {}) {
  const source_rank = CONTEXT_SOURCE_RANK[source];
  if (source_rank === undefined || (!force && source_rank < state.context_limit_source_rank)) {
    return false;
  }
  if (context_limit === state.context_limit && source_rank === state.context_limit_source_rank) {
    return false;
  }
  state.context_limit = context_limit;
  state.context_limit_source_rank = source_rank;
  update.context_limit = context_limit;
  return true;
}

/** Strip ANSI escape sequences from a string. */
export function StripAnsi_(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")  // CSI sequences (incl. ? private modes)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // OSC sequences (BEL or ST terminated)
    .replace(/\x1b[()][A-Z0-9]/g, "")     // Character set selection (e.g. \x1b(B)
    .replace(/\x1b[78HM]/g, "")            // Cursor save/restore, tab, reverse index
    .replace(/[\x00-\x09\x0b-\x1f]/g, ""); // Other control chars (keep \n)
}

/**
 * Detect bypass permissions state from CLI Ink status bar output.
 *
 * Two-branch form-tightened detection (issue #46 spec §3.1 D1):
 * only recognize status-bar-specific forms = "symbol prefix + full mode
 * phrase + on". The CLI renders:
 *   - bypassPermissions / dontAsk / acceptEdits / auto → symbol '⏵⏵' (U+23F5 ×2)
 *   - plan → symbol '⏸' (U+23F8)
 *   - default mode → no modePart rendered (returns null, store unchanged)
 *
 * Tail annotation " (shift+tab to cycle)" is conditionally rendered
 * (primaryItemCount < 2) so the regex must NOT require it.
 *
 * True is the safe direction — judged first (tail may span multiple frames
 * with residual bypass bar concatenated with newly rendered plan bar).
 *
 * Pure function: the streak state machine (false-candidate gate) lives in
 * PtyParser.Parse (issue #46 spec §3.2 D2).
 */
export function DetectBypass_(clean_text) {
  // Check last 500 chars — the Ink viewport redraws the status bar in each frame.
  const tail = clean_text.slice(-500);

  // True branch — bypass / don't ask modes (both use ⏵⏵ symbol).
  // Apostrophe: ASCII ' (U+0027) or curly ' (U+2019), optional (extreme
  // tolerance for "dont"). The symbol prefix independently locks the form,
  // so apostrophe tolerance adds no false-positive surface (spec §4 D1-1).
  if (/\u23f5\u23f5\s+(?:bypass\s+permissions|don[\u0027\u2019]?t\s+ask)\s+on\b/i.test(tail)) {
    return true;
  }

  // False branch — explicit non-bypass modes (accept edits / auto share ⏵⏵, plan uses ⏸).
  // Real CLI renders "plan mode on" / "auto mode on" (full phrase), never bare
  // "plan on" / "auto on" — bare short forms were the issue #46 false-positive surface.
  if (/\u23f5\u23f5\s+(?:accept\s+edits|auto\s+mode)\s+on\b/i.test(tail)
      || /\u23f8\s+plan\s+mode\s+on\b/i.test(tail)) {
    return false;
  }

  return null;
}

function ParseParams_(payload) {
  const params = {};
  for (const part of payload.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    params[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return params;
}

export function ExtractLastOsc9999Payload_(buffer) {
  const osc_matches = [...buffer.matchAll(/\x1b\]9999;([^\x07]+)\x07/g)];
  if (osc_matches.length === 0) return null;
  return osc_matches[osc_matches.length - 1][1];
}

export function RemoveOsc9999Frames_(buffer) {
  return buffer.replace(/\x1b\]9999;[^\x07]*\x07/g, "");
}

export function ApplyOsc9999Payload_(state, update, payload) {
  const params = ParseParams_(payload);
  let changed = false;

  const limit = ParsePositiveInt_(params.limit);
  if (limit !== null) {
    changed = ApplyContextLimit_(state, update, limit, "exact_osc") || changed;
  }

  let used = ParsePositiveInt_(params.used, { allow_zero: true });
  if (used === null) {
    used = ParsePositiveInt_(params.cw, { allow_zero: true });
  }
  if (used === null && limit !== null) {
    const remaining = ParsePositiveInt_(params.remaining, { allow_zero: true });
    if (remaining !== null && remaining <= limit) {
      used = limit - remaining;
    }
  }
  if (used !== null) {
    changed = ApplyContextUpdate_(state, update, used, "exact_osc") || changed;
  }

  const cost = ParseFiniteNumber_(params.cost);
  if (cost !== null && cost !== state.cost_usd) {
    state.cost_usd = cost;
    update.cost_usd = cost;
    changed = true;
  }

  // Cache token counts — session-cumulative totals emitted by sessionDae CLI
  // cost-tracker.ts. cr=cache_read, cc=cache_creation, it=input_tokens.
  // Used by the web client to compute cache hit rate = cr / (cr + cc + it).
  const cache_read = ParsePositiveInt_(params.cr, { allow_zero: true });
  if (cache_read !== null && cache_read !== state.cache_read) {
    state.cache_read = cache_read;
    update.cache_read = cache_read;
    changed = true;
  }

  const cache_creation = ParsePositiveInt_(params.cc, { allow_zero: true });
  if (cache_creation !== null && cache_creation !== state.cache_creation) {
    state.cache_creation = cache_creation;
    update.cache_creation = cache_creation;
    changed = true;
  }

  const input_tokens = ParsePositiveInt_(params.it, { allow_zero: true });
  if (input_tokens !== null && input_tokens !== state.input_tokens) {
    state.input_tokens = input_tokens;
    update.input_tokens = input_tokens;
    changed = true;
  }

  // Cumulative output_tokens (OSC 9999 ot=) — additive field emitted by sessionDae
  // cost-tracker (bubble token meter spec §3.2) and by pi ≥0.79.12
  // (web-bridge.ts emitWebContextWindow, per-field guard). Optional key:
  // a payload omitting ot (or whose emitter-side guard dropped a non-finite
  // value) skips this block — output_tokens stays unwritten, healthy
  // siblings still land.
  const output_tokens = ParsePositiveInt_(params.ot, { allow_zero: true });
  if (output_tokens !== null && output_tokens !== state.output_tokens) {
    state.output_tokens = output_tokens;
    update.output_tokens = output_tokens;
    changed = true;
  }

  return changed;
}

export function ExtractLastOsc9998Payload_(buffer) {
  const status_osc_matches = [...buffer.matchAll(/\x1b\]9998;([^\x07]+)\x07/g)];
  if (status_osc_matches.length === 0) return null;
  return status_osc_matches[status_osc_matches.length - 1][1];
}

/**
 * Run-identity observations (2026-10-14 interrupt spec §6.1): EVERY OSC 9998
 * frame in the buffer, in order, that carries the new-protocol fields
 * (process_nonce). Legacy frames contribute nothing. The status/bg path keeps
 * using only the last frame; the run registry needs all of them because an
 * idle→running pair in one chunk is a turn boundary.
 */
export function ExtractOsc9998RunObservations_(buffer) {
  const out = [];
  for (const m of buffer.matchAll(/\x1b\]9998;([^\x07]+)\x07/g)) {
    const params = ParseParams_(m[1]);
    if (params.process_nonce !== undefined) out.push(params);
  }
  return out;
}

export function RemoveOsc9998Frames_(buffer) {
  return buffer.replace(/\x1b\]9998;[^\x07]*\x07/g, "");
}

function ClampGuardCount_(raw) {
  let n = parseInt(raw, 10);
  if (Number.isNaN(n)) return null;
  if (n < 0) n = 0;
  if (n > 9999) n = 9999;
  return n;
}

export function ApplyOsc9998Payload_(state, update, payload) {
  const params = ParseParams_(payload);
  let changed = false;

  // status field — only updates state when it is one of the known enum values.
  if (params.status !== undefined) {
    const osc_status = params.status;
    if (osc_status === "running" || osc_status === "idle" || osc_status === "error") {
      // Frame-level readiness (2026-11-12 send-to-wake review F1): a valid
      // status frame proves the CLI TUI is up even when the VALUE dedupes
      // (a cold respawn boots at idle). Consumers gating on readiness must
      // read this flag, not update.status.
      state.status_frame_seen = true;
      if (osc_status !== state.last_status) {
        state.last_status = osc_status;
        update.status = osc_status;
        changed = true;
      }
    }
  }

  // bg field — independent of status. Non-numeric → ignore. Out-of-range → clamp.
  if (params.bg !== undefined) {
    const bg = ClampGuardCount_(params.bg);
    if (bg !== null && bg !== state.last_bg) {
      state.last_bg = bg;
      update.bg = bg;
      changed = true;
    }
  }

  // agents field — independent/sticky; malformed frames leave the previous
  // value untouched so a dropped frame does not zero the guard signal.
  if (params.agents !== undefined) {
    const agents = ClampGuardCount_(params.agents);
    if (agents !== null && agents !== state.last_agents) {
      state.last_agents = agents;
      update.agents = agents;
      changed = true;
    }
  }

  return changed;
}

export function ApplyCostText_(state, update, clean_text) {
  let changed = false;

  // Match "Total cost: $X.XXXX" (exit summary).
  const total_cost_match = clean_text.match(/Total cost:\s+\$([0-9]+\.?[0-9]*)/);
  if (total_cost_match) {
    const cost = parseFloat(total_cost_match[1]);
    if (!isNaN(cost) && cost !== state.cost_usd) {
      state.cost_usd = cost;
      update.cost_usd = cost;
      changed = true;
    }
  }

  // Match per-model cost "($X.XXXX)" — accumulate highest seen.
  // This appears in per-model breakdown: "model: NNk input ... ($0.4872)".
  const per_model_costs = clean_text.matchAll(/\(\$([0-9]+\.?[0-9]*)\)/g);
  let max_cost = state.cost_usd;
  for (const m of per_model_costs) {
    const cost = parseFloat(m[1]);
    if (!isNaN(cost) && cost > max_cost) {
      max_cost = cost;
    }
  }
  if (max_cost > state.cost_usd) {
    state.cost_usd = max_cost;
    update.cost_usd = max_cost;
    changed = true;
  }

  return changed;
}

export function ApplyTextContextFallback_(state, update, clean_text) {
  let changed = false;

  // Estimate context from token usage in exit summary:
  // "NNk input, NNk output, NNk cache read". Also matches non-k format.
  const token_match = clean_text.match(
    /([0-9]+\.?[0-9]*)(k?)\s+input.*?([0-9]+\.?[0-9]*)(k?)\s+output.*?([0-9]+\.?[0-9]*)(k?)\s+cache\s+read/
  );
  if (token_match) {
    const input_val = parseFloat(token_match[1]) * (token_match[2] === "k" ? 1000 : 1);
    const output_val = parseFloat(token_match[3]) * (token_match[4] === "k" ? 1000 : 1);
    const cache_val = parseFloat(token_match[5]) * (token_match[6] === "k" ? 1000 : 1);
    const total = Math.round(input_val + output_val + cache_val);
    if (!isNaN(total)) {
      changed = ApplyContextUpdate_(state, update, total, "text_fallback") || changed;
    }
  }

  // Match live token count from Ink spinner: "↓ NNk tokens" or "NNk tokens".
  // The CLI renders this during streaming via SpinnerAnimationRow.
  const live_token_matches = [...clean_text.matchAll(/(?:↓\s*)?([0-9]+\.?[0-9]*)(k?)\s+tokens/g)];
  if (live_token_matches.length > 0) {
    // Take the last (most recent) match.
    const m = live_token_matches[live_token_matches.length - 1];
    const val = parseFloat(m[1]) * (m[2] === "k" ? 1000 : 1);
    const tokens = Math.round(val);
    if (!isNaN(tokens) && tokens > 0) {
      changed = ApplyContextUpdate_(state, update, tokens, "text_fallback") || changed;
    }
  }

  // Match context percentage from StatusLine output.
  const ctx_used_match = clean_text.match(/Context:\s*([0-9]+(?:\.[0-9]+)?)%\s*used/i);
  if (ctx_used_match) {
    const pct = parseFloat(ctx_used_match[1]);
    if (!isNaN(pct) && pct > 0 && state.context_limit > 0) {
      const estimated = Math.round((pct / 100) * state.context_limit);
      changed = ApplyContextUpdate_(state, update, estimated, "statusline_percent") || changed;
    }
  }
  const ctx_remaining_match = clean_text.match(/Context:\s*([0-9]+(?:\.[0-9]+)?)%\s*remaining/i);
  if (ctx_remaining_match) {
    const pct = parseFloat(ctx_remaining_match[1]);
    if (!isNaN(pct) && state.context_limit > 0) {
      const estimated = Math.round(((100 - pct) / 100) * state.context_limit);
      changed = ApplyContextUpdate_(state, update, estimated, "statusline_percent") || changed;
    }
  }

  return changed;
}
