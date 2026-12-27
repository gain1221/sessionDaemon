// sessionDae/cli/src/agent/prompt.mjs
//
// 系统提示构造：身份/工作目录/OS/Shell/工具规则 + 项目指令文件（AGENTS.md /
// CLAUDE.md）+ 可用技能清单 + --agent 定义 + --append-system-prompt。
// 说明：不复制 Claude Code 的内部专有系统提示；按公开可观察行为与本项目协议编写。

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BuildSkillsPrompt_ } from "../../../server/services/skills.mjs";
import { ExpandPath_ } from "../tools/paths.mjs";

const INSTRUCTION_FILE_MAX_BYTES = 32 * 1024;
const INSTRUCTION_TOTAL_MAX_BYTES = 64 * 1024;

function ReadLimited_(p, max = INSTRUCTION_FILE_MAX_BYTES) {
  try {
    const st = statSync(p);
    if (!st.isFile()) return "";
    if (st.size > max) return readFileSync(p, "utf8").slice(0, max) + "\n…（文件过大，已截断）";
    return readFileSync(p, "utf8").trim();
  } catch {
    return "";
  }
}

/** 读取项目/用户指令文件：从 cwd 向上查找 AGENTS.md / CLAUDE.md，再到 <data_dir>/AGENTS.md。 */
export function LoadInstructions_(cwd, data_dir = "", home = homedir()) {
  const found = [];
  const seen = new Set();
  const add = (p, label) => {
    const key = resolve(p);
    if (seen.has(key)) return;
    if (!existsSync(key)) return;
    seen.add(key);
    const content = ReadLimited_(key);
    if (content) found.push({ label, path: key, content });
  };
  // 1) 工作目录及各级父目录（最多 6 层，遇到 home/根停止）
  let dir = resolve(cwd);
  const home_resolved = resolve(home);
  for (let i = 0; i < 6; i++) {
    add(join(dir, "AGENTS.md"), "项目指令 AGENTS.md");
    add(join(dir, "CLAUDE.md"), "项目指令 CLAUDE.md");
    if (dir === home_resolved) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // 2) 应用数据目录全局指令（如 ~/.sessionDae/AGENTS.md）
  if (data_dir) {
    add(join(data_dir, "AGENTS.md"), "全局指令 AGENTS.md");
    add(join(data_dir, "CLAUDE.md"), "全局指令 CLAUDE.md");
  }
  let total = 0;
  const out = [];
  for (const item of found) {
    total += Buffer.byteLength(item.content, "utf8");
    if (total > INSTRUCTION_TOTAL_MAX_BYTES) break;
    out.push(item);
  }
  return out;
}

export function BuildSystemPrompt_(config, { shell_info = null, tools = [], extra = {} } = {}) {
  // 团队会话的系统提示追加段（非团队会话为空字符串 → 输出与改动前逐字一致）
  const team_prompt = typeof extra?.team_prompt === "string"
    ? extra.team_prompt.trim()
    : (typeof config?.team_prompt === "string" ? config.team_prompt.trim() : "");
  if (config.system_prompt_override) {
    // 显式 --system-prompt 覆盖：仍附带追加提示、技能、附加目录与团队协作段。
    const parts = [String(config.system_prompt_override).trim()];
    if (config.append_system_prompt) parts.push(String(config.append_system_prompt).trim());
    const skills_prompt = BuildSkillsPrompt_(config.skills || []);
    if (skills_prompt) parts.push(skills_prompt);
    const dirs_note = (config.add_dirs || []).length
      ? `\n额外可访问目录：\n${config.add_dirs.map((d) => `- ${d}`).join("\n")}`
      : "";
    if (dirs_note) parts.push(dirs_note.trim());
    if (team_prompt) parts.push(team_prompt);
    return parts.filter(Boolean).join("\n\n");
  }

  const os_name = process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux";
  const shell_name = shell_info?.kind === "bash"
    ? `Bash（${shell_info.file}）`
    : process.platform === "win32" ? "cmd.exe" : (process.env.SHELL || "/bin/bash");
  const tool_names = (tools || []).map((t) => t.name).filter(Boolean).join("、");
  const lines = [
    "你是运行在 sessionDae 本地控制台中的 AI 编程助手（sessionDae CLI）。你通过工具真实地查看和修改本地文件、执行终端命令并完成用户的编程任务。",
    "",
    `当前工作目录：${config.cwd}`,
    `操作系统：${os_name}（${process.platform} ${process.arch}）`,
    `Shell：${shell_name}`,
    `可用工具：${tool_names || "Bash、Read、Write、Edit、Glob、Grep"}`,
    "",
    "工作方式与约束：",
    "- 需要了解项目结构、文件内容或命令输出时，先调用工具获取真实结果；不要凭空猜测路径、文件内容或命令结果。",
    "- 回复中引用的路径、目录和命令输出必须来自工具的真实返回。",
    "- 修改已有文件前先 Read 或用 Grep 确认当前内容；Edit 的 old_string 必须与文件内容完全一致且唯一，不唯一时带足上下文或使用 replace_all。",
    "- 创建新文件用 Write（会覆盖已有文件）；需要运行测试、构建、git 或脚本时用 Bash。",
    "- 优先使用专用工具（Read/Glob/Grep/Edit/Write）而不是用 Bash 的 cat/sed；探索时先明确目标，读必要文件后尽快给出结论。",
    "- 工具调用失败时阅读错误信息并调整，不要反复用相同参数重试。",
    "- 用户提到斜杠命令或技能名称时，先检查技能清单；任务匹配某个技能描述时，用 Skill 工具加载完整说明后再执行。",
    "- 除非用户明确要求，不要执行有破坏性的命令（删除大量文件、重置 git 历史、强制推送等）。",
    "- 用与用户相同的语言回复；回复使用 Markdown，保持简洁但信息完整。",
  ];

  const instructions = config.bare ? [] : LoadInstructions_(config.cwd, config.data_dir);
  if (instructions.length > 0) {
    lines.push("", "## 项目与用户指令");
    for (const item of instructions) {
      lines.push("", `### ${item.label}（${item.path}）`, item.content);
    }
  }

  const skills_prompt = BuildSkillsPrompt_(config.skills || []);
  if (skills_prompt) lines.push("", skills_prompt);

  if (config.agent_def) {
    const def = config.agent_def;
    lines.push("", `## 当前 Agent：${config.agent_name || "agent"}`);
    if (def.description) lines.push(def.description);
    if (def.prompt) lines.push(def.prompt);
  }

  if (Array.isArray(config.add_dirs) && config.add_dirs.length > 0) {
    lines.push("", "额外可访问目录（--add-dir）：", ...config.add_dirs.map((d) => `- ${d}`));
  }
  if (extra?.final_mode_note) lines.push("", extra.final_mode_note);
  if (config.append_system_prompt) lines.push("", String(config.append_system_prompt).trim());
  if (team_prompt) lines.push("", team_prompt);

  return lines.filter((x, i, arr) => !(x === "" && arr[i - 1] === "")).join("\n");
}

export const _Internal = { ReadLimited_ };
