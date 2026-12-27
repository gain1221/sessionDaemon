// web/server/services/standby-approvals-work.mjs
//
// The M2–M4 work-item approval kinds (personal-assistant design §3.3 plans / M4 §3.1 follow-ups / M2.3 failed
// deliveries): what each kind binds (verify), what its choices take (checkParams) and what its decision records
// (execute). Split out of CreateApprovalService (standby-approvals.mjs) when that factory passed 1000 lines —
// the same split the fold itself took (standby-fold-helpers / standby-fold-memory, MR !810 review #6): the kind
// TABLE is all a new work-item approval kind needs, and the factory that dispatches it stays readable.
//
// 确定性代码,不调模型: pure construction and appends, same as the service it came from.

import { FollowUpInFlight } from "./standby-machine.mjs";
import { ArmedIntentEvents } from "./standby-fold-helpers.mjs";
import { GlDeliverRetryIntentId, WiFollowUpApprovedIntentId, WiGiveUpTriggerId } from "./standby-ids.mjs";

/** A work item's delivery given up (the owner's answer, or the approval's timeout): the item fails and the
 *  coordinator is woken to tell whoever asked. One shape for both producers. */
export function WiGiveUpEvents(wi, approval_id, now) {
  return [
    { type: "work_item_state", work_item_id: wi.work_item_id, to: "failed", reason: `delivery given up (${approval_id})`, wait: { kind: "delivery_given_up" } },
    {
      type: "trigger_fired",
      trigger_id: WiGiveUpTriggerId(wi.work_item_id, approval_id),
      request_id: wi.request_id,
      kind: "work_item_changed",
      note: `work item ${wi.seq} (${wi.work_item_id}): its delivery was given up — the branch stays local; tell the person`.slice(0, 500),
      at: now(),
    },
  ];
}

/**
 * The M2–M4 kinds' one entry per kind (review 810 #6), bound to the service's own `projection` and clock:
 * `plan` (approve / revise), `follow_up` (approve / decline) and `wi_deliver_failed` (retry / give_up). Each
 * entry says what its kind binds (verify), what its choices take (checkParams) and what its decision records
 * (execute — null when the choice is not one of its own, so the shared paths answer it).
 */
