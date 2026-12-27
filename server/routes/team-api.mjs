// web/server/routes/team-api.mjs
//
// HTTP endpoints for Agent Teams.  Two groups per spec §6.4:
//
//   External (browser-reachable):
//     GET  /api/teams
//     GET  /api/teams/:id                  (response includes team_token per YL-R5)
//     GET  /api/teams/:id/tasks
//     POST /api/teams/:id/dissolve
//     POST /api/teams/:id/reassign-lead    (X-SessionDae-Team-Token required, YL-R1)
//
//   Loopback only (CLI internal; LoopbackOnly + RequireTeamToken):
//     POST /api/teams/:id/tasks
//     POST /api/teams/:id/tasks/:tid/claim
//     POST /api/teams/:id/tasks/:tid/submit
//     POST /api/teams/:id/tasks/:tid/heartbeat
//     POST /api/teams/:id/spawn            (X-SessionDae-Agent-Id + caller-is-lead check)
//     POST /api/teams/:id/leave
//     POST /api/teams/:id/re-register
//
// Mutex contract (spec §5.5):
//   - /spawn, /reassign-lead, /dissolve     → acquire per-team mutex
//   - /re-register (drift path)              → acquire per-team mutex
//   - /tasks (create), /claim, /submit,      → NO per-team mutex; proper-lockfile
//     /heartbeat, /leave                       on tasks.json provides the serialization
//
// We never expose the existence of a non-existent endpoint or an unreachable
// loopback handler — LoopbackOnly failures return 404 to avoid leaking topology.
import {
  CreateTask,
  ClaimTask,
  SubmitTask,
  UpdateHeartbeat,
  ListTasks,
  RollbackStale,
  UpdateTask,
  DeleteTask,
  AppendEvent,
} from "../services/team-task-store.mjs";
import { AppendMessage, ListMessages } from "../services/team-message-store.mjs";
import { SubmitToSession_ } from "../services/pty-submit.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeTeamTaskRemovedMessage } from "../protocol.mjs";
import { IsValidId } from "../utils/id-validation.mjs";

// ---------- middleware helpers ----------

export function IsLoopback(req) {
  const ip = req.socket && req.socket.remoteAddress;
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

// C-1: team_id and task_id arrive from req.params and flow into path.join
// (team-store.TeamDir / team-task-store TASKS_PATH).  Without validation,
// a value like "../../foo" escapes ~/.claude/teams/.  We constrain both
// ids to the UUID-format strings the team-store actually mints; anything
// else gets a 400 before touching disk.  The predicate itself lives in
// utils/id-validation.mjs so ws/team-handlers.mjs can share the same gate.

export function RequireTeamToken(ctx, req) {
  const token = req.headers["x-sessiondae-team-token"];
  if (!token) return null;
  const entry = ctx.team_acl.Lookup(token);
  if (!entry || entry.status !== "active") return null;
  return entry; // { team_id, status }
}

// ---------- response helpers ----------

function SendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}
function Send200(res, obj) { SendJson(res, 200, obj); }
function Send400(res, reason) { SendJson(res, 400, { error: reason }); }
function Send403(res, reason) { SendJson(res, 403, { error: reason }); }
function Send404(res) { SendJson(res, 404, { error: "not found" }); }
function Send500(res, reason) { SendJson(res, 500, { error: reason }); }

// Parse JSON body with a hard cap.  Returns the payload on success or sends
// the error response and returns null.
function ReadJsonBody(req, res, max_bytes, cb) {
  let body = "";
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    body += chunk;
    if (body.length > max_bytes) {
      aborted = true;
      SendJson(res, 413, { error: "Payload too large" });
      req.resume();
    }
  });
  req.on("error", () => { /* client aborted */ });
  req.on("end", () => {
    if (aborted) return;
    let payload;
    try { payload = body.length === 0 ? {} : JSON.parse(body); }
    catch { return Send400(res, "Invalid JSON"); }
    cb(payload);
  });
}

const MAX_BODY = 64 * 1024;
// 队友消息请求体上限：内容上限 32KiB（UTF-8 字节）+ JSON 转义开销。
const MAX_MESSAGE_BODY = 128 * 1024;
const MAX_MESSAGE_CONTENT_BYTES = 32 * 1024;
// Slash-injected loopback prompts are bounded tighter than MAX_BODY so a
// single oversized prompt cannot dominate tasks.json (MAX_TASKS_BYTES=1MiB).
// 8 KiB matches what the tasks-loopback header comment promises.
const MAX_LOOPBACK_PROMPT = 8 * 1024;

