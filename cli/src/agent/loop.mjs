// sessionDae/cli/src/agent/loop.mjs
//
// Agent 循环：Messages API 流式请求 → 工具调用 → tool_result → 下一轮 → 最终回答。
// 负责：多轮历史、步数上限收尾、token/费用统计、上下文压缩、会话持久化、取消/失败回滚。

import { randomUUID } from "node:crypto";
import { CleanModelId_ } from "../config.mjs";
import { ExecuteTool_ } from "../tools/registry.mjs";
import { BuildToolDefinitions_ } from "../tools/registry.mjs";
import { DetectShell_ } from "../tools/bash.mjs";
import { RuleMatchesToolName_ } from "../tools/permissions.mjs";
import { BuildSystemPrompt_ } from "./prompt.mjs";
import { CreateMessagesClient_, IsAbortError_, ApplySseEvent_ } from "./client.mjs";
import { ComputeTurnCostUsd_, ResolveModelPricing_ } from "../pricing.mjs";
import {
  STRUCTURED_OUTPUT_TOOL_NAME,
  STRUCTURED_OUTPUT_PROMPT,
  STRUCTURED_OUTPUT_SUCCESS_TEXT,
  CreateStructuredOutputToolDefinition_,
  ValidateStructuredOutput_,
} from "./structured-output.mjs";

const TOOL_RESULT_MAX_CHARS = 30_000;
const SKILL_RESULT_MAX_CHARS = 300_000;
const COMPACT_SUMMARY_MAX_TOKENS = 2000;

function AbortError_() {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

function IsPlainUserMessage_(msg) {
  if (!msg || msg.role !== "user") return false;
  if (typeof msg.content === "string") return true;
  if (Array.isArray(msg.content)) return !msg.content.some((b) => b && b.type === "tool_result");
  return false;
}

function SerializeForSummary_(messages, max_chars = 60_000) {
  const parts = [];
  let used = 0;
  for (const msg of messages) {
    const role = msg?.role === "assistant" ? "助手" : "用户";
    let body = "";
    if (typeof msg?.content === "string") {
      body = msg.content;
    } else if (Array.isArray(msg?.content)) {
      const chunks = [];
      for (const b of msg.content) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "text") chunks.push(b.text || "");
        else if (b.type === "thinking") chunks.push(`[思考] ${String(b.thinking || "").slice(0, 500)}`);
        else if (b.type === "tool_use") chunks.push(`[调用工具 ${b.name}] ${JSON.stringify(b.input ?? {}).slice(0, 500)}`);
        else if (b.type === "tool_result") {
          const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
          chunks.push(`[工具结果${b.is_error ? " 错误" : ""}] ${text.slice(0, 1000)}`);
        }
      }
      body = chunks.join("\n");
    }
    const cleaned = String(body).replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const line = `${role}：${cleaned}`;
    if (used + line.length > max_chars) {
      const room = Math.max(0, max_chars - used);
      if (room > 100) parts.push(line.slice(0, room) + "…");
      break;
    }
    parts.push(line);
    used += line.length + 1;
  }
  return parts.join("\n");
}

