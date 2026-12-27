/**
 * WebSocket message type constants and helpers.
 * Single source of truth — no hardcoded strings elsewhere.
 */

import { randomUUID } from "node:crypto";

export const MSG = {
  // Client → Server
  INPUT: "input",
  // input-submit: whole-line submit from the structured input box (§4.6).
  // Unlike `input` (raw keystroke passthrough), the server applies submit
  // semantics via SubmitText_ (paste-threshold split + delayed \r).
  INPUT_SUBMIT: "input-submit",
  // session-auto-submit: post-import handoff draft (spec 2026-12-11 §4.3).
  // Enqueue-only — activation owns the spawn; delivery is readiness-gated.
  SESSION_AUTO_SUBMIT: "session-auto-submit",
  RESIZE: "resize",
  FEATURE: "feature",
  SESSION_CREATE: "session-create",
  SESSION_STOP: "session-stop",
  SESSION_DELETE: "session-delete",
  SESSION_SWITCH: "session-switch",
  SESSION_ACTIVATE: "session-activate",
  SESSION_RESTORE: "session-restore",
  SESSION_RENAME: "session-rename",
  INPUT_FOCUS: "input-focus",
  // dialog-respond: native-bubble dialog answer channel (spec 2026-09-15
  // §5.3). { session_id, request_id, response } — response is one of three
  // shapes (see the CLIENT_TYPES field inventory below). ParseClientMessage
  // stays a type-only whitelist parser: the response shape passes through
  // transparently; validation + keystroke translation live in
  // HandleDialogRespond (services/dialog-response.mjs).
  DIALOG_RESPOND: "dialog-respond",
  // agent-reconcile-request: { session_id, agent_ids: string[] } — roster
  // 权威对账请求(D3)。client 声明「对这些 agent 我有疑问」,server 从
  // session.db 现算权威 8 键条目并恰回一帧 agent-reconcile-reply。
  // ParseClientMessage 保持 type-only 白名单解析:载荷透传,校验截断在
  // HandleAgentReconcile(ws/session-handlers.mjs)。
  AGENT_RECONCILE_REQUEST: "agent-reconcile-request",
  // shell-output-request: { session_id, task_id, offset, req_seq } — bubble
  // shells panel output read (spec 2026-10-15 bubble-shells-entry §5.2).
  // offset -1 = tail. The path comes ONLY from the server's shells cache.
  SHELL_OUTPUT_REQUEST: "shell-output-request",
  // shell-kill: { session_id, task_id, intent_id } — stop one running
  // local_bash via OSC 9996 kill_task (§5.3). Answered by shell-kill-ack.
  SHELL_KILL: "shell-kill",
  // client-interests: { sessions: string[] } — 客户端声明当前查看的会话集合
  // (spec 2026-10-11 §4.2.1). replace 语义:每次声明替换全量。cap 64。
  // 旧服务端不携带 session_filter capability → 旧客户端不声明 → 全量降级。
  CLIENT_INTERESTS: "client-interests",
  // interrupt: { session_id, intent_id, run_owner, run_id, key, budget_ms }
  // — turn-scoped stop (2026-10-14 interrupt spec §6.2). key ∈ esc|ctrl_c|
  // button; validated in services/run-control.mjs HandleInterrupt.
  INTERRUPT: "interrupt",

  // Server → Client
  DATA: "data",
  // structured-event: batched (16ms) OSC 9997 tap output. Dual-mode
  // rendering: structured-mode clients consume it as the transcript stream;
  // xterm-fallback clients ignore it.
  STRUCTURED_EVENT: "structured-event",
  STATUS: "status",
  // interrupt-ack: { session_id, intent_id, run_owner, run_id,
  // target_turn_id, result } — sent ONLY to the requesting socket.
  INTERRUPT_ACK: "interrupt-ack",
  SESSION_CREATED: "session-created",
  // session-draft: { session_id, draft } — S→C ONLY, unicast to the socket that
  // created the session (spec 2026-11-11 §4.4). Carries a migration handoff
  // brief for the client composer; never broadcast, never persisted.
  SESSION_DRAFT: "session-draft",
  SESSION_ENDED: "session-ended",
  SESSION_DELETED: "session-deleted",
  SESSION_RESPAWNED: "session-respawned",
  // input-wake: { session_id, submission_id, phase: "queued"|"delivered"|"failed" }
  // S→C broadcast while a suspended session is being woken for an input-submit
  // (spec 2026-11-12-suspended-send-wake §3 D1). Ephemeral UI state only.
  INPUT_WAKE: "input-wake",
  SESSION_LIST: "session-list",
  SESSION_SNAPSHOT: "session-snapshot",
  // snapshot-unavailable: { session_id, reason: "not-found" | "error" } —
  // HandleSessionSwitch 的「永不静默」终态应答(MR-1 spec §5.2)。
  SNAPSHOT_UNAVAILABLE: "snapshot-unavailable",
  SESSION_SUPERSEDED: "session-superseded",
  SESSION_RENAMED: "session-renamed",
  // session-status-snapshot: { sessions: [{session_id, status, bg, agents}] }
  // Pushed to a client on WS connect so reconnecting browsers get the
  // authoritative bg/agents without depending on catching mid-stream
  // status broadcasts. See ws/connection.mjs.
  SESSION_STATUS_SNAPSHOT: "session-status-snapshot",
  // attachment-update (spec 2026-09-23 §4.4): { session_id, action: "added" |
  // "removed", attachment: manifest-entry } — Server → Client ONLY, never in
  // CLIENT_TYPES (no C→S direction). Multi-tab sync accelerator built by
  // MakeAttachmentUpdateMessage; the truth source stays the HTTP manifest +
  // GET endpoints, so a missed frame cannot strand the client.
  ATTACHMENT_UPDATE: "attachment-update",
  // dialog-state: { session_id, request_id | null } — stale dialog-respond 被
  // 丢弃时向该 ws 推回的权威 dialog 存活帧(洞②自愈)。request_id = tap 侧
  // 当前 open dialog;null = 无 open。仅纠偏幽灵,不携带 payload。
  DIALOG_STATE: "dialog-state",
  // agent-reconcile-reply: { session_id, agents: 8键[] } — S→C ONLY,不入
  // CLIENT_TYPES(ATTACHMENT_UPDATE/DIALOG_STATE 同规)。agents 为
  // SessionDb.ReadAgentsState_ 产出的权威条目,verbatim 透传;空数组 =
  // DB 对全集无 own-task 事实。
  AGENT_RECONCILE_REPLY: "agent-reconcile-reply",
  // shells-state: { session_id, shells, shell_control, stale } — whole-block
  // replace of the session's shells list (§5.1). Entries never carry the
  // output path.
  SHELLS_STATE: "shells-state",
  // shell-output: { session_id, task_id, req_seq, offset, next_offset, data,
  // size, head_truncated } | { ..., error: "unavailable" | "gone" } (§5.2).
  SHELL_OUTPUT: "shell-output",
  // shell-kill-ack: { session_id, task_id, intent_id, result } — to the
  // requesting ws only (§5.3).
  SHELL_KILL_ACK: "shell-kill-ack",
  // error: { message } — handler 层参数/校验失败应答(team 侧另带 original_type)。
  ERROR: "error",
  // session-updated: { session_id, session } — 标题/会话对象变更广播(session-title)。
  SESSION_UPDATED: "session-updated",
  // dispatch-event: { parent_id, child_id, kind, data, at } — S→C,会话派发
  // 编排(2026-11-07 §4.3)。子会话阈值事件(child_exit/auq_pending/
  // auq_resolved/prompt_failed)推浏览器左栏状态点。树结构不依赖本事件 ——
  // SESSION_LIST 快照的 parent_session_id 对账才是真相源(断线重连铁律)。
  DISPATCH_EVENT: "dispatch-event",
  // feature-update: { session_id, features } — 权限开关等特性变更广播。
  FEATURE_UPDATE: "feature-update",
  // provider-list: { …provider payload } — 模型列表推送(provider.mjs)。
  PROVIDER_LIST: "provider-list",

  // Agent Teams — Client → Server
  TEAM_CREATE: "team-create",
  TEAM_DISSOLVE: "team-dissolve",
  TEAM_LIST: "team-list",
  TEAM_TASKS_LIST: "team-tasks-list",
  TEAM_TASK_CREATE: "team-task-create",
  TEAM_REASSIGN_LEAD: "team-reassign-lead",

  // Agent Teams — Server → Client
  TEAM_CREATED: "team-created",
  TEAM_DISSOLVED: "team-dissolved",
  TEAM_LIST_SNAPSHOT: "team-list-snapshot",
  TEAM_MEMBER_ADDED: "team-member-added",
  TEAM_LEAD_CHANGED: "team-lead-changed",
  TEAM_TASKS_SNAPSHOT: "team-tasks-snapshot",
  TEAM_TASK_UPDATED: "team-task-updated",
  TEAM_TASK_REMOVED: "team-task-removed",
  TEAM_META_CHANGED: "team-meta-changed",

  // Auto-update — Client → Server
  UPDATE_DEFER: "update-defer",
  // update-install-now: { force?: boolean } — when force === true, the client
  // is requesting a "Force Install" override after the staged artifact has been
  // blocked by active agents for ≥1h (spec 2026-06-08 §7.6). The server
  // re-validates age and gate state before honoring force; otherwise it replies
  // with an update-install-rejected message. ParseClientMessage is a type-only
  // whitelist parser, so the optional `force` field passes through transparently.
  UPDATE_INSTALL_NOW: "update-install-now",
  UPDATE_STATUS: "update-status",

  // Auto-update — Server → Client
  SERVER_HELLO: "server-hello",
  UPDATE_DOWNLOADING: "update-downloading",
  // update-download-progress: { version, received, total } — throttled live
  // progress during a download (every ~500ms) so the web banner can show
  // % and speed. total may be 0 when unknown; the banner falls back to
  // a raw-bytes display in that case.
  UPDATE_DOWNLOAD_PROGRESS: "update-download-progress",
  UPDATE_STAGED: "update-staged",
  UPDATE_INSTALLING: "update-installing",
  UPDATE_COUNTDOWN: "update-countdown",
  // update-cancelled.reason values include "user-deferred", "input-detected",
  // "no-staged-artifact", "spawn-failed", "staging-vanished", and (per spec
  // 2026-06-08 §3 / §7.3) "gate-reactivated" — emitted when an active gate
  // (team / headless / pty / subagent) re-engages mid-countdown.
  UPDATE_CANCELLED: "update-cancelled",
  UPDATE_DEFERRED_BLOCKED: "update-deferred-blocked",
  UPDATE_APPLIED: "update-applied",
  // Spec 2026-06-08 §3 / §12.1: server rejects an inbound update-install-now
  // (typically a force=true request) when truth-check fails. Reasons:
  //   "force-too-early"     — staged_at age < 1h (BLOCKED_FORCE_INSTALL_AFTER_MS)
  //   "no-active-gates"     — force was sent but no gate is actually busy
  //   "already-installing"  — installer is already in `installing` state (idempotency)
  UPDATE_INSTALL_REJECTED: "update-install-rejected",
  // Spec 2026-06-08 §3 / §12.1: subagent-busy scanner failed to initialize or
  // the agent-busy directory is unwritable. fail-CLOSED: HasActive() returns
  // true forever, auto-install is paused, manual install still works. The
  // banner shows a red alert. `reason` is a free-form diagnostic string.
  AUTO_UPDATE_SCANNER_DISABLED: "auto-update-scanner-disabled",

  // Canon client-configs sync — Server → Client
  // canon-sync-progress: { stage: "started"|"completed"|"failed", detail? }
  // Emitted after a successful browser device-flow login when the server
  // auto-syncs ~/.claude/settings.json from canon. stage="started" fires
  // before the HTTP call; "completed"/"failed" fires after.
  CANON_SYNC_PROGRESS: "canon-sync-progress",

  // UI prefs — Client → Server
  UI_PREFS_GET: "ui-prefs-get",
  UI_PREFS_UPDATE: "ui-prefs-update",

  // UI prefs — Server → Client
  UI_PREFS_SNAPSHOT: "ui-prefs-snapshot",
  UI_PREFS_CHANGED: "ui-prefs-changed",

  // Agent registry — Server → Client (external-write reconcile: agents dir
  // changed on disk → clients re-fetch /api/agents)
  AGENTS_CHANGED: "agents-changed",
  // local-config-changed: S→C only (local Claude config mode). Broadcast after
  // a successful hot-reload of ~/.claude/settings.json so open pages refresh
  // their auth/model state without restarting. Payload:
  // { ok, base_url, key_alias, models_source, config_error, changed_at }.
  LOCAL_CONFIG_CHANGED: "local-config-changed",
  // standby-changed: a standby agent's state moved (personal-assistant design §6.11, M1). A hint only —
  // the assistant page refetches GET /api/standby*; a missed hint heals on the page's own periodic refetch.
  STANDBY_CHANGED: "standby-changed",
  // standby-stream: 智能伙伴唤醒进行中的回复流式片段（S→C）。text 是到目前为止生成的完整回复文本（非增量）；
  // done=true 表示本次唤醒结束（随后由 standby-changed 提示刷新出正式写入的回复）。仅在本地连接广播。
  STANDBY_STREAM: "standby-stream",
  // standby-open: the desktop companion was clicked — the page opens that request (and, for a work item, its
  // session). Server → Client (desktop-pet design §5).
  STANDBY_OPEN: "standby-open",

  // Wheel debug — Client → Server (issue #323)
  // Client drains its in-memory anomaly ring (buffer.active.type transitions
  // + wheel-handler gate drops) to the server, which appends to
  // ~/.sessionDae/wheel-debug.log. Zero traffic in healthy state.
  WHEEL_DEBUG_EVENT: "wheel-debug-event",

  // Bubble history backfill — Client → Server (spec 2026-09-16 §5.2)
  // { session_id, cursor?: string | null, anchor_id?: string } — bootstrap
  // (top-trigger) sends cursor absent/null + anchor_id (oldest event id in
  // the client table); continuation returns the server-issued cursor token.
  // ParseClientMessage stays a type-only whitelist parser: the payload fields
  // pass through transparently; validation lives in HandleHistoryRequest
  // (ws/session-handlers.mjs) → ProcessHistoryRequest_ (services/session-history.mjs).
  HISTORY_REQUEST: "history-request",
  // Bubble history backfill — Server → Client (spec 2026-09-16 §5.2).
  // { session_id, events: StructuredEvent[] (chrono order), cursor: string | null,
  //   has_more: boolean, reached_begin: boolean,
  //   reason?: "log-missing" | "anchor-not-found" }   // terminal shape only
  // Built by MakeHistoryReplyMessage.
  HISTORY_REPLY: "history-reply",

  // Cross-node access — socket.io channel names (NOT web-WS client message
  // types). These are used as socket.io event names by the relay machine
  // socket listener and the consumer emit on the user-scoped node-events
  // channel. They MUST NOT be added to the CLIENT_TYPES set below —
  // ParseClientMessage is a web-WS-only whitelist and never sees these.
  // node-input: reverse-input channel (machine consumer → machine owner).
  NODE_INPUT: "node-input",
  // node-event-publish: machine→relay publish event name.
  NODE_EVENT_PUBLISH: "node-event-publish",
};

