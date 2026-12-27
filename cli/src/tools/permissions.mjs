// sessionDae/cli/src/tools/permissions.mjs
//
// 工具权限策略：
//   - 模式：default / acceptEdits / plan / bypassPermissions；
//   - 工作区边界：cwd + --add-dir（工作区外读/写需要确认，bypass 除外）；
//   - 只读命令/只读工具自动放行；写操作按模式询问或拒绝；
//   - 支持 --settings 的 permissions.allow / deny 简单规则（Tool 或 Tool(pattern)）；
//   - 交互模式通过 ask 回调弹 tui_dialog，非交互模式默认拒绝需要确认的操作。

import { ExpandPath_, IsWithinAnyRoot_, NormalizeRoots_, ResolveRealPath_ } from "./paths.mjs";
import { IsReadOnlyBashCommand_ } from "./bash.mjs";
import { TEAM_TOOL_NAMES } from "../team/tools.mjs";

export const PERMISSION_MODES_ = Object.freeze(["default", "acceptEdits", "plan", "bypassPermissions", "dontAsk"]);

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "Skill"]);
const WRITE_TOOLS = new Set(["Write", "Edit"]);
// 团队工具（只访问本机 loopback 团队 API，不直接读写文件）：自动放行（deny 规则仍优先）
const TEAM_TOOLS = new Set(TEAM_TOOL_NAMES);