export class AgentRunner {
  /**
   * @param {object} opts
   * @param {object} opts.config — BuildCliConfig_ 结果（可变字段：model/api_model/effort/thinking）
   * @param {object} opts.session — CliSessionStore
   * @param {object} [opts.permission] — PermissionManager
   * @param {Function} [opts.tool_executor] — 可注入测试桩
   * @param {object} [opts.client] — 可注入 Messages 客户端
   * @param {object} [opts.mcp] — CreateMcpManager_ 结果
   */
  constructor({ config, session, permission = null, tool_executor = ExecuteTool_, client = null, mcp = null } = {}) {
    this.config = config;
    this.session = session;
    this.permission = permission;
    this.tool_executor = tool_executor;
    this.mcp = mcp;
    this.skills = Array.isArray(config.skills) ? config.skills : [];
    this.shell = DetectShell_();
    this.structured_output_schema = config.json_schema && typeof config.json_schema === "object" && !Array.isArray(config.json_schema)
      ? config.json_schema
      : null;

    const bare_disallowed = [
      ...(Array.isArray(config.disallowed_tools) ? config.disallowed_tools : []),
      ...(Array.isArray(config.agent_def?.disallowed_tools) ? config.agent_def.disallowed_tools : []),
    ].filter((rule) => typeof rule === "string" && rule.trim() && !rule.includes("("));
    const is_excluded = (name) => bare_disallowed.some((rule) => RuleMatchesToolName_(rule, name));

    // 团队会话：已成功准备团队上下文时才注册团队工具 / 注入团队提示
    this.team = config.team_runtime && config.team_info && config.team_runtime.available !== false ? config.team_runtime : null;
    let tool_defs = BuildToolDefinitions_(this.skills, { team_enabled: !!this.team });
    if (Array.isArray(config.builtin_tools_filter)) {
      // --tools "" => 空数组，禁用全部内建工具（含 Skill），但 MCP/StructuredOutput 仍可用
      const allowed_builtin = new Set(config.builtin_tools_filter);
      tool_defs = tool_defs.filter((t) => allowed_builtin.has(t.name));
    }
    const mcp_defs = (this.mcp?.ToolDefinitions_?.() || []).filter((t) => t && t.name && !is_excluded(t.name));
    tool_defs = [...tool_defs, ...mcp_defs].filter((t) => !is_excluded(t.name));
    if (config.agent_def && Array.isArray(config.agent_def.tools) && config.agent_def.tools.length > 0) {
      const allowed = new Set(config.agent_def.tools);
      tool_defs = tool_defs.filter((t) => allowed.has(t.name));
    }
    if (this.structured_output_schema && !is_excluded(STRUCTURED_OUTPUT_TOOL_NAME)) {
      tool_defs.push(CreateStructuredOutputToolDefinition_(this.structured_output_schema));
    }
    this.tool_defs = tool_defs;
    this.system_prompt = BuildSystemPrompt_(config, {
      shell_info: this.shell,
      tools: this.tool_defs,
      extra: { team_prompt: this.team ? (config.team_prompt || "") : "" },
    });
    if (this.structured_output_schema) {
      this.system_prompt = `${this.system_prompt}\n\n${STRUCTURED_OUTPUT_PROMPT}`;
    }
    this.client = client || CreateMessagesClient_({
      base_url: config.base_url,
      token: config.token,
      timeout_ms: Number(process.env.SESSIONDAE_CLI_TIMEOUT_MS) > 0 ? Number(process.env.SESSIONDAE_CLI_TIMEOUT_MS) : 600_000,
    });
    this.messages = [];
    const meta_usage = session?.GetMeta?.()?.usage || {};
    this.usage = {
      it: Number(meta_usage.it) || 0,
      ot: Number(meta_usage.ot) || 0,
      cr: Number(meta_usage.cr) || 0,
      cc: Number(meta_usage.cc) || 0,
      cost: Number(meta_usage.cost) || 0,
      turns: Number(meta_usage.turns) || 0,
    };
    this.context_used = 0;
  }

  LoadFromSession_() {
    const msgs = this.session?.GetMessages?.() || [];
    this.messages = Array.isArray(msgs) ? msgs.map((m) => ({ ...m })) : [];
    this.context_used = this.EstimateMessagesTokens_(this.messages);
    return this.messages.length;
  }

  Model_() { return this.config.model; }
  Effort_() { return this.config.effort; }
  Thinking_() { return this.config.thinking; }
  ContextLimit_() { return this.config.context_limit; }
  ContextUsed_() { return this.context_used; }

  SetModel_(model) {
    const next = String(model || "").trim();
    if (!next) throw new Error("模型不能为空");
    this.config.model = next;
    this.config.api_model = CleanModelId_(next);
    this._PersistMeta_();
    return next;
  }
  SetEffort_(effort) {
    this.config.effort = String(effort || "").trim() || "high";
    this._PersistMeta_();
    return this.config.effort;
  }
  SetThinking_(thinking) {
    this.config.thinking = String(thinking || "").trim() || "disabled";
    this._PersistMeta_();
    return this.config.thinking;
  }

  _PersistMeta_(extra = {}) {
    try {
      this.session?.UpdateMeta?.({
        usage: { ...this.usage },
        model: this.config.model,
        effort: this.config.effort,
        thinking: this.config.thinking,
        ...(this.permission ? { permission_mode: this.permission.Mode_() } : {}),
        ...extra,
      });
    } catch { /* persistence best-effort */ }
  }

  GetUsageRaw_() {
    return {
      input_tokens: this.usage.it,
      output_tokens: this.usage.ot,
      cache_read_input_tokens: this.usage.cr,
      cache_creation_input_tokens: this.usage.cc,
    };
  }

