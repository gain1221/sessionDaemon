// web/server/services/session-title.mjs
//
// AI auto-rename driver for default-named sessions. Fire-and-forget from
// pty-lifecycle's running→idle edge: peek the JSONL transcript, gate on
// user-msg count + total chars, call the provider to summarize, then write
// the title back via SessionStore.Update + Broadcast.
//
// At-most-one rename in flight per session is enforced via
// ctx.rename_inflight (Map<session_id, Promise>) installed on AppContext.
//
// Testability: production callers pass nothing extra. Tests can install
// overrides on ctx to stub IO:
//   ctx._lookup_jsonl_override(workspace, session_id) → string|null
//   ctx._read_transcript_override(jsonl_path) → {user_msg_count, ...}
//   ctx._summarize_title_override(ctx, session, messages_tail) → {ok:true, title:string} | {ok:false, reason:string}
//   ctx._resolve_title_model_override(ctx) → {ok:true, model:string} | {ok:false, reason:string}
//   ctx._fetch(url, init) → Response   (only used by the default SummarizeTitle_)

import {
  LookupSessionJsonl_,
  ReadSessionTranscript_,
} from "./session-transcript.mjs";
import { FindModelEntry_ } from "./model-capabilities.mjs";
import { GetProvider, ResolveServerCredential_ } from "./provider.mjs";
import {
  JudgeIntentChange_,
  CollectIntentUserMessages_,
  INTENT_QUIET_MS,
} from "./session-intent.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MSG } from "../protocol.mjs";
import { IsLiveSessionStatus_ } from "./session-status.mjs";

// Few-shot examples (spec §3). Three Chinese SWE-shaped cases covering
// implementation, debugging, and investigation. Kept static to avoid
// runtime cost. Models the EXACT "标题: <verb-led 5-10 char phrase>"
// output form we want the model to mimic.
const FEW_SHOT_BLOCK = [
  "示例 1:",
  "<<<TRANSCRIPT_START>>>",
  "用户: 帮我看看为什么 session 的自动命名都是乱七八糟的",
  "助手: 我看了 session-title.mjs,问题在 prompt...",
  "用户: 那怎么改",
  "<<<TRANSCRIPT_END>>>",
  "标题: 修复会话自动命名逻辑",
  "",
  "示例 2:",
  "<<<TRANSCRIPT_START>>>",
  "用户: 部署后 PTY 进程一直占满 CPU",
  "助手: 让我看下 pty-manager...",
  "用户: 是不是 resize 死循环了?",
  "<<<TRANSCRIPT_END>>>",
  "标题: 排查 PTY 高 CPU 问题",
  "",
  "示例 3:",
  "<<<TRANSCRIPT_START>>>",
  "用户: agent teams 那块的数据是怎么存的",
  "助手: 在 ~/.claude/teams/ 下...",
  "<<<TRANSCRIPT_END>>>",
  "标题: 调研 agent teams 存储结构",
].join("\n");

// Per-line truncation cap inside the transcript block (spec §3). Tighter
// than ReadSessionTranscript_'s 4096-char cap because the title model does
// NOT need detail — and shorter input starves the "echo nearest line"
// attractor that's a primary cause of bad titles.
const TRANSCRIPT_LINE_MAX_CHARS = 200;

const SUMMARY_SYSTEM_PROMPT = [
  "你是一个会话标题生成器。你的任务是为终端编程会话生成简洁的中文标题。",
  "",
  "要求:",
  "- 概括用户在这个会话里**正在做的事**,不是助手在说的话",
  "- 5-10 个汉字,动词开头(如\"修复\"、\"调试\"、\"实现\"、\"分析\"、\"重构\")",
  "- 输出标题本身,不要引号、不要标点、不要前缀",
  "- 严禁照抄或续写对话中的任何一句话",
  "- 如果会话涉及多件事,挑当前正在进行的主任务",
  "",
  "只输出标题,不要其他任何内容。",
].join("\n");

// D2 rev2(2026-10-24 三态自适应): max_tokens 按 profile 派发,基线再经
// entry.max_output_tokens clamp。实测(litellm 网关 /v1/messages,42 模型
// canon reasoning 元数据,2026-10-24 矩阵):
//   - reasoning.required=true 家族(minimax/glm-5.3/gemini/kimi-code/gpt-6-*)
//     adaptive 形态思考 40-250 token → 512 够;64 会被烧光(text="")
//   - required=false(deepseek/glm-5.2)不思考 → 64 够
//   - 元数据 miss → 全兼容形态(不发 thinking 字段,上游无从拒绝)+ 512
const SUMMARY_MAX_TOKENS_CHEAP = 64;
const SUMMARY_MAX_TOKENS_THINKING = 512;
const SUMMARY_MAX_TOKENS_UPGRADE = 1024;
// 15s→30s:thinking 模型 300+ token 生成时间 + 网关偶发慢(llm_timeout 线上实证)
const SUMMARY_TIMEOUT_MS = 30_000;
const MAX_TITLE_LEN = 60;

