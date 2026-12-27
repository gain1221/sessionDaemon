// web/server/services/standby-events.mjs
//
// Event-type table and per-field validation for the standby event log (spec §4.3–§4.12): every value is checked
// against its type's schema before it is written, in this one place — the projection (standby-state.mjs, m1-t3)
// trusts the log, so a malformed value must never reach it (form one's long-task-events.mjs, same reasoning).
// Long text lives in blobs (standby-blobs.mjs); the event carries the hash.
//
// The table is closed: an unknown type is a validation error here and a fault in a re-fold (§4.3). New kinds ship
// with the code that folds them; a downgrade that meets a newer kind faults instead of skipping.

import { lstatSync } from "node:fs";
import {
  IsValidRequestId,
  IsValidApprovalId,
  IsValidPlanId,
  IsValidWorkItemId,
  IsValidWakeId,
  IsValidAgentName,
} from "./standby-paths.mjs";
import { IsValidBlobHash } from "./standby-blobs.mjs";

export class StandbyEventError extends Error {}

// Field validators (form one's grammar). Opt(f) accepts a missing field; everything else must be present.
const Str = (v) => typeof v === "string" && v.length > 0;
const Opt = (f) => Object.assign((v) => f(v), { optional: true });
const OrNull = (f) => (v) => v === null || f(v);
const Bool = (v) => typeof v === "boolean";
const Int1 = (v) => Number.isInteger(v) && v >= 1;
const PosInt = (v) => Number.isInteger(v) && v >= 0;
const Iso = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const Obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const ReqId = (v) => typeof v === "string" && IsValidRequestId(v);
const ApvId = (v) => typeof v === "string" && IsValidApprovalId(v);
const WakeId = (v) => typeof v === "string" && IsValidWakeId(v);
const AgentName = (v) => typeof v === "string" && IsValidAgentName(v);
const Blob = (v) => typeof v === "string" && IsValidBlobHash(v);
// A work item id this agent issued (M2). Named like the ids beside it — the table used to carry the same
// inline validator fourteen times beside ReqId / ApvId / WakeId; a fifteenth copy sat inside plan_proposed's
// item validator. Opt(...) wraps the same function for the optional columns.
const WorkItemId = (v) => typeof v === "string" && IsValidWorkItemId(v);
const OptWorkItemId = Opt(WorkItemId);
const OneOf = (set) => (v) => set.has(v);
const In = (...values) => OneOf(new Set(values));
// A person: the login email, or an external-channel user number, or "server" for the service's own acts.
const Person = (v) => Str(v) || (typeof v === "number" && Number.isInteger(v) && v >= 1);
// Position of an event: segment + seq (§4.3). Envelope shape checked in standby-log's fold.
const Position = (v) => Obj(v) && Int1(v.segment) && Int1(v.seq);
// Usd cost, as reported (a gateway may report 0).
const Usd = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
// Text carried by the event: non-empty, bounded — a long body belongs in a blob.
const Text = (v) => typeof v === "string" && v.length > 0 && v.length <= 4_000;
// Short display string (titles, summaries, reasons).
const ShortText = (v) => typeof v === "string" && v.length > 0 && v.length <= 500;

// ---- Enumerations (spec tables) -------------------------------------------------------------------------

// Request states (§4.4), split into lifecycle states and terminal states.
export const REQUEST_STATES = Object.freeze(new Set([
  "received", "clarifying", "queued", "dispatching", "dispatched", "delivering", "cancelling", "held",
  "done", "declined", "cancelled", "failed", "stalled",
]));
export const TERMINAL_REQUEST_STATES = Object.freeze(new Set(["done", "declined", "cancelled", "failed", "stalled"]));

// Approval kinds (§4.4 table).
export const APPROVAL_KINDS = Object.freeze(new Set([
  "dispatch", "redispatch", "escalation", "quota", "cancel_task", "triage", "dispatch_failed",
  "deliver_failed", "task_stuck", "cancel_failed", "foreign_change", "confirm_memory",
  // M2 (personal-assistant M2 design §3.3): the one checkpoint before work is done or published in the
  // owner's name.
  "plan",
  // M2.3: a work item's delivery that failed for good (or for an hour) — retry or give up.
  "wi_deliver_failed",
  // M4 (design §3.1): a follow-up on a delivered work item that only the owner may allow (a reviewer's opinion,
  // a CI fix past its cap).
  "follow_up",
]));

