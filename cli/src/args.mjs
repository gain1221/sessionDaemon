// sessionDae/cli/src/args.mjs
//
// sessionDae CLI 参数解析（与服务端 pty-manager.BuildCliArgs_ 的参数面兼容）。
// 未知旗标安全忽略；支持 --flag value 与 --flag=value 两种写法。

export const CLI_VERSION = "1.0.0";
// 服务端 capability 探针读取首个空白分隔 token 并要求 >= 2.1.87 才启用气泡渲染臂。
export const PROTOCOL_VERSION = "2.1.300";

const VALUE_FLAGS = new Set([
  "--session-id", "--resume", "--model", "--thinking", "--effort", "--permission-mode",
  "--add-dir", "--settings", "--setting-sources", "--append-system-prompt", "--append-system-prompt-file", "--plugin-dir",
  "--agent", "--agents", "--mcp-config", "--system-prompt", "--system-prompt-file",
  "--output-format", "--input-format", "--max-turns", "--max-budget-usd", "--fallback-model",
  "--debug-file", "--json-schema", "--tools", "--allowed-tools", "--allowedTools",
  "--disallowed-tools", "--disallowedTools", "--max-thinking-tokens", "--cwd",
]);

const BOOL_FLAGS = new Set([
  "--bare", "--continue", "-c", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
  "--verbose", "--debug", "--print", "--no-session-persistence", "--include-partial-messages",
  "--strict-mcp-config", "--version", "-v", "--help", "-h",
]);

function IsFlagLike_(value) {
  return typeof value === "string" && value.startsWith("-") && value !== "-";
}

export function ParseArgs_(argv = process.argv.slice(2)) {
  const parsed = {
    version: false,
    help: false,
    print: false,
    prompt: "",
    positional: [],
    session_id: "",
    resume: "",
    continue_session: false,
    model: "",
    thinking: "",
    effort: "",
    fallback_model: "",
    permission_mode: "",
    bypass: false,
    allow_bypass: false,
    add_dirs: [],
    system_prompt: "",
    system_prompt_file: "",
    append_system_prompt: "",
    append_system_prompt_file: "",
    tools_raw: null,
    allowed_tools_raw: "",
    disallowed_tools_raw: "",
    agent: "",
    agents_raw: "",
    settings_path: "",
    setting_sources: "",
    plugin_dirs: [],
    mcp_config: "",
    output_format: "text",
    input_format: "",
    max_turns: 0,
    max_budget_usd: 0,
    no_session_persistence: false,
    include_partial_messages: false,
    verbose: false,
    debug_file: "",
    json_schema: "",
    bare: false,
    cwd: "",
  };

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (typeof arg !== "string") continue;
    if (arg === "--") {
      parsed.positional.push(...argv.slice(i + 1));
      break;
    }
    let inline_value;
    if (arg.startsWith("--") && arg.includes("=")) {
      const eq = arg.indexOf("=");
      inline_value = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }

    if (arg === "-v" || arg === "--version") { parsed.version = true; continue; }
    if (arg === "-h" || arg === "--help") { parsed.help = true; continue; }
    if (arg === "-p" || arg === "--print") {
      parsed.print = true;
      if (inline_value !== undefined) { parsed.prompt = inline_value; continue; }
      const next = argv[i + 1];
      if (next !== undefined && !IsFlagLike_(next)) {
        parsed.prompt = next;
        i++;
      }
      continue;
    }
    if (arg === "-c") { parsed.continue_session = true; continue; }
    if (BOOL_FLAGS.has(arg)) {
      if (inline_value !== undefined) {
        // boolean flags reject explicit values gracefully: treat "1/true" as on
        const on = !/^(0|false|no)$/i.test(inline_value);
        if (arg === "--version") parsed.version = on;
        else if (arg === "--help") parsed.help = on;
        else if (arg === "--dangerously-skip-permissions") parsed.bypass = on;
        else if (arg === "--allow-dangerously-skip-permissions") parsed.allow_bypass = on;
        continue;
      }
      switch (arg) {
        case "--bare": parsed.bare = true; break;
        case "--continue": parsed.continue_session = true; break;
        case "--dangerously-skip-permissions": parsed.bypass = true; break;
        case "--allow-dangerously-skip-permissions": parsed.allow_bypass = true; break;
        case "--verbose": parsed.verbose = true; break;
        case "--debug": parsed.verbose = true; break;
        case "--no-session-persistence": parsed.no_session_persistence = true; break;
        case "--include-partial-messages": parsed.include_partial_messages = true; break;
        case "--strict-mcp-config": break;
        default: break;
      }
      continue;
    }
    if (VALUE_FLAGS.has(arg)) {
      const next = inline_value !== undefined ? inline_value : argv[i + 1];
      if (inline_value === undefined && next !== undefined) i++;
      const val = next === undefined ? "" : String(next);
      switch (arg) {
        case "--session-id": parsed.session_id = val.trim(); break;
        case "--resume": parsed.resume = val.trim(); break;
        case "--model": parsed.model = val.trim(); break;
        case "--thinking": parsed.thinking = val.trim().toLowerCase(); break;
        case "--effort": parsed.effort = val.trim().toLowerCase(); break;
        case "--fallback-model": parsed.fallback_model = val.trim(); break;
        case "--permission-mode": parsed.permission_mode = val.trim(); break;
        case "--add-dir": if (val.trim()) parsed.add_dirs.push(val.trim()); break;
        case "--settings": parsed.settings_path = val.trim(); break;
        case "--setting-sources": parsed.setting_sources = val.trim(); break;
        case "--system-prompt": parsed.system_prompt = val; break;
        case "--system-prompt-file": parsed.system_prompt_file = val.trim(); break;
        case "--append-system-prompt": parsed.append_system_prompt = val; break;
        case "--append-system-prompt-file": parsed.append_system_prompt_file = val.trim(); break;
        case "--tools": parsed.tools_raw = val; break;
        case "--allowed-tools":
        case "--allowedTools": parsed.allowed_tools_raw = val; break;
        case "--disallowed-tools":
        case "--disallowedTools": parsed.disallowed_tools_raw = val; break;
        case "--plugin-dir": if (val.trim()) parsed.plugin_dirs.push(val.trim()); break;
        case "--agent": parsed.agent = val.trim(); break;
        case "--agents": parsed.agents_raw = val; break;
        case "--mcp-config": parsed.mcp_config = val; break;
        case "--output-format": parsed.output_format = val.trim().toLowerCase() || "text"; break;
        case "--input-format": parsed.input_format = val.trim(); break;
        case "--max-turns": parsed.max_turns = Math.max(0, Number.parseInt(val, 10) || 0); break;
        case "--max-budget-usd": parsed.max_budget_usd = Math.max(0, Number(val) || 0); break;
        case "--debug-file": parsed.debug_file = val.trim(); break;
        case "--json-schema": parsed.json_schema = val; break;
        case "--cwd": parsed.cwd = val.trim(); break;
        default: break;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      // 未知旗标安全忽略（服务端/未来版本参数不应导致 CLI 退出）。
      continue;
    }
    parsed.positional.push(arg);
  }

  if (!parsed.prompt && parsed.positional.length > 0) parsed.prompt = parsed.positional.join(" ");
  if (parsed.resume && !parsed.session_id) parsed.session_id = parsed.resume;
  return parsed;
}