// 标题模型恒定值(2026-12-08):自动改名不跟随主模型 / haiku 槽,理由见
// ResolveTitleModel_ 的注释。deepseek 属 reasoning.required=false 家族
// ⇒ ShapeTitleAttempt_ 走「不发 thinking + 64 预算」的廉价形态。
export const TITLE_DEFAULT_MODEL = "deepseek-v4.1-flash";

// D4 circuit-breaker (spec §3 D4): log every CIRCUIT_LOG_THRESHOLD-th
// consecutive failure for the same (model, reason) pair. Log-only — never
// changes SummarizeTitle_ behavior (no backoff, no call suppression).
const CIRCUIT_LOG_THRESHOLD = 10;

// Module-level consecutive-failure counters. Key = `${model}::${reason}`.
// Not exported — production code never resets this; only ResetTitleCircuit_
// (test-isolation seam) touches it.
const circuit_state_ = new Map();

/**
 * Reset the circuit-breaker Map. Exported for test isolation only —
 * production code never calls this. spec §3 D4.
 */
export function ResetTitleCircuit_() {
  circuit_state_.clear();
}

/**
 * Track one SummarizeTitle_ outcome against the circuit breaker.
 * Logs every CIRCUIT_LOG_THRESHOLD-th (10/20/30…) consecutive failure
 * for the same (model, reason) key. A single success resets all failure
 * counters for that model to 0. spec §3 D4 — log only, never changes behavior.
 *
 * Internal; not exported.
 */
function TrackCircuit_(model, result) {
  if (result.ok) {
    // Success breaks the "consecutive failures" streak for this model —
    // clear every (model, *) failure key. spec §3 D4.
    const prefix = `${model}::`;
    for (const k of circuit_state_.keys()) {
      if (k.startsWith(prefix)) circuit_state_.delete(k);
    }
    return;
  }
  const key = `${model}::${result.reason}`;
  const next = (circuit_state_.get(key) || 0) + 1;
  circuit_state_.set(key, next);
  if (next % CIRCUIT_LOG_THRESHOLD === 0) {
    console.log(
      `[session-title] CIRCUIT model=${model || "?"} reason=${result.reason} ${next} consecutive failures — 标题自动命名持续失败,请检查该模型可用性/配置`
    );
  }
}

// Gate thresholds — see spec §4.
//
// DEFAULT_GATE_MIN_TOTAL_CHARS counts user + assistant chars combined. The
// original v1.1 gate looked only at user chars (≥ 80), which silently killed
// the rename for sessions where the user asks short questions and the
// assistant does the talking (e.g. user "fix prompt 乱七八糟" → assistant
// 500-char analysis). The combined-chars gate fires whenever the conversation
// has actual content from either side, while still filtering "hi/hi"
// pleasantries.
//
// 2026-06-09: thresholds lowered (msgs 2→1, chars 200→100, refresh 5→3)
// after field reports that the first AI rename was firing too late — users
// finished an entire ask before the title updated. New numbers let the
// first useful turn trigger a rename and let the title track the task more
// closely thereafter.
const DEFAULT_GATE_MIN_MSGS = 1;
const DEFAULT_GATE_MIN_TOTAL_CHARS = 100;
// Exported because structured-tap's turn-start pre-gate (spec 2026-11-25 §5.1)
// must use the SAME delta — a drifting copy would let the cheap pre-filter
// admit turn-start attempts the authoritative gate then rejects (or, worse,
// suppress ones it would allow).
export const REFRESH_GATE_MIN_DELTA_MSGS = 3;

// turn_start gate (spec 2026-11-25 §5.2): the early trigger fires when the
// AI produces its FIRST output event of a turn — at that instant the
// assistant has written almost nothing, so the idle path's combined-chars
// gate can never pass. The early gate therefore looks at the USER side
// only, and at a much lower bar: 10 chars covers short directives like
// 「调研 XXX」/「修一下登录」 while still filtering "hi"/「继续」.
//
// The idle path keeps DEFAULT_GATE_MIN_TOTAL_CHARS unchanged — this is
// additive, not a loosening of the authoritative edge.
const EARLY_GATE_MIN_USER_CHARS = 10;

// Cap on broadcast spam: don't re-write last_rename_skip_reason if the same
// reason fired within this window. Without this, every running→idle edge on
// a default-named session that's still under the gate produces a session-
// updated broadcast — noisy and wasted bandwidth.
const SKIP_REASON_DEDUP_WINDOW_MS = 30_000;

/**
 * Serialize messages_tail into the single user-message payload sent to
 * /v1/messages. See spec §3.
 *
 * Output is ALWAYS a single-element array with role "user". The model has
 * no assistant turn to continue, which is the structural fix for the
 * "continuation" failure mode in spec §1.
 *
 * Exported for direct unit testing.
 *
 * @param {Array<{role:string, content:string}>} messages_tail
 * @returns {Array<{role:"user", content:string}>}
 */