function WildcardRe_(pattern, case_insensitive = false) {
  const escaped = String(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  try { return new RegExp(`^${escaped}$`, case_insensitive ? "i" : ""); } catch { return null; }
}

/** 按引号感知切分 Bash 复合命令（&& / || / | / ; / 换行）。 */
export function SplitBashSegments_(command) {
  const s = String(command ?? "");
  const out = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === "\\" && i + 1 < s.length) { cur += c + s[++i]; continue; }
    if ((c === "&" && s[i + 1] === "&") || (c === "|" && s[i + 1] === "|")) {
      out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    if (c === ";" || c === "|" || c === "\n" || c === "\r") {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

function RuleTarget_(tool_name, input) {
  if (tool_name === "Bash") return String(input?.command ?? "");
  if (READ_TOOLS.has(tool_name) || WRITE_TOOLS.has(tool_name)) {
    if (tool_name === "Glob" || tool_name === "Grep") return String(input?.path ?? input?.pattern ?? "");
    if (tool_name === "Skill") return String(input?.skill ?? input?.name ?? "");
    return String(input?.file_path ?? input?.path ?? "");
  }
  try { return JSON.stringify(input ?? {}); } catch { return ""; }
}

function PathVariants_(abs) {
  const out = [];
  const add = (v) => { if (typeof v === "string" && v && !out.includes(v)) out.push(v); };
  add(abs);
  const slash = abs.replace(/\\/g, "/");
  add(slash);
  if (process.platform === "win32") {
    const m = /^([A-Za-z]):\/(.*)$/.exec(slash);
    if (m) add(`/${m[1].toLowerCase()}/${m[2]}`);
  }
  return out;
}

function PathRuleCandidates_(tool_name, input, cwd, target, { absolute_pattern = false } = {}) {
  const out = [];
  const add = (v) => { if (typeof v === "string" && v && !out.includes(v)) out.push(v); };
  if (!absolute_pattern) add(target);
  // 文件路径规则：同时尝试原始值、解析后的绝对路径与 POSIX/Windows 盘符形式；
  // 绝对路径规则以真实路径（解析 symlink/junction）为准，防止工作区内符号链接越界。
  if (tool_name === "Read" || WRITE_TOOLS.has(tool_name)) {
    try {
      const abs = ExpandPath_(target, cwd);
      if (absolute_pattern) {
        const real = ResolveRealPath_(abs);
        for (const v of PathVariants_(real)) add(v);
      } else {
        for (const v of PathVariants_(abs)) add(v);
        const real = ResolveRealPath_(abs);
        for (const v of PathVariants_(real)) add(v);
      }
    } catch { /* ignore */ }
  }
  return out;
}

/** 规则中的工具名是否匹配（支持 * / ? 通配与 mcp__server__tool 名称）。 */
export function RuleMatchesToolName_(rule, tool_name) {
  const raw = String(rule || "").trim();
  if (!raw) return false;
  const m = raw.match(/^([A-Za-z0-9_:*.\-]+)(?:\((.*)\))?$/s);
  if (!m) return false;
  const rule_tool = m[1];
  if (rule_tool === "*") return true;
  if (rule_tool.includes("*") || rule_tool.includes("?")) {
    const re = WildcardRe_(rule_tool);
    return !!re && re.test(String(tool_name || ""));
  }
  return rule_tool === tool_name;
}

/** 规则工具名匹配（含 Claude 的文件工具别名：Edit 规则覆盖 Write/Edit，Read 规则覆盖 Glob/Grep）。 */
function RuleToolMatches_(rule_tool, tool_name) {
  if (RuleMatchesToolName_(rule_tool, tool_name)) return true;
  if (rule_tool === "Edit" && tool_name === "Write") return true;
  if (rule_tool === "Write" && tool_name === "Edit") return true;
  if (rule_tool === "Read" && (tool_name === "Glob" || tool_name === "Grep")) return true;
  return false;
}

function BashRuleMatchesSegment_(pattern, segment) {
  const seg = String(segment ?? "").trim();
  if (!seg) return false;
  if (pattern.endsWith(":*")) {
    const prefix = pattern.slice(0, -2).trim();
    if (!prefix) return false;
    const norm = seg.replace(/\s+/g, " ");
    return norm === prefix || norm.startsWith(prefix + " ");
  }
  const re = WildcardRe_(pattern);
  return !!re && re.test(seg);
}

/**
 * 规则形如 "Bash" / "Bash(git diff:*)" / "Read(src/**)" / "mcp__standby__*"。
 * 复合 Bash 命令默认要求所有子命令都匹配（any_segment=true 时任一子命令匹配即可，供 deny 使用）。
 */
export function RuleMatches_(rule, tool_name, input, { cwd = process.cwd(), any_segment = false } = {}) {
  const raw = String(rule || "").trim();
  if (!raw) return false;
  if (raw === "*") return true;
  const m = raw.match(/^([A-Za-z0-9_:*.\-]+)(?:\((.*)\))?$/s);
  if (!m) return false;
  const rule_tool = m[1];
  const pattern = m[2];
  if (!RuleToolMatches_(rule_tool, tool_name)) return false;
  if (pattern === undefined || pattern === "") return true;
  if (tool_name === "Bash") {
    const segments = SplitBashSegments_(RuleTarget_("Bash", input));
    if (segments.length === 0) return false;
    const test = (seg) => BashRuleMatchesSegment_(pattern, seg);
    return any_segment ? segments.some(test) : segments.every(test);
  }
  const target = RuleTarget_(tool_name, input);
  const is_file_tool = READ_TOOLS.has(tool_name) || WRITE_TOOLS.has(tool_name);
  const patterns = [pattern];
  // 服务端隔离会话在 POSIX 上可能生成 "//abs/**"（RuleRootOf_ 的 "//"+绝对路径），
  // 同时尝试折叠开头重复斜杠后的写法。
  if (pattern.startsWith("//")) patterns.push(pattern.replace(/^\/+/, "/"));
  const absolute_pattern = pattern.startsWith("/") || pattern.startsWith("~") || /^[A-Za-z]:/.test(pattern);
  const candidates = PathRuleCandidates_(tool_name, input, cwd, target, { absolute_pattern: is_file_tool && absolute_pattern });
  const allow_basename = is_file_tool && !absolute_pattern && !pattern.includes("/");
  for (const pat of patterns) {
    const re = WildcardRe_(pat, is_file_tool && process.platform === "win32");
    if (!re) continue;
    for (const cand of candidates) {
      if (re.test(cand)) return true;
      if (allow_basename) {
        const base = String(cand).replace(/\\/g, "/").split("/").pop() || "";
        if (base && re.test(base)) return true;
      }
    }
  }
  return false;
}

function SummarizeInput_(name, input) {
  const s = (v) => String(v ?? "");
  if (name === "Bash") {
    const cmd = s(input?.command).replace(/\s+/g, " ").trim();
    return cmd.length > 200 ? cmd.slice(0, 197) + "…" : cmd;
  }
  if (name === "Write" || name === "Edit" || name === "Read") return s(input?.file_path ?? input?.path);
  if (name === "Glob") return s(input?.pattern);
  if (name === "Grep") return s(input?.pattern);
  if (name === "Skill") return s(input?.skill ?? input?.name);
  if (name === "StructuredOutput") return "提交结构化结果";
  try {
    const text = JSON.stringify(input ?? {});
    return text.length > 200 ? text.slice(0, 197) + "…" : text;
  } catch {
    return "";
  }
}

export class PermissionManager {
  /**
   * @param {object} opts
   * @param {string} opts.mode
   * @param {boolean} opts.allow_bypass_toggle
   * @param {string[]} opts.allow_rules
   * @param {string[]} opts.deny_rules
   * @param {string[]} opts.roots — cwd + add-dir 目录
   * @param {Function|null} opts.ask — async ({request_id, tool_name, input, summary, outside_roots, options}) => {value:"allow"|"always"|"deny"}
   */
  constructor({
    mode = "default",
    allow_bypass_toggle = false,
    allow_rules = [],
    deny_rules = [],
    roots = [],
    ask = null,
  } = {}) {
    this.mode = PERMISSION_MODES_.includes(mode) ? mode : "default";
    this.allow_bypass_toggle = allow_bypass_toggle !== false;
    this.allow_rules = Array.isArray(allow_rules) ? allow_rules.slice() : [];
    this.deny_rules = Array.isArray(deny_rules) ? deny_rules.slice() : [];
    this.roots = Array.isArray(roots) ? roots : NormalizeRoots_(process.cwd());
    this.ask = typeof ask === "function" ? ask : null;
    this.session_allow = new Set();
  }

  Mode_() { return this.mode; }
  SetMode_(mode) {
    if (!PERMISSION_MODES_.includes(mode)) throw new Error(`未知权限模式：${mode}（可用：${PERMISSION_MODES_.join(" / ")}）`);
    this.mode = mode;
    return this.mode;
  }
  /** Shift+Tab：在允许时切换 bypassPermissions ↔ acceptEdits；否则 default ↔ acceptEdits（dontAsk 不可切换）。 */
  ToggleBypass_() {
    if (this.mode === "dontAsk") return this.mode;
    if (this.allow_bypass_toggle) {
      this.mode = this.mode === "bypassPermissions" ? "acceptEdits" : "bypassPermissions";
    } else {
      this.mode = this.mode === "acceptEdits" ? "default" : "acceptEdits";
    }
    return this.mode;
  }
  StatusLabel_(mode = this.mode) {
    if (mode === "bypassPermissions") return "⏵⏵ bypass permissions on (shift+tab to cycle)";
    if (mode === "acceptEdits") return "⏵⏵ accept edits on (shift+tab to cycle)";
    if (mode === "plan") return "⏸ plan mode on (shift+tab to cycle)";
    return "";
  }

  _PathOf_(name, input, cwd) {
    const raw = name === "Read" || name === "Write" || name === "Edit"
      ? (input?.file_path ?? input?.path)
      : (input?.path ?? cwd);
    return raw;
  }

  /** 检查一次工具调用；返回 { allow, reason? }。 */
  async AuthorizeTool_(name, input, { cwd = process.cwd() } = {}) {
    const bash_command = name === "Bash" ? String(input?.command ?? "") : "";
    const bash_segments = name === "Bash" ? SplitBashSegments_(bash_command) : [];
    // deny 规则优先；Bash 复合命令只要任一子命令命中 deny 就拒绝
    const deny_hit = this.deny_rules.find((r) => RuleMatches_(r, name, input, { cwd, any_segment: true }));
    if (deny_hit) return { allow: false, reason: `权限规则禁止（deny: ${deny_hit}）` };
    if (this.mode === "bypassPermissions") return { allow: true };

    if (name === "Bash") {
      // allow 规则要求复合命令的每个子命令都命中 allow 规则或是只读命令；
      // 含重定向/命令替换的段不允许仅凭前缀 allow 规则放行。
      if (bash_segments.length > 0) {
        const every_allowed = bash_segments.every((seg) => {
          if (IsReadOnlyBashCommand_(seg)) return true;
          if (/[<>`]|\$\(/.test(seg)) return false;
          return this.allow_rules.some((r) => RuleMatches_(r, "Bash", { command: seg }, { cwd }));
        });
        if (every_allowed) return { allow: true };
      }
    } else {
      const allow_hit = this.allow_rules.find((r) => RuleMatches_(r, name, input, { cwd }));
      if (allow_hit) return { allow: true };
    }
    if (this.session_allow.has(name)) return { allow: true };

    if (name === "Skill" || name === "StructuredOutput") return { allow: true };
    if (TEAM_TOOLS.has(name)) return { allow: true };

    // 文件路径类工具的边界判定
    let outside_roots = false;
    let target_path = "";
    if (READ_TOOLS.has(name) || WRITE_TOOLS.has(name)) {
      const raw = this._PathOf_(name, input, cwd);
      if (!raw) {
        if (name === "Glob" || name === "Grep") {
          target_path = cwd;
        } else if (name === "Read" || name === "Write" || name === "Edit") {
          return { allow: false, reason: "缺少路径参数" };
        }
      } else {
        const expanded = ResolveRealPath_(ExpandPath_(raw, cwd));
        target_path = expanded;
        outside_roots = !IsWithinAnyRoot_(expanded, this.roots);
      }
    }

    if (READ_TOOLS.has(name)) {
      if (!outside_roots) return { allow: true };
      if (this.mode === "dontAsk") {
        return { allow: false, reason: `当前为 dontAsk 模式，访问工作区外路径被拒绝：${target_path}` };
      }
      return await this._Ask_({
        tool_name: name,
        input,
        summary: SummarizeInput_(name, input),
        outside_roots: true,
        reason: `访问工作区外路径：${target_path}`,
      });
    }

    if (WRITE_TOOLS.has(name)) {
      if (this.mode === "plan") return { allow: false, reason: "当前为 plan 模式，不允许修改文件" };
      if (this.mode === "acceptEdits" && !outside_roots) return { allow: true };
      if (this.mode === "dontAsk") {
        return { allow: false, reason: `当前为 dontAsk 模式，未匹配允许修改该路径的规则：${target_path}` };
      }
      return await this._Ask_({
        tool_name: name,
        input,
        summary: SummarizeInput_(name, input),
        outside_roots,
        reason: outside_roots ? `修改工作区外文件：${target_path}` : "",
      });
    }

    if (name === "Bash") {
      if (IsReadOnlyBashCommand_(bash_command)) return { allow: true };
      if (this.mode === "plan") return { allow: false, reason: "当前为 plan 模式，不允许执行写操作或未知副作用的命令" };
      if (this.mode === "dontAsk") {
        return { allow: false, reason: "当前为 dontAsk 模式，命令未匹配任何允许规则，已拒绝" };
      }
      return await this._Ask_({
        tool_name: name,
        input,
        summary: SummarizeInput_(name, input),
        outside_roots: false,
        reason: "",
      });
    }

    if (this.mode === "dontAsk") {
      return { allow: false, reason: `当前为 dontAsk 模式，${name} 未匹配允许规则，已拒绝` };
    }
    return await this._Ask_({
      tool_name: name,
      input,
      summary: SummarizeInput_(name, input),
      outside_roots,
      reason: "",
    });
  }

  async _Ask_({ tool_name, input, summary, outside_roots, reason }) {
    if (!this.ask) {
      return {
        allow: false,
        reason: "需要用户确认权限，但当前为非交互模式；请使用 --dangerously-skip-permissions 或配置 allow 规则",
      };
    }
    const request = {
      request_id: `perm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      tool_name,
      input,
      summary,
      outside_roots,
      reason,
      options: [
        { label: "允许一次", value: "allow" },
        { label: `本会话始终允许 ${tool_name}`, value: "always" },
        { label: "拒绝", value: "deny" },
      ],
    };
    let answer;
    try {
      answer = await this.ask(request);
    } catch (err) {
      return { allow: false, reason: `权限确认已取消：${err?.message || err}` };
    }
    const value = typeof answer === "string" ? answer : answer?.value;
    if (value === "allow") return { allow: true };
    if (value === "always") {
      this.session_allow.add(tool_name);
      return { allow: true };
    }
    return { allow: false, reason: "用户拒绝了该操作" };
  }
}

export const _Internal = { WildcardRe_, RuleTarget_, SummarizeInput_ };