/**
 * Whitelist of valid client→server message types.
 *
 * Field inventory for each type:
 *   session-create: { name, workspace, features, agent? }
 *   session-stop/delete/switch/activate: { session_id }
 *   session-restore: { sessions: [...] }
 *   session-rename: { session_id, name }
 *   input: { session_id, data }
 *   input-submit: { session_id, text }   // 整行提交(§4.6)
 *   input-focus: { session_id }
 *   dialog-respond: { session_id, request_id, response }
 *     // response := { kind: 'select', index, input?: string }            // input 仅 input 型选项自由文本(R1)
 *                  | { kind: 'form', action: 'accept' | 'decline', values } // elicitation 表单(decline = 独立拒绝)
 *                  | { kind: 'abort' }                                     // Ctrl-C 翻译(§5.3)
 *   history-request: { session_id, cursor?: string | null, anchor_id?: string }
 *     // bubble history backfill(spec 2026-09-16 §5.2):首拉带 anchor_id(客户端表内最老
 *     // 事件 id),续拉回传服务端签发 cursor。type-only 白名单:载荷透传,校验在
 *     // HandleHistoryRequest(ws/session-handlers.mjs)→
 *     // ProcessHistoryRequest_(services/session-history.mjs)
 *   agent-reconcile-request: { session_id, agent_ids: string[] }
 *     // roster 权威对账请求(spec 2026-09-23 §4 D3):type-only 白名单,载荷
 *     // 透传,校验/256 截断在 HandleAgentReconcile(ws/session-handlers.mjs)
 *   structured-event: { session_id, events: StructuredEvent[] }  // S→C,9997 tap 16ms 批
 *   resize: { session_id, cols, rows }
 *   feature: { session_id, key, value }
 */