  GetOscUsage_() {
    return {
      limit: this.config.context_limit,
      used: this.context_used,
      cost: this.usage.cost,
      cr: this.usage.cr,
      cc: this.usage.cc,
      it: this.usage.it,
      ot: this.usage.ot,
    };
  }

  ClearHistory_() {
    this.messages = [];
    this.context_used = 0;
    this.session?.ClearMessages?.();
    this._PersistMeta_();
  }

  EstimateMessagesTokens_(messages = this.messages) {
    let chars = 0;
    for (const m of messages) {
      if (!m) continue;
      if (typeof m.content === "string") chars += m.content.length;
      else if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (typeof b?.text === "string") chars += b.text.length;
          else if (typeof b?.thinking === "string") chars += b.thinking.length;
          else if (typeof b?.content === "string") chars += b.content.length;
          else if (b?.input) chars += JSON.stringify(b.input).length;
          else chars += 40;
        }
      }
      chars += 12; // role / framing overhead
    }
    return Math.ceil(chars / 3) + messages.length * 4;
  }

  _ApplyUsage_(usage_obj) {
    if (!usage_obj || typeof usage_obj !== "object") return;
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const input = num(usage_obj.input_tokens);
    const output = num(usage_obj.output_tokens);
    const cache_read = num(usage_obj.cache_read_input_tokens);
    const cache_creation = num(usage_obj.cache_creation_input_tokens);
    if (input === 0 && output === 0 && cache_read === 0 && cache_creation === 0) return;
    this.usage.it += input;
    this.usage.ot += output;
    this.usage.cr += cache_read;
    this.usage.cc += cache_creation;
    const price = ResolveModelPricing_(this.config.pricing_table, this.config.api_model || this.config.model);
    const turn_cost = ComputeTurnCostUsd_(price, {
      input_tokens: input,
      cache_read_input_tokens: cache_read,
      cache_creation_input_tokens: cache_creation,
      output_tokens: output,
    });
    this.usage.cost = Number((this.usage.cost + turn_cost).toFixed(8));
  }

  _RoundContextTokens_(round) {
    const u = round?.usage || {};
    const has = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"]
      .some((k) => u[k] !== undefined && u[k] !== null && Number.isFinite(Number(u[k])));
    if (has) {
      return Math.min(
        this.config.context_limit,
        (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) +
        (Number(u.cache_creation_input_tokens) || 0) + (Number(u.output_tokens) || 0),
      );
    }
    return Math.min(
      this.config.context_limit,
      this.EstimateMessagesTokens_(this.messages) + Math.ceil(((round?.text?.length || 0) + (round?.thinking?.length || 0)) / 3),
    );
  }

  _ParseToolInput_(tb) {
    const raw = String(tb?.json || "").trim();
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch { /* fall through to initial_input */ }
    }
    if (tb?.initial_input && typeof tb.initial_input === "object" && !Array.isArray(tb.initial_input)) return tb.initial_input;
    return {};
  }

  _AppendAssistantRound_(round, { include_tools = true } = {}) {
    const blocks = [];
    if (round.thinking && round.thinkingSignature) {
      blocks.push({ type: "thinking", thinking: round.thinking, signature: round.thinkingSignature });
    }
    if (round.text) blocks.push({ type: "text", text: round.text });
    if (include_tools) {
      for (const tb of round.toolBlocks) {
        blocks.push({ type: "tool_use", id: tb.id, name: tb.name, input: this._ParseToolInput_(tb) });
      }
    }
    if (blocks.length === 0) return;
    this.messages.push({ role: "assistant", content: blocks });
  }

  _ApiMessages_() {
    return this.messages.map((m) => ({ role: m.role, content: m.content }));
  }

  _FindSafeCut_(start_index) {
    for (let i = Math.max(1, start_index); i < this.messages.length; i++) {
      if (IsPlainUserMessage_(this.messages[i])) return i;
    }
    return -1;
  }

  /** 计算当前保留最近消息的切分点（按估算 token 保留约 25%-40% 上下文）。 */
  _PickCompactionCut_() {
    const limit = this.config.context_limit;
    const target_keep = Math.max(500, Math.floor(limit * 0.30));
    let acc = 0;
    let cut = this.messages.length;
    for (let i = this.messages.length - 1; i >= 1; i--) {
      const m = this.messages[i];
      acc += this.EstimateMessagesTokens_([m]);
      cut = i;
      if (acc >= target_keep) break;
    }
    return this._FindSafeCut_(cut);
  }

  async Compact_(signal, hooks = {}, { force = false } = {}) {
    if (this.messages.length <= 2) return { ok: false, reason: "not_enough_messages" };
    const cut = this._PickCompactionCut_();
    if (cut <= 0) return { ok: false, reason: "no_safe_cut" };
    const old = this.messages.slice(0, cut);
    const recent = this.messages.slice(cut);
    if (old.length === 0) return { ok: false, reason: "nothing_to_compact" };
    const transcript = SerializeForSummary_(old, 60_000);
    let summary = "";
    try {
      const res = await this.client.CompleteText_({
        model: this.config.api_model || this.config.model,
        max_tokens: COMPACT_SUMMARY_MAX_TOKENS,
        system: "你是一个对话压缩助手。请把下面的对话历史压缩成简洁、信息完整的中文摘要，保留：用户目标与要求、已做的关键决策、已修改/创建的文件路径、重要命令与结果、未完成的事项。不要编造未出现的信息，不要输出客套话，直接输出摘要正文。",
        messages: [{ role: "user", content: `请压缩以下对话历史：\n\n${transcript}` }],
      }, { signal });
      summary = String(res?.text || "").trim();
      if (res?.usage) this._ApplyUsage_(res.usage);
    } catch (err) {
      if (IsAbortError_(err) || signal?.aborted) throw AbortError_();
      summary = "";
    }
    let note = summary
      ? `[此前对话摘要]\n${summary}`
      : "[此前对话较长，早期内容已因上下文限制被截断；请以最近消息为准，必要时让用户重复关键信息。]";
    const next_recent = recent.map((m) => ({ ...m }));
    if (next_recent.length > 0 && IsPlainUserMessage_(next_recent[0]) && typeof next_recent[0].content === "string") {
      next_recent[0] = { ...next_recent[0], content: `${note}\n\n---\n\n${next_recent[0].content}` };
      this.messages = next_recent;
    } else {
      this.messages = [{ role: "user", content: note }, ...next_recent];
    }
    this.context_used = this.EstimateMessagesTokens_(this.messages);
    this.session?.ReplaceMessages?.(this.messages);
    this._PersistMeta_();
    const msg = `已压缩历史上下文（${old.length} 条旧消息 → 摘要，保留最近 ${recent.length} 条）`;
    hooks.onNotice?.(msg);
    return { ok: true, summarized: old.length, kept: recent.length, summary, notice: msg };
  }

  async MaybeCompact_(signal, hooks = {}) {
    const limit = this.config.context_limit;
    if (this.EstimateMessagesTokens_(this.messages) <= Math.floor(limit * 0.82)) return false;
    try {
      const res = await this.Compact_(signal, hooks, { force: false });
      return !!res.ok;
    } catch (err) {
      if (IsAbortError_(err)) throw err;
      return false;
    }
  }

  /**
   * 运行一轮用户对话（含多轮工具调用）。
   * hooks: { onRoundStart({message_id}), onTextDelta(delta,{message_id}), onThinkingDelta(delta,{message_id}),
   *          onRoundComplete({message_id,text,thinking}), onToolCall({id,name,input}),
   *          onToolResult({id,name,input,result,is_error}), onNotice(text), onRetry(info), on_child(child) }
   */
  async RunTurn(user_text, { signal = null, hooks = {}, make_msg_id = null } = {}) {
    const h = hooks || {};
    const text_in = String(user_text ?? "");
    if (!text_in.trim()) throw new Error("消息内容不能为空");

    // 发送前检查是否需要自动压缩（此时不包含本轮 user 消息）
    await this.MaybeCompact_(signal, h);
    const snapshot = this.messages.slice();
    this.messages.push({ role: "user", content: text_in });

    const newMsgId = () => (typeof make_msg_id === "function" ? make_msg_id() : `msg-${randomUUID().replace(/-/g, "").slice(0, 12)}`);
    let final_text = "";
    let final_thinking = "";
    let rounds = 0;
    let hit_cap = false;
    let structured_output = null;
    let structured_calls = 0;
    let structured_reminders = 0;
    let structured_done = false;
    const max_structured_attempts = Math.max(1, Number.parseInt(process.env.SESSIONDAE_STRUCTURED_OUTPUT_RETRIES || "5", 10) || 5);

    try {
      for (let step = 0; ; step++) {
        if (signal?.aborted) throw AbortError_();
        if (this.config.max_budget_usd > 0 && this.usage.cost >= this.config.max_budget_usd) {
          const budget_err = new Error(`已达到费用上限（$${this.config.max_budget_usd}），停止继续请求`);
          budget_err.subtype = "error_max_budget_usd";
          throw budget_err;
        }
        const final_mode = hit_cap;
        const msg_id = newMsgId();
        h.onRoundStart?.({ message_id: msg_id });

        const system_text = final_mode
          ? `${this.system_prompt}\n\n【收尾模式】本轮工具调用步数已达到上限（${this.config.max_steps} 步），不能再调用任何工具。请直接基于已获取的信息给出完整、独立的最终回答。`
          : this.system_prompt;
        const body = {
          model: this.config.api_model || this.config.model,
          max_tokens: this.config.max_tokens,
          system: system_text,
          messages: this._ApiMessages_(),
        };
        if (!final_mode) body.tools = this.tool_defs;

        const round = await this.client.StreamRound_(body, {
          signal,
          msgId: msg_id,
          hooks: {
            onTextDelta: (delta) => h.onTextDelta?.(delta, { message_id: msg_id }),
            onThinkingDelta: (delta) => h.onThinkingDelta?.(delta, { message_id: msg_id }),
            onRetry_: (info) => h.onRetry?.(info),
            onSseEvent_: (ev) => h.onSseEvent?.(ev, { message_id: msg_id }),
          },
        });
        rounds += 1;
        this._ApplyUsage_(round.usage);
        this.context_used = this._RoundContextTokens_(round);

        if (final_mode) {
          round.toolBlocks = [];
          if (!round.text) {
            const fallback = `本轮工具调用已达到上限（${this.config.max_steps} 步），模型没有返回最终回答。可以发送「继续」让我接着总结。`;
            round.text = fallback;
            h.onTextDelta?.(fallback, { message_id: msg_id });
          }
          this._AppendAssistantRound_(round, { include_tools: false });
          final_text = round.text;
          final_thinking = round.thinking;
          h.onRoundComplete?.({ message_id: msg_id, text: round.text, thinking: round.thinking });
          break;
        }

        const tool_calls = round.toolBlocks.map((tb) => ({
          id: tb.id,
          name: tb.name,
          input: this._ParseToolInput_(tb),
        }));

        if (tool_calls.length === 0) {
          this._AppendAssistantRound_(round, { include_tools: false });
          final_text = round.text;
          final_thinking = round.thinking;
          h.onRoundComplete?.({ message_id: msg_id, text: round.text, thinking: round.thinking, tool_calls: [] });
          if (this.structured_output_schema && structured_output === null) {
            // 模型没有调用 StructuredOutput：追加提醒并重试（最多 2 次），避免直接返回空的结构化结果。
            if (structured_reminders < 2) {
              structured_reminders += 1;
              this.messages.push({
                role: "user",
                content: `你尚未调用 ${STRUCTURED_OUTPUT_TOOL_NAME} 工具。请立即调用 ${STRUCTURED_OUTPUT_TOOL_NAME} 工具，按要求的 JSON Schema 返回最终结构化结果。`,
              });
              continue;
            }
            throw new Error(`模型未调用 ${STRUCTURED_OUTPUT_TOOL_NAME} 工具提供结构化输出`);
          }
          break;
        }

        if (step >= this.config.max_steps) {
          // 超过工具步数上限：不执行本轮 tool_use，也不把未配对的 tool_use 写入历史；
          // 丢弃本轮内容后进入收尾模式（历史最后仍是上一轮 user/tool_result，API 合法），
          // 强制模型不带工具直接给出最终回答。
          if (round.text || round.thinking) {
            h.onRoundComplete?.({ message_id: msg_id, text: round.text, thinking: round.thinking });
          }
          hit_cap = true;
          h.onNotice?.("工具调用步数已达上限，正在生成最终回答…");
          continue;
        }

        // 正常工具轮次：先落 assistant（含 tool_use）再逐个执行工具
        this._AppendAssistantRound_(round, { include_tools: true });
        h.onRoundComplete?.({
          message_id: msg_id,
          text: round.text,
          thinking: round.thinking,
          tool_calls: tool_calls.map((tc) => ({ ...tc })),
        });

        const tool_results = [];
        for (const tc of tool_calls) {
          if (signal?.aborted) throw AbortError_();
          h.onToolCall?.({ ...tc });
          let result = "";
          let is_error = false;
          let captured_structured = null;
          try {
            if (tc.name === STRUCTURED_OUTPUT_TOOL_NAME && this.structured_output_schema) {
              structured_calls += 1;
              if (this.permission && typeof this.permission.AuthorizeTool_ === "function") {
                const verdict = await this.permission.AuthorizeTool_(tc.name, tc.input, { cwd: this.config.cwd });
                if (!verdict?.allow) throw new Error(verdict?.reason || "权限被拒绝");
              }
              const check = ValidateStructuredOutput_(this.structured_output_schema, tc.input);
              if (!check.ok) {
                is_error = true;
                result = `<tool_use_error>Output does not match required schema: ${check.errors.join(", ")}</tool_use_error>`;
              } else {
                captured_structured = tc.input;
                result = STRUCTURED_OUTPUT_SUCCESS_TEXT;
              }
            } else if (this.mcp?.HasTool_?.(tc.name)) {
              if (this.permission && typeof this.permission.AuthorizeTool_ === "function") {
                const verdict = await this.permission.AuthorizeTool_(tc.name, tc.input, { cwd: this.config.cwd });
                if (!verdict?.allow) throw new Error(verdict?.reason || "权限被拒绝");
              }
              const out = await this.mcp.Call_(tc.name, tc.input, { signal });
              result = typeof out === "string" ? out : JSON.stringify(out ?? "");
            } else {
              const out = await this.tool_executor(tc.name, tc.input, {
                cwd: this.config.cwd,
                shell: this.shell,
                permission: this.permission,
                skills: this.skills,
                session_id: this.session?.GetId?.() || "",
                signal,
                on_child: h.on_child,
                env: process.env,
                team: this.team || null,
              });
              result = typeof out === "string" ? out : JSON.stringify(out ?? "");
            }
          } catch (err) {
            if (IsAbortError_(err) || signal?.aborted) throw AbortError_();
            is_error = true;
            result = `<tool_use_error>${err?.message || String(err)}</tool_use_error>`;
          }
          const max_chars = tc.name === "Skill" ? SKILL_RESULT_MAX_CHARS : TOOL_RESULT_MAX_CHARS;
          if (result.length > max_chars) {
            result = result.slice(0, max_chars) + `\n…（结果过长，已截断到 ${max_chars} 字符）`;
          }
          h.onToolResult?.({ id: tc.id, name: tc.name, input: tc.input, result, is_error });
          tool_results.push({
            type: "tool_result",
            tool_use_id: tc.id,
            content: result,
            ...(is_error ? { is_error: true } : {}),
          });
          if (captured_structured !== null && structured_output === null) {
            structured_output = captured_structured;
            structured_done = true;
          }
        }
        this.messages.push({ role: "user", content: tool_results });
        this.context_used = Math.min(this.config.context_limit, this.EstimateMessagesTokens_(this.messages));
        if (structured_output === null && structured_calls >= max_structured_attempts) {
          const structured_err = new Error(`结构化输出校验失败 ${structured_calls} 次，模型未能按 --json-schema 提供有效结果`);
          structured_err.subtype = "error_max_structured_output_retries";
          throw structured_err;
        }
        if (structured_done) {
          final_text = round.text;
          final_thinking = round.thinking;
          break;
        }
        // 每轮工具执行后再检查是否需要压缩（长任务常见）
        await this.MaybeCompact_(signal, h);
      }

      this.usage.turns += 1;
      this.session?.ReplaceMessages?.(this.messages);
      this._PersistMeta_();
      return {
        ok: true,
        text: final_text,
        thinking: final_thinking,
        rounds,
        aborted: false,
        hit_cap: !!hit_cap,
        ...(this.structured_output_schema
          ? { structured_output: structured_output === null ? undefined : structured_output }
          : {}),
      };
    } catch (err) {
      // 本轮失败/中断：回滚内存历史到本轮开始前（不把半截对话写进后续上下文），
      // 并确保会话文件与内存一致（本轮中可能发生过自动压缩）。
      this.messages = snapshot;
      this.context_used = Math.min(this.config.context_limit, this.EstimateMessagesTokens_(this.messages));
      try { this.session?.ReplaceMessages?.(this.messages); } catch { /* best-effort */ }
      if (IsAbortError_(err) || signal?.aborted) {
        const abort_err = AbortError_();
        abort_err.rounds = rounds;
        throw abort_err;
      }
      throw err;
    }
  }
}

export const _Internal = {
  IsPlainUserMessage_,
  SerializeForSummary_,
  TOOL_RESULT_MAX_CHARS,
  SKILL_RESULT_MAX_CHARS,
  COMPACT_SUMMARY_MAX_TOKENS,
  ApplySseEvent_,
};
