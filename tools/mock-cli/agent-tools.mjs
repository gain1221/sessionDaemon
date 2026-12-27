// sessionDae/tools/mock-cli/agent-tools.mjs
//
// 内置桥接 CLI（实时模式）的本地代理工具层：
//   - 向模型暴露 Bash / Read / Write / Edit / Glob / Grep 六个工具；
//   - 在工作目录内真实执行 shell 命令、读写本地文件；
//   - 供 tools/mock-cli/index.mjs 的实时工具循环调用，也可被单测直接 import。
//
// 安全边界：工具与当前用户权限一致（与真实 CLI 的 bypass 模式相同）；
// btw 会话（--permission-mode default 且无 bypass 旗标）进入只读模式：只允许
// Read/Glob/Grep 与白名单内的只读 Bash 命令。

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  ResolveSkillsPaths_,
  ListSkills_,
  FindSkill_,
  BuildSkillsPrompt_,
  BuildSkillInvocation_,
} from "../../server/services/skills.mjs";

export const TOOL_RESULT_MAX_CHARS = 30_000;
export const SKILL_TOOL_RESULT_MAX_CHARS = 300_000;
// 单轮用户消息允许的工具往返上限（默认 40，可用 MOCK_CLI_MAX_STEPS 覆盖；达到上限后会强制模型直接给出最终回答）。
export const MAX_AGENT_STEPS = 40;

export const SKILL_TOOL_DEFINITION = {
  name: "Skill",
  description:
    "加载一个本地技能的完整说明并返回其正文（包含技能目录路径）。" +
    "当任务匹配 system prompt 中技能清单的某个技能描述时，先调用本工具获取完整说明，再按说明执行。",
  input_schema: {
    type: "object",
    properties: {
      skill: { type: "string", description: "要加载的技能名称（技能清单中的 name）" },
      args: { type: "string", description: "传给技能的参数（可选）" },
    },
    required: ["skill"],
  },
};

/** 解析 mock-cli 使用的技能目录：SESSIONDAE_SKILLS_DIR > <data_dir>/skills。 */
export function ResolveSkillsDir_(env = process.env) {
  const data_dir = env?.SESSIONDAE_WEB_DATA_DIR
    ? resolve(env.SESSIONDAE_WEB_DATA_DIR)
    : join(env?.HOME || env?.USERPROFILE || homedir(), ".sessionDae");
  return ResolveSkillsPaths_({ data_dir }, env).skills_dir;
}

/** 扫描本地技能目录；任何错误都回退为空列表（无技能时行为与旧版一致）。 */
export function LoadMockSkills_(env = process.env) {
  try {
    return ListSkills_(ResolveSkillsDir_(env));
  } catch {
    return [];
  }
}

/** 存在可被模型调用的技能时追加 Skill 工具；没有技能时返回原来的工具定义数组。 */
export function BuildToolDefinitions_(skills = []) {
  const model_skills = (Array.isArray(skills) ? skills : []).filter((s) => s && s.name && !s.disable_model_invocation);
  if (model_skills.length === 0) return TOOL_DEFINITIONS;
  return [...TOOL_DEFINITIONS, SKILL_TOOL_DEFINITION];
}