export function FormatHelp_() {
  return [
    `sessionDae CLI ${CLI_VERSION}（协议版本 ${PROTOCOL_VERSION}）`,
    "",
    "用法:",
    "  sessiondae                         交互式对话（由服务端在 PTY 中拉起，或终端直接使用）",
    "  sessiondae -p \"prompt\"            单次模式（输出最终回答后退出）",
    "  sessiondae --resume <id>           恢复指定会话",
    "  sessiondae --continue              继续当前目录最近的会话",
    "  sessiondae --version | --help",
    "",
    "常用参数:",
    "  --model <id>                       模型 id",
    "  --thinking <enabled|disabled>      思考模式",
    "  --effort <none|low|medium|high|xhigh|max>  thinking effort 档位",
    "  --permission-mode <mode>           default | acceptEdits | plan | bypassPermissions | dontAsk",
    "  --dangerously-skip-permissions     跳过全部权限确认（bypassPermissions）",
    "  --add-dir <dir>                    允许访问的额外目录（可重复）",
    "  --session-id <id>                  指定新会话 id",
    "  --system-prompt / --system-prompt-file <text|file>",
    "  --append-system-prompt / --append-system-prompt-file <text|file>",
    "  --tools <list>                     内建工具白名单（--tools \"\" 禁用全部内建工具）",
    "  --allowedTools / --disallowedTools <rules>  权限允许/禁止规则（支持 mcp__server__* 通配）",
    "  --mcp-config <file|json>           启动 stdio MCP server 并暴露 mcp__<server>__<tool> 工具",
    "  --json-schema <schema>             结构化输出（StructuredOutput 工具 + result.structured_output）",
    "  --include-partial-messages         单次 stream-json 模式输出原始 stream_event",
    "  --agents <json> / --agent <name>   内联 agent 定义 / 选择 agent",
    "  --output-format <text|json|stream-json>  单次模式输出格式",
    "  --max-turns <n> / --max-budget-usd <n>",
    "  --no-session-persistence           不落盘会话记录",
    "  --bare                             跳过项目指令文件（AGENTS.md / CLAUDE.md）自动加载",
    "",
    "交互命令:",
    "  /help /clear /model [id] /effort [level] /thinking <on|off> /permissions [mode]",
    "  /skills /skill <name> [args] /compact /cost /status /exit",
    "",
    "技能目录: ~/.sessionDae/skills/<skill>/SKILL.md（可用 SESSIONDAE_SKILLS_DIR 覆盖）",
  ].join("\n");
}

export const _Internal = { VALUE_FLAGS, BOOL_FLAGS, IsFlagLike_ };
