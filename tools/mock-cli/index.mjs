#!/usr/bin/env node
// sessionDae/tools/mock-cli/index.mjs
//
// 内置桥接 CLI：在没有真实 sessionDae 二进制的机器上驱动完整的 sessionDae 界面。
//
// 它模拟真实 CLI 的「参数面 + 终端协议」两个契约：
//   1. 参数面（pty-manager.BuildCliArgs_ 会传的旗标）：
//        --version  → 输出 >= 2.1.87 的版本串（能力探测判定 bubble:true）
//        -p/--print → 一次性输出后退出
//        --bare / --session-id / --resume / --continue / --model / --thinking /
//        --effort / --permission-mode / --dangerously-skip-permissions /
//        --add-dir / --settings / --setting-sources / --append-system-prompt /
//        --plugin-dir / --agent / --agents …… 未知参数安全忽略。
//   2. 输出协议（服务端 pty-parser / structured-tap / run-registry 解析）：
//        OSC 9998 状态帧：status=idle|running|error + run 观察字段
//                        (process_nonce / run_rev / turn / submission_ids / cli_pid)，
//                        让 run-registry 绑定进程并跳过 atomic_submit 能力等待。
//        OSC 9999 上下文/用量帧：limit / used / cost / cr / cc / it / ot。
//        OSC 9997 结构化事件（base64(JSON)）：user_message / assistant_message
//                        (streaming 分片 + complete 终态) / tool_call / tool_result /
//                        tui_dialog(open/closed) / error。字段形状与服务端
//                        structured-fold.mjs、structured-tap.mjs、dialog-response.mjs
//                        和前端折叠代码读取的一致。
//        标准输出同时输出 ANSI 文本（xterm 兼容渲染可读）。
//
// 输入：读取 stdin 原始字节流（最小行编辑器：回显/退格/回车提交/Ctrl-C 中断/Ctrl-D 退出），
// 忽略方向键与括号粘贴等 CSI 序列。
//
// 交互命令（输入以 / 开头）：
//   /help    列出命令
//   /dialog  打开一个 select 类型的 tui_dialog（数字 1..N 选择，走真实 dialog-respond 链路）
//   /tool    本轮先输出 tool_call + tool_result，再输出助手回复
//   /slow    切换慢速流式（默认 ~25ms/片；慢速 ~90ms/片）
//   /error   输出一条 error 事件并把状态置为 error 后回到 idle
//   /clear   清屏并重置
//
// 实时模式（MOCK_CLI_LIVE=1）：调用配置的 Anthropic 兼容模型网关；模型可调用本地工具
// （Bash / Read / Write / Edit / Glob / Grep，见 agent-tools.mjs）真实查看/修改会话工作目录
// 下的文件并执行终端命令，工具的 tool_call / tool_result 以 OSC 9997 结构化事件上报，
// 气泡界面会渲染为工具卡片。btw 会话（--permission-mode default 且无 bypass）进入只读模式。
//
// 调试钩子：环境变量 MOCK_CLI_DUMP_ENV_PATH 指向一个文件时，启动即把模型相关环境变量
// （ANTHROPIC_BASE_URL / 凭据 / 模型字段）写入该文件，供集成测试断言「会话继承了本地配置」。
// 注意：写入的文件含凭据，仅测试用，默认不开启。

import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  TOOL_RESULT_MAX_CHARS,
  SKILL_TOOL_RESULT_MAX_CHARS,
  MAX_AGENT_STEPS,
  BuildToolDefinitions_,
  LoadMockSkills_,
  BuildSystemPrompt_,
  DetectShell_,
  ExecuteTool_,
  ResolveSessionCwd_,
} from "./agent-tools.mjs";

const VERSION_LINE = "2.1.300 (sessionDae-mock)";
const CONTEXT_LIMIT = 200_000;

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------
const VALUE_FLAGS = new Set([
  "--session-id", "--resume", "--model", "--thinking", "--effort", "--permission-mode",
  "--add-dir", "--settings", "--setting-sources", "--append-system-prompt", "--plugin-dir",
  "--agent", "--agents", "--mcp-config", "--system-prompt", "--output-format", "--max-turns",
  "--fallback-model", "--debug-file", "--include-partial-messages",
]);
const BOOL_FLAGS = new Set([
  "--bare", "--continue", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
  "--verbose", "--debug", "--print",
]);

export function ParseArgs_(argv = process.argv.slice(2)) {
  const parsed = {
    version: false, help: false, print: false, prompt: "", positional: [],
    session_id: "", resume: "", model: "", thinking: "", effort: "", permission_mode: "",
    system_prompt: "", append_system_prompt: "", add_dirs: [],
    continued: false, bypass: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-v" || arg === "--version") { parsed.version = true; continue; }
    if (arg === "-h" || arg === "--help") { parsed.help = true; continue; }
    if (arg === "-p" || arg === "--print") {
      parsed.print = true;
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) { parsed.prompt = next; i++; }
      continue;
    }
    if (arg === "--continue") { parsed.continued = true; continue; }
    if (BOOL_FLAGS.has(arg)) { if (arg === "--dangerously-skip-permissions" || arg === "--allow-dangerously-skip-permissions") parsed.bypass = true; continue; }
    if (VALUE_FLAGS.has(arg)) {
      const next = argv[i + 1];
      if (next !== undefined) i++;
      if (arg === "--session-id") parsed.session_id = next ?? "";
      else if (arg === "--resume") parsed.resume = next ?? "";
      else if (arg === "--model") parsed.model = next ?? "";
      else if (arg === "--thinking") parsed.thinking = next ?? "";
      else if (arg === "--effort") parsed.effort = next ?? "";
      else if (arg === "--permission-mode") parsed.permission_mode = next ?? "";
      else if (arg === "--system-prompt") parsed.system_prompt = next ?? "";
      else if (arg === "--append-system-prompt") parsed.append_system_prompt = next ?? "";
      else if (arg === "--add-dir") parsed.add_dirs.push(next ?? "");
      continue;
    }
    if (arg.startsWith("-")) {
      // 未知旗标：安全忽略（不退出、不把它当位置参数）。
      continue;
    }
    parsed.positional.push(arg);
  }
  if (!parsed.prompt && parsed.positional.length > 0) parsed.prompt = parsed.positional.join(" ");
  return parsed;
}