export const TOOL_DEFINITIONS = [
  {
    name: "Bash",
    description:
      "在会话工作目录中执行一条 shell 命令并返回输出。Windows 上通过 Git Bash 执行（支持 ls/cat/grep/git/node/npm 等常见命令），可用它查看目录、运行测试/构建、安装依赖、执行脚本等。",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "要执行的 shell 命令" },
        timeout: { type: "number", description: "超时毫秒数（可选，默认 120000，最大 600000）" },
      },
      required: ["command"],
    },
  },
  {
    name: "Read",
    description: "读取本地文件内容，返回带行号的文本。大文件可用 offset/limit 指定起止行分段读取。",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "文件路径（绝对路径或相对会话工作目录）" },
        offset: { type: "number", description: "起始行号（1-based，可选，默认 1）" },
        limit: { type: "number", description: "最多读取的行数（可选，默认 2000）" },
      },
      required: ["file_path"],
    },
  },
  {
    name: "Write",
    description: "创建或覆盖写入一个本地文件（父目录不存在时自动创建）。需要完整内容。",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "文件路径" },
        content: { type: "string", description: "要写入的完整文件内容" },
      },
      required: ["file_path", "content"],
    },
  },
  {
    name: "Edit",
    description:
      "精确替换本地文件中的一段字符串。old_string 必须与文件中现有内容完全一致（含缩进和换行）；默认必须只出现一次，除非 replace_all=true。",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "文件路径" },
        old_string: { type: "string", description: "要被替换的原文" },
        new_string: { type: "string", description: "替换后的新文本" },
        replace_all: { type: "boolean", description: "是否替换所有匹配（默认 false）" },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  },
  {
    name: "Glob",
    description: "按通配符查找文件（如 **/*.ts、src/*.json、**/test*），返回匹配的文件路径列表。",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "通配符模式（相对 path 或工作目录）" },
        path: { type: "string", description: "搜索起始目录（可选，默认会话工作目录）" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "Grep",
    description: "用正则表达式搜索文件内容，返回匹配行（路径:行号:文本）、匹配文件列表或计数。",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "正则表达式" },
        path: { type: "string", description: "搜索目录或文件（可选，默认会话工作目录）" },
        glob: { type: "string", description: "只搜索路径匹配该通配符的文件（可选，如 **/*.js）" },
        output_mode: {
          type: "string",
          enum: ["content", "files_with_matches", "count"],
          description: "输出模式（默认 content）",
        },
        "-i": { type: "boolean", description: "忽略大小写" },
        head_limit: { type: "number", description: "最多返回条数（可选）" },
      },
      required: ["pattern"],
    },
  },
];

/** 真实的工作目录（解析符号链接/联接点，便于模型看到实际路径）。 */
export function ResolveSessionCwd_(cwd = process.cwd()) {
  try {
    return realpathSync(cwd);
  } catch {
    return resolve(cwd);
  }
}

/** 探测可用的 shell：Windows 优先 Git Bash（支持常见 Unix 命令），否则 cmd.exe。 */
export function DetectShell_({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== "win32") return { kind: "bash", file: env.SHELL || "/bin/bash" };
  const explicit = env.SESSIONDAE_BASH || "";
  if (explicit && exists(explicit)) return { kind: "bash", file: explicit };
  const local = env.LOCALAPPDATA || "";
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    "C:\\Git\\bin\\bash.exe",
    local ? join(local, "Programs", "Git", "bin", "bash.exe") : "",
  ];
  for (const c of candidates) {
    if (c && exists(c)) return { kind: "bash", file: c };
  }
  const path_val = env.PATH || env.Path || "";
  for (const dir of String(path_val).split(";")) {
    const d = dir.trim();
    if (!d || /windowsapps/i.test(d)) continue; // WindowsApps 里的 bash.exe 是 WSL 启动桩
    const p = join(d, "bash.exe");
    if (exists(p)) return { kind: "bash", file: p };
  }
  return { kind: "cmd", file: env.ComSpec || "cmd.exe" };
}

/** 路径归一化：支持 ~、Git-Bash 风格的 /c/... 盘符路径、相对 cwd 的路径。 */
export function ExpandToolPath_(raw, cwd) {
  let p = String(raw ?? "").trim();
  if (!p) throw new Error("缺少路径参数");
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) {
    p = join(homedir(), p.slice(1).replace(/^[\\/]+/, ""));
  }
  if (process.platform === "win32" && /^\/[A-Za-z](\/|$)/.test(p)) {
    p = p[1].toUpperCase() + ":" + (p.slice(2) || "/");
  }
  if (!isAbsolute(p)) p = resolve(cwd, p);
  return resolve(p);
}

function IsPathInside_(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function KillChildTree_(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      return;
    } catch { /* fall through */ }
  }
  try { child.kill("SIGKILL"); } catch { /* ignore */ }
}

