// web/server/services/standby-machine.mjs
//
// The request state machine (spec §4.4): the state table with its wall-clock fallbacks, the approval table, the
// form-one → request mapping, and the foreign-change rules — all PURE. This module decides WHAT; the sweep
// (m1-t7) turns the fallback tables into due acts, the reconciliation (m1-t10) turns form-one observations into
// events through the mapping, and the executors (m1-t6, m1-t11) act on the choices. Nothing here does I/O or
// writes an event.
//
// The wall-clock guarantee (§2.7): every state's fallback path, followed with no new information at all, ends in a
// terminal state or hands a human an approval — there is no path that only ever retries. All timings are
// wall-clock values from the standby config (never a status counter a reset could rewind, 本仓 Bug 修复原则 6).
//
// There is no "delivery" approval (取值 3): delivery is an automatic intent (m1-t6); only its FAILURE opens one.

import { APPROVAL_KINDS, TERMINAL_REQUEST_STATES } from "./standby-events.mjs";
import { DayOfUtc_, NextUtcMidnight_ } from "./standby-paths.mjs";

const TERMINAL = (s) => TERMINAL_REQUEST_STATES.has(s);
// Which form-one statuses mean a task that has not ended (§4.4). "unreadable" is treated as alive: a request that
// ended must keep trying to end its task, and a log that will not read is no proof it ended.
const TASK_ALIVE = new Set(["new", "running", "paused", "waiting_human"]);

// Deep equality for bindings, bodies and expect pins — missing counts as different.
export function Same_(a, b) {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Same_(a[k], b[k]));
}

// ---- the request state table (§4.4) -----------------------------------------------------------------------
//
// States describe the lifecycle only; "在等人" is not a state — it is whether the request has open approvals.
// `exits` documents each way out and where it lands (the coordinator, the executor or the mapping below);
// `fallbacks` is the deterministic path the sweep owns. The fallback clocks: "in_state" (since the state was
// entered), "idle" (since any action in the thread), "since_cancel" (since the cancel intent last sent).

export const REQUEST_TABLE = Object.freeze({
  received: Object.freeze({
    // A bare reply is an action (it resets the idle clock), not an exit; the three moves out are these.
    exits: Object.freeze({ clarify: "clarifying", decline: "declined", propose_dispatch: "queued" }),
    fallbacks: Object.freeze([
      Object.freeze({ clock: "idle", after: "received_idle_notify_ms", act: "notify_owner" }),
      Object.freeze({ clock: "in_state", after: "received_triage_ms", act: "open_approval:triage" }),
    ]),
  }),
  clarifying: Object.freeze({
    exits: Object.freeze({ answer: "received" }),
    fallbacks: Object.freeze([
      Object.freeze({ clock: "in_state", after: "clarifying_remind_ms", act: "remind_requester" }),
      Object.freeze({ clock: "in_state", after: "clarifying_stalled_ms", act: "state:stalled" }),
    ]),
  }),
  queued: Object.freeze({
    exits: Object.freeze({ quota_freed: "dispatching" }),
    fallbacks: Object.freeze([
      Object.freeze({ clock: "in_state", after: "queued_notify_ms", act: "notify_owner" }),
      Object.freeze({ clock: "in_state", after: "queued_escalate_ms", act: "open_approval:dispatch_failed" }),
    ]),
  }),
  dispatching: Object.freeze({
    // A rejection opens the dispatch-failed approval; the state itself waits for the human's choice.
    exits: Object.freeze({ task_built: "dispatched", task_rejected: "dispatching" }),
    fallbacks: Object.freeze([
      Object.freeze({ clock: "in_state", after: "dispatching_failed_ms", act: "open_approval:dispatch_failed" }),
    ]),
  }),
  dispatched: Object.freeze({
    exits: Object.freeze({
      task_ended_local: "done",
      task_ended_mr: "delivering",
      cancel_recorded: "cancelling",
      foreign_change: "held",
    }),
    fallbacks: Object.freeze([
      Object.freeze({ clock: "in_state", after: "dispatched_notify_ms", act: "notify_owner", when: "stale_or_driver_failing" }),
      Object.freeze({ clock: "in_state", after: "dispatched_stuck_ms", act: "open_approval:task_stuck", when: "stale_or_driver_failing" }),
    ]),
  }),
  delivering: Object.freeze({
    exits: Object.freeze({ delivered: "done", delivery_failed: "delivering" }),
    fallbacks: Object.freeze([
      // The executor rechecks form-one's delivery records before this approval opens (§4.4): only a recheck
      // that stays unclear hands the owner the failure — a clear one records the delivery instead.
      Object.freeze({ clock: "in_state", after: "delivering_recheck_ms", act: "open_approval:deliver_failed" }),
    ]),
  }),
  cancelling: Object.freeze({
    // The task ending moves the request to the direction the cancel intent recorded — one of four states.
    exits: Object.freeze({ task_ended: ["cancelled", "stalled", "held", "received"] }),
    fallbacks: Object.freeze([
      Object.freeze({ clock: "since_cancel", every: "cancelling_retry_ms", act: "resend_cancel" }),
      Object.freeze({ clock: "in_state", after: "cancelling_stuck_ms", act: "open_approval:cancel_failed" }),
    ]),
  }),
  held: Object.freeze({
    // Frozen: only the foreign-change approval leaves it — its own timeout (§4.4 approvals) is the way out.
    exits: Object.freeze({ owner_redispatch: "received", owner_end: "cancelled" }),
    fallbacks: Object.freeze([]),
  }),
});

// Terminal states: reopening is their only exit — the requester reopens their own request; one the owner
// declined or cancelled only the owner reopens (§4.4). Reopening is its own event kind (the fold's
// request_reopened); dispatch/followup/failure counts carry across it.
export const TERMINAL_EXIT = Object.freeze({ reopen: "received" });

/**
 * The fallback acts of one request state that are due now. `clocks` carries how long the request has been in the
 * state (`in_state_ms`), how long since any action (`idle_ms`) and how long since the cancel intent last sent
 * (`since_cancel_ms`); `cfg` is the standby config section. Terminal states and unknown states return nothing.
 * Each act is due at most once here — the sweep's due-handled records keep repeats from re-running, except
 * the `recurring` acts (the cancel resend), whose due-handled at is the next round's anchor.
 */