export function CreateWorkItemApprovalKinds({ projection, now }) {
  function VerifyWiDeliverFailed_(a, r) {
    // The bound object is the work item still waiting to be delivered.
    const wi = projection.Get().work_items?.[a.binding?.work_item_id];
    if (wi == null) return { changed: true, reason: "the work item is not on record" };
    if (wi.state !== "delivering") return { changed: true, reason: `the work item is ${wi.state}, not waiting for its delivery` };
    return { changed: false };
  }

  function VerifyFollowUp_(a, r) {
    // The bound object is a delivered item whose MR is still open (M4 §3.1).
    const wi = projection.Get().work_items?.[a.binding?.work_item_id];
    if (wi == null) return { changed: true, reason: "the work item is not on record" };
    if (wi.state !== "delivered") return { changed: true, reason: `the work item is ${wi.state}, no longer delivered` };
    const st = wi.deliverable?.mr?.state ?? null;
    if (st === "merged" || st === "closed") return { changed: true, reason: `its MR is ${st}` };
    if (FollowUpInFlight(projection.Get(), wi.work_item_id)) return { changed: true, reason: "another follow-up of this item is already on its way" };
    return { changed: false };
  }

  function VerifyPlan_(a, r) {
    // The bound object is the plan as recorded (design §3.3): every item still waiting for this answer.
    // A plan whose items moved on (dropped with an ended request, or already answered) is void. A person
    // message after the plan does NOT void it — the owner approves what they read.
    const plan = projection.Get().plans?.[a.binding?.plan_id];
    if (plan == null) return { changed: true, reason: "the plan is not on record" };
    if (plan.plan_hash !== a.binding?.plan_hash) return { changed: true, reason: "the plan on record differs from the one bound" };
    const moved = plan.items.filter((id) => projection.Get().work_items?.[id]?.state !== "proposed");
    if (moved.length > 0) return { changed: true, reason: `${moved.length} of the plan's work items are no longer waiting for approval` };
    return { changed: false };
  }

  // The plan's revise carries the owner's words for the coordinator (design §3.3); nothing else takes params.
  function PlanParams_({ choice, params }) {
    if (params == null) return null;
    if (choice !== "revise") return `${choice} takes no params`;
    const keys = Object.keys(params);
    if (keys.some((k) => k !== "note")) return "revise takes only params.note";
    // 400, not 500 (review 810 round 2): the landing path (PlanDecisionEvents_ below) records the note
    // trimmed to 400 — the gate and the landing must share one cap, so an over-cap note is refused here
    // with a clear error instead of being accepted and silently cut on the way to the coordinator.
    if (params.note != null && (typeof params.note !== "string" || params.note.length > 400)) return "params.note must be text of at most 400 characters";

    return null;
  }

  /** These kinds' choices carry nothing: a parameter is refused. */
  function NoParams_({ choice, params }) {
    return params == null ? null : `${choice} takes no params`;
  }

  function PlanDecisionEvents_({ a, choice, params, r, p, decided, approval_id }) {
    if (!((choice === "approve" || choice === "revise"))) return null; // not this kind's own choice: the shared paths below answer it
    const plan = p.plans?.[a.binding?.plan_id];
    if (plan == null) return null;
    const approve = choice === "approve";
    const note = typeof params?.note === "string" && params.note.trim() !== "" ? params.note.trim().slice(0, 400) : null;
    const events = [
      ...decided,
      { type: "approval_executed", approval_id, result: "accepted", detail: { note: approve ? "the owner approved the plan" : "the owner asked for a revised plan" } },
    ];
    for (const id of plan.items) {
      if (p.work_items?.[id]?.state !== "proposed") continue;
      events.push({
        type: "work_item_state",
        work_item_id: id,
        to: approve ? "queued" : "dropped",
        reason: approve ? `plan approved (${approval_id})` : `the owner asked for a revised plan (${approval_id})`,
      });
      // M2.2 (design §5.1): the approval IS the go — each item's workspace is prepared by its own intent,
      // recorded in this same batch so an approval never lands without its work (and vice versa).
      if (approve) {
        events.push(
          ...ArmedIntentEvents({ intent_id: `wi_prepare:${id}`, kind: "wi_prepare", request_id: r.request_id, params: { work_item_id: id }, batch_key: `wi_prepare:${id}` }),
        );
      }
    }
    if (!approve) {
      // Back to the coordinator with the owner's words, like triage's return (an approval_result wakes it).
      events.push({
        type: "trigger_fired",
        trigger_id: `revise:${approval_id}`,
        request_id: r.request_id,
        kind: "approval_result",
        note: `the owner asked to revise the plan${note != null ? `: ${note}` : ""}`,
        at: now(),
      });
    }
    return events;
  }

  function FollowUpDecisionEvents_({ a, choice, params, r, p, decided, approval_id }) {
    if (!((choice === "approve" || choice === "decline"))) return null; // not this kind's own choice: the shared paths below answer it
    const wi = p.work_items?.[a.binding?.work_item_id];
    if (wi == null) return null;
    const approve = choice === "approve";
    const events = [
      ...decided,
      { type: "approval_executed", approval_id, result: "accepted", detail: { note: approve ? "the owner allowed the follow-up" : "the owner declined the follow-up" } },
    ];
    if (approve) {
      const intent_id = WiFollowUpApprovedIntentId(wi.work_item_id, approval_id);
      events.push(
        { type: "work_item_follow_up", work_item_id: wi.work_item_id, source: "approved", because: String(a.binding.because ?? "").slice(0, 300) || approval_id, message: a.binding.message, ...(a.binding.ci === true ? { ci: true } : {}), ...(typeof a.binding.foreign_head === "string" ? { allow_head: a.binding.foreign_head } : {}) },
        ...ArmedIntentEvents({ intent_id, kind: "wi_follow_up", request_id: r.request_id, params: { work_item_id: wi.work_item_id }, batch_key: intent_id }),
      );
    }
    events.push({
      type: "trigger_fired",
      trigger_id: `follow_up:${approval_id}`,
      request_id: r.request_id,
      kind: "approval_result",
      note: approve ? `the owner allowed the follow-up of work item ${wi.seq} — it starts now` : `the owner declined the follow-up of work item ${wi.seq} — do not change the MR for it`,
      at: now(),
    });
    return events;
  }

  function WiDeliverFailedDecisionEvents_({ a, choice, params, r, p, decided, approval_id }) {
    if (!((choice === "retry" || choice === "give_up"))) return null; // not this kind's own choice: the shared paths below answer it
    const wi = p.work_items?.[a.binding?.work_item_id];
    if (wi == null) return null;
    const events = [
      ...decided,
      { type: "approval_executed", approval_id, result: "accepted", detail: { note: choice === "retry" ? "the owner chose to retry the delivery" : "the owner gave up the delivery" } },
    ];
    if (choice === "retry") {
      const intent_id = GlDeliverRetryIntentId(wi.work_item_id, approval_id);
      events.push(
        ...ArmedIntentEvents({ intent_id, kind: "gl_deliver", request_id: r.request_id, params: { work_item_id: wi.work_item_id }, batch_key: intent_id }),
      );
    } else {
      events.push(...WiGiveUpEvents(wi, approval_id, now));
    }
    return events;
  }

  return Object.freeze({
    plan: { verify: VerifyPlan_, checkParams: PlanParams_, execute: PlanDecisionEvents_ },
    follow_up: { verify: VerifyFollowUp_, checkParams: NoParams_, execute: FollowUpDecisionEvents_ },
    wi_deliver_failed: { verify: VerifyWiDeliverFailed_, checkParams: NoParams_, execute: WiDeliverFailedDecisionEvents_ },
  });
}
