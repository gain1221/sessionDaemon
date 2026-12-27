// web/server/services/standby-fold-schedules.mjs
//
// The fold's scheduled-task and suggestion domain (M6): per task its arm/pause/slot state and today's fires
// (the schedule's own local day), the suggestions (issues assigned to the owner) with their per-project
// cursors and today's count. One handler table keyed by event type — ApplyStandbyEvent (standby-state.mjs)
// looks the type up here before its own switch.
//
// Each handler is the case body it replaces: `(p, ev)` over the projection, mutating it. Like the rest of
// the fold it is a PURE FUNCTION OF THE EVENTS — no clock, no disk.

// A schedule's row, created on its first mention: not armed, not paused, no slot fired yet.
const Schedule_ = (p, schedule_id) => (p.schedules[schedule_id] ??= { armed_at: null, paused: false, last_slot: null });

// schedule_fired / schedule_skipped: one slot of the rule's calendar, taken or passed over.
function ScheduleSlot_(p, ev) {
  const s = Schedule_(p, ev.schedule_id);
  if (s.last_slot == null || ev.slot > s.last_slot) s.last_slot = ev.slot;
  if (ev.type === "schedule_fired") {
    s.last_request_id = ev.request_id;
    s.last_fired_at = ev.at;
    // The schedule's own local day (review fix); older events carry none → their UTC day.
    const day = ev.day ?? ev.at.slice(0, 10);
    if (p.schedule_day.day !== day) p.schedule_day = { day, count: 0 };
    p.schedule_day.count += 1;
  } else {
    s.skipped_slot = ev.slot;
  }
}

export const FOLD_SCHEDULES = {
  suggestion_recorded(p, ev) {
    p.suggestions[ev.suggestion_id] = { suggestion_id: ev.suggestion_id, project: ev.project, iid: ev.iid, title: ev.title, url: ev.url ?? null, author_name: ev.author_name ?? null, body: ev.body ?? null, at: ev.at, state: "open", request_id: null };
    const day = ev.day ?? ev.at.slice(0, 10);
    if (p.suggest.day.day !== day) p.suggest.day = { day, count: 0 };
    p.suggest.day.count += 1;
  },
  suggestion_decided(p, ev) {
    const s = p.suggestions[ev.suggestion_id];
    if (s != null) {
      s.state = ev.choice === "accept" ? "accepted" : "dismissed";
      s.request_id = ev.request_id ?? null;
      s.decided_at = ev.at;
      s.auto = ev.auto === true;
    }
  },
  suggest_cursor(p, ev) {
    const cur = p.suggest.cursors[ev.project] ?? "";
    if (ev.after > cur) p.suggest.cursors[ev.project] = ev.after;
  },
  schedule_armed(p, ev) {
    const s = Schedule_(p, ev.schedule_id);
    s.armed_at = ev.at;
    s.paused = false;
    // The rule armed (cron + time zone): a different live rule re-arms (review fix — an edited rule never fires a
    // slot of the old one's past). Absent on older events: kept as it was.
    if (ev.fingerprint != null) s.fingerprint = ev.fingerprint;
  },
  schedule_paused(p, ev) {
    const s = Schedule_(p, ev.schedule_id);
    s.paused = true;
  },
  schedule_fired: ScheduleSlot_,
  schedule_skipped: ScheduleSlot_,
};