export function BuildTitlePrompt_(messages_tail) {
  const lines = [];
  for (const turn of messages_tail || []) {
    if (!turn || typeof turn !== "object") continue;
    let prefix;
    if (turn.role === "user") prefix = "用户: ";
    else if (turn.role === "assistant") prefix = "助手: ";
    else continue; // unknown roles dropped silently
    const raw = typeof turn.content === "string" ? turn.content.trim() : "";
    if (raw.length === 0) continue;
    const capped = raw.length > TRANSCRIPT_LINE_MAX_CHARS
      ? raw.slice(0, TRANSCRIPT_LINE_MAX_CHARS)
      : raw;
    lines.push(prefix + capped);
  }
  const transcript_body = lines.join("\n");
  const content =
    FEW_SHOT_BLOCK + "\n\n" +
    "以下是要分析的会话:\n\n" +
    "<<<TRANSCRIPT_START>>>\n" +
    transcript_body + "\n" +
    "<<<TRANSCRIPT_END>>>\n\n" +
    "请按上面示例的格式输出标题。";
  return [{ role: "user", content }];
}

// Punctuation that suggests the title is actually a sentence fragment
// (rule 3). Chinese full-width + ASCII + ellipsis. See spec §5.
const TRAILING_PUNCT_CHARS = new Set([
  "。", "！", "？", "：", "、", "，", "；", "．", "…",
  "!", "?", ":", ";", ",", ".", "~",
]);

/**
 * Validate an AI-generated title against the 5 rules in spec §5 (v1.1).
 *
 * Returns {ok: true} or {ok: false, reason: <enum-like string>}.
 * Reasons: "too_short" | "too_long" | "ends_with_punct" |
 *          "looks_like_dialogue" | "overlaps_assistant".
 *
 * Validation runs in order — cheap structural rules first, expensive
 * overlap rule last so debug logs distinguish "obviously broken" from
 * "looks like an echo". First failure short-circuits.
 *
 * Exported for direct unit testing.
 *
 * @param {string} title
 * @param {Array<{role:string, content:string}>} messages_tail
 * @returns {{ok:boolean, reason?:string}}
 */
export function ValidateTitle_(title, messages_tail) {
  // Rule 1: too short. Threshold is 4 (v1.1 raised from 2).
  if (typeof title !== "string" || title.length < 4) {
    return { ok: false, reason: "too_short" };
  }
  // Rule 2: too long. Note: .length counts UTF-16 code units; a surrogate-
  // paired emoji counts as 2. Documented in spec §5.
  if (title.length > 30) {
    return { ok: false, reason: "too_long" };
  }
  // Rule 3: ends with punctuation suggesting the title is a sentence
  // fragment / echo of dialogue. Covers Chinese full-width, ASCII, and
  // ellipsis (single … and the double …… reduces to checking the trailing
  // … since the second char is also a member of the set).
  const last_char = title[title.length - 1];
  if (TRAILING_PUNCT_CHARS.has(last_char)) {
    return { ok: false, reason: "ends_with_punct" };
  }
  // Rule 4: contains colon (ASCII or full-width) — dialogue fragment marker.
  // The earlier ends_with_punct rule already catches trailing colon; this
  // rule catches mid-string colons like "修复: 命名" which are dialogue-like.
  if (title.includes(":") || title.includes("：")) {
    return { ok: false, reason: "looks_like_dialogue" };
  }
  // Rule 5: overlap with any assistant turn (v1.1 — fixed CJK false-positive
  // BLOCKER from v1's fixed 5-char threshold). Two checks:
  //   (a) title is a substring of any assistant turn (any length → reject)
  //   (b) longest contiguous substring of title in any assistant turn has
  //       length >= 0.9 * title.length → reject
  // If messages_tail has no assistant turns, the rule is skipped.
  //
  // 2026-06-09: ratio loosened 0.7 → 0.9 after field reports of valid AI
  // titles being silently rejected. A short Chinese title like "修复命名逻辑"
  // (6 chars, prior threshold 5) was rejected whenever any 5 consecutive
  // chars happened to appear in a long assistant turn — which they almost
  // always did, since the title summarizes what the assistant just talked
  // about. The new 0.9 ratio only rejects near-verbatim copies while still
  // catching the original failure mode (rule 5a — full substring).
  const assistant_contents = [];
  for (const turn of messages_tail || []) {
    if (turn && turn.role === "assistant" && typeof turn.content === "string") {
      assistant_contents.push(turn.content);
    }
  }
  if (assistant_contents.length > 0) {
    const threshold = Math.ceil(0.9 * title.length);
    for (const content of assistant_contents) {
      // (a) substring special case
      if (content.includes(title)) {
        return { ok: false, reason: "overlaps_assistant" };
      }
      // (b) ratio check: find the longest substring of `title` present in `content`
      const longest = LongestCommonSubstringLen_(title, content);
      if (longest >= threshold) {
        return { ok: false, reason: "overlaps_assistant" };
      }
    }
  }
  return { ok: true };
}