export function DueRequestFallbacks({ state, clocks = {}, stale = false, driver_failing = false, cfg }) {
  const row = REQUEST_TABLE[state];
  if (!row || TERMINAL(state)) return [];
  const out = [];
  for (const fb of row.fallbacks) {
    if (fb.when === "stale_or_driver_failing" && !(stale || driver_failing)) continue;
    const elapsed = clocks[`${fb.clock}_ms`];
    if (elapsed == null) continue;
    const limit = cfg.fallbacks[fb.after ?? fb.every];
    if (limit != null && elapsed >= limit) out.push({ act: fb.act, after_ms: limit, clock: fb.clock, recurring: fb.every != null });
  }
  return out;
}

// ---- the approval table (§4.4) ----------------------------------------------------------------------------
//
// Approvals are built only by reconciliation and commit (§4.4: 别的地方都不建，避免重复) — the mapping below and
// the commit path (m1-t9) build them, each opening at most one of a kind per request while one is open. A
// request ending voids every open approval of its own (the fold's EndRequest_). `binding` names what the
// execution step (m1-t11) re-verifies before acting; `options` are the human's choices; `timeout` is what the
// wall clock does when nobody answers (取值 4: the request always ends or the approval resolves).

// The failure approvals' timeout disposition (§4.4 已结束需求 + 活任务): the request ends AND the task —
// which may well still be alive — gets its cancel round in the same atomic batch, the round FIRST (the
// fold's terminal guard runs one way: a terminal request may record a cancel, never move back). The
// direction is named apart from the landing state because "failed" is not a cancel direction —
// `cancel_recorded` takes cancelled/stalled/held/redispatch only. The approval kinds whose request
// cannot have an alive task of its own at timeout (deliver_failed files the task into history first,
// cancel_failed has its round already) simply record no round — the sweep's handler builds none.
const FailureApproval_ = (what) => Object.freeze({
  binding: Object.freeze(["request_id", "error"]),
  options: Object.freeze(what === "task_stuck"
    ? ["wait", "cancel_and_end", "cancel_and_redispatch"]
    : what === "cancel_failed" ? ["wait", "give_up"] : ["wait", "retry", "give_up"]),
  timeout: Object.freeze({
    key: "failure_ms",
    disposition: Object.freeze({ cancel_task: true, cancel_direction: "cancelled", request_state: "failed" }),
  }),
});

export const APPROVAL_TABLE = Object.freeze({
  dispatch: Object.freeze({
    // The brief hash rides the pin (m1-t12): the re-assembly at verify/approve time rebuilds the
    // requirement from the thread up to the pinned water AND the pinned brief — both must reproduce.
    binding: Object.freeze(["request_id", "thread_high_water", "requirement_hash", "repo_config_hash", "base_sha", "brief_hash"]),
    options: Object.freeze(["approve", "decline"]),
    timeout: Object.freeze({ key: "dispatch_ms", disposition: Object.freeze({ request_state: "stalled" }) }),
  }),
  redispatch: Object.freeze({
    binding: Object.freeze(["request_id", "thread_high_water", "requirement_hash", "repo_config_hash", "base_sha", "brief_hash", "previous_task_id"]),
    options: Object.freeze(["approve", "end_request"]),
    timeout: Object.freeze({ key: "redispatch_ms", disposition: Object.freeze({ request_state: "stalled" }) }),
  }),
  escalation: Object.freeze({
    binding: Object.freeze(["task_id", "source", "reason", "at"]),
    options: null, // dynamic: the rulings form-one offers at that escalation — EscalationOptions below
    timeout: Object.freeze({
      key: "escalation_timeout_ms",
      remind: "escalation_remind_ms",
      // direction named apart from the landing state (see FailureApproval_ above); "stalled" has always been
      // the direction this round recorded — now it says so instead of the landing state happening to be one.
      disposition: Object.freeze({ cancel_task: true, cancel_direction: "stalled", request_state: "stalled" }),
    }),
  }),
  quota: Object.freeze({
    binding: Object.freeze(["request_id", "quota"]),
    options: Object.freeze(["approve", "decline"]),
    timeout: Object.freeze({ key: "quota_ms", disposition: Object.freeze({ choice: "decline", request_state: "stalled" }) }),
  }),
  cancel_task: Object.freeze({
    binding: Object.freeze(["request_id", "task_id"]),
    options: Object.freeze(["cancel", "keep"]),
    timeout: Object.freeze({ key: "cancel_task_ms", disposition: Object.freeze({ choice: "keep" }) }),
  }),
  triage: Object.freeze({
    binding: Object.freeze(["request_id"]),
    options: Object.freeze(["return_to_coordinator", "decline_request"]),
    timeout: Object.freeze({ key: "triage_ms", disposition: Object.freeze({ request_state: "stalled" }) }),
  }),
  dispatch_failed: FailureApproval_("dispatch_failed"),
  deliver_failed: FailureApproval_("deliver_failed"),
  task_stuck: FailureApproval_("task_stuck"),
  cancel_failed: FailureApproval_("cancel_failed"),
  foreign_change: Object.freeze({
    binding: Object.freeze(["request_id", "task_id", "evidence"]),
    options: Object.freeze(["redispatch", "end_request"]),
    timeout: Object.freeze({ key: "foreign_change_ms", disposition: Object.freeze({ request_state: "cancelled" }) }),
  }),
  // M2 (design §3.3): the plan — approve (the work items queue; approving IS the authorization to publish a
  // Draft MR as planned), revise (back to the coordinator, with the owner's note), or end the request.
  plan: Object.freeze({
    binding: Object.freeze(["request_id", "plan_id", "plan_hash"]),
    options: Object.freeze(["approve", "revise", "end_request"]),
    timeout: Object.freeze({ key: "plan_ms", disposition: Object.freeze({ request_state: "stalled" }) }),
  }),
  // M2.3 (design §6.5): a work item's delivery that failed for good, or kept failing for an hour. Retry re-arms
  // the delivery (each step is idempotent); give up fails the item. Unanswered, it gives up after failure_ms.
  wi_deliver_failed: Object.freeze({
    binding: Object.freeze(["request_id", "work_item_id", "error"]),
    options: Object.freeze(["retry", "give_up"]),
    timeout: Object.freeze({ key: "failure_ms", disposition: Object.freeze({ choice: "give_up" }) }),
  }),
  // M4 (design §3.1): a follow-up on a delivered work item that is not a person's word (a reviewer's opinion, a
  // CI fix past its cap, a follow-up after repeated failures) — the owner allows it or not. Unanswered: not done.
  follow_up: Object.freeze({
    binding: Object.freeze(["request_id", "work_item_id", "message", "because"]),
    options: Object.freeze(["approve", "decline"]),
    timeout: Object.freeze({ key: "follow_up_ms", disposition: Object.freeze({ choice: "decline" }) }),
  }),
  confirm_memory: Object.freeze({
    // Project-experience candidates only (取值 5): a memory entry and its version, never a request.
    binding: Object.freeze(["entry_id", "version"]),
    options: Object.freeze(["confirm", "discard"]),
    timeout: Object.freeze({ key: "confirm_memory_ms", disposition: Object.freeze({ choice: "discard" }) }),
  }),
});

