// sessionDae/cli/src/team/session.mjs
//
// 启动期团队会话准备：解析 config.team → 创建 client/runtime → 拉取 meta + re-register；
// 失败/团队已解散/自身非成员时输出告警并降级为普通会话（不注册团队工具、不加团队提示）。

import { CreateTeamClient_ } from "./client.mjs";
import { CreateTeamRuntime_ } from "./state.mjs";
import { BuildTeamPrompt_ } from "./prompt.mjs";

/**
 * @param {object} config — BuildCliConfig_ 结果（原地写入 team_runtime/team_info/team_prompt）
 * @param {{ stderr?: object, logger?: Function, fetch_impl?: Function, local_token?: string }} opts
 * @returns {Promise<{ available: boolean, runtime: object|null, warning: string }>}
 */
export async function PrepareTeamSession_(config, { stderr = null, logger = null, fetch_impl = null, local_token = "" } = {}) {
  const warn = (msg) => {
    if (typeof logger === "function") { try { logger(msg); } catch { /* ignore */ } }
    else if (stderr && typeof stderr.write === "function") { try { stderr.write(`${msg}\n`); } catch { /* ignore */ } }
  };
  config.team_runtime = null;
  config.team_info = null;
  config.team_prompt = "";
  if (config.team_warning) warn(`[team] ${config.team_warning}`);
  if (!config.team) return { available: false, runtime: null, warning: config.team_warning || "" };

  const client = CreateTeamClient_({
    web_port: config.team.web_port,
    team_id: config.team.team_id,
    team_token: config.team.team_token,
    agent_id: config.team.agent_id,
    local_token: local_token || (typeof process.env.SESSIONDAE_LOCAL_TOKEN === "string" ? process.env.SESSIONDAE_LOCAL_TOKEN : ""),
    fetch_impl,
  });
  const runtime = CreateTeamRuntime_({ config, client, logger: warn });
  const prep = await runtime.Prepare_();
  if (!prep.ok) {
    warn(`[team] ${prep.warning}`);
    return { available: false, runtime: null, warning: prep.warning };
  }
  config.team_runtime = runtime;
  config.team_info = runtime.info;
  config.team_prompt = BuildTeamPrompt_(runtime);
  return { available: true, runtime, warning: "" };
}

export const _Internal = { PrepareTeamSession_ };