const CLIENT_TYPES = new Set([
  MSG.INTERRUPT,
  MSG.INPUT,
  MSG.RESIZE,
  MSG.FEATURE,
  MSG.SESSION_CREATE,
  MSG.SESSION_STOP,
  MSG.SESSION_DELETE,
  MSG.SESSION_SWITCH,
  MSG.SESSION_ACTIVATE,
  MSG.SESSION_RESTORE,
  MSG.SESSION_RENAME,
  MSG.INPUT_FOCUS,
  // Structured rendering — whole-line submit (§4.6)
  MSG.INPUT_SUBMIT,
  // Post-import handoff draft (spec 2026-12-11 §4.3)
  MSG.SESSION_AUTO_SUBMIT,
  // Native-bubble dialog answer channel (spec 2026-09-15 §5.3)
  MSG.DIALOG_RESPOND,
  // Agent Teams
  MSG.TEAM_CREATE,
  MSG.TEAM_DISSOLVE,
  MSG.TEAM_LIST,
  MSG.TEAM_TASKS_LIST,
  MSG.TEAM_TASK_CREATE,
  MSG.TEAM_REASSIGN_LEAD,
  // Auto-update
  MSG.UPDATE_DEFER,
  MSG.UPDATE_INSTALL_NOW,
  MSG.UPDATE_STATUS,
  // UI prefs
  MSG.UI_PREFS_GET,
  MSG.UI_PREFS_UPDATE,
  // Wheel debug (issue #323)
  MSG.WHEEL_DEBUG_EVENT,
  // Bubble history backfill (spec 2026-09-16 §5.2)
  MSG.HISTORY_REQUEST,
  // Roster 权威对账请求 (spec 2026-09-23 §4 D3) — S→C reply 不入此表
  MSG.AGENT_RECONCILE_REQUEST,
  // Client interests declaration (spec 2026-10-11 §4.2.1)
  MSG.CLIENT_INTERESTS,
  // Bubble shells panel (spec 2026-10-15 §5.4)
  MSG.SHELL_OUTPUT_REQUEST,
  MSG.SHELL_KILL,
]);

