// web/server/services/node-events-schema.mjs
// Single source of truth for the cross-node-access node-events wire schema
// (spec §5.2 事件镜像 + §3 双平面 + builder-decision D3: the wire schema
// lives in the OUTER repo; relay stores the content opaque).
//
// This whitelist is the mirror-publisher filter (plan addendum #3). The
// per-connection on-connect unicasts (data / structured-event / session-list
// / server-hello / ui-prefs-snapshot) and the /v3-carried session content
// are deliberately NOT mirrored — the ≤1-publish iron law means a node
// publishes each user-facing event at most once on the node-events channel,
// never in addition to a local emit. Only broadcast-type events that a node
// would emit once to its own browser are mirrored.

export const NODE_EVENT_TYPES = new Set([
  // Session lifecycle (broadcast once to local browser → mirror once)
  "session-created",
  "session-ended",
  "session-deleted",
  "session-respawned",
  "session-renamed",
  "session-updated",
  // Per-session runtime state
  "status",
  "feature-update",
  "attachment-update",
  "shells-state",
  // Agent Teams
  "team-created",
  "team-dissolved",
  "team-member-added",
  "team-lead-changed",
  "team-meta-changed",
  "team-task-updated",
  "team-task-removed",
  // Auto-update banner
  "update-downloading",
  "update-download-progress",
  "update-staged",
  "update-installing",
  "update-countdown",
  "update-cancelled",
  "update-applied",
  "update-install-rejected",
  "auto-update-scanner-disabled",
  // UI prefs broadcast
  "ui-prefs-changed",
  // Standby assistant hint (personal-assistant M1): the viewer refetches the remote node's /api/standby*
  "standby-changed",
  // Meta routing type (GREEN #1): carries { local_sid, server_session_id }
  // in plaintext so machine A's browser can map machine B's local sid →
  // the canonical server session id it should display.
  "session-lifecycle-meta",
]);

// Cross-node replay subset (P1): the ONLY types the node-view consumer pulls
// when rebuilding a machine's fold from the relay stream. Deliberately
// excludes:
//   - "status" — highest-volume type (200k+ rows/machine) and already covered
//     by the target node's authoritative GET /api/sessions;
//   - request/reply events (session-snapshot / history-reply / *-reply /
//     dialog-state / shell-output) — on-demand replies, never fold state;
//   - pass-through broadcasts (feature-update / attachment-update /
//     shells-state / team-* / update-*) — covered by authoritative session
//     rows or the session-switch snapshot reply.
// Consumed by node-view-consumer.mjs as the relay `types=` filter.
export const NODE_EVENT_REPLAY_TYPES = new Set([
  "session-created",
  "session-updated",
  "session-ended",
  "session-deleted",
  "session-renamed",
  "session-respawned",
  "ui-prefs-changed",
  "session-lifecycle-meta",
]);

// Types whose application advances the per-machine folded watermark. Replay
// types + status: status is folded live (and thus must advance the cursor)
// even though it is never replayed.
export const NODE_EVENT_FOLD_TYPES = new Set([
  ...NODE_EVENT_REPLAY_TYPES,
  "status",
]);

/**
 * Publisher-side guard for a node-event item. Lenient by design — the relay
 * is the final validator. Returns true iff:
 *   - evt is a non-null, non-array object
 *   - evt.type is a string in NODE_EVENT_TYPES
 *   - evt.payload OR evt.content is an object (either key accepted — the
 *     publisher's internal shape uses `content` on the wire, but callers
 *     may produce `payload` first; we accept both)
 *   - evt.sessionId, if present, is a string
 *
 * Everything else passes through; the relay enforces the wire contract.
 *
 * @param {unknown} evt
 * @returns {boolean}
 */
export function ValidateNodeEvent_(evt) {
  if (typeof evt !== "object" || evt === null || Array.isArray(evt)) return false;
  if (typeof evt.type !== "string" || !NODE_EVENT_TYPES.has(evt.type)) return false;
  const hasPayload =
    "payload" in evt && typeof evt.payload === "object" && evt.payload !== null;
  const hasContent =
    "content" in evt && typeof evt.content === "object" && evt.content !== null;
  if (!hasPayload && !hasContent) return false;
  if ("sessionId" in evt && typeof evt.sessionId !== "string") return false;
  return true;
}

/**
 * Build a node-events wire item. Matches relay MR ① POST /v1/node-events
 * events[] item shape: keys are { type, content, sessionId?, localId? }.
 * `content` carries the opaque (E2E-encrypted from the consumer's POV)
 * payload; this builder does not encrypt — it only shapes. `sessionId` is
 * omitted entirely when null/undefined so the JSON shape is stable.
 *
 * @param {string} type        must be a member of NODE_EVENT_TYPES
 * @param {string|null|undefined} sessionId  optional routing key
 * @param {object} payload    opaque content blob
 * @returns {{type: string, content: object, sessionId?: string}}
 */
export function BuildNodeEvent_(type, sessionId, payload) {
  const event = { type, content: payload };
  if (sessionId != null) event.sessionId = sessionId;
  return event;
}