/**
 * One approval kind's options. The escalation kind's are dynamic — the rulings form-one offers at that
 * escalation (§4.4), which only the observation knows.
 */
export function ApprovalOptions(kind, { escalation = null } = {}) {
  const row = APPROVAL_TABLE[kind];
  if (!row) throw new Error(`unknown approval kind: ${kind}`);
  return kind === "escalation" ? EscalationOptions(escalation) : [...row.options];
}

/**
 * The escalation approval's options: the rulings available at that escalation plus the two request-level ways
 * out (§4.4) — end the request, or cancel and revise for a redispatch. Form-one's own `cancel` ruling IS "end
 * the request" (RULING_REQUEST_EFFECT below): one effect, two names.
 */
export function EscalationOptions(escalation) {
  if (escalation?.source === "gate") {
    return ["continue", "pass", "defer", "reject", "cancel", "end_request", "cancel_and_revise"];
  }
  const driver = ["retry", ...(escalation?.reason === "task_budget_exhausted" ? ["grant"] : []), "cancel"];
  return [...driver, "end_request", "cancel_and_revise"];
}

// What a ruling choice does to the REQUEST (§4.4). Everything else rules the task only.
export const RULING_REQUEST_EFFECT = Object.freeze({
  cancel: "end", // form-one's cancel ruling ≡ end the request
  end_request: "end",
  cancel_and_revise: "redispatch",
  continue: "none", pass: "none", defer: "none", reject: "none", retry: "none", grant: "none",
});

/**
 * What the wall clock does to an approval nobody answered: the disposition once `waited_ms` has passed, or null
 * while the approval is still in time. The request always ends up ended or the approval resolved — 取值 4: 七天
 * 等人到期取消任务（只取消、不删，可重开）.
 */
export function ApprovalTimeout(kind, waited_ms, approval_cfg) {
  const row = APPROVAL_TABLE[kind];
  if (!row) throw new Error(`unknown approval kind: ${kind}`);
  if (waited_ms == null || waited_ms < approval_cfg[row.timeout.key]) return null;
  return { ...row.timeout.disposition };
}

// The reminder times of an approval kind (only the escalation approval reminds: 24 h and 72 h, §4.4).
export function ApprovalRemindTimes(kind, approval_cfg) {
  const row = APPROVAL_TABLE[kind];
  if (!row?.timeout?.remind) return [];
  return [...approval_cfg[row.timeout.remind]];
}

// ---- the form-one → request mapping (§4.4) ----------------------------------------------------------------
//
// One observation of one form-one task, mapped onto its request. Pure: the reconciliation (m1-t10) reads the
// task, runs the foreign-change check, and calls this to learn what to record. `form_one` is the status summary:
// {status, escalation} — or {status: "unreadable", reason}. `cancel_direction` is the direction standby's own
// cancel intent recorded ("cancelled" | "stalled" | "held" | "redispatch"), when one covers this task.
// `known_escalations` are the escalation identities this task already carries an approval for (dedupe); the
// request's `open_approvals` keep kinds from opening twice and give the escalation approvals to supersede.

export function MapFormOneObservation({
  request_id,
  request_state,
  task_id = null,
  form_one,
  delivery_pref = "mr",
  cancel_direction = null,
  known_escalations = [],
  open_approvals = [],
  foreign = null,
}) {
  const none = { request_state: null, open_approval: null, options: null, supersede: null, resend_cancel: false, note: "" };
  if (request_state == null) return { ...none, note: "no request state to map onto" };
  const open_kinds = new Set(open_approvals.map((a) => a.kind));
  const open_ids = (kind) => open_approvals.filter((a) => a.kind === kind).map((a) => a.approval_id);

  // 1. A finished request never moves on a task's say-so (§4.4: 从不因任务状态把已结束的需求改回去). A task
  //    still alive only ever gets the cancel again — the intent's same request number.
  if (TERMINAL(request_state)) {
    const alive = form_one.status === "unreadable" || TASK_ALIVE.has(form_one.status);
    if (alive && task_id != null) {
      return { ...none, resend_cancel: true, note: "request ended, task alive: resend the cancel" };
    }
    return { ...none, note: "request ended; nothing to map" };
  }

  // 2. Foreign change first (§4.4): freeze the request, hand the owner the evidence. Entering held opens the
  //    approval exactly once — a request already held is carrying it.
  if (foreign?.foreign) {
    if (request_state === "held" && open_kinds.has("foreign_change")) {
      return { ...none, note: "held on a foreign change already with the owner" };
    }
    return {
      ...none,
      request_state: request_state === "held" ? null : "held",
      open_approval: open_kinds.has("foreign_change")
        ? null
        : { kind: "foreign_change", binding: { request_id, task_id, evidence: foreign.findings } },
      note: "foreign change: hold the request",
    };
  }

  // 3. A cancel in flight: only the task actually ending moves the request — to the direction the intent
  //    recorded. A log that will not read is no proof it ended, so the cancel keeps trying (its own fallback
  //    owns the stuck case).
  if (request_state === "cancelling") {
    if (TASK_ALIVE.has(form_one.status) || form_one.status === "unreadable") {
      return { ...none, note: "cancel in flight; the task has not ended" };
    }
    const to = cancel_direction === "redispatch" ? "received" : (cancel_direction ?? "cancelled");
    return { ...none, request_state: to, note: `task ended; cancel direction ${cancel_direction}` };
  }

  // 4. held is frozen (§4.4): only the foreign-change approval leaves it. A task that somehow stays alive
  //    keeps getting the cancel — and a held request that has lost its approval (a restart race) opens it
  //    again rather than idling with no way out.
  if (request_state === "held") {
    if (!open_kinds.has("foreign_change")) {
      return {
        ...none,
        open_approval: { kind: "foreign_change", binding: { request_id, task_id, evidence: foreign?.findings ?? [] } },
        note: "held without its approval: reopen it",
      };
    }
    if (TASK_ALIVE.has(form_one.status)) return { ...none, resend_cancel: true, note: "held, but the task is still alive" };
    return { ...none, note: "held; waiting on the owner" };
  }

  // 5. An unreadable task (log damage, a missing directory) is a dispatch failure for the owner to judge; it
  //    does not move the request.
  if (form_one.status === "unreadable") {
    if (open_kinds.has("dispatch_failed")) return { ...none, note: "task unreadable; the failure is already with the owner" };
    return {
      ...none,
      open_approval: { kind: "dispatch_failed", binding: { request_id, task_id, error: form_one.reason } },
      note: "task unreadable",
    };
  }

  switch (form_one.status) {
    // Form-one's own crash window (task.json without the create event): rebuild by idempotency key (m1-t6).
    case "new":
      return {
        ...none,
        request_state: request_state === "dispatching" ? null : "dispatching",
        note: "task to rebuild by its idempotency key",
      };
    case "running":
    case "paused":
      // The dispatching state hands over the moment form-one confirms the task exists; from dispatched the
      // heartbeat keeps it there. Reconciliation only ever needs the move, never a re-record.
      return {
        ...none,
        request_state: request_state === "dispatched" ? null : "dispatched",
        note: `task ${form_one.status}`,
      };
    case "waiting_human": {
      // There is a live task; a NEW escalation (source + reason + at not seen) opens the approval and
      // supersedes the earlier ones on this task (§4.4). A known one already has its approval.
      const escalation = form_one.escalation ?? null;
      const known = escalation != null && known_escalations.some((e) => Same_(e, escalation));
      const out = { ...none, request_state: request_state === "dispatched" ? null : "dispatched" };
      if (escalation != null && !known) {
        out.open_approval = { kind: "escalation", binding: { task_id, source: escalation.source, reason: escalation.reason, at: escalation.at } };
        out.options = EscalationOptions(escalation);
        out.supersede = open_ids("escalation");
        out.note = "new escalation";
      } else {
        out.note = known ? "escalation already carrying an approval" : "waiting without an escalation identity";
      }
      return out;
    }
    case "done":
    case "done_with_deferrals": {
      // Delivery preference decides (取值 3): local ends the request, the report goes to the requester and the
      // result stays on the task branch; mr goes on to the automatic Draft MR — an intent, never an approval.
      if (delivery_pref === "local") return { ...none, request_state: "done", note: "task done; the result stays on its branch" };
      return { ...none, request_state: "delivering", note: "task done; the Draft MR is on its way" };
    }
    case "cancelled": {
      // A cancelled task with no cancel intent of ours behind it is a foreign change by definition (§4.4:
      // entering cancelled must trace to a request this service sent) — hold and hand over the evidence.
      if (cancel_direction == null) {
        return {
          ...none,
          request_state: "held",
          open_approval: {
            kind: "foreign_change",
            binding: {
              request_id,
              task_id,
              evidence: [{ reason: "cancelled-without-request", detail: "the task was cancelled without a request this service sent" }],
            },
          },
          note: "task cancelled by nobody this service knows",
        };
      }
      const to = cancel_direction === "redispatch" ? "received" : cancel_direction;
      return { ...none, request_state: to, note: `task cancelled; direction ${cancel_direction}` };
    }
    default:
      return { ...none, note: `unmapped form-one status ${form_one.status}` };
  }
}

