// sessionDae/cli/__tests__/mcp-structured.test.mjs
// MCP stdio 客户端 / StructuredOutput / 工具过滤 / --system-prompt-file / stream_event。

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { ParseArgs_ } from "../src/args.mjs";
import { BuildCliConfig_ } from "../src/config.mjs";
import { CliSessionStore, LoadSessionFile_, SessionFilePath_ } from "../src/session/store.mjs";
import { AgentRunner } from "../src/agent/loop.mjs";
import { RunPrint_ } from "../src/app/print.mjs";
import { PermissionManager } from "../src/tools/permissions.mjs";
import { NormalizeRoots_ } from "../src/tools/paths.mjs";
import { CreateMcpManager_, LoadMcpServers_ } from "../src/mcp/client.mjs";
import { ValidateStructuredOutput_ } from "../src/agent/structured-output.mjs";
import { MakeTempDir_, StartFakeGateway_, BuildAnthropicSse_, WriteSse_ } from "./helpers.mjs";

const FAKE_MCP = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const CLI_INDEX = fileURLToPath(new URL("../index.mjs", import.meta.url));

function SpawnCli_(args, { env, cwd, stdin = "" }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_INDEX, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`CLI spawn timeout\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 15_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (s) => { stdout += s; });
    child.stderr.on("data", (s) => { stderr += s; });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(String(stdin));
  });
}

function MakeEnv_(tmp, gateway_url, extra = {}) {
  return {
    ANTHROPIC_BASE_URL: gateway_url,
    ANTHROPIC_AUTH_TOKEN: "sk-test-token-1234",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
    SESSIONDAE_CLI_SESSIONS_DIR: join(tmp.dir, "sessions"),
    SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
    SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
    ...extra,
  };
}

function WriteMcpConfig_(tmp, extra_env = {}) {
  const p = join(tmp.dir, "mcp.json");
  writeFileSync(p, JSON.stringify({
    mcpServers: {
      fake: {
        command: process.execPath,
        args: [FAKE_MCP],
        env: { FAKE_MCP_TOKEN: "${FAKE_TOKEN}" },
      },
    },
  }), "utf8");
  return p;
}

function CaptureStream_() {
  const chunks = [];
  return {
    chunks,
    write(s) { chunks.push(String(s)); return true; },
    text() { return chunks.join(""); },
    lines() {
      return chunks.join("").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
    },
  };
}

test("MCP：配置解析展开 ${ENV}，stdio 握手/工具列表/调用/错误/关闭", async () => {
  const tmp = MakeTempDir_();
  try {
    const config_path = WriteMcpConfig_(tmp);
    const loaded = LoadMcpServers_(config_path, { FAKE_TOKEN: "s3cret" });
    assert.equal(loaded.servers.length, 1);
    assert.equal(loaded.servers[0].name, "fake");
    assert.equal(loaded.servers[0].env.FAKE_MCP_TOKEN, "s3cret");
    assert.throws(() => LoadMcpServers_(join(tmp.dir, "missing.json"), {}), /不存在/);

    const mcp = await CreateMcpManager_({
      config: { mcp_config_raw: config_path },
      env: { ...process.env, FAKE_TOKEN: "s3cret" },
      logger: null,
    });
    try {
      const names = mcp.ToolDefinitions_().map((t) => t.name);
      assert.deepEqual(names, ["mcp__fake__echo", "mcp__fake__env", "mcp__fake__fail"]);
      assert.equal(mcp.HasTool_("mcp__fake__echo"), true);
      assert.equal(mcp.HasTool_("mcp__fake__nope"), false);
      const echo_def = mcp.ToolDefinitions_().find((t) => t.name === "mcp__fake__echo");
      assert.equal(echo_def.input_schema.type, "object");
      assert.deepEqual(echo_def.input_schema.required, ["text"]);
      assert.equal(await mcp.Call_("mcp__fake__echo", { text: "你好" }), "echo:你好");
      assert.equal(await mcp.Call_("mcp__fake__env", {}), "token=s3cret");
      await assert.rejects(() => mcp.Call_("mcp__fake__fail", {}), /boom/);
      await assert.rejects(() => mcp.Call_("mcp__fake__missing", {}), /未知 MCP 工具/);
    } finally {
      await mcp.Close_();
    }
  } finally {
    tmp.Cleanup();
  }
});

test("MCP + 工具过滤 + StructuredOutput 工具定义 + --system-prompt-file", async () => {
  const tmp = MakeTempDir_();
  try {
    const config_path = WriteMcpConfig_(tmp);
    const prompt_path = join(tmp.dir, "system.txt");
    writeFileSync(prompt_path, "你是测试专用助手。", "utf8");
    const schema = {
      type: "object",
      properties: { name: { type: "string" }, age: { type: "integer" } },
      required: ["name", "age"],
      additionalProperties: false,
    };
    const args = ParseArgs_([
      "--tools", "",
      "--disallowed-tools", "mcp__fake__fail",
      "--mcp-config", config_path,
      "--system-prompt-file", prompt_path,
      "--json-schema", JSON.stringify(schema),
    ]);
    const config = BuildCliConfig_(args, {
      env: MakeEnv_(tmp, "http://127.0.0.1:1", { FAKE_TOKEN: "tok" }),
      cwd: tmp.dir,
    });
    assert.deepEqual(config.builtin_tools_filter, []);
    assert.equal(config.system_prompt_override, "你是测试专用助手。");
    assert.deepEqual(config.json_schema, schema);
    const mcp = await CreateMcpManager_({ config, logger: null });
    try {
      const permission = new PermissionManager({ mode: "bypassPermissions", roots: NormalizeRoots_(tmp.dir) });
      const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
      store.Create({ cwd: tmp.dir, model: config.model });
      const runner = new AgentRunner({ config, session: store, permission, mcp });
      const names = runner.tool_defs.map((t) => t.name);
      assert.deepEqual(names, ["mcp__fake__echo", "mcp__fake__env", "StructuredOutput"]);
      assert.match(runner.system_prompt, /你是测试专用助手。/);
      assert.match(runner.system_prompt, /MUST call this tool exactly once/);
      const so = runner.tool_defs.find((t) => t.name === "StructuredOutput");
      assert.deepEqual(so.input_schema, schema);
    } finally {
      await mcp.Close_();
    }

    // --tools 指定部分内建工具
    const args2 = ParseArgs_(["--tools", "Read,Glob"]);
    const config2 = BuildCliConfig_(args2, { env: MakeEnv_(tmp, "http://127.0.0.1:1"), cwd: tmp.dir });
    const store2 = new CliSessionStore({ sessions_dir: config2.sessions_dir });
    store2.Create({ cwd: tmp.dir, model: config2.model });
    const runner2 = new AgentRunner({ config: config2, session: store2 });
    assert.deepEqual(runner2.tool_defs.map((t) => t.name), ["Read", "Glob"]);

    // 结构化输出校验器
    assert.equal(ValidateStructuredOutput_(schema, { name: "Ada", age: 36 }).ok, true);
    const bad = ValidateStructuredOutput_(schema, { name: "Ada", age: "36", extra: 1 });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => /age/.test(e)));
    assert.ok(bad.errors.some((e) => /extra/.test(e)));
  } finally {
    tmp.Cleanup();
  }
});

test("--agents/--agent：model 别名解析、allowed/disallowed 工具过滤与 agent 提示词", async () => {
  const tmp = MakeTempDir_();
  try {
    const config_path = WriteMcpConfig_(tmp);
    const agents = JSON.stringify({
      reviewer: {
        description: "代码审查代理",
        prompt: "你只做代码审查，不修改文件。",
        tools: ["Read", "Grep", "Bash", "mcp__fake__echo", "mcp__fake__env"],
        disallowedTools: ["Bash"],
        model: "sonnet",
      },
      inherit_agent: { description: "普通", prompt: "普通提示", model: "inherit", tools: [] },
    });
    const env = MakeEnv_(tmp, "http://127.0.0.1:1", {
      FAKE_TOKEN: "t",
      ANTHROPIC_MODEL: "main-model",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "gateway-sonnet",
    });
    const args = ParseArgs_(["--agents", agents, "--agent", "reviewer", "--mcp-config", config_path]);
    const config = BuildCliConfig_(args, { env, cwd: tmp.dir });
    assert.equal(config.model, "gateway-sonnet");
    assert.equal(config.api_model, "gateway-sonnet");
    assert.equal(config.agent_def.description, "代码审查代理");
    assert.ok(config.permission_deny.includes("Bash"));
    const mcp = await CreateMcpManager_({ config, logger: null });
    try {
      const permission = new PermissionManager({ mode: "dontAsk", roots: NormalizeRoots_(tmp.dir), allow_rules: config.permission_allow, deny_rules: config.permission_deny });
      const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
      store.Create({ cwd: tmp.dir, model: config.model });
      const runner = new AgentRunner({ config, session: store, permission, mcp });
      assert.deepEqual(runner.tool_defs.map((t) => t.name), ["Read", "Grep", "mcp__fake__echo", "mcp__fake__env"]);
      assert.match(runner.system_prompt, /你只做代码审查/);
      assert.match(runner.system_prompt, /当前 Agent：reviewer/);
    } finally {
      await mcp.Close_();
    }
    // inherit 解析为空模型；settings_ms.models 对象也可作为模型来源
    const args2 = ParseArgs_(["--agents", agents, "--agent", "inherit_agent"]);
    const env2 = MakeEnv_(tmp, "http://127.0.0.1:1", { ANTHROPIC_MODEL: "main-model", ANTHROPIC_DEFAULT_SONNET_MODEL: "should-not-use" });
    const config2 = BuildCliConfig_(args2, { env: env2, cwd: tmp.dir });
    assert.equal(config2.agent_def.model, "");
    assert.equal(config2.model, "main-model");
    assert.deepEqual(config2.agent_def.tools, []);
  } finally {
    tmp.Cleanup();
  }
});

test("RunPrint_：stream-json + include-partial-messages 经 MCP 工具调用并输出 stream_event", async () => {
  const tmp = MakeTempDir_();
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.body.messages.length === 1) {
      WriteSse_(res, BuildAnthropicSse_({
        text: "调用 MCP echo。",
        tools: [{ id: "toolu_mcp", name: "mcp__fake__echo", input: { text: "ping" } }],
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "MCP 完成" }));
    }
  });
  try {
    const config_path = WriteMcpConfig_(tmp);
    const args = ParseArgs_([
      "-p", "调用 echo",
      "--output-format", "stream-json",
      "--include-partial-messages",
      "--dangerously-skip-permissions",
      "--mcp-config", config_path,
    ]);
    const config = BuildCliConfig_(args, {
      env: MakeEnv_(tmp, gw.base_url, { FAKE_TOKEN: "z" }),
      cwd: tmp.dir,
    });
    const out = CaptureStream_();
    const err = CaptureStream_();
    const code = await RunPrint_(config, args, { stdout: out, stderr: err });
    assert.equal(code, 0, err.text());
    const lines = out.lines();

    const init = lines.find((l) => l.type === "system" && l.subtype === "init");
    assert.ok(init);
    assert.ok(init.tools.includes("mcp__fake__echo"));
    assert.equal(init.mcp_servers[0].name, "fake");

    const stream_events = lines.filter((l) => l.type === "stream_event");
    assert.ok(stream_events.length > 0);
    assert.ok(stream_events.some((l) => l.event?.type === "content_block_delta"));
    assert.ok(stream_events.every((l) => l.session_id && l.parent_tool_use_id === null));

    const assistant_lines = lines.filter((l) => l.type === "assistant");
    assert.ok(assistant_lines.some((l) => l.message.content.some((b) => b.type === "tool_use" && b.name === "mcp__fake__echo")));
    assert.ok(assistant_lines.some((l) => l.message.content.some((b) => b.type === "text" && /MCP 完成/.test(b.text))));

    const tool_result_line = lines.find((l) => l.type === "user");
    assert.equal(tool_result_line.message.content[0].tool_use_id, "toolu_mcp");
    assert.equal(tool_result_line.message.content[0].content, "echo:ping");

    const result = lines.find((l) => l.type === "result");
    assert.equal(result.subtype, "success");
    assert.equal(result.result, "MCP 完成");
    assert.equal(result.is_error, false);

    assert.equal(gw.requests.length, 2);
    const second = gw.requests[1].body;
    const last_user = second.messages[second.messages.length - 1];
    assert.equal(last_user.content[0].type, "tool_result");
    assert.equal(last_user.content[0].content, "echo:ping");
    assert.ok(second.tools.some((t) => t.name === "mcp__fake__echo"));
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("RunPrint_：--json-schema 捕获 structured_output（含校验失败重试）", async () => {
  const tmp = MakeTempDir_();
  const schema = {
    type: "object",
    properties: { name: { type: "string" }, age: { type: "integer" } },
    required: ["name", "age"],
    additionalProperties: false,
  };
  const gw = await StartFakeGateway_((rec, res) => {
    const last = rec.body.messages[rec.body.messages.length - 1];
    const is_tool_result = Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
    if (!is_tool_result) {
      // 第一次故意给错误类型
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_so_1", name: "StructuredOutput", input: { name: "Ada", age: "thirty" } }],
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_so_2", name: "StructuredOutput", input: { name: "Ada", age: 36 } }],
      }));
    }
  });
  try {
    const args = ParseArgs_([
      "-p", "给出结构化结果",
      "--output-format", "json",
      "--json-schema", JSON.stringify(schema),
      "--dangerously-skip-permissions",
    ]);
    const config = BuildCliConfig_(args, { env: MakeEnv_(tmp, gw.base_url), cwd: tmp.dir });
    const out = CaptureStream_();
    const err = CaptureStream_();
    const code = await RunPrint_(config, args, { stdout: out, stderr: err });
    assert.equal(code, 0, err.text());
    const payload = out.lines()[0];
    assert.equal(payload.type, "result");
    assert.equal(payload.subtype, "success");
    assert.deepEqual(payload.structured_output, { name: "Ada", age: 36 });

    assert.equal(gw.requests.length, 2);
    assert.ok(gw.requests[0].body.tools.some((t) => t.name === "StructuredOutput"));
    assert.match(gw.requests[0].body.system, /StructuredOutput/);
    const first_result = gw.requests[1].body.messages[gw.requests[1].body.messages.length - 1].content[0];
    assert.equal(first_result.type, "tool_result");
    assert.equal(first_result.is_error, true);
    assert.match(first_result.content, /Output does not match required schema/);

    // 会话持久化里保存了 tool_use 与 tool_result
    const loaded = LoadSessionFile_(SessionFilePath_(config.sessions_dir, payload.session_id));
    assert.ok(loaded);
    assert.ok(loaded.messages.length >= 4);
    assert.ok(loaded.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_use" && b.name === "StructuredOutput")));
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("无头协议（standby/build-step 参数）：stdin 提示词 + --tools \"\" + MCP + stream_event + structured_output", async () => {
  const tmp = MakeTempDir_();
  const schema = {
    type: "object",
    properties: { ok: { type: "boolean" }, reply: { type: "string" } },
    required: ["ok"],
    additionalProperties: false,
  };
  const gw = await StartFakeGateway_((rec, res) => {
    const last = rec.body.messages[rec.body.messages.length - 1];
    const is_tool_result = Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
    if (!is_tool_result) {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_wake", name: "mcp__fake__echo", input: { text: "wake" } }],
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_so", name: "StructuredOutput", input: { ok: true, reply: "hi" } }],
      }));
    }
  });
  try {
    const config_path = WriteMcpConfig_(tmp);
    const prompt_file = join(tmp.dir, "system-prompt.md");
    const append_file = join(tmp.dir, "append.md");
    writeFileSync(prompt_file, "唤醒系统提示：只用 standby 工具。", "utf8");
    writeFileSync(append_file, "额外契约：完成后调用 StructuredOutput。", "utf8");
    const args = [
      "-p", "--verbose", "--output-format", "stream-json",
      "--include-partial-messages",
      "--setting-sources", "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--system-prompt-file", prompt_file,
      "--append-system-prompt-file", append_file,
      "--tools", "",
      "--mcp-config", config_path,
      "--allowedTools", "mcp__fake__echo mcp__fake__reply",
      "--max-turns", "6",
      "--max-budget-usd", "0.5",
      "--json-schema", JSON.stringify(schema),
    ];
    const env = MakeEnv_(tmp, gw.base_url, { FAKE_TOKEN: "wake-token" });
    const run = await SpawnCli_(args, { env, cwd: tmp.dir, stdin: "请唤醒并处理请求" });
    assert.equal(run.code, 0, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    const lines = run.stdout.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

    const init = lines.find((l) => l.type === "system" && l.subtype === "init");
    assert.ok(init);
    assert.ok(init.tools.includes("mcp__fake__echo"));
    assert.ok(init.tools.includes("StructuredOutput"));
    assert.ok(!init.tools.includes("Bash"));
    assert.ok(!init.tools.includes("Read"));

    const stream_events = lines.filter((l) => l.type === "stream_event");
    assert.ok(stream_events.some((l) => l.event?.type === "content_block_start" && l.event?.content_block?.type === "tool_use" && l.event?.content_block?.name === "mcp__fake__echo"));
    assert.ok(stream_events.some((l) => l.event?.type === "content_block_delta" && l.event?.delta?.type === "input_json_delta"));

    const assistant = lines.filter((l) => l.type === "assistant");
    assert.ok(assistant.some((l) => l.message.content.some((b) => b.type === "tool_use" && b.name === "mcp__fake__echo")));
    assert.ok(assistant.some((l) => l.message.content.some((b) => b.type === "tool_use" && b.name === "StructuredOutput")));
    const user_line = lines.find((l) => l.type === "user");
    assert.equal(user_line.message.content[0].content, "echo:wake");

    const result = lines.find((l) => l.type === "result");
    assert.equal(result.type, "result");
    assert.equal(result.subtype, "success");
    assert.equal(result.is_error, false);
    assert.deepEqual(result.structured_output, { ok: true, reply: "hi" });

    assert.equal(gw.requests.length, 2);
    const first_req = gw.requests[0].body;
    assert.match(first_req.system, /唤醒系统提示：只用 standby 工具。/);
    assert.match(first_req.system, /额外契约：完成后调用 StructuredOutput。/);
    assert.match(first_req.system, /StructuredOutput/);
    assert.deepEqual(first_req.tools.map((t) => t.name), [
      "mcp__fake__echo", "mcp__fake__env", "mcp__fake__fail", "StructuredOutput",
    ]);
    const first_user = first_req.messages[0];
    assert.equal(first_user.content, "请唤醒并处理请求");
    const tool_result = gw.requests[1].body.messages[gw.requests[1].body.messages.length - 1].content[0];
    assert.equal(tool_result.type, "tool_result");
    assert.equal(tool_result.content, "echo:wake");
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});