function BuildPrintReply_(prompt) {
  const first = String(prompt || "").replace(/\s+/g, " ").trim().slice(0, 80);
  return [
    `Mock CLI 回复：${first || "（空提示）"}`,
    "",
    "- 这是内置桥接 CLI 的一次性输出（-p/--print）。",
    "- 未调用任何真实模型 API。",
  ].join("\n");
}

function DumpEnvIfRequested_() {
  const out_path = process.env.MOCK_CLI_DUMP_ENV_PATH;
  if (!out_path) return;
  const keys = [
    "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY",
    "ANTHROPIC_MODEL", "ANTHROPIC_MODEL_NAME",
    "ANTHROPIC_DEFAULT_FABLE_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
    "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
    "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
  ];
  const snapshot = {};
  for (const k of keys) if (process.env[k] !== undefined) snapshot[k] = process.env[k];
  try { writeFileSync(out_path, JSON.stringify(snapshot, null, 2), "utf8"); } catch { /* best-effort */ }
}

// ---------------------------------------------------------------------------
// OSC 帧编码
// ---------------------------------------------------------------------------
const BEL = "\x07";
function Osc_(code, payload) { return `\x1b]${code};${payload}${BEL}`; }
function B64Json_(value) { return Buffer.from(JSON.stringify(value), "utf8").toString("base64"); }


// ---------------------------------------------------------------------------
// 费用估算（会话费用 = 各 token 类别 × 单价之和）
// 网关 usage 只给 token 数（input_tokens / cache_read_input_tokens /
// cache_creation_input_tokens / output_tokens），没有费用字段；原版 sessionDae CLI 在
// CLI 内部按自带价目表算 cost 并写进 OSC 9999。桥接用 tools/mock-cli/pricing.json
// 的价目表（USD / 百万 token）换算 cost；可用环境变量 MOCK_CLI_PRICING 传 JSON 覆盖。
// ---------------------------------------------------------------------------
const DEFAULT_PRICING = {
  default: { input_per_mtok: 0.28, cache_read_per_mtok: 0.028, cache_creation_per_mtok: 0.28, output_per_mtok: 0.42 },
  models: {},
};

export function LoadPricing_({
  file_path = new URL("./pricing.json", import.meta.url),
  env_override = process.env.MOCK_CLI_PRICING,
} = {}) {
  let table = { default: { ...DEFAULT_PRICING.default }, models: {} };
  try {
    const parsed = JSON.parse(readFileSync(file_path, "utf8"));
    if (parsed && typeof parsed === "object") {
      if (parsed.default && typeof parsed.default === "object") table.default = { ...table.default, ...parsed.default };
      if (parsed.models && typeof parsed.models === "object") table.models = { ...parsed.models };
    }
  } catch { /* 缺文件/坏 JSON → 用内置默认 */ }
  if (env_override) {
    try {
      const o = JSON.parse(env_override);
      if (o && typeof o === "object") {
        const def = o.default && typeof o.default === "object" ? o.default : null;
        const models = o.models && typeof o.models === "object" ? o.models : o;
        if (def) table.default = { ...table.default, ...def };
        for (const [k, v] of Object.entries(models)) {
          if (k === "default" && def) continue;
          if (v && typeof v === "object") table.models[k] = { ...(table.models[k] || {}), ...v };
        }
      }
    } catch { /* 覆盖非法 → 忽略 */ }
  }
  return table;
}

/** 为某个模型解析单价：精确匹配 → 最长前缀匹配 → default。 */
export function ResolveModelPricing_(table, model) {
  const id = String(model || "");
  const models = table?.models || {};
  let hit = models[id];
  if (!hit) {
    let best = "";
    for (const key of Object.keys(models)) {
      if (id.startsWith(key) && key.length > best.length) { best = key; hit = models[key]; }
    }
  }
  return { ...DEFAULT_PRICING.default, ...(table?.default || {}), ...(hit || {}) };
}

/** 由一轮真实 usage 计算费用（USD）。usage 语义遵循 Anthropic Messages API：
 *  input_tokens 不含 cache_read / cache_creation，三者之和才是完整 prompt。 */
export function ComputeTurnCostUsd_(price, usage) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const input = n(usage?.input_tokens);
  const cache_read = n(usage?.cache_read_input_tokens);
  const cache_creation = n(usage?.cache_creation_input_tokens);
  const output = n(usage?.output_tokens);
  return (
    input * n(price.input_per_mtok) +
    cache_read * n(price.cache_read_per_mtok) +
    cache_creation * n(price.cache_creation_per_mtok) +
    output * n(price.output_per_mtok)
  ) / 1e6;
}

