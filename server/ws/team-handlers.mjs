// web/server/ws/team-handlers.mjs
//
// WebSocket handlers for Agent Teams.  Six client→server messages per spec
// §6.5 — three are commands (CREATE/DISSOLVE/REASSIGN/TASK_CREATE) that
// mutate disk state via team_lifecycle / team_task_store, and two are pure
// snapshot queries (LIST / TASKS_LIST) that reply to the requesting socket.
//
// Mutex contract (mirrors the HTTP routes in routes/team-api.mjs):
//   - dissolve, reassign-lead  → acquire per-team mutex
//   - task-create              → unlocked (RED-R5; proper-lockfile on tasks.json suffices)
//   - create-team              → no team_id yet → no mutex
//
// All write handlers broadcast the resulting server→client message so every
// connected UI updates in real time.  Query handlers respond only to the
// originating socket (WsSend) — broadcasting a snapshot to all would
// trample other clients' UI state.
import { randomUUID } from "node:crypto";
import { WsSend, Broadcast } from "../utils/broadcast.mjs";
import { IsValidId } from "../utils/id-validation.mjs";
import {
  MSG,
  MakeTeamListSnapshotMessage,
  MakeTeamTasksSnapshotMessage,
  MakeTeamTaskUpdatedMessage,
} from "../protocol.mjs";
import {
  CreateTask,
  ListTasks,
} from "../services/team-task-store.mjs";

function SendError_(ws, original_type, message) {
  WsSend(ws, { type: MSG.ERROR, original_type, message });
}

function BuildLoopbackUrl_(ctx) {
  const port = (ctx.config && ctx.config.port) || 3000;
  return `http://127.0.0.1:${port}`;
}

export async function HandleTeamCreate(ctx, ws, msg) {
  // msg: { name, workspace, lead_agent, members: string[] }
  if (!msg.name || !msg.workspace || !msg.lead_agent) {
    return SendError_(ws, MSG.TEAM_CREATE, "name, workspace, lead_agent required");
  }
  const members_names = Array.isArray(msg.members) ? msg.members : [];

  const lead = { agent_id: randomUUID(), agent_name: msg.lead_agent };
  const members = members_names.map((n) => ({ agent_id: randomUUID(), agent_name: n }));

  try {
    // CreateTeam handles its own broadcast of TEAM_CREATED via the injected
    // broadcast hook (wired in startup to fan out to ctx.wss).
    await ctx.team_lifecycle.CreateTeam({
      name: msg.name,
      workspace: msg.workspace,
      lead,
      members,
      loopback_url: BuildLoopbackUrl_(ctx),
    });
  } catch (err) {
    console.error(`[ws/team] create failed: ${err.message}`);
    SendError_(ws, MSG.TEAM_CREATE, err.message);
  }
}

export async function HandleTeamDissolve(ctx, ws, msg) {
  const team_id = msg.team_id;
  if (!team_id) return SendError_(ws, MSG.TEAM_DISSOLVE, "team_id required");
  if (!IsValidId(team_id)) return SendError_(ws, MSG.TEAM_DISSOLVE, "invalid team_id");
  try {
    await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
      const result = await ctx.team_lifecycle.DissolveTeam(team_id);
      if (!result.ok) SendError_(ws, MSG.TEAM_DISSOLVE, result.reason);
    });
  } catch (err) {
    console.error(`[ws/team] dissolve ${team_id} failed: ${err.message}`);
    SendError_(ws, MSG.TEAM_DISSOLVE, err.message);
  }
}

export function HandleTeamList(ctx, ws, _msg) {
  // Strip team_token from list rows (single-user trust model still keeps
  // tokens out of the broadcast surface area; YL-R5 only exposes it on
  // the /api/teams/:id detail endpoint).
  const teams = ctx.team_store.ListTeams().map((t) => {
    const { team_token: _omit, ...rest } = t;
    void _omit;
    return rest;
  });
  WsSend(ws, MakeTeamListSnapshotMessage(teams));
}