// ---- foreign change (§4.4) --------------------------------------------------------------------------------
//
// Watched by STATE CHANGE, never by event type: a task leaving waiting_human, a task entering cancelled, and
// every ruling or cancel event. Each must trace to a request THIS service sent — the batch key's inbox number
// must be one it issued (in `sent`, with the body it saved), that number may appear in only one batch, the
// event's request fields must equal the saved body item-by-item, and `expect` must point at the very escalation
// the task was waiting on. Anything else is a foreign change: the reconciliation cancels the task in-process,
// holds the request and hands the owner the evidence. This is a cheap tripwire, not a defense against a
// deliberate local attacker (§2).
//
// The shadow below mirrors the status-moving cases of form-one's own fold (long-task-state.mjs) — only what the
// watched transitions need. A test cross-checks the two against the same streams, so a change there that
// drifts this mirror fails here first.

// The number inside an inbox batch key `inbox:<number>:<hash>`, or null when the key is not one.
const InboxNumber_ = (batch) => {
  if (typeof batch !== "string" || !batch.startsWith("inbox:")) return null;
  const rest = batch.slice("inbox:".length);
  const cut = rest.indexOf(":");
  return cut > 0 ? rest.slice(0, cut) : null;
};

// A request event's own fields — what the saved body must equal item-by-item. The level is form-one's own
// derivation (the escalation's source decides it, the gate's own human command being the in-process path) and
// is never part of the compare. The expect pin IS a field of the body this service itself wrote, so it rides
// the item-by-item compare in TraceRequest (verbatim, both sides ours); VerifyRequest_ excludes it and checks
// it against the escalation identity instead (the same number may legitimately re-ask at another level).
const RequestFields_ = (ev) => ev.type === "ruling"
  ? { type: "ruling", action: ev.action, by: ev.by, reason: ev.reason, extra: ev.extra, expect: ev.expect }
  : { type: "cancel", by: ev.by, reason: ev.reason };

/**
 * One request number's trace in form one's log (§4.8 step 5): whether the number landed at all, and whether
 * what landed is what was sent — the same item-by-item rule the foreign check applies, minus only the level
 * (form one derives it) and with the expect pin compared verbatim (both sides are this service's own). The
 * reboot reconciliation (补记 or re-arm) and the not-waiting answer read the same verdict from here.
 */
export function TraceRequest(events, number, body) {
  const hits = (events ?? []).filter((e) => InboxNumber_(e?.batch) === number);
  if (hits.length === 0) return { found: false, batches: 0, matched: false };
  const batches = new Set(hits.map((e) => e.batch));
  const excluded = new Set(["level"]);
  const matched = batches.size === 1 && hits.every((e) => {
    const fields = RequestFields_(e);
    for (const key of new Set([...Object.keys(fields), ...Object.keys(body ?? {})])) {
      if (excluded.has(key)) continue;
      if (!Same_(fields[key], body?.[key])) return false;
    }
    return true;
  });
  return { found: true, batches: batches.size, matched };
}

