// sessionDae/cli/src/app/print.mjs
//
// 单次模式（-p/--print）：不进入交互循环，运行 Agent 一轮后输出结果（text / json / stream-json）。
// 不输出 PTY OSC 帧，适合脚本、管道与服务端无头调用。

import { CleanModelId_, NormalizePermissionMode_ } from "../config.mjs";
import { CliSessionStore } from "../session/store.mjs";
import { AgentRunner } from "../agent/loop.mjs";
import { PrepareTeamSession_ } from "../team/session.mjs";
import { IsAbortError_ } from "../agent/client.mjs";
import { PermissionManager } from "../tools/permissions.mjs";
import { NormalizeRoots_ } from "../tools/paths.mjs";
import { CreateMcpManager_ } from "../mcp/client.mjs";
import { randomUUID } from "node:crypto";

function ReadAllStdin_() {
  return new Promise((resolve) => {
    let data = "";
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => { data += String(chunk); });
      process.stdin.on("end", () => resolve(data));
      process.stdin.on("error", () => resolve(data));
      process.stdin.resume();
    } catch {
      resolve("");
    }
  });
}

function EmitLine_(obj, stdout) {
  stdout.write(JSON.stringify(obj) + "\n");
}

/**
 * @returns {Promise<number>} 进程退出码（0 成功 / 1 失败）
 */
