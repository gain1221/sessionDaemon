// web/server/services/standby-intents.mjs
//
// The intent executor (spec §4.13, plan m1-t6). Intent kinds: dispatch (idempotency key), cancel (direction),
// notify (outbox notice), approval execution (request number), deliver (request number), workspace cleanup.
//
// Intents are RECORDED by their entry points — commit/write gate (m1-t9), reconcile (m1-t10), approval
// execution (m1-t11), the API (m1-t13) — each in one batch with its companion event (dispatch_recorded,
// cancel_recorded, deliver_recorded, approval_executing, outbox_scheduled). This module only EXECUTES what
// those paths recorded; it never invents work, and it records only state transitions and outcomes.
//
// Execution discipline (§4.13):
//   * one intent at a time — serial by design, in-process overlap of one request's steps cannot happen;
//   * three phases per intent: plan UNDER the request lock (re-read the projection, mark executing — the
//     crash marker), the external call OUTSIDE the lock behind a hard timeout, then the outcome UNDER the
//     lock again, re-reading the request state first (需求已结束 → 不记会覆盖结局的事件, the undo rule);
//   * every batch key is deterministic per attempt, so a crash replay skips what was written and resumes
//     what was not — 派发先按键查、交付按编号补、取消/裁决按编号重发, all idempotent on form one's side;
//   * a failure demotes executing→pending; the fold counts the attempt and anchors the wall clock, and the
//     due-set (DueIntents) is a pure function of the projection — 重启后接着执行.
//
// Form one is depended on only through the injected five actions plus key lookup and supplementary delivery
// (起、查、取报告、裁决、取消 + 按键查询 + 补交付, §4.13): swapping executors later means swapping this
// module against the same interface, nothing else.
//
// This module carries the request's own intents (dispatch, cancel, notify, approval execution, deliver,
// cleanup). The work-item intents' plans — wi_prepare, wi_spawn, wi_input, wi_follow_up, gl_deliver — are the
// same executor's but live in standby-wi-intents.mjs, bound to it below.

import { ApprovalOptions, DispatchQuotaLeft, TraceRequest } from "./standby-machine.mjs";
import { TERMINAL } from "./standby-fold-helpers.mjs";
import { NewApprovalId, NewNoticeId, IsValidWakeId, NewFormOneRequestNumber } from "./standby-paths.mjs";
import { NextFormOneRequestSeq } from "./standby-state.mjs";
import { WriteBlob, ReadBlob, IsValidBlobHash } from "./standby-blobs.mjs";
import { CreateWiIntentPlans, WORK_ITEM_PREP_WALL_MS } from "./standby-wi-intents.mjs";
import { AssertOutsideRequestLock } from "./standby-locks.mjs";
import { RedactText } from "./standby-redact.mjs";
import { GITLAB_CALL_WORST_MS } from "./standby-gitlab.mjs";
import { IsWin32_ } from "./win32-gate.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";

export class IntentTimeoutError extends Error {}
export class IntentError extends Error {}
// The work-item wall, defined beside the plans that read it (standby-wi-intents.mjs); still this module's export.
export { WORK_ITEM_PREP_WALL_MS };

// 硬超时 (§4.13): a form-one in-process call 30s, the delivery push 5min (same as form one). A channel
// call runs the sender's whole path — WhoAmI, the marker pre-check's paginated notes read, then the post —
// each of those calls bounded by the gitlab client's own worst case (GITLAB_CALL_WORST_MS = 4 attempts ×
// 15s + 3 bounded 429 waits = 240s). The outer timeout must sit ABOVE that envelope: firing while the
// sender is still legitimately inside a call demotes the intent mid-flight, and the retry re-sends while
// the abandoned post may still land — the marker pre-check narrows the duplicate window, but only a
// timeout that respects the envelope keeps it rare. Five calls' worth (the typical send path plus one page
// of slack) is the budget; the executor blocks at most that long on a genuinely wedged send. The mirror
// fetch's 2min belongs to dispatch assembly (m1-t12), not here.
export const INTENT_TIMEOUTS = Object.freeze({
  form_one: 30_000, deliver: 300_000, channel: 5 * GITLAB_CALL_WORST_MS,
  // M2.2 (personal-assistant M2 §5): the mirror fetch + the clone (the fetch alone is bounded at 2min by the
  // dispatch service's own git timeouts; the clone of a large repo takes longer), a session spawn, an input write.
  wi_prepare: 600_000, wi_spawn: 30_000, wi_input: 10_000,
  // M2.3: a push of the branch plus a handful of GitLab calls, each bounded by the client's own worst case.
  gl_deliver: 600_000,
  // M4: a remote fetch of the branch (+ a fast-forward), then the message into the session.
  wi_follow_up: 900_000, // review fix: above the sync's own git timeouts (ls-remote + fetch, up to 300 s each) — never cut mid-sync
});

// 失败退避 (§4.13): after the 1st failed attempt wait 1min, then 5, then 15, capped at 30. The anchors are
// the fold's attempts/last_attempt_at — wall clock, never a status a reset could clear.
export const INTENT_BACKOFF_MS = Object.freeze([60_000, 300_000, 900_000, 1_800_000]);

export function IntentBackoffMs(attempts, backoff_ms = INTENT_BACKOFF_MS) {
  if (!Number.isInteger(attempts) || attempts < 1) return 0;
  return backoff_ms[Math.min(attempts, backoff_ms.length) - 1];
}

/**
 * The intents due at `now_ms`, in execution order: a crash's executing intent first (resume before new
 * work), then cancels (they stop work), then the rest, each group in record order. A pending intent is due
 * from its record time until it first fails; after that once its backoff elapsed. Pure in the projection —
 * the sweep (m1-t7) and the executor read the same list.
 *
 * With `cfg` passed, a pending DISPATCH intent is additionally held back while the day's dispatch quota or
 * the open-task slots are spent (§4.6 超出按时间重置的额度转 queued): the commit records it like any direct
 * dispatch, and the deferral is this one rule — the request sits queued until the UTC day rolls or a task
 * ends, with no second bookkeeping to drift. Resuming (executing) and cancel intents are never held by the
 * quota: a crash's in-flight dispatch resumes its own already-chosen slot, and cancels stop work.
 *
 * `hold` is the auto-update deferral (§4.14, read fresh every sweep — never latched): "countdown" holds the
 * kinds that would put form one to work (建任务、执行审批、交付), "drain" holds only dispatch (排空 = 暂停新的
 * 派发). A crash's executing intent of a held kind waits out the hold too — resuming a dispatch would call
 * Create just the same; nothing is lost, the fold keeps the executing marker and it runs first once the hold
 * lifts. Cancels and notices are never held: 倒计时里取消与通知照常.
 *
 * M2.2: starting a work item's session is new work too — held by the countdown and by the drain alike. M4
 * review fix: a follow-up (接着改) makes the item's session start a NEW round of model work — fresh spend, and
 * under a drain a round the update's restart would cut mid-flight — so it is held exactly like a spawn: by the
 * drain, and by the day's spend cap in DueIntents below. Held, never lost: the fold keeps the pending intent and
 * it runs first once the hold lifts (the item stays delivered meanwhile).
 */