function VerifyRequest_(ev, sent, escalation, findings) {
  const number = InboxNumber_(ev.batch);
  if (number == null) {
    findings.push({ seq: ev.seq ?? null, reason: "request-outside-inbox", detail: `${ev.type} recorded under batch ${JSON.stringify(ev.batch)}` });
    return false;
  }
  const body = sent[number];
  if (body == null) {
    findings.push({ seq: ev.seq ?? null, reason: "request-number-unknown", detail: `${number} was never issued by this service` });
    return false;
  }
  let ok = true;
  const fields = RequestFields_(ev);
  // level and expect are form-one derivations, checked apart (the expect pin below, the level not at all):
  // the same number may legitimately answer at the gate level what was first asked at the driver level.
  const excluded = new Set(["level", "expect"]);
  for (const key of new Set([...Object.keys(fields), ...Object.keys(body)]) ) {
    if (excluded.has(key)) continue;
    if (!Same_(fields[key], body[key])) {
      ok = false;
      findings.push({ seq: ev.seq ?? null, reason: "request-content-mismatch", detail: `request ${number} differs on "${key}"` });
    }
  }
  // An expect pin, when either side carries one, must be the escalation the task was waiting on — the very
  // one this request answers (§4.4). The identity is the triple 来源 + 原因 + at (§3); an escalation's `detail`
  // rides along in the summary but is not part of it.
  const expect = ev.expect ?? body.expect ?? null;
  const identity = (e) => e == null ? null : { source: e.source, reason: e.reason, at: e.at };
  if (expect != null && !Same_(identity(expect), identity(escalation))) {
    ok = false;
    findings.push({
      seq: ev.seq ?? null,
      reason: "expect-points-elsewhere",
      detail: `request ${number} expects ${JSON.stringify(identity(expect))}, the task was waiting on ${JSON.stringify(identity(escalation))}`,
    });
  }
  return ok;
}

/**
 * @param events form-one task-log events (envelope included: seq, batch, ts), oldest first
 * @param sent   the request bodies this service saved, keyed by the number it issued
 * @returns      {foreign: boolean, findings: [{seq, reason, detail}]}
 */
export function CheckForeignChange({ events, sent = {} }) {
  const findings = [];

  // One number, one batch: a number used again with different content splits into two batch keys — borrowed.
  const batches = new Map();
  for (const ev of events) {
    const number = InboxNumber_(ev?.batch);
    if (number == null) continue;
    if (!batches.has(number)) batches.set(number, new Set());
    batches.get(number).add(ev.batch);
  }
  for (const [number, keys] of batches) {
    if (keys.size > 1) {
      findings.push({ seq: null, reason: "request-number-reused", detail: `${number} appears in ${keys.size} batches` });
    }
  }

  let status = "new"; // form-one's fold starts a task.json at "new"
  let escalation = null; // {source, reason, at} while waiting_human
  let last_gate_reason = null;
  let pending_verified = false; // a verified gate-level ruling is being applied
  let pending_covered = false; // that application still covers the transition that completes it
  let cancel_covered = null; // true once the cancel flag was set by a verified request

  for (const ev of events) {
    const before = status;
    let verified = false;
    switch (ev.type) {
      case "task_created":
        status = "running";
        break;
      case "task_paused":
        status = "paused";
        break;
      case "task_resumed":
        status = "running"; // unconditional in form-one's fold — from any status, waiting_human included
        break;
      case "escalated":
        status = "waiting_human";
        escalation = { source: ev.source, reason: ev.reason, at: ev.ts }; // the time rides in the envelope
        break;
      case "ruling":
        verified = VerifyRequest_(ev, sent, escalation, findings);
        if (ev.level === "driver" && ev.action === "cancel") {
          if (cancel_covered !== true) cancel_covered = verified;
          break; // the cancel flag alone does not move the status
        }
        status = "running";
        escalation = null;
        if (ev.level === "gate") pending_verified = verified;
        break;
      case "gate_decision":
        if (ev.decision === "ESCALATE") {
          status = "waiting_human";
          escalation = { source: "gate", reason: ev.reason, at: ev.ts };
        } else if (ev.decision === "CANCELLED" && cancel_covered !== true) {
          // The gate-level cancel's result event: covered exactly when a verified gate ruling was being applied.
          cancel_covered = pending_verified;
        }
        last_gate_reason = ev.reason;
        pending_verified = false;
        pending_covered = false; // the application's own decision has arrived; its coverage is spent
        break;
      case "ruling_applied":
      case "ruling_failed":
        // Defer / reject leave the stage escalated; a refused ruling goes back to waiting at the same level.
        status = "waiting_human";
        escalation = { source: "gate", reason: last_gate_reason ?? "escalated", at: ev.ts };
        pending_verified = false;
        pending_covered = false; // a NEW escalation begins; nothing covers it yet
        break;
      case "cancel_requested":
        verified = VerifyRequest_(ev, sent, escalation, findings);
        if (cancel_covered !== true) cancel_covered = verified;
        break;
      case "task_finished":
        status = ev.status;
        if (ev.status === "cancelled" && cancel_covered !== true) {
          findings.push({
            seq: ev.seq ?? null,
            reason: "cancelled-without-request",
            detail: "the task entered cancelled without a request this service sent",
          });
        }
        break;
      default:
        break;
    }
    // The watched transition: leaving waiting_human. Only a request this service sent may take a waiting task
    // away — a resume nobody asked for, or anything else, is a foreign change. A verified ruling is THE way
    // through the driver level; at the gate level the ruling only starts the pending application, and the
    // gate_decision / task_finished that completes it is the driver's own record of that request — covered.
    if (before === "waiting_human" && status !== "waiting_human") {
      const covered = ev.type === "ruling"
        ? verified
        : (ev.type === "gate_decision" || ev.type === "task_finished") && pending_covered;
      if (!covered) {
        findings.push({
          seq: ev.seq ?? null,
          reason: "left-waiting-without-request",
          detail: `${ev.type} took the task out of waiting_human`,
        });
      }
    }
    // A pending gate application is covered while the verified ruling that started it stands unrefuted.
    if (ev.type === "ruling" && ev.level === "gate" && status === "running") pending_covered = verified;
  }

  return { foreign: findings.length > 0, findings };
}

// ---- wake packing (§4.5) -----------------------------------------------------------------------------------
//
// Triggers group by request; one wake takes several requests (all their pending triggers with them), packed
// by priority until the estimated context reaches the budget or 5 requests, at least one. A request marked
// 「下次单独跑」 (the fold's run_solo) is never mixed in — its wake holds it alone, so its content cannot kill
// anyone else's run and nobody else's noise can mask its failure. All PURE over the projection: the wakes
// module (m1-t8) records wake_started from this plan; nothing here reads a blob or a clock.

