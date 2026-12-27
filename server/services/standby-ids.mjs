// web/server/services/standby-ids.mjs
//
// The intent ids and trigger ids of the work-item family, as named constructors (review 810 #2, round 2 — the
// same drift standby-review-trigger.mjs ended for review comments): the ids' literal shapes are load-bearing —
// gl_deliver's (item, wake) pair decides, a crash replay must not repeat an arm — and the shapes used to be
// hand-rolled template strings scattered over four files, two of them mirror images of each other
// (wi_follow_up is item:wake:i where wi_input is wake:item:i). Whoever changed one of them could not see from
// the code who else had to agree; every constructor here is the one place its shape is now stated, and the
// formats are kept byte-identical to the hand-rolled ones (the logs on disk and the tests both pin them).
//
// Pure and dependency-free on purpose: standby-commit, the wi intents, the approvals work kinds and the
// work-item service all import it, so it may import none of them.

/** The delivery intent of one work item's round (M2.3): the item and the wake that prompted it. */
export function GlDeliverIntentId(work_item_id, wake_id) {
  return `gl_deliver:${work_item_id}:${wake_id}`;
}

/** The follow-up intent of one item's i-th work of a wake (M4) — item first, then the wake. */
export function WiFollowUpIntentId(work_item_id, wake_id, idx) {
  return `wi_follow_up:${work_item_id}:${wake_id}:${idx}`;
}

/** The input intent of a wake's i-th answer to an item (M2) — the wake first, then the item: the historical
 *  mirror of WiFollowUpIntentId's order, kept byte-for-byte (the logs and the tests pin it). */
export function WiInputIntentId(wake_id, work_item_id, idx) {
  return `wi_input:${wake_id}:${work_item_id}:${idx}`;
}

/** The spawn intent of a work item (M2.2) — the item alone. */
export function WiSpawnIntentId(work_item_id) {
  return `wi_spawn:${work_item_id}`;
}

/** The follow-up intent an APPROVAL starts (M4): the approval's own id, never colliding with a wake's. */
export function WiFollowUpApprovedIntentId(work_item_id, approval_id) {
  return `wi_follow_up:${work_item_id}:approved:${approval_id}`;
}

/** The re-armed delivery intent of an approval's retry (M2.3). */
export function GlDeliverRetryIntentId(work_item_id, approval_id) {
  return `gl_deliver:${work_item_id}:retry:${approval_id}`;
}

/** The work-item trigger id of `key` — one prefix every work-item trigger shares. */
export function WorkItemTriggerId(work_item_id, key) {
  return `wi:${work_item_id}:${key}`;
}

/** The trigger id of a work item's delivery given up (its shape: the approval that gave it up). */
export function WiGiveUpTriggerId(work_item_id, approval_id) {
  return `wi:${work_item_id}:deliver-given-up:${approval_id}`;
}