// ---------- 队友消息 helpers ----------

function TeamMemberById_(meta, agent_id) {
  if (!meta || !Array.isArray(meta.member_sessions)) return null;
  return meta.member_sessions.find((m) => m && m.agent_id === agent_id) || null;
}

/**
 * 解析消息收件人：
 *   - "*"：除发送者外的全部成员（无其他成员 → no_recipients）
 *   - 成员 agent_name（不区分大小写）→ agent_id → "lead" 别名（lead_agent_id）
 *   - 自己 → cannot_message_self；找不到 → unknown_recipient
 */
export function ResolveMessageTargets_(meta, caller_agent_id, to_raw) {
  const to = typeof to_raw === "string" ? to_raw.trim() : "";
  if (!to) return { ok: false, reason: "recipient_required" };
  const members = Array.isArray(meta?.member_sessions) ? meta.member_sessions : [];
  if (to === "*") {
    const targets = members.filter((m) => m.agent_id !== caller_agent_id);
    if (targets.length === 0) return { ok: false, reason: "no_recipients" };
    return { ok: true, to: "*", targets };
  }
  const lower = to.toLowerCase();
  let target = members.find((m) => String(m.agent_name || "").toLowerCase() === lower) || null;
  if (!target) target = members.find((m) => m.agent_id === to) || null;
  if (!target && lower === "lead") target = members.find((m) => m.agent_id === meta.lead_agent_id) || null;
  if (!target) return { ok: false, reason: "unknown_recipient" };
  if (target.agent_id === caller_agent_id) return { ok: false, reason: "cannot_message_self" };
  return { ok: true, to: target.agent_name || target.agent_id, targets: [target] };
}