/**
 * Length of the longest substring of `needle` that appears verbatim in `hay`.
 * O(n*m) worst case using a sliding-window comparison. Used only for title
 * validation where `needle` is <= 30 chars and `hay` is <= 200 chars per
 * line × ~40 lines, so the practical cost is negligible.
 *
 * Internal helper, not exported.
 */
function LongestCommonSubstringLen_(needle, hay) {
  if (!needle || !hay) return 0;
  let best = 0;
  for (let start = 0; start < needle.length; start++) {
    // Skip if remaining can't beat best.
    if (needle.length - start <= best) break;
    for (let end = needle.length; end > start + best; end--) {
      const slice = needle.slice(start, end);
      if (hay.includes(slice)) {
        if (end - start > best) best = end - start;
        break; // longest at this start found
      }
    }
  }
  return best;
}

/**
 * Record why the rename attempt was skipped on a session, with broadcast
 * de-dup so repeated idle-edges don't spam clients. The reason is also
 * surfaced as a sidebar tooltip — see web/client/src/components/Sidebar.tsx.
 *
 * Pass reason === null to clear the field on a successful rename.
 *
 * `trigger` (spec 2026-11-25 §5.2): a turn_start attempt is a best-effort
 * early probe fired from the structured tap. Its skips are NOT authoritative
 * — the idle edge re-evaluates and records the real reason — so an early
 * skip must not overwrite the tooltip or broadcast a session-updated frame.
 * Without this, "why is it still default-named" would flicker on every turn
 * start with a transient reason (e.g. the JSONL not yet flushed).
 */
function RecordSkipReason_(ctx, session_id, reason, trigger = "idle") {
  // Non-authoritative triggers never surface a skip: turn_start is a cheap
  // early probe, and intent is a settled-turn judgement whose skips (including
  // "topic unchanged") are normal, not a problem the user must see.
  if (trigger !== "idle") return;
  const session = ctx.session_store.Get(session_id);
  if (!session) return;
  // User-rename race guard: a user-rename may have flipped name_source to
  // "user" between RunRename_'s entry and this skip recording. Bailing
  // here avoids emitting a session-updated broadcast that carries the
  // user's fresh name alongside a stale skip-reason from the AI path.
  // (Get→Update below is not a CAS.)
  if (session.name_source === "user") return;
  const now = Date.now();
  if (reason !== null) {
    const same_reason = session.last_rename_skip_reason === reason;
    const recent = session.last_rename_skip_at && (now - session.last_rename_skip_at) < SKIP_REASON_DEDUP_WINDOW_MS;
    if (same_reason && recent) return; // de-dup: skip broadcast spam
    console.log(`[session-title] skip session=${session_id} reason=${reason}`);
  }
  ctx.session_store.Update(session_id, {
    last_rename_skip_reason: reason,
    last_rename_skip_at: reason === null ? null : now,
  });
  const updated = ctx.session_store.Get(session_id);
  Broadcast(ctx, { type: MSG.SESSION_UPDATED, session_id, session: updated });
}

/**
 * Synchronous entry from pty-lifecycle's idle-edge (and, since spec
 * 2026-11-25, from the structured tap's turn-start hook). Fire-and-forget —
 * the edge check happens at the call site, not here.
 *
 * Guards:
 *   - skips when session is gone, user-named, or already stopped
 *   - skips when an in-flight rename already exists for this session
 *
 * The promise is stored on ctx.rename_inflight so HandlePtyData's next idle
 * edge can short-circuit. We clear the entry in a .finally() chain so even
 * if RunRename_ throws (it shouldn't — it has its own try/catch) we don't
 * leak the slot.
 *
 * @param {{trigger?: "idle"|"turn_start"}} [opts] — forwarded verbatim to
 *   RunRename_; "turn_start" selects the early gate + silent skips.
 */
export function MaybeRequestRename_(ctx, session_id, opts = {}) {
  const session = ctx.session_store.Get(session_id);
  if (!session) return;
  if (session.name_source === "user") return;
  if (!IsLiveSessionStatus_(session.status)) return;
  if (ctx.rename_inflight.has(session_id)) return;

  const promise = RunRename_(ctx, session_id, opts).finally(() => {
    ctx.rename_inflight.delete(session_id);
  });
  ctx.rename_inflight.set(session_id, promise);
}

/**
 * Arm the quiet-window intent check for a session (spec 2026-11-25-session-
 * intent §5.1). Called on every running→idle edge. Consecutive user inputs
 * start a new turn, and pty-lifecycle calls CancelIntentCheck_ on that edge,
 * so several messages typed in a row collapse into ONE judgement on the last
 * settled turn.
 *
 * Timer state lives on ctx.intent_timers (Map<session_id, {timer, scheduled_at}>).
 * Every path is wrapped — this runs on the PTY data path.
 */
