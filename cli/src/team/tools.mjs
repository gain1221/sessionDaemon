// sessionDae/cli/src/team/tools.mjs
//
// 团队内建工具定义与执行（仅团队会话注册）：
//   TaskCreate / TaskList / TaskGet / TaskUpdate / SendMessage / SpawnTeammate
//
// 工具名与参数对齐 Claude Code 的 Agent Teams 工具语义；底层映射到服务端 Agent Teams
// loopback API（见 team/client.mjs 与 server/routes/team-api.mjs）。

import { randomUUID } from "node:crypto";

export const TEAM_TOOL_NAMES = Object.freeze([
  "TaskCreate",
  "TaskList",
  "TaskGet",
  "TaskUpdate",
  "SendMessage",
  "SpawnTeammate",
]);

export const TEAM_TOOL_DEFINITIONS = [
  {
    name: "TaskCreate",
    description:
      "Create a new shared task in the team task list (lead only). New tasks start as 'pending' with no owner — " +
      "use TaskUpdate with owner to assign them to a teammate, and TaskUpdate with addBlockedBy to declare dependencies. " +
      "Include enough detail in description for another agent to complete the task.",
    input_schema: {
      type: "object",
      properties: {
        subject: { type: "string", description: "A brief title for the task" },
        description: { type: "string", description: "What needs to be done" },
        activeForm: { type: "string", description: "Optional present-continuous label (accepted for compatibility; not stored)" },
        metadata: { type: "object", description: "Optional metadata (accepted for compatibility; not stored)" },
      },
      required: ["subject", "description"],
    },
  },
  {
    name: "TaskList",
    description: "List all tasks in the team task list with id, status, owner, subject, description and dependencies.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "TaskGet",
    description: "Get details of a single team task by id.",
    input_schema: {
      type: "object",
      properties: { taskId: { type: "string", description: "The id of the task to read" } },
      required: ["taskId"],
    },
  },
  {
    name: "TaskUpdate",
    description:
      "Update a team task. status: 'in_progress' claims the task for you (before starting work), " +
      "'completed' or 'failed' submits the result (with result_summary / artifact_paths), 'deleted' removes the task (lead only). " +
      "Other fields: subject / description (lead only), owner (teammate name or agent_id; empty string clears; lead only), " +
      "addBlockedBy (task ids that block this task), addBlocks (task ids that this task blocks). " +
      "Resetting a task to 'pending' is not supported. Plain text output is not visible to teammates — use SendMessage.",
    input_schema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The id of the task to update" },
        subject: { type: "string", description: "New subject/title (lead only)" },
        description: { type: "string", description: "New description (lead only)" },
        status: {
          type: "string",
          enum: ["pending", "in_progress", "completed", "failed", "deleted"],
          description: "New status. in_progress = claim; completed/failed = submit; deleted = remove",
        },
        owner: { type: "string", description: "Teammate name or agent_id to assign (lead only); empty string clears owner" },
        addBlockedBy: {
          type: "array",
          items: { type: "string" },
          description: "Task ids that block this task (merged into dependencies)",
        },
        addBlocks: {
          type: "array",
          items: { type: "string" },
          description: "Task ids that this task blocks (this task id is merged into their dependencies)",
        },
        result_summary: { type: "string", description: "Summary of the result (for completed/failed)" },
        artifact_paths: {
          type: "array",
          items: { type: "string" },
          description: "Relative artifact paths produced by the task (for completed/failed)",
        },
        metadata: { type: "object", description: "Optional metadata (accepted for compatibility; not stored)" },
      },
      required: ["taskId"],
    },
  },
  {
    name: "SendMessage",
    description:
      "Send a message to another teammate by name, to \"lead\", or broadcast to everyone else with \"*\". " +
      "IMPORTANT: your plain text output is NOT visible to other agents — you MUST call this tool to communicate. " +
      "Messages from teammates arrive automatically as <teammate-message from=\"...\"> user messages; reply by calling " +
      "SendMessage with to set to the sender's name. Broadcasting is expensive — use it only when everyone needs to know.",
    input_schema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient: teammate name, \"lead\", or \"*\" for broadcast" },
        summary: { type: "string", description: "Optional short summary shown in audit/UI preview" },
        message: { type: "string", description: "Message content (plain text)" },
      },
      required: ["to", "message"],
    },
  },
  {
    name: "SpawnTeammate",
    description:
      "Add a new teammate session to this team (lead only). agent_name must match an agent definition " +
      "(~/.claude/agents/<name>.md or workspace .claude/agents/<name>.md). A new session is spawned in the team " +
      "workspace with this team's env and appears in the member list for SendMessage / task owner.",
    input_schema: {
      type: "object",
      properties: {
        agent_name: { type: "string", description: "Agent definition name for the new teammate" },
        agent_id: { type: "string", description: "Optional explicit agent id (UUID); generated when omitted" },
      },
      required: ["agent_name"],
    },
  },
];