function ExecuteBashTool_(input, opts) {
  const command = String(input?.command ?? "");
  if (!command.trim()) throw new Error("command 不能为空");
  const timeout_ms = Math.min(600_000, Math.max(1000, Number(input?.timeout) || 120_000));
  const shell = opts.shell || { kind: "bash", file: "/bin/bash" };
  const args = shell.kind === "bash" ? ["-c", command] : ["/d", "/s", "/c", command];
  const child = spawn(shell.file, args, {
    cwd: opts.cwd,
    env: {
      ...process.env,
      GIT_PAGER: "cat",
      PAGER: "cat",
      GIT_TERMINAL_PROMPT: "0",
      NO_COLOR: process.env.NO_COLOR ?? "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  try { opts.on_child?.(child); } catch { /* ignore */ }

  return new Promise((resolve_done, reject_done) => {
    const CAP = 60_000;
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let settled = false;
    let timer = null;
    const signal = opts.signal;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && on_abort) signal.removeEventListener("abort", on_abort);
      if (err) reject_done(err);
      else resolve_done(value);
    };
    const append = (which, s) => {
      const cur = which === "out" ? stdout : stderr;
      if (cur.length >= CAP) { truncated = true; return; }
      const next = (cur + s).slice(0, CAP);
      if (next.length < cur.length + s.length) truncated = true;
      if (which === "out") stdout = next;
      else stderr = next;
    };
    const on_abort = () => {
      KillChildTree_(child);
      finish(Object.assign(new Error("aborted"), { name: "AbortError" }));
    };

    timer = setTimeout(() => {
      KillChildTree_(child);
      const body = [stdout.trimEnd(), stderr.trimEnd() ? `[stderr]\n${stderr.trimEnd()}` : ""].filter(Boolean).join("\n");
      finish(null, `Exit code: timeout(${timeout_ms}ms)${body ? "\n" + body : ""}`);
    }, timeout_ms);
    if (signal) {
      if (signal.aborted) { on_abort(); return; }
      signal.addEventListener("abort", on_abort, { once: true });
    }
    child.stdout?.on("data", (d) => append("out", String(d)));
    child.stderr?.on("data", (d) => append("err", String(d)));
    child.on("error", (err) => finish(new Error(`启动命令失败：${err.message}`)));
    child.on("close", (code) => {
      const parts = [];
      if (code !== 0 && code !== null) parts.push(`Exit code: ${code}`);
      const body = [stdout.trimEnd(), stderr.trimEnd() ? `[stderr]\n${stderr.trimEnd()}` : ""].filter(Boolean).join("\n");
      if (body) parts.push(body);
      if (parts.length === 0) parts.push("(no output)");
      if (truncated) parts.push("…（输出过长，已截断）");
      finish(null, parts.join("\n"));
    });
  });
}

function ExecuteReadTool_(input, opts) {
  const p = ExpandToolPath_(input?.file_path, opts.cwd);
  let st;
  try { st = statSync(p); } catch { throw new Error(`文件不存在：${p}`); }
  if (!st.isFile()) throw new Error(`不是文件：${p}`);
  if (st.size > 10 * 1024 * 1024) throw new Error(`文件过大（${st.size} 字节），请用 Bash 分段查看：${p}`);
  const buf = readFileSync(p);
  if (buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) throw new Error(`二进制文件无法按文本读取：${p}`);
  const text = buf.toString("utf8");
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "" && /\n$/.test(text)) lines.pop();
  const offset = Math.max(1, Math.floor(Number(input?.offset) || 1));
  const limit = Math.max(1, Math.floor(Number(input?.limit) || 2000));
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  if (slice.length === 0) return `(文件共 ${lines.length} 行，offset=${offset} 超出范围)`;
  const width = String(offset + slice.length - 1).length;
  const body = slice.map((ln, i) => `${String(offset + i).padStart(width, " ")}\t${ln}`).join("\n");
  const consumed = offset - 1 + slice.length;
  const more = consumed < lines.length ? `\n…（还有 ${lines.length - consumed} 行，可用 offset/limit 继续读取）` : "";
  return body + more;
}

function ExecuteWriteTool_(input, opts) {
  const p = ExpandToolPath_(input?.file_path, opts.cwd);
  const content = String(input?.content ?? "");
  let existed = false;
  try { existed = statSync(p).isFile(); } catch { existed = false; }
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
  const line_count = content === "" ? 0 : content.split(/\r?\n/).length;
  return `${existed ? "已更新文件" : "已创建文件"}：${p}（${line_count} 行，${Buffer.byteLength(content, "utf8")} 字节）`;
}

