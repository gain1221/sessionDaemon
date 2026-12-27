// web/server/services/standby-fold-helpers.mjs
//
// What every part of the standby fold shares — ApplyStandbyEvent's own switch (standby-state.mjs) and the
// domain tables beside it (standby-fold-*.mjs): the fold's error type, the terminal set, the day roll and
// the record lookups that refuse an impossible stream. All pure over the projection; nothing here reads a
// clock or the disk.

import { TERMINAL_REQUEST_STATES } from "./standby-events.mjs";

// Unknown event types (and impossible streams) throw StandbyFoldError: in a re-fold that is a fault (§4.3),
// never a skip.
export class StandbyFoldError extends Error {}

export const TERMINAL = (s) => TERMINAL_REQUEST_STATES.has(s);

// The daily usage counters (§4.16) roll at the UTC day boundary of the events themselves: whatever
// increments them may be the first event past midnight, so the reset lives in the fold — never in a writer's
// memory of "the first wake of the day", which would wipe counters accrued after midnight but before it ran.
// usage_recorded remains the external setter (the service API, m1-t13).
export const RollUsageDay_ = (p, ts) => {
  if (typeof ts !== "string" || ts.length < 10) return; // a raw fold without the log's stamp skips the day logic
  const day = ts.slice(0, 10);
  if (p.usage.day !== day) p.usage = { day, wakes: 0, dispatches: 0, cost_usd: 0 };
};

// An intent is armed by TWO events that never come apart — it is recorded (intent_recorded, with what it will
// do) and it is pending (intent_state: the executor picks it up). One builder for every producer (review 810 #8:
// the pair was copied at each of them, and a field added to one event meant a change at every copy). The intent
// id's own make-up stays each producer's: it is what the logs and the idempotency keys name.
export function ArmedIntentEvents({ intent_id, kind, request_id, params, batch_key }) {
  return [
    { type: "intent_recorded", intent_id, kind, request_id, params, batch_key },
    { type: "intent_state", intent_id, to: "pending" },
  ];
}

// The record a request-scoped event names must exist: an event about an unknown record is a fault.
export function Request_(p, id) {
  const r = p.requests[id];
  if (!r) throw new StandbyFoldError(`event refers to an unknown request: ${id}`);
  return r;
}

export function Approval_(p, id) {
  const a = p.approvals[id];
  if (!a) throw new StandbyFoldError(`event refers to an unknown approval: ${id}`);
  return a;
}

export function GreaterPosition(a, b) {
  return a.segment > b.segment || (a.segment === b.segment && a.seq > b.seq);
}