// M2 work items (design §3.1). M2.1 records proposed → queued | dropped; the later states land with M2.2/M2.3.
export const WORK_ITEM_STATES = Object.freeze(new Set([
  "proposed", "queued", "preparing", "running", "waiting_input", "finished", "delivering", "delivered", "failed", "dropped",
]));
// Only interactive-session work items in a plan (design §3.1): a form-one task keeps its own dispatch tool.
export const WORK_ITEM_KINDS = Object.freeze(new Set(["session"]));
// Why a work item waits or failed, as a field: `dialog` (the session's own dialog — with its kind and request
// id), `blocked` (a blocked report: a decision is asked), `no_report` / `idle` / `not_started` (the observer's
// three "waits for input" heals — not_started with its step), `session_ended` (failed because its session was
// gone: the one failure that comes back when the session is live again), `prepare_failed` (its prepare or spawn
// gave up), `delivery_given_up`.
export const WORK_ITEM_WAIT_KINDS = Object.freeze(new Set([
  "dialog", "blocked", "no_report", "idle", "not_started", "session_ended", "prepare_failed", "delivery_given_up",
]));
const WorkItemWait = (v) => Obj(v) && WORK_ITEM_WAIT_KINDS.has(v.kind)
  && (v.dialog_kind === undefined || ShortText(v.dialog_kind))
  && (v.dialog_request_id === undefined || ShortText(v.dialog_request_id))
  && (v.step === undefined || In("nudged", "resent", "waiting")(v.step));
export const PLAN_MAX_ITEMS = 20; // a sanity bound on one plan's size, never a concurrency limit (design §9.5)

// Wake outcomes per request (§4.5).
export const WAKE_OUTCOMES = Object.freeze(new Set(["committed", "aborted", "failed"]));

// Intent kinds (§4.13 / plan m1-t6): dispatch(idempotency key), cancel(direction), notify(outbox number),
// approval execution(request number), deliver(request number), workspace cleanup.
export const INTENT_KINDS = Object.freeze(new Set([
  "dispatch", "cancel", "notify", "exec_approval", "deliver", "cleanup",
  // M2.2 (personal-assistant M2 design §5): a work item's workspace, its session, and the coordinator's input
  // into that session (a dialog answer or a follow-up message).
  "wi_prepare", "wi_spawn", "wi_input",
  // M2.3 (design §6.5): a finished work item delivered through the GitLab egress.
  "gl_deliver",
  // M4 (design §3.2): more work on a delivered item — sync its branch, reopen it, message its session.
  "wi_follow_up",
]));

// Intent states.
export const INTENT_STATES = Object.freeze(new Set(["pending", "executing", "done", "dropped"]));

// Memory entry types (§4.10).
export const MEMORY_TYPES = Object.freeze(new Set(["decision", "correction", "preference", "project_lesson"]));

// Memory ops for consolidation (§4.10 整理): merge preferences, expire, keep, quarantine-candidates.
export const MEMORY_OPS = Object.freeze(new Set(["merge", "expire", "keep", "quarantine"]));

// Trigger kinds (§4.5): what woke the coordinator.
export const TRIGGER_KINDS = Object.freeze(new Set([
  "request_new", "person_message", "task_changed", "approval_result", "followup_due", "promise_due",
  "escalation", "task_finished", "request_reopened",
  // M2.2: a work item's session moved (finished a round, opened a dialog, ended) — design §5.4.
  "work_item_changed",
  // M3 (design §6): a project member's comment on one of the assistant's own MRs / issues — material, never a command.
  "review_comment",
  // M4 (design §2): one of the assistant's own MRs merged / was closed / its pipeline failed.
  "mr_merged", "mr_closed", "mr_pipeline_failed",
]));

// A wake's per-request outcomes. The optional `solo` flag marks entries from the request's ISOLATION run
// (the wake held it alone): the fold counts a failure only there (§4.5 成批失败拆开重跑，单独失败才计) —
// a batched failure is recorded but not counted, and the request is re-marked to run solo instead.
// The optional `class` names an abort's class (the coordinator contract's stop / transient / quota / env):
// only a transient abort arms the request's retry backoff (§4.6 临时错误退避后重跑). Absent on an abort =
// a class nobody reported (the boot settlement of an unfinished wake, events written before this field) —
// read as "not transient", so a restart re-wakes at once.
export const ABORT_CLASSES = Object.freeze(new Set(["stop", "transient", "quota", "env"]));
const PerRequestOutcomes = (v) =>
  Obj(v) && Object.values(v).every((o) =>
    Obj(o) && OneOf(WAKE_OUTCOMES)(o.outcome) && (o.solo == null || Bool(o.solo))
    && (o.class == null || (o.outcome === "aborted" && OneOf(ABORT_CLASSES)(o.class))));