export function MaybeScheduleIntentCheck_(ctx, session_id) {
  try {
    if (!ctx || !ctx.intent_timers) return;
    CancelIntentCheck_(ctx, session_id);
    const fns = ctx._intent_timer_fns_override
      || { setTimeout, clearTimeout };
    const timer = fns.setTimeout(() => {
      try {
        ctx.intent_timers.delete(session_id);
        const session = ctx.session_store && ctx.session_store.Get(session_id);
        // The session may have ended, been stopped, resumed its PTY, or been
        // renamed by the user while we waited — all mean "do not judge now".
        if (!session) return;
        if (session.name_source === "user") return;
        if (session.status !== "idle") return;
        const request = ctx._request_rename_override || MaybeRequestRename_;
        request(ctx, session_id, { trigger: "intent" });
      } catch { /* never harm the PTY path */ }
    }, INTENT_QUIET_MS);
    // Never keep the process alive just for a title check.
    if (timer && typeof timer.unref === "function") timer.unref();
    ctx.intent_timers.set(session_id, { timer, scheduled_at: Date.now() });
  } catch { /* never harm the PTY path */ }
}

/**
 * Drop a pending quiet-window check. Idempotent; safe on missing ctx/state.
 * Called on any leave-idle edge and from CleanupSessionResources_.
 */
export function CancelIntentCheck_(ctx, session_id) {
  try {
    if (!ctx || !ctx.intent_timers) return;
    const entry = ctx.intent_timers.get(session_id);
    if (!entry) return;
    const fns = ctx._intent_timer_fns_override || { clearTimeout };
    if (typeof fns.clearTimeout === "function") fns.clearTimeout(entry.timer);
    ctx.intent_timers.delete(session_id);
  } catch { /* never harm the PTY path */ }
}

/**
 * Drive one rename attempt for a session. Returns when the work is done or
 * when any gate trips. Never throws — all errors get console.debug'd.
 *
 * @param {object} ctx
 * @param {string} session_id
 * @param {{trigger?: "idle"|"turn_start"|"intent"}} [opts] — "turn_start"
 *   (spec 2026-11-25) is the early trigger fired from the structured tap when
 *   the AI produced its first output event of a turn; "intent" (spec
 *   2026-11-25-session-intent) is the settled-turn trigger fired by the
 *   quiet-window timer. Both make every skip silent; "intent" additionally
 *   asks the decision model whether the topic changed before summarizing.
 */
export async function RunRename_(ctx, session_id, opts = {}) {
  const trigger = opts.trigger === "turn_start" || opts.trigger === "intent"
    ? opts.trigger
    : "idle";
  try {
    const session = ctx.session_store.Get(session_id);
    if (!session) return;
    if (session.name_source === "user") return;

    const lookup = ctx._lookup_jsonl_override || LookupSessionJsonl_;
    const backend = session.cli_backend_id || "sessionDae";
    const jsonl_path = lookup(session.workspace, session_id, {
      backend,
      base_dir: backend === "pi" ? (ctx.config && ctx.config.pi_sessions_root) : undefined,
    });
    if (!jsonl_path) {
      RecordSkipReason_(ctx, session_id, "transcript_not_found", trigger);
      return;
    }

    const read = ctx._read_transcript_override || ReadSessionTranscript_;
    const {
      user_msg_count,
      total_user_chars,
      total_assistant_chars,
      messages_tail,
    } = await read(jsonl_path, { backend });
    // ?? 0 keeps the gate conservative if a transcript reader (e.g. a stale
    // test stub) omits the field — never treat "missing" as "infinite".
    const total_chars = (total_user_chars ?? 0) + (total_assistant_chars ?? 0);

    // Gate on name_source.
    if (session.name_source === "default") {
      if (user_msg_count < DEFAULT_GATE_MIN_MSGS) {
        RecordSkipReason_(ctx, session_id, "gate_msgs", trigger);
        return;
      }
      // turn_start swaps the combined-chars gate for the user-only early bar
      // (spec 2026-11-25 §5.2): at the first AI output event there is barely
      // any assistant text, so judging by the combined total would reject
      // every short directive. The idle path keeps its original threshold.
      const chars_ok = trigger === "turn_start"
        ? (total_user_chars ?? 0) >= EARLY_GATE_MIN_USER_CHARS
        : total_chars >= DEFAULT_GATE_MIN_TOTAL_CHARS;
      if (!chars_ok) {
        RecordSkipReason_(ctx, session_id, "gate_chars", trigger);
        return;
      }
    } else if (session.name_source === "ai") {
      const last = session.last_renamed_at_count || 0;
      const delta = user_msg_count - last;
      if (trigger === "intent") {
        // Settled-turn judgement (spec 2026-11-25-session-intent §5.3):
        // ask the decision model whether the topic moved on, and only pay for
        // a title summary when it did. Any judge failure falls back to the
        // legacy ">=3 new user messages" rule so non-bifrost providers keep
        // refreshing exactly as before.
        if (delta < 1) {
          RecordSkipReason_(ctx, session_id, "gate_no_new_msgs", trigger);
          return;
        }
        const judge = ctx._judge_intent_override || JudgeIntentChange_;
        const verdict = await judge(ctx, session, {
          title: session.name,
          user_messages: CollectIntentUserMessages_(messages_tail, delta),
        });
        if (verdict.ok && !verdict.changed) {
          RecordSkipReason_(ctx, session_id, "intent_unchanged", trigger);
          return;
        }
        if (!verdict.ok && delta < REFRESH_GATE_MIN_DELTA_MSGS) {
          RecordSkipReason_(ctx, session_id, verdict.reason || "judge_failed", trigger);
          return;
        }
      } else if (delta < REFRESH_GATE_MIN_DELTA_MSGS) {
        RecordSkipReason_(ctx, session_id, "gate_refresh", trigger);
        return;
      }
    } else {
      // Unknown name_source — be conservative and skip.
      RecordSkipReason_(ctx, session_id, "unknown_name_source", trigger);
      return;
    }

    const summarize = ctx._summarize_title_override || SummarizeTitle_;
    const result = await summarize(ctx, session, messages_tail);
    if (!result.ok) {
      RecordSkipReason_(ctx, session_id, result.reason, trigger);
      return;
    }
    const title = result.title;

    // Re-read the session AFTER the LLM call — the user may have manually
    // renamed mid-flight, in which case their choice wins.
    //
    // INVARIANT: this block (Get → name_source check → Update) MUST remain
    // synchronous. There is no compare-and-swap in SessionStore.Update, so the
    // "user wins" guarantee relies on no `await` interleaving between the
    // re-read and the Update. Inserting any awaited validation here would
    // silently reopen a user-rename clobber race.
    const fresh = ctx.session_store.Get(session_id);
    if (!fresh) return;
    if (fresh.name_source === "user") return;

    ctx.session_store.Update(session_id, {
      name: title,
      name_source: "ai",
      last_renamed_at_count: user_msg_count,
      last_rename_skip_reason: null,
      last_rename_skip_at: null,
    });
    // Sync the AI-generated title to relay-server so relay-app shows the
    // updated name (issue: relay-app session name alignment). Fire-and-forget;
    // _SyncSessionTitle catches all errors internally and never rejects.
    ctx.machine_client?.SyncSessionTitle?.(session_id, title);
    const updated = ctx.session_store.Get(session_id);
    Broadcast(ctx, { type: MSG.SESSION_UPDATED, session_id, session: updated });
  } catch (err) {
    console.log(`[session-title] RunRename_(${session_id}) error: ${err && err.message}`);
    // Surface unexpected throws (transcript read, store update, broadcast)
    // through the same tooltip channel as the gated skips. Without this an
    // internal error stays invisible — the whole point of the skip-reason
    // mechanism is so users can see why their session is still default-named.
    RecordSkipReason_(ctx, session_id, "internal_error", trigger);
  }
}