// Trigger priority (§4.5): a person's message and an approval result wake the coordinator first, then task
// health (escalation, staleness, driver failures), then a finished task, then a new request, then promises
// and follow-ups. A request's priority is its best pending trigger's.
export const TRIGGER_PRIORITY = Object.freeze({
  person_message: 0,
  // M3: a project member's review comment on the assistant's own MR / issue — a person acted, after the owner's words.
  review_comment: 1,
  // M4: a pipeline failure on our own MR is health news; a merge / close is the wrap-up.
  mr_pipeline_failed: 1,
  mr_merged: 2,
  mr_closed: 2,
  approval_result: 0,
  escalation: 1,
  task_changed: 1,
  task_finished: 2,
  request_new: 3,
  request_reopened: 3,
  followup_due: 4,
  promise_due: 4,
});

// The metadata-only context estimate (§4.5 只看元数据 — no blob reads at planning): a fixed per-request
// overhead (pinned requirement, working memory, digest scaffolding) plus one slot per thread entry not yet
// digested (M1: every entry — the digest markers land with M2's thread digests). Deliberately crude: packing
// needs an upper-bound shape; the assembly step (§4.12) re-checks the real sizes.
export function EstimateRequestTokens(r, cfg) {
  return cfg.wake.estimate_per_request_tokens + r.thread.length * cfg.wake.estimate_per_thread_entry_tokens;
}

// ---- wake gating and the transient-abort backoff (§4.6, §4.16) ---------------------------------------------
// Pure reads of the projection + config + clock, shared by the wake loop (which acts on them) and
// GET /api/standby (which shows them) — one answer, never two computations that drift (finding #6: a capped
// agent looked idle; finding #4: a transient abort re-woke every sweep with no backoff).

const GATE_HOUR_MS = 60 * 60_000;
// The UTC day pair is the shared one (standby-paths — review 810, round 3 #19: this module's Gate* copy was
// the fourth private copy of the same rule; the consolidation, the digest and the extractor read it there too).
const GateDayOf_ = DayOfUtc_;
const GateNextUtcMidnight_ = NextUtcMidnight_;

/**
 * Why no wake may run now, and until when (§4.6 pause, §4.16 rate caps). Pure. Returns null when a wake may
 * run; otherwise {reason, until_ms, resume_due, pause?}:
 *   reason     "paused" | "hourly-cap" | "daily-cap" | "budget", or null when the only news is resume_due
 *   until_ms   the earliest moment the reason lapses — the TRUE time, unclamped (the loop clamps its own
 *              re-check to defer_max_ms); null = no clock lifts it (a quota pause: only the owner does)
 *   resume_due an env pause aged past env_retry_ms — the loop records wake_resumed and the caps still apply
 *   pause      the pause's own reason, on "paused"
 */
export function WakeGate(p, cfg, now_ms) {
  let resume_due = false;
  if (p.wake_paused != null) {
    const env = p.wake_paused.reason === "env";
    if (env && now_ms - Date.parse(p.wake_paused.at) >= cfg.wake.env_retry_ms) {
      resume_due = true;
    } else {
      return {
        reason: "paused",
        pause: p.wake_paused.reason,
        until_ms: env ? Date.parse(p.wake_paused.at) + cfg.wake.env_retry_ms : null,
        resume_due: false,
      };
    }
  }
  const recent = p.wake_ledger.filter((w) => Date.parse(w.at) > now_ms - GATE_HOUR_MS);
  if (recent.length >= cfg.wake_rate.per_hour) {
    return { reason: "hourly-cap", until_ms: Date.parse(recent[0].at) + GATE_HOUR_MS, resume_due };
  }
  const today = GateDayOf_(now_ms);
  if (p.usage.day === today && p.usage.wakes >= cfg.wake_rate.per_day) {
    return { reason: "daily-cap", until_ms: GateNextUtcMidnight_(now_ms), resume_due };
  }
  if (p.usage.day === today && p.usage.cost_usd >= cfg.coordinator.cost_usd_per_day) {
    return { reason: "budget", until_ms: GateNextUtcMidnight_(now_ms), resume_due };
  }
  return resume_due ? { reason: null, until_ms: null, resume_due } : null;
}

/**
 * When a request that keeps aborting on transient errors may wake again (§4.6 临时错误退避后重跑): the
 * last transient abort + cfg.wake.transient_abort_backoff_ms[streak - 1] (the last step repeats). null =
 * no backoff (no transient streak — a commit, a failure or a fresh request reset it; stop-class aborts
 * never arm it, so a restart re-wakes at once). Pure; the fold keeps the streak and its wall-clock anchor.
 * Given `now_ms`, an anchor in the future means the wall clock jumped back: the elapsed time is unknowable,
 * so the backoff is read as lapsed (null) — at most one early retry, never a wait as long as the jump (a
 * stateless clamp to "now" would slide the deadline forward on every read until the clock caught up).
 */
export function TransientAbortRetryAt(r, cfg, now_ms = null) {
  const n = r?.transient_aborts ?? 0;
  if (!(n > 0) || r.last_transient_abort_at == null) return null;
  const at = Date.parse(r.last_transient_abort_at);
  if (!Number.isFinite(at)) return null;
  if (now_ms != null && at > now_ms) return null;
  const steps = cfg.wake.transient_abort_backoff_ms;
  return at + steps[Math.min(n, steps.length) - 1];
}

// The human-originated trigger kinds: a person's message, an approval's answer, a reopen.
const HUMAN_TRIGGER_KINDS = new Set(["person_message", "approval_result", "request_reopened"]);

/**
 * Until when the transient-abort backoff holds this request, or null when nothing holds it now (no backoff,
 * lapsed, or lifted). The backoff paces the SYSTEM's own retries only: a human action that arrived AFTER the
 * last transient abort — a new message, an approval answer, a reopen — wakes the request at once (decision B,
 * 2026-12-07; mainstream: retries back off, a person's action never waits on them — the same rule as §4.5's
 * "到时线程里已经有了新进展，这次跟进作废"). The per-person message cap and the wake rate caps still bound it.
 * Triggers already pending at the abort (the request_new that kept aborting) never lift it. Pure.
 */
export function BackoffHoldsUntil(p, r, cfg, now_ms) {
  const retry_at = TransientAbortRetryAt(r, cfg, now_ms);
  if (retry_at == null || now_ms >= retry_at) return null;
  // A human trigger the aborted wake never saw lifts it (decision B; M1 review P2-3): one fired WHILE that
  // wake ran is newer than its plan even though its timestamp is older than the abort. The carried set is the
  // fold's record (v7); a projection without it (folded from an older log) falls back to "fired after the abort".
  const seen = Array.isArray(r.transient_abort_seen) ? new Set(r.transient_abort_seen) : null;
  const since = Date.parse(r.last_transient_abort_at);
  const lifted = p.triggers.some((t) => t.request_id === r.request_id && HUMAN_TRIGGER_KINDS.has(t.kind)
    && (seen != null ? !seen.has(t.id) : Date.parse(t.at) > since));
  return lifted ? null : retry_at;
}