function ExecuteEditTool_(input, opts) {
  const p = ExpandToolPath_(input?.file_path, opts.cwd);
  const old_str = input?.old_string;
  const new_str = input?.new_string;
  if (typeof old_str !== "string" || old_str === "") throw new Error("old_string 不能为空");
  if (typeof new_str !== "string") throw new Error("new_string 必须是字符串");
  let text;
  try { text = readFileSync(p, "utf8"); } catch { throw new Error(`文件不存在或不可读：${p}`); }
  const replace_all = input?.replace_all === true;
  const first = text.indexOf(old_str);
  if (first < 0) {
    throw new Error(`在文件中找不到 old_string（${p}）。请先用 Read 查看文件内容，确保 old_string 与原文完全一致（含缩进与换行）。`);
  }
  const count = text.split(old_str).length - 1;
  if (count > 1 && !replace_all) {
    throw new Error(`old_string 在文件中出现了 ${count} 次（${p}）；请提供更多上下文使其唯一，或设置 replace_all=true。`);
  }
  const next = replace_all
    ? text.split(old_str).join(new_str)
    : text.slice(0, first) + new_str + text.slice(first + old_str.length);
  writeFileSync(p, next, "utf8");
  const line = text.slice(0, first).split(/\r?\n/).length;
  return `已编辑 ${p}：替换 ${replace_all ? count : 1} 处（起始第 ${line} 行）。`;
}

function EscapeRegExpChar_(c) {
  return /[\\^$+.()|{}[\]]/.test(c) ? "\\" + c : c;
}

export function GlobToRegExp_(glob) {
  const g = String(glob || "").replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        i++;
        if (g[i + 1] === "/") { i++; re += "(?:.*/)?"; }
        else re += ".*";
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "/") {
      re += "/";
    } else {
      re += EscapeRegExpChar_(c);
    }
  }
  return new RegExp(re + "$");
}

function WalkFiles_(root, { max_files = 20_000, skip_dirs = new Set([".git", "node_modules"]) } = {}) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (skip_dirs.has(ent.name)) continue;
        stack.push(full);
      } else if (ent.isFile()) {
        out.push(full);
        if (out.length >= max_files) return out;
      }
    }
  }
  return out;
}

