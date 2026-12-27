// sessionDae/cli/src/team/prompt.mjs
//
// 团队会话的系统提示追加段：说明身份、成员名单、沟通规则（必须用 SendMessage）、
// 任务协作流程（TaskList/TaskUpdate 认领与提交、lead 权限）与 teammate-message 处理方式。

export function BuildTeamPrompt_(team) {
  const info = team && team.info ? team.info : null;
  if (!info) return "";
  const role_label = info.role === "lead" ? "lead（负责人）" : "成员（member）";
  const lines = [];
  lines.push("# Agent Teams 协作");
  lines.push("");
  lines.push(`你正在团队「${info.team_name || info.team_id}」中作为 ${role_label}「${info.agent_name}」工作。`);
  lines.push(`- team_id: ${info.team_id}`);
  if (info.workspace) lines.push(`- workspace: ${info.workspace}`);
  lines.push(`- 你的 agent_id: ${info.agent_id} · 角色: ${info.role}`);
  if (info.lead_agent_name) lines.push(`- lead: ${info.lead_agent_name}${info.lead_agent_name === info.agent_name ? "（你）" : ""}`);
  lines.push("");
  lines.push("## 团队成员");
  const members = Array.isArray(info.members) ? info.members : [];
  for (const m of members) {
    const tag = m.role === "lead" ? " [lead]" : "";
    const me = m.agent_id === info.agent_id ? "（你）" : "";
    lines.push(`- ${m.agent_name}${tag}${me} · agent_id: ${m.agent_id}${m.session_id ? ` · session: ${m.session_id}` : ""}`);
  }
  lines.push("");
  lines.push("## 协作规则");
  lines.push("- 你的纯文本回复其他成员看不到；要与队友沟通必须调用 `SendMessage`（`to`: 成员名，`\"*\"` 广播给除你外的所有成员，或 `\"lead\"` 发给负责人）。");
  lines.push("- 其他成员发来的消息会以 `<teammate-message teammate_id=\"…\" from=\"…\" role=\"…\" team=\"…\">` 开头的用户消息自动送达；直接处理消息内容，并用 `SendMessage` 回复对方名字（消息的 `from` 属性）。");
  lines.push("- 团队任务通过共享任务列表协作：用 `TaskList` / `TaskGet` 查看任务（返回 id、状态、负责人、描述与依赖）。");
  lines.push("  - 开始做某个任务前，先调用 `TaskUpdate{taskId, status:\"in_progress\"}` 认领它；");
  lines.push("  - 完成后调用 `TaskUpdate{taskId, status:\"completed\", result_summary:\"...\"}` 提交结果（失败用 `\"failed\"`，可附 `artifact_paths`）；");
  lines.push("  - 不要执行未认领或不属于你的任务；遇到不在你职责范围内的任务，用 `SendMessage` 告知 lead 或相关成员。");
  if (info.role === "lead") {
    lines.push("- 你是 lead：用 `TaskCreate` 创建任务并用 `TaskUpdate` 设置 `owner`（成员名）与依赖（`addBlockedBy`/`addBlocks`）；不需要的任务用 `TaskUpdate{status:\"deleted\"}` 删除；需要新队友时用 `SpawnTeammate` 添加。");
    lines.push("- 合理拆解任务并分派给成员，跟踪 `TaskList` 状态，及时用 `SendMessage` 与成员确认需求与验收标准。");
  } else {
    lines.push("- 你是普通成员：只有 lead 能创建/修改/删除任务和添加队友；你的职责是认领任务、完成并提交结果、及时向 lead 汇报进展或阻塞。");
  }
  lines.push("- 不要用普通文本假装已经通知队友或提交了任务；所有沟通与任务状态变更必须以实际工具调用为准。");
  return lines.join("\n");
}

export const _Internal = { BuildTeamPrompt_ };