/**
 * Call the provider's /v1/messages endpoint to summarize the conversation
 * tail into a short title. Returns a discriminated result:
 *   - { ok: true, title: string } on success
 *   - { ok: false, reason: string } on any failure
 *
 * Failure reasons (spec §3 D3):
 *   - "provider_missing"        — session.features.provider has no match
 *   - "llm_http_429"            — rate-limit / quota (dedicated reason)
 *   - "llm_http_<status>"       — other non-2xx HTTP responses
 *   - "llm_timeout"             — AbortError / timeout
 *   - "llm_network_error"      — other network/transport errors
 *   - "empty_output"            — model produced no usable text
 *   - "title_rejected_<rule>"   — ValidateTitle_ rejected the cleaned title
 *
 * Auth template mirrors FetchModelsForProvider in provider.mjs: send the
 * token as both `Authorization: Bearer …` and `x-api-key: …` so we work
 * against either header convention.
 *
 * spec §3 D2 rev2 — 请求形态按模型 profile 三态派发(ShapeTitleAttempt_),
 * 失败特征驱动单次升级重试(UpgradeTitleShape_)。模型恒定解析自
 * ResolveTitleModel_(deepseek-v4.1-flash, NOT session.features.model)。
 */
export async function SummarizeTitle_(ctx, session, messages_tail) {
  const provider_id = session.features && session.features.provider;
  const provider = GetProvider(ctx, provider_id);
  if (!provider) {
    const result = { ok: false, reason: "provider_missing" };
    TrackCircuit_("", result);
    return result;
  }

  const model_res = ResolveTitleModel_(ctx);
  if (!model_res.ok) {
    // 只可能来自测试用的 _resolve_title_model_override seam — forwarded as-is.
    TrackCircuit_("", model_res);
    return model_res;
  }
  const model = model_res.model;

  // Credential must match what the CLI itself uses (key credential →
  // ~/.claude/settings.json env → server env). Reading only the server env
  // sent NO auth header on installs whose server process carries just
  // ANTHROPIC_BASE_URL, and every title request came back 401
  // ("virtual key is required") — see ResolveServerCredential_.
  const cred = ResolveServerCredential_(ctx, provider);
  const headers = { "Content-Type": "application/json" };
  if (cred.auth_token) headers["Authorization"] = `Bearer ${cred.auth_token}`;
  if (cred.api_key) headers["x-api-key"] = cred.api_key;

  const fetch_fn = ctx._fetch || fetch;
  // Strip any trailing slashes so a misconfigured base_url like
  // "https://api.example.com/" doesn't produce "…com//v1/messages".
  const base = cred.base_url || String(provider.base_url || "").replace(/\/+$/, "");
  const url = `${base}/v1/messages`;
  const messages = BuildTitlePrompt_(messages_tail);

  // D2 rev2 — 三态形态派发(canon reasoning 元数据,FindModelEntry_)
  const entry = FindModelEntry_(ctx, model);
  const first_shape = ShapeTitleAttempt_(entry);

  const first = await AttemptTitleCall_(fetch_fn, url, headers, model, first_shape, messages);
  const first_result = first.ok
    ? CleanAndValidateTitle_(first.raw, messages_tail)
    : first;
  if (first_result.ok) {
    TrackCircuit_(model, first_result);
    return first_result;
  }

  // 失败驱动升级(单次,D2 rev2 兜底:元数据 miss / 陈旧 / 未来新模型)
  const second_shape = UpgradeTitleShape_(first_shape, first_result.reason);
  if (second_shape) {
    console.log(
      `[session-title] adaptive retry model=${model} reason=${first_result.reason} shape=${first_shape.thinking}→${second_shape.thinking} mt=${first_shape.max_tokens}→${second_shape.max_tokens}`,
    );
    const second = await AttemptTitleCall_(fetch_fn, url, headers, model, second_shape, messages);
    const second_result = second.ok
      ? CleanAndValidateTitle_(second.raw, messages_tail)
      : second;
    TrackCircuit_(model, second_result);
    return second_result;
  }

  TrackCircuit_(model, first_result);
  return first_result;
}

