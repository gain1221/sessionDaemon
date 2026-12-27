// sessionDae/cli/src/team/state.mjs
//
// 团队会话运行态：团队元数据/成员名单、当前持有任务、心跳定时器与退出释放。
// 由 team/session.mjs 在 CLI 启动时创建并挂到 config.team_runtime。

const DEFAULT_HEARTBEAT_MS = 60_000;

/**
 * @param {{ config: object, client: object, logger?: Function, heartbeat_ms?: number }} opts
 */
export function CreateTeamRuntime_({ config, client, logger = () => {}, heartbeat_ms } = {}) {
  const team_cfg = config?.team || null;
  if (!team_cfg) throw new Error("CreateTeamRuntime_: config.team required");
  let info = null;
  let current_task_id = null;
  let heartbeat_timer = null;
  let heartbeat_task_id = null;
  let disposed = false;

  function Log_(...args) {
    try { logger(...args); } catch { /* ignore */ }
  }
  function Members_() {
    return info && Array.isArray(info.members) ? info.members : [];
  }
  /** 按成员名（不区分大小写）、agent_id 或 lead 别名查找成员。 */
  function FindMember_(name_or_id) {
    const raw = String(name_or_id ?? "").trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    const members = Members_();
    let hit = members.find((m) => String(m.agent_name || "").toLowerCase() === lower) || null;
    if (!hit) hit = members.find((m) => m.agent_id === raw) || null;
    if (!hit && lower === "lead" && info?.lead_agent_id) {
      hit = members.find((m) => m.agent_id === info.lead_agent_id) || null;
    }
    return hit;
  }
  function IsLead_() {
    if (info) return info.lead_agent_id === info.agent_id;
    return team_cfg.role === "lead";
  }

  /** 拉取团队 meta 并刷新本地 info；自身不在成员列表时 self 为 null。 */
  async function RefreshMeta_() {
    const team_id = team_cfg.team_id;
    const meta = await client.GetTeam(team_id);
    if (!meta || typeof meta !== "object") throw new Error("团队信息无效");
    const members = (Array.isArray(meta.member_sessions) ? meta.member_sessions : []).map((m) => ({
      agent_id: m.agent_id,
      agent_name: m.agent_name || m.agent_id,
      session_id: m.session_id || "",
      role: m.agent_id === meta.lead_agent_id ? "lead" : "member",
    }));
    const self = members.find((m) => m.agent_id === team_cfg.agent_id) || null;
    const lead = members.find((m) => m.agent_id === meta.lead_agent_id) || null;
    info = {
      team_id: meta.id || team_id,
      team_name: meta.name || "",
      workspace: meta.workspace || "",
      agent_id: team_cfg.agent_id,
      agent_name: self?.agent_name || team_cfg.agent_id,
      role: self ? self.role : team_cfg.role,
      lead_agent_id: meta.lead_agent_id || "",
      lead_agent_name: lead?.agent_name || "",
      members,
      status: meta.status || "",
    };
    return { meta, self };
  }

  /** 启动准备：刷新 meta → 确认自身是成员且团队 active → re-register 校正 session_id。 */
  async function Prepare_() {
    try {
      const { meta, self } = await RefreshMeta_();
      if (meta.status && meta.status !== "active") {
        return { ok: false, warning: `团队状态为 ${meta.status}，已按普通会话运行` };
      }
      if (!self) {
        return { ok: false, warning: `当前 agent_id ${team_cfg.agent_id} 不在团队「${meta.name || team_cfg.team_id}」成员列表中，已按普通会话运行` };
      }
      try {
        await client.ReRegister({ agent_id: team_cfg.agent_id, session_id: team_cfg.session_id });
      } catch (err) {
        Log_(`[team] re-register 失败：${err?.message || err}`);
      }
      return { ok: true, warning: "" };
    } catch (err) {
      return { ok: false, warning: `无法加载团队上下文：${err?.message || err}；已按普通会话运行` };
    }
  }

  function HeartbeatIntervalMs_() {
    const from_arg = Number(heartbeat_ms);
    if (Number.isFinite(from_arg) && from_arg > 0) return from_arg;
    const from_env = Number(process.env.SESSIONDAE_TEAM_HEARTBEAT_MS);
    if (Number.isFinite(from_env) && from_env > 0) return from_env;
    return DEFAULT_HEARTBEAT_MS;
  }
  function StopHeartbeat_() {
    if (heartbeat_timer) {
      clearInterval(heartbeat_timer);
      heartbeat_timer = null;
    }
    heartbeat_task_id = null;
  }
  function StartHeartbeat_(task_id) {
    StopHeartbeat_();
    heartbeat_task_id = task_id;
    const interval = HeartbeatIntervalMs_();
    heartbeat_timer = setInterval(async () => {
      if (disposed || !heartbeat_task_id) return;
      try {
        await client.Heartbeat(heartbeat_task_id);
      } catch (err) {
        Log_(`[team] heartbeat 失败（task=${heartbeat_task_id}）：${err?.message || err}`);
      }
    }, interval);
    heartbeat_timer.unref?.();
  }

  /** 释放当前持有的任务（回滚为 pending）并停止心跳。 */
  async function ReleaseCurrentTask_() {
    const task_id = current_task_id;
    current_task_id = null;
    StopHeartbeat_();
    if (!task_id) return { released: false };
    try {
      await client.Leave({ current_task_id: task_id });
      return { released: true, task_id };
    } catch (err) {
      Log_(`[team] 释放任务失败（task=${task_id}）：${err?.message || err}`);
      return { released: false, task_id, error: err?.message || String(err) };
    }
  }

  /** 认领任务：若已持有其他任务先释放；成功后记录并启动心跳。 */
  async function Claim_(task_id) {
    if (current_task_id && current_task_id !== task_id) {
      await ReleaseCurrentTask_();
    }
    const res = await client.ClaimTask(task_id);
    current_task_id = task_id;
    StartHeartbeat_(task_id);
    return res?.task || res;
  }

  /** 提交任务结果（completed/failed）：成功后停止心跳并清空当前任务。 */
  async function Submit_(task_id, payload) {
    const res = await client.SubmitTask(task_id, payload);
    if (current_task_id === task_id) {
      current_task_id = null;
      StopHeartbeat_();
    }
    return res;
  }

  function ClearTask_() {
    current_task_id = null;
    StopHeartbeat_();
  }

  /** 退出清理：停止心跳 + 调用 leave 释放当前任务；幂等。 */
  async function Dispose_() {
    if (disposed) return { ok: true, skipped: true };
    disposed = true;
    const task_id = current_task_id;
    current_task_id = null;
    StopHeartbeat_();
    try {
      const res = await client.Leave(task_id ? { current_task_id: task_id } : {});
      return { ok: true, released_task_id: task_id || null, response: res };
    } catch (err) {
      Log_(`[team] leave 失败：${err?.message || err}`);
      return { ok: false, error: err?.message || String(err), released_task_id: task_id || null };
    }
  }

  return {
    team_cfg,
    client,
    get info() { return info; },
    get available() { return !!info && (!info.status || info.status === "active"); },
    get current_task_id() { return current_task_id; },
    get disposed() { return disposed; },
    Prepare_,
    RefreshMeta_,
    Claim_,
    Submit_,
    ClearTask_,
    ReleaseCurrentTask_,
    Dispose_,
    FindMember_,
    Members_,
    IsLead_,
    StartHeartbeat_,
    StopHeartbeat_,
    HasHeartbeat_: () => !!heartbeat_timer,
  };
}