// ---- The table --------------------------------------------------------------------------------------------

export const STANDBY_EVENTS = Object.freeze({
  // -- agent lifecycle & config (§4.9, §4.15) -----------------------------------------------------------
  agent_created: { name: AgentName, instance: Str, owner_email: Str, config_hash: Blob },
  config_changed: { config_hash: Blob, by: Person, reason: Opt(ShortText) },
  owner_changed: { old_email: Str, new_email: Str, by: Person },
  owner_token_reset: { by: Person },
  // CLI deliveries (§4.3) applied by the service under the lock.
  cli_delivery_applied: { kind: In("init", "reset_token", "set_owner", "set_egress"), at: Iso, summary: Opt(ShortText) },

  // -- requests & thread (§4.4, §4.12) --------------------------------------------------------------------
  request_opened: { request_id: ReqId, title: ShortText, author: Person, source: In("api", "gitlab", "web", "schedule"), origin: Opt(Obj), requirement: Blob, relayed: Opt(Bool) },
  request_state: { request_id: ReqId, to: OneOf(REQUEST_STATES), reason: Opt(ShortText), from: Opt(OneOf(REQUEST_STATES)) },
  request_reopened: { request_id: ReqId, by: Person, note: Opt(Text) },
  request_declined: { request_id: ReqId, reason: Text, by: In("coordinator", "owner") },
  request_withdrawn: { request_id: ReqId, by: Person },
  person_message: { request_id: ReqId, author: Person, text: Blob, external_id: Opt(Str), relayed: Opt(Bool) },
  coordinator_reply: { request_id: ReqId, text: Blob, wake_id: WakeId },
  clarification_asked: { request_id: ReqId, question: Blob, wake_id: WakeId, promise: Opt(Obj) },
  thread_digest_recorded: { request_id: ReqId, digest: Blob, version: Int1, covers_position: Position, cost_usd: Opt(Usd) },
  followup_scheduled: { request_id: ReqId, wake_id: WakeId, after: Iso, reason: Opt(ShortText), nth: Int1 },
  promise_recorded: { request_id: ReqId, wake_id: WakeId, what: Text, due: Iso },
  // `due` names the exact promise these settle/stamp (a request can hold several, creation order ≠ due
  // order); absent on events folded before the by-due keying — the fold's legacy path handles those.
  promise_fulfilled: { request_id: ReqId, by: Opt(Str), due: Opt(Iso) },
  promise_overdue: { request_id: ReqId, due: Opt(Iso), at: Iso },
  promise_due_handled: { request_id: ReqId, due: Iso, at: Iso },
  followup_due_handled: { request_id: ReqId, nth: Int1, at: Iso, result: In("skipped", "queued") },

  // -- triggers & wakes (§4.5) ----------------------------------------------------------------------------
  trigger_fired: { trigger_id: Str, request_id: Opt(ReqId), kind: OneOf(TRIGGER_KINDS), note: Opt(ShortText), external_ref: Opt(Str), at: Iso },
  trigger_acknowledged: { trigger_id: Str, wake_id: WakeId, reason: Opt(Text) },
  // A committed action batch retires the triggers its actions referenced (§4.5/§4.6: 处理过看动作).
  actions_retired_triggers: { wake_id: WakeId, request_id: Opt(ReqId), trigger_ids: (v) => Array.isArray(v) && v.every(Str) },
  wake_started: { wake_id: WakeId, requests: (v) => Array.isArray(v) && v.length >= 1 && v.every(ReqId), clean: Bool, triggers: (v) => Array.isArray(v) && v.every(Str) },
  // `notes_hash` is the coordinator's 今日备忘 blob (§4.11) — a whole-replace of the agent's running memo,
  // NOT a digest of anything the agent wrote elsewhere. (`notes_agent_hash` used to sit beside it as a
  // never-written, never-read twin; the name overloaded "notes" and misled readers into thinking the two
  // carried distinct things, so it is gone rather than documented.)
  wake_finished: { wake_id: WakeId, per_request: PerRequestOutcomes, cost_usd: Opt(Usd), rounds: Opt(PosInt), notes_hash: Opt(Blob), actions_dropped: Opt(PosInt) },
  wake_failed: { wake_id: WakeId, outcome: In("aborted", "failed"), reason: ShortText, per_request: PerRequestOutcomes },
  wake_paused: { reason: In("quota", "env"), at: Iso },
  wake_resumed: { at: Iso },
  // Isolation (§4.5 下次单独跑): this request's next wake runs it alone. Marked when a batched run left its
  // triggers unhandled, when a batch failed (拆开单独重跑), or on the second consecutive abort — the request's
  // own content may be what kills the wake. The fold clears it on the request's next committed outcome.
  run_solo_marked: { request_id: ReqId, wake_id: Opt(WakeId), reason: ShortText },
  coordinator_notes_recorded: { wake_id: WakeId, per_request: (v) => Obj(v) && Object.values(v).every(Blob) },

  // -- actions, intents & execution (§4.6, §4.7, §4.13) --------------------------------------------------
  actions_committed: { wake_id: WakeId, request_id: ReqId, actions: (v) => Array.isArray(v) && v.length > 0 && v.every(Obj), batch_key: Str },
  action_dropped: { wake_id: WakeId, request_id: ReqId, action: Obj, reason: ShortText },
  intent_recorded: { intent_id: Str, kind: OneOf(INTENT_KINDS), request_id: Opt(ReqId), params: Obj, batch_key: Str },
  intent_state: { intent_id: Str, to: OneOf(INTENT_STATES), reason: Opt(ShortText), answer: Opt(Str) },
  dispatch_recorded: { intent_id: Str, request_id: ReqId, task_client_key: Str, brief_hash: Blob, thread_high_water: Position, base_sha: Str, repo: AgentName, config_hash: Opt(Blob) },
  // A dispatch PREP failure (§4.13): baseline unreachable, spec assembly unreadable. The FIRST one anchors
  // the fold's wall clock; the commit hands the request to the owner as a dispatch failure once the hour
  // (fallbacks.dispatch_prep_stuck_ms) has run. Retires nothing — the triggers requeue for the retry.
  dispatch_deferred: { request_id: ReqId, wake_id: Opt(WakeId), reason: Opt(ShortText) },
  // Reconciliation (§4.4): each row of the form-one table lands as its own event, keyed by the form-one
  // position so a skipped scan catches it next time.
  reconciled: { request_id: ReqId, form_one_status: Str, at: Iso, form_one_position: Opt(Position), task_id: Opt(Str), stale: Opt(Bool), note: Opt(ShortText) },
  task_dispatched: { request_id: ReqId, task_id: Str, wake_id: WakeId },
  task_finished_reconciled: { request_id: ReqId, task_id: Str, form_one_status: Str, report_hash: Opt(Blob) },
  foreign_change_detected: { request_id: ReqId, task_id: Str, evidence: Obj },
  // The orphan scan reserves its form-one request number on the log BEFORE the (lockless, awaiting)
  // submit: the reservation is what the next mint reads, so the submit window cannot re-issue a number
  // a concurrent ruling minted. orphan_cancelled then carries the same number to the fold.
  orphan_reserved: { task_id: Str, request_number: Str, at: Iso },
  orphan_cancelled: { task_id: Str, client_key: Str, reason: ShortText, request_number: Opt(Str) },
  cancel_recorded: { request_id: ReqId, intent_id: Str, direction: In("cancelled", "stalled", "held", "redispatch"), task_id: Opt(Str), request_number: Str },
  deliver_recorded: { request_id: ReqId, intent_id: Str, request_number: Str, task_id: Str, commit_sha: Str, repo: AgentName, push_remote_hash: Blob },
  delivered: { request_id: ReqId, mr_url: Opt(Str), mode: In("local", "mr"), task_id: Str },
  delivery_failed: { request_id: ReqId, task_id: Str, error: ShortText },

  // -- approvals (§4.4, §4.8) -----------------------------------------------------------------------------
  // M2: one atomic record of a proposed plan and its work items (design §3.2).
  plan_proposed: {
    plan_id: (v) => typeof v === "string" && IsValidPlanId(v),
    request_id: ReqId,
    wake_id: Opt(WakeId),
    summary: Blob,
    plan_hash: Blob,
    items: (v) => Array.isArray(v) && v.length >= 1 && v.length <= PLAN_MAX_ITEMS && v.every((it) =>
      Obj(it) && WorkItemId(it.work_item_id) && Int1(it.seq) && WORK_ITEM_KINDS.has(it.kind)
      && Str(it.repo) && ShortText(it.title) && Blob(it.brief)
      && (it.mr_title === undefined || ShortText(it.mr_title))
      && (it.create_issue === undefined || Bool(it.create_issue))),
  },
  // `wait` (review 810 #14/#15): WHY the item is in that state, as a field the code branches on — `reason` is
  // text for people and may be reworded freely. Optional: events recorded before it fold as before, and the
  // readers derive the old answers from the old reasons (standby-workitems.mjs WaitOf_).
  work_item_state: { work_item_id: WorkItemId, to: (v) => WORK_ITEM_STATES.has(v), reason: Opt(ShortText), wait: Opt(WorkItemWait) },
  // M2.2 (design §5.1/§5.2/§5.5): the prepared workspace, the session doing the work, what one observation of
  // that session concluded (round = the CLI round it judged, so the same round is never judged twice), and the
  // report the session handed back.
  work_item_bound: { work_item_id: WorkItemId, workdir: Str, branch: Str, base_sha: Str },
  work_item_session: { work_item_id: WorkItemId, session_id: Str },
  // cost_usd (M2.4): the session's cumulative spend when the round was judged — the fold adds what is new to
  // today's work-item spend (the daily cap, design §5.2's fallback).
  work_item_observed: { work_item_id: WorkItemId, round: PosInt, outcome: In("report", "no_report", "dialog", "ended"), cost_usd: Opt(Usd) },
  // M2.4 (design §6.1): the owner's egress token as GitLab last answered for it. A rejected token holds every
  // delivery until the token file changes (fingerprint = a short hash, never the token).
  egress_token_state: { state: In("ok", "rejected"), fingerprint: Str, reason: Opt(ShortText), expires_at: Opt(Str) },
  work_item_report_recorded: { work_item_id: WorkItemId, report: Blob },
  // M2.3 (design §6.4/§6.5): what the delivery produced, and the egress ledger — every write made in the owner's
  // name (M3's read side tells "the owner wrote this" from "the assistant wrote this for the owner" by it).
  work_item_delivered: {
    work_item_id: WorkItemId,
    project: Str, branch: Str, head_sha: Str, mr_iid: Int1, mr_url: Str, issue_iid: Opt(Int1), issue_url: Opt(Str),
  },
  gitlab_write_recorded: {
    work_item_id: OptWorkItemId,
    kind: In("push", "issue", "mr"), project: Str, ref: Opt(Str), sha: Opt(Str), iid: Opt(Int1), url: Opt(Str), at: Iso,
  },
  // M3 (personal-assistant M3 design §4–§6): the read side of the owner-identity GitLab. A project member's comment
  // on the assistant's own MR / issue enters the request thread as a REVIEW COMMENT (its own fence: material,
  // never instructions); the reader's per-project cursor and its per-target fault tally (cleared when the
  // cursor moves).
  review_comment_recorded: {
    request_id: ReqId, work_item_id: OptWorkItemId,
    author: Person, author_name: Opt(ShortText), text: Blob, external_id: Str,
    source: (v) => Obj(v) && Str(v.project) && In("mr", "issue")(v.kind) && Int1(v.iid) && (v.url == null || Str(v.url)),
  },
  gitlab_read_cursor: { project: Str, after: Iso },
  // M6 (design §2): a scheduled task armed (first seen / resumed — nothing before it is caught up), paused, fired
  // (with the request it opened) or skipped by the daily cap.
  schedule_armed: { schedule_id: Str, at: Iso, fingerprint: Opt(Str) },
  // M6 (design §3): an issue assigned to the owner becomes a SUGGESTION (never work by itself), the owner's answer
  // (accept opens a request; auto-takeover is an accept by the repo's config), and the per-project cursor.
  suggestion_recorded: { suggestion_id: Str, project: Str, iid: Int1, title: ShortText, url: Opt(Str), author_name: Opt(ShortText), body: Opt(Blob), at: Iso, day: Opt(Str) },
  suggestion_decided: { suggestion_id: Str, choice: In("accept", "dismiss"), by: Person, request_id: Opt(ReqId), auto: Opt(Bool), at: Iso },
  suggest_cursor: { project: Str, after: Iso },
  schedule_paused: { schedule_id: Str, at: Iso },
  schedule_fired: { schedule_id: Str, slot: Iso, late: Bool, request_id: ReqId, at: Iso, day: Opt(Str) },
  schedule_skipped: { schedule_id: Str, slot: Iso, reason: In("daily_cap"), at: Iso },
  // M4 (design §2–§4): the live state of a delivered work item's MR (recorded only when it changed), the notes the
  // assistant posted in the owner's name (the M3 reader's ledger), a follow-up's start and failure, the end of an
  // MR's observation window.
  mr_status_observed: {
    work_item_id: WorkItemId, project: Str, iid: Int1,
    state: Str, head_sha: Opt(Str), pipeline_id: Opt(Int1), pipeline_status: Opt(Str), at: Iso,
  },
  gitlab_note_recorded: { work_item_id: OptWorkItemId, project: Str, kind: In("mr", "issue"), iid: Int1, note_id: Int1, at: Iso },
  work_item_follow_up: { work_item_id: WorkItemId, source: In("person", "ci", "approved"), because: Str, message: Blob, ci: Opt(Bool), allow_head: Opt(Str) },
  work_item_follow_up_failed: { work_item_id: WorkItemId, reason: ShortText },
  mr_watch_ended: { work_item_id: WorkItemId, reason: In("window"), at: Iso },
  gitlab_read_fault: { project: Str, target: Str, error: ShortText, at: Iso },
  approval_opened: { approval_id: ApvId, kind: OneOf(APPROVAL_KINDS), request_id: Opt(ReqId), binding: Obj, options: (v) => Array.isArray(v) && v.length > 0 && v.every(Obj) },
  approval_proposed: { approval_id: ApvId, wake_id: Opt(WakeId), note: Opt(Blob), recommendation: Opt(Str) },
  approval_decided: { approval_id: ApvId, choice: Str, params: Opt(Obj), by: Person, at: Iso },
  approval_executing: { approval_id: ApvId, request_number: Str, request_body: Obj },
  approval_executed: { approval_id: ApvId, result: In("accepted", "pending", "stale", "task_gone", "rejected", "error"), detail: Opt(Obj) },
  approval_stale: { approval_id: ApvId, reason: ShortText },
  approval_timeout_fired: { approval_id: ApvId, disposition: ShortText },
  approval_voided: { approval_id: ApvId, reason: ShortText },
  // The durable trace of an answer the decide path could not execute (§4.12): the approval stays OPEN,
  // the answer itself is never dropped.
  approval_answer_unsupported: { approval_id: ApvId, choice: Str, reason: ShortText, at: Iso },

  // -- memory (§4.10) --------------------------------------------------------------------------------------
  // The entry's closed type rides `kind`, not `type` — `type` is the envelope's discriminator (the fold's
  // switch AND ValidateStandbyEvent's schema lookup read it), so a payload field of that name would
  // collide with itself the way approval_opened.kind / trigger_fired.kind / intent_recorded.kind never do.
  memory_entry_added: { entry_id: Str, kind: OneOf(MEMORY_TYPES), speaker: Person, content_hash: Blob, source: Obj, confirmed: Bool },
  memory_entry_confirmed: { entry_id: Str, by: Person },
  memory_entry_rejected: { entry_id: Str, by: Person, reason: Opt(ShortText) },
  // "edit" swaps the content (owner PATCH); "expire"/"delete" mark the entry out of the index; "restore" is
  // the rollback's forward-repair — it clears those marks and puts the target version's content back (§4.10
  // 任何版本可退回). edit and restore carry the new content_hash; expire and delete never do (cross-check).
  memory_entry_changed: { entry_id: Str, by: Person, change: In("edit", "expire", "delete", "restore", "merge"), content_hash: Opt(Blob), merged_into: Opt(Str) },
  memory_version_created: { version: Int1, digest_hash: Blob },
  memory_rollback: { from_version: Int1, to_version: Int1, by: Person },
  memory_quarantined: { entry_id: Str, source: Obj },
  // `unreadable` names the full-text-window entries this run degraded to slim rows (never expired or
  // merged away unseen): a torn or missing blob is deterministic, so failing the run would re-read the
  // same hash every day and never consolidate anything again — the same bounded degradation as the
  // extraction run's skips, with the vet's allowed_merge keeping the unseen text out of merges.
  memory_consolidation: { ops: (v) => Array.isArray(v) && v.every((o) => Obj(o) && OneOf(MEMORY_OPS)(o.op)), version: Int1, standing: Opt((v) => Number.isInteger(v) && v >= 0), unreadable: Opt((v) => Array.isArray(v) && v.length > 0 && v.every(Str)), cost_usd: Opt(Usd) },
  memory_used: { entry_id: Str, context: In("index", "message", "read") },
  // One extraction run's outcome (m3-t6): the fold's per-speaker cursor — the thread increment up to
  // through_position was OFFERED to an extraction call, whatever the call proposed. The cost rolls into
  // the shared day envelope like the digest's (§4.16 含记忆的抽取、整理). `unreadable` names the message
  // blobs this run could not read: they were skipped (never offered) and the cursor passed them — a torn
  // or missing blob is deterministic, and holding the cursor would wedge the request's extraction forever
  // and starve every other request (the due set runs biggest-backlog first).
  memory_extraction_run: { request_id: ReqId, speaker: Person, through_position: Position, cost_usd: Opt(Usd), unreadable: Opt((v) => Array.isArray(v) && v.length > 0 && v.every(Blob)) },

  // -- notifications & outbox (§4.9) ----------------------------------------------------------------------
  outbox_scheduled: { notice_id: Str, request_id: Opt(ReqId), kind: Str, body_hash: Blob, urgency: In("immediate", "digest"), dedupe_key: Opt(Str), at: Iso },
  outbox_delivered: { notice_id: Str, channel: Str, external_ref: Opt(Str), text_hash: Opt(Str), at: Iso },
  outbox_failed: { notice_id: Str, channel: Str, error: ShortText, attempt: PosInt },
  channel_state: { channel: Str, healthy: Bool, detail: Opt(ShortText) },

  // -- usage, budgets & fault (§4.16, §4.3) ---------------------------------------------------------------
  usage_recorded: { day: Str, cost_usd: Usd, wakes: PosInt, dispatches: PosInt, by: Opt(Str) },
  // A model call's real spend on a path that produced no success event (failed or aborted extraction,
  // consolidation or digest): the day envelope is the budget gate's only input, so an unrecorded failure
  // would let same-day retries spend outside the gate. `call` names the seam ("extract:<req>:<speaker>",
  // "consolidate", "digest:<req>"); the fold increments the shared day envelope like the success events do.
  model_spend_recorded: { call: Str, cost_usd: Usd },
  fault_entered: { reason: ShortText, at: Iso },
  fault_cleared: { at: Iso },
  driver_failing_seen: { task_id: Str, at: Iso, first: Bool },
  driver_failing_cleared: { task_id: Str, at: Iso },
  // Sweep bookkeeping (§4.5): every due item is recorded as handled BEFORE its side effect runs, so a crash never
  // re-does it, and the due-set stays a pure function of the projection.
  due_handled: { object: Str, item: Str, at: Iso },
  external_number_seen: { number: Str, kind: In("message", "trigger", "notice"), at: Iso },
  // A gitlab poll's per-project cursor (m3-t2): advanced only after the project's window was fully processed,
  // so a crash re-offers the same window and external_number_seen keeps the re-offer idempotent.
  inbound_cursor: { project: Str, after: Iso },
  // A gitlab issue that keeps failing on the SAME read: the poll's window stops at the first unsettled
  // issue so a clean skip (held lock, busy settle) re-offers next poll — but a DETERMINISTIC failure (a
  // GraphQL 404, a revoked permission, a payload shape the client rejects) fails identically forever and
  // would stall every later issue in the project. Each consecutive failure is recorded here (one row per
  // attempt, `attempts` counting up); past INBOUND_ISSUE_GIVE_UP the poll steps over the issue and advances
  // the cursor, leaving this row as the durable record the owner acts on. `at` is the failed issue's own
  // updated_at mark, so the give-up is per-window rather than per-process.
  inbound_issue_fault: { project: Str, iid: Str, at: Iso, attempts: Int1, error: ShortText },
  // The command consumer's audit row (m3-t9, §4.9): one per command attempt the consumer settled — the outcome,
  // the reason it was rejected (parser or settlement, stable codes), and which request it touched when a notice
  // named one. Pure audit: the fold is a no-op.
  command_processed: {
    ref: Str,
    family: In("approve", "withdraw", "reopen", "confirm"),
    by: Person,
    result: In("executed", "rejected"),
    reason: Opt(ShortText),
    request_id: Opt(ReqId),
    at: Iso,
  },
  agent_config_hash_changed: { config_hash: Blob, at: Iso },
});

