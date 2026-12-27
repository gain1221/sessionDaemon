// web/server/ws/session-handlers.mjs
import { existsSync, mkdirSync, readdirSync, lstatSync, openSync, readSync, closeSync } from "node:fs";
import { resolve } from "node:path";
import { SideOutputGuide } from "../services/side-output-guide.mjs";
import { WsSend, Broadcast, BroadcastSession } from "../utils/broadcast.mjs";
import { PiSessionIdFromFilename_, ParsePiSessionHeader_ } from "../history-scanner-pi.mjs";
import {
  MSG,
  MakeSessionCreatedMessage,
  MakeSessionEndedMessage,
  MakeSessionDeletedMessage,
  MakeSessionSupersededMessage,
  MakeSnapshotUnavailableMessage,
  MakeSessionRenamedMessage,
  MakeSessionDraftMessage,
  MakeAgentReconcileReplyMessage,
} from "../protocol.mjs";
import { GetSessionCwd_, CleanupCliConversations_, ResolveDefaultWorkspaceRoot, ResolveBackendId_ } from "../services/session-utils.mjs";
import {
  SerializeAgentForCli,
  SerializeError,
} from "../services/agent-cli-serializer.mjs";
// §4.2 file map row 2 + spec §4.7.4 + YELLOW Y2 fix: NormalizeSourceWorkspace_
// + ResolveAgentDef moved to services/agent-resolve.mjs so the shared
// SpawnSession pipeline (services/session-spawn.mjs) can call them without
// a services → ws reverse-dependency (CLAUDE.md architecture rule).
// Re-exported here so existing callers (e.g. HandleSessionCreate within this
// file, plus session-handlers-crud.test.mjs importing from this module's
// public surface) keep working unchanged — pure refactor, behavior identical.
import { NormalizeSourceWorkspace_, ResolveAgentDef } from "../services/agent-resolve.mjs";
export { NormalizeSourceWorkspace_, ResolveAgentDef };
import { SpawnSession } from "../services/session-spawn.mjs";
import { HandlePtyData, HandlePtyExit, CleanupSessionResources_, DrainPendingData } from "../services/pty-lifecycle.mjs";
import { MakeSnapshot, DbGate_ } from "../services/session-snapshot.mjs";
import { YieldLoop_ } from "../utils/yield-loop.mjs";
import { ProcessHistoryRequest_ } from "../services/session-history.mjs";
import { ApplySessionContextLimit } from "../services/session-context-limit.mjs";
// t-6 (spec §4.3 移除表): 会话删除清理挂点从 file-refs ClearRefs 迁到
// attachment-registry ClearRegistry(签名同构,挂点位置不变)。磁盘侧随
// sessions/{sid} 整树由 session_store.Delete → SessionStorage.DeleteSession
// 带走;此处只清内存缓存。file-refs.mjs 本体已随 t-8 删除(routes/api.mjs
// 附件端点切换到 attachment-registry + upload 服务)。
import { ClearRegistry } from "../services/attachment-registry.mjs";
import { ApplyModelDefaults } from "./apply-model-defaults.mjs";
import { ResolveCreationEffort_ } from "../services/model-capabilities.mjs";
import { IsLiveSessionStatus_ } from "../services/session-status.mjs";
import { WrapWithFeedbackPrompt } from "../services/feedback-prompt.mjs";
import { RespawnSession_ } from "../services/session-respawn.mjs";
import { ClearWslLeftoverAsync } from "../services/session-isolation.mjs";

// Re-export so existing callers/tests keep importing from this module's
// public surface (the implementation moved to services/ so the shared
// respawn path can use it without a services → ws reverse dependency).
export { WrapWithFeedbackPrompt };

const SESSION_NAME_MAX_LEN = 64;
const SESSION_DRAFT_MAX_LEN = 2000;

/** Trim + cap a session-create handoff draft; invalid input yields "". */
function NormalizeSessionDraft_(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > SESSION_DRAFT_MAX_LEN) return "";
  return trimmed;
}

/** Active (live-PTY) session cap. Suspended sessions do not consume a slot. */
function MaxActiveSessions_(ctx) {
  const n = ctx?.config?.max_active_sessions;
  return Number.isFinite(n) && n > 0 ? n : 50;
}

function ActiveSessionCount_(ctx) {
  return ctx.session_store.List().filter((s) => IsLiveSessionStatus_(s.status)).length;
}

// Feedback session system prompt + injection wrapper live in
// services/feedback-prompt.mjs (moved for the shared respawn path; see the
// re-export above).

// Whitelist of recognized CLI backends. Applied at the WS untrusted boundary
// (HandleSessionCreate) so a crafted message can't land an arbitrary string
// on the session row. SessionStore deliberately uses a strict null/undefined
// check instead (preserving falsy-but-valid values per the P0 iron-rule
// guard), so this WS-layer whitelist is the load-bearing sanitizer for user
// input. Add new backends here AND in SessionStore when one ships.
// KNOWN_BACKEND_IDS + ResolveBackendId_ live in services/session-utils.mjs
// (imported below) — shared with the RPC spawn_session closure in index.mjs
// so both paths use the same whitelist (system-layer symmetry per CLAUDE.md
// bug-fix checklist).

// WrapWithFeedbackPrompt moved to services/feedback-prompt.mjs (re-exported
// at the top of this module).

/**
 * ResolveBackendId_ + KNOWN_BACKEND_IDS moved to services/session-utils.mjs
 * (shared with the RPC spawn_session closure in index.mjs — system-layer
 * symmetry per CLAUDE.md bug-fix checklist).
 */

/**
 * Locate a pi conversation file by UUID across sanitized-cwd subdirs.
 * pi filenames embed the uuidv7, so we can find by id without reusing pi's
 * path-sanitizer. Returns absolute path or null.
 *
 * Used by the pi restore path's D5 re-validation step: before Create({id})
 * we confirm the JSONL still exists on disk and its header.id matches.
 */
