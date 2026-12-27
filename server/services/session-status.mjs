// web/server/services/session-status.mjs
//
// Single source of truth for "is this session still live?" across the server.
// A suspended session has no PTY (idle auto-suspend freed it) but is NOT a
// terminal/ended session: it stays resumable via LazyRespawn and must not be
// counted, reconciled, auto-updated, or rendered as alive.
//
// Spec: docs/superpowers/specs/2026-11-11-session-idle-suspend-design.md §4 D7.

export function IsLiveSessionStatus_(status) {
  return status !== "stopped" && status !== "suspended";
}

export function IsTerminalSessionStatus_(status) {
  return !IsLiveSessionStatus_(status);
}