/**
 * Client→server control message types that carry NO session_id and may
 * therefore be dispatched session-less through the B-side node-input bridge
 * (cross-node remote session-create, debt ③-1). The bridge pools them under
 * a per-origin-machine key ("machine:<id>") instead of a session key; every
 * other session-less message type stays dropped at the bridge guards — this
 * set IS the trust boundary for session-less remote input.
 */
export const SESSIONLESS_CLIENT_TYPES = new Set([
  MSG.SESSION_CREATE,
  MSG.TEAM_CREATE,
  MSG.UPDATE_STATUS,
]);

/**
 * Machine-scope control-plane message types (spec §4 R3).
 *
 * Single source of truth for "this client→server control message operates at
 * machine scope, not session scope" — consumed by three sites:
 *   1. A-side routing (node-handlers.mjs) — decides which messages may be
 *      forwarded cross-node to a remote machine owner.
 *   2. B-side bridge sessionless determination (node-input-bridge.mjs) —
 *      the superset of SESSIONLESS_CLIENT_TYPES that the bridge may pool
 *      under a per-origin-machine key.
 *   3. Tests — pin membership by enumerated name so any change fails loudly.
 *
 * Exact 7 members (no more, no less). Adding/removing one requires explicit
 * routing triage — gated by the 34-type routing pin test. `feature` is
 * intentionally NOT here: it is session-scoped (carries session_id and
 * mutates one CLI's flag, spec §5.5). SESSIONLESS_CLIENT_TYPES remains a
 * strict subset (still consumed by the RMC node-input listener guard,
 * standalone-server, and existing tests) — it is the trust boundary for
 * session-less remote input, while this superset is the routing/planning
 * boundary.
 *
 */
export const MACHINE_SCOPE_CONTROL_TYPES = new Set([
  MSG.SESSION_CREATE,
  MSG.TEAM_CREATE,
  MSG.TEAM_TASK_CREATE,
  MSG.UPDATE_STATUS,
  MSG.UPDATE_INSTALL_NOW,
  MSG.UPDATE_DEFER,
  MSG.SESSION_RESTORE,
]);

/**
 * Auto-issued members of MACHINE_SCOPE_CONTROL_TYPES (spec round-4 D8): the
 * client sends these on every ws (re)connect with ZERO user action
 * (update-status is the snapshot request). Their control-plane failures are
 * exempt from browser error frames — log-only at the A-side routing layer.
 * Why: B-offline / B-restart windows (update-install-now's own doing) / DEK
 * rewrap windows would otherwise toast on every portal open with no user
 * action behind it; those states are already visible via the offline-gray row
 * and the dek_pending banner. The north star ("要么出结果、要么有明确报错")
 * covers user OPERATIONS, not background snapshot requests. Must stay a
 * subset of MACHINE_SCOPE_CONTROL_TYPES — pinned by tests.
 */
export const AUTO_ISSUED_CONTROL_TYPES = new Set([
  MSG.UPDATE_STATUS,
]);

/**
 * Parse a raw WebSocket string into a typed client message.
 * Returns null if the string is not valid JSON or has an unknown type.
 */
export function ParseClientMessage(raw) {
  try {
    const msg = JSON.parse(raw);
    if (!msg || typeof msg !== "object" || !CLIENT_TYPES.has(msg.type)) {
      return null;
    }
    return msg;
  } catch {
    return null;
  }
}

// --- Server → Client message builders ---

/**
 * Step A (spec §11) — strip agent_def_json from outbound session records.
 * agent_def_json is a server-only persistence field used by LazyRespawn /
 * pty-manager to rebuild the CLI invocation when the source .md file is
 * gone. Shipping it on every session-list / session-created / session-snapshot
 * frame would (a) bloat WS frames significantly (the prompt may be 32KB) and
 * (b) leak the agent's full system prompt to the browser. Every builder that
 * embeds a session record must run it through this helper.
 */
function StripAgentDefJson_(session) {
  if (!session) return session;
  const { agent_def_json: _drop, ...rest } = session;
  return rest;
}