function RequireString_(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`缺少必填字段 ${label}`);
  }
  return value.trim();
}

function OwnerDisplay_(team, agent_id) {
  if (!agent_id) return "未指派";
  const m = team?.FindMember_?.(agent_id);
  return m ? `${m.agent_name}(${agent_id})` : agent_id;
}

function FormatTaskLine_(team, t) {
  const deps = Array.isArray(t.dependencies) && t.dependencies.length > 0 ? ` · 依赖: ${t.dependencies.join(", ")}` : "";
  const desc = String(t.description || "").replace(/\s+/g, " ").trim();
  const desc_part = desc ? ` — ${desc.length > 120 ? desc.slice(0, 117) + "..." : desc}` : "";
  return `- [${t.status}] ${t.id} · ${t.title} · 负责人: ${OwnerDisplay_(team, t.assigned_to)}${deps}${desc_part}`;
}

function FormatTaskDetail_(team, t) {
  const lines = [
    `任务 ${t.id}`,
    `标题：${t.title}`,
    `状态：${t.status}`,
    `负责人：${OwnerDisplay_(team, t.assigned_to)}`,
    `创建者：${t.created_by || ""}`,
    `依赖：${Array.isArray(t.dependencies) && t.dependencies.length > 0 ? t.dependencies.join(", ") : "无"}`,
  ];
  if (t.result_summary != null) lines.push(`结果摘要：${t.result_summary}`);
  if (Array.isArray(t.artifact_paths) && t.artifact_paths.length > 0) lines.push(`产物：${t.artifact_paths.join(", ")}`);
  lines.push("描述：");
  lines.push(String(t.description || ""));
  return lines.join("\n");
}

function ParseStatusInput_(value) {
  if (value === undefined || value === null || value === "") return "";
  const v = String(value).trim().toLowerCase();
  if (v === "pending") throw new Error("不支持把任务重置为 pending（可先 status:\"deleted\" 删除后重新创建）");
  if (v === "in_progress" || v === "inprogress") return "in_progress";
  if (v === "completed" || v === "complete" || v === "done") return "completed";
  if (v === "failed" || v === "fail") return "failed";
  if (v === "deleted" || v === "delete") return "deleted";
  throw new Error(`无效的任务状态：${value}（可选：in_progress / completed / failed / deleted）`);
}

function RequireTeam_(team) {
  if (!team || !team.info) throw new Error("当前会话不在团队中，无法使用团队工具");
  if (typeof team.available === "boolean" && !team.available) throw new Error("当前团队已不可用（可能已解散）");
  return team;
}

/**
 * 执行团队工具。opts: { team: TeamRuntime }
 * 返回文本（成功）或抛出 Error（由 AgentRunner 转为 is_error 的 tool_result）。
 */
