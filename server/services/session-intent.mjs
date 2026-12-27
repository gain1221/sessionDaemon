// web/server/services/session-intent.mjs
//
// Lightweight "did the user's intent change?" judge for AI-named sessions.
// Backed by the systemone decision API (POST /v1/decisions) rather than a
// chat completion: the model only answers a predicate, it never generates a
// title. The existing summarizer (session-title.mjs) produces the new title
// when this judge says the topic moved on.
//
// Spec: docs/superpowers/specs/2026-11-25-session-intent-rename-design.md §5.2

import { GetProvider, ResolveServerCredential_ } from "./provider.mjs";

export const INTENT_JUDGE_DEFAULT_MODEL = "ark-systemone/doubao-seed-2-1-lite-260915";
// Quiet window after the running→idle edge before judging. Consecutive user
// inputs (a new turn) cancel the pending timer, so several messages typed in
// a row collapse into ONE judgement on the last settled turn.
export const INTENT_QUIET_MS = 20_000;
// Predicate probability at/above which the title is refreshed. Probed split
// (2026-11-25): same-topic follow-ups 0.0002~0.001 vs topic change 0.9998 —
// the margin around 0.5 is huge, so this is not a delicate knob.
export const INTENT_CHANGE_THRESHOLD = 0.5;
export const INTENT_JUDGE_MAX_MSGS = 8;
export const INTENT_JUDGE_MSG_MAX_CHARS = 200;
export const INTENT_JUDGE_TIMEOUT_MS = 15_000;

const QUESTION_NAME = "intent_changed";
const QUESTION_TEXT =
  "用户最新诉求是否与当前标题描述的任务不再是同一件事？" +
  "只判断主题是否变化，不考虑措辞、补充细节、追问或继续。";

/**
 * Resolve the judge model id. Env override first (gateway/model ids are
 * deployment configuration), default to the systemone decision model.
 */
export function ResolveIntentJudgeModel_() {
  const env_model = process.env.SESSIONDAE_INTENT_JUDGE_MODEL;
  if (typeof env_model === "string" && env_model.trim() !== "") {
    return env_model.trim();
  }
  return INTENT_JUDGE_DEFAULT_MODEL;
}

/**
 * Collect the user messages the judge should read: the LAST `delta` user
 * turns of the transcript tail, capped at INTENT_JUDGE_MAX_MSGS and with each
 * message truncated to INTENT_JUDGE_MSG_MAX_CHARS. Assistant turns and empty
 * contents are ignored.
 *
 * @param {Array<{role:string, content:string}>} messages_tail
 * @param {number} delta — user messages since the last successful rename
 * @returns {string[]}
 */
export function CollectIntentUserMessages_(messages_tail, delta) {
  const limit = Math.min(Math.max(Number(delta) || 0, 0), INTENT_JUDGE_MAX_MSGS);
  if (limit <= 0 || !Array.isArray(messages_tail)) return [];
  const out = [];
  for (let i = messages_tail.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const turn = messages_tail[i];
    if (!turn || turn.role !== "user") continue;
    const raw = typeof turn.content === "string" ? turn.content.trim() : "";
    if (raw.length === 0) continue;
    out.unshift(raw.length > INTENT_JUDGE_MSG_MAX_CHARS
      ? raw.slice(0, INTENT_JUDGE_MSG_MAX_CHARS)
      : raw);
  }
  return out;
}

/**
 * Render the predicate input: current title + the user's consecutive inputs
 * since the last rename. Returns "" when there is nothing to judge — callers
 * must treat that as a skip, never as "unchanged".
 *
 * @param {string} title — the session's current (AI-generated) name
 * @param {string[]} user_messages
 * @returns {string}
 */
export function BuildIntentJudgeInput_(title, user_messages) {
  if (!Array.isArray(user_messages) || user_messages.length === 0) return "";
  const lines = user_messages.map((msg, i) => `${i + 1}. ${msg}`);
  return [
    `当前会话标题：${title || ""}`,
    "上次改名后用户的连续输入：",
    ...lines,
  ].join("\n");
}

/**
 * Ask the decision model whether the topic changed.
 *
 * Returns a discriminated result — never throws:
 *   { ok:true, changed:boolean, probability:number }
 *   { ok:false, reason:"provider_missing"|"judge_empty_input"|
 *                       "judge_http_<status>"|"judge_timeout"|
 *                       "judge_network_error"|"judge_bad_response" }
 *
 * Auth mirrors SummarizeTitle_: the provider token is sent as both
 * Authorization: Bearer and x-api-key. Transport errors and non-2xx replies
 * are classified; the caller falls back to the legacy refresh gate on any
 * failure.
 *
 * @param {object} ctx
 * @param {object} session
 * @param {{title:string, user_messages:string[]}} input
 */
export async function JudgeIntentChange_(ctx, session, input) {
  const provider_id = session?.features && session.features.provider;
  const provider = GetProvider(ctx, provider_id);
  if (!provider) {
    console.log("[session-intent] judge skipped: provider_missing");
    return { ok: false, reason: "provider_missing" };
  }

  const title = input && typeof input.title === "string" ? input.title : "";
  const judge_input = BuildIntentJudgeInput_(title, input && input.user_messages);
  if (!judge_input) {
    return { ok: false, reason: "judge_empty_input" };
  }

  const model = ResolveIntentJudgeModel_();
  // Same credential resolution as SummarizeTitle_ — server-env-only auth sent
  // no header on installs whose server process carries just
  // ANTHROPIC_BASE_URL, so every judge call 401'd (see
  // ResolveServerCredential_).
  const cred = ResolveServerCredential_(ctx, provider);
  const headers = { "Content-Type": "application/json" };
  if (cred.auth_token) headers["Authorization"] = `Bearer ${cred.auth_token}`;
  if (cred.api_key) headers["x-api-key"] = cred.api_key;

  // Strip trailing slashes — a misconfigured base_url like
  // "https://gw.example/" must not produce "…//v1/decisions".
  const base = cred.base_url || String(provider.base_url || "").replace(/\/+$/, "");
  const url = `${base}/v1/decisions`;
  const body = JSON.stringify({
    model,
    input: judge_input,
    questions: [{
      type: "predicate",
      name: QUESTION_NAME,
      instructions: { text: QUESTION_TEXT },
    }],
  });

  const fetch_fn = ctx._fetch || fetch;
  try {
    const resp = await fetch_fn(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(INTENT_JUDGE_TIMEOUT_MS),
    });
    if (!resp.ok) {
      console.log(`[session-intent] judge non-OK: ${resp.status} model=${model}`);
      return { ok: false, reason: `judge_http_${resp.status}` };
    }
    const parsed = await resp.json();
    const answers = Array.isArray(parsed && parsed.answers) ? parsed.answers : [];
    const answer = answers.find((a) => a && a.name === QUESTION_NAME);
    if (!answer
        || answer.abstention
        || typeof answer.probability !== "number"
        || !Number.isFinite(answer.probability)) {
      console.log(`[session-intent] judge bad response model=${model}`);
      return { ok: false, reason: "judge_bad_response" };
    }
    return {
      ok: true,
      changed: answer.probability >= INTENT_CHANGE_THRESHOLD,
      probability: answer.probability,
    };
  } catch (err) {
    const name = err && err.name;
    const msg = (err && err.message) || "";
    const timeout = name === "TimeoutError" || /timeout|aborted/i.test(msg);
    console.log(`[session-intent] judge error model=${model}: ${msg}`);
    return { ok: false, reason: timeout ? "judge_timeout" : "judge_network_error" };
  }
}