// Exported: the service's 忙 key reads THIS set (one rule — the two lists were maintained by hand and drifted).
export const HOLD_KINDS = Object.freeze({ countdown: new Set(["dispatch", "exec_approval", "deliver", "wi_prepare", "wi_spawn", "gl_deliver", "wi_follow_up"]), drain: new Set(["dispatch", "wi_prepare", "wi_spawn", "wi_follow_up"]) });

/** M2.4: today's (UTC) work-item spend has reached the configured cap. No cap configured → never capped. */
export function WorkItemSpendCapped(p, cfg, now_ms) {
  const cap = cfg?.work_items?.cost_usd_per_day;
  if (typeof cap !== "number") return false;
  const today = new Date(now_ms).toISOString().slice(0, 10);
  return p.usage?.day === today && (p.usage.work_items_cost_usd ?? 0) >= cap;
}

export function DueIntents(p, now_ms, backoff_ms = INTENT_BACKOFF_MS, cfg = null, hold = null) {
  const held_kinds = hold == null ? null : HOLD_KINDS[hold] ?? null;
  const resuming = [];
  const cancels = [];
  const rest = [];
  const quota = cfg == null ? null : DispatchQuotaLeft(p, cfg, now_ms);
  for (const it of Object.values(p.intents ?? {})) {
    if (it.state === "executing") {
      if (held_kinds != null && held_kinds.has(it.kind)) continue;
      resuming.push(it);
      continue;
    }
    if (it.state !== "pending") continue;
    const attempts = it.attempts ?? 0;
    // Due anchors on the INCARNATION's first attempt: an intent that has not attempted yet — a fresh one, or a
    // re-recorded incarnation whose attempt counter carried (the fold's monotonic-batch-key rule) — is due at
    // its record time; a retrying one waits the backoff from its last demotion. Never keyed on attempts === 0:
    // a re-armed incarnation carries a non-zero count and must still run promptly, not sit out a stale backoff.
    const due_at = it.first_attempt_at == null ? Date.parse(it.at) : Date.parse(it.last_attempt_at ?? it.at) + IntentBackoffMs(attempts, backoff_ms);
    if (!(now_ms >= due_at)) continue;
    if (it.kind === "cancel") {
      cancels.push(it);
      continue;
    }
    if (held_kinds != null && held_kinds.has(it.kind)) continue;
    if (quota != null && it.kind === "dispatch" && (quota.dispatches_left <= 0 || quota.slots_left <= 0)) continue;
    // M2.4: a new work-item session waits while today's work-item spend is at its cap (design §5.2's fallback);
    // a delivery waits while GitLab rejects the owner's token (design §6.1) — the token's replacement lifts it.
    // M4 review fix: a follow-up is new model work on the item's session too (a delivered item reopens and runs
    // a fresh round) — the same cap holds it, so spend past the cap cannot be restarted through a follow-up.
    if ((it.kind === "wi_spawn" || it.kind === "wi_follow_up") && WorkItemSpendCapped(p, cfg, now_ms)) continue;
    if ((it.kind === "gl_deliver" || it.kind === "wi_follow_up") && p.egress?.token?.state === "rejected" && !TERMINAL(p.requests?.[it.request_id]?.state)) continue;
    rest.push(it);
  }
  const by_record = (a, b) => Date.parse(a.at) - Date.parse(b.at);
  return [...resuming.sort(by_record), ...cancels.sort(by_record), ...rest.sort(by_record)];
}

// ---- form one's answers, in one place (§4.8 answer table + the service's own refusals) ----------------------
//
// A Submit answer comes either from the service's pre-checks (status 400/404/409/503) or from the task
// itself (accepted false, no status — the driver refused). Every consumer maps through these classifiers;
// no inline string matching anywhere else.

export function MapSubmitAnswer(answer) {
  if (answer?.accepted === true) return "accepted";
  const status = answer?.status ?? null;
  const error = String(answer?.error ?? "");
  if (status === 503 || status === 500) return "retry";
  if (status === 400) return "rejected";
  if (status === 404) return "no_task";
  if (status === 409) {
    if (/is still pending/.test(error)) return "still_pending";
    if (/was never created/.test(error)) return "never_created";
    if (/not waiting_human/.test(error)) return "not_waiting";
    if (/^task is /.test(error)) return "task_ended";
  }
  if (status == null && answer?.accepted === false) return "refused";
  return "retry";
}

// Create answers by throwing (RequestError-shaped {status, message}): a 400 is a broken spec — the owner
// decides; everything else (503 stopping, a resolve hiccup, a timeout) is retryable.
export function MapCreateError(e) {
  return e?.status === 400 ? "rejected" : "retry";
}

// DeleteWorkspace answers by throwing too: 404 the task is gone (done); a 409 that keeps the workspace
// because the branch cannot be bundled is final (done — the workspace may hold the only copy of the
// result); any other 409 (task not ended yet, driver still running) is retryable.
export function MapDeleteError(e) {
  if (e?.status === 404) return "gone";
  if (e?.status === 409) return /cannot be bundled/.test(String(e?.message ?? e)) ? "kept" : "retry";
  return "retry";
}

// ---- shared event builders (one shape each, every producer the same) ----------------------------------------
//
// A notice's outbox row + its notify intent, in the CALLER's batch — the executor delivers it, and a wiring
// gap retries on the backoff, never drops (§4.12). Same shape the sweep's approval notice uses; the callers
// that need it outside an executor closure (approval execution, m1-t11) build it from here.
export function NoticeEvents({ new_notice_id, paths, now, request_id = null, kind, urgency, dedupe_key = null, body }) {
  const notice_id = new_notice_id();
  const body_hash = WriteBlob(paths, JSON.stringify(body));
  return [
    {
      type: "outbox_scheduled",
      notice_id,
      ...(request_id != null ? { request_id } : {}),
      kind,
      body_hash,
      urgency,
      ...(dedupe_key != null ? { dedupe_key } : {}),
      at: now(),
    },
    {
      type: "intent_recorded",
      intent_id: `notify:${notice_id}`,
      kind: "notify",
      ...(request_id != null ? { request_id } : {}),
      params: { notice_id },
      batch_key: `notice:${notice_id}`,
    },
    { type: "intent_state", intent_id: `notify:${notice_id}`, to: "pending" },
  ];
}

/**
 * A cancel round's three events, in the shape every stopper uses — the sweep's timeout path, the reconcile's
 * mapping (m1-t10) and an approval's end/revise choice (m1-t11): the intent carries the retrying, the record
 * carries the (number, direction) the executor re-sends verbatim. A round already recorded is the caller's
 * own decision to check (§4.4: one round at a time — the fold's intent supersession retires the old one).
 */
export function CancelRoundEvents({ p, r, task_id, direction, key, paths }) {
  const intent_id = `cancel:${key}`;
  const number = NewFormOneRequestNumber(paths.agent, NextFormOneRequestSeq(p));
  // The intent carries its OWN round snapshot — target task, direction, the number it submits under, the
  // dispatch key when known: a later round for ANOTHER task replaces r.cancel (per-task keying, review
  // P0#5) and the old intent must keep stopping ITS task from its own params, never the replacement's.
  return [
    {
      type: "intent_recorded",
      intent_id,
      kind: "cancel",
      request_id: r.request_id,
      params: {
        direction,
        ...(task_id != null ? { task_id } : {}),
        ...(r.current_task?.client_key != null ? { client_key: r.current_task.client_key } : {}),
        request_number: number,
      },
      batch_key: `cancel:${key}`,
    },
    {
      type: "cancel_recorded",
      request_id: r.request_id,
      intent_id,
      direction,
      ...(task_id != null ? { task_id } : {}),
      request_number: number,
    },
    { type: "intent_state", intent_id, to: "pending" },
  ];
}