function XmlEscapeAttr_(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 构造注入到目标成员 PTY 的 <teammate-message> 文本（属性 XML 转义，正文闭合标签转义）。 */
export function FormatTeammateMessage_(meta, from_member, record) {
  const role = from_member.agent_id === meta.lead_agent_id ? "lead" : "member";
  const from_name = from_member.agent_name || from_member.agent_id;
  const content = String(record.content ?? "").replace(/<\/teammate-message>/gi, "&lt;/teammate-message&gt;");
  return (
    `<teammate-message teammate_id="${XmlEscapeAttr_(from_member.agent_id)}"` +
    ` from="${XmlEscapeAttr_(from_name)}"` +
    ` role="${role}"` +
    ` team="${XmlEscapeAttr_(meta.name || "")}"` +
    ` message_id="${XmlEscapeAttr_(record.id)}">\n` +
    `${content}\n` +
    `</teammate-message>`
  );
}

// ---------- route registration ----------

export function RegisterTeamApiRoutes(router, ctx) {
  // ---- External ----

  router.get("/api/teams", (req, res) => {
    try {
      const teams = ctx.team_store.ListTeams().map(StripSensitive_);
      Send200(res, { teams });
    } catch (err) {
      console.error("[team-api] GET /api/teams:", err.message);
      Send500(res, "list_failed");
    }
  });

  router.get("/api/teams/:id", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    try {
      const meta = ctx.team_store.ReadMeta(req.params.id);
      if (!meta) return Send404(res);
      // YL-R5: include team_token in detail response (single-user trust model).
      Send200(res, { team: meta });
    } catch (err) {
      console.error("[team-api] GET /api/teams/:id:", err.message);
      Send500(res, "read_failed");
    }
  });

  router.get("/api/teams/:id/tasks", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    try {
      const meta = ctx.team_store.ReadMeta(req.params.id);
      if (!meta) return Send404(res);
      const { tasks } = ListTasks(ctx.team_store.TeamDir_(req.params.id));
      Send200(res, { team_id: req.params.id, tasks });
    } catch (err) {
      console.error("[team-api] GET /api/teams/:id/tasks:", err.message);
      Send500(res, "list_tasks_failed");
    }
  });

  router.post("/api/teams/:id/dissolve", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    ReadJsonBody(req, res, MAX_BODY, async () => {
      const team_id = req.params.id;
      const meta = ctx.team_store.ReadMeta(team_id);
      if (!meta) return Send404(res);
      try {
        await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
          const result = await ctx.team_lifecycle.DissolveTeam(team_id);
          if (!result.ok) return Send400(res, result.reason || "dissolve_failed");
          Send200(res, { ok: true, team_id });
        });
      } catch (err) {
        console.error(`[team-api] dissolve ${team_id}:`, err.message);
        Send500(res, err.message);
      }
    });
  });

  router.post("/api/teams/:id/reassign-lead", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const team_id = req.params.id;
      // YL-R1: external endpoint, but requires token.
      const entry = RequireTeamToken(ctx, req);
      if (!entry || entry.team_id !== team_id) return Send404(res);
      const new_lead_agent_id = payload && payload.new_lead_agent_id;
      if (!new_lead_agent_id || typeof new_lead_agent_id !== "string") {
        return Send400(res, "new_lead_agent_id required");
      }
      try {
        const result = await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
          return ctx.team_lifecycle.ReassignLead({ team_id, new_lead_agent_id });
        });
        Send200(res, { ok: true, ...result });
      } catch (err) {
        Send400(res, err.message);
      }
    });
  });

  // ---- Loopback-only ----

  router.post("/api/teams/:id/tasks", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const team_id = req.params.id;
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      if (!payload.title || typeof payload.title !== "string") return Send400(res, "title required");
      // I7: The lead-check + CreateTask sequence must run under the per-team
      // mutex so it cannot interleave with /reassign-lead.  Without this, a
      // former lead whose role just got transferred can still slip a task in
      // between our read of `meta.lead_agent_id` and the tasks.json write.
      // CreateTask itself takes the tasks.json flock, but the flock doesn't
      // cover the *meta read* — that's the gap we're plugging.
      try {
        await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
          const meta = ctx.team_store.ReadMeta(team_id);
          if (!meta) return Send404(res);
          if (caller_id !== meta.lead_agent_id) return Send403(res, "not_lead");
          const r = await CreateTask(
            ctx.team_store.TeamDir_(team_id),
            caller_id,
            {
              title: payload.title,
              description: payload.description || "",
              assigned_to: payload.assigned_to || null,
              dependencies: payload.dependencies || [],
            },
          );
          if (!r.ok) return Send400(res, r.reason);
          Send200(res, r);
        });
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  router.post("/api/teams/:id/tasks/:tid/claim", (req, res) => {
    if (!IsValidId(req.params.id) || !IsValidId(req.params.tid)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async () => {
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      try {
        const r = await ClaimTask(ctx.team_store.TeamDir_(req.params.id), req.params.tid, caller_id);
        if (!r.ok) return Send400(res, r.reason);
        Send200(res, r);
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  router.post("/api/teams/:id/tasks/:tid/submit", (req, res) => {
    if (!IsValidId(req.params.id) || !IsValidId(req.params.tid)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      try {
        const r = await SubmitTask(
          ctx.team_store.TeamDir_(req.params.id),
          req.params.tid,
          caller_id,
          {
            status: payload.status,
            result_summary: payload.result_summary || null,
            artifact_paths: payload.artifact_paths || [],
          },
        );
        if (!r.ok) return Send400(res, r.reason);
        Send200(res, r);
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  router.post("/api/teams/:id/tasks/:tid/heartbeat", (req, res) => {
    if (!IsValidId(req.params.id) || !IsValidId(req.params.tid)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async () => {
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      try {
        const r = await UpdateHeartbeat(ctx.team_store.TeamDir_(req.params.id), req.params.tid, caller_id);
        // Heartbeats are best-effort — even if rejected, return 200 with the
        // reason so the CLI can decide to back off; the spec says heartbeat
        // failure must not crash the worker.
        Send200(res, r);
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  router.post("/api/teams/:id/spawn", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const team_id = req.params.id;
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      if (!payload.agent_id || typeof payload.agent_id !== "string") return Send400(res, "agent_id required");
      if (!payload.agent_name || typeof payload.agent_name !== "string") return Send400(res, "agent_name required");
      try {
        await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
          const meta = ctx.team_store.ReadMeta(team_id);
          if (!meta) return Send404(res);
          // Server-side lead check (RED: don't trust client env).
          if (caller_id !== meta.lead_agent_id) return Send403(res, "not_lead");
          try {
            const result = await ctx.team_lifecycle.SpawnTeammate({
              team_id,
              agent_id: payload.agent_id,
              agent_name: payload.agent_name,
              loopback_url: BuildLoopbackUrl_(ctx),
              _skip_mutex: true, // we are inside the per-team mutex
            });
            Send200(res, { ok: true, member: result.member });
          } catch (err) {
            Send400(res, err.message);
          }
        });
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  router.post("/api/teams/:id/leave", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const team_id = req.params.id;
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      // If the caller is holding a task, roll it back so the stale scanner
      // doesn't need to wait the full threshold (spec §5 — `/leave` clears
      // heartbeat so stale detection fires immediately).  Pass
      // expected_assignee=caller_id so the rollback only fires if the task
      // is actually still held by this caller (spec §5.6 / I5).  Without
      // this guard a stale CLI claiming a task it no longer owns could
      // release someone else's claim.
      const current_task_id = payload && payload.current_task_id;
      if (current_task_id) {
        if (!IsValidId(current_task_id)) return Send400(res, "invalid_id");
        try {
          await RollbackStale(
            ctx.team_store.TeamDir_(team_id),
            current_task_id,
            { expected_assignee: caller_id },
          );
        } catch (err) {
          console.warn(`[team-api] leave rollback failed: ${err.message}`);
        }
      }
      Send200(res, { ok: true });
    });
  });

  // POST /api/teams/:id/tasks-loopback
  //
  // Slash-command channel: an ordinary CLI session (not a team member) types
  // `/<team-name> <prompt>` and the CLI's getTeamCommands handler POSTs here
  // to queue work for the team's lead.  Unlike /tasks (above) this endpoint
  // does NOT require a team token — any local process is trusted, same trust
  // model as other loopback endpoints.  The team's lead will claim the task
  // through the normal watcher → tasks.json pipeline.
  //
  // Constraints:
  //   - loopback-only (non-loopback peers see 404 to avoid leaking topology)
  //   - team must exist and be active (dissolved/stale teams reject 400)
  //   - prompt must be a non-empty string (≤8 KiB after JSON parse)
  //   - created_by is recorded as the literal string "slash" so audit logs
  //     can distinguish slash-injected tasks from lead-authored ones
  router.post("/api/teams/:id/tasks-loopback", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const team_id = req.params.id;
      const prompt = payload && typeof payload.prompt === "string" ? payload.prompt.trim() : "";
      if (!prompt) return Send400(res, "prompt required");
      // Cap matches the spec promised in the header comment.  Single oversized
      // task can otherwise approach MAX_TASKS_BYTES on its own and starve
      // legitimate tasks.  Check post-trim so trailing whitespace doesn't push
      // a legitimate prompt over the line.
      if (prompt.length > MAX_LOOPBACK_PROMPT) {
        return Send400(res, "prompt too long");
      }
      try {
        const meta = ctx.team_store.ReadMeta(team_id);
        if (!meta) return Send404(res);
        if (meta.status !== "active") return Send400(res, `status_${meta.status}`);
        // Trim title to a single line capped at 80 chars so the tasks panel
        // stays readable; description carries the full payload.
        const first_line = prompt.split("\n", 1)[0] || prompt;
        const title = first_line.length > 80 ? `${first_line.slice(0, 77)}...` : first_line;
        const r = await CreateTask(
          ctx.team_store.TeamDir_(team_id),
          "slash",
          { title, description: prompt, assigned_to: null, dependencies: [] },
        );
        if (!r.ok) return Send400(res, r.reason);
        Send200(res, { ok: true, task_id: r.task_id });
      } catch (err) {
        console.error(`[team-api] tasks-loopback ${team_id}:`, err.message);
        Send500(res, err.message);
      }
    });
  });

  router.post("/api/teams/:id/re-register", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const team_id = req.params.id;
      const agent_id = payload && payload.agent_id;
      const session_id = payload && payload.session_id;
      if (!agent_id || !session_id) return Send400(res, "agent_id and session_id required");

      // Cheap unlocked detection — read meta to see if drift exists at all.
      // If session_id matches, this is the idempotent no-op fast path; no
      // mutex required.  Drift triggers a single locked write below.
      const meta = ctx.team_store.ReadMeta(team_id);
      if (!meta) return Send400(res, "team_not_found");
      if (meta.status !== "active") return Send400(res, `status_${meta.status}`);
      const existing = (meta.member_sessions || []).find((m) => m.agent_id === agent_id);
      if (!existing) return Send400(res, "not_a_member");
      if (existing.session_id === session_id) {
        return Send200(res, { ok: true, drifted: false });
      }

      // Drift path — take the per-team mutex and do the actual write.
      try {
        const result = await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
          return ctx.team_lifecycle.RegisterTeammate({ team_id, agent_id, session_id });
        });
        if (!result.ok) return Send400(res, result.reason);
        Send200(res, { ok: true, drifted: !!result.drifted });
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  // POST /api/teams/:id/messages — 队友消息发送 + 持久化 + 注入目标成员 PTY
  router.post("/api/teams/:id/messages", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_MESSAGE_BODY, async (payload) => {
      const team_id = req.params.id;
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      try {
        const meta = ctx.team_store.ReadMeta(team_id);
        if (!meta) return Send404(res);
        if (meta.status !== "active") return Send400(res, `status_${meta.status}`);
        const caller = TeamMemberById_(meta, caller_id);
        if (!caller) return Send403(res, "not_member");
        const body = payload && typeof payload === "object" ? payload : {};
        const raw_content = typeof body.message === "string" ? body.message
          : (typeof body.content === "string" ? body.content : "");
        if (raw_content.trim().length === 0) return Send400(res, "content_required");
        if (Buffer.byteLength(raw_content, "utf8") > MAX_MESSAGE_CONTENT_BYTES) return Send400(res, "content_too_long");
        const resolved = ResolveMessageTargets_(meta, caller.agent_id, body.to);
        if (!resolved.ok) return Send400(res, resolved.reason);
        const appended = await AppendMessage(ctx.team_store.TeamDir_(team_id), {
          from_agent_id: caller.agent_id,
          from_agent_name: caller.agent_name || caller.agent_id,
          to: resolved.to,
          content: raw_content,
        });
        if (!appended.ok) return Send400(res, appended.reason);
        const record = appended.message;
        const text = FormatTeammateMessage_(meta, caller, record);
        const delivered = [];
        const failed = [];
        for (const target of resolved.targets) {
          const sid = target.session_id;
          const alive = !!sid && (typeof ctx.pty_manager?.IsAlive === "function" ? ctx.pty_manager.IsAlive(sid) : true);
          if (!alive) {
            failed.push({ agent_id: target.agent_id, agent_name: target.agent_name || target.agent_id, reason: "session_not_alive" });
            continue;
          }
          try {
            const r = await SubmitToSession_(ctx, sid, text, undefined);
            if (r && r.ok === false) {
              failed.push({ agent_id: target.agent_id, agent_name: target.agent_name || target.agent_id, reason: r.reason || "not_delivered" });
            } else {
              delivered.push({ agent_id: target.agent_id, agent_name: target.agent_name || target.agent_id, session_id: sid });
            }
          } catch (err) {
            failed.push({ agent_id: target.agent_id, agent_name: target.agent_name || target.agent_id, reason: "not_delivered" });
          }
        }
        try {
          AppendEvent(ctx.team_store.TeamDir_(team_id), {
            type: "team_message",
            message_id: record.id,
            seq: record.seq,
            from: caller.agent_id,
            to: record.to,
            delivered: delivered.map((x) => x.agent_id),
            failed: failed.map((x) => x.agent_id),
          });
        } catch { /* audit is best-effort */ }
        Send200(res, { ok: true, message_id: record.id, seq: record.seq, delivered, failed });
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  // GET /api/teams/:id/messages?after=<seq>&limit=<n> — 增量查询（消息补读）
  router.get("/api/teams/:id/messages", (req, res) => {
    if (!IsValidId(req.params.id)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    try {
      const meta = ctx.team_store.ReadMeta(req.params.id);
      if (!meta) return Send404(res);
      const after_raw = Number.parseInt(String(req.query?.after ?? "0"), 10);
      const limit_raw = Number.parseInt(String(req.query?.limit ?? ""), 10);
      const result = ListMessages(ctx.team_store.TeamDir_(req.params.id), {
        after_seq: Number.isFinite(after_raw) && after_raw > 0 ? after_raw : 0,
        limit: Number.isFinite(limit_raw) && limit_raw > 0 ? limit_raw : undefined,
      });
      Send200(res, { ok: true, messages: result.messages, next_seq: result.next_seq });
    } catch (err) {
      Send500(res, err.message);
    }
  });

  // POST /api/teams/:id/tasks/:tid/update — lead 更新任务字段（标题/描述/指派/依赖）
  router.post("/api/teams/:id/tasks/:tid/update", (req, res) => {
    if (!IsValidId(req.params.id) || !IsValidId(req.params.tid)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async (payload) => {
      const team_id = req.params.id;
      const tid = req.params.tid;
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      try {
        await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
          const meta = ctx.team_store.ReadMeta(team_id);
          if (!meta) return Send404(res);
          if (meta.status !== "active") return Send400(res, `status_${meta.status}`);
          if (!TeamMemberById_(meta, caller_id)) return Send403(res, "not_member");
          if (caller_id !== meta.lead_agent_id) return Send403(res, "not_lead");
          const body = payload && typeof payload === "object" ? payload : {};
          if (Object.prototype.hasOwnProperty.call(body, "status")) {
            return Send400(res, "use_claim_or_submit");
          }
          const patch = {};
          const title_raw = body.title !== undefined ? body.title : body.subject;
          if (title_raw !== undefined) {
            if (typeof title_raw !== "string" || title_raw.trim().length === 0) return Send400(res, "title_required");
            patch.title = title_raw;
          }
          if (body.description !== undefined) {
            if (typeof body.description !== "string") return Send400(res, "invalid_description");
            patch.description = body.description;
          }
          if (body.assigned_to !== undefined) {
            if (body.assigned_to === null || body.assigned_to === "") {
              patch.assigned_to = null;
            } else if (typeof body.assigned_to === "string") {
              const member = TeamMemberById_(meta, body.assigned_to);
              if (!member) return Send400(res, "assigned_to_not_member");
              patch.assigned_to = member.agent_id;
            } else {
              return Send400(res, "invalid_assigned_to");
            }
          }
          if (body.dependencies !== undefined) {
            if (!Array.isArray(body.dependencies) || body.dependencies.some((d) => typeof d !== "string")) {
              return Send400(res, "invalid_dependencies");
            }
            patch.dependencies = body.dependencies;
          }
          if (Object.keys(patch).length === 0) return Send400(res, "no_fields_to_update");
          const r = await UpdateTask(ctx.team_store.TeamDir_(team_id), tid, patch);
          if (!r.ok) return Send400(res, r.reason);
          Send200(res, { ok: true, task: r.task, changed: r.changed });
        });
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });

  // POST /api/teams/:id/tasks/:tid/delete — lead 删除任务（存在依赖者时拒绝）
  router.post("/api/teams/:id/tasks/:tid/delete", (req, res) => {
    if (!IsValidId(req.params.id) || !IsValidId(req.params.tid)) return Send400(res, "invalid_id");
    if (!IsLoopback(req)) return Send404(res);
    const entry = RequireTeamToken(ctx, req);
    if (!entry || entry.team_id !== req.params.id) return Send404(res);
    ReadJsonBody(req, res, MAX_BODY, async () => {
      const team_id = req.params.id;
      const tid = req.params.tid;
      const caller_id = req.headers["x-sessiondae-agent-id"];
      if (!caller_id) return Send400(res, "x-sessiondae-agent-id required");
      try {
        await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
          const meta = ctx.team_store.ReadMeta(team_id);
          if (!meta) return Send404(res);
          if (meta.status !== "active") return Send400(res, `status_${meta.status}`);
          if (!TeamMemberById_(meta, caller_id)) return Send403(res, "not_member");
          if (caller_id !== meta.lead_agent_id) return Send403(res, "not_lead");
          const r = await DeleteTask(ctx.team_store.TeamDir_(team_id), tid);
          if (!r.ok) return Send400(res, r.reason);
          try { Broadcast(ctx, MakeTeamTaskRemovedMessage(team_id, tid)); } catch { /* best-effort */ }
          Send200(res, { ok: true });
        });
      } catch (err) {
        Send500(res, err.message);
      }
    });
  });
}

// ---------- helpers ----------

// `team_token` is fine to expose on /api/teams/:id (YL-R5) but it shouldn't
// flow back into list responses by default.  Trim it from list rows.
function StripSensitive_(meta) {
  const { team_token: _omit, ...rest } = meta;
  void _omit;
  return rest;
}

function BuildLoopbackUrl_(ctx) {
  const port = (ctx.config && ctx.config.port) || 3000;
  return `http://127.0.0.1:${port}`;
}