function ExecuteGlobTool_(input, opts) {
  const pattern = String(input?.pattern ?? "").trim();
  if (!pattern) throw new Error("pattern 不能为空");
  const base_raw = input?.path ? ExpandToolPath_(input.path, opts.cwd) : opts.cwd;
  let st;
  try { st = statSync(base_raw); } catch { throw new Error(`路径不存在：${base_raw}`); }
  const base = st.isFile() ? dirname(base_raw) : base_raw;
  const re = GlobToRegExp_(pattern.replace(/^\.\//, ""));
  const files = st.isFile() ? [base_raw] : WalkFiles_(base);
  const matched = [];
  for (const f of files) {
    const rel = relative(base, f).replace(/\\/g, "/");
    if (re.test(rel)) matched.push(f);
  }
  matched.sort();
  if (matched.length === 0) return "No files found";
  const MAX = 300;
  const shown = matched.slice(0, MAX);
  return shown.join("\n") + (matched.length > MAX ? `\n…（共 ${matched.length} 个，仅显示前 ${MAX} 个）` : "");
}

function ExecuteGrepTool_(input, opts) {
  const pattern = String(input?.pattern ?? "");
  if (!pattern) throw new Error("pattern 不能为空");
  let re;
  try { re = new RegExp(pattern, input?.["-i"] ? "i" : ""); } catch (err) { throw new Error(`无效的正则表达式：${err.message}`); }
  const base_raw = input?.path ? ExpandToolPath_(input.path, opts.cwd) : opts.cwd;
  let st;
  try { st = statSync(base_raw); } catch { throw new Error(`路径不存在：${base_raw}`); }
  const is_single = st.isFile();
  const base = is_single ? dirname(base_raw) : base_raw;
  const mode = String(input?.output_mode || "content");
  const glob_re = input?.glob ? GlobToRegExp_(String(input.glob).replace(/^\.\//, "")) : null;
  const default_limit = mode === "content" ? 150 : 300;
  const max_out = Math.max(1, Math.min(1000, Math.floor(Number(input?.head_limit) || default_limit)));
  const files = is_single ? [base_raw] : WalkFiles_(base);
  const content_out = [];
  const files_out = [];
  const count_out = [];
  let truncated = false;

  outer:
  for (const f of files) {
    let fst;
    try { fst = statSync(f); } catch { continue; }
    if (fst.size > 2 * 1024 * 1024) continue;
    const rel_norm = relative(base, f).replace(/\\/g, "/");
    if (glob_re && !glob_re.test(rel_norm)) continue;
    let buf;
    try { buf = readFileSync(f); } catch { continue; }
    if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) continue;
    const text = buf.toString("utf8");
    if (!text) continue;
    const display = IsPathInside_(opts.cwd, f) ? relative(opts.cwd, f).replace(/\\/g, "/") : f;
    const file_lines = text.split(/\r?\n/);
    let file_count = 0;
    for (let i = 0; i < file_lines.length; i++) {
      if (!re.test(file_lines[i])) continue;
      file_count += 1;
      if (mode === "files_with_matches") {
        files_out.push(display);
        if (files_out.length >= max_out) { truncated = true; break outer; }
        break; // 每个文件只记一次
      }
      if (mode === "count") continue;
      content_out.push(`${display}:${i + 1}:${file_lines[i].slice(0, 500)}`);
      if (content_out.length >= max_out) { truncated = true; break outer; }
    }
    if (mode === "count" && file_count > 0) count_out.push(`${display}:${file_count}`);
  }

  const out_lines = mode === "files_with_matches" ? files_out : mode === "count" ? count_out : content_out;
  if (out_lines.length === 0) return "No matches found";
  return out_lines.join("\n") + (truncated ? "\n…（结果已截断）" : "");
}

// btw只读模式：只允许白名单内的只读命令段，禁止重定向/命令替换。
const READ_ONLY_CMDS = new Set([
  "ls", "cat", "head", "tail", "less", "more", "wc", "stat", "file", "strings", "jq", "awk", "cut", "sort", "uniq", "tr",
  "find", "grep", "rg", "ag", "ack", "locate", "which", "whereis", "pwd", "tree", "du", "echo", "printf", "true", "false", ":",
]);
const GIT_READ_ONLY_SUBCMDS = new Set([
  "status", "diff", "log", "show", "branch", "rev-parse", "ls-files", "blame", "grep", "describe", "remote", "tag",
]);

export function IsReadOnlyBashCommand_(command) {
  const cmd = String(command || "").trim();
  if (!cmd) return false;
  if (/[>`]|\$\(/.test(cmd)) return false;
  const segments = cmd.split(/\|\||&&|[;|\n]/).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    const tokens = seg.split(/\s+/);
    const bin = tokens[0].replace(/^.*[\\/]/, "").toLowerCase();
    if (bin === "git") {
      const sub = (tokens[1] || "").replace(/^-.*/, "");
      if (!GIT_READ_ONLY_SUBCMDS.has(sub)) return false;
      continue;
    }
    if (!READ_ONLY_CMDS.has(bin)) return false;
    if (bin === "find" && tokens.some((t) => ["-exec", "-execdir", "-delete", "-ok", "-okdir"].includes(t))) return false;
  }
  return true;
}

/**
 * 执行一个工具调用，返回给模型的文本结果。
 * opts: { cwd, shell, read_only?, signal?, on_child?, skills?, session_id? }
 */
export async function ExecuteTool_(name, input, opts) {
  const args = input && typeof input === "object" ? input : {};
  if (opts.read_only) {
    if (name === "Write" || name === "Edit") throw new Error("当前会话为只读模式，禁止写入或修改文件。");
    if (name === "Bash" && !IsReadOnlyBashCommand_(args.command)) throw new Error("当前会话为只读模式，仅允许只读的 Shell 命令。");
  }
  switch (name) {
    case "Bash": return ExecuteBashTool_(args, opts);
    case "Read": return ExecuteReadTool_(args, opts);
    case "Write": return ExecuteWriteTool_(args, opts);
    case "Edit": return ExecuteEditTool_(args, opts);
    case "Glob": return ExecuteGlobTool_(args, opts);
    case "Grep": return ExecuteGrepTool_(args, opts);
    case "Skill": {
      const skills = Array.isArray(opts.skills) ? opts.skills : [];
      if (skills.length === 0) throw new Error("当前没有可用技能。");
      const raw_name = String(args.skill ?? args.name ?? "").trim();
      if (!raw_name) throw new Error("缺少技能名称（skill 参数）");
      const skill = FindSkill_(skills, raw_name);
      if (!skill) {
        throw new Error(`未找到技能「${raw_name}」。可用技能：${skills.map((s) => s.name).join("、")}`);
      }
      if (skill.disable_model_invocation) {
        throw new Error(`技能「${skill.name}」已禁用模型调用（disable-model-invocation），只能由用户手动使用。`);
      }
      return BuildSkillInvocation_(skill, {
        args: typeof args.args === "string" ? args.args : undefined,
        session_id: opts.session_id || "",
      });
    }
    default: {
      const extra = Array.isArray(opts.skills) && opts.skills.some((s) => s && s.name && !s.disable_model_invocation) ? " / Skill" : "";
      throw new Error(`未知工具：${name}（可用工具：Bash / Read / Write / Edit / Glob / Grep${extra}）`);
    }
  }
}

/** 构造发给模型的 system prompt：真实工作目录/操作系统/工具使用规则；opts.skills 存在时附技能清单。 */
export function BuildSystemPrompt_(args, cwd, shell, platform = process.platform, opts = {}) {
  const skills = Array.isArray(opts?.skills) ? opts.skills : [];
  const os_name = platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : "Linux";
  const lines = [
    "你是运行在 sessionDae Web 控制台中的 AI 编程助手（内置桥接 CLI）。",
    `当前工作目录：${cwd}`,
    `操作系统：${os_name}（${platform} ${process.arch}）`,
    shell.kind === "bash"
      ? "Bash 工具通过 Git Bash 执行，支持 ls/cat/grep/git/node/npm 等常见命令；路径使用正斜杠（如 src/index.ts 或 C:/Users/me/proj）。"
      : "Bash 工具通过 cmd.exe 执行。",
    "",
    `你可以调用以下工具真实地查看、修改本地文件并执行终端命令：Bash、Read、Write、Edit、Glob、Grep${skills.some((s) => s && s.name && !s.disable_model_invocation) ? "、Skill" : ""}。`,
    "",
    "必须遵守：",
    "- 需要了解项目结构、文件内容或命令输出时，先调用工具获取真实结果；不要凭空猜测路径或假装执行过命令。",
    "- 回复中引用的路径、目录和命令输出必须来自工具的真实返回。",
    "- 修改已有文件前先用 Read 或 Grep 确认当前内容；Edit 的 old_string 要带足上下文，确保与文件内容完全一致且唯一。",
    "- 探索项目时注意效率：先明确目标，读必要的文件后尽快给出回答，不要无休止地逐文件挖掘。",
    "- 创建新文件用 Write；需要运行测试、构建或脚本时用 Bash。",
    "- 用与用户相同的语言回复；回复使用 Markdown。",
  ];
  if (skills.length > 0) {
    const skills_prompt = BuildSkillsPrompt_(skills);
    if (skills_prompt) lines.push("", skills_prompt);
  }
  if (args?.system_prompt) lines.push("", "附加系统提示：", String(args.system_prompt));
  if (args?.append_system_prompt) lines.push("", String(args.append_system_prompt));
  if (Array.isArray(args?.add_dirs) && args.add_dirs.length > 0) {
    const dirs = args.add_dirs.filter(Boolean);
    if (dirs.length > 0) lines.push("", "额外可访问目录（--add-dir）：", ...dirs.map((d) => `- ${d}`));
  }
  return lines.join("\n");
}