/**
 * A deliver round's three events, in the reconcile's own batch (§4.7: 任务以 done 结束、交付偏好是 mr → 自动
 * 开 Draft MR): the record carries what form one needs — the request number (its dedupe key), the task, the
 * commit the gate judged, the repo — and pins the push address as a blob hash, never the address itself: a
 * push address can carry credentials, and the event log renders. The standby-side options (ci_skip, the
 * pipelines note, the target branch) ride the intent's params, decided once at record time — the execution is
 * then a pure function of the record, and a config edit between record and execute cannot re-target the push.
 * `repo_cfg` is the repo's entry in the agent's config at record time, or null when the repo was delisted
 * since the dispatch: the round still records (pinning an empty address), and the executor hands the owner
 * the deliver-failed approval — every request ends or reaches a human (完成标准 2).
 */
export function DeliverRoundEvents({ p, r, task_id, commit_sha, repo, repo_cfg, key, paths }) {
  const delivery = repo_cfg?.delivery ?? {};
  const address = typeof delivery.push_remote === "string" ? delivery.push_remote : "";
  const intent_id = `deliver:${key}`;
  const number = NewFormOneRequestNumber(paths.agent, NextFormOneRequestSeq(p));
  return [
    {
      type: "intent_recorded",
      intent_id,
      kind: "deliver",
      request_id: r.request_id,
      params: {
        mode: "mr",
        ci_skip: delivery.ci !== "run",
        mr_pipelines: delivery.mr_pipelines === true,
        ...(delivery.target_branch != null ? { target_branch: delivery.target_branch } : {}),
      },
      batch_key: `deliver:${key}`,
    },
    {
      type: "deliver_recorded",
      request_id: r.request_id,
      intent_id,
      request_number: number,
      task_id,
      commit_sha,
      repo,
      push_remote_hash: WriteBlob(paths, address),
    },
    { type: "intent_state", intent_id, to: "pending" },
  ];
}

const MR_TITLE_MAX = 255;
const MR_DESC_MAX = 2000;

/**
 * The MR title and description, both server-built: the title is the request's title with control characters
 * and runs of whitespace cleaned out and the request id appended; the description carries ONLY the request
 * and task ids and the origin link — no model-written text ever reaches the MR. A line starting with "/" is
 * escaped (a slash line is a GitLab command).
 */