/**
 * Derive the per-session `wheel_synth` flag (issue #286). Tells the client
 * whether to synthesize SGR wheel reports so sessionDae scrollback stays
 * scrollable while SGR mouse tracking is disabled (issue #281 copy fix).
 * Derived at the outbound protocol layer so the browser (which cannot read
 * server env) gets a single boolean; NOT persisted into sessions.json.
 *
 *   wheel_synth = backend is sessionDae AND tracking is disabled AND synth enabled
 *
 * @param {object} session
 * @param {{ disable_mouse?: boolean, wheel_synth?: boolean }} [flags]
 * @returns {boolean}
 */
export function DeriveWheelSynth_(session, flags = {}) {
  if (!session || session.cli_backend_id !== "sessionDae") return false;
  if (!flags.disable_mouse) return false;        // tracking on → sessionDae native wheel; synth would double-fire
  if (!flags.wheel_synth) return false;         // operator opt-out
  return true;
}

/**
 * Derive the per-session `fullscreen` flag (issue #323 — actually a different
 * root cause than the issue hypothesized, see below). Tells the client
 * whether sessionDae CLI was spawned with CLAUDE_CODE_NO_FLICKER=1 and thus
 * renders its TUI in the alternate screen buffer.
 *
 * WHY THIS FLAG EXISTS
 *
 * The wheel-synth gate (Terminal.tsx attachCustomWheelEventHandler) only
 * synthesizes SGR wheel reports when `term.buffer.active.type === "alternate"`.
 * sessionDae's alt-screen state should match xterm.js's alt-screen state. But
 * scrollback replay (on session switch) calls `term.reset()`, which:
 *   - clears BOTH buffers
 *   - switches active buffer to NORMAL
 * sessionDae CLI itself never emitted `\x1b[?1049l` (raw.log has 0 exit
 * sequences) — it still thinks it's in alt-screen. Subsequent sessionDae
 * output writes to xterm's NORMAL buffer. Gate sees `type === "normal"` →
 * no SGR synth → wheel appears dead. Persistent until browser refresh.
 *
 * The fix uses `fullscreen` as a server-asserted truth: if the server says
 * this session is fullscreen, the client (a) re-emits `\x1b[?1049h` after
 * `term.reset()` to re-enter alt-screen, and (b) uses `fullscreen` (not
 * `buffer.active.type`) as the gate condition so a transient buffer mismatch
 * can't disable synthesis.
 *
 * DERIVATION
 *
 * Per services/child-env.mjs MouseTrackingEnvForBackend_, the server ALWAYS
 * injects CLAUDE_CODE_NO_FLICKER=1 for sessionDae backends, independent of
 * disable_mouse (the SESSIONDAE_DISABLE_MOUSE=0 opt-out still wants fullscreen
 * for sessionDae's native SGR wheel scroll). So:
 *
 *   fullscreen = backend is sessionDae
 *
 * Edge case: a user can override via ~/.claude/settings.json env
 * CLAUDE_CODE_NO_FLICKER=0 — sessionDae re-reads settings.json in its own
 * process and overrides spawn-time. Server can't see this; `fullscreen`
 * stays true. The client re-emits \x1b[?1049h on replay, but sessionDae's
 * TUI doesn't process SGR wheel in no-flicker mode. Wheel stays dead in
 * that opt-out path, same as before this fix (documented in CLAUDE.md).
 *
 * @param {object} session
 * @returns {boolean}
 */
export function DeriveFullscreen_(session) {
  if (!session || session.cli_backend_id !== "sessionDae") return false;
  return true;
}

/** Apply wheel_synth + fullscreen (if derivable) to a stripped session copy. */
function WithWheelSynth_(session, flags) {
  const stripped = StripAgentDefJson_(session);
  if (!stripped) return stripped;
  // Only attach when the caller explicitly opted into the flags contract
  // (any non-null flags object). Absent flags (older callers / tests) leave
  // the field undefined so the client treats it as "do not synth". Checking
  // `flags != null` rather than individual key presence avoids a caller passing
  // an unrelated key from silently skipping attachment.
  if (flags != null) {
    stripped.wheel_synth = DeriveWheelSynth_(session, flags);
    stripped.fullscreen = DeriveFullscreen_(session);
  }
  return stripped;
}

export function MakeDataMessage(session_id, data) {
  return { type: MSG.DATA, session_id, data };
}

/**
 * Outbound structured-event batch — the 16ms-batched output of the OSC 9997
 * tap (spec §4.2). `events` are the parser's StructuredEvent objects passed
 * through verbatim (CLI-native ids, no re-encoding); the builder is dumb,
 * batching/gating happens in the tap.
 */
export function MakeStructuredEventMessage(session_id, events) {
  return { type: MSG.STRUCTURED_EVENT, session_id, events };
}

/**
 * Server-synthesized `system` notice event (2026-10-05 spec §6.2 gate
 * notices + §6.3 watchdog notices): rides the structured-event message
 * channel so the client's default case renders it as a SystemRow with zero
 * client changes. Never persisted to structured.log — point-in-time
 * guidance, not history (reconnects don't re-serve it, and the srv-* id
 * namespace never collides with CLI-native ids the client dedups on).
 *
 * Shape follows the client StructuredEvent contract (structured-types.ts):
 * `turn` is a string ("0" — server notices never join CLI turn grouping),
 * `time` is epoch ms, `seq` 0, `id` globally unique via randomUUID.
 *
 * @param {string} session_id
 * @param {string} text       notice copy (already localized by the caller)
 * @param {string} source     semantic origin tag: "gate" | "watchdog"
 */
export function MakeServerNoticeMessage(session_id, text, source) {
  const event = {
    id: `srv-${source}-${session_id}-${randomUUID()}`,
    session_id,
    turn: "0",
    time: Date.now(),
    seq: 0,
    type: "system",
    content: { text },
    metadata: { source },
  };
  return MakeStructuredEventMessage(session_id, [event]);
}