/**
 * Shape one title attempt — the D2 rev2 three-state profile dispatch.
 *
 * canon reasoning 元数据(ctx.providers[].models[],30min 同步)决定形态:
 *   - reasoning.required === true → thinking {"type":"adaptive"} + 512 预算。
 *     该家族不接受关思考:minimax 对 thinking.type=disabled 直接 400
 *     ("requires adaptive thinking"),glm-5.3 无视任何 thinking 参数仍必思
 *     考 —— adaptive 是唯一被双方接受且实测最优的正形态(还会把 glm-5.3
 *     的思考长度压下来)。
 *   - entry 存在但 required !== true → 不发 thinking 字段(对齐 CLI 的
 *     disabled 语义:claude.ts hasThinking=false → 字段整个省略)+ 64 预算。
 *     注意:不能发显式 thinking:{type:"disabled"} —— minimax 会 400;
 *     也不能发 adaptive —— 会把不思考的模型(实测 deepseek)撩思考。
 *   - entry miss(自定义 id / canon 未收录)→ 不发字段 + 512(全兼容
 *     形态:省略无从被拒,预算容得下思考)。
 *
 * max_tokens 经 entry.max_output_tokens clamp(防小输出模型 400)。
 * 预算不够/形态被拒由 UpgradeTitleShape_ 失败驱动升级兜底。
 *
 * Internal; not exported.
 *
 * @param {{reasoning?: {required?: boolean}, max_output_tokens?: number|null} | null} entry
 * @returns {{thinking: "adaptive"|"omit", max_tokens: number}}
 */
function ShapeTitleAttempt_(entry) {
  const requires_thinking = entry?.reasoning?.required === true;
  const base = requires_thinking
    ? { thinking: "adaptive", max_tokens: SUMMARY_MAX_TOKENS_THINKING }
    : entry
      ? { thinking: "omit", max_tokens: SUMMARY_MAX_TOKENS_CHEAP }
      : { thinking: "omit", max_tokens: SUMMARY_MAX_TOKENS_THINKING };
  const cap = entry?.max_output_tokens;
  if (typeof cap === "number" && cap > 0) {
    return { ...base, max_tokens: Math.min(base.max_tokens, cap) };
  }
  return base;
}

/**
 * 失败驱动的单次升级(D2 rev2 兜底:元数据 miss / 陈旧 / 未来新模型)。
 * 返回第二次形态,或 null(不重试)。
 *   - llm_http_400:形态被上游拒绝 → 翻转 thinking 形态(adaptive↔omit)
 *     + 至少 512 预算
 *   - empty_output:2xx 但无文本(思考烧光预算)→ 同形态加大到 1024
 *   - 其余(429/timeout/网络错/title_rejected_*):重试无益或双倍延迟 → null
 *
 * Internal; not exported.
 */
function UpgradeTitleShape_(shape, reason) {
  if (reason === "llm_http_400") {
    return {
      thinking: shape.thinking === "adaptive" ? "omit" : "adaptive",
      max_tokens: Math.max(shape.max_tokens, SUMMARY_MAX_TOKENS_THINKING),
    };
  }
  if (reason === "empty_output") {
    return { ...shape, max_tokens: Math.max(shape.max_tokens, SUMMARY_MAX_TOKENS_UPGRADE) };
  }
  return null;
}