export function BuildMrText({ request_id, task_id, title, origin_url = null }) {
  const clean = String(title ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ") // C0 + DEL + C1 out, newlines with them
    .replace(/\s+/g, " ")
    .trim();
  const suffix = ` (${request_id})`;
  let head = clean === "" ? "untitled request" : clean; // never "Draft:  (rq-…)"
  if (`Draft: ${head}${suffix}`.length > MR_TITLE_MAX) {
    const room = MR_TITLE_MAX - "Draft: ".length - suffix.length - 1; // one byte for the ellipsis
    head = `${clean.slice(0, Math.max(0, room))}…`;
  }
  const lines = [`需求: ${request_id}`, `任务: ${task_id}`];
  if (origin_url != null && String(origin_url) !== "") lines.push(`来源: ${origin_url}`);
  const mr_desc = lines
    .map((l) => (l.startsWith("/") ? `/${l}` : l))
    .join("\n")
    .slice(0, MR_DESC_MAX);
  return { mr_title: `Draft: ${head}${suffix}`, mr_desc };
}

// ---- the executor --------------------------------------------------------------------------------------------

// Both throwables ({status, message}) and form-one answers ({accepted, status?, error}) flow through here:
// a throwable's message wins, an answer's error text is its detail — never "[object Object]".
const Err_ = (e) => RedactText(String(e?.message ?? e?.error ?? e ?? "").trim() || "no detail").slice(0, 200);

// What a cancel says to form one — deterministic per direction, so a resumed intent re-sends the same
// (number, body) pair form one's request dedupe is built on. The reconciliation (m1-t10) rebuilds the same
// body from a request's cancel record when it checks form one's log against what this service sent.
export const CANCEL_REASON = Object.freeze({
  cancelled: "the requester withdrew the request",
  stalled: "the request went stale",
  held: "the request is held for the owner",
  redispatch: "the task is being replaced",
});

// The cancel answer kinds that mean the cancel is settled (the task is cancelled, gone, already ended, or
// already queued in form one). never_created (form one's crash window) and retry keep it pending.
const CANCEL_SETTLED = new Set(["accepted", "still_pending", "task_ended", "no_task", "not_waiting", "rejected", "refused"]);

/**
 * The executor over one agent's log + projection. `form_one` is the injected interface:
 *   Create(spec) → {task_id}                       — throws {status, message} on refusal
 *   FindByKey(client_key) → {task_id, status}|null — the idempotency-key lookup (m1-t14)
 *   Submit(task_id, req) → {id, accepted, status?, error?}
 *   Deliver(number, payload) → {pushed: true, mr_url?}|{pushed: false, reason} — throws only on transport.
 *     The payload is form one's own delivery request (expected_sha, address, mode, title, description,
 *     ci_skip, target_branch?): the executor composes it from the round's record + params, and the seam's
 *     translation (standby-loader) maps a 400/404 refusal onto {pushed: false} — a retryable 409/503 throws.
 *   DeleteWorkspace(task_id) → {task_id, bundle}
 * `channel` is {name, send(notice) → {external_ref}}; null until the channel module (M3) is wired — a
 * notice is never dropped on a wiring gap, it retries on the backoff.
 */
export function CreateIntentExecutor({
  locks,
  log,
  projection,
  form_one,
  channel = null,
  paths,
  now = () => new Date().toISOString(),
  new_approval_id = null,
  new_notice_id = null,
  timeouts = {},
  backoff_ms = INTENT_BACKOFF_MS,
  cfg = null, // passed through to DueIntents' dispatch quota gate (§4.6) — null keeps the due list ungated
  hold = null, // () => "countdown"|"drain"|null — the auto-update deferral (§4.14), read fresh on every pass
  work_items = null, // M2.2: the work-item service (standby-workitems.mjs) — null: wi_* intents drop, visibly
  egress = null, // M2.3: the GitLab egress (standby-gitlab-egress.mjs) — null: gl_deliver goes to the owner, visibly
  classify_egress_error = null, // M2.3: the egress's one error map (ClassifyEgressError)
  prep_wall_ms = WORK_ITEM_PREP_WALL_MS,
}) {
  const T = { ...INTENT_TIMEOUTS, ...timeouts };
  const mint_approval = new_approval_id ?? (() => NewApprovalId(new Date(now())));
  const mint_notice = new_notice_id ?? (() => NewNoticeId(new Date(now())));
  let busy = null; // {intent_id, kind, at, external} while one intent is being executed
  let sweep = null; // a running RunDue — callers coalesce onto it

  // Append + apply (review 811 #9): the ONE bridge is standby-commit-batch.mjs's CommitBatch — this
  // closure only binds this writer's log/projection. A replayed batch key appends nothing, applies nothing.
  const Commit_ = (batch, events) => CommitBatch(log, projection, batch, events);

  // Await a call with a hard timeout (§4.13 锁外调用). Never rejects — the outcome is a discriminated
  // result. When the timeout wins, the abandoned call's late settlement is unread; its effect, if any, is
  // found later through form one's own records (the key lookup, the request-number dedupe).
  function Timed_(label, ms, run) {
    let timer = null;
    const settle = (s) => {
      clearTimeout(timer);
      return s;
    };
    return Promise.race([
      Promise.resolve()
        .then(run)
        .then((value) => settle({ ok: true, value }), (error) => settle({ ok: false, error })),
      new Promise((res) => {
        timer = setTimeout(() => res({ ok: false, error: new IntentTimeoutError(`${label} exceeded ${ms}ms`) }), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  // A retryable failure: back to pending. The fold counts the attempt and anchors the wall clock; the sweep
  // picks the intent up again after the backoff. Optional companion events (outbox_failed, a delivery's ledger
  // writes) land in the same atomic batch as the demotion — ALWAYS an array, one shape (review): possibly
  // empty, never a bare event.
  function Demote_(it, n, reason, extra_events = []) {
    const events = [...extra_events];
    events.push({ type: "intent_state", intent_id: it.intent_id, to: "pending", reason: Err_(reason) });
    Commit_(`intent:${it.intent_id}:outcome:${n}`, events);
    return { intent_id: it.intent_id, outcome: "retry", reason: Err_(reason) };
  }

  // A terminal failure hands the owner the approval (§4.4's failure kinds). The request keeps its state —
  // dispatch_failed leaves it dispatching, deliver_failed leaves it delivering — and the human decides. An
  // optional companion event (delivery_failed, which anchors the refusal on the request's delivery record)
  // lands in the same atomic batch.
  function OpenFailureApproval_(it, n, kind, error, intent_reason, extra_event = null) {
    const approval_id = mint_approval();
    Commit_(`intent:${it.intent_id}:outcome:${n}`, [
      ...(extra_event != null ? [extra_event] : []),
      {
        type: "approval_opened",
        approval_id,
        kind,
        ...(it.request_id != null ? { request_id: it.request_id } : {}),
        binding: { request_id: it.request_id, error: Err_(error) },
        options: ApprovalOptions(kind).map((c) => ({ choice: c })),
      },
      { type: "intent_state", intent_id: it.intent_id, to: "done", reason: intent_reason },
    ]);
    return { intent_id: it.intent_id, outcome: "approval", approval_id };
  }

  // ---- dispatch ---------------------------------------------------------------------------------------------

  function PlanDispatch_(it, n) {
    const p = projection.Get();
    const r = p.requests[it.request_id];
    if (r == null) return { drop: "request missing" };
    // A cancel already recorded, the request held, or the request ended: the dispatch is off. A task built
    // mid-flight is NOT adopted here (the undo rule, §4.13) — the cancel intent finds it by client key, and
    // with no cancel intent the orphan sweep (m1-t10) cancels it.
    if (TERMINAL(r.state) || r.state === "cancelling" || r.state === "held") return { drop: `request ${r.state}` };
    // The mapping may have seen form one run the task before this intent could record it (a crash window):
    // adopt through the key lookup — a second task is exactly what the key exists to prevent. A `new` hit
    // is the OTHER crash window (task.json written, the running transition not appended): it falls through
    // to Create, whose key branch rebuilds and schedules the draft (long-task-service) — adopted as
    // "dispatched" it would sit there never running for the whole stuck wall.
    const adopted = r.state === "dispatched" && r.current_task?.task_id == null;
    if (!adopted && r.state !== "queued" && r.state !== "dispatching") return { drop: `request ${r.state}` };
    if (r.current_task == null) return { drop: "no dispatch record" };
    if (r.current_task.task_id != null) return { drop: "task already dispatched" };
    const spec = it.params?.spec ?? null;
    if (spec?.client_key !== r.current_task.client_key) return { drop: "client key mismatch" };
    const wake_id = it.params?.wake_id ?? null;
    if (!IsValidWakeId(wake_id)) return { drop: "no wake id" };
    const events = [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "dispatch" }];
    if (r.state === "queued") {
      events.push({ type: "request_state", request_id: it.request_id, from: "queued", to: "dispatching", reason: "dispatch started" });
    }
    Commit_(`intent:${it.intent_id}:exec:${n}`, events);
    const client_key = r.current_task.client_key;
    return {
      label: "form_one dispatch",
      timeout_ms: T.form_one,
      run: async () => {
        // M8 review fix: never on a Windows node — and FIRST, before the idempotency key lookup (review 810,
        // round 3 #18: with a task recorded before — an older intent on a data dir migrated from Linux, a
        // retried dispatch_failed approval — FindByKey adopted it and returned its task_id, and the request sat
        // dispatched on a node that cannot run the task, exactly the white-out the comment describes; a Windows
        // node refuses the recorded dispatch exactly like form one's 400, and the owner gets the dispatch_failed
        // approval with the reason).
        if (IsWin32_()) {
          const refused = new Error("a long task does not run on this node (Windows): use a plan instead");
          refused.status = 400;
          throw refused;
        }
        // Idempotency first (§4.13 派发幂等键): a crash between Create and the outcome is found here, so
        // the task is never built twice. A `new` hit is the draft that never ran — it must NOT be adopted
        // as dispatched (the request would white out dispatch_prep_stuck waiting on a task no one runs):
        // it falls through to Create, whose key branch rebuilds and schedules it, and returns the same id.
        const found = await form_one.FindByKey(client_key);
        if (found?.task_id != null && found.status !== "new") return { task_id: found.task_id };
        if (adopted && found?.status !== "new") return { not_found: true };
        // The spec carries the requirement as its blob hash (§4.7, m1-t12's assembly): the text form one
        // receives is unwrapped HERE, at the last step before the build — the assembled bytes never ride
        // inside events. An unreadable blob retries (MapCreateError's "retry" — a transient read may come
        // back); the stuck wall (§4.8's 503 row) hands the owner the dispatch_failed approval at the hour
        // if it never does.
        const req = ReadBlob(paths, spec.requirement);
        if (req == null || req.truncated) {
          throw new IntentError(`requirement blob ${spec.requirement} unreadable`);
        }
        return { task_id: (await form_one.Create({ ...spec, requirement: req.text })).task_id };
      },
      record: (res) => RecordDispatch_(it, n, res, wake_id),
    };
  }

  function RecordDispatch_(it, n, res, wake_id) {
    const r = projection.Get().requests[it.request_id];
    if (!res.ok) {
      const kind = res.error instanceof IntentTimeoutError ? "timeout" : MapCreateError(res.error);
      if (kind === "rejected") {
        return OpenFailureApproval_(it, n, "dispatch_failed", res.error, "the task was refused; the owner decides");
      }
      return Demote_(it, n, `dispatch ${kind}: ${Err_(res.error)}`);
    }
    if (res.value?.not_found) return Demote_(it, n, "the mapping saw a task the key lookup cannot find");
    // Re-read under the lock (§4.13 回来进锁重查需求状态再记结局): task_dispatched moves the request to
    // dispatched unconditionally in the fold — recording it on an ending request would clobber the ending.
    // The task is left unadopted for the cancel intent / orphan sweep instead.
    if (r == null || TERMINAL(r.state) || r.state === "cancelling" || r.state === "held") {
      Commit_(`intent:${it.intent_id}:outcome:${n}`, [
        { type: "intent_state", intent_id: it.intent_id, to: "done", reason: `request ${r?.state ?? "missing"} ended while the task was built; not adopted` },
      ]);
      return { intent_id: it.intent_id, outcome: "done", adopted: false };
    }
    const task_id = res.value?.task_id;
    if (typeof task_id !== "string" || task_id === "") return Demote_(it, n, "form one returned no task id");
    Commit_(`intent:${it.intent_id}:outcome:${n}`, [
      { type: "task_dispatched", request_id: it.request_id, task_id, wake_id },
      // The dispatch confirmation (m3-t4, §4.9): a digest-grade notice, keyed once per task — the task id
      // never repeats, so neither does the confirmation. Lands in the same atomic batch as the dispatch
      // itself: a crash between task_dispatched and the notice row would otherwise strand a dispatched
      // request with no confirmation ever.
      ...NoticeEvents({
        new_notice_id: mint_notice,
        paths,
        now,
        request_id: it.request_id,
        kind: "dispatched",
        urgency: "digest",
        dedupe_key: `dispatch:${task_id}`,
        body: { act: "dispatched", request_id: it.request_id, task_id, title: r.title },
      }),
      { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "task built" },
    ]);
    return { intent_id: it.intent_id, outcome: "done", task_id };
  }

  // ---- cancel -----------------------------------------------------------------------------------------------

  function PlanCancel_(it, n) {
    const p = projection.Get();
    const r = p.requests[it.request_id];
    if (r == null) return { drop: "request missing" };
    const c = r.cancel;
    if (c == null) return { drop: "no cancel record" };
    const own = c.intent_id === it.intent_id;
    const params = it.params ?? {};
    if (!own) {
      // Per-task keying (review P0#5): a newer round for the SAME task retires this intent; one for a
      // DIFFERENT task (a redispatch's) does not — this intent still owns stopping ITS task. A pre-task
      // round (params.task_id missing) that was replaced can only have been adopted and settled by the
      // redispatch flow that replaced it — drop it too. A pre-upgrade intent (no request_number in its
      // params) whose round record is gone has no number to submit under — dropped rather than guessed:
      // the orphan scan still stops the task.
      const newer = c.task_id ?? r.current_task?.task_id ?? null;
      const mine = params.task_id ?? null;
      if (mine == null || newer == null || newer === mine) return { drop: "superseded by a later cancel" };
      if (params.request_number == null) return { drop: "superseded by a pre-upgrade round" };
    }
    // The task, if any: the intent's own snapshot, then the cancel record's own id (its own round), then
    // the current task's, else by client key — the task may have been built by a dispatch that could not
    // adopt it (撤回与派发并发, timing 2). A request that already ended is no bar: its task may still be
    // running, and stopping it is exactly this intent.
    const direct = params.task_id ?? (own ? c.task_id : null) ?? r.current_task?.task_id ?? null;
    const client_key = params.client_key ?? (own ? r.current_task?.client_key : null) ?? null;
    if (direct == null && client_key == null) return { settle: "no task to cancel" };
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "cancel" }]);
    const body = {
      id: params.request_number ?? c.request_number,
      type: "cancel",
      by: "coordinator",
      reason: CANCEL_REASON[params.direction ?? c.direction] ?? "the request is being cancelled",
    };
    return {
      label: "form_one cancel",
      timeout_ms: T.form_one,
      run: async () => {
        const task_id = direct ?? (await form_one.FindByKey(client_key))?.task_id ?? null;
        if (task_id == null) return { no_task: true };
        return { answer: await form_one.Submit(task_id, body), task_id };
      },
      record: (res) => RecordCancel_(it, n, res),
    };
  }

  // 409「never created」(§4.8's answer table): form one's "new" is the crash window between task.json and
  // the create event — the record exists, nothing will ever drive it, so the cancel is DONE. The request
  // takes its round's own landing or it sits in cancelling forever; the task is marked cancelled-by-key so
  // the orphan scan (m1-t10) never picks it up again. A cancelled/stalled round ends the request there; a
  // redispatch round hands it back for the revised re-dispatch; a held round was never its way out.
  function SettleVacuousCancel_(it, n, { why, task_id, mark_orphan }) {
    const r = projection.Get().requests[it.request_id];
    // The settle writes THIS round's own facts (params), never the request's current round — by the time
    // a vacuous settle runs, a newer round may have replaced r.cancel (per-task keying), and a settle
    // stamped with the replacement's number/key would mislabel another task's inbox.
    const own = r?.cancel != null && r.cancel.intent_id === it.intent_id;
    const params = it.params ?? {};
    const direction = params.direction ?? (own && r.cancel != null ? r.cancel.direction : null) ?? "cancelled";
    const events = [{ type: "intent_state", intent_id: it.intent_id, to: "done", reason: `${why} (${task_id ?? "no task"})` }];
    const client_key = params.client_key ?? (own ? r?.current_task?.client_key : null) ?? null;
    if (mark_orphan === true && task_id != null && client_key != null) {
      // Marked cancelled-by-key: the orphan scan (m1-t10) never picks this task up again.
      events.push({ type: "orphan_cancelled", task_id, client_key, reason: `${why}; the cancel is done`, request_number: params.request_number ?? (own && r.cancel != null ? r.cancel.request_number : null) ?? null });
    }
    if (r != null && !TERMINAL(r.state) && (direction === "cancelled" || direction === "stalled" || direction === "redispatch")) {
      events.push({ type: "request_state", request_id: it.request_id, to: direction === "redispatch" ? "received" : direction, reason: `${why}: ${direction}` });
    }
    Commit_(`intent:${it.intent_id}:outcome:${n}`, events);
    return { intent_id: it.intent_id, outcome: "done" };
  }

  function RecordCancel_(it, n, res) {
    if (!res.ok) {
      const kind = res.error instanceof IntentTimeoutError ? "timeout" : "transport";
      return Demote_(it, n, `cancel ${kind}: ${Err_(res.error)}`);
    }
    // No task record at all: while a dispatch round may still build the task (the undo rule), the round
    // settles and the request does NOT — the resend fallback re-arms this round until form one can answer it.
    // With no dispatch round in flight nothing can ever build it: waiting is a spin that never ends, so the
    // round takes its own direction and ends the request (fix round c1 P1: cancel 空转不前进).
    if (res.value?.no_task) {
      const p = projection.Get();
      const dispatching = Object.values(p.intents).some((x) =>
        x.kind === "dispatch" && x.request_id === it.request_id && (x.state === "pending" || x.state === "executing"));
      if (dispatching) {
        Commit_(`intent:${it.intent_id}:outcome:${n}`, [
          { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "no task to cancel" },
        ]);
        return { intent_id: it.intent_id, outcome: "done" };
      }
      return SettleVacuousCancel_(it, n, { why: "cancel found no task", task_id: it.params?.task_id ?? null, mark_orphan: false });
    }
    const mapped = MapSubmitAnswer(res.value?.answer);
    // 409「never created」(§4.8's answer table): the task never ran — done, marked by key, landed.
    if (mapped === "never_created") {
      const r = projection.Get().requests[it.request_id];
      return SettleVacuousCancel_(it, n, {
        why: "cancel never_created",
        task_id: res.value?.task_id ?? it.params?.task_id ?? r?.cancel?.task_id ?? r?.current_task?.task_id ?? null,
        mark_orphan: true,
      });
    }
    if (!CANCEL_SETTLED.has(mapped)) return Demote_(it, n, `cancel ${mapped}: ${Err_(res.value?.answer)}`);
    Commit_(`intent:${it.intent_id}:outcome:${n}`, [
      { type: "intent_state", intent_id: it.intent_id, to: "done", reason: `cancel ${mapped} (${res.value?.task_id ?? "no task"})`, answer: mapped },
    ]);
    return { intent_id: it.intent_id, outcome: "done", answer: mapped };
  }

  // ---- notify -----------------------------------------------------------------------------------------------

  function PlanNotify_(it, n) {
    const p = projection.Get();
    const notice_id = it.params?.notice_id ?? null;
    const notice = notice_id != null ? p.outbox[notice_id] : null;
    if (notice == null) return { drop: "notice missing" };
    if (notice.delivered) return { settle: "already delivered" };
    if (channel != null && typeof channel.send === "function") {
      const body = ReadBlob(paths, notice.body_hash);
      if (body == null || body.truncated) return { drop: "notice body unreadable" };
      Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "notify" }]);
      return {
        label: "channel send",
        timeout_ms: T.channel,
        // The body hash and the urgency ride along (m3-t4): the renderer signs each section's short hash
        // from the recorded body hash (never a re-hash of a re-read), and the merge/defer decision needs
        // the urgency. The body itself stays the recorded JSON string.
        run: () => channel.send({ notice_id, kind: notice.kind, request_id: notice.request_id, body: body.text, body_hash: notice.body_hash, urgency: notice.urgency ?? "digest" }),
        record: (res) => RecordNotify_(it, n, notice_id, res),
      };
    }
    // No channel wired yet: the marker first (the demotion below is what counts the attempt), then a failed
    // call — the notice retries on the backoff; it is never dropped on a wiring gap.
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "notify" }]);
    return {
      label: "channel send",
      timeout_ms: T.channel,
      run: async () => { throw new IntentError("no channel wired"); },
      record: (res) => RecordNotify_(it, n, notice_id, res),
    };
  }

  function RecordNotify_(it, n, notice_id, res) {
    const channel_name = channel?.name ?? "unset";
    if (res.ok) {
      // A digest still inside its merge window (m3-t4, §4.9): a NEUTRAL answer, not a failure — demote
      // without an outbox_failed row, the wall-clock backoff re-checks, nothing to report yet.
      if (res.value?.deferred === true) {
        return Demote_(it, n, "digest waits for its merge window");
      }
      const external_ref = typeof res.value?.external_ref === "string" && res.value.external_ref !== "" ? res.value.external_ref : null;
      const text_hash = typeof res.value?.text_hash === "string" && res.value.text_hash !== "" ? res.value.text_hash : null;
      Commit_(`intent:${it.intent_id}:outcome:${n}`, [
        {
          type: "outbox_delivered",
          notice_id,
          channel: channel_name,
          ...(external_ref != null ? { external_ref } : {}), // Opt fields are absent, never null
          // What the sender POSTED, byte for byte — the comment-command verifier (§4.9) compares the
          // notice's CURRENT text against this. Absent = unverifiable, the fold keeps null.
          ...(text_hash != null ? { text_hash } : {}),
          at: now(),
        },
        { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "notice sent" },
      ]);
      return { intent_id: it.intent_id, outcome: "done" };
    }
    return Demote_(it, n, `send failed: ${Err_(res.error)}`, [{
      type: "outbox_failed",
      notice_id,
      channel: channel_name,
      error: Err_(res.error),
      attempt: n,
    }]);
  }

  // ---- approval execution -----------------------------------------------------------------------------------

  function PlanExecApproval_(it, n) {
    const p = projection.Get();
    const approval_id = it.params?.approval_id ?? null;
    const a = approval_id != null ? p.approvals[approval_id] : null;
    if (a == null) return { drop: "approval missing" };
    if (a.status !== "executing") return { drop: `approval ${a.status}` };
    const task_id = it.params?.task_id ?? null;
    if (task_id == null) return { drop: "no task id" };
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "approval" }]);
    // The body recorded at approval_executing time (m1-t11), without its id — the number is the id, and the
    // (number, body) pair is what form one dedupes on. The id spreads last: the number always wins.
    const body = { ...(a.request_body ?? {}), id: a.request_number };
    return {
      label: "form_one approval submit",
      timeout_ms: T.form_one,
      // The not-waiting answer settles only against form one's own log (§4.8 step 5): the trace runs in
      // this lock-free phase — a form-one read never happens under the request lock.
      run: async () => {
        const answer = await form_one.Submit(task_id, body);
        if (MapSubmitAnswer(answer) === "not_waiting" && typeof form_one.Events === "function") {
          let events = null;
          try {
            events = await form_one.Events(task_id);
          } catch {
            events = null; // unreadable now: the stale verdict below is the conservative one; the next
          }                 // reconciliation's foreign check re-derives from a fresh read
          if (events != null) return { answer, trace: TraceRequest(events, a.request_number, a.request_body ?? {}) };
        }
        return { answer };
      },
      record: (res) => RecordExecApproval_(it, n, approval_id, res, task_id),
    };
  }

  function RecordExecApproval_(it, n, approval_id, res, task_id) {
    const finish = (events, outcome) => {
      Commit_(`intent:${it.intent_id}:outcome:${n}`, [
        ...events,
        { type: "intent_state", intent_id: it.intent_id, to: "done", reason: `approval ${outcome}` },
      ]);
      return { intent_id: it.intent_id, outcome };
    };
    // A stale verdict is a decision the owner must hear about, not just a status flip (§4.8: 审批标为过时并
    // 通知人) — the notice rides the SAME atomic batch as the stale mark. The outbox row (dedupe key) is the
    // once-marker, same as every other approval notice.
    const stale_with_notice = (reason) => finish([
      { type: "approval_stale", approval_id, reason },
      ...NoticeEvents({
        new_notice_id: mint_notice,
        paths,
        now,
        request_id: it.request_id,
        kind: "approval",
        urgency: "immediate",
        dedupe_key: `approval-stale:${approval_id}`,
        body: { act: "approval_stale", approval_id, reason, request_id: it.request_id },
      }),
    ], "stale");
    if (!res.ok) {
      const kind = res.error instanceof IntentTimeoutError ? "timeout" : "transport";
      return Demote_(it, n, `approval submit ${kind}: ${Err_(res.error)}`);
    }
    const answer = res.value?.answer ?? res.value;
    const trace = res.value?.trace ?? null;
    const detail = { status: answer?.status ?? null, error: answer?.error ?? null };
    switch (MapSubmitAnswer(answer)) {
      case "accepted":
        return finish([{ type: "approval_executed", approval_id, result: "accepted" }], "accepted");
      case "still_pending":
        // Already queued in form one under this number: the ruling is in its hands; the outcome shows up in
        // reconciliation. Recording "pending" is the honest verdict — no handle to wait on exists.
        return finish([{ type: "approval_executed", approval_id, result: "pending", detail: { note: "already queued in form one" } }], "pending");
      case "task_ended":
        // The approval says what happened to the task (§4.8: 审批标为「任务已结束」); where the REQUEST goes is
        // §4.4's mapping, which the next reconciliation applies from form one's own terminal record.
        return finish([{ type: "approval_executed", approval_id, result: "task_gone", detail: { note: "the task already ended", ...detail } }], "task_gone");
      case "no_task": {
        // 404: the task this approval was bound to is gone — a dispatch-level failure the owner decides on
        // (§4.8's answer table). The intent itself is done: this approval will not be re-sent.
        const approval_id2 = mint_approval();
        return finish([
          { type: "approval_executed", approval_id, result: "task_gone", detail: { note: "form one has no such task", ...detail } },
          {
            type: "approval_opened",
            approval_id: approval_id2,
            kind: "dispatch_failed",
            ...(it.request_id != null ? { request_id: it.request_id } : {}),
            binding: { request_id: it.request_id, task_id: task_id ?? null, error: Err_(answer) },
            options: ApprovalOptions("dispatch_failed").map((c) => ({ choice: c })),
          },
        ], "task_gone");
      }
      case "not_waiting": {
        // The task left waiting_human without our ack — the §4.8 answer table's step-5 check: if form one
        // recorded exactly our request, the ruling WAS taken (a lost ack — a race with the timeout path, a
        // crash between submit and answer) and is 补记 as executed; otherwise the approval is stale, and the
        // request-level foreign detection (m1-t10) flags the transition on the next reconciliation.
        if (trace?.matched === true) {
          return finish([{ type: "approval_executed", approval_id, result: "accepted", detail: { note: "already recorded in form one (lost ack)" } }], "accepted");
        }
        return stale_with_notice(Err_(answer));
      }
      case "rejected":
        return stale_with_notice(Err_(answer));
      case "refused":
        return finish([{ type: "approval_executed", approval_id, result: "rejected", detail }], "rejected");
      default: // never_created (form one's crash window) and retry: back off
        return Demote_(it, n, `approval submit ${MapSubmitAnswer(answer)}: ${Err_(answer)}`);
    }
  }

  // ---- deliver ----------------------------------------------------------------------------------------------

  function PlanDeliver_(it, n) {
    const p = projection.Get();
    const r = p.requests[it.request_id];
    if (r == null) return { drop: "request missing" };
    const d = r.delivery;
    if (d == null) return { drop: "no delivery record" };
    if (d.done) return { settle: "already delivered" };
    if (r.state !== "delivering") return { drop: `request ${r.state}` };
    const mode = it.params?.mode === "local" ? "local" : "mr";
    const mr_pipelines = it.params?.mr_pipelines === true;
    // The push target is the record's own pin (§4.7), never re-read from the config: the address was decided
    // once, in the same batch as the delivering move, and what the record pinned is what gets pushed. An
    // empty or unreadable pin — a repo delisted between dispatch and done — is a refusal before the call:
    // a form-one request without an address is a 400 the backoff would pointlessly retry (§4.8 交付失败).
    const pinned = IsValidBlobHash(d.push_remote_hash ?? "") ? ReadBlob(paths, d.push_remote_hash) : null;
    const address = pinned?.text ?? "";
    if (address === "") {
      return OpenFailureApproval_(
        it,
        n,
        "deliver_failed",
        "no push address: the repo is not in this agent's config",
        "delivery refused; the owner decides",
        { type: "delivery_failed", request_id: it.request_id, task_id: d.task_id, error: "no push address: the repo is not in this agent's config" },
      );
    }
    const { mr_title, mr_desc } = BuildMrText({
      request_id: it.request_id,
      task_id: d.task_id,
      title: r.title,
      origin_url: r.origin?.url ?? null,
    });
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "deliver" }]);
    const target_branch = typeof it.params?.target_branch === "string" ? it.params.target_branch : null;
    const payload = {
      request_number: d.request_number,
      task_id: d.task_id,
      expected_sha: d.commit_sha,
      address,
      ...(target_branch != null ? { target_branch } : {}),
      mode: "mr",
      title: mr_title,
      // A git push option cannot carry a newline, and GitLab executes description lines that start with a
      // command (§4.7): one line, whatever the builder produced.
      description: String(mr_desc).split(/\r?\n/).join(" "),
      ci_skip: it.params?.ci_skip === true,
    };
    return {
      label: "form_one deliver",
      timeout_ms: T.deliver,
      run: () => form_one.Deliver(d.request_number, payload),
      record: (res) => RecordDeliver_(it, n, res, { mode, mr_pipelines }),
    };
  }

  function RecordDeliver_(it, n, res, { mode, mr_pipelines }) {
    const p = projection.Get();
    const r = p.requests[it.request_id];
    const d = r?.delivery;
    if (!res.ok) {
      const kind = res.error instanceof IntentTimeoutError ? "timeout" : "transport";
      return Demote_(it, n, `deliver ${kind}: ${Err_(res.error)}`);
    }
    const v = res.value ?? {};
    if (v.pushed === false) {
      // A terminal refusal — the commit moved under us, the task cannot deliver: the owner decides (§4.7
      // 交付失败). The refusal is anchored on the request's delivery record, and the request stays delivering.
      const reason = Err_(v.reason ?? "refused");
      return OpenFailureApproval_(
        it,
        n,
        "deliver_failed",
        v.reason ?? "refused",
        "delivery refused; the owner decides",
        { type: "delivery_failed", request_id: it.request_id, task_id: d.task_id, error: reason },
      );
    }
    if (v.pushed !== true) return Demote_(it, n, "form one returned no push verdict");
    // Re-read under the lock: a withdraw during the push wins. delivered moves the request to done
    // unconditionally in the fold, so it is never recorded on an ending request — the pushed MR is then an
    // artifact the owner closes, and reconcile keeps the request on its cancel course.
    if (r == null || d == null || r.state !== "delivering") {
      Commit_(`intent:${it.intent_id}:outcome:${n}`, [
        { type: "intent_state", intent_id: it.intent_id, to: "done", reason: `request ${r?.state ?? "missing"} while the push ran; delivery not recorded` },
      ]);
      return { intent_id: it.intent_id, outcome: "done", recorded: false };
    }
    const mr_url = typeof v.mr_url === "string" && v.mr_url !== "" ? v.mr_url : null;
    // The delivery notice (§4.7: 需求 done 并发交付通知): a server-built body — the MR link and, only for
    // repos whose config says MRs run pipelines, the CI note. The notice blob, its outbox row and the notify
    // intent land in the same atomic batch as the delivery itself.
    const notice_id = mint_notice();
    const body_hash = WriteBlob(paths, JSON.stringify({ kind: "delivered", request_id: it.request_id, task_id: d.task_id, mr_url, mr_pipelines }));
    Commit_(`intent:${it.intent_id}:outcome:${n}`, [
      { type: "delivered", request_id: it.request_id, ...(mr_url != null ? { mr_url } : {}), mode, task_id: d.task_id }, // Opt fields are absent, never null
      {
        type: "outbox_scheduled",
        notice_id,
        ...(it.request_id != null ? { request_id: it.request_id } : {}),
        kind: "delivered",
        body_hash,
        urgency: "immediate",
        at: now(),
      },
      { type: "intent_recorded", intent_id: `notify:${notice_id}`, kind: "notify", ...(it.request_id != null ? { request_id: it.request_id } : {}), params: { notice_id }, batch_key: `notice:${notice_id}` },
      { type: "intent_state", intent_id: `notify:${notice_id}`, to: "pending" },
      { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "delivered" },
    ]);
    return { intent_id: it.intent_id, outcome: "done", mr_url, notice_id };
  }

  // ---- workspace cleanup ------------------------------------------------------------------------------------

  function PlanCleanup_(it, n) {
    const task_id = it.params?.task_id ?? null;
    if (task_id == null) return { drop: "no task id" };
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "cleanup" }]);
    return {
      label: "form_one workspace cleanup",
      timeout_ms: T.form_one,
      run: () => form_one.DeleteWorkspace(task_id),
      record: (res) => RecordCleanup_(it, n, res),
    };
  }

  function RecordCleanup_(it, n, res) {
    const finish = (reason) => {
      Commit_(`intent:${it.intent_id}:outcome:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(reason) }]);
      return { intent_id: it.intent_id, outcome: "done" };
    };
    if (res.ok) return finish("workspace deleted");
    const kind = res.error instanceof IntentTimeoutError ? "timeout" : MapDeleteError(res.error);
    if (kind === "gone") return finish("no workspace to delete");
    if (kind === "kept") return finish(`workspace kept: ${Err_(res.error)}`);
    return Demote_(it, n, `cleanup ${kind}: ${Err_(res.error)}`);
  }

  // ---- work items --------------------------------------------------------------------------------------------
  //
  // The work-item plans (wi_prepare / wi_spawn / wi_input / wi_follow_up / gl_deliver) live in
  // standby-wi-intents.mjs; bound here to this executor's parts — the same closures they were when they were
  // written inline, the same three phases, the same PLANS entry.

  const { wi_prepare: PlanWiPrepare_, wi_spawn: PlanWiSpawn_, wi_input: PlanWiInput_, wi_follow_up: PlanWiFollowUp_, gl_deliver: PlanGlDeliver_ } = CreateWiIntentPlans({
    projection,
    paths,
    now,
    timeouts: T,
    mint_approval,
    mint_notice,
    work_items,
    egress,
    classify_egress_error,
    prep_wall_ms,
    commit: Commit_,
    demote: Demote_,
    err_text: Err_,
    notice_events: NoticeEvents,
  });

  // ---- the driver --------------------------------------------------------------------------------------------

  const PLANS = { dispatch: PlanDispatch_, cancel: PlanCancel_, notify: PlanNotify_, exec_approval: PlanExecApproval_, deliver: PlanDeliver_, cleanup: PlanCleanup_, wi_prepare: PlanWiPrepare_, wi_spawn: PlanWiSpawn_, wi_input: PlanWiInput_, gl_deliver: PlanGlDeliver_, wi_follow_up: PlanWiFollowUp_ };

  /**
   * Execute one intent through its three phases. The return carries {intent_id, outcome} where outcome is
   * done | dropped | retry | approval | busy | missing, plus what the phase recorded. Internal errors (a
   * fold fault, a log fault) propagate — they are system faults, not intent outcomes.
   */
  async function RunOne(intent_id) {
    if (busy != null) return { intent_id, outcome: "busy" };
    const it = projection.Get().intents[intent_id];
    if (it == null) return { intent_id, outcome: "missing" };
    if (it.state !== "pending" && it.state !== "executing") return { intent_id, outcome: it.state };
    const n = (it.attempts ?? 0) + 1;
    const key = it.request_id ?? `intent:${intent_id}`;
    busy = { intent_id, kind: it.kind, at: now(), external: false };
    try {
      // Phase 1 — plan under the lock: re-read the projection, mark executing (the crash marker), decide.
      const plan = await locks.WithRequest(key, () => PLANS[it.kind]?.(it, n) ?? { drop: `unknown intent kind ${it.kind}` });
      if (plan.drop != null) {
        Commit_(`intent:${intent_id}:drop:${n}`, [{ type: "intent_state", intent_id, to: "dropped", reason: Err_(plan.drop) }]);
        return { intent_id, outcome: "dropped", reason: Err_(plan.drop) };
      }
      if (plan.settle != null) {
        Commit_(`intent:${intent_id}:done:${n}`, [{ type: "intent_state", intent_id, to: "done", reason: Err_(plan.settle) }]);
        return { intent_id, outcome: "done", reason: Err_(plan.settle) };
      }
      // A plan that refused before any call and opened the owner's approval settled itself (the deliver
      // intent's empty pin): no external call, no record phase — the outcome is already final.
      if (plan.outcome === "approval") return plan;
      // Phase 2 — the external call, outside the lock, behind a hard timeout. `external` marks the window:
      // the service's 忙 key (§4.14) is true only for work intents awaiting a call like this — never for the
      // in-lock phases around it, never for a cancel or a notice.
      busy = { ...busy, external: true };
      AssertOutsideRequestLock(plan.label);
      const res = await Timed_(plan.label, plan.timeout_ms, plan.run);
      busy = { ...busy, external: false };
      // Phase 3 — the outcome under the lock, re-reading the request state first.
      return await locks.WithRequest(key, () => plan.record(res));
    } finally {
      busy = null;
    }
  }

  /**
   * Execute every due intent, one at a time, until none is due. Concurrent callers coalesce onto the
   * running pass. The return is the per-intent outcome list, in execution order.
   *
   * The loop never trusts "retry means it left the due set" as its ONLY exit: a due-set bug that leaves
   * the same intent due (a key collision, a clock that will not move — the standalone review's P0 wedged
   * the whole event loop this way) must degrade to a busy pass and the next sweep, never to an unbroken
   * microtask chain that starves every macrotask in the process. Same-intent-twice-in-a-row is that trip:
   * legitimate retries always re-derive a LATER due_at (the backoff anchors at last_attempt_at), so a
   * second consecutive pick of the same intent at the same instant is a defect by definition — stop, let
   * the wall clock advance, let the rest of the process live.
   */
  function RunDue() {
    if (sweep != null) return sweep;
    const run = (async () => {
      const results = [];
      let last_intent = null;
      for (;;) {
        // The hold is read on every pass (§4.14 每次扫描重新判断): a countdown that started mid-sweep holds
        // the intents not yet picked up; a hold that lifted lets the very next pass take them. A hold reader
        // that throws is no hold at all — the deferral must never break execution.
        let held = null;
        try {
          held = hold == null ? null : hold();
        } catch {
          held = null;
        }
        const next = DueIntents(projection.Get(), Date.parse(now()), backoff_ms, cfg, held)[0];
        if (next == null || busy != null) break;
        if (next.intent_id === last_intent) break; // the trip: see the doc note above
        const out = await RunOne(next.intent_id);
        results.push(out);
        last_intent = next.intent_id;
        // Every outcome either settles the intent (done/dropped/approval leave the due set) or demotes it
        // (retry waits out the backoff); busy/missing stop the pass — the loop cannot spin.
        if (out.outcome === "busy" || out.outcome === "missing") break;
      }
      return results;
    })();
    sweep = run.finally(() => {
      sweep = null;
    });
    return sweep;
  }

  /**
   * The busy key: which intent is being executed right now, or null. A hard timeout always clears it. The
   * record carries `external` — true only while phase 2's call is awaited; the service's 忙 key (§4.14) reads
   * it to stay true for exactly the intents that are waiting on the outside world.
   */
  function Busy() {
    return busy == null ? null : { ...busy };
  }

  return { RunDue, RunOne, Busy };
}