export function MakeInterruptAckMessage({ session_id, intent_id, run_owner, run_id, target_turn_id = null, result }) {
  return { type: MSG.INTERRUPT_ACK, session_id, intent_id, run_owner, run_id, target_turn_id, result };
}

/** §5.1: shells-state — `state` is ShellState.Get_() (no output_path). */
export function MakeShellsStateMessage(session_id, state) {
  return {
    type: MSG.SHELLS_STATE,
    session_id,
    shells: state.shells,
    shell_control: state.shell_control,
    stale: state.stale,
  };
}

/** §5.2: shell-output — `r` is ReadShellOutput_'s result (data or error). */
export function MakeShellOutputMessage(session_id, task_id, req_seq, r) {
  return { type: MSG.SHELL_OUTPUT, session_id, task_id, req_seq, ...r };
}

/** §5.3: shell-kill-ack (requesting ws only). */
export function MakeShellKillAckMessage(session_id, task_id, intent_id, result) {
  return { type: MSG.SHELL_KILL_ACK, session_id, task_id, intent_id, result };
}

export function MakeStatusMessage(session_id, status, extras = {}) {
  return { type: MSG.STATUS, session_id, status, ...extras };
}

export function MakeSessionCreatedMessage(session, flags) {
  return { type: MSG.SESSION_CREATED, session: WithWheelSynth_(session, flags) };
}

/** One-shot composer draft for the creating socket (spec 2026-11-11 §4.4). */
export function MakeSessionDraftMessage(session_id, draft) {
  return { type: MSG.SESSION_DRAFT, session_id, draft };
}

export function MakeSessionEndedMessage(session_id, exit_code) {
  return { type: MSG.SESSION_ENDED, session_id, exit_code };
}

export function MakeSessionDeletedMessage(session_id) {
  return { type: MSG.SESSION_DELETED, session_id };
}

export function MakeSessionRespawnedMessage(session_id) {
  return { type: MSG.SESSION_RESPAWNED, session_id };
}

export function MakeInputWakeMessage(session_id, submission_id, phase) {
  return { type: MSG.INPUT_WAKE, session_id, submission_id, phase };
}

export function MakeSessionListMessage(sessions, flags) {
  const stripped = sessions.map((s) => WithWheelSynth_(s, flags));
  return { type: MSG.SESSION_LIST, sessions: stripped };
}

/**
 * Outbound snapshot message — bundles the full session metadata with the
 * rendered scrollback tail, plus a monotonic snapshot_seq for client dedup.
 * See spec §4.3 / §4.5.1.
 *
 * The embedded `session` object passes through whatever the SessionStore
 * holds, including optional dynamic-rename fields:
 *   - name_source?: "default" | "ai" | "user"
 *   - last_renamed_at_count?: number
 * Old sessions persisted before these fields existed simply omit them.
 *
 * Optional `structured` (5th arg): { events: StructuredEvent[] } parsed from
 * the raw tail at snapshot time (spec §4.3). Attached ONLY when the
 * structured-render gate passed upstream (sessionDae backend + flag on + tap
 * seen or tail yielded events); absent means the client falls back to xterm
 * rendering. Additive — every pre-existing field is byte-identical whether
 * or not the param is given. May also carry an optional
 * `history: { has_more: boolean }` bootstrap hint (spec 2026-09-16 §5.2,
 * computed upstream in MakeSnapshot); the builder attaches the object
 * verbatim and has no field-level knowledge of it.
 */
export function MakeSessionSnapshotMessage(session, data, snapshot_seq, flags, structured, shells_state) {
  const msg = {
    type: MSG.SESSION_SNAPSHOT,
    session_id: session.id,
    session: WithWheelSynth_(session, flags),
    data,
    snapshot_seq,
  };
  if (structured) msg.structured = structured;
  // bubble-shells §5.1: top level (not inside `structured`) so every
  // MakeSnapshot branch carries it; absent = no shells data for the session.
  if (shells_state) msg.shells_state = shells_state;
  return msg;
}

/**
 * Outbound snapshot-unavailable — HandleSessionSwitch's terminal failure
 * answer (MR-1 spec §5.2). reason "not-found" = the session does not exist
 * (handler check or MakeSnapshot's single null site); "error" = MakeSnapshot
 * threw (raw-arm disk-read class). The client drains its armed snapshot
 * pending on receipt (§5.3) — this message never carries session meta or
 * events.
 */
export function MakeSnapshotUnavailableMessage(session_id, reason) {
  return { type: MSG.SNAPSHOT_UNAVAILABLE, session_id, reason };
}

/**
 * Outbound history-reply — one page of earlier structured events for the
 * bubble-arm history backfill (spec 2026-09-16 §5.2). `events` are the
 * storage-layer StructuredEvent objects passed through verbatim (CLI-native
 * ids) in chronological order (oldest → newest within the page); `cursor` is
 * the opaque next-page token (null = chain terminal); `has_more` /
 * `reached_begin` drive the client's terminal markers. `reason`
 * ("log-missing" | "anchor-not-found" | "partition-unavailable" —
 * structured.log 缺失 / 锚不在此留存中 / per-agent 链 DB 未就绪,MR④ t-8
 * ND-6)is only attached on the unrecoverable terminal shape.
 * `agent_id`(MR④ t-8,§4.5 echo 尾参)仅请求携带时非空 —— 客户端按它把
 * reply 路由到 per-agent pane(空/缺席 = 主链)。
 */
export function MakeHistoryReplyMessage(session_id, events, cursor, has_more, reached_begin, reason, agent_id) {
  const msg = { type: MSG.HISTORY_REPLY, session_id, events, cursor, has_more, reached_begin };
  if (reason !== undefined) msg.reason = reason;
  if (agent_id !== undefined) msg.agent_id = agent_id; // echo:仅请求携带时非空
  return msg;
}

