// sessionDae/cli/src/app/interactive.mjs
//
// 交互式会话（服务端 PTY 会话 / 终端直接运行）：
//   - 行编辑输入（光标/历史/Ctrl 键/括号粘贴）；
//   - OSC 9997/9998/9999 协议事件与状态帧；
//   - 斜杠命令（/help /clear /model /effort /thinking /permissions /skills /skill /compact /cost /status /exit）；
//   - 权限确认通过 tui_dialog 与用户交互（网页端弹窗 / 终端数字键）。

import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLI_VERSION, FormatHelp_ } from "../args.mjs";
import { CleanModelId_, NormalizePermissionMode_ } from "../config.mjs";
import { CreateProtocol_ } from "../protocol.mjs";
import { CliSessionStore } from "../session/store.mjs";
import { AgentRunner } from "../agent/loop.mjs";
import { IsAbortError_ } from "../agent/client.mjs";
import { PermissionManager, PERMISSION_MODES_ } from "../tools/permissions.mjs";
import { NormalizeRoots_ } from "../tools/paths.mjs";
import { FindSkill_, BuildSkillInvocation_ } from "../../../server/services/skills.mjs";
import { CreateInputParser_ } from "../ui/input.mjs";
import {
  CommandSuggestions_,
  GhostSuffix_,
  CompleteCommandText_,
} from "../ui/suggestions.mjs";
import { CreateMcpManager_ } from "../mcp/client.mjs";
import { PrepareTeamSession_ } from "../team/session.mjs";
import { ResolveLoopbackPort_ } from "../team/env.mjs";
import { CreateTeamClient_ } from "../team/client.mjs";
import {
  TUI_COLORS,
  GLYPHS,
  Paint_,
  Bold_,
  Dim_,
  Italic_,
  Claude_,
  ClaudeShimmer_,
  Pikachu_,
  PikachuBold_,
  PikachuSoft_,
  Permission_,
  Border_,
  Inactive_,
  Subtle_,
  Success_,
  Error_,
  Warning_,
  StripAnsi_,
  ModeFgColor_,
  PickSpinnerVerb_,
  BuildWelcomeLines_,
  Shimmer_,
  GlimmerIndex_,
} from "../ui/claude-tui.mjs";

const PROMPT_WIDTH = 2;
const EFFORT_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"];

function IsWideCodePoint_(cp) {
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd);
}

function CharWidth_(ch) {
  if (!ch) return 0;
  const cp = ch.codePointAt(0);
  if (cp === 0) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  return IsWideCodePoint_(cp) ? 2 : 1;
}

function DisplayChar_(ch) {
  return ch === "\n" ? "⏎" : ch === "\t" ? " " : ch;
}

function VisualWidth_(str) {
  let w = 0;
  for (const ch of Array.from(String(str || ""))) w += CharWidth_(ch);
  return w;
}

function StyleText_(text, dim = false) {
  return dim ? Dim_(text) : String(text);
}

function TruncateOneLine_(text, max = 140) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function TruncateByWidth_(text, max_width) {
  const s = String(text ?? "");
  if (max_width <= 0) return "";
  let w = 0;
  let out = "";
  for (const ch of Array.from(s)) {
    const cw = CharWidth_(ch);
    if (w + cw > max_width - 1) return out + "…";
    out += ch;
    w += cw;
  }
  return out;
}

/** 按显示宽度截取前缀（不加省略号），用于 ghost 文本与候选描述。 */
function SliceByWidth_(text, max_width) {
  const s = String(text ?? "");
  if (max_width <= 0) return "";
  let w = 0;
  let out = "";
  for (const ch of Array.from(s)) {
    const cw = CharWidth_(ch);
    if (w + cw > max_width) break;
    out += ch;
    w += cw;
  }
  return out;
}

/** 按显示宽度折行（保留原文换行）。 */
function WrapPlain_(text, max_width) {
  const width = Math.max(4, max_width);
  const out = [];
  for (const part of String(text ?? "").split(/\r?\n/)) {
    if (part === "") { out.push(""); continue; }
    let cur = "";
    let w = 0;
    for (const ch of Array.from(part)) {
      const cw = CharWidth_(ch);
      if (w + cw > width && cur) {
        out.push(cur);
        cur = "";
        w = 0;
      }
      cur += ch;
      w += cw;
    }
    out.push(cur);
  }
  return out.length > 0 ? out : [""];
}

/** 计算编辑器多行折行布局与光标所在的 (row, col)；col 含 "❯ " 前缀宽度 2。 */
function LayoutInput_(chars, cursor, max_width) {
  const width = Math.max(4, max_width);
  const rows = [];
  let cur = [];
  let start = 0;
  let w = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === "\n") {
      rows.push({ start, chars: cur });
      cur = [];
      start = i + 1;
      w = 0;
      continue;
    }
    const disp = DisplayChar_(ch);
    const cw = CharWidth_(disp);
    if (w + cw > width && cur.length > 0) {
      rows.push({ start, chars: cur });
      cur = [];
      start = i;
      w = 0;
    }
    cur.push(ch);
    w += cw;
  }
  rows.push({ start, chars: cur });
  let cursor_row = rows.length - 1;
  let cursor_col = 2;
  for (let r = 0; r < rows.length; r++) {
    const end = rows[r].start + rows[r].chars.length;
    if (cursor <= end) {
      cursor_row = r;
      const before = rows[r].chars.slice(0, Math.max(0, cursor - rows[r].start)).map(DisplayChar_).join("");
      cursor_col = 2 + VisualWidth_(before);
      break;
    }
  }
  return {
    rows: rows.map((r) => r.chars.map(DisplayChar_).join("")),
    cursorRow: cursor_row,
    cursorCol: cursor_col,
  };
}

function FormatToolArgs_(name, input) {
  if (name === "Bash") return TruncateOneLine_(input?.command, 100);
  if (name === "Read" || name === "Write" || name === "Edit") return String(input?.file_path || input?.path || "");
  if (name === "Glob") return String(input?.pattern || "");
  if (name === "Grep") return TruncateOneLine_(input?.pattern, 80);
  if (name === "Skill") return String(input?.skill || input?.name || "");
  return TruncateOneLine_(JSON.stringify(input ?? {}), 80);
}

function FormatToolSummary_(name, input) {
  const args = FormatToolArgs_(name, input);
  return args ? `${name}(${args})` : name;
}

const TEAMMATE_MESSAGE_TAG = "<teammate-message";

/**
 * 判断一段文本是否是队友消息（服务端以 <teammate-message ...> 标签开头注入）。
 * 粘贴帧被拆分时，首个非空白片段可能是标签前缀（如 "<teammate-mes"）。
 */
export function LooksLikeTeammateMessageText_(text) {
  const trimmed = String(text ?? "").trimStart();
  if (!trimmed) return false;
  if (trimmed.includes(TEAMMATE_MESSAGE_TAG)) return true;
  return trimmed.startsWith("<") && TEAMMATE_MESSAGE_TAG.startsWith(trimmed);
}

const MAX_TEAM_SLASH_PROMPT_BYTES = 8 * 1024;

/**
 * 运行交互式 CLI。返回 Promise，在退出时 resolve。
 */