export function HandleTeamTasksList(ctx, ws, msg) {
  const team_id = msg.team_id;
  if (!team_id) return SendError_(ws, MSG.TEAM_TASKS_LIST, "team_id required");
  if (!IsValidId(team_id)) return SendError_(ws, MSG.TEAM_TASKS_LIST, "invalid team_id");
  const meta = ctx.team_store.ReadMeta(team_id);
  if (!meta) return SendError_(ws, MSG.TEAM_TASKS_LIST, "team_not_found");
  try {
    const { tasks } = ListTasks(ctx.team_store.TeamDir_(team_id));
    WsSend(ws, MakeTeamTasksSnapshotMessage(team_id, tasks));
  } catch (err) {
    SendError_(ws, MSG.TEAM_TASKS_LIST, err.message);
  }
}

export async function HandleTeamTaskCreate(ctx, ws, msg) {
  const team_id = msg.team_id;
  if (!team_id) return SendError_(ws, MSG.TEAM_TASK_CREATE, "team_id required");
  if (!IsValidId(team_id)) return SendError_(ws, MSG.TEAM_TASK_CREATE, "invalid team_id");
  if (!msg.title || typeof msg.title !== "string") {
    return SendError_(ws, MSG.TEAM_TASK_CREATE, "title required");
  }

  // I-1: Wrap the meta-read (lead lookup) + CreateTask in the per-team
  // mutex.  The HTTP route POST /api/teams/:id/tasks already does this
  // (see routes/team-api.mjs, I7 comment).  Without it, a concurrent
  // /reassign-lead between our ReadMeta and CreateTask would attribute
  // the task to the former lead.  CreateTask's tasks.json flock doesn't
  // help — it doesn't cover the meta read.
  try {
    await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
      const meta = ctx.team_store.ReadMeta(team_id);
      if (!meta) return SendError_(ws, MSG.TEAM_TASK_CREATE, "team_not_found");

      // UI-created tasks are credited to the team's current lead — the UI
      // surface is the human acting in the lead's name.
      const creator = meta.lead_agent_id;
      const r = await CreateTask(ctx.team_store.TeamDir_(team_id), creator, {
        title: msg.title,
        description: msg.description || "",
        dependencies: Array.isArray(msg.dependencies) ? msg.dependencies : [],
      });
      if (!r.ok) return SendError_(ws, MSG.TEAM_TASK_CREATE, r.reason);

      // Eagerly broadcast — the watcher will also pick this up, but eager
      // broadcast removes the 50–200ms chokidar+throttle latency for the UI.
      // The watcher dedupes via JSON-equality, so the duplicate is suppressed.
      const tasks = ListTasks(ctx.team_store.TeamDir_(team_id)).tasks;
      const new_task = tasks.find((t) => t.id === r.task_id);
      if (new_task) Broadcast(ctx, MakeTeamTaskUpdatedMessage(team_id, new_task));
    });
  } catch (err) {
    console.error(`[ws/team] task-create ${team_id} failed: ${err.message}`);
    SendError_(ws, MSG.TEAM_TASK_CREATE, err.message);
  }
}

export async function HandleTeamReassignLead(ctx, ws, msg) {
  const team_id = msg.team_id;
  const new_lead_agent_id = msg.new_lead_agent_id;
  if (!team_id || !new_lead_agent_id) {
    return SendError_(ws, MSG.TEAM_REASSIGN_LEAD, "team_id and new_lead_agent_id required");
  }
  if (!IsValidId(team_id)) return SendError_(ws, MSG.TEAM_REASSIGN_LEAD, "invalid team_id");
  if (!IsValidId(new_lead_agent_id)) return SendError_(ws, MSG.TEAM_REASSIGN_LEAD, "invalid new_lead_agent_id");
  try {
    await ctx.team_acl.GetMutex(team_id).runExclusive(async () => {
      await ctx.team_lifecycle.ReassignLead({ team_id, new_lead_agent_id });
    });
  } catch (err) {
    console.error(`[ws/team] reassign-lead ${team_id} failed: ${err.message}`);
    SendError_(ws, MSG.TEAM_REASSIGN_LEAD, err.message);
  }
}

export const TEAM_HANDLERS = {
  [MSG.TEAM_CREATE]:        HandleTeamCreate,
  [MSG.TEAM_DISSOLVE]:      HandleTeamDissolve,
  [MSG.TEAM_LIST]:          HandleTeamList,
  [MSG.TEAM_TASKS_LIST]:    HandleTeamTasksList,
  [MSG.TEAM_TASK_CREATE]:   HandleTeamTaskCreate,
  [MSG.TEAM_REASSIGN_LEAD]: HandleTeamReassignLead,
};
