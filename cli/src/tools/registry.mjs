// sessionDae/cli/src/tools/registry.mjs
//
// 工具定义与执行分发。工具描述对齐 Claude Code 的工具语义；权限检查统一交给
// PermissionManager，工具实现只做输入校验与执行。

import { ExecuteBashTool_, DetectShell_ } from "./bash.mjs";
import {
  ExecuteReadTool_,
  ExecuteWriteTool_,
  ExecuteEditTool_,
  ExecuteGlobTool_,
  ExecuteGrepTool_,
} from "./file-tools.mjs";
import { SKILL_TOOL_DEFINITION, ExecuteSkillTool_ } from "./skill-tools.mjs";
import { TEAM_TOOL_DEFINITIONS, TEAM_TOOL_NAMES, ExecuteTeamTool_ } from "../team/tools.mjs";

export const BASE_TOOL_DEFINITIONS = [
  {
    name: "Bash",
    description:
      "Executes a shell command in the session working directory and returns its output. " +
      "On Windows it runs through Git Bash (supports ls/cat/grep/git/node/npm and common Unix tools) when available; otherwise cmd.exe. " +
      "Prefer dedicated tools (Read/Edit/Write/Glob/Grep) for file work; use Bash for running tests, builds, git commands and scripts. " +
      "Commands run with the current user's permissions; avoid interactive/long-running commands unless intended. Output is truncated if too large.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to execute" },
        timeout: { type: "number", description: "Optional timeout in milliseconds (default 120000, max 600000)" },
        description: { type: "string", description: "Short human-readable description of what this command does" },
      },
      required: ["command"],
    },
  },
  {
    name: "Read",
    description:
      "Reads a file from the local filesystem and returns its content with 1-based line numbers. " +
      "Use offset and limit to read large files in chunks (default 2000 lines). Only files within the workspace or explicitly allowed directories can be read without permission.",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path or path relative to the session working directory" },
        offset: { type: "number", description: "The line number to start reading from (1-based, optional)" },
        limit: { type: "number", description: "Maximum number of lines to read (optional, default 2000)" },
      },
      required: ["file_path"],
    },
  },
  {
    name: "Write",
    description:
      "Writes a file to the local filesystem, creating missing parent directories and overwriting an existing file. " +
      "Prefer Edit for modifying existing files. Requires the full file content.",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path or path relative to the session working directory" },
        content: { type: "string", description: "The complete file content to write" },
      },
      required: ["file_path", "content"],
    },
  },
  {
    name: "Edit",
    description:
      "Performs an exact string replacement in a file. old_string must match the file content exactly, including indentation and line breaks; " +
      "by default it must occur exactly once, otherwise provide more context or set replace_all=true. Always Read the file before editing.",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path or path relative to the session working directory" },
        old_string: { type: "string", description: "The exact text to find and replace" },
        new_string: { type: "string", description: "The replacement text" },
        replace_all: { type: "boolean", description: "Replace all occurrences instead of requiring a unique match (default false)" },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  },
  {
    name: "Glob",
    description:
      "Fast file pattern matching using glob patterns such as **/*.ts, src/**/*.json or **/test*. Returns matching file paths (relative to the search base) sorted alphabetically.",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern to match files against" },
        path: { type: "string", description: "Directory to search in (optional, defaults to session working directory)" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "Grep",
    description:
      "Search file contents with a regular expression (JavaScript RegExp syntax). Returns matching lines (path:line:text), matching file paths, or per-file counts depending on output_mode.",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for" },
        path: { type: "string", description: "File or directory to search (optional, defaults to session working directory)" },
        glob: { type: "string", description: "Optional glob filter for files (e.g. **/*.ts)" },
        output_mode: {
          type: "string",
          enum: ["content", "files_with_matches", "count"],
          description: "Output format (default content)",
        },
        "-i": { type: "boolean", description: "Case-insensitive search" },
        head_limit: { type: "number", description: "Maximum number of output entries (optional)" },
      },
      required: ["pattern"],
    },
  },
];

/**
 * 内建工具定义：基础 6 个 + 可调用技能时追加 Skill + 团队会话时追加 6 个团队工具。
 * 没有技能且非团队会话时保持原 6 个工具（返回同一数组引用，行为与改动前一致）。
 */
export function BuildToolDefinitions_(skills = [], opts = {}) {
  const team_enabled = !!(opts && opts.team_enabled === true);
  const model_skills = (Array.isArray(skills) ? skills : []).filter((s) => s && s.name && !s.disable_model_invocation);
  if (model_skills.length === 0 && !team_enabled) return BASE_TOOL_DEFINITIONS;
  const list = [...BASE_TOOL_DEFINITIONS];
  if (model_skills.length > 0) list.push(SKILL_TOOL_DEFINITION);
  if (team_enabled) list.push(...TEAM_TOOL_DEFINITIONS);
  return list;
}

/**
 * 执行工具调用。opts: { cwd, shell?, permission?, skills?, session_id?, signal?, on_child?, env? }
 */
export async function ExecuteTool_(name, input, opts = {}) {
  const args = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  if (opts.permission && typeof opts.permission.AuthorizeTool_ === "function") {
    const verdict = await opts.permission.AuthorizeTool_(name, args, { cwd: opts.cwd });
    if (!verdict?.allow) {
      throw new Error(verdict?.reason || "权限被拒绝");
    }
  }
  const base_opts = {
    cwd: opts.cwd || process.cwd(),
    env: opts.env || process.env,
    signal: opts.signal,
    on_child: opts.on_child,
  };
  if (opts.team && TEAM_TOOL_NAMES.includes(name)) {
    return await ExecuteTeamTool_(name, args, { team: opts.team });
  }
  switch (name) {
    case "Bash":
      return await ExecuteBashTool_(args, { ...base_opts, shell: opts.shell || DetectShell_() });
    case "Read":
      return ExecuteReadTool_(args, base_opts);
    case "Write":
      return ExecuteWriteTool_(args, base_opts);
    case "Edit":
      return ExecuteEditTool_(args, base_opts);
    case "Glob":
      return ExecuteGlobTool_(args, base_opts);
    case "Grep":
      return ExecuteGrepTool_(args, base_opts);
    case "Skill":
      return ExecuteSkillTool_(args, { ...base_opts, skills: opts.skills || [], session_id: opts.session_id || "" });
    default:
      throw new Error(`未知工具：${name}（可用工具：Bash / Read / Write / Edit / Glob / Grep${Array.isArray(opts.skills) && opts.skills.length > 0 ? " / Skill" : ""}${opts.team ? " / " + TEAM_TOOL_NAMES.join(" / ") : ""}）`);
  }
}
