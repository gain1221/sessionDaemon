// sessionDae/cli/src/mcp/client.mjs
//
// 轻量 MCP（Model Context Protocol）stdio 客户端：
//   - 解析 --mcp-config（JSON 文件或内联 JSON），支持 ${ENV} 变量展开；
//   - 启动 stdio MCP server，完成 initialize / notifications/initialized / tools/list；
//   - 把 MCP 工具以 mcp__<server>__<tool> 名称暴露给模型，tools/call 转发执行；
//   - 服务器启动/握手失败不阻塞会话，只记录 warning。

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { KillChildTree_ } from "../tools/bash.mjs";

const MCP_PROTOCOL_VERSION = "2024-11-05";
const INIT_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 120_000;
const MAX_TOOLS_PER_SERVER = 200;

function IsObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function ExpandMcpEnvVars_(value, env = process.env) {
  return String(value ?? "").replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const v = env?.[name];
    return v === undefined || v === null ? "" : String(v);
  });
}

/** 解析 --mcp-config：返回 { servers, warnings }；无效 JSON/文件不存在时抛错。 */
export function LoadMcpServers_(raw, env = process.env, { cwd = process.cwd() } = {}) {
  const text = String(raw ?? "").trim();
  if (!text) return { servers: [], warnings: [] };
  let parsed;
  const as_path = resolve(cwd || process.cwd(), text);
  if (existsSync(as_path)) {
    try {
      parsed = JSON.parse(readFileSync(as_path, "utf8"));
    } catch (err) {
      throw new Error(`无法解析 MCP 配置文件 ${as_path}：${err?.message || err}`);
    }
  } else if (text.startsWith("{")) {
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`无法解析 --mcp-config JSON：${err?.message || err}`);
    }
  } else {
    throw new Error(`MCP 配置文件不存在：${as_path}`);
  }
  if (!IsObject(parsed)) throw new Error("MCP 配置必须是 JSON 对象");
  const map = IsObject(parsed.mcpServers) ? parsed.mcpServers : parsed;
  const servers = [];
  const warnings = [];
  for (const [name, cfg] of Object.entries(map)) {
    if (!name || !IsObject(cfg)) continue;
    if (cfg.disabled === true || cfg.enabled === false) continue;
    const type = typeof cfg.type === "string" ? cfg.type.toLowerCase() : "stdio";
    if (type && type !== "stdio" && type !== "local") {
      warnings.push(`MCP server "${name}" 类型 ${type} 暂不支持，已跳过`);
      continue;
    }
    if (typeof cfg.command !== "string" || !cfg.command.trim()) {
      warnings.push(`MCP server "${name}" 缺少 command，已跳过`);
      continue;
    }
    const command = ExpandMcpEnvVars_(cfg.command.trim(), env);
    const args = Array.isArray(cfg.args) ? cfg.args.map((a) => ExpandMcpEnvVars_(String(a), env)) : [];
    const server_env = {};
    if (IsObject(cfg.env)) {
      for (const [k, v] of Object.entries(cfg.env)) {
        if (typeof v === "string") server_env[k] = ExpandMcpEnvVars_(v, env);
      }
    }
    const cwd = typeof cfg.cwd === "string" && cfg.cwd.trim()
      ? resolve(ExpandMcpEnvVars_(cfg.cwd.trim(), env))
      : undefined;
    servers.push({ name, command, args, env: server_env, cwd });
  }
  return { servers, warnings };
}

function SanitizeToolName_(raw) {
  return String(raw || "").replace(/[^A-Za-z0-9_-]/g, "_");
}

export class McpStdioClient {
  constructor({ name, command, args = [], env = {}, cwd } = {}) {
    this.name = name;
    this.command = command;
    this.args = args;
    this.env = env;
    this.cwd = cwd;
    this.child = null;
    this.next_id = 0;
    this.pending = new Map();
    this.exited = false;
    this.exit_error = null;
    this.stderr_tail = "";
    this.stdout_buf = "";
    this.tools = [];
  }

