// sessionDae/cli/src/team/env.mjs
//
// Agent Teams 环境变量解析与校验。服务端 team-spawner 在拉起 lead/member 会话 PTY 时
// 注入 7 个 SESSIONDAE_TEAM_* 变量；本模块负责「全有或全无」地解析它们：
//   - 全部缺失 → 非团队会话（普通 CLI 行为，无告警）；
//   - 部分缺失 / 非法 → 返回告警并禁用团队功能（不崩溃、不影响普通对话）。

export const TEAM_ENV_KEYS = Object.freeze([
  "SESSIONDAE_TEAM_ID",
  "SESSIONDAE_AGENT_ID",
  "SESSIONDAE_AGENT_ROLE",
  "SESSIONDAE_TEAM_DIR",
  "SESSIONDAE_WEB_PORT",
  "SESSIONDAE_TEAM_TOKEN",
  "SESSIONDAE_SESSION_ID",
]);

/**
 * @param {Record<string, unknown>} [env]
 * @returns {{ config: null | { team_id:string, agent_id:string, role:"lead"|"member", team_dir:string, web_port:number, team_token:string, session_id:string }, warning: string }}
 */
export function GetTeamConfig_(env = process.env) {
  const values = {};
  let present = 0;
  for (const key of TEAM_ENV_KEYS) {
    const raw = env && typeof env[key] === "string" ? env[key].trim() : "";
    values[key] = raw;
    if (raw) present += 1;
  }
  if (present === 0) return { config: null, warning: "" };

  const missing = TEAM_ENV_KEYS.filter((key) => !values[key]);
  if (missing.length > 0) {
    return {
      config: null,
      warning: `团队环境变量不完整（缺少 ${missing.join(", ")}），已按普通会话运行`,
    };
  }
  const role = values.SESSIONDAE_AGENT_ROLE.toLowerCase();
  if (role !== "lead" && role !== "member") {
    return {
      config: null,
      warning: `团队环境变量非法（SESSIONDAE_AGENT_ROLE 必须为 lead 或 member，实际 ${JSON.stringify(values.SESSIONDAE_AGENT_ROLE)}），已按普通会话运行`,
    };
  }
  const port = Number(values.SESSIONDAE_WEB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      config: null,
      warning: `团队环境变量非法（SESSIONDAE_WEB_PORT 非法：${JSON.stringify(values.SESSIONDAE_WEB_PORT)}），已按普通会话运行`,
    };
  }
  return {
    config: {
      team_id: values.SESSIONDAE_TEAM_ID,
      agent_id: values.SESSIONDAE_AGENT_ID,
      role,
      team_dir: values.SESSIONDAE_TEAM_DIR,
      web_port: port,
      team_token: values.SESSIONDAE_TEAM_TOKEN,
      session_id: values.SESSIONDAE_SESSION_ID,
    },
    warning: "",
  };
}

/** 无团队环境下判断本机服务端口（供 /<team-name> 斜杠命令使用）；无则返回 0。 */
export function ResolveLoopbackPort_(env = process.env) {
  const raw = String(env?.SESSIONDAE_WEB_PORT ?? "").trim();
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 0;
}