export async function ExecuteTeamTool_(name, input, opts = {}) {
  const team = RequireTeam_(opts.team);
  const args = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const client = team.client;

  switch (name) {
    case "TaskCreate": {
      const subject = RequireString_(args.subject, "subject");
      const description = typeof args.description === "string" ? args.description : "";
      const res = await client.CreateTask({
        title: subject,
        description,
        assigned_to: null,
        dependencies: [],
      });
      if (!res?.ok || !res.task_id) throw new Error("创建任务失败：服务端未返回 task_id");
      return `已创建任务 ${res.task_id}：${subject}`;
    }

    case "TaskList": {
      const tasks = await client.ListTasks();
      if (!Array.isArray(tasks) || tasks.length === 0) return "团队任务列表为空。";
      return tasks.map((t) => FormatTaskLine_(team, t)).join("\n");
    }

    case "TaskGet": {
      const task_id = RequireString_(args.taskId ?? args.task_id, "taskId");
      const tasks = await client.ListTasks();
      const task = (tasks || []).find((t) => t.id === task_id);
      if (!task) throw new Error(`任务不存在：${task_id}`);
      return FormatTaskDetail_(team, task);
    }

    case "TaskUpdate": {
      const task_id = RequireString_(args.taskId ?? args.task_id, "taskId");
      const status = ParseStatusInput_(args.status);
      const results = [];
      const patch = {};
      if (args.subject !== undefined) {
        if (typeof args.subject !== "string" || args.subject.trim().length === 0) throw new Error("subject 不能为空");
        patch.title = args.subject;
      }
      if (args.description !== undefined) {
        if (typeof args.description !== "string") throw new Error("description 必须是字符串");
        patch.description = args.description;
      }
      if (args.owner !== undefined) {
        if (typeof args.owner !== "string") throw new Error("owner 必须是成员名或 agent_id 字符串");
        const raw_owner = args.owner.trim();
        if (!raw_owner) {
          patch.assigned_to = null;
        } else {
          const member = team.FindMember_(raw_owner);
          if (!member) {
            const names = team.Members_().map((m) => m.agent_name).join(", ");
            throw new Error(`未知成员：${raw_owner}（可用成员：${names || "无"}）`);
          }
          patch.assigned_to = member.agent_id;
        }
      }
      const add_blocked_by = Array.isArray(args.addBlockedBy) ? args.addBlockedBy.filter((x) => typeof x === "string" && x) : [];
      const add_blocks = Array.isArray(args.addBlocks) ? args.addBlocks.filter((x) => typeof x === "string" && x) : [];
      let tasks_cache = null;
      const get_tasks = async () => {
        if (!tasks_cache) tasks_cache = (await client.ListTasks()) || [];
        return tasks_cache;
      };
      if (add_blocked_by.length > 0) {
        const tasks = await get_tasks();
        const cur = tasks.find((t) => t.id === task_id);
        if (!cur) throw new Error(`任务不存在：${task_id}`);
        patch.dependencies = Array.from(new Set([...(cur.dependencies || []), ...add_blocked_by]));
      }
      if (Object.keys(patch).length > 0) {
        const res = await client.UpdateTask(task_id, patch);
        const changed = Array.isArray(res?.changed) ? res.changed.join(", ") : Object.keys(patch).join(", ");
        results.push(`已更新任务 ${task_id}（${changed || Object.keys(patch).join(", ")}）`);
      }
      if (add_blocks.length > 0) {
        const tasks = await get_tasks();
        for (const target_id of add_blocks) {
          const target = tasks.find((t) => t.id === target_id);
          if (!target) throw new Error(`任务不存在：${target_id}`);
          const next_deps = Array.from(new Set([...(target.dependencies || []), task_id]));
          if (next_deps.length !== (target.dependencies || []).length) {
            await client.UpdateTask(target_id, { dependencies: next_deps });
          }
          results.push(`任务 ${target_id} 已添加依赖 ${task_id}`);
        }
      }
      if (status === "in_progress") {
        const task = await team.Claim_(task_id);
        results.push(`已认领任务 ${task_id}${task?.title ? `（${task.title}）` : ""}：状态 in_progress（完成后用 status:"completed" 提交 result_summary）`);
      } else if (status === "completed" || status === "failed") {
        const summary = typeof args.result_summary === "string" ? args.result_summary
          : (typeof args.summary === "string" ? args.summary : null);
        const artifacts = Array.isArray(args.artifact_paths)
          ? args.artifact_paths.filter((p) => typeof p === "string")
          : [];
        await team.Submit_(task_id, { status, result_summary: summary, artifact_paths: artifacts });
        results.push(`已提交任务 ${task_id}：${status}${summary ? `（${summary.slice(0, 80)}）` : ""}`);
      } else if (status === "deleted") {
        await client.DeleteTask(task_id);
        if (team.current_task_id === task_id) team.ClearTask_();
        results.push(`已删除任务 ${task_id}`);
      }
      if (results.length === 0) {
        throw new Error("未提供任何可更新的字段（status / subject / description / owner / addBlockedBy / addBlocks）");
      }
      return results.join("\n");
    }

    case "SendMessage": {
      const to = RequireString_(args.to, "to");
      const message = typeof args.message === "string" ? args.message : "";
      if (message.trim().length === 0) throw new Error("message 不能为空");
      const payload = { to, message };
      if (typeof args.summary === "string" && args.summary.trim()) payload.summary = args.summary.trim();
      const res = await client.SendMessage(payload);
      const delivered = Array.isArray(res?.delivered) ? res.delivered.map((d) => d.agent_name || d.agent_id) : [];
      const failed = Array.isArray(res?.failed) ? res.failed.map((f) => `${f.agent_name || f.agent_id}(${f.reason || "failed"})`) : [];
      const lines = [`消息已发送（message_id: ${res?.message_id || "?"}，seq: ${res?.seq ?? "?"}）`];
      lines.push(delivered.length > 0 ? `已送达：${delivered.join(", ")}` : "已送达：无");
      if (failed.length > 0) lines.push(`投递失败：${failed.join(", ")}`);
      return lines.join("\n");
    }

    case "SpawnTeammate": {
      const agent_name = RequireString_(args.agent_name, "agent_name");
      const agent_id = typeof args.agent_id === "string" && args.agent_id.trim() ? args.agent_id.trim() : randomUUID();
      const res = await client.SpawnTeammate({ agent_id, agent_name });
      try { await team.RefreshMeta_(); } catch { /* 名单刷新失败不影响添加结果 */ }
      const member = res?.member || { agent_id, agent_name };
      return `已添加队友 ${member.agent_name || agent_name}（agent_id: ${member.agent_id || agent_id}，session_id: ${member.session_id || "?"}）`;
    }

    default:
      throw new Error(`未知团队工具：${name}`);
  }
}