  Start_() {
    return new Promise((resolve, reject) => {
      let started = false;
      try {
        this.child = spawn(this.command, this.args, {
          cwd: this.cwd || process.cwd(),
          env: { ...process.env, ...this.env },
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch (err) {
        reject(new Error(`无法启动 MCP server "${this.name}"：${err?.message || err}`));
        return;
      }
      this.child.once("spawn", () => { started = true; resolve(); });
      this.child.once("error", (err) => {
        this.exited = true;
        this.exit_error = `无法启动 MCP server "${this.name}"：${err?.message || err}`;
        if (!started) reject(new Error(this.exit_error));
        this._RejectPending_(this.exit_error);
      });
      this.child.once("exit", (code, signal) => {
        this.exited = true;
        this.exit_error = `MCP server "${this.name}" 已退出（${signal || `code ${code}`}）${this.stderr_tail ? `：${this.stderr_tail.slice(-300)}` : ""}`;
        this._RejectPending_(this.exit_error);
      });
      this.child.stderr?.setEncoding?.("utf8");
      this.child.stderr?.on("data", (chunk) => {
        this.stderr_tail = (this.stderr_tail + String(chunk)).slice(-4000);
      });
      this.child.stdout?.setEncoding?.("utf8");
      this.child.stdout?.on("data", (chunk) => this._OnStdout_(String(chunk)));
    });
  }

  _OnStdout_(chunk) {
    this.stdout_buf += chunk;
    let idx;
    while ((idx = this.stdout_buf.indexOf("\n")) >= 0) {
      const line = this.stdout_buf.slice(0, idx).replace(/\r$/, "");
      this.stdout_buf = this.stdout_buf.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!msg || typeof msg !== "object") continue;
      if (msg.id !== undefined && msg.id !== null && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.signal) { try { entry.signal.removeEventListener("abort", entry.on_abort); } catch { /* ignore */ } }
        if (msg.error) {
          entry.reject(new Error(`MCP server "${this.name}" 错误：${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    }
  }

  _RejectPending_(message) {
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.signal) { try { entry.signal.removeEventListener("abort", entry.on_abort); } catch { /* ignore */ } }
      entry.reject(new Error(message));
    }
    this.pending.clear();
  }

  _Send_(obj) {
    if (this.exited || !this.child?.stdin?.writable) {
      throw new Error(this.exit_error || `MCP server "${this.name}" 不可用`);
    }
    this.child.stdin.write(JSON.stringify(obj) + "\n");
  }

  Request_(method, params = {}, { timeout_ms = 30_000, signal = null } = {}) {
    return new Promise((resolve, reject) => {
      if (this.exited) { reject(new Error(this.exit_error || `MCP server "${this.name}" 不可用`)); return; }
      const id = ++this.next_id;
      const entry = { resolve, reject, timer: null, signal, on_abort: null };
      entry.on_abort = () => {
        if (this.pending.get(id) === entry) {
          this.pending.delete(id);
          if (entry.timer) clearTimeout(entry.timer);
          try {
            this._Send_({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "cancelled" } });
          } catch { /* ignore */ }
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        }
      };
      if (signal) {
        if (signal.aborted) { reject(Object.assign(new Error("aborted"), { name: "AbortError" })); return; }
        signal.addEventListener("abort", entry.on_abort, { once: true });
      }
      entry.timer = setTimeout(() => {
        if (this.pending.get(id) !== entry) return;
        this.pending.delete(id);
        if (entry.signal) { try { entry.signal.removeEventListener("abort", entry.on_abort); } catch { /* ignore */ } }
        reject(new Error(`MCP server "${this.name}" 请求超时：${method}（${timeout_ms}ms）`));
      }, timeout_ms);
      entry.timer.unref?.();
      this.pending.set(id, entry);
      try {
        this._Send_({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(err);
      }
    });
  }

  Notify_(method, params = {}) {
    this._Send_({ jsonrpc: "2.0", method, params });
  }

  async Initialize_() {
    await this.Request_("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "sessiondae-cli", version: "1.0.0" },
    }, { timeout_ms: INIT_TIMEOUT_MS });
    try { this.Notify_("notifications/initialized", {}); } catch { /* ignore */ }
    const tools = [];
    let cursor = undefined;
    for (let page = 0; page < 20; page++) {
      const result = await this.Request_("tools/list", cursor ? { cursor } : {}, { timeout_ms: INIT_TIMEOUT_MS });
      const list = Array.isArray(result?.tools) ? result.tools : [];
      for (const t of list) {
        if (!t || typeof t.name !== "string" || !t.name) continue;
        tools.push(t);
        if (tools.length >= MAX_TOOLS_PER_SERVER) break;
      }
      if (!result?.nextCursor || tools.length >= MAX_TOOLS_PER_SERVER) break;
      cursor = result.nextCursor;
    }
    this.tools = tools;
    return tools;
  }

  async CallTool_(original_name, input, { signal = null } = {}) {
    const result = await this.Request_("tools/call", {
      name: original_name,
      arguments: IsObject(input) ? input : {},
    }, { timeout_ms: CALL_TIMEOUT_MS, signal });
    const content = Array.isArray(result?.content) ? result.content : [];
    const parts = [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
      else if (block.type === "resource" && typeof block.resource?.text === "string") parts.push(block.resource.text);
      else if (block.type === "resource_link" && typeof block.uri === "string") parts.push(`[resource] ${block.uri}`);
      else if (block.type === "image") parts.push(block.mimeType ? `[image ${block.mimeType}]` : "[image]");
      else parts.push(JSON.stringify(block));
    }
    if (parts.length === 0 && result?.structuredContent !== undefined) {
      parts.push(JSON.stringify(result.structuredContent));
    }
    const text = parts.join("\n");
    if (result?.isError === true) throw new Error(text || `MCP tool "${original_name}" returned an error`);
    return text;
  }

  Close_() {
    this._RejectPending_(`MCP server "${this.name}" 已关闭`);
    const child = this.child;
    this.child = null;
    this.exited = true;
    if (!child) return;
    try { child.stdin?.end?.(); } catch { /* ignore */ }
    try { KillChildTree_(child); } catch { /* ignore */ }
  }
}

/**
 * 创建 MCP 管理器并初始化全部 server。
 * 返回 { ToolDefinitions_(), Call_(name,input,opts), HasTool_(name), Warnings_(), Close_(), servers }。
 */
export async function CreateMcpManager_({ config = {}, env = process.env, logger = console } = {}) {
  const raw = config?.mcp_config_raw || "";
  const empty_manager = {
    servers: [],
    ToolDefinitions_: () => [],
    Call_: async (name) => { throw new Error(`未知 MCP 工具：${name}`); },
    HasTool_: () => false,
    Warnings_: () => [],
    Close_: async () => {},
  };
  if (!raw) return empty_manager;

  const { servers, warnings } = LoadMcpServers_(raw, env, { cwd: config?.cwd || process.cwd() });
  const defs = [];
  const calls = new Map();
  const clients = [];
  const results = await Promise.all(servers.map(async (server) => {
    const client = new McpStdioClient(server);
    try {
      await client.Start_();
      const tools = await client.Initialize_();
      clients.push(client);
      return { server, client, tools, error: null };
    } catch (err) {
      try { client.Close_(); } catch { /* ignore */ }
      return { server, client, tools: [], error: err?.message || String(err) };
    }
  }));
  for (const item of results) {
    if (item.error) {
      warnings.push(`MCP server "${item.server.name}" 初始化失败：${item.error}`);
      continue;
    }
    const prefix = `mcp__${SanitizeToolName_(item.server.name)}__`;
    for (const tool of item.tools) {
      let full_name = prefix + SanitizeToolName_(tool.name);
      if (calls.has(full_name)) {
        let n = 2;
        while (calls.has(`${full_name}_${n}`)) n++;
        full_name = `${full_name}_${n}`;
      }
      const raw_schema = IsObject(tool.inputSchema) ? tool.inputSchema : {};
      const input_schema = raw_schema.type === "object"
        ? raw_schema
        : { ...raw_schema, type: "object", properties: IsObject(raw_schema.properties) ? raw_schema.properties : {} };
      defs.push({
        name: full_name,
        description: `[MCP ${item.server.name}] ${tool.description || tool.name}`,
        input_schema,
      });
      calls.set(full_name, { client: item.client, original_name: tool.name });
    }
    logger?.log?.(`[mcp] ${item.server.name}: ${item.tools.length} tool(s)`);
  }
  for (const w of warnings) logger?.warn?.(`[mcp] ${w}`);

  return {
    servers,
    ToolDefinitions_: () => defs,
    HasTool_: (name) => calls.has(name),
    Call_: async (name, input, opts = {}) => {
      const entry = calls.get(name);
      if (!entry) throw new Error(`未知 MCP 工具：${name}`);
      return entry.client.CallTool_(entry.original_name, input, opts);
    },
    Warnings_: () => warnings.slice(),
    Close_: async () => {
      for (const c of clients) { try { c.Close_(); } catch { /* ignore */ } }
    },
  };
}

export const _Internal = { SanitizeToolName_, MCP_PROTOCOL_VERSION };