/**
 * Outbound supersede message — emitted when a client requests a tombstoned
 * session_id that has a fresh successor allocated by HandleSessionRestore.
 * Client routes the active session pointer + pane mapping to new_session_id
 * and re-issues session-switch. See spec §4.5.2 / §4.9.
 */
export function MakeSessionSupersededMessage(old_session_id, new_session_id) {
  return {
    type: MSG.SESSION_SUPERSEDED,
    old_session_id,
    new_session_id,
  };
}

/**
 * Outbound rename broadcast — sent to all connected clients after the user
 * (via session-rename) successfully renames a session. The server has already
 * applied `name` and locked `name_source` to "user" so the AI auto-renamer
 * never overwrites the chosen name again.
 */
export function MakeSessionRenamedMessage(session_id, name, name_source) {
  return {
    type: MSG.SESSION_RENAMED,
    session_id,
    name,
    name_source,
  };
}

/**
 * Outbound dispatch-event (spec 2026-11-07-session-dispatch-orchestration
 * §4.3): a threshold event on a dispatched child session, pushed to browsers
 * so the sidebar status dot refreshes in real time. The tree structure does
 * NOT depend on these events — SESSION_LIST snapshots (parent_session_id
 * reconciliation) are the truth source; a missed event self-heals on the
 * next snapshot (reconnect iron rule).
 */
export function MakeDispatchEventMessage(parent_id, child_id, kind, data, at = Date.now()) {
  return { type: MSG.DISPATCH_EVENT, parent_id, child_id, kind, data, at };
}

/**
 * Build a session-status-snapshot: authoritative status/bg/agents for all
 * sessions. Pushed to a client on WS connect so reconnecting browsers get
 * the true bg without depending on catching mid-stream status broadcasts.
 *
 * @param {Array<{id: string, status: string, bg?: number, agents?: number}>} sessions
 */
export function MakeSessionStatusSnapshotMessage(sessions) {
  return {
    type: MSG.SESSION_STATUS_SNAPSHOT,
    sessions: sessions.map((s) => ({
      session_id: s.id,
      status: s.status,
      bg: s.bg ?? 0,
      agents: s.agents ?? 0,
    })),
  };
}

// --- Agent Teams message builders ---

export function MakeTeamCreatedMessage(meta) {
  return { type: MSG.TEAM_CREATED, team: meta };
}

export function MakeTeamDissolvedMessage(team_id) {
  return { type: MSG.TEAM_DISSOLVED, team_id };
}

export function MakeTeamListSnapshotMessage(teams) {
  return { type: MSG.TEAM_LIST_SNAPSHOT, teams };
}

export function MakeTeamMemberAddedMessage(team_id, member) {
  return { type: MSG.TEAM_MEMBER_ADDED, team_id, member };
}

export function MakeTeamLeadChangedMessage(team_id, old_lead_agent_id, new_lead_agent_id, new_lead_session_id) {
  return {
    type: MSG.TEAM_LEAD_CHANGED,
    team_id,
    old_lead_agent_id,
    new_lead_agent_id,
    new_lead_session_id,
  };
}

export function MakeTeamTasksSnapshotMessage(team_id, tasks) {
  return { type: MSG.TEAM_TASKS_SNAPSHOT, team_id, tasks };
}

export function MakeTeamTaskUpdatedMessage(team_id, task) {
  return { type: MSG.TEAM_TASK_UPDATED, team_id, task_id: task.id, task };
}

export function MakeTeamTaskRemovedMessage(team_id, task_id) {
  return { type: MSG.TEAM_TASK_REMOVED, team_id, task_id };
}

export function MakeTeamMetaChangedMessage(team_id, meta) {
  return { type: MSG.TEAM_META_CHANGED, team_id, meta };
}

// --- Auto-update message builders ---

/** S→C 能力通告(spec 2026-10-05 §7.5):server-hello 增 additive 字段。
 *  ctx 上只有设过探测结果的 backend 才出现;未探测(旧语义/bubble_render off)
 *  → undefined → 字段整体缺席(旧客户端零感知,R8)。 */
export function MakeCliBackendCaps_(ctx) {
  const caps = {};
  if (ctx?.cli_caps) caps.sessionDae = { bubble: ctx.cli_caps.bubble === true };
  if (ctx?.pi_caps) caps.pi = { bubble: ctx.pi_caps.bubble === true };
  return Object.keys(caps).length > 0 ? caps : undefined;
}

export function MakeServerHelloMessage(version, hostname, cli_backend_caps, dek_pending = false, node_legacy = false, build_id = undefined) {
  const msg = { type: MSG.SERVER_HELLO, version, hostname };
  if (cli_backend_caps) msg.cli_backend_caps = cli_backend_caps;
  // §4.2.1: session_filter capability — true = 服务端支持按会话过滤
  msg.session_filter = true;
  // Send-to-wake (spec 2026-11-12 §3 D1): true = input-submit on a suspended
  // session auto-awakens it and queues the text. Old clients ignore the field;
  // new clients use it to decide whether the suspended composer may render.
  msg.wake_on_send = true;
  // Attach-overhaul MR-A (spec §6.6, Y3): server dist build fingerprint —
  // additive field, present only when the server could fingerprint its
  // client dist (null in test/bare environments → banner never fires).
  // The client compares build_id across hellos (first vs latest), never
  // against the suite `version` (different value domain, review Y3). Same
  // additive pattern as dek_pending: absent on the default path →
  // byte-identical wire shape for old clients.
  if (typeof build_id === "string" && build_id.length > 0) msg.build_id = build_id;
  // MR-2 portal v2: per-machine DEK-pending flag — only present when the
  // snapshot is for a machine whose DEK is currently unsealable (rekey in
  // flight / new identity pending rewrap window). Absent on the default path
  // so legacy clients never observe a wire-shape change (byte-identical).
  if (dek_pending === true) msg.dek_pending = true;
  // P3 boot-data family (issue #37): legacy-node flag — only present when the
  // snapshot is for a machine whose roster metadata decrypted cleanly but
  // advertised no serverVersion (= node code predates the version channel, so
  // version/provider-list/ui-prefs boot data is missing and live events carry
  // encoder-minted ids). Same additive pattern as dek_pending: absent on the
  // default path → byte-identical wire shape for old clients. Mutually
  // exclusive with dek_pending at the consumer gate (metadata that cannot be
  // decrypted at all shows ONLY the dek banner).
  if (node_legacy === true) msg.node_legacy = true;
  return msg;
}