// Reserved envelope keys (review-ledger's seq/batch/i/of/ts) are checked by AppendBatch itself.
const RESERVED_KEYS = ["seq", "batch", "i", "of", "ts", "segment"];

export function ValidateStandbyEvent(ev) {
  if (!Obj(ev)) throw new StandbyEventError("event must be an object");
  // Own keys only: a type like "hasOwnProperty" resolves a function off the prototype and used to slip past
  // this gate into a fold that then throws forever — a log-poisoning surface no producer may reach.
  const schema = Object.hasOwn(STANDBY_EVENTS, ev.type) ? STANDBY_EVENTS[ev.type] : null;
  if (!schema) throw new StandbyEventError(`unknown event type: ${JSON.stringify(ev.type)}`);
  for (const k of RESERVED_KEYS) {
    if (k in ev) throw new StandbyEventError(`event must not set reserved key "${k}"`);
  }
  for (const [field, valid] of Object.entries(schema)) {
    const v = ev[field];
    if (v === undefined && valid.optional) continue;
    if (v === undefined) throw new StandbyEventError(`${ev.type} is missing "${field}"`);
    if (!valid(v)) {
      throw new StandbyEventError(`${ev.type}.${field} is invalid: ${JSON.stringify(v)?.slice(0, 120)}`);
    }
  }
  return ev;
}