// ---------------------------------------------------------------------------
// 交互会话
// ---------------------------------------------------------------------------
function Main_() {
  const args = ParseArgs_();
  if (args.version) { process.stdout.write(VERSION_LINE + "\n"); return; }
  if (args.help) {
    process.stdout.write(`sessionDae (mock-cli) ${VERSION_LINE}\n用法: sessionDae [options] [prompt]\n这是一个不调用真实模型的内置桥接 CLI。交互中输入 /help 查看演示命令。\n`);
    return;
  }
  if (args.print) { process.stdout.write(BuildPrintReply_(args.prompt) + "\n"); return; }
  DumpEnvIfRequested_();

  const out = (s) => process.stdout.write(s);
  const nonce = randomBytes(8).toString("hex"); // 16 hex chars，满足 process_nonce 校验
  const pid = process.pid;

  // --- 实时模式（MOCK_CLI_LIVE=1）---
  // 离线模式（默认）：确定性演示回复，不访问网络（测试/文档截图用）。
  // 实时模式：把用户输入直接发往 ~/.claude/settings.json 配置的 Anthropic 兼容网关
  // （ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN/API_KEY，由服务端本地模式注入到会话 env），
  // 以 SSE 流式接收并在 PTY 中输出 OSC 9997 结构化事件，让气泡界面展示真实模型回复。
  const LIVE = process.env.MOCK_CLI_LIVE === "1";
  const LIVE_BASE = (process.env.ANTHROPIC_BASE_URL || "").replace(/\/+$/, "");
  const LIVE_TOKEN = process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY || "";
  // 去掉 [1M] 等模型后缀：发给 Messages API 的 id 不带上下文档位标记。
  const CLEAN_MODEL = String(args.model || process.env.ANTHROPIC_MODEL || "deepseek-v4-flash").replace(/\[[0-9]+[mkMK]\]$/, "");
  const LIVE_AVAILABLE = LIVE && !!LIVE_BASE;
  // 实时模式的代理上下文：会话工作目录（真实路径）、可用 shell、system prompt、只读开关。
  const SESSION_CWD = ResolveSessionCwd_();
  const LIVE_SHELL = DetectShell_();
  const LIVE_SKILLS = LoadMockSkills_();
  const LIVE_TOOL_DEFINITIONS = BuildToolDefinitions_(LIVE_SKILLS);
  const LIVE_SYSTEM_PROMPT = BuildSystemPrompt_(args, SESSION_CWD, LIVE_SHELL, process.platform, { skills: LIVE_SKILLS });
  // btw 会话（--permission-mode default 且没有 bypass 旗标）进入只读模式。
  const LIVE_READ_ONLY = args.permission_mode === "default" && !args.bypass;
  // 单轮用户消息允许的工具往返上限（默认 MAX_AGENT_STEPS，可用 MOCK_CLI_MAX_STEPS 覆盖）。
  const LIVE_MAX_STEPS = (() => {
    const n = Number(process.env.MOCK_CLI_MAX_STEPS);
    return Number.isFinite(n) && n >= 1 ? Math.min(200, Math.floor(n)) : MAX_AGENT_STEPS;
  })();
  const pricing_table = LoadPricing_();

  let runRev = 0;
  let turnSeq = 0;
  let msgSeq = 0;
  let eventSeq = 0;
  let toolUseSeq = 0;
  let currentTurn = "";
  let running = false;
  let slowMode = false;
  let line = "";
  let pendingDialog = null; // { request_id, options }
  let streamTimer = null;
  let streamText = "";
  let streamThinking = "";
  let streamMsgId = "";
  let streamReplyFull = "";
  let liveAbort = null;      // 实时模式：当前 fetch 的 AbortController（Ctrl-C 中断用）
  let liveAborted = false;   // 实时模式：用户 Ctrl-C 请求中断
  let liveToolChild = null;  // 实时模式：正在执行的 Bash 子进程（中断时结束进程树）
  const liveHistory = [];    // 实时模式：多轮对话历史（仅进程内存，随 PTY 生命周期）
  let usage = { used: 0, cost: 0, cr: 0, cc: 0, it: 0, ot: 0 };

  const nextEventId = () => `mock-${nonce.slice(0, 4)}-${++eventSeq}`;
  const nextToolUseId_ = () => `toolu_${nonce.slice(0, 6)}_${++toolUseSeq}`;
  // message_id 必须全局唯一（含进程随机 nonce）：桥接进程随会话重拉/服务重启会重建，
  // 若计数器从 1 重新开始（msg-1…），同一个会话里新一轮回复会与旧消息的 message_id 撞车，
  // 客户端按 message_id 分组渲染 → 新回复被并入旧气泡或直接吞掉（表现为“模型不回复”）。
  // 真实 sessionDae CLI 的 message_id 同样全局唯一。
  const nextMsgId = () => `msg-${nonce.slice(0, 6)}-${++msgSeq}`;
  function EmitEvent_(event) {
    const payload = { id: nextEventId(), time: Date.now(), metadata: {}, ...event };
    out(Osc_("9997", B64Json_(payload)));
  }
  function EmitStatus_(status, extra = {}) {
    const fields = {
      status,
      bg: 0,
      agents: 0,
      process_nonce: nonce,
      run_rev: runRev,
      turn: currentTurn,
      submission_ids: B64Json_([]),
      cli_pid: pid,
      semantic_submit: 0,
      semantic_interrupt: 0,
      atomic_submit: 0,
      ...extra,
    };
    out(Osc_("9998", Object.entries(fields).map(([k, v]) => `${k}=${v}`).join(";")));
  }
  function EmitContext_() {
    // cost 需保留足够精度（单轮费用常在 1e-5 量级，4 位小数会被截成 0）；用 8 位小数并去掉多余 0。
    const payload = `limit=${CONTEXT_LIMIT};used=${usage.used};cost=${Number(usage.cost.toFixed(8))};cr=${usage.cr};cc=${usage.cc};it=${usage.it};ot=${usage.ot}`;
    out(Osc_("9999", payload));
  }
  function Prompt_() { out("\r\n\x1b[36m>\x1b[0m "); }

  function BuildReply_(text, seq) {
    const model = args.model || "(默认模型)";
    const effort = args.effort || "(默认)";
    return [
      `这是 mock-cli 的回复（第 ${seq} 轮）。`,
      "",
      `- 收到你的消息：\`${text.replace(/`/g, "'").slice(0, 120)}\``,
      `- 模型：${model}；思考强度：${effort}`,
      `- 会话：${args.session_id || args.resume || "(新会话)"}`,
      "",
      "```js",
      "console.log(\"hello from mock-cli\");",
      "```",
      "",
      "公式示例：$E = mc^2$",
      "",
      "完成。",
    ].join("\n");
  }

  function FinishTurn_(interrupted = false) {
    if (streamTimer) { clearTimeout(streamTimer); streamTimer = null; }
    liveAbort = null;
    const full = interrupted ? `${streamText}\n\n> 已中断。` : streamReplyFull;
    EmitEvent_({
      type: "assistant_message",
      message_id: streamMsgId || nextMsgId(),
      status: "complete",
      content: { text: full, ...(streamThinking ? { thinking: streamThinking } : {}) },
    });
    out("\r\n");
    // 离线演示模式的近似用量（实时模式走 RunLiveAgent_ 内的真实 usage 累计）。
    usage.used = Math.min(CONTEXT_LIMIT, usage.used + Math.ceil((streamText.length + full.length) / 3) + 120);
    usage.it += Math.ceil(streamText.length / 3) + 60;
    usage.ot += Math.ceil(full.length / 3) + 40;
    usage.cost = Number((usage.cost + 0.00012).toFixed(6));
    EmitContext_();
    running = false;
    streamText = "";
    streamThinking = "";
    streamReplyFull = "";
    runRev += 1;
    EmitStatus_("idle");
    Prompt_();
  }

  /** 把一次 SSE 数据块解析成事件（供 ConsumeSse_ 调用）。round 保存当前这一轮 API 响应的状态。 */
  function HandleSseData_(data, round) {
    if (!data || data === "[DONE]") return;
    let ev;
    try { ev = JSON.parse(data); } catch { return; }
    if (ev.type === "message_start" && ev.message) {
      if (ev.message.usage) Object.assign(round.usage, ev.message.usage);
      return;
    }
    if (ev.type === "content_block_start" && ev.content_block) {
      const idx = Number.isInteger(ev.index) ? ev.index : 0;
      const cb = ev.content_block;
      if (cb.type === "text") round.blocks.set(idx, { kind: "text" });
      else if (cb.type === "thinking") round.blocks.set(idx, { kind: "thinking" });
      else if (cb.type === "tool_use") {
        round.blocks.set(idx, { kind: "tool_use" });
        round.toolBlocks.push({
          index: idx,
          id: typeof cb.id === "string" && cb.id ? cb.id : nextToolUseId_(),
          name: cb.name || "",
          // 流式响应里 content_block_start 的 input 通常是占位 {}，真实参数在 input_json_delta 中。
          initial_input: cb.input && typeof cb.input === "object" && Object.keys(cb.input).length > 0 ? cb.input : null,
          json: "",
        });
      }
      return;
    }
    if (ev.type === "content_block_delta" && ev.delta) {
      const d = ev.delta;
      const idx = Number.isInteger(ev.index) ? ev.index : -1;
      const blk = round.blocks.get(idx);
      if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
        round.text += d.text;
        streamText = round.text;
        EmitEvent_({
          type: "assistant_message",
          message_id: round.msgId,
          status: "streaming",
          content: { text: d.text },
        });
        out(d.text);
      } else if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
        round.thinking += d.thinking;
        streamThinking = round.thinking;
        EmitEvent_({
          type: "assistant_message",
          message_id: round.msgId,
          status: "streaming",
          content: { text: "", thinking: d.thinking },
        });
      } else if (d.type === "signature_delta" && typeof d.signature === "string") {
        round.thinkingSignature += d.signature;
      } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
        let tb = null;
        if (blk && blk.kind === "tool_use") tb = round.toolBlocks.find((t) => t.index === idx) || null;
        if (!tb) tb = round.toolBlocks[round.toolBlocks.length - 1] || null; // 网关省略 content_block_start 时兜底
        if (tb) tb.json += d.partial_json;
      }
      return;
    }
    if (ev.type === "message_delta") {
      if (ev.delta && typeof ev.delta.stop_reason === "string") round.stop_reason = ev.delta.stop_reason;
      if (ev.usage) Object.assign(round.usage, ev.usage);
      return;
    }
    if (ev.type === "message_stop") return;
    if (ev.type === "error" && ev.error) {
      throw new Error(ev.error.message || JSON.stringify(ev.error));
    }
  }

  /** 读取 SSE 响应体并逐事件处理（Anthropic Messages API stream）。 */
  async function ConsumeSse_(body, round) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of chunk.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          HandleSseData_(trimmed.slice(5).trim(), round);
        }
      }
    }
  }

  function NewLiveRound_() {
    const round = {
      msgId: nextMsgId(),
      text: "",
      thinking: "",
      thinkingSignature: "",
      toolBlocks: [],
      blocks: new Map(),
      stop_reason: "",
      usage: {},
    };
    streamMsgId = round.msgId;
    streamText = "";
    streamThinking = "";
    return round;
  }

  function BuildLiveMessages_() {
    const MAX_HISTORY = 60;
    if (liveHistory.length <= MAX_HISTORY) return liveHistory;
    let start = liveHistory.length - MAX_HISTORY;
    while (start > 0 && !(liveHistory[start].role === "user" && typeof liveHistory[start].content === "string")) start++;
    return start >= liveHistory.length ? liveHistory.slice(-MAX_HISTORY) : liveHistory.slice(start);
  }

  function ParseToolInput_(tb) {
    const raw = String(tb.json || "").trim();
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && Object.keys(parsed).length > 0) return parsed;
      } catch { /* invalid json → fall through to initial_input */ }
    }
    if (tb.initial_input && typeof tb.initial_input === "object") return tb.initial_input;
    return {};
  }

  /** 实时模式单轮 API 请求（stream:true；兼容网关返回完整 JSON 的情况）。 */
  async function FetchLiveRound_(round, signal, opts = {}) {
    const headers = { "content-type": "application/json", "anthropic-version": "2023-06-01" };
    if (LIVE_TOKEN) {
      headers["x-api-key"] = LIVE_TOKEN;
      headers["authorization"] = `Bearer ${LIVE_TOKEN}`;
    }
    const body = {
      model: CLEAN_MODEL,
      max_tokens: 8192,
      stream: true,
      system: LIVE_SYSTEM_PROMPT,
      messages: BuildLiveMessages_(),
    };
    if (opts.final === true) {
      // 达到工具步数上限后的收尾请求：不给工具，并通过 system 追加收尾指令，要求模型直接作答。
      body.system = `${LIVE_SYSTEM_PROMPT}\n\n【收尾模式】本轮工具调用已达到上限（${opts.steps ?? LIVE_MAX_STEPS} 步），不能再调用任何工具。请直接基于已获取的信息给出完整、独立的最终回答。`;
    } else {
      body.tools = LIVE_TOOL_DEFINITIONS;
    }
    const resp = await fetch(`${LIVE_BASE}/v1/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!resp.ok) {
      const errText = (await resp.text().catch(() => "")).slice(0, 300);
      throw new Error(`HTTP ${resp.status}${errText ? "：" + errText : ""}`);
    }
    const ctype = String(resp.headers.get("content-type") || "");
    if (ctype.includes("text/event-stream") && resp.body) {
      await ConsumeSse_(resp.body, round);
      return;
    }
    // 部分网关忽略 stream 参数，返回完整 JSON（content: [{type:"thinking"|"text"|"tool_use", ...}]）
    const json = await resp.json();
    if (json && json.usage) round.usage = { ...round.usage, ...json.usage };
    if (json && typeof json.stop_reason === "string") round.stop_reason = json.stop_reason;
    const blocks = Array.isArray(json?.content) ? json.content : [];
    let fullText = "";
    let fullThink = "";
    for (const b of blocks) {
      if (b.type === "text" && typeof b.text === "string") {
        fullText += b.text;
      } else if (b.type === "thinking" && typeof b.thinking === "string") {
        fullThink += b.thinking;
        if (typeof b.signature === "string") round.thinkingSignature += b.signature;
      } else if (b.type === "tool_use") {
        round.toolBlocks.push({
          index: round.toolBlocks.length,
          id: typeof b.id === "string" && b.id ? b.id : nextToolUseId_(),
          name: b.name || "",
          initial_input: b.input && typeof b.input === "object" ? b.input : {},
          json: "",
        });
      }
    }
    if (fullThink) {
      round.thinking = fullThink;
      streamThinking = fullThink;
      EmitEvent_({ type: "assistant_message", message_id: round.msgId, status: "streaming", content: { text: "", thinking: fullThink } });
    }
    if (fullText) {
      round.text = fullText;
      streamText = fullText;
      EmitEvent_({ type: "assistant_message", message_id: round.msgId, status: "streaming", content: { text: fullText } });
      out(fullText);
    }
  }

  function EmitRoundComplete_(round) {
    if (!round.text && !round.thinking) return;
    EmitEvent_({
      type: "assistant_message",
      message_id: round.msgId,
      status: "complete",
      content: { text: round.text, ...(round.thinking ? { thinking: round.thinking } : {}) },
    });
    out("\r\n");
  }

  /** 把这一轮 API 响应的真实 token 用量计入会话累计与费用（价目表同 pricing.json）。 */
  function AccumulateRoundUsage_(round) {
    const u = round.usage || {};
    const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
    const has_usage = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
      .some((k) => u[k] !== undefined && u[k] !== null && Number.isFinite(Number(u[k])));
    let it, ot, cr, cc;
    if (has_usage) {
      it = num(u.input_tokens, 0);
      ot = num(u.output_tokens, 0);
      cr = num(u.cache_read_input_tokens, 0);
      cc = num(u.cache_creation_input_tokens, 0);
    } else {
      const approx = Math.ceil((round.text.length + round.thinking.length) / 3);
      it = approx + 60;
      ot = Math.ceil(round.text.length / 3) + 40;
      cr = 0;
      cc = 0;
    }
    usage.it += it;
    usage.ot += ot;
    usage.cr += cr;
    usage.cc += cc;
    // 上下文占用 ≈ 最后一轮完整 prompt（未缓存输入 + 缓存读 + 缓存写）+ 本轮输出
    usage.used = Math.min(CONTEXT_LIMIT, it + cr + cc + ot);
    const price = ResolveModelPricing_(pricing_table, CLEAN_MODEL);
    const turn_cost = ComputeTurnCostUsd_(price, { input_tokens: it, cache_read_input_tokens: cr, cache_creation_input_tokens: cc, output_tokens: ot });
    usage.cost = Number((usage.cost + turn_cost).toFixed(8));
  }

  function AppendAssistantHistory_(round) {
    const blocks = [];
    // 只有带 signature 的 thinking 块才回传（Anthropic 协议要求 thinking 原样回传签名）。
    if (round.thinking && round.thinkingSignature) blocks.push({ type: "thinking", thinking: round.thinking, signature: round.thinkingSignature });
    if (round.text) blocks.push({ type: "text", text: round.text });
    for (const tb of round.toolBlocks) blocks.push({ type: "tool_use", id: tb.id, name: tb.name, input: ParseToolInput_(tb) });
    if (blocks.length === 0) return;
    liveHistory.push({ role: "assistant", content: blocks.length === 1 && blocks[0].type === "text" ? round.text : blocks });
  }

  async function RunOneTool_(tool, signal) {
    EmitEvent_({
      type: "tool_call",
      status: "complete",
      content: { tool_use_id: tool.id, tool_name: tool.name, tool_args: tool.input },
    });
    let result = "";
    let is_error = false;
    try {
      const out_text = await ExecuteTool_(tool.name, tool.input, {
        cwd: SESSION_CWD,
        shell: LIVE_SHELL,
        read_only: LIVE_READ_ONLY,
        skills: LIVE_SKILLS,
        session_id: args.session_id || "",
        signal,
        on_child: (child) => { liveToolChild = child; },
      });
      result = String(out_text ?? "");
    } catch (err) {
      if (liveAborted || signal.aborted || err?.name === "AbortError") throw err;
      is_error = true;
      result = `<tool_use_error>${err?.message || String(err)}</tool_use_error>`;
    } finally {
      liveToolChild = null;
    }
    const max_chars = tool.name === "Skill" ? SKILL_TOOL_RESULT_MAX_CHARS : TOOL_RESULT_MAX_CHARS;
    if (result.length > max_chars) {
      result = result.slice(0, max_chars) + `\n…（结果过长，已截断到 ${max_chars} 字符）`;
    }
    EmitEvent_({ type: "tool_result", content: { tool_use_id: tool.id, tool_result: result } });
    return { type: "tool_result", tool_use_id: tool.id, content: result, ...(is_error ? { is_error: true } : {}) };
  }

  function FinishLiveTurn_() {
    liveAbort = null;
    liveAborted = false;
    liveToolChild = null;
    running = false;
    streamText = "";
    streamThinking = "";
    streamReplyFull = "";
    EmitContext_();
    runRev += 1;
    EmitStatus_("idle");
    Prompt_();
  }

  /** 实时模式的代理循环：模型 → tool_use → 本地执行 → tool_result → 继续，直到模型给出最终回复。 */
  async function RunLiveAgent_(signal) {
    const history_len_before = liveHistory.length - 1; // 最后一条是本轮 user 消息
    let round = NewLiveRound_();
    let hit_cap = false;
    try {
      for (let step = 0; ; step++) {
        const final_mode = hit_cap;
        await FetchLiveRound_(round, signal, final_mode ? { final: true, steps: LIVE_MAX_STEPS } : {});
        if (liveAborted || signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        if (final_mode) {
          // 收尾请求：忽略模型万一仍返回的 tool_use，只收文本；没有文本时给出明确提示。
          round.toolBlocks = [];
          AccumulateRoundUsage_(round);
          if (!round.text) {
            const fallback = `本轮工具调用已达到上限（${LIVE_MAX_STEPS} 步），模型没有返回最终回答。可以继续发送「继续」让我接着总结。`;
            EmitEvent_({
              type: "assistant_message",
              message_id: round.msgId,
              status: "complete",
              content: { text: fallback, ...(round.thinking ? { thinking: round.thinking } : {}) },
            });
            out("\r\n" + fallback);
            round.text = fallback;
          } else {
            EmitRoundComplete_(round);
          }
          AppendAssistantHistory_(round);
          break;
        }
        EmitRoundComplete_(round);
        AccumulateRoundUsage_(round);
        const tool_calls = round.toolBlocks.map((tb) => ({ id: tb.id, name: tb.name, input: ParseToolInput_(tb) }));
        if (tool_calls.length === 0) {
          AppendAssistantHistory_(round);
          break;
        }
        if (step >= LIVE_MAX_STEPS) {
          // 达到步数上限：这一轮的 tool_use 不执行、也不写入历史（避免留下没有 tool_result 的 tool_use），
          // 下一轮以「收尾模式」再请求一次模型，强制它直接输出最终回答。
          hit_cap = true;
          round = NewLiveRound_();
          continue;
        }
        AppendAssistantHistory_(round);
        const results = [];
        for (const tc of tool_calls) {
          const r = await RunOneTool_(tc, signal);
          if (liveAborted || signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
          results.push(r);
        }
        liveHistory.push({ role: "user", content: results });
        round = NewLiveRound_();
      }
      FinishLiveTurn_();
    } catch (err) {
      if (liveAborted || signal.aborted || err?.name === "AbortError") {
        const partial_text = round.text ? `${round.text}\n\n> 已中断。` : "> 已中断。";
        EmitEvent_({
          type: "assistant_message",
          message_id: round.msgId,
          status: "complete",
          content: { text: partial_text, ...(round.thinking ? { thinking: round.thinking } : {}) },
        });
        out("\r\n");
        liveHistory.length = history_len_before; // 丢弃本轮未完成的对话，避免下次请求上下文不完整
        FinishLiveTurn_();
        return;
      }
      const msg = err && err.name === "TimeoutError" ? "请求超时" : (err?.message || String(err));
      console.error(`[mock-cli live] ${msg}`);
      // 把失败原因作为助手消息显示在气泡里，便于用户直接看到（如 401 key 无效 / 网关不可达）
      liveHistory.length = history_len_before; // 失败的这一轮不进入历史
      streamMsgId = round.msgId || nextMsgId();
      streamThinking = "";
      streamReplyFull = `⚠️ 调用模型失败：${msg}`;
      EmitEvent_({ type: "assistant_message", message_id: streamMsgId, status: "complete", content: { text: streamReplyFull } });
      out(streamReplyFull);
      FinishLiveTurn_();
    }
  }

  /** 实时模式：启动一轮本地代理（调用网关 + 本地工具循环），把回复流式写入气泡事件。 */
  function StartLiveTurn_(text) {
    streamMsgId = nextMsgId();
    streamText = "";
    streamThinking = "";
    streamReplyFull = "";
    liveAborted = false;
    liveHistory.push({ role: "user", content: text });
    const ac = new AbortController();
    liveAbort = ac;
    void RunLiveAgent_(ac.signal);
  }

  function StartTurn_(text) {
    if (running) return; // 运行中忽略新的提交（Ctrl-C 可中断）
    running = true;
    turnSeq += 1;
    runRev += 1;
    currentTurn = `turn-${turnSeq}`;
    EmitStatus_("running");
    EmitEvent_({ type: "user_message", content: { text } });

    if (text === "/help") {
      streamMsgId = nextMsgId();
      streamReplyFull = "可用演示命令：\n- `/dialog` 打开一个选择对话框\n- `/tool` 演示工具调用卡片\n- `/slow` 切换慢速流式\n- `/error` 演示错误事件\n- `/clear` 清屏重置\n- 其它任意文本 → 普通流式回复";
      streamText = "";
      StreamReply_();
      return;
    }
    if (text === "/slow") {
      slowMode = !slowMode;
      streamMsgId = nextMsgId();
      streamReplyFull = slowMode ? "已切换为慢速流式（约 90ms/片）。" : "已切换为普通流式（约 25ms/片）。";
      streamText = "";
      StreamReply_();
      return;
    }
    if (text === "/clear") {
      out("\x1b[2J\x1b[H");
      running = false;
      runRev += 1;
      EmitStatus_("idle");
      Prompt_();
      return;
    }
    if (text === "/error") {
      EmitEvent_({ type: "error", content: { message: "mock-cli 演示错误（/error）" } });
      running = false;
      runRev += 1;
      EmitStatus_("error");
      setTimeout(() => {
        runRev += 1;
        EmitStatus_("idle");
        Prompt_();
      }, 600);
      return;
    }
    if (text === "/dialog") {
      const request_id = `dlg-${nonce.slice(0, 4)}-${turnSeq}`;
      const options = [
        { label: "选项 A：继续", value: "a" },
        { label: "选项 B：稍后", value: "b" },
        { label: "选项 C：跳过", value: "c" },
      ];
      pendingDialog = { request_id, options };
      streamMsgId = nextMsgId();
      EmitEvent_({
        type: "tui_dialog",
        content: {
          status: "open",
          request_id,
          kind: "question",
          title: "Mock 选择",
          body: "这是 mock-cli 发出的 interactive 提问，请选择一个选项（数字键 1-3）。",
          options,
          multi_select: false,
          question_index: 0,
        },
      });
      out("\r\n\x1b[33m[mock-cli] 等待对话框回答（1-3）…\x1b[0m\r\n");
      return;
    }
    if (text === "/tool") {
      const tool_use_id = `toolu_mock_${turnSeq}`;
      EmitEvent_({
        type: "tool_call",
        status: "complete",
        content: { tool_use_id, tool_name: "Bash", tool_args: { command: "echo mock-tool-ok" } },
      });
      EmitEvent_({
        type: "tool_result",
        content: { tool_use_id, tool_result: "mock-tool-ok" },
      });
    }
    if (LIVE_AVAILABLE) {
      // 实时模式（MOCK_CLI_LIVE=1）：真实调用配置的模型网关
      StartLiveTurn_(text);
      return;
    }
    streamMsgId = nextMsgId();
    streamReplyFull = BuildReply_(text, turnSeq);
    streamText = "";
    StreamReply_();
  }

  function StreamReply_() {
    let sent = 0;
    const full = streamReplyFull;
    const chunkSize = 6;
    const delay = slowMode ? 90 : 25;
    streamMsgId = streamMsgId || nextMsgId();
    const step = () => {
      if (!running) return;
      if (sent >= full.length) { FinishTurn_(false); return; }
      const piece = full.slice(sent, sent + chunkSize);
      sent += chunkSize;
      streamText += piece;
      EmitEvent_({
        type: "assistant_message",
        message_id: streamMsgId,
        status: "streaming",
        content: { text: piece },
      });
      out(piece);
      streamTimer = setTimeout(step, delay);
    };
    step();
  }

  function AnswerDialog_(index) {
    if (!pendingDialog) return false;
    const choice = pendingDialog.options[index];
    if (!choice) return true;
    const { request_id, options } = pendingDialog;
    pendingDialog = null;
    EmitEvent_({
      type: "tui_dialog",
      content: {
        status: "closed",
        request_id,
        kind: "question",
        title: "Mock 选择",
        options,
      },
    });
    streamText = "";
    streamReplyFull = `已选择：${choice.label}（value=${choice.value}）。`;
    StreamReply_();
    return true;
  }

  function Interrupt_() {
    if (pendingDialog) {
      const { request_id } = pendingDialog;
      pendingDialog = null;
      EmitEvent_({ type: "tui_dialog", content: { status: "closed", request_id } });
      running = false;
      runRev += 1;
      EmitStatus_("idle");
      out("\r\n\x1b[33m[mock-cli] 对话框已取消。\x1b[0m\r\n");
      Prompt_();
      return;
    }
    if (running) {
      out("\r\n\x1b[33m[mock-cli] 中断当前回复。\x1b[0m");
      if (liveAbort) {
        liveAborted = true;
        try { liveAbort.abort(); } catch { /* ignore */ } // 正在执行的工具子进程由 abort 监听器结束进程树
        return; // RunLiveAgent_ 的 catch 分支负责发 complete 收尾并回到 idle
      }
      FinishTurn_(true);
      return;
    }
    out("\r\n\x1b[90m[mock-cli] 空闲状态（Ctrl-D 退出）。\x1b[0m\r\n");
    Prompt_();
  }

  function HandleLine_() {
    const text = line.trim();
    line = "";
    out("\r\n");
    if (!text) { Prompt_(); return; }
    StartTurn_(text);
  }

  function OnText_(chunk) {
    // 去掉 CSI / OSC 控制序列（方向键、括号粘贴标记等），残留半截序列留到下一块。
    let s = chunk;
    // 处理 \r\n 统一为 \r
    s = s.replace(/\r\n/g, "\r");
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const code = ch.charCodeAt(0);
      if (ch === "\x1b") {
        // 跳过转义序列：CSI (ESC [ ... final) 或 单独 ESC
        if (s[i + 1] === "[") {
          i += 2;
          while (i < s.length && !/[A-Za-z~]/.test(s[i])) i++;
        }
        continue;
      }
      if (ch === "\x03") { Interrupt_(); continue; } // Ctrl-C
      if (ch === "\x04") { // Ctrl-D：空行退出
        if (!line && !running && !pendingDialog) { Cleanup_(); process.exit(0); }
        continue;
      }
      if (ch === "\x15") { // Ctrl-U 清行
        if (!running && !pendingDialog && line) { out("\r\x1b[K\x1b[36m>\x1b[0m "); line = ""; }
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (running || pendingDialog) continue;
        HandleLine_();
        continue;
      }
      if (ch === "\x7f" || ch === "\b") {
        if (!running && !pendingDialog && line.length > 0) {
          line = line.slice(0, -1);
          out("\b \b");
        }
        continue;
      }
      if (code < 32) continue;
      if (pendingDialog) {
        // 数字直选（服务端 dialog-response 对 <=9 个选项发 "'1'..'9'" 单键）
        if (code >= 49 && code <= 57) { AnswerDialog_(Number(ch) - 1); }
        continue;
      }
      if (running) continue; // 运行中忽略输入（可 Ctrl-C 中断）
      line += ch;
      out(ch);
    }
  }

  function Cleanup_() {
    if (streamTimer) { clearTimeout(streamTimer); streamTimer = null; }
    if (liveAbort) { try { liveAbort.abort(); } catch { /* ignore */ } liveAbort = null; }
    try { process.stdin.setRawMode?.(false); } catch { /* ignore */ }
  }

  process.on("SIGINT", () => { Cleanup_(); process.exit(0); });
  process.on("SIGTERM", () => { Cleanup_(); process.exit(0); });

  try { if (process.stdin.isTTY) process.stdin.setRawMode(true); } catch { /* ignore */ }
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => OnText_(String(chunk)));
  process.stdin.on("end", () => { Cleanup_(); process.exit(0); });
  process.stdin.resume();

  const mode_label = LIVE_AVAILABLE
    ? `live → ${LIVE_BASE} · 模型 ${CLEAN_MODEL} · 本地工具已启用${LIVE_READ_ONLY ? "（只读）" : ""}`
    : "离线演示（设置 MOCK_CLI_LIVE=1 可直连配置的模型网关）";
  out(`\x1b[1msessionDae CLI bridge\x1b[0m ${VERSION_LINE} — ${mode_label}，输入 /help 查看命令\r\n`);
  EmitContext_();
  runRev += 1;
  EmitStatus_("idle");
  Prompt_();
}

// 仅作为入口执行（被单测 import 时不自动启动交互循环）。
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
const is_entry = (() => {
  try {
    return process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch { return false; }
})();
if (is_entry) Main_();
