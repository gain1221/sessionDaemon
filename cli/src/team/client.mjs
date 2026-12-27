// sessionDae/cli/src/team/client.mjs
//
// Agent Teams loopback HTTP 客户端（cli/src/team）。所有请求发往本机服务端
// http://127.0.0.1:<web_port>，带 team token / agent id / local token 头；非 2xx
// 响应转成可读错误（常见错误码映射中文说明）。

export const TEAM_ERROR_HINTS_ = Object.freeze({
  not_lead: "只有 lead 可以执行该操作（not_lead）",
  not_member: "当前会话不是该团队成员（not_member）",
  task_not_found: "任务不存在（task_not_found）",
  task_status_pending: "任务当前不是 pending 状态，无法认领（task_status_pending）",
  task_status_in_progress: "任务正在进行中（task_status_in_progress）",
  task_status_completed: "任务已完成（task_status_completed）",
  task_status_failed: "任务已失败（task_status_failed）",
  dependencies_not_met: "依赖任务尚未完成（dependencies_not_met）",
  not_assignee: "只有任务负责人可以提交或更新该任务（not_assignee）",
  invalid_status: "提交状态只能是 completed 或 failed（invalid_status）",
  unknown_recipient: "未知接收者（unknown_recipient），可用成员名、lead 或 *",
  cannot_message_self: "不能给自己发消息（cannot_message_self）",
  recipient_required: "缺少接收者（recipient_required）",
  content_required: "消息内容不能为空（content_required）",
  content_too_long: "消息内容过长（最多 32 KiB，content_too_long）",
  no_recipients: "没有可投递的接收者（no_recipients）",
  has_dependents: "该任务被其他任务依赖，无法删除（has_dependents）",
  dependency_not_found: "依赖任务不存在（dependency_not_found）",
  dep_self: "任务不能依赖自己（dep_self）",
  dependency_cycle: "依赖关系形成环（dependency_cycle）",
  use_claim_or_submit: "不能通过更新接口修改任务状态，请对 TaskUpdate 传 status（use_claim_or_submit）",
  assigned_to_not_member: "指派对象不是当前团队成员（assigned_to_not_member）",
  title_required: "任务标题不能为空（title_required）",
  no_fields_to_update: "没有可更新的字段（no_fields_to_update）",
  invalid_dependencies: "依赖列表必须是任务 id 数组（invalid_dependencies）",
  team_not_found: "团队不存在（team_not_found）",
  not_a_member: "当前 agent 不是该团队成员（not_a_member）",
  agent_id_already_in_team: "该 agent 已在团队中",
});

/** 把非 2xx 响应转为可读 Error 文本。 */
export function DescribeTeamApiError_(status, body) {
  const code = body && typeof body === "object" && typeof body.error === "string"
    ? body.error
    : (body && typeof body === "object" && typeof body.message === "string" ? body.message : "");
  if (code && TEAM_ERROR_HINTS_[code]) return TEAM_ERROR_HINTS_[code];
  if (code && (/^status_/.test(code))) return `团队状态不允许该操作（${code}）`;
  return `团队接口错误（HTTP ${status}${code ? `：${code}` : ""}）`;
}

/**
 * @param {{ web_port?: number, base_url?: string, team_id?: string, team_token?: string, agent_id?: string, local_token?: string, fetch_impl?: Function }} opts
 */
export function CreateTeamClient_({
  web_port = 0,
  base_url = "",
  team_id = "",
  team_token = "",
  agent_id = "",
  local_token = "",
  fetch_impl = null,
} = {}) {
  const base = (base_url || `http://127.0.0.1:${web_port}`).replace(/\/+$/, "");
  const fetch_fn = fetch_impl || globalThis.fetch;
  const default_team_id = team_id;

  async function Request_(method, path, body) {
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (team_token) headers["X-SessionDae-Team-Token"] = team_token;
    if (agent_id) headers["X-SessionDae-Agent-Id"] = agent_id;
    if (local_token) headers["x-sessiondae-local-token"] = local_token;
    let resp;
    try {
      resp = await fetch_fn(`${base}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new Error(`无法连接本地服务（${base}）：${err?.message || err}`);
    }
    const text = await resp.text().catch(() => "");
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!resp.ok) throw new Error(DescribeTeamApiError_(resp.status, data));
    return data ?? {};
  }

  const tid = (id) => encodeURIComponent(String(id || default_team_id));
  function RequireTeamId_(id) {
    const value = String(id || default_team_id || "");
    if (!value) throw new Error("缺少 team_id");
    return value;
  }

  return {
    BaseUrl: () => base,
    async GetTeam(id) {
      const data = await Request_("GET", `/api/teams/${tid(id)}`);
      return data.team || null;
    },
    async ListTeams() {
      const data = await Request_("GET", "/api/teams");
      return Array.isArray(data.teams) ? data.teams : [];
    },
    async ListTasks(id) {
      const data = await Request_("GET", `/api/teams/${tid(id)}/tasks`);
      return Array.isArray(data.tasks) ? data.tasks : [];
    },
    async CreateTask(input, id) {
      return Request_("POST", `/api/teams/${tid(id)}/tasks`, input || {});
    },
    async UpdateTask(task_id, patch, id) {
      return Request_("POST", `/api/teams/${tid(id)}/tasks/${encodeURIComponent(task_id)}/update`, patch || {});
    },
    async DeleteTask(task_id, id) {
      return Request_("POST", `/api/teams/${tid(id)}/tasks/${encodeURIComponent(task_id)}/delete`, {});
    },
    async ClaimTask(task_id, id) {
      return Request_("POST", `/api/teams/${tid(id)}/tasks/${encodeURIComponent(task_id)}/claim`, {});
    },
    async SubmitTask(task_id, payload, id) {
      return Request_("POST", `/api/teams/${tid(id)}/tasks/${encodeURIComponent(task_id)}/submit`, payload || {});
    },
    async Heartbeat(task_id, id) {
      return Request_("POST", `/api/teams/${tid(id)}/tasks/${encodeURIComponent(task_id)}/heartbeat`, {});
    },
    async SpawnTeammate(payload, id) {
      return Request_("POST", `/api/teams/${tid(id)}/spawn`, payload || {});
    },
    async SendMessage(payload, id) {
      return Request_("POST", `/api/teams/${tid(id)}/messages`, payload || {});
    },
    async ListMessages({ after = 0, limit = 0 } = {}, id) {
      const q = new URLSearchParams();
      if (Number(after) > 0) q.set("after", String(Math.floor(Number(after))));
      if (Number(limit) > 0) q.set("limit", String(Math.floor(Number(limit))));
      const qs = q.toString();
      return Request_("GET", `/api/teams/${tid(id)}/messages${qs ? `?${qs}` : ""}`);
    },
    async Leave(payload = {}, id) {
      return Request_("POST", `/api/teams/${tid(id)}/leave`, payload || {});
    },
    async ReRegister(payload, id) {
      return Request_("POST", `/api/teams/${tid(id)}/re-register`, payload || {});
    },
    async SubmitSlashTask(team_id, prompt) {
      const value = RequireTeamId_(team_id);
      return Request_("POST", `/api/teams/${encodeURIComponent(value)}/tasks-loopback`, { prompt });
    },
  };
}