export async function RunInteractive_(config, args = {}) {
  const write = typeof args.write === "function" ? args.write : (s) => process.stdout.write(s);
  const stdin = args.stdin || process.stdin;
  const stderr = args.stderr || process.stderr;
  const cli_env = args.env || process.env;

  // ---------- 会话加载 / 新建 ----------
  const store = new CliSessionStore({
    sessions_dir: config.sessions_dir,
    persistence: !config.no_session_persistence,
  });
  let session_info;
  let resume_missing_note = "";
  if (config.resume_arg) {
    try {
      session_info = store.Resume(config.resume_arg);
    } catch (err) {
      if (/^会话不存在/.test(String(err?.message || ""))) {
        // 旧会话（例如从 mock-cli / 其他 CLI 切换过来）没有自有 CLI 的会话记录：
        // 按同一个 web 会话 id 新建空会话，避免服务端重拉会话失败。
        session_info = store.Create({
          id: config.resume_arg,
          cwd: config.cwd,
          model: config.model,
          effort: config.effort,
          thinking: config.thinking,
          permission_mode: config.permission_mode,
        });
        resume_missing_note = `未找到会话记录 ${config.resume_arg}，已按同一会话 id 开始新会话`;
      } else {
        throw err;
      }
    }
  } else if (config.continue_session) {
    const cont = store.Continue(config.cwd);
    session_info = cont || store.Create({
      id: config.session_id_arg || "",
      cwd: config.cwd,
      model: config.model,
      effort: config.effort,
      thinking: config.thinking,
      permission_mode: config.permission_mode,
    });
  } else {
    session_info = store.Create({
      id: config.session_id_arg || "",
      cwd: config.cwd,
      model: config.model,
      effort: config.effort,
      thinking: config.thinking,
      permission_mode: config.permission_mode,
    });
  }

  // 恢复会话且未显式指定时，沿用会话记录里的模型/effort/thinking/权限模式
  if (session_info.resumed) {
    const meta = store.GetMeta() || {};
    const explicit_effort = !!String(args.effort || "").trim();
    if (!String(args.model || "").trim() && meta.model) {
      config.model = meta.model;
      config.api_model = CleanModelId_(meta.model);
    }
    if (!explicit_effort && meta.effort) config.effort = meta.effort;
    if (!String(args.thinking || "").trim() && meta.thinking) config.thinking = meta.thinking;
    if (!String(args.permission_mode || "").trim() && !args.bypass && meta.permission_mode) {
      config.permission_mode = NormalizePermissionMode_(meta.permission_mode, config.permission_mode);
    }
  }
  store.UpdateMeta({
    model: config.model,
    effort: config.effort,
    thinking: config.thinking,
    permission_mode: config.permission_mode,
  });

  const session_id = store.GetId();
  const protocol = CreateProtocol_({ write });

  // ---------- 输出状态（Claude Code 风格 live 区域） ----------
  let at_line_start = true;
  let live_enabled = false;
  let live_active = false;
  let live_rows = 0;
  let live_cursor_row = 0;
  let live_cursor_col = 0;
  let live_frame_lines = [];
  let cursor_hidden = false;
  let banner_header_lines = [];
  let spinner_timer = null;
  let spinner_frame = 0;
  let spinner_verb = PickSpinnerVerb_(Date.now());
  let turn_started_at = 0;
  let running_phase = "thinking";
  let running_tool_name = "";
  let stream_active = false;
  let stream_needs_indent = false;
  // 最近一次写入终端的内容块类型：""（初始/屏顶）| "assistant" | "user" | "system" | "other"
  let last_block_kind_ = "";

  function TerminalWidth_() {
    const cols = Number(process.stdout?.columns);
    const base = Number.isFinite(cols) && cols >= 20 ? cols : 80;
    return Math.max(24, Math.min(base - 1, 120));
  }
  function RawWrite_(s) {
    if (s) write(s);
  }
  function SetCursorHidden_(hidden) {
    if (cursor_hidden === hidden) return;
    cursor_hidden = hidden;
    RawWrite_(hidden ? "\x1b[?25l" : "\x1b[?25h");
  }
  function ClearLive_() {
    if (!live_active) return;
    let seq = "\r";
    if (live_cursor_row > 0) seq += `\x1b[${live_cursor_row}A`;
    seq += "\x1b[J";
    RawWrite_(seq);
    live_active = false;
    live_rows = 0;
    live_cursor_row = 0;
    live_cursor_col = 0;
    live_frame_lines = [];
    at_line_start = true;
  }
  function StopSpinner_() {
    if (spinner_timer) {
      clearInterval(spinner_timer);
      spinner_timer = null;
    }
  }

  // ---------- 权限 ----------
  const roots = NormalizeRoots_(config.cwd, config.add_dirs);
  const permission = new PermissionManager({
    mode: config.permission_mode,
    allow_bypass_toggle: config.allow_bypass_toggle,
    allow_rules: config.permission_allow,
    deny_rules: config.permission_deny,
    roots,
    ask: (request) => AskDialog_(request),
  });

  // ---------- MCP / Agent ----------
  let mcp = null;
  let mcp_error = "";
  try {
    mcp = await CreateMcpManager_({ config, logger: null });
  } catch (err) {
    mcp_error = err?.message || String(err);
  }
  const mcp_warnings = mcp?.Warnings_?.() || [];
  // 团队会话：准备团队上下文（失败降级为普通会话并告警），随后构造带团队工具/提示的 runner
  const team_session = await PrepareTeamSession_(config, {
    stderr,
    local_token: typeof cli_env.SESSIONDAE_LOCAL_TOKEN === "string" ? cli_env.SESSIONDAE_LOCAL_TOKEN : "",
  });
  const team_runtime = team_session?.runtime || null;
  const runner = new AgentRunner({ config, session: store, permission, mcp });
  const loaded_count = runner.LoadFromSession_();

  // ---------- 编辑器 / 输入状态 ----------
  let line_chars = [];
  let cursor = 0;
  const history = [];
  let history_index = -1;
  let draft_before_history = "";
  let running = false;
  let turn_abort = null;
  let active_dialog = null;
  let running_command_buffer = "";
  let pending_user_messages = []; // 运行中提交的整行输入 / 对话框期间到达的队友消息（FIFO）
  let dialog_teammate_buffer = ""; // 权限对话框打开期间缓冲的 <teammate-message> 文本
  let team_dispose_promise = null;
  let pending_compact = false;
  let exited = false;
  let current_round = null; // { message_id, text, thinking, completed:boolean }
  let error_idle_timer = null;
  let dialog_prompt_needed = false;
  let suggestion_index = 0;
  let suggestions_dismissed_for = null;

  // ---------- 斜杠命令补全（参考 Claude Code Autocomplete 上下文） ----------
  function InputText_() {
    return line_chars.join("");
  }
  /** 空闲状态下由当前输入实时推导候选与 ghost（不缓存候选数组，避免与输入不同步）。 */
  function CurrentSuggestions_() {
    const text = InputText_();
    if (!text.startsWith("/")) return { items: [], query: "", ghost: "" };
    if (suggestions_dismissed_for === text) return { items: [], query: "", ghost: "" };
    const items = CommandSuggestions_(text);
    if (items.length === 0) return { items: [], query: "", ghost: "" };
    if (suggestion_index < 0 || suggestion_index >= items.length) suggestion_index = 0;
    const query = text.slice(1).toLowerCase();
    let ghost = "";
    // ghost 仅在该输入统一行且光标位于行尾时显示
    if (query && cursor === line_chars.length && !text.includes("\n")) {
      ghost = GhostSuffix_(items, query);
    }
    return { items, query, ghost };
  }
  /** 输入内容发生变化时调用：清除 Esc 关闭记忆并重置选中下标。 */
  function TouchInput_() {
    suggestions_dismissed_for = null;
    suggestion_index = 0;
  }
  function AcceptSuggestion_(item) {
    if (!item) return;
    line_chars = Array.from(CompleteCommandText_(item.name));
    cursor = line_chars.length;
    suggestions_dismissed_for = null;
    suggestion_index = 0;
    RenderInput_();
  }
  /** 历史回显时暂时抑制候选（对齐 Claude 的 suppressSuggestions）。 */
  function SuppressSuggestionsForCurrentInput_() {
    suggestions_dismissed_for = InputText_();
    suggestion_index = 0;
  }

  function LiveDraw_(lines, cursor_row, cursor_col, { hide_cursor = false, force_footer = false, force_full = false } = {}) {
    const last = lines.length - 1;
    const row = Math.max(0, Math.min(last, cursor_row));
    const col = Math.max(0, Number(cursor_col) || 0);
    if (force_full || !live_active || live_rows !== lines.length) {
      // 首次绘制或行数变化（打开/关闭对话框、输入折行等）才整帧重绘
      ClearLive_();
      RawWrite_(lines.join("\r\n"));
      if (row < last) RawWrite_(`\x1b[${last - row}A`);
      RawWrite_("\r");
      if (col > 0) RawWrite_(`\x1b[${col}C`);
      live_active = true;
      live_rows = lines.length;
      live_cursor_row = row;
      live_cursor_col = col;
      live_frame_lines = lines.slice();
      at_line_start = true;
    } else {
      // 增量渲染：只改写变化的行，不整帧清屏；避免 spinner 动画和输入时光标/边框闪烁
      let cur_row = live_cursor_row;
      let changed = false;
      for (let i = 0; i < lines.length; i++) {
        const force = force_footer && i === last;
        if (!force && lines[i] === live_frame_lines[i]) continue;
        changed = true;
        let seq = "\r";
        const delta = i - cur_row;
        if (delta > 0) seq += `\x1b[${delta}B`;
        else if (delta < 0) seq += `\x1b[${-delta}A`;
        seq += lines[i] + "\x1b[K";
        RawWrite_(seq);
        cur_row = i;
      }
      if (!changed && row === live_cursor_row && col === live_cursor_col) {
        if (hide_cursor) SetCursorHidden_(true); else SetCursorHidden_(false);
        return;
      }
      let move = "\r";
      const back = row - cur_row;
      if (back > 0) move += `\x1b[${back}B`;
      else if (back < 0) move += `\x1b[${-back}A`;
      if (col > 0) move += `\x1b[${col}C`;
      RawWrite_(move);
      live_cursor_row = row;
      live_cursor_col = col;
      live_frame_lines = lines.slice();
    }
    if (hide_cursor) SetCursorHidden_(true);
    else SetCursorHidden_(false);
  }

  function BuildModeFooter_() {
    const mode = permission.Mode_();
    const label = permission.StatusLabel_(mode);
    const mode_part = label ? Paint_(label, ModeFgColor_(mode)) : "";
    const hint = running ? "esc to interrupt" : "? for shortcuts";
    return [mode_part, Dim_(hint)].filter(Boolean).join(Dim_(" · "));
  }

  function BuildSpinnerLine_() {
    // Claude Code 式淡黄色渐变 shimmer：高光带 50ms 步进扫过状态文本；无前置旋转符号/图标。
    const label = running_tool_name ? `正在执行 ${running_tool_name}…` : "思考中…";
    const elapsed_ms = turn_started_at > 0 ? Math.max(0, Date.now() - turn_started_at) : 0;
    const glimmer = GlimmerIndex_(Array.from(label).length, elapsed_ms);
    const elapsed = Math.floor(elapsed_ms / 1000);
    const timer = elapsed >= 3 ? Dim_(` · ${elapsed}s`) : "";
    return ` ${Shimmer_(label, glimmer)}${timer}`;
  }

  function BuildDialogLines_(dialog, width = TerminalWidth_()) {
    const box_w = Math.max(36, Math.min(width, 88));
    const inner = box_w - 4;
    const border = (s) => Permission_(s);
    const lines = [];
    lines.push(border("╭" + "─".repeat(box_w - 2) + "╮"));
    const pushContent = (styled) => {
      const w = VisualWidth_(StripAnsi_(styled));
      const pad = Math.max(0, inner - w);
      lines.push(border("│ ") + styled + " ".repeat(pad) + border(" │"));
    };
    pushContent(Paint_(Bold_(dialog.title || "需要权限确认"), TUI_COLORS.permission));
    pushContent("");
    for (const raw of String(dialog.body || "").split(/\r?\n/)) {
      if (raw === "") { pushContent(""); continue; }
      for (const wrapped of WrapPlain_(raw, inner)) pushContent(Inactive_(wrapped));
    }
    pushContent("");
    pushContent(Dim_("Do you want to proceed?"));
    dialog.options.forEach((opt, i) => {
      const focused = i === dialog.focus;
      const prefix = `${i + 1}. ${opt.label}`;
      if (focused) {
        const text = TruncateByWidth_(prefix, inner - 2);
        pushContent(Permission_(`${GLYPHS.pointer} `) + Bold_(text));
      } else {
        pushContent(Dim_(TruncateByWidth_(`  ${prefix}`, inner)));
      }
    });
    lines.push(border("╰" + "─".repeat(box_w - 2) + "╯"));
    lines.push("  " + Dim_("Esc 取消 · Enter 确认 · ↑/↓ 选择 · 数字键直选"));
    return lines;
  }

  const MAX_VISIBLE_SUGGESTIONS = 6;

  /** 输入框下方的斜杠命令候选列表（最多 6 条滚动窗口，选中行带 ❯ 指针与浅黄高亮）。 */
  function BuildSuggestionLines_(items, selected, width = TerminalWidth_()) {
    const total = items.length;
    if (total === 0) return [];
    const max_items = MAX_VISIBLE_SUGGESTIONS;
    let start = 0;
    if (total > max_items) {
      start = Math.max(0, Math.min(selected - Math.floor(max_items / 2), total - max_items));
    }
    const visible = items.slice(start, start + max_items);
    const label_of = (it) => `/${it.name}${it.args ? ` ${it.args}` : ""}`;
    const label_w = Math.min(
      Math.max(...visible.map((it) => VisualWidth_(label_of(it)))),
      Math.max(8, width - 16),
    );
    const indent = "  ";
    const desc_gap = 1;
    const desc_w = Math.max(0, width - indent.length - label_w - desc_gap);
    const out = [];
    if (start > 0) out.push(indent + Dim_(`↑ 还有 ${start} 项`));
    visible.forEach((it, i) => {
      const idx = start + i;
      const is_sel = idx === selected;
      const label = SliceByWidth_(label_of(it), label_w);
      const pad = " ".repeat(Math.max(1, label_w - VisualWidth_(label)));
      const desc = SliceByWidth_(it.description, desc_w);
      if (is_sel) {
        out.push(
          Pikachu_(`${GLYPHS.pointer} `) +
          PikachuBold_(label) +
          pad + " " + PikachuSoft_(desc)
        );
      } else {
        out.push(
          "  " +
          Inactive_(label) +
          pad + " " + Subtle_(desc)
        );
      }
    });
    const below = total - (start + visible.length);
    if (below > 0) out.push(indent + Dim_(`↓ 还有 ${below} 项`));
    out.push(indent + Dim_("Tab 补全 · ↑/↓ 选择 · Enter 运行 · Esc 关闭"));
    return out;
  }

  function RenderLive_({ force_footer = false, full_redraw = false } = {}) {
    if (!live_enabled || exited) return;
    const width = TerminalWidth_();
    const footer = "  " + BuildModeFooter_();
    if (active_dialog) {
      const lines = BuildDialogLines_(active_dialog, width);
      lines.push(footer);
      LiveDraw_(lines, lines.length - 1, 0, { hide_cursor: true, force_footer, force_full: full_redraw });
      return;
    }
    if (running) {
      // 运行中不渲染输入框，只保留 Claude 风格 spinner 行（以及运行中输入的指令行）与底部状态栏；
      // 这样流式输出/等待响应时不会出现整块输入框反复擦除重绘的闪烁。
      const lines = [BuildSpinnerLine_()];
      if (running_command_buffer) {
        const chars = Array.from(running_command_buffer);
        const layout = LayoutInput_(chars, chars.length, width - 2);
        layout.rows.forEach((row, i) => {
          lines.push((i === 0 ? Dim_(`${GLYPHS.pointer} `) : "  ") + row);
        });
      }
      lines.push(footer);
      LiveDraw_(lines, 0, 0, { hide_cursor: true, force_footer, force_full: full_redraw });
      return;
    }
    const suggestions_info = CurrentSuggestions_();
    const lines = [];
    const border = Border_("─".repeat(width));
    lines.push(border);
    const input_start = lines.length;
    let input_cursor_row = 0;
    let input_cursor_col = 2;
    if (line_chars.length === 0) {
      lines.push(`${GLYPHS.pointer} ` + Dim_(Italic_("输入消息，或输入 / 查看命令")));
    } else {
      const layout = LayoutInput_(line_chars, cursor, width - 2);
      let ghost = suggestions_info.ghost;
      if (ghost) {
        const last_row = layout.rows.length - 1;
        const row_text = layout.rows[last_row] || "";
        const avail = Math.max(0, (width - 2) - VisualWidth_(row_text));
        ghost = SliceByWidth_(ghost, avail);
        if (ghost) layout.rows[last_row] = row_text + Dim_(ghost);
      }
      layout.rows.forEach((row, i) => {
        lines.push((i === 0 ? `${GLYPHS.pointer} ` : "  ") + row);
      });
      input_cursor_row = layout.cursorRow;
      input_cursor_col = layout.cursorCol;
    }
    lines.push(border);
    if (suggestions_info.items.length > 0) {
      const selected = Math.min(suggestion_index, suggestions_info.items.length - 1);
      for (const line of BuildSuggestionLines_(suggestions_info.items, selected, width)) lines.push(line);
    }
    lines.push(footer);
    LiveDraw_(lines, input_start + input_cursor_row, input_cursor_col, { hide_cursor: false, force_footer, force_full: full_redraw });
  }

  function RenderInput_() {
    if (exited) return;
    RenderLive_();
  }
  function PrintLine_(text = "") {
    EndStreamingText_();
    ClearLive_();
    if (!at_line_start) RawWrite_("\r\n");
    RawWrite_(String(text) + "\r\n");
    at_line_start = true;
    last_block_kind_ = "other";
    if (live_enabled && !exited) RenderLive_();
  }
  /**
   * 系统输出块（斜杠命令结果等）：与模型回答/用户消息块空行分隔，首行 `⎿` 分支符 + 灰色样式，
   * 多行按 5 列缩进对齐；连续系统块之间不额外插入空行。
   */
  function PrintSystemBlock_(lines = []) {
    const rows = [];
    for (const entry of lines || []) {
      for (const row of String(entry ?? "").split(/\r?\n/)) rows.push(row);
    }
    while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
    if (rows.length === 0) return;
    EndStreamingText_();
    ClearLive_();
    if (!at_line_start) { RawWrite_("\r\n"); at_line_start = true; }
    if (last_block_kind_ !== "" && last_block_kind_ !== "system") RawWrite_("\r\n");
    let first = true;
    for (const row of rows) {
      if (row === "") { RawWrite_("\r\n"); continue; }
      if (first) {
        RawWrite_(Dim_(`  ${GLYPHS.branch}  `) + Inactive_(row) + "\r\n");
        first = false;
      } else {
        RawWrite_("     " + Inactive_(row) + "\r\n");
      }
    }
    at_line_start = true;
    last_block_kind_ = "system";
    if (live_enabled && !exited) RenderLive_();
  }
  function PrintNotice_(text, { dim = true } = {}) {
    PrintLine_(dim ? Dim_(String(text)) : String(text));
  }
  function Prompt_() {
    if (exited) return;
    live_enabled = true;
    RenderLive_();
  }
  function ResetInput_() {
    line_chars = [];
    cursor = 0;
    history_index = -1;
    draft_before_history = "";
    TouchInput_();
  }

  function BeginStreamingText_() {
    if (stream_active) return;
    ClearLive_();
    if (!at_line_start) { RawWrite_("\r\n"); at_line_start = true; }
    if (last_block_kind_ === "system" || last_block_kind_ === "other") RawWrite_("\r\n");
    RawWrite_(`${GLYPHS.bullet} `);
    stream_active = true;
    stream_needs_indent = false;
    at_line_start = false;
    last_block_kind_ = "assistant";
  }
  function WriteStreamDelta_(delta) {
    if (!stream_active) BeginStreamingText_();
    const s = String(delta ?? "");
    let out = "";
    for (const ch of s) {
      if (ch === "\r") continue;
      if (ch === "\n") {
        out += "\r\n";
        stream_needs_indent = true;
        continue;
      }
      if (stream_needs_indent) { out += "  "; stream_needs_indent = false; }
      out += ch;
    }
    if (out) {
      RawWrite_(out);
      at_line_start = out.endsWith("\n");
    }
  }
  function EndStreamingText_() {
    if (!stream_active) return;
    stream_active = false;
    stream_needs_indent = false;
    if (!at_line_start) {
      RawWrite_("\r\n");
      at_line_start = true;
    }
  }

  function WriteUserMessage_(text) {
    EndStreamingText_();
    ClearLive_();
    if (!at_line_start) { RawWrite_("\r\n"); at_line_start = true; }
    if (last_block_kind_ === "system" || last_block_kind_ === "other") RawWrite_("\r\n");
    const width = TerminalWidth_();
    const border = Border_("─".repeat(width));
    // 用户输入独立成块：上下横线包围，和上方历史、下方助手回复分开（类似 Claude Code 输入框）
    RawWrite_(border + "\r\n");
    const content_width = Math.max(10, width - 2);
    const rows = WrapPlain_(String(text ?? ""), content_width);
    rows.forEach((row, i) => {
      RawWrite_((i === 0 ? `${GLYPHS.pointer} ` : "  ") + row + "\r\n");
    });
    RawWrite_(border + "\r\n");
    RawWrite_("\r\n");
    at_line_start = true;
    last_block_kind_ = "user";
  }

  function WriteToolCallLine_(name, input) {
    EndStreamingText_();
    ClearLive_();
    if (!at_line_start) { RawWrite_("\r\n"); at_line_start = true; }
    const width = TerminalWidth_();
    const args = TruncateByWidth_(FormatToolArgs_(name, input), Math.max(10, width - 4 - VisualWidth_(name)));
    RawWrite_(`${GLYPHS.bullet} ${Bold_(name)}${args ? `(${args})` : ""}\r\n`);
    at_line_start = true;
    last_block_kind_ = "assistant";
  }

  function WriteToolResultLine_(name, result, is_error) {
    EndStreamingText_();
    ClearLive_();
    if (!at_line_start) { RawWrite_("\r\n"); at_line_start = true; }
    const width = TerminalWidth_();
    const flat = TruncateOneLine_(result, 10000);
    let summary = TruncateByWidth_(flat, Math.max(10, width - 7));
    if (!summary) summary = is_error ? "error" : "(no output)";
    RawWrite_(Dim_(`  ${GLYPHS.branch}  `) + (is_error ? Error_(summary) : Dim_(summary)) + "\r\n");
    at_line_start = true;
    last_block_kind_ = "assistant";
  }

  function StartSpinner_() {
    StopSpinner_();
    spinner_frame = 0;
    turn_started_at = Date.now();
    running_phase = "thinking";
    running_tool_name = "";
    // 50ms 一帧驱动「思考中…」shimmer 高光带（对齐 Claude Code requesting 模式）；内容不变时 diff 渲染不产生输出
    spinner_timer = setInterval(() => {
      if (exited || !running || stream_active) return;
      try { RenderLive_(); } catch { /* ignore */ }
    }, 50);
    spinner_timer.unref?.();
  }

  // ---------- 权限状态（服务端 DetectBypass_ 依赖底部状态栏文本） ----------
  function PrintPermissionStatus_(mode, { quiet = false } = {}) {
    // 模式文本由 live 区域底部 footer 渲染（与 Claude Code 一致：⏵⏵ bypass permissions on ...）；
    // 这里整帧重绘一次：换行会把旧模式文本从服务端 PTY 解析器尾部截断，避免旧 bypass 文本残留；
    // 非 bypass 模式需要连续两帧，45ms 后补一帧让服务端 DetectBypass_ 确认切换。
    RenderLive_({ full_redraw: true });
    if (mode !== "bypassPermissions") {
      const timer = setTimeout(() => {
        try { if (!exited) RenderLive_({ full_redraw: true }); } catch { /* ignore */ }
      }, 45);
      timer.unref?.();
    }
  }

  // ---------- 对话框（权限确认） ----------
  function RenderDialog_(dialog) {
    RenderLive_();
  }
  function CloseDialog_(dialog, value) {
    if (!dialog || dialog.closed) return;
    dialog.closed = true;
    if (dialog_teammate_buffer) {
      // 对话框关闭时仍残留缓冲的队友消息（尚未收到提交回车）：放入队列，待回合结束后处理
      pending_user_messages.push(dialog_teammate_buffer);
      dialog_teammate_buffer = "";
    }
    try {
      protocol.EmitEvent_({
        type: "tui_dialog",
        content: {
          status: "closed",
          request_id: dialog.request_id,
          kind: "question",
          title: dialog.title,
          options: dialog.options,
        },
      });
    } catch { /* ignore */ }
    active_dialog = null;
    SetCursorHidden_(false);
    if (value) {
      const chosen = dialog.options.find((o) => o.value === value);
      PrintLine_(Dim_(`  ${GLYPHS.branch}  已选择：${chosen?.label || value}`));
    } else {
      RenderLive_();
    }
    dialog.resolve({ value: value || "deny" });
  }
  function AskDialog_(request) {
    return new Promise((resolve) => {
      dialog_teammate_buffer = "";
      const dialog = {
        request_id: request.request_id,
        title: "需要权限确认",
        body: [
          request.reason || `是否允许执行 ${request.tool_name}？`,
          request.summary ? `操作：${request.summary}` : "",
        ].filter(Boolean).join("\n"),
        options: request.options.map((o) => ({ label: o.label, value: o.value })),
        focus: 0,
        resolve,
        closed: false,
      };
      active_dialog = dialog;
      try {
        protocol.EmitEvent_({
          type: "tui_dialog",
          content: {
            status: "open",
            request_id: dialog.request_id,
            kind: "question",
            title: dialog.title,
            body: dialog.body,
            options: dialog.options,
            multi_select: false,
            question_index: 0,
          },
        });
      } catch { /* ignore */ }
      RenderLive_();
      SetCursorHidden_(true);
    });
  }
  function HandleDialogEvent_(ev) {
    const dialog = active_dialog;
    if (!dialog) return;
    if (ev.type === "up") {
      dialog.focus = (dialog.focus - 1 + dialog.options.length) % dialog.options.length;
      RenderDialog_(dialog);
      return;
    }
    if (ev.type === "down") {
      dialog.focus = (dialog.focus + 1) % dialog.options.length;
      RenderDialog_(dialog);
      return;
    }
    if (ev.type === "submit") {
      if (dialog_teammate_buffer) {
        // 队友消息自带的回车：只把缓冲消息放入队列，不确认也不取消当前对话框
        pending_user_messages.push(dialog_teammate_buffer);
        dialog_teammate_buffer = "";
        return;
      }
      CloseDialog_(dialog, dialog.options[dialog.focus]?.value || "deny");
      return;
    }
    if (ev.type === "escape" || ev.type === "ctrl-c") { CloseDialog_(dialog, "deny"); return; }
    if (ev.type === "text") {
      const text = String(ev.text || "");
      if (dialog_teammate_buffer || LooksLikeTeammateMessageText_(text)) {
        // 对话框期间到达的队友消息：整段缓冲，不扫描数字键（避免误选选项）
        dialog_teammate_buffer += text;
        return;
      }
      for (const ch of text) {
        if (ch >= "1" && ch <= "9") {
          const idx = Number(ch) - 1;
          if (idx >= 0 && idx < dialog.options.length) {
            CloseDialog_(dialog, dialog.options[idx].value);
            return;
          }
        }
      }
    }
  }

  // ---------- 斜杠命令 ----------
  function PrintHelp_(emit) {
    emit(FormatHelp_());
    emit("");
    const tool_names = runner.tool_defs.map((t) => t.name).join("、");
    emit(`当前工具：${tool_names}`);
    if (config.skills.length > 0) {
      emit(`已安装技能（${config.skills.length}）：${config.skills.map((s) => s.name).join("、")}`);
    } else {
      emit("已安装技能：无（把技能文件夹放到 ~/.sessionDae/skills/<name>/SKILL.md 后新建会话）");
    }
  }

  // 团队斜杠命令：/<团队名> <prompt> → 查找同名 active 团队并向 lead 排任务（tasks-loopback）
  async function TryRouteTeamSlashCommand_(cmd, rest, emit) {
    const team_name = String(cmd || "").replace(/^\//, "");
    if (!team_name) return false;
    const port = ResolveLoopbackPort_(cli_env);
    if (!port) return false;
    const client = CreateTeamClient_({
      web_port: port,
      local_token: typeof cli_env.SESSIONDAE_LOCAL_TOKEN === "string" ? cli_env.SESSIONDAE_LOCAL_TOKEN : "",
    });
    let teams;
    try {
      teams = await client.ListTeams();
    } catch (err) {
      emit(`无法查询团队列表：${err?.message || err}`);
      return true;
    }
    const team = (Array.isArray(teams) ? teams : []).find(
      (t) => t && t.status === "active" && String(t.name || "") === team_name,
    );
    if (!team) return false;
    if (!rest) {
      emit(`用法：/${team.name} <prompt>`);
      emit(`向团队「${team.name}」提交任务；prompt 不能为空，最多 8 KiB。`);
      return true;
    }
    if (Buffer.byteLength(rest, "utf8") > MAX_TEAM_SLASH_PROMPT_BYTES) {
      emit(`prompt 过长（最多 8 KiB），未提交到团队「${team.name}」。`);
      return true;
    }
    try {
      const res = await client.SubmitSlashTask(team.id || team.team_id, rest);
      emit(`已向团队「${team.name}」提交任务：${res?.task_id || "(未知 id)"}`);
    } catch (err) {
      emit(`向团队「${team.name}」提交任务失败：${err?.message || err}`);
    }
    return true;
  }

  async function HandleSlashCommand_(text) {
    const raw = String(text || "").trim();
    const [cmd, ...rest_parts] = raw.split(/\s+/);
    const rest = raw.slice(cmd.length).trim();
    // 斜杠命令输出统一收集后一次性作为系统输出块渲染（与模型回答/用户消息空行分隔）
    const out = [];
    const emit = (line) => out.push(String(line ?? ""));
    try {
      switch (cmd) {
        case "/help": {
          PrintHelp_(emit);
          return true;
        }
        case "/clear": {
          runner.ClearHistory_();
          ClearLive_();
          RawWrite_("\x1b[2J\x1b[H");
          at_line_start = true;
          for (const line of banner_header_lines) RawWrite_(line + "\r\n");
          if (banner_header_lines.length > 0) RawWrite_("\r\n");
          last_block_kind_ = ""; // banner 视为屏幕顶部头部
          emit("已清空对话历史。");
          protocol.EmitContext_(runner.GetOscUsage_());
          protocol.EmitStatus_("idle");
          return true;
        }
        case "/model": {
          if (!rest) {
            emit(`当前模型：${runner.Model_()}（API 模型 id：${config.api_model}）`);
            emit("用法：/model <模型 id>");
            return true;
          }
          const next = runner.SetModel_(rest);
          emit(`已切换模型为 ${next}（API：${config.api_model}）；下一次请求生效。`);
          return true;
        }
        case "/effort": {
          if (!rest) {
            emit(`当前 effort：${runner.Effort_()}（可选：${EFFORT_LEVELS.join(" / ")}）`);
            return true;
          }
          const level = rest.toLowerCase().split(/\s+/)[0];
          if (!EFFORT_LEVELS.includes(level)) {
            emit(`无效的 effort：${level}（可选：${EFFORT_LEVELS.join(" / ")}）`);
            return true;
          }
          runner.SetEffort_(level);
          protocol.EmitParamChange_({ thinking_effort: level });
          emit(`已切换 effort 为 ${level}。`);
          return true;
        }
        case "/thinking": {
          if (!rest) {
            emit(`当前 thinking：${runner.Thinking_()}（可选：enabled / disabled）`);
            return true;
          }
          const v = rest.toLowerCase().split(/\s+/)[0];
          const normalized = ["on", "enabled", "true", "1"].includes(v) ? "enabled"
            : ["off", "disabled", "false", "0"].includes(v) ? "disabled" : "";
          if (!normalized) {
            emit("用法：/thinking <on|off>");
            return true;
          }
          runner.SetThinking_(normalized);
          emit(`已切换 thinking 为 ${normalized}。`);
          return true;
        }
        case "/permissions": {
          if (!rest) {
            emit(`当前权限模式：${permission.Mode_()}（可选：${PERMISSION_MODES_.join(" / ")}）`);
            return true;
          }
          const v = rest.toLowerCase().split(/\s+/)[0];
          const mode = ["default", "acceptedits", "accept-edits", "plan", "bypasspermissions", "bypass-permissions", "bypass"].includes(v)
            ? NormalizePermissionMode_(v, "")
            : "";
          if (!mode) {
            emit(`无效的权限模式（可选：${PERMISSION_MODES_.join(" / ")}）`);
            return true;
          }
          permission.SetMode_(mode);
          runner._PersistMeta_();
          if (permission.StatusLabel_(mode)) PrintPermissionStatus_(mode, { quiet: true });
          emit(`权限模式已切换为 ${mode}。`);
          return true;
        }
        case "/skills": {
          if (config.skills.length === 0) {
            emit("当前没有安装技能。把技能文件夹（含 SKILL.md）放到 ~/.sessionDae/skills/ 后新建会话即可使用。");
            return true;
          }
          emit(`已安装技能（${config.skills.length}）：`);
          for (const s of config.skills) {
            const extra = s.when_to_use ? ` — ${s.when_to_use}` : "";
            const tag = s.disable_model_invocation ? " [仅手动]" : "";
            emit(`  - ${s.name}${tag}: ${s.description}${extra}`);
            if (s.argument_hint) emit(`      参数提示：${s.argument_hint}`);
          }
          return true;
        }
        case "/skill": {
          if (!rest) {
            emit("用法：/skill <技能名> [参数...]");
            return true;
          }
          const m = rest.match(/^(\S+)\s*([\s\S]*)$/);
          const name = m ? m[1] : rest;
          const skill_args = m ? (m[2] || "") : "";
          const skill = FindSkill_(config.skills, name);
          if (!skill) {
            emit(`未找到技能「${name}」。可用技能：${config.skills.map((s) => s.name).join("、") || "（无）"}`);
            return true;
          }
          try {
            const expanded = BuildSkillInvocation_(skill, { args: skill_args || undefined, session_id });
            const display = `/skill ${name}${skill_args ? " " + skill_args : ""}`;
            void StartTurn_(display, expanded);
          } catch (err) {
            emit(`加载技能失败：${err?.message || err}`);
          }
          return true;
        }
        case "/compact": {
          if (running) { emit("当前正在运行中，请稍候再压缩。"); return true; }
          const res = await runner.Compact_(null, {
            onNotice: (msg) => emit(msg),
          }, { force: true });
          if (!res.ok) emit(res.reason === "not_enough_messages" ? "消息太少，无需压缩。" : "没有可压缩的历史上下文。");
          protocol.EmitContext_(runner.GetOscUsage_());
          return true;
        }
        case "/cost":
        case "/status": {
          const u = runner.GetUsageRaw_();
          emit([
            `会话：${session_id}`,
            `模型：${runner.Model_()} · effort=${runner.Effort_()} · thinking=${runner.Thinking_()} · 权限=${permission.Mode_()}`,
            `上下文：${runner.ContextUsed_()} / ${runner.ContextLimit_()}`,
            `累计用量：input=${u.input_tokens} output=${u.output_tokens} cache_read=${u.cache_read_input_tokens} cache_creation=${u.cache_creation_input_tokens}`,
            `累计费用：$${Number(runner.usage.cost || 0).toFixed(6)} · 轮次：${runner.usage.turns || 0}`,
            config.resume_arg || config.session_id_arg || config.continue_session ? "" : "",
          ].filter(Boolean).join("\n"));
          return true;
        }
        case "/exit":
        case "/quit": {
          Cleanup_();
          await FlushTeamDispose_();
          process.exit(0);
        }
        default: {
          if (await TryRouteTeamSlashCommand_(cmd, rest, emit)) return true;
          emit(`未知命令：${cmd}（输入 /help 查看帮助）`);
          return true;
        }
      }
    } finally {
      PrintSystemBlock_(out);
    }
  }

  // ---------- 回合执行 ----------
  function CurrentRoundComplete_(round_snapshot) {
    if (!round_snapshot || round_snapshot.completed) return;
    round_snapshot.completed = true;
    if (!round_snapshot.text && !round_snapshot.thinking) return;
    try {
      protocol.EmitEvent_({
        type: "assistant_message",
        message_id: round_snapshot.message_id,
        status: "complete",
        content: {
          text: round_snapshot.text || "",
          ...(round_snapshot.thinking ? { thinking: round_snapshot.thinking } : {}),
        },
      });
    } catch { /* ignore */ }
  }

  async function FinishTurn_(controller) {
    EndStreamingText_();
    StopSpinner_();
    running = false;
    running_phase = "thinking";
    running_tool_name = "";
    turn_abort = null;
    if (controller && turn_abort === controller) turn_abort = null;
    SetCursorHidden_(false);
    try { protocol.EmitContext_(runner.GetOscUsage_()); } catch { /* ignore */ }
    try { protocol.EndTurn_("idle"); } catch { /* ignore */ }
    live_enabled = true;
    RenderLive_();
    if (pending_compact) {
      pending_compact = false;
      try {
        await runner.Compact_(null, { onNotice: (msg) => PrintNotice_(msg) }, { force: true });
        protocol.EmitContext_(runner.GetOscUsage_());
      } catch { /* ignore */ }
    }
    DrainQueuedInput_();
  }

  // 处理运行中排队的输入（用户回车提交 / 对话框期间到达的队友消息），FIFO 逐条：
  //   斜杠命令走 HandleSlashCommand_；其余作为新一轮用户回合提交。
  function DrainQueuedInput_() {
    if (running || active_dialog || exited) return false;
    while (pending_user_messages.length > 0) {
      const text = String(pending_user_messages.shift() || "").trim();
      if (!text) continue;
      if (text.startsWith("/")) {
        Promise.resolve(HandleSlashCommand_(text)).catch((err) => {
          PrintLine_(`命令执行失败：${err?.message || err}`);
        }).then(() => {
          if (!running && !active_dialog && !exited && live_enabled) RenderLive_();
          if (!running && !active_dialog && !exited) DrainQueuedInput_();
        });
        return true;
      }
      history.push(text);
      if (history.length > 200) history.shift();
      void StartTurn_(text, text);
      return true;
    }
    return false;
  }

  async function StartTurn_(display_text, api_text = display_text) {
    if (running) return;
    running = true;
    current_round = null;
    running_command_buffer = "";
    stream_active = false;
    stream_needs_indent = false;
    ResetInput_();
    StartSpinner_();
    protocol.BeginTurn_();
    protocol.EmitStatus_("running");
    protocol.EmitEvent_({ type: "user_message", content: { text: display_text } });
    WriteUserMessage_(display_text);
    live_enabled = true;
    RenderLive_();

    const controller = new AbortController();
    turn_abort = controller;

    const hooks = {
      onRoundStart: ({ message_id }) => {
        current_round = { message_id, text: "", thinking: "", completed: false };
        running_phase = "thinking";
        running_tool_name = "";
      },
      onTextDelta: (delta, { message_id }) => {
        if (!current_round || current_round.message_id !== message_id) current_round = { message_id, text: "", thinking: "", completed: false };
        current_round.text += delta;
        try {
          protocol.EmitEvent_({
            type: "assistant_message",
            message_id,
            status: "streaming",
            content: { text: delta },
          });
        } catch { /* ignore */ }
        WriteStreamDelta_(delta);
      },
      onThinkingDelta: (delta, { message_id }) => {
        if (!current_round || current_round.message_id !== message_id) current_round = { message_id, text: "", thinking: "", completed: false };
        current_round.thinking += delta;
        running_phase = "thinking";
        try {
          protocol.EmitEvent_({
            type: "assistant_message",
            message_id,
            status: "streaming",
            content: { text: "", thinking: delta },
          });
        } catch { /* ignore */ }
      },
      onRoundComplete: ({ message_id, text, thinking }) => {
        if (!current_round || current_round.message_id !== message_id) current_round = { message_id, text: text || "", thinking: thinking || "", completed: false };
        CurrentRoundComplete_(current_round);
        EndStreamingText_();
      },
      onToolCall: ({ id, name, input }) => {
        try {
          protocol.EmitEvent_({
            type: "tool_call",
            status: "complete",
            content: { tool_use_id: id, tool_name: name, tool_args: input },
          });
        } catch { /* ignore */ }
        running_phase = "tool";
        running_tool_name = name;
        WriteToolCallLine_(name, input);
        if (!active_dialog && live_enabled && !exited) RenderLive_();
      },
      onToolResult: ({ id, name, input, result, is_error }) => {
        try {
          protocol.EmitEvent_({
            type: "tool_result",
            content: { tool_use_id: id, tool_result: result },
          });
        } catch { /* ignore */ }
        running_tool_name = "";
        running_phase = "thinking";
        WriteToolResultLine_(name, result, is_error);
        if (!active_dialog && live_enabled && !exited) RenderLive_();
      },
      onNotice: (text) => {
        PrintLine_(Dim_(`  ${GLYPHS.branch}  ${text}`));
      },
      onRetry: (info) => {
        PrintLine_(Warning_(`  ${GLYPHS.branch}  模型请求失败，${info.delay_ms}ms 后重试（第 ${info.attempt} 次）：${info.reason}`));
      },
    };

    try {
      await runner.RunTurn(api_text, {
        signal: controller.signal,
        hooks,
        make_msg_id: () => protocol.NextMsgId_(),
      });
      // 确保最后一轮的 complete 事件已经发出
      if (current_round && !current_round.completed) CurrentRoundComplete_(current_round);
      await FinishTurn_(controller);
    } catch (err) {
      if (IsAbortError_(err) || controller.signal.aborted) {
        EndStreamingText_();
        if (current_round && !current_round.completed) {
          if (!current_round.text && !current_round.thinking) {
            current_round.text = "已中断。";
          }
          CurrentRoundComplete_(current_round);
        }
        PrintLine_(Dim_(`  ${GLYPHS.branch}  已中断。`));
        await FinishTurn_(controller);
        return;
      }
      const message = err?.message || String(err);
      EndStreamingText_();
      if (current_round && !current_round.completed) {
        // 已流出的部分内容收尾，避免前端气泡停留在 streaming 状态
        CurrentRoundComplete_(current_round);
      }
      StopSpinner_();
      running = false;
      turn_abort = null;
      live_enabled = false;
      ClearLive_();
      SetCursorHidden_(false);
      try {
        protocol.EmitEvent_({ type: "error", content: { message } });
      } catch { /* ignore */ }
      RawWrite_(Dim_(`  ${GLYPHS.branch}  `) + Error_(`错误：${message}`) + "\r\n");
      at_line_start = true;
      last_block_kind_ = "other";
      try { protocol.EndTurn_("error"); } catch { /* ignore */ }
      if (error_idle_timer) clearTimeout(error_idle_timer);
      error_idle_timer = setTimeout(() => {
        error_idle_timer = null;
        if (running || exited) return;
        try { protocol.EndTurn_("idle"); } catch { /* ignore */ }
        live_enabled = true;
        Prompt_();
        DrainQueuedInput_();
      }, 400);
      error_idle_timer.unref?.();
    }
  }

  // ---------- 行编辑 ----------
  function InsertText_(text) {
    const chars = Array.from(String(text));
    if (chars.length === 0) return;
    line_chars.splice(cursor, 0, ...chars);
    cursor += chars.length;
  }

  function SubmitLine_() {
    const raw = line_chars.map((c) => c).join("");
    const text = raw.trim();
    ResetInput_();
    if (!text) { RenderLive_(); return; }
    history.push(text);
    if (history.length > 200) history.shift();
    if (text.startsWith("/")) {
      Promise.resolve(HandleSlashCommand_(text)).catch((err) => {
        PrintLine_(`命令执行失败：${err?.message || err}`);
      }).then(() => {
        if (!running && !active_dialog && !exited && live_enabled) RenderLive_();
      });
      return;
    }
    void StartTurn_(text, text);
  }

  function HandleIdleEvent_(ev) {
    switch (ev.type) {
      case "text": {
        InsertText_(ev.text);
        TouchInput_();
        RenderInput_();
        return;
      }
      case "submit": {
        const sug = CurrentSuggestions_();
        if (sug.items.length > 0) {
          // 候选可见时 Enter 以选中候选的命令名执行（等价于补全后立即提交）
          const chosen = sug.items[Math.min(suggestion_index, sug.items.length - 1)];
          line_chars = Array.from(CompleteCommandText_(chosen.name));
          cursor = line_chars.length;
          suggestions_dismissed_for = null;
          suggestion_index = 0;
        }
        SubmitLine_();
        return;
      }
      case "backspace": {
        if (cursor > 0) {
          line_chars.splice(cursor - 1, 1);
          cursor -= 1;
          TouchInput_();
          RenderInput_();
        }
        return;
      }
      case "delete": {
        if (cursor < line_chars.length) {
          line_chars.splice(cursor, 1);
          TouchInput_();
          RenderInput_();
        }
        return;
      }
      case "left": {
        if (cursor > 0) { cursor -= 1; RenderInput_(); }
        return;
      }
      case "right": {
        if (cursor < line_chars.length) { cursor += 1; RenderInput_(); }
        return;
      }
      case "home": {
        if (cursor !== 0) { cursor = 0; RenderInput_(); }
        return;
      }
      case "end": {
        if (cursor !== line_chars.length) { cursor = line_chars.length; RenderInput_(); }
        return;
      }
      case "up": {
        const sug = CurrentSuggestions_();
        if (sug.items.length > 0) {
          suggestion_index = (suggestion_index - 1 + sug.items.length) % sug.items.length;
          RenderInput_();
          return;
        }
        if (history.length === 0) return;
        if (history_index === -1) {
          draft_before_history = line_chars.join("");
          history_index = history.length - 1;
        } else if (history_index > 0) {
          history_index -= 1;
        }
        const h = history[history_index] ?? "";
        line_chars = Array.from(h);
        cursor = line_chars.length;
        TouchInput_();
        SuppressSuggestionsForCurrentInput_();
        RenderInput_();
        return;
      }
      case "down": {
        const sug = CurrentSuggestions_();
        if (sug.items.length > 0) {
          suggestion_index = (suggestion_index + 1) % sug.items.length;
          RenderInput_();
          return;
        }
        if (history_index === -1) return;
        if (history_index < history.length - 1) {
          history_index += 1;
          const h = history[history_index] ?? "";
          line_chars = Array.from(h);
          cursor = line_chars.length;
          TouchInput_();
          SuppressSuggestionsForCurrentInput_();
        } else {
          history_index = -1;
          line_chars = Array.from(draft_before_history || "");
          cursor = line_chars.length;
          TouchInput_();
        }
        RenderInput_();
        return;
      }
      case "ctrl-u": {
        if (line_chars.length > 0) {
          line_chars = [];
          cursor = 0;
          TouchInput_();
          RenderInput_();
        }
        return;
      }
      case "ctrl-k": {
        if (cursor < line_chars.length) {
          line_chars = line_chars.slice(0, cursor);
          TouchInput_();
          RenderInput_();
        }
        return;
      }
      case "ctrl-w": {
        if (cursor === 0) return;
        let i = cursor;
        while (i > 0 && /\s/.test(line_chars[i - 1])) i--;
        while (i > 0 && !/\s/.test(line_chars[i - 1])) i--;
        line_chars.splice(i, cursor - i);
        cursor = i;
        TouchInput_();
        RenderInput_();
        return;
      }
      case "ctrl-l": {
        ClearLive_();
        RawWrite_("\x1b[2J\x1b[H");
        at_line_start = true;
        for (const line of banner_header_lines) RawWrite_(line + "\r\n");
        if (banner_header_lines.length > 0) RawWrite_("\r\n");
        last_block_kind_ = "";
        RenderLive_();
        return;
      }
      case "ctrl-c": {
        if (line_chars.length > 0) {
          ResetInput_();
          PrintLine_(Dim_("^C"));
        } else {
          PrintLine_(Dim_("（空闲）输入 /exit 或 Ctrl-D 退出。"));
        }
        return;
      }
      case "ctrl-d": {
        if (line_chars.length === 0) {
          Cleanup_();
          void FlushTeamDispose_().then(() => process.exit(0));
        }
        return;
      }
      case "escape": {
        const sug = CurrentSuggestions_();
        if (sug.items.length > 0) {
          // 候选可见时首次 Esc 仅关闭候选并保留输入；同一输入不再自动弹出
          SuppressSuggestionsForCurrentInput_();
          RenderInput_();
          return;
        }
        if (line_chars.length > 0) {
          ResetInput_();
          RenderInput_();
        }
        return;
      }
      case "shift-tab": {
        const next = permission.ToggleBypass_();
        runner._PersistMeta_();
        PrintPermissionStatus_(next);
        return;
      }
      case "tab": {
        const sug = CurrentSuggestions_();
        if (sug.items.length > 0) {
          const chosen = sug.items[Math.min(suggestion_index, sug.items.length - 1)];
          AcceptSuggestion_(chosen);
        }
        return;
      }
      default:
        return;
    }
  }

  function HandleRunningEvent_(ev) {
    if (ev.type === "shift-tab") {
      const next = permission.ToggleBypass_();
      runner._PersistMeta_();
      PrintPermissionStatus_(next);
      return;
    }
    if (ev.type === "ctrl-c" || ev.type === "escape" || ev.type === "ctrl-d") {
      if (turn_abort) {
        try { turn_abort.abort(); } catch { /* ignore */ }
      }
      return;
    }
    if (ev.type === "text") {
      running_command_buffer += String(ev.text || "");
      RenderLive_();
      return;
    }
    if (ev.type === "backspace") {
      if (running_command_buffer.length > 0) {
        const chars = Array.from(running_command_buffer);
        chars.pop();
        running_command_buffer = chars.join("");
        RenderLive_();
      }
      return;
    }
    if (ev.type === "ctrl-u") {
      running_command_buffer = "";
      RenderLive_();
      return;
    }
    if (ev.type === "submit") {
      const cmd = running_command_buffer.trim();
      running_command_buffer = "";
      if (!cmd) { RenderLive_(); return; }
      if (cmd.startsWith("/effort")) {
        const level = cmd.split(/\s+/)[1]?.toLowerCase() || "";
        if (EFFORT_LEVELS.includes(level)) {
          runner.SetEffort_(level);
          protocol.EmitParamChange_({ thinking_effort: level });
        }
      } else if (cmd.startsWith("/compact")) {
        pending_compact = true;
      } else {
        // 运行中提交的整行输入（含注入的 <teammate-message>）进入待处理队列，回合结束后自动处理
        pending_user_messages.push(cmd);
      }
      RenderLive_();
      return;
    }
  }

  function OnInputEvents_(events) {
    for (const ev of events) {
      if (exited) return;
      if (active_dialog) {
        HandleDialogEvent_(ev);
        continue;
      }
      if (running) {
        HandleRunningEvent_(ev);
        continue;
      }
      HandleIdleEvent_(ev);
    }
  }

  // ---------- 启动输出（Claude Code 风格欢迎头部） ----------
  banner_header_lines = BuildWelcomeLines_({
    title: "sessionDae CLI",
    version: CLI_VERSION,
    model: config.model,
    effort: config.effort,
    cwd: config.cwd,
    max_info_width: Math.max(20, TerminalWidth_() - GLYPHS.pikachu_width - 2),
  });
  for (const line of banner_header_lines) RawWrite_(line + "\r\n");
  RawWrite_("\r\n");
  RawWrite_(Dim_("  /help for help, /status for your current setup") + "\r\n");
  if (config.skills.length > 0) {
    RawWrite_(Dim_(`  可用技能：${config.skills.map((s) => s.name).join("、")}`) + "\r\n");
  }
  if (mcp_error) RawWrite_(Error_(`  MCP 配置错误：${mcp_error}`) + "\r\n");
  for (const w of mcp_warnings) RawWrite_(Dim_(`  [mcp] ${w}`) + "\r\n");
  if (team_runtime?.info) {
    const ti = team_runtime.info;
    RawWrite_(Dim_(`  团队：${ti.team_name || ti.team_id} · ${ti.agent_name}（${ti.role === "lead" ? "lead" : "member"}）· ${Array.isArray(ti.members) ? ti.members.length : 0} 名成员`) + "\r\n");
  }
  if (loaded_count > 0) {
    RawWrite_(Dim_(`  已恢复会话 ${session_id}（${loaded_count} 条历史消息）`) + "\r\n");
  }
  if (resume_missing_note) RawWrite_(Dim_(`  ${resume_missing_note}`) + "\r\n");
  RawWrite_("\r\n");
  at_line_start = true;
  protocol.EmitContext_(runner.GetOscUsage_());
  protocol.EmitStatus_("idle");
  live_enabled = true;
  RenderLive_();
  if (permission.Mode_() !== "default") {
    // 让服务端 DetectBypass_ 在启动阶段稳定看到权限状态栏文本（非 bypass 需连续两帧）。
    setTimeout(() => {
      try { if (!exited) RenderLive_({ full_redraw: true }); } catch { /* ignore */ }
    }, 45).unref?.();
  }

  // ---------- stdin 接入 ----------
  const parser = CreateInputParser_();
  // 团队退出清理：停止心跳 + /leave 释放当前任务；Cleanup_ 只触发一次，退出前 FlushTeamDispose_ 等待其结果（最多 800ms）
  function DisposeTeamSession_() {
    if (!team_runtime) return null;
    if (!team_dispose_promise) {
      try {
        team_dispose_promise = Promise.resolve(team_runtime.Dispose_?.()).catch(() => {});
      } catch {
        team_dispose_promise = Promise.resolve();
      }
    }
    return team_dispose_promise;
  }
  async function FlushTeamDispose_() {
    const pending = DisposeTeamSession_();
    if (!pending) return;
    let timer = null;
    try {
      await Promise.race([
        pending,
        new Promise((resolve) => { timer = setTimeout(resolve, 800); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  function Cleanup_() {
    if (exited) return;
    exited = true;
    StopSpinner_();
    if (error_idle_timer) { clearTimeout(error_idle_timer); error_idle_timer = null; }
    if (turn_abort) { try { turn_abort.abort(); } catch { /* ignore */ } turn_abort = null; }
    try { EndStreamingText_(); } catch { /* ignore */ }
    try { ClearLive_(); } catch { /* ignore */ }
    try { SetCursorHidden_(false); } catch { /* ignore */ }
    try { DisposeTeamSession_(); } catch { /* ignore */ }
    try { mcp?.Close_?.(); } catch { /* ignore */ }
    try { stdin.setRawMode?.(false); } catch { /* ignore */ }
  }

  await new Promise((resolve) => {
    const onData = (chunk) => {
      if (exited) return;
      try {
        OnInputEvents_(parser.Feed(typeof chunk === "string" ? chunk : String(chunk)));
      } catch (err) {
        try { PrintNotice_(`输入处理错误：${err?.message || err}`, { dim: false }); } catch { /* ignore */ }
      }
    };
    const onEnd = () => { Cleanup_(); resolve(); };
    stdin.setEncoding?.("utf8");
    stdin.on?.("data", onData);
    stdin.on?.("end", onEnd);
    stdin.on?.("close", onEnd);
    try { if (stdin.isTTY && typeof stdin.setRawMode === "function") stdin.setRawMode(true); } catch { /* ignore */ }
    try { stdin.resume?.(); } catch { /* ignore */ }
    const onSignal = () => { Cleanup_(); resolve(); };
    process.once?.("SIGINT", onSignal);
    process.once?.("SIGTERM", onSignal);
  });
  await FlushTeamDispose_();
}

export const _Internal = { CharWidth_, VisualWidth_, FormatToolSummary_, TruncateOneLine_ };