export async function RunPrint_(config, args = {}, { stdout = process.stdout, stderr = process.stderr } = {}) {
  let prompt = String(args?.prompt || "").trim();
  if (!prompt && !process.stdin.isTTY) {
    prompt = (await ReadAllStdin_()).trim();
  }
  if (!prompt) {
    stderr.write("sessionDae: 没有输入提示词（用法：sessiondae -p \"prompt\"）\n");
    return 1;
  }

  const output_format = config.output_format || "text";
  const started_at = Date.now();

  const store = new CliSessionStore({
    sessions_dir: config.sessions_dir,
    persistence: !config.no_session_persistence,
  });
  let session_info;
  try {
    if (config.resume_arg) {
      session_info = store.Resume(config.resume_arg);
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
  } catch (err) {
    stderr.write(`sessionDae: ${err?.message || err}\n`);
    return 1;
  }

  if (session_info.resumed) {
    const meta = store.GetMeta() || {};
    if (!String(args?.model || "").trim() && meta.model) {
      config.model = meta.model;
      config.api_model = CleanModelId_(meta.model);
    }
    if (!String(args?.effort || "").trim() && meta.effort) config.effort = meta.effort;
    if (!String(args?.thinking || "").trim() && meta.thinking) config.thinking = meta.thinking;
    if (!String(args?.permission_mode || "").trim() && !args?.bypass && meta.permission_mode) {
      config.permission_mode = NormalizePermissionMode_(meta.permission_mode, config.permission_mode);
    }
  }
  store.UpdateMeta({
    model: config.model,
    effort: config.effort,
    thinking: config.thinking,
    permission_mode: config.permission_mode,
  });

  const roots = NormalizeRoots_(config.cwd, config.add_dirs);
  const permission = new PermissionManager({
    mode: config.permission_mode,
    allow_bypass_toggle: false,
    allow_rules: config.permission_allow,
    deny_rules: config.permission_deny,
    roots,
    ask: null, // 非交互模式：需要确认的操作默认拒绝
  });
  let mcp = null;
  try {
    mcp = await CreateMcpManager_({ config, logger: null });
  } catch (err) {
    stderr.write(`sessionDae: ${err?.message || err}\n`);
    return 1;
  }
  if (config.verbose || process.env.SESSIONDAE_CLI_DEBUG) {
    for (const w of mcp.Warnings_?.() || []) stderr.write(`[mcp] ${w}\n`);
  }
  // 团队会话：准备团队上下文（失败降级为普通会话并告警），随后构造带团队工具/提示的 runner
  const team_session = await PrepareTeamSession_(config, { stderr });
  const runner = new AgentRunner({ config, session: store, permission, mcp });
  runner.LoadFromSession_();
  const session_id = store.GetId();

  if (output_format === "stream-json") {
    EmitLine_({
      type: "system",
      subtype: "init",
      session_id,
      model: config.model,
      cwd: config.cwd,
      tools: runner.tool_defs.map((t) => t.name),
      permissionMode: permission.Mode_(),
      ...(config.mcp_config_raw
        ? { mcp_servers: (mcp.servers || []).map((s) => ({ name: s.name, status: "connected" })) }
        : {}),
      ...(config.json_schema ? { json_schema: config.json_schema } : {}),
    }, stdout);
  }

  const hooks = {};
  if (output_format === "stream-json") {
    if (config.include_partial_messages) {
      hooks.onSseEvent = (ev) => {
        if (!ev || typeof ev !== "object") return;
        EmitLine_({
          type: "stream_event",
          event: ev,
          session_id,
          parent_tool_use_id: null,
          uuid: randomUUID(),
        }, stdout);
      };
    }
    hooks.onRoundComplete = ({ message_id, text, thinking, tool_calls }) => {
      const content = [];
      if (thinking) content.push({ type: "thinking", thinking });
      if (text) content.push({ type: "text", text });
      for (const tc of Array.isArray(tool_calls) ? tool_calls : []) {
        content.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.input ?? {} });
      }
      if (content.length === 0) return;
      EmitLine_({
        type: "assistant",
        message: { id: message_id, type: "message", role: "assistant", content },
        session_id,
      }, stdout);
    };
    hooks.onToolResult = ({ id, result, is_error }) => {
      EmitLine_({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: result, ...(is_error ? { is_error: true } : {}) }],
        },
        session_id,
      }, stdout);
    };
  }

  const emitResult_ = (payload) => {
    if (output_format === "stream-json") EmitLine_(payload, stdout);
    else if (output_format === "json") stdout.write(JSON.stringify(payload) + "\n");
  };

  try {
    const result = await runner.RunTurn(prompt, {
      hooks,
      make_msg_id: () => `msg-${session_id.slice(0, 6)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    });
    const usage = runner.GetUsageRaw_();
    const hit_cap = !!result.hit_cap;
    const result_payload = {
      type: "result",
      subtype: hit_cap ? "error_max_turns" : "success",
      is_error: hit_cap,
      duration_ms: Date.now() - started_at,
      num_turns: result.rounds,
      result: result.text || "",
      session_id,
      total_cost_usd: runner.usage.cost,
      usage: {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cache_read_input_tokens: usage.cache_read_input_tokens,
        cache_creation_input_tokens: usage.cache_creation_input_tokens,
      },
      ...(result.structured_output !== undefined ? { structured_output: result.structured_output } : {}),
    };
    emitResult_(result_payload);
    if (output_format === "text") {
      const text = String(result.text || "");
      if (text) stdout.write(text.endsWith("\n") ? text : text + "\n");
      else if (result.structured_output !== undefined) {
        stdout.write(JSON.stringify(result.structured_output) + "\n");
      }
      if (hit_cap) stderr.write(`sessionDae: 已达到工具调用轮次上限（--max-turns）\n`);
    }
    try { await team_session?.runtime?.Dispose_?.(); } catch { /* ignore */ }
    try { await mcp?.Close_?.(); } catch { /* ignore */ }
    return hit_cap ? 1 : 0;
  } catch (err) {
    const aborted = IsAbortError_(err);
    const message = aborted ? "已中断" : (err?.message || String(err));
    const result_payload = {
      type: "result",
      subtype: aborted ? "interrupted" : (err?.subtype || "error"),
      is_error: true,
      duration_ms: Date.now() - started_at,
      num_turns: err?.rounds || 0,
      result: message,
      session_id,
      total_cost_usd: runner.usage.cost,
      usage: (() => {
        const u = runner.GetUsageRaw_();
        return {
          input_tokens: u.input_tokens,
          output_tokens: u.output_tokens,
          cache_read_input_tokens: u.cache_read_input_tokens,
          cache_creation_input_tokens: u.cache_creation_input_tokens,
        };
      })(),
    };
    if (output_format === "text") stderr.write(`sessionDae: ${message}\n`);
    else emitResult_(result_payload);
    try { await team_session?.runtime?.Dispose_?.(); } catch { /* ignore */ }
    try { await mcp?.Close_?.(); } catch { /* ignore */ }
    return 1;
  }
}
