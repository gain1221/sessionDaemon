// web/server/services/auto-update-busy-helpers.mjs
//
// Pure busy-status helpers for the auto-update installer. These helpers keep
// read-only /api/busy formatting separate from installer state transitions.

export function AnyBusy_(gates) {
  return gates.team_active || gates.headless_active || gates.long_task_active || gates.standby_active || gates.pty_running || gates.subagent_active;
}

export function GateBlockReason_(gates) {
  if (gates.team_active) return "team-active";
  if (gates.headless_active) return "headless-active";
  if (gates.long_task_active) return "long-task-active";
  // Standby (issue #49): a wake in flight or a work intent awaiting an external call — counted only while it
  // is actually waiting on the outside world (standby-service.mjs Busy), so cancels and notices never hold
  // an install back (design §4.14).
  if (gates.standby_active) return "standby-active";
  if (gates.pty_running) return "pty-running";
  if (gates.subagent_active) return "subagent-active";
  return null;
}

export function FormatBusyStatus_(gates, opts = {}) {
  const busy = AnyBusy_(gates);
  return {
    busy,
    gates,
    scanner_disabled: opts.scanner_disabled === true,
    min_quiet_secs: Math.floor((opts.sticky_running_ms || 0) / 1000),
    last_activity_ts: busy ? opts.now_fn() : null,
  };
}