function FindPiSessionOnDisk_(pi_root, session_id) {
  if (!pi_root || !session_id) return null;
  const target = String(session_id).toLowerCase();
  let cwd_dirs;
  try { cwd_dirs = readdirSync(pi_root); } catch { return null; }
  for (const cwd_dir of cwd_dirs) {
    const cwd_path = resolve(pi_root, cwd_dir);
    let st;
    try { st = lstatSync(cwd_path); } catch { continue; }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    let files;
    try { files = readdirSync(cwd_path); } catch { continue; }
    for (const f of files) {
      if (PiSessionIdFromFilename_(f) !== target) continue;
      const file_path = resolve(cwd_path, f);
      // Reject symlinked JSONL leaves — parity with boot-scan FileStatNoSymlink_.
      let fst;
      try { fst = lstatSync(file_path); } catch { continue; }
      if (!fst.isFile() || fst.isSymbolicLink()) continue;
      return file_path;
    }
  }
  return null;
}

/**
 * Read only the first line of a file using a bounded buffer. Avoids loading
 * multi-GB pi logs into memory just to grab the header. Returns the line
 * (without trailing newline) or "" if the file is empty/unreadable.
 *
 * Capped at PI_HEADER_MAX_BYTES (8 KiB) — pi session headers are tiny.
 */