// Cross-field rules live with their event kinds, one place, not inline in the fold. These are STRUCTURAL
// invariants (a shape that could only be a bug), never policy — policy caps live with the one producer
// that holds the config: followup_scheduled's nth cap is cfg.thread.followups_per_request, enforced where
// the event is minted (standby-commit's write gate), NOT here. A schema-layer cap would fight the config
// the day someone raises it: a legal commit rejected by its own appender (a wake recorded as failed), two
// sources of the same truth drifting apart.
const CROSS_CHECKS = {
  request_state: (ev) => (ev.from && ev.from === ev.to ? "request_state is a no-op" : null),
  wake_finished: (ev) => (ev.cost_usd != null && ev.cost_usd > 100 ? "wake cost beyond any plausible ceiling" : null),
  thread_digest_recorded: (ev) => (ev.cost_usd != null && ev.cost_usd > 100 ? "digest cost beyond any plausible ceiling" : null),
  memory_extraction_run: (ev) => (ev.cost_usd != null && ev.cost_usd > 100 ? "extraction cost beyond any plausible ceiling" : null),
  memory_rollback: (ev) => (ev.to_version >= ev.from_version ? "memory_rollback must go back" : null),
  // edit/restore re-point the content, so the hash must ride the event; expire/delete/merge mark flags
  // only, so carrying a hash would be an unused second source (merge names the destination instead).
  // One pairing per change — the fold trusts this gate.
  memory_entry_changed: (ev) => {
    const content = ev.content_hash != null;
    if ((ev.change === "edit" || ev.change === "restore") && !content) return "memory_entry_changed edit/restore must carry content_hash";
    if ((ev.change === "expire" || ev.change === "delete") && content) return "memory_entry_changed expire/delete must not carry content_hash";
    if (ev.change === "merge" && (content || ev.merged_into == null)) return "memory_entry_changed merge must carry merged_into and no content_hash";
    return null;
  },
};

export function ValidateStandbyEventCross(ev) {
  const cross = CROSS_CHECKS[ev.type]?.(ev);
  if (cross) throw new StandbyEventError(`${ev.type}: ${cross}`);
  return ev;
}

// The full gate every append goes through (schema + cross rules).
export function CheckStandbyEvent(ev) {
  ValidateStandbyEvent(ev);
  ValidateStandbyEventCross(ev);
  return ev;
}

// M4 (design §4): the follow-up caps — CI fixes per MR that go ahead without the owner, and consecutive follow-up
// failures (a branch that cannot be synced, a delivery that fails) after which every follow-up needs the owner.
export const CI_FIX_CAP = 3;
export const FOLLOW_UP_FAILURE_CAP = 3;
