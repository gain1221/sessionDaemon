// web/server/services/long-task-errors.mjs
//
// One table decides what a step's ending means (spec §4.10; bug-fix principle 4: one mapping, no string tests
// scattered elsewhere). The order: the process first (killed by the driver's wall clock, by a signal, exited without a
// result), then the result message (its subtype, is_error and the API error behind it), then whether the result can be
// used. sessionDae reports an API error as subtype "success" with is_error: true (spec §3), so the subtype alone says
// nothing there: the error category of the last assistant message (stream-json) decides, and the error text when the
// category is missing or too vague.

// Subtypes of a result that ended the run early.
const BY_SUBTYPE = Object.freeze({
  error_max_turns: "step_budget",
  error_max_budget_usd: "step_budget",
  error_max_structured_output_retries: "output",
  error_during_execution: "temporary",
});

// API error categories of sessionDae's assistant messages (SDKAssistantMessageError) that say on their own what
// happened. rate_limit, invalid_request and unknown do not — an overload and an empty account are filed under them
// too — so the text decides those.
const BY_API_ERROR = Object.freeze({
  authentication_failed: "env",
  billing_error: "env",
  server_error: "temporary",
  max_output_tokens: "output",
});

// Money and credentials, whatever the category: "insufficient quota" is an empty account, not a rate limit.
const ENV_TEXT = /unauthori[sz]ed|forbidden|invalid api key|not logged in|authentication[_ ]?(error|failed|required)|failed to authenticate|unauthenticated|credit balance|insufficient[_ ](balance|credit|funds|quota)|billing|budget[_ ]?(has been )?exceeded|exceeded (your |the )?budget|disabled organization|token revoked|does not have access/i;
// An overload passes in seconds, not when a quota resets — however it is filed: as a rate limit, under 429, as unknown.
const OVERLOAD_TEXT = /overloaded/i;
const QUOTA_TEXT = /rate[_ ]?limit|too many requests|quota|usage limit/i;
const TEMPORARY_TEXT = /timed out|timeout|connection (error|reset|refused|closed)|econnreset|etimedout|enotfound|eai_again|socket hang up|network|fetch failed|service unavailable|bad gateway|internal server error/i;

// The HTTP status an error text reports, where it says it is one — "API Error: 529 …", "status: 401", "HTTP/1.1 503",
// or the text's first word. A number anywhere else ("Requested 403 tokens") is not a status.
const STATUS_RE = /(?:^\s*|\bapi error:?\s*|\bstatus(?:[ _]?code)?["']?\s*[:=]?\s*|\bhttp(?:\/\d(?:\.\d)?)?\s+|\berror code:?\s*|"code"\s*:\s*)([1-5]\d\d)\b/i;

function Status_(text) {
  const m = STATUS_RE.exec(text);
  return m ? Number(m[1]) : null;
}

function ApiClass_(category, text) {
  const by_category = BY_API_ERROR[category];
  if (by_category) return by_category;
  if (ENV_TEXT.test(text)) return "env";
  const status = Status_(text);
  if (OVERLOAD_TEXT.test(text) || status === 529) return "temporary";
  if (status === 401 || status === 403) return "env";
  if (category === "rate_limit" || status === 429 || QUOTA_TEXT.test(text)) return "quota";
  if ((status !== null && status >= 500) || TEMPORARY_TEXT.test(text)) return "temporary";
  return "unclassified";
}

// When the quota resets, if the error says: "retry after 120 seconds", "retry-after: 120", "try again in 2 minutes",
// "try again in 1m30s". A number without a unit is seconds, as in the Retry-After header.
const DURATION_PART = /(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)?/gi;

function UnitMs_(unit = "") {
  const u = unit.toLowerCase();
  if (u === "ms" || u.startsWith("milli")) return 1;
  if (u.startsWith("m")) return 60e3;
  if (u.startsWith("h")) return 3600e3;
  return 1e3;
}

function RetryAfter_(text, now_ms) {
  const m = /(?:retry[- ]after|try again in)[:\s]+((?:\d+(?:\.\d+)?\s*(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)?\s*)+)/i.exec(text);
  if (!m) return null;
  let ms = 0;
  for (const [, n, unit] of m[1].matchAll(DURATION_PART)) ms += Number(n) * UnitMs_(unit);
  return ms > 0 ? new Date(now_ms + ms).toISOString() : null;
}

function ApiError_(category, text, now_ms) {
  const cls = ApiClass_(category, text);
  const out = { class: cls, reason: (text.trim() || category || "api error").slice(0, 300) };
  if (cls === "quota") {
    const until = RetryAfter_(text, now_ms);
    if (until) out.until = until;
  }
  return out;
}

// What one step attempt came to, as an outcome for the event log ({ class, reason?, until? }).
//   killed_by_driver — the driver's wall clock ran out and it killed the step;
//   signal / exit_code — how the process ended;
//   result — the run's last `result` message, if any;
//   api_error — the error category of the last main-thread assistant message, if any;
//   infeasible — the step's own statement that the requirement cannot be met within its constraints (with evidence);
//   usable — whether the step's result passed the checks of its kind.
export function ClassifyStepOutcome({ killed_by_driver = false, signal = null, exit_code = null, result = null, api_error = null, infeasible = null, usable = false, now_ms = Date.now() } = {}) {
  if (killed_by_driver) return { class: "step_budget", reason: "the step's wall-clock limit ran out" };
  if (signal) return { class: "temporary", reason: `the step process was killed by ${signal}` };
  if (!result) {
    return exit_code === 0
      ? { class: "output", reason: "the step ended without a result message" }
      : { class: "temporary", reason: `the step process exited with ${exit_code} without a result message` };
  }
  const by_subtype = BY_SUBTYPE[result.subtype];
  if (by_subtype) return { class: by_subtype, reason: result.subtype };
  if (result.is_error) return ApiError_(api_error, String(result.result ?? ""), now_ms);
  if (typeof infeasible === "string" && infeasible.trim()) return { class: "infeasible", reason: infeasible.trim().slice(0, 500) };
  return usable ? { class: "ok" } : { class: "output", reason: "the step's result is missing or not valid" };
}