/**
 * One /v1/messages attempt with a given shape. Returns {ok:true, raw} (raw =
 * extracted text, possibly "") or {ok:false, reason}. Never throws —
 * transport errors are classified into llm_timeout / llm_network_error.
 *
 * Internal; not exported.
 */
async function AttemptTitleCall_(fetch_fn, url, headers, model, shape, messages) {
  const body = JSON.stringify({
    model,
    max_tokens: shape.max_tokens,
    ...(shape.thinking === "adaptive" ? { thinking: { type: "adaptive" } } : {}),
    system: SUMMARY_SYSTEM_PROMPT,
    messages,
  });

  try {
    const resp = await fetch_fn(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
    });
    if (!resp.ok) {
      console.log(
        `[session-title] SummarizeTitle_ non-OK: ${resp.status} (shape=${shape.thinking} mt=${shape.max_tokens})`,
      );
      // 429 单列 — 积分/限流可直指行动(spec §3 D3)
      return resp.status === 429
        ? { ok: false, reason: "llm_http_429" }
        : { ok: false, reason: `llm_http_${resp.status}` };
    }
    const parsed = await resp.json();
    return { ok: true, raw: ExtractTitleText_(parsed) };
  } catch (err) {
    console.log(`[session-title] SummarizeTitle_ error: ${err && err.message}`);
    // 超时判定:err.name === "TimeoutError" 或 message /timeout|aborted/i
    const name = err && err.name;
    const msg = (err && err.message) || "";
    return (name === "TimeoutError" || /timeout|aborted/i.test(msg))
      ? { ok: false, reason: "llm_timeout" }
      : { ok: false, reason: "llm_network_error" };
  }
}

function ExtractTitleText_(parsed) {
  if (Array.isArray(parsed?.content)) {
    const text_block = parsed.content.find((block) => block?.type === "text" && typeof block.text === "string");
    if (text_block) return text_block.text;
    const first_text = parsed.content.find((block) => typeof block?.text === "string");
    if (first_text) return first_text.text;
  }

  if (typeof parsed?.output_text === "string") return parsed.output_text;
  const openai_content = parsed?.choices?.[0]?.message?.content;
  if (typeof openai_content === "string") return openai_content;
  if (Array.isArray(openai_content)) {
    return openai_content
      .map((block) => typeof block?.text === "string" ? block.text : "")
      .join("\n");
  }
  return "";
}

function CleanAndValidateTitle_(raw, messages_tail) {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { ok: false, reason: "empty_output" };
  }
  // Strip whitespace, drop a "标题: " or "标题:" prefix the model may add
  // mimicking few-shot format, cut at first newline, cap length.
  const stripped = raw.trim().replace(/^标题[:：]\s*/, "");
  const title = stripped.replace(/[\r\n].*/s, "").slice(0, MAX_TITLE_LEN);
  if (!title) return { ok: false, reason: "empty_output" };
  const validation = ValidateTitle_(title, messages_tail);
  if (!validation.ok) {
    console.log(
      `[session-title] rejected title: ${validation.reason} (raw="${title}")`
    );
    return { ok: false, reason: `title_rejected_${validation.reason}` };
  }
  return { ok: true, title };
}

/**
 * 标题模型恒定(2026-12-08 用户决策,取代 spec §3 D1 的 haiku 槽链)。
 *
 * 自动改名不再跟随 settings.json 的 haiku 槽 / ANTHROPIC_DEFAULT_HAIKU_MODEL:
 * 主模型是 minimax 这类 reasoning.required 家族时,haiku 槽同源会让标题摘要
 * 走思考形态,产出空文本或复读对话(线上实证"改名不好用")。与 session-intent
 * 的判词模型同理,改为常量 + env 兜底 —— 模型 id 属部署配置,代码只认一个默认:
 *
 * 1. process.env.SESSIONDAE_TITLE_MODEL   ← 部署覆盖(非空时,trim)
 * 2. TITLE_DEFAULT_MODEL                ← 恒定 deepseek-v4.1-flash
 *
 * 因此本函数恒返回 {ok:true}:不再是"没配标题模型就放弃改名",改名也不再
 * 因 settings.json 读不出来而静默失效。
 *
 * Called fresh on every rename (no caching — spec §6 G5).
 *
 * Test override: ctx._resolve_title_model_override(ctx) bypasses the
 * chain (mirror of _lookup_jsonl_override / _summarize_title_override).
 *
 * @param {object} ctx
 * @returns {{ok:true, model:string} | {ok:false, reason:string}}  — ok:false
 *   only ever comes from the test override seam.
 */
export function ResolveTitleModel_(ctx) {
  const override = ctx && ctx._resolve_title_model_override;
  if (typeof override === "function") return override(ctx);
  const env_model = process.env.SESSIONDAE_TITLE_MODEL;
  if (typeof env_model === "string" && env_model.trim() !== "") {
    return { ok: true, model: env_model.trim() };
  }
  return { ok: true, model: TITLE_DEFAULT_MODEL };
}