/**
 * The next wake's plan, or null when nothing is wakeable. A request is wakeable when it has pending triggers
 * and is neither terminal nor `held` (a triaged request waits for its owner, 移出队列) — with one exception:
 * a terminal request's `promise_due` trigger still packs, a promise outlives the delivery (§4.11). Solo-marked
 * requests come first as their own single-request plan; otherwise candidates order by (best trigger priority,
 * oldest trigger — fairness) and pack while the estimate fits the budget and the count is under the cap; the
 * first candidate always packs (至少 1 个). Requestless triggers are not packable — none fire requestless
 * today; one that ever does needs its own handling, not a silent mix-in.
 *
 * `now_ms` (the loop passes it) holds back a request inside its transient-abort backoff (§4.6 临时错误退避后
 * 重跑, BackoffHoldsUntil — a human action since the abort lifts it): its triggers stay pending and the next
 * sweep re-plans. Omitted = no clock, no backoff (pure planning reads in tests).
 */
export function PlanWake(p, cfg, now_ms = null) {
  const by_request = new Map();
  const held_memo = new Map();
  for (const t of p.triggers) {
    const r = t.request_id != null ? p.requests[t.request_id] : null;
    if (r == null) continue; // requestless, or its request vanished — never packable
    // held is absolutely unwakeable (its owner decides, 移出队列). A terminal request is too, EXCEPT for its
    // promise_due trigger — the sweep fires it on delivered requests (§4.11 对人的承诺, 交付后仍要兑现), and
    // the commit lets the coordinator's reply ride it; nothing else on a terminal request is ever packable.
    if (r.state === "held") continue;
    if (TERMINAL(r.state) && t.kind !== "promise_due") continue;
    if (now_ms != null) {
      // Per request, once: held by its transient-abort backoff unless a human acted since (BackoffHoldsUntil).
      if (!held_memo.has(r.request_id)) held_memo.set(r.request_id, BackoffHoldsUntil(p, r, cfg, now_ms) != null);
      if (held_memo.get(r.request_id)) continue; // inside its backoff: the trigger waits, untouched
    }
    let group = by_request.get(r.request_id);
    if (group == null) {
      group = { request_id: r.request_id, triggers: [], priority: Infinity, oldest: t.at };
      by_request.set(r.request_id, group);
    }
    group.triggers.push(t.id);
    group.priority = Math.min(group.priority, TRIGGER_PRIORITY[t.kind] ?? Infinity);
    if (t.at < group.oldest) group.oldest = t.at;
  }
  const order = (a, b) => a.priority - b.priority || (a.oldest < b.oldest ? -1 : 1);
  const candidates = [...by_request.values()].sort(order);

  // Isolation first (§4.5 单独成批): the highest-priority solo-marked request runs ALONE; the rest wait —
  // mixing one in would let its content abort the others' run again.
  const solo = candidates.find((g) => p.requests[g.request_id].run_solo != null);
  if (solo != null) return { requests: [solo], solo: true };

  const requests = [];
  let tokens = 0;
  for (const g of candidates) {
    if (requests.length >= cfg.wake.max_requests) break;
    const estimate = EstimateRequestTokens(p.requests[g.request_id], cfg);
    if (requests.length > 0 && tokens + estimate > cfg.wake.context_tokens) break; // 至少 1 个: the first packs
    requests.push(g);
    tokens += estimate;
  }
  return requests.length > 0 ? { requests, solo: false } : null;
}

// ---- the commit's pure rules (§4.6/§4.7, m1-t9) -------------------------------------------------------------
//
// The write gate's non-projection inputs, all pure so the commit (m1-t9) and its tests share one truth.

// 干净唤醒 (§4.7): a wake starts clean when its context was assembled for exactly ONE request — no other
// thread, no task report, no memory excerpt could be in it. The board-shape and memory-index conditions of
// the design are context-assembly facts (M2's standby-context folds them in); M1's context is the wake's
// request list alone, so the single-request shape is the whole rule here.
export function WakeStartsClean(plan) {
  return plan?.requests?.length === 1;
}

// 读账 (§4.7): the coordinator's read accounting taints the wake when it saw another request's thread, any
// task report, or any memory entry — a tainted wake's dispatches need approval even from a trusted author.
// The report carries the reads its tools made; entries are {tool, request_id?} and only these tools count.
export function ReadsTaintWake(reads, request_ids) {
  if (!Array.isArray(reads)) return false;
  const own = new Set(request_ids);
  for (const rd of reads) {
    if (rd?.tool === "thread" && rd.request_id != null && !own.has(rd.request_id)) return true;
    // A work item's session output is like a task report (M2.2): text the session wrote, read into the wake.
    if (rd?.tool === "task" || rd?.tool === "work_item_status" || rd?.tool === "memory_search" || rd?.tool === "memory_read") return true;
  }
  return false;
}

// The states holding a live form-one task (one of the 同时 open slots): dispatching covers the create call
// in flight, dispatched the running task, cancelling the stop call. A finished task frees its slot before
// delivery (task_finished_reconciled clears current_task); a queued intent holds no slot yet.
const OPEN_TASK_STATES = new Set(["dispatching", "dispatched", "cancelling"]);

export function CountOpenTasks(p) {
  let n = 0;
  for (const r of Object.values(p.requests ?? {})) {
    if (r.current_task != null && OPEN_TASK_STATES.has(r.state)) n += 1;
  }
  return n;
}

// The dispatch quotas (§4.6 超出按时间重置的额度): the day's dispatch count (reset at the UTC boundary by
// the usage fold) and the open-task slots. One rule, read by BOTH the executor's due list (a spent quota
// keeps a queued dispatch waiting) and the tests — the commit records the same events either way, so the
// deferral lives here and nowhere else.
export function DispatchQuotaLeft(p, cfg, now_ms) {
  const today = new Date(now_ms).toISOString().slice(0, 10);
  const dispatches = p.usage?.day === today ? p.usage.dispatches ?? 0 : 0;
  return {
    dispatches_left: Math.max(0, cfg.tasks.dispatches_per_day - dispatches),
    slots_left: Math.max(0, cfg.tasks.max_open - CountOpenTasks(p)),
  };
}

// ---- 4A / 5A (personal-assistant spec §5.2 / §5.3, decided 2026-12-07) ---------------------------------------------