const PI_HEADER_MAX_BYTES = 8192;
function ReadFirstLineSync_(file_path) {
  let fd;
  try {
    fd = openSync(file_path, "r");
    const buf = Buffer.alloc(PI_HEADER_MAX_BYTES);
    const n = readSync(fd, buf, 0, PI_HEADER_MAX_BYTES, 0);
    const chunk = buf.toString("utf-8", 0, n);
    const nl = chunk.indexOf("\n");
    return nl === -1 ? chunk : chunk.slice(0, nl);
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

/**
 * Validate a user-supplied session name. Returns `{ ok: true, name }` with the
 * trimmed value, or `{ ok: false, message }` with a user-facing error reason.
 *
 * Rules:
 *  - trim surrounding whitespace
 *  - reject empty after trim
 *  - reject > SESSION_NAME_MAX_LEN (Unicode code units; matches AI title cap)
 *  - reject ASCII control chars (\u0000-\u001F, \u007F) — they break terminal
 *    rendering and the sidebar layout
 *
 * Exported for unit testing.
 */
export function ValidateSessionName(raw) {
  if (typeof raw !== "string") {
    return { ok: false, message: "Session name must be a string" };
  }
  const name = raw.trim();
  if (name.length === 0) {
    return { ok: false, message: "Session name cannot be empty" };
  }
  if (name.length > SESSION_NAME_MAX_LEN) {
    return { ok: false, message: `Session name exceeds ${SESSION_NAME_MAX_LEN} characters` };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(name)) {
    return { ok: false, message: "Session name contains control characters" };
  }
  return { ok: true, name };
}

// Side membership uses the same authenticated node connection and session
// inventory as session-switch. A request id is for deduplication only.
function SideUnavailable_(ws, request_id) {
  WsSend(ws, { type: MSG.ERROR, code: "SIDE_SESSION_UNAVAILABLE",
    side_request_id: request_id, message: "btw 不可用，请检查会话、工作区和访问权限。" });
}

function SideParent_(ctx, id, workspace) {
  const parent = typeof id === "string" && ctx.session_store.Get(id);
  if (!parent || parent.read_only || parent.side_parent_id || parent.cli_backend_id === "pi" ||
      parent.status === "stopped" || parent.status === "error" ||
      !workspace || workspace !== parent.workspace || !existsSync(workspace)) return null;
  return parent;
}

function WritableSide_(ctx, child, parentId) {
  return !!parentId && child?.side_parent_id === parentId && !child.read_only &&
    !!SideParent_(ctx, parentId, child.workspace);
}

function DetachSides_(ctx, children) {
  if (!children.length) return;
  // Keep request IDs so delayed retries cannot re-create promoted tabs.
  const rows = children.map(child => ctx.session_store.Update(child.id, { side_parent_id: null }));
  ctx.session_store.Flush();
  for (const row of rows) {
    Broadcast(ctx, { type: MSG.SESSION_UPDATED, session_id: row.id,
      session: MakeSessionCreatedMessage(row, ctx.config).session });
  }
}

function ReleaseSideChildren_(ctx, id) {
  DetachSides_(ctx, ctx.session_store.List().filter(child => child.side_parent_id === id));
}

function QueueSideFirstInput_(ctx, ws, id, ticket, prompt) {
  const { session_store } = ctx;
  const guide = SideOutputGuide(id);
  const text = prompt.replace(/^[^\n]*/, line => line + guide);
  const on_phase = (phase) => {
    if (phase !== "delivered" && phase !== "failed") return;
    session_store.Update(id, {
      side_first_input_status: phase,
      ...(phase === "delivered" ? { side_first_input: null } : {}),
    });
    session_store.Flush();
  };
  const item = { text, submission_id: ticket, ws, on_phase };
  let result;
  try {
    result = session_store.Get(id)?.status === "suspended"
      ? ctx.wake_submits.QueueSubmit_(id, item)
      : ctx.wake_submits.QueueReady_(id, item);
  } catch (err) {
    // An enqueue exception does not tell us if the queue accepted the item.
    // Preserve any terminal callback, otherwise require confirmation before retry.
    console.error("[server] Failed to enqueue side input", id, err?.message);
    if (session_store.Get(id)?.side_first_input_status === "pending") {
      const row = session_store.Update(id, { side_first_input_status: "unknown" });
      session_store.Flush();
      WsSend(ws, MakeSessionCreatedMessage(row, ctx.config));
    }
    return;
  }
  if (!result?.ok) {
    on_phase("failed");
    WsSend(ws, { type: MSG.ERROR, code: "WAKE_SUBMIT_FAILED", session_id: id,
      submission_id: ticket, text: prompt, message: "btw 发送失败，已保留问题。" });
  }
}

/**
 * §8.3 — normalize the client-supplied agent_source_workspace.
 * §8.3 — Resolve an agent definition through three tiers.
 *
 * Both helpers moved to services/agent-resolve.mjs (re-imported above) so
 * the shared SpawnSession pipeline (services/session-spawn.mjs) can call
 * them without a services → ws reverse-dependency. See spec §4.7.4 + Y2 fix.
 */

export function HandleSessionCreate(ctx, ws, msg) {
  const { session_store } = ctx;

  const { side_parent_id, side_request_id, side_first_input, side_retry_session_id } = msg;
  const side = side_parent_id !== undefined || side_request_id !== undefined ||
    side_first_input !== undefined || side_retry_session_id !== undefined || msg.side_confirm_retry !== undefined;
  let side_parent = null;
  if (side) {
    side_parent = SideParent_(ctx, side_parent_id, msg.workspace);
    if (!side_parent ||
        typeof side_request_id !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(side_request_id) ||
        !ValidateSessionName(msg.name).ok || msg.feedback || msg.agent ||
        (msg.cli_backend_id && msg.cli_backend_id !== "sessionDae") ||
        (side_first_input !== undefined && (typeof side_first_input !== "string" ||
          !side_first_input.trim() || !ctx.wake_submits?.QueueReady_))) {
      return SideUnavailable_(ws, side_request_id);
    }
    // Synchronous lookup + spawn before the next WS dispatch. A duplicate
    // must succeed even if this very session consumed the final PTY slot.
    const existing = session_store.List().find(row => row.side_request_id === side_request_id);
    // The list on a reconnect may already be stale. Never turn a recovery
    // into a new session, even if the original child was deleted meanwhile.
    if (msg.side_confirm_retry !== undefined &&
        (msg.side_confirm_retry !== true || !side_retry_session_id || side_first_input !== undefined))
      return SideUnavailable_(ws, side_request_id);
    if (side_retry_session_id !== undefined &&
        (!existing || existing.id !== side_retry_session_id || !ctx.wake_submits?.QueueReady_)) {
      return SideUnavailable_(ws, side_request_id);
    }
    if (existing) {
      if (!WritableSide_(ctx, existing, side_parent_id) || existing.workspace !== msg.workspace ||
          existing.status === "stopped" || existing.status === "error") {
        return SideUnavailable_(ws, side_request_id);
      }
      const stored_first_input = session_store.GetSideFirstInput_?.(existing.id) ?? existing.side_first_input;
      const confirmed = existing.side_first_input_status === "unknown" &&
        msg.side_confirm_retry === true && side_retry_session_id === existing.id;
      if ((existing.side_first_input_status === "failed" || confirmed) &&
          typeof stored_first_input === "string") {
        session_store.Update(existing.id, { side_first_input_status: "pending" });
        session_store.Flush();
        QueueSideFirstInput_(ctx, ws, existing.id, side_request_id, stored_first_input);
      }
      WsSend(ws, MakeSessionCreatedMessage(session_store.Get(existing.id), ctx.config));
      return;
    }
  }

  // §8.3 input type check — reject malformed agent_source_workspace /
  // agent_def_cache before any session row is created. This is cheap belt-
  // and-suspenders on top of NormalizeSourceWorkspace_ + ValidateAndSanitizeSnapshot_.
  if (
    msg.agent_source_workspace !== undefined
    && typeof msg.agent_source_workspace !== "string"
  ) {
    WsSend(ws, {
      type: MSG.ERROR,
      code: "INVALID_FIELD_TYPE",
      message: "agent_source_workspace must be a string",
    });
    return;
  }
  if (msg.agent_def_cache !== undefined && msg.agent_def_cache !== null) {
    if (
      typeof msg.agent_def_cache !== "object"
      || Array.isArray(msg.agent_def_cache)
    ) {
      WsSend(ws, {
        type: MSG.ERROR,
        code: "INVALID_FIELD_TYPE",
        message: "agent_def_cache must be a plain object",
      });
      return;
    }
  }

  // Guard: limit the number of live (non-terminal) sessions. Suspended
  // sessions are resumable but hold no PTY, so they do not consume a slot.
  const max_active = MaxActiveSessions_(ctx);
  const active_count = ActiveSessionCount_(ctx);
  if (active_count >= max_active) {
    WsSend(ws, {
      type: MSG.ERROR,
      // Machine-readable cap rejection (spec 2026-11-10 §4 D1): without a
      // code the client's error dispatcher drops the frame (ws-store.ts
      // gates on code) and the user sees a silent no-op. `limit` carries
      // the cap so the client can render the count without parsing text.
      code: "MAX_ACTIVE_SESSIONS",
      limit: max_active,
      ...(side ? { side_request_id } : {}),
      message: `Maximum ${max_active} active sessions reached. Stop a session first.`,
    });
    return;
  }

  // Coerce msg.feedback to a strict boolean. ParseClientMessage is type-only,
  // so a crafted payload could send feedback: "true" (string) or feedback: 1.
  // Strict boolean check prevents landing a non-boolean on the session row.
  const feedback_flag = msg.feedback === true;

  // P2 fix (#32+#33): per-connection rate limit on feedback session creation.
  // A single WS client can hold at most MAX_FEEDBACK_SESSIONS_PER_WS concurrent
  // feedback sessions — a lightweight guard against runaway feedback session
  // spam (each feedback session spawns a PTY + injects a prompt + can later
  // call paid LLM APIs via /api/feedback/analyze). Not full rate limiting;
  // the MAX_ACTIVE_SESSIONS cap already bounds total sessions.
  const MAX_FEEDBACK_SESSIONS_PER_WS = 3;
  if (feedback_flag) {
    if (typeof ws._feedback_session_count !== "number") {
      ws._feedback_session_count = 0;
    }
    // Re-count from the session store so sessions deleted by other paths
    // (server restart, delete button) don't keep the counter pinned.
    const active_feedback_for_this_ws = session_store.List().filter((s) =>
      s.feedback === true && IsLiveSessionStatus_(s.status),
    ).length;
    ws._feedback_session_count = Math.min(ws._feedback_session_count, active_feedback_for_this_ws);
    if (ws._feedback_session_count >= MAX_FEEDBACK_SESSIONS_PER_WS) {
      WsSend(ws, {
        type: MSG.ERROR,
        message: `Too many feedback sessions (max ${MAX_FEEDBACK_SESSIONS_PER_WS} per connection)`,
      });
      return;
    }
  }

  // Call the shared SpawnSession pipeline (services/session-spawn.mjs). All 6
  // shared steps (backend_id / ApplyModelDefaults / Create / workspace
  // resolve + mkdir / ResolveAgentDef + SerializeAgentForCli +
  // agent_model stamping / EnsureSession + ApplySessionContextLimit +
  // GetSessionCwd_ + provider_env + Spawn + Update + Flush + Broadcast) live
  // there. HandleSessionCreate retains only the WS-specific concerns:
  //   - input type check (above) + MAX_ACTIVE_SESSIONS guard (above)
  //   - feedback_flag computation + per-WS counter (above + below)
  //   - ws._active_session_id (set on success below)
  //   - WsSend error responses on AGENT_RESOLVE_FAIL / Spawn throw (below)
  //
  // SpawnSession is synchronous (no internal awaits). Errors thrown after
  // Create carry `err.session_id` so we can Delete (AGENT_RESOLVE_FAIL) or
  // Update status=stopped (Spawn throw) the orphaned row. Spec §4.5 fallback
  // table: WS caller catches; RPC caller (SpawnSessionForRpc) lets it
  // propagate to _HandleRpcRequest's catch.
  try {
    const { session } = SpawnSession(ctx, {
      ws,
      msg,
      id: undefined,
      name: msg.name,
      name_is_default: msg.name_is_default === true,
      workspace: msg.workspace,
      features: side
        ? { ...msg.features, bypass_permissions: side_parent?.features?.bypass_permissions !== false }
        : msg.features,
      post_create_fields: side ? {
        side_parent_id, side_request_id,
        ...(side_first_input ? { side_first_input, side_first_input_status: "pending" } : {}),
      } : undefined,
      cli_backend_id: msg.cli_backend_id,
      feedback: feedback_flag,
      agent: msg.agent,
      agent_source_workspace: msg.agent_source_workspace,
      agent_def_cache: msg.agent_def_cache,
    });

    if (side) {
      ws._interest_sessions?.add(session.id);
      if (side_first_input) QueueSideFirstInput_(ctx, ws, session.id, side_request_id, side_first_input);
      return;
    }

    // Bump the per-connection counter after a successful Create so the next
    // feedback create on the same WS connection sees the new count.
    if (feedback_flag) {
      ws._feedback_session_count = (ws._feedback_session_count || 0) + 1;
    }

    // WS-specific: mark this connection's active session. SpawnSession already
    // did Update({status:idle, pid}) + Flush + Broadcast(MakeSessionCreatedMessage)
    // inside its pipeline (step 7), so we only need to set the active pointer.
    ws._active_session_id = session.id;
    // §4.2.2: create 顺手 add 到 interests —— 跟随 _active_session_id 模式。
    // 旧客户端 (m2-2 未合并 / 未声明 → undefined) 跳过；只在已声明 Set 时加入，
    // 避免对未声明客户端写入其不存在的属性。
    if (ws._interest_sessions) ws._interest_sessions.add(session.id);
    // Migration handoff (spec 2026-11-11 §4.4): a valid draft is delivered as a
    // one-shot unicast to the creating socket only. Not persisted; the client
    // writes it into the new session's composer draft.
    const draft = NormalizeSessionDraft_(msg.draft);
    if (draft) WsSend(ws, MakeSessionDraftMessage(session.id, draft));
  } catch (err) {
    if (side) {
      // Only release the ticket of this unannounced, never-started child.
      // A later failure must not let a retry create a second live PTY.
      const row = err?.session_id && session_store.Get(err.session_id);
      if (row && row.side_request_id === side_request_id && row.side_parent_id === side_parent_id &&
          row.pid == null && !ctx.pty_manager.IsAlive(row.id)) {
        CleanupSessionResources_(ctx, row.id);
        // No CLI was launched. Remove just the private cwd link, without scanning history.
        CleanupCliConversations_(ctx, row.id, row.workspace, []);
        session_store.Delete(row.id);
      }
      console.error("[server] Failed to create side session", err?.message);
      return WsSend(ws, { type: MSG.ERROR, code: "SIDE_SESSION_UNAVAILABLE", side_request_id,
        message: "btw 启动失败，请重试。" });
    }
    if (err && typeof err.message === "string" && err.message.startsWith("AGENT_RESOLVE_FAIL")) {
      // Iron rule #1: Delete the orphaned session row so server state matches
      // the client (no session to show). SpawnSession attached session_id
      // after Create (step 2) so we can target the right row.
      WsSend(ws, {
        type: MSG.ERROR,
        code: "AGENT_RESOLVE_FAIL",
        message: `Agent "${msg.agent}" not found`,
      });
      if (err.session_id) {
        session_store.Delete(err.session_id);
      }
      return;
    }
    // Any other throw from SpawnSession — most commonly pty_manager.Spawn
    // throwing (spec §4.5 Open Q #1: shared function doesn't catch Spawn
    // throw, caller decides). Mark the session stopped so the UI shows it
    // as inactive (not idle-with-no-PTY). No Broadcast — don't advertise a
    // stopped session as created (plan §4.5: "no Broadcast" on Spawn throw).
    if (err && err.session_id) {
      console.error(
        `[server] Failed to spawn PTY for session ${err.session_id}:`,
        err.message,
      );
      session_store.Update(err.session_id, { status: "stopped" });
    } else {
      // Pre-Create throw (e.g., ApplyModelDefaults, ResolveBackendId_): no
      // session row to clean up. Surface the error to the client.
      WsSend(ws, { type: MSG.ERROR, message: err?.message || String(err) });
    }
    return;
  }
}

/**
 * spec 2026-11-18 §4.2:stop 之后的整会话快照改为调度式 —— 同一会话同一时刻
 * 至多一个在飞 job(重复 stop 不叠快照)。job 先让出一次事件循环,再装配、
 * 广播;整段 try/catch:失败只告警,绝不把异常抛进事件循环。
 * @returns {Promise<void>} 在飞 job 的 Promise(去重时返回同一个)
 */
const StopSnapshotsInflight_ = new Map();

export function ScheduleStopSnapshot_(ctx, session_id) {
  const existing = StopSnapshotsInflight_.get(session_id);
  if (existing !== undefined) return existing;
  const job = (async () => {
    try {
      await YieldLoop_();
      const snap = await MakeSnapshot(ctx, session_id);
      // review P2:装配跨多个事件循环片,期间会话可能被删除 —— 广播前重查,
      // 不给已消失的会话投递迟到快照(客户端会为死 id 累积陈旧记录)。
      if (snap && ctx.session_store.Get(session_id)) {
        BroadcastSession(ctx, session_id, snap, "snapshot");
      }
    } catch (err) {
      console.warn(`[server] stop snapshot ${session_id} failed: ${err?.message ?? err}`);
    } finally {
      StopSnapshotsInflight_.delete(session_id);
    }
  })();
  StopSnapshotsInflight_.set(session_id, job);
  return job;
}

export async function HandleSessionStop(ctx, _ws, msg) {
  const { session_id } = msg;
  if (!session_id) return;
  const child = ctx.session_store.Get(session_id);
  if (msg.side_parent_id !== undefined && !WritableSide_(ctx, child, msg.side_parent_id)) return SideUnavailable_(_ws);
  ReleaseSideChildren_(ctx, session_id);
  console.log(`[server] Stopping session ${session_id}`);
  ctx.goals?.pause(session_id, "用户停止");
  ctx.pty_manager.Kill(session_id);
  // Flush any in-flight 16ms batch before the snapshot so clients don't
  // see post-snapshot duplicated bytes (§4.7).
  DrainPendingData(ctx, session_id, "broadcast");
  CleanupSessionResources_(ctx, session_id);
  // pending_schedules:[] — 用户 Stop 是死亡路径之一;徽标是活跃性主张,进程停
  // 即灭。不能指望扫描器降级:ScanOnce_ 只扫 alive 会话,stopped 会话永远收不到
  // ApplyTrueState_ 的 [] 覆写。清理后的快照从 store 读,自动带 [] —— 重连
  // 权威链闭环。
  ctx.session_store.Update(session_id, { status: "stopped", pid: null, exit_code: 0, pending_schedules: [] });
  if (child?.side_parent_id) {
    ctx.session_store.Update(session_id, { side_parent_id: null });
    ctx.session_store.Flush();
  }
  Broadcast(ctx, MakeSessionEndedMessage(session_id, 0));
  // 派发级联(spec 2026-12-06 §4.2):父停 → 它派发的存活子会话一并停(行与历史保留)
  ctx.dispatch_registry?.StopChildren?.(session_id);
  // spec 2026-11-18 §4.2:快照仍然构建(停会话尾部 + 终态让所有 pane 收敛),
  // 但不再在本 tick 同步等待 —— 停止动作立即返回,重活在让出后的调度 job 里
  // 分片执行(用户口径:关闭可以慢慢关,不能一下卡死整站)。
  ScheduleStopSnapshot_(ctx, session_id);
}

export function HandleSessionDelete(ctx, _ws, msg) {
  const { session_id } = msg;
  if (!session_id) return;
  const session = ctx.session_store.Get(session_id);
  if (msg.side_parent_id !== undefined && !WritableSide_(ctx, session, msg.side_parent_id)) {
    return SideUnavailable_(_ws);
  }
  ReleaseSideChildren_(ctx, session_id);
  console.log(`[server] Deleting session ${session_id}`);
  const stopped = ctx.pty_manager.Kill(session_id);
  CleanupSessionResources_(ctx, session_id);
  ctx.token_ledger?.Remove(session_id); // MR-3 §3.2:整会话五字段出表(C14,issue #5)
  ctx.shell_state?.Forget_(session_id); // bubble-shells §5.1:删除会话即出表(退出只翻终态,保留列表)
  ClearRegistry(session_id);
  // session_store.Delete is the single source of truth: it removes the
  // storage file synchronously before dropping the record + tombstoning
  // the id. C-1 dead — no orphan files survive a delete.
  // 派发级联(spec 2026-12-06 §4.2):必须在删父行之前 —— 子会话行保留
  // parent_session_id(悬空),客户端已有「父不在则顶层渲染」分支。
  ctx.dispatch_registry?.StopChildren?.(session_id);
  // The ROW goes now, whatever its stop is still doing (review 810 #20): a Windows work-item / WSL session's CLI
  // dies off the event loop (PtyManager.Kill hands back its stop, up to its pkill's 15 s), and a server that went
  // away inside that window — shutdown, a crash — never ran the deferred delete: the row stayed on disk and the
  // session the user deleted came back with the next start. Only the CLI's own files wait for it to be gone (below).
  try {
    ctx.session_store.Delete(session_id);
  } catch (err) {
    console.error(`[server] Delete ${session_id} failed: ${err.message}`);
    // Fall through to broadcast — clients should still drop their reference
    // so the UI does not show a session that the server has stopped tracking.
  }
  // The files go once the CLI is gone — or the CLI, still writing, brings the conversation file back (on Windows it
  // may hold it, and the delete fails). An ordinary session is dead when Kill returns: nothing is waited for and
  // the delete is over when this returns, as before. The stop never rejects; and should the deferred part throw
  // (the conversation cleanup), it is logged and the delete is still broadcast — this runs with no caller left to
  // throw to (review 810 #35/#53: an unhandled rejection left the clients never told the session was deleted).
  const finish = () => {
    try {
      if (session && session.workspace) {
        CleanupCliConversations_(ctx, session_id, session.workspace);
      }
    } catch (err) {
      console.error(`[server] Delete ${session_id}: cleaning its CLI conversations failed: ${err?.message ?? err}`);
    }
    Broadcast(ctx, MakeSessionDeletedMessage(session_id));
  };
  if (typeof stopped?.then === "function") stopped.then(finish, finish);
  else finish();
}

export async function HandleSessionSwitch(ctx, ws, msg) {
  const { session_id } = msg;
  if (!session_id) return;

  // Tombstone supersede path (§4.9): if the client asks for a dead ID and
  // we know its successor, redirect them. Skip live snapshot work — the
  // client will re-issue switch for the new id.
  // MR-1 §5.2: a tombstone with NO successor used to fall through silently
  // (armed client pending → 10s timeout hang, RC2). The id is dead —
  // answer with the existing session-deleted message (identical
  // semantics, zero new protocol surface); the client's session-deleted
  // case drains its pending on receipt (§5.3 Y1).
  if (ctx.session_store.IsTombstoned(session_id)) {
    const superseder = ctx.session_store.FindBySourceUuid(session_id);
    if (superseder) {
      WsSend(ws, MakeSessionSupersededMessage(session_id, superseder.id));
    } else {
      WsSend(ws, MakeSessionDeletedMessage(session_id));
    }
    return;
  }

  const prev = ws._active_session_id;
  ws._active_session_id = session_id;
  // §4.2.2: switch 顺手 add 到 interests —— 跟随 _active_session_id 模式。
  // 旧客户端 (m2-2 未合并 / 未声明 → undefined) 跳过；只在已声明 Set 时加入。
  if (ws._interest_sessions) ws._interest_sessions.add(session_id);
  ctx.session_store.Update(session_id, { last_active_at: Date.now() });
  if (prev !== session_id) {
    console.log(`[server] Client switched to session ${session_id}`);
  }

  const session = ctx.session_store.Get(session_id);
  if (!session) {
    // MR-1 §5.2: was a silent return — the client's armed pending hung to
    // the 10s timeout (RC2).
    WsSend(ws, MakeSnapshotUnavailableMessage(session_id, "not-found"));
    return;
  }

  // Single code path for live and dead PTY: always send a snapshot to the
  // requesting client. MakeSnapshot reads from SessionStorage (or the
  // scrollback fallback during migration) and bundles the rendered tail
  // with full session meta. H-1, M-1, M-3 dead. Async per Y1 (folded
  // window): await before the truthiness guard — a Promise is always truthy.
  //
  // MR-1 §5.2 handler-level net: HandleSessionSwitch is async and the
  // dispatch catch in connection.mjs (:135) only intercepts SYNC throws —
  // an async rejection (raw-arm ReadTail disk errors, GetStructuredHotEvents_,
  // ParseRawTailStructured_, NextSnapshotSeq) surfaces as unhandledRejection
  // (shutdown.mjs logs it, nobody replies). Only a net around THIS await
  // can answer it: snapshot-unavailable reason "error".
  let snap = null;
  try {
    snap = await MakeSnapshot(ctx, session_id);
  } catch (err) {
    console.warn(`[server] session-switch snapshot ${session_id} failed: ${err?.message}`);
    WsSend(ws, MakeSnapshotUnavailableMessage(session_id, "error"));
    return;
  }
  if (snap) {
    WsSend(ws, snap);
  } else {
    // MakeSnapshot null has exactly one site (session missing, :296-297)
    // — same cause as !session above, same reply.
    WsSend(ws, MakeSnapshotUnavailableMessage(session_id, "not-found"));
  }
}

// Bubble history backfill (spec 2026-09-16 §5.3 d2): one page of older
// structured events per history-request, unicast to the requesting client
// only — each client walks its own scroll position, so this is a
// request-answer pair, never a Broadcast. Gate chain mirrors
// ProcessHistoryRequest_ (H9 kill-switch → session exists → unstamped-pi drop — stamped pi passes, the service's storage_gen gate is the截留点; out-11 mirrors the out-3 snapshot outer gate); every
// failure is a silent drop (§5.2 dialog-respond 拒收先例): a dropped request
// never disturbs the requesting client's live stream. Payload fields are
// coerced at this untrusted boundary — a non-string cursor/anchor_id reads
// as absent — so ParseClientMessage stays a type-only whitelist parser.
export async function HandleHistoryRequest(ctx, ws, msg) {
  if (ctx.config?.bubble_history === false) return;         // H9 门
  const { session_id } = msg;
  if (!session_id) return;
  const session = ctx.session_store.Get(session_id);
  if (!session || ((session.cli_backend_id ?? "sessionDae") === "pi" && session.ui_generation !== "bubble")) return;   // §5.3 门,零回包(仅无戳 pi;有戳 pi 放行,服务层 storage_gen 截留 —— out-11,对称 out-3 快照外门)
  const reply = await ProcessHistoryRequest_(ctx, session_id, {
    cursor: typeof msg.cursor === "string" ? msg.cursor : null,
    anchor_id: typeof msg.anchor_id === "string" ? msg.anchor_id : undefined,
    agent_id: typeof msg.agent_id === "string" ? msg.agent_id : undefined,
    agent_ev_floor: typeof msg.agent_ev_floor === "number" ? msg.agent_ev_floor : undefined,
  });
  // I7 (2026-12-19 §4.3 C5): echo the caller's request_id so every path —
  // local, legacy node-input, RPC return value — answers with the same handle
  // and the browser can drop a stale page.
  if (reply && typeof msg.request_id === "string" && msg.request_id.length > 0) {
    reply.request_id = msg.request_id;
  }
  if (reply) WsSend(ws, reply);
}

// D3(spec 2026-09-23 §4.D3)按需对账通道 handler —— session 家族
// (HandleHistoryRequest 同居先例)。client 声明「对这些 agent 我有疑问」→
// server 从 session.db 现算权威 8 键条目,恰一帧 reply(仅发请求 ws,不
// Broadcast;agents 可为空数组 = DB 对全集无 own-task 事实)。无 pending
// 生命周期(D3 刻意:fire-and-forget,丢一帧 reply 不产生更差状态,下一
// 触发器/下一拍快照自愈,无「永远等不到治愈事件」卡死态)。错误映射
// (集中,契约钉死):
//   session 记录缺席 / agent_ids 非数组 / 空 / 含非字符串 → 零帧 + warn;
//   DbGate_ 三级链失败(含 migration-pending)→ 零帧 + warn(不触发
//   MaybeSpawnLazyMigration_ —— 读 handler 零写副作用,迁移由快照路径负责);
//   合法请求 → 恰一帧 reply。
const AGENT_RECONCILE_MAX_IDS = 256;   // D3:server 侧截断上限

export function HandleAgentReconcile(ctx, ws, msg) {
  const { session_id } = msg;
  const malformed = !session_id
    || !Array.isArray(msg.agent_ids)
    || msg.agent_ids.length === 0
    || msg.agent_ids.some((id) => typeof id !== "string");
  if (malformed) {
    console.warn(`[agent-reconcile] dropped malformed request (session_id=${session_id ?? "none"})`);
    return;
  }
  const session = ctx.session_store.Get(session_id);
  if (!session) {
    console.warn(`[agent-reconcile] unknown session ${session_id}; no reply`);
    return;
  }
  let agent_ids = msg.agent_ids;
  if (agent_ids.length > AGENT_RECONCILE_MAX_IDS) {
    console.warn(`[agent-reconcile] ${session_id}: ${agent_ids.length} agent_ids > ${AGENT_RECONCILE_MAX_IDS}; truncating`);
    agent_ids = agent_ids.slice(0, AGENT_RECONCILE_MAX_IDS);
  }
  const sdb = DbGate_(ctx, session_id);
  if (sdb === null) {
    console.warn(`[agent-reconcile] ${session_id}: DB gate unavailable; no reply`);
    return;
  }
  try {
    const agents = sdb.ReadAgentsState_(session_id, agent_ids, IsLiveSessionStatus_(session.status));
    WsSend(ws, MakeAgentReconcileReplyMessage(session_id, agents));
  } catch (err) {
    console.warn(`[agent-reconcile] ${session_id} failed: ${err?.message}`);
  }
}

export async function HandleSessionActivate(ctx, ws, msg) {
  const { session_id } = msg;
  if (!session_id) return;
  const session = ctx.session_store.Get(session_id);
  if (!session) return;

  // Imported read-only sessions (spec 2026-11-11 §4.8): no PTY exists and none
  // may be created. Serve the history snapshot and stop — the client hides the
  // activate affordance, this is the server-side backstop.
  if (session.read_only === true) {
    try {
      const snap = await MakeSnapshot(ctx, session_id);
      if (snap) WsSend(ws, snap);
    } catch (err) {
      console.warn(`[server] read-only snapshot ${session_id} failed: ${err?.message}`);
    }
    return;
  }

  // Hot path: PTY already alive. Only the requesting tab needs to reset+
  // replay; other tabs are already in sync with the live data stream.
  // Async per Y1 (folded window): await before the truthiness guard.
  if (ctx.pty_manager.IsAlive(session_id)) {
    const snap = await MakeSnapshot(ctx, session_id);
    if (snap) WsSend(ws, snap);
    return;
  }

  // Guard: enforce the live session limit (suspended does not count).
  const max_active = MaxActiveSessions_(ctx);
  const active_count = ActiveSessionCount_(ctx);
  if (active_count >= max_active) {
    WsSend(ws, {
      type: MSG.ERROR,
      // Machine-readable cap rejection (spec 2026-11-10 §4 D1): without a
      // code the client's error dispatcher drops the frame (ws-store.ts
      // gates on code) and the user sees a silent no-op. `limit` carries
      // the cap so the client can render the count without parsing text.
      code: "MAX_ACTIVE_SESSIONS",
      limit: max_active,
      message: `Maximum ${max_active} active sessions reached. Stop a session first.`,
    });
    return;
  }

  console.log(`[server] Activating session ${session_id}`);
  // A WSL row's Linux leftovers are cleared off the event loop BEFORE the cold respawn, the same as the model
  // switch's kill-then-respawn and the boot's auto-restart (review 810, round 3 #11: without this the ▶ fell to
  // IsolatedSpawnInputs' synchronous fallback — wsl.exe held every session's PTY output and every HTTP request
  // for up to its whole 2 s bound). Not confirmed — the activation is refused and said to the asking tab, never
  // a respawn that puts two CLIs on one session. A non-WSL row answers true at once: unchanged.
  if (!(await ClearWslLeftoverAsync(session))) {
    WsSend(ws, {
      type: MSG.ERROR,
      code: "RESPAWN_REFUSED",
      session_id,
      message: `会话 ${session_id} 的重启被拒绝：其 Linux 侧（WSL）无法确认已结束 —— 请先停止该会话再重新打开`,
    });
    return;
  }
  // Cold respawn: PTY died (or never spawned). The post-respawn output
  // stream may not begin with a clear-screen, so every connected client
  // must reset+replay to converge on the same display content. C-2 dead.
  //
  // EnsureSession is idempotent — opens the append fd if not already open
  // and runs the integrity check (§4.9) so a partial trailing ANSI escape
  // from a prior crash is trimmed before respawn starts writing.
  // Cold respawn: shared with the relay resume path (services/session-respawn).
  // LazyRespawn runs EnsureSession internally; feedback sessions get their
  // prompt re-injected by the shared helper.
  RespawnSession_(ctx, session, { on_data: HandlePtyData, on_exit: HandlePtyExit });
  // Snapshot's session meta carries the full features map, so the separate
  // feature-update broadcast that lived here is no longer needed (per §4.4).
  // pty-lifecycle still emits runtime feature-update for bypass_permissions
  // drift detected from CLI output — that's an event-driven delta, not a
  // state-change broadcast, so it stays. Async per Y1 (folded window):
  // await before the truthiness guard.
  const snap = await MakeSnapshot(ctx, session_id);
  if (snap) BroadcastSession(ctx, session_id, snap, "snapshot");
}

/**
 * Apply a user-initiated rename to an existing session. Validates the new
 * name, persists `{ name, name_source: "user" }` via SessionStore.Update, and
 * broadcasts the change so every connected tab converges.
 *
 * The `name_source: "user"` lock is the spec's core invariant — it disables
 * the AI auto-renamer for this session forever (services/session-title only
 * acts on `name_source === "default"`). Without this lock the next AI idle
 * tick would overwrite whatever the user just typed.
 *
 * Failure modes (silent — sends an `error` to the requesting ws, no broadcast):
 *   - missing/invalid session_id
 *   - session not found
 *   - session tombstoned (deleted)
 *   - name validation fails (empty, too long, control chars)
 *
 * No-op when the trimmed name equals the current name (still confirms via a
 * broadcast so other tabs that may hold an unsynced draft converge).
 */
export function HandleSessionRename(ctx, ws, msg) {
  const { session_id } = msg;
  if (!session_id || typeof session_id !== "string") {
    WsSend(ws, { type: MSG.ERROR, message: "session-rename: missing session_id" });
    return;
  }
  if (ctx.session_store.IsTombstoned(session_id)) {
    WsSend(ws, { type: MSG.ERROR, message: "Cannot rename a deleted session" });
    return;
  }
  const existing = ctx.session_store.Get(session_id);
  if (!existing) {
    WsSend(ws, { type: MSG.ERROR, message: "Session not found" });
    return;
  }
  if (msg.side_detach_from !== undefined) {
    if (msg.name !== undefined || !WritableSide_(ctx, existing, msg.side_detach_from)) {
      return SideUnavailable_(ws);
    }
    return DetachSides_(ctx, [existing]);
  }
  const validation = ValidateSessionName(msg.name);
  if (!validation.ok) {
    WsSend(ws, { type: MSG.ERROR, message: validation.message });
    return;
  }
  const trimmed = validation.name;
  ctx.session_store.Update(session_id, { name: trimmed, name_source: "user" });
  // Sync the new name to relay-server so relay-app shows the updated title
  // (issue: relay-app session name alignment). Fire-and-forget; failure is
  // best-effort and will not block the local rename or broadcast.
  ctx.machine_client?.SyncSessionTitle?.(session_id, trimmed);
  console.log(`[server] Renamed session ${session_id}: "${existing.name}" → "${trimmed}"`);
  Broadcast(ctx, MakeSessionRenamedMessage(session_id, trimmed, "user"));
}

export function HandleSessionRestore(ctx, _ws, msg) {
  const { sessions: restore_list } = msg;
  if (!Array.isArray(restore_list) || restore_list.length === 0) return;

  for (const item of restore_list) {
    try {
      if (item.cli_backend_id === "pi") {
        RestorePiItem_(ctx, item);
      } else {
        RestoreSessionDaeItem_(ctx, item);
      }
    } catch (err) {
      console.warn(`[session-restore] item ${item?.id} failed: ${err?.message || err}`);
    }
  }
}

// Existing sessionDae restore logic — byte-for-byte unchanged from the
// pre-P2.5 HandleSessionRestore body. Each item is independent.
function RestoreSessionDaeItem_(ctx, item) {
  if (!item.id || !item.name || !item.workspace) return;

  // Dedup: skip if a live session already references this workspace_uuid
  // as its source (resolves the duplicate-on-restart bug from §5.6 — the
  // history scanner emits the same workspace_uuid on every restart).
  if (ctx.session_store.FindBySourceUuid(item.id)) return;

  // Tombstone honored: if the workspace_uuid was deleted before, skip.
  // The destructive escape hatch (wipe sessions.json) remains the only
  // way to bring it back — per §4.6 this is intentional.
  if (ctx.session_store.IsTombstoned(item.id)) return;

  // Allocate a fresh session_id (I6: IDs are never reused). The original
  // workspace_uuid is recorded as source_workspace_uuid so:
  //   - HandleSessionSwitch can resolve a stale client-held id to the
  //     fresh successor via FindBySourceUuid (§4.9 supersede path).
  //   - LazyRespawn's --resume points at the right CLI conversation file.
  const session = ctx.session_store.Create({
    name: item.name,
    workspace: resolve(item.workspace),
    features: {
      bypass_permissions: true,
      model: "",
      thinking: "enabled",
      // Same unified decision chain as creation (single semantic source).
      // Restored sessions boot with model="" (the CLI resume determines the
      // real model), so this resolves to "medium" (canon-miss).
      effort: ResolveCreationEffort_(ctx, ""),
      provider: "",
    },
    source_workspace_uuid: item.id,
  });
  ctx.session_store.Update(session.id, { status: "stopped" });
  // Open per-session storage so HandlePtyData's dual-write does not throw
  // if the user activates this restored session next.
  if (ctx.session_storage) {
    try { ctx.session_storage.EnsureSession(session.id); }
    catch (err) { console.warn(`[session-storage] EnsureSession ${session.id} failed: ${err.message}`); }
  }
  Broadcast(ctx, MakeSessionCreatedMessage(ctx.session_store.Get(session.id), ctx.config));
  console.log(`[server] Restored historical session ${item.id} → ${session.id}: ${item.name}`);
}

// pi restore: reuse the original pi UUID so pi --session-id resumes the
// ORIGINAL conversation (pi's --session-id is exact-match-or-create — a
// different web session id would spawn an empty session and lose history).
//
// D5 (iron rule): FULL re-validate before Create — confirm the pi JSONL
// file still exists on disk AND its header.id === item.id. Failure →
// throw → caller catch+skip → NO session created (user is not misled
// into "restored but empty").
function RestorePiItem_(ctx, item) {
  if (!item.id || !item.name || !item.workspace) return;

  // Normalize id to lowercase once — pi UUIDv7 is lowercase and FindPiSessionOnDisk_
  // matches case-insensitively, so the header compare must too (else a correct
  // file with the same id in different casing would be spuriously rejected).
  const id = String(item.id).toLowerCase();

  // D2-c dedup (cross-backend safe). Get() covers both live and any
  // previously-restored pi session with the same id.
  const existing = ctx.session_store.Get(id);
  if (existing) {
    if (existing.cli_backend_id === "pi") return;              // idempotent
    // R3: id collides with a non-pi session — refuse to overwrite.
    throw new Error(`pi id ${id} collides with ${existing.cli_backend_id} session`);
  }
  if (ctx.session_store.IsTombstoned(id)) {
    throw new Error(`pi id ${id} is tombstoned`);                // R2
  }

  // D5 full re-validate (iron rule): locate the pi JSONL by UUID and
  // confirm its header still references this exact session id.
  const pi_root = ctx.config?.pi_sessions_root || null;
  const path = FindPiSessionOnDisk_(pi_root, id);
  if (!path) {
    throw new Error(`pi session ${id} not found on disk (deleted between list and restore)`);
  }
  let header = null;
  try {
    header = ParsePiSessionHeader_(ReadFirstLineSync_(path));
  } catch (err) {
    throw new Error(`pi session ${id} header unreadable: ${err.message}`);
  }
  if (!header || header.id !== id) {
    throw new Error(`pi session ${id} header mismatch (got ${header?.id})`);
  }
  // Workspace integrity: the persisted workspace must match the pi file's
  // real cwd, else a stale/malicious client could store a misleading label.
  // (The actual spawn cwd is pi's own concern; this guards the stored record.)
  const workspace = resolve(item.workspace);
  if (header.cwd !== workspace) {
    throw new Error(`pi session ${id} workspace mismatch: header=${header.cwd} vs item=${workspace}`);
  }

  // Reuse original pi UUID — pi --session-id resumes the original
  // conversation. features.effort intentionally empty (pi has no effort).
  const session = ctx.session_store.Create({
    id,
    name: item.name,
    workspace,
    cli_backend_id: "pi",
    features: {
      bypass_permissions: false,
      thinking: "enabled",
      model: "",
      effort: "",
      provider: "",
    },
  });
  ctx.session_store.Update(session.id, { status: "stopped" });
  if (ctx.session_storage) {
    try { ctx.session_storage.EnsureSession(session.id); }
    catch (err) { console.warn(`[session-storage] EnsureSession ${session.id} failed: ${err.message}`); }
  }
  Broadcast(ctx, MakeSessionCreatedMessage(ctx.session_store.Get(session.id), ctx.config));
  console.log(`[server] Restored pi session ${id} (resumes original conversation): ${item.name}`);
}