export function MakeUpdateDownloadingMessage(version, current_version) {
  return { type: MSG.UPDATE_DOWNLOADING, version, current_version };
}

export function MakeUpdateDownloadProgressMessage(version, received, total) {
  return { type: MSG.UPDATE_DOWNLOAD_PROGRESS, version, received, total };
}

export function MakeCanonSyncProgressMessage(stage, detail) {
  const msg = { type: MSG.CANON_SYNC_PROGRESS, stage };
  if (typeof detail === "string" && detail.length > 0) msg.detail = detail;
  return msg;
}

export function MakeUpdateStagedMessage(project, version, current_version, staged_at, defer_count) {
  const msg = { type: MSG.UPDATE_STAGED, project, version, current_version, staged_at };
  // Snapshot replies (`update-status`) and unblock re-broadcasts include
  // defer_count so the client's defer cap stays in sync. Live broadcasts
  // omit it (typeof undefined → reducer falls back to 0, which is correct
  // for a fresh stage event).
  if (typeof defer_count === "number") msg.defer_count = defer_count;
  return msg;
}

export function MakeUpdateInstallingMessage(version, eta_seconds) {
  return { type: MSG.UPDATE_INSTALLING, version, eta_seconds };
}

export function MakeUpdateCountdownMessage(version, seconds_remaining) {
  return { type: MSG.UPDATE_COUNTDOWN, version, seconds_remaining };
}

export function MakeUpdateCancelledMessage(reason) {
  return { type: MSG.UPDATE_CANCELLED, reason };
}

export function MakeUpdateDeferredBlockedMessage(reason, retry_in_seconds, hard_capped = false) {
  return { type: MSG.UPDATE_DEFERRED_BLOCKED, reason, retry_in_seconds, hard_capped };
}

export function MakeUpdateAppliedMessage(from, to) {
  return { type: MSG.UPDATE_APPLIED, from, to };
}

export function MakeUpdateInstallRejectedMessage(reason) {
  return { type: MSG.UPDATE_INSTALL_REJECTED, reason };
}

export function MakeAutoUpdateScannerDisabledMessage(reason) {
  return { type: MSG.AUTO_UPDATE_SCANNER_DISABLED, reason };
}

// --- UI prefs message builders ---

export function MakeUiPrefsSnapshotMessage(prefs) {
  return { type: MSG.UI_PREFS_SNAPSHOT, prefs };
}

export function MakeUiPrefsChangedMessage(prefs) {
  return { type: MSG.UI_PREFS_CHANGED, prefs };
}

// --- Agent registry message builders ---

export function MakeAgentsChangedMessage(count) {
  return { type: MSG.AGENTS_CHANGED, count };
}

/** `seq` + `ts` make every hint distinct: the cross-node mirror dedupes identical payloads for an hour. */
export function MakeStandbyChangedMessage(agent, seq, ts = Date.now()) {
  return { type: MSG.STANDBY_CHANGED, agent, seq, ts };
}

/** 回复流式片段：text 为「到目前为止」的完整文本；done 表示本次唤醒的流结束。 */
export function MakeStandbyStreamMessage(agent, wake_id, request_id, text, done = false, ts = Date.now()) {
  return { type: MSG.STANDBY_STREAM, agent, wake_id: wake_id ?? null, request_id: request_id ?? null, text: String(text ?? ""), done: done === true, ts };
}

/** The companion's click, for the page: open the request (and the session of its work item when there is one). */
export function MakeStandbyOpenMessage(agent, request_id, session_id, ts = Date.now()) {
  return { type: MSG.STANDBY_OPEN, agent, request_id: request_id ?? null, session_id: session_id ?? null, ts };
}

/**
 * Outbound attachment-update — broadcast to all connected clients when the
 * session attachment registry changes (finalize success → "added", DELETE
 * success → "removed"; spec 2026-09-23 §4.4). `attachment` is the manifest
 * entry passed through verbatim; each client filters by session_id. This is
 * an accelerator, not a truth source — clients reconcile from the HTTP
 * manifest/GET endpoints, so a missed frame heals on the next fetch.
 */
export function MakeAttachmentUpdateMessage(session_id, action, attachment) {
  return { type: MSG.ATTACHMENT_UPDATE, session_id, action, attachment };
}

/**
 * Outbound dialog-state (spec 2026-09-23 §4, 洞②自愈) — pushed to the ONE
 * ws whose stale dialog-respond was dropped (HandleDialogRespond's stale
 * branch). `request_id` is the tap side's current open dialog, null = no
 * open. Server → Client ONLY (never in CLIENT_TYPES, same rule as
 * ATTACHMENT_UPDATE). The push exists to correct a ghost modal; it carries
 * no dialog payload — a genuinely new dialog heals via snapshot.
 */
export function MakeDialogStateMessage(session_id, request_id) {
  return { type: MSG.DIALOG_STATE, session_id, request_id };
}

/**
 * D3(spec 2026-09-23 §4)对账应答 —— agents 为 SessionDb.ReadAgentsState_
 * 产出的 8 键条目,verbatim 透传(同 MakeDialogStateMessage 风格;request
 * 无 builder,client 字面量构造同 session-switch 先例)。S→C ONLY。
 */
export function MakeAgentReconcileReplyMessage(session_id, agents) {
  return { type: MSG.AGENT_RECONCILE_REPLY, session_id, agents };
}