/**
 * Which of a request's carried triggers this wake retires (4A — §5.2): a request that got an ANSWERING action
 * that actually recorded has had its say — EVERY trigger the wake carried for it retires, cited or not (the
 * duplicate replies of the 2026-12-07 trial came from uncited triggers requeuing behind a reply). Without such
 * an action, only what the coordinator cited retires (§4.6 处理过看动作). Acked triggers keep their own record and
 * are never also "retired". Pure; the commit (the retirement event) and the wake loop (the outcome) both call it,
 * so the two can never disagree.
 *   → { retired: string[] (in carried order), answered: boolean }
 */
//
// M2 review fix: the work items' own triggers (ids "wi:<work item id>:…", every producer uses that shape) are a
// separate conversation — a reply to the PERSON does not answer "the session asks a question", and an answer to a
// SESSION does not answer the person. Person-facing answers retire the request's other triggers; a work-item action
// retires that one item's triggers; what the coordinator cited retires whatever it is.
const WORK_ITEM_TRIGGER_RE = /^wi:(wi-[^:]+):/;
export const WorkItemOfTrigger = (id) => WORK_ITEM_TRIGGER_RE.exec(String(id ?? ""))?.[1] ?? null;
// M4: a follow-up answers the comment or the failed pipeline it acts on (both are request-side triggers).
// These two sets ARE the definition of an ANSWERING action (visible to its person or changing its course);
// working notes and a scheduled follow-up alone are not one (§10 item 5: notes do not count). They are
// private on purpose — a flattened "answering tools" export once sat beside them, matched neither, and
// was read by nobody; RetiredByWake below is the one reader.
const PERSON_ANSWER_TOOLS = new Set(["reply", "ask", "decline", "dispatch", "propose", "plan", "follow_up_work_item"]);
const WORK_ITEM_ANSWER_TOOLS = new Set(["answer_work_item", "deliver_work_item"]);

export function RetiredByWake({ carried, referenced = [], acks = [], actions = [] }) {
  const acked = new Set((acks ?? []).map((a) => a?.trigger_id));
  const person_answered = (actions ?? []).some((a) => PERSON_ANSWER_TOOLS.has(a?.tool));
  const items_answered = new Set((actions ?? []).filter((a) => WORK_ITEM_ANSWER_TOOLS.has(a?.tool)).map((a) => a.work_item_id));
  const cited = new Set(referenced ?? []);
  const retired = (carried ?? []).filter((id) => {
    if (acked.has(id)) return false;
    if (cited.has(id)) return true;
    const wi = WorkItemOfTrigger(id);
    return wi == null ? person_answered : items_answered.has(wi);
  });
  return { retired, answered: person_answered || items_answered.size > 0 };
}

/**
 * The abort classes that say something about the REQUEST (5A — §5.3): a transient error that keeps recurring
 * on this request alone, or the env class (the ambiguous one: a content-caused 403 is named env too). A stop
 * (service stop, auto-update), quota (a resource), and an unclassified abort (the restart settlement, a
 * commit that did not land — each with its own clock) never count.
 */
export const REQUEST_ABORT_CLASSES = Object.freeze(new Set(["transient", "env"]));
export const SOLO_ABORT_TRIAGE_AT = 3;

// M4 (design §5): whether a plan-based request still has work in flight — an item not yet delivered (and not ended),
// or a delivered one whose MR is still watched (open, inside its window). Pure.
const WORK_ITEM_LIVE_STATES = new Set(["proposed", "queued", "preparing", "running", "waiting_input", "finished", "delivering"]);
export function PlanWorkLive(r, work_items) {
  for (const id of r?.work_items ?? []) {
    const wi = work_items?.[id];
    if (wi == null) continue;
    if (WORK_ITEM_LIVE_STATES.has(wi.state)) return true;
    if (wi.state === "delivered") {
      const st = wi.deliverable?.mr?.state ?? null;
      if (st !== "merged" && st !== "closed" && wi.deliverable?.watch_ended == null) return true;
    }
  }
  return false;
}

/**
 * M4 (design §3.1, decision 1): whether a follow-up starts at once or waits for the owner — ONE rule, read by the
 * tool (so the coordinator says the right thing to the owner) and by the commit (which decides). `trigger` = the
 * pending trigger the follow-up cites (or null), `carried` = the trigger ids the wake carried. → {direct, source, ci, why}
 */
export function FollowUpDecision({ wi, because, trigger, carried, ci_cap, failure_cap, review_carried = false }) {
  const t = carried?.has?.(because) && trigger != null && trigger.id === because && trigger.request_id === wi?.request_id ? trigger : null;
  const ci = t?.kind === "mr_pipeline_failed" && String(t.id).startsWith(`mr:${wi?.work_item_id}:pipeline:`);
  if ((wi?.follow_up_failures ?? 0) >= failure_cap) return { direct: false, source: null, ci, why: `${failure_cap} follow-ups in a row failed — the owner decides now` };
  // A wake that also carries a reviewer's comment for this request (review fix, security): the message is the model's
  // words, and it may be the reviewer's in disguise — whatever is cited, the owner sees it first.
  if (review_carried) return { direct: false, source: null, ci, why: "this wake also carries a reviewer's comment — the owner checks the follow-up first" };
  if (t?.kind === "person_message") return { direct: true, source: "person", ci: false, why: "the owner's own words" };
  if (ci && (wi?.ci_fixes ?? 0) < ci_cap) return { direct: true, source: "ci", ci: true, why: "a failed pipeline of this MR, within its cap" };
  if (ci) return { direct: false, source: null, ci: true, why: `this MR already had ${ci_cap} CI fixes` };
  if (t == null) return { direct: false, source: null, ci: false, why: "the cited trigger is not one this wake carries for this request" };
  return { direct: false, source: null, ci: false, why: t.kind === "review_comment" ? "a reviewer's comment — only the owner adopts it" : `a ${t.kind} trigger is not the owner's word` };
}

/** M4 (review fix): a follow-up of this item already on its way (a pending or executing wi_follow_up intent). Pure. */
export function FollowUpInFlight(p, work_item_id) {
  return Object.values(p?.intents ?? {}).some((it) => it?.kind === "wi_follow_up" && it?.params?.work_item_id === work_item_id && (it.state === "pending" || it.state === "executing"));
}

/** M4 (review fix): whether the triggers a wake carried for a request include a reviewer's comment. Pure. */
export function ReviewCarried(p, request_id, carried_ids) {
  const ids = carried_ids instanceof Set ? carried_ids : new Set(carried_ids ?? []);
  return (p?.triggers ?? []).some((t) => t.request_id === request_id && t.kind === "review_comment" && ids.has(t.id));
}
