// sessionDae/cli/__tests__/agent-loop.test.mjs
// Messages 客户端（SSE/非流式/重试/错误/取消）与 AgentRunner（工具循环/步数上限/压缩/技能/持久化）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ParseArgs_ } from "../src/args.mjs";
import { BuildCliConfig_, ResolveOwnConfigPath_ } from "../src/config.mjs";
import { CliSessionStore, LoadSessionFile_ } from "../src/session/store.mjs";
import { AgentRunner } from "../src/agent/loop.mjs";
import { IsAbortError_ } from "../src/agent/client.mjs";
import { PermissionManager } from "../src/tools/permissions.mjs";
import { NormalizeRoots_ } from "../src/tools/paths.mjs";
import { MakeTempDir_, StartFakeGateway_, BuildAnthropicSse_, WriteSse_ } from "./helpers.mjs";

function MakeConfig_(tmp, gateway_url, extra_env = {}) {
  const env = {
    ANTHROPIC_BASE_URL: gateway_url,
    ANTHROPIC_AUTH_TOKEN: "sk-test-token-1234",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
    SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
    SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
    ...extra_env,
  };
  return BuildCliConfig_(ParseArgs_([]), { env, cwd: tmp.dir });
}

function MakeRunner_(config, session) {
  const permission = new PermissionManager({ mode: "bypassPermissions", roots: NormalizeRoots_(config.cwd) });
  return new AgentRunner({ config, session, permission });
}

test("AgentRunner：SSE 流式 + 工具调用 → tool_result → 最终回答 + 持久化", async () => {
  const tmp = MakeTempDir_();
  writeFileSync(join(tmp.dir, "a.txt"), "hello-from-file", "utf8");
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.body.messages.length === 1) {
      WriteSse_(res, BuildAnthropicSse_({
        thinking: "我要读取文件",
        text: "我先读一下 a.txt。",
        tools: [{ id: "toolu_1", name: "Read", input: { file_path: "a.txt" } }],
        input_tokens: 20, output_tokens: 10,
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "文件内容是 hello-from-file", input_tokens: 30, output_tokens: 12 }));
    }
  });
  try {
    const config = MakeConfig_(tmp, gw.base_url);
    assert.equal(config.model, "deepseek-v4-flash");
    const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
    store.Create({ cwd: tmp.dir, model: config.model, effort: config.effort });
    const runner = MakeRunner_(config, store);
    const events = { text: "", round_done: [], tool_calls: [], tool_results: [], notices: [] };
    const result = await runner.RunTurn("读一下 a.txt", {
      make_msg_id: () => "msg-test-1",
      hooks: {
        onTextDelta: (d) => { events.text += d; },
        onRoundComplete: (x) => events.round_done.push(x),
        onToolCall: (x) => events.tool_calls.push(x),
        onToolResult: (x) => events.tool_results.push(x),
        onNotice: (x) => events.notices.push(x),
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "文件内容是 hello-from-file");
    assert.equal(events.text, "我先读一下 a.txt。文件内容是 hello-from-file");
    assert.equal(events.tool_calls.length, 1);
    assert.equal(events.tool_calls[0].name, "Read");
    assert.match(events.tool_results[0].result, /hello-from-file/);
    assert.equal(events.round_done.length, 2);
    assert.equal(gw.requests.length, 2);
    // 第二次请求携带 tool_result
    const second = gw.requests[1].body;
    assert.equal(second.model, "deepseek-v4-flash");
    assert.ok(second.tools.some((t) => t.name === "Read"));
    assert.ok(!second.tools.some((t) => t.name === "Skill"), "无技能时不暴露 Skill 工具");
    const last_user = second.messages[second.messages.length - 1];
    assert.equal(last_user.role, "user");
    assert.ok(Array.isArray(last_user.content));
    assert.equal(last_user.content[0].type, "tool_result");
    assert.match(last_user.content[0].content, /hello-from-file/);

    // 用量/费用/会话持久化
    assert.equal(runner.usage.it, 50);
    assert.equal(runner.usage.ot, 22);
    assert.ok(runner.usage.cost > 0);
    assert.equal(runner.usage.turns, 1);
    assert.ok(runner.ContextUsed_() > 0 && runner.ContextUsed_() <= config.context_limit);
    const loaded = LoadSessionFile_(store.FilePath());
    assert.equal(loaded.messages.length, 4);
    assert.equal(loaded.meta.usage.it, 50);
    assert.equal(loaded.meta.model, "deepseek-v4-flash");
    // 请求头带凭据
    assert.equal(gw.requests[0].headers["x-api-key"], "sk-test-token-1234");
    assert.equal(gw.requests[0].headers["authorization"], "Bearer sk-test-token-1234");
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("AgentRunner：非流式 JSON 兜底；技能进入 system prompt 并可由 Skill 工具加载", async () => {
  const tmp = MakeTempDir_();
  tmp.WriteSkill("demo", "---\nname: demo\ndescription: 演示技能\n---\n按 $ARGUMENTS 执行演示步骤。");
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.body.messages.length === 1) {
      // 工具调用轮（SSE）
      WriteSse_(res, BuildAnthropicSse_({ tools: [{ id: "toolu_skill", name: "Skill", input: { skill: "demo", args: "ABC" } }] }));
    } else {
      // 非流式 JSON 响应兜底
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        id: "msg_json",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "技能已加载完成" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 15, output_tokens: 6 },
      }));
    }
  });
  try {
    const config = MakeConfig_(tmp, gw.base_url);
    assert.equal(config.skills.length, 1);
    const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
    store.Create({ cwd: tmp.dir });
    const runner = MakeRunner_(config, store);
    const result = await runner.RunTurn("执行 demo 技能", { hooks: {} });
    assert.equal(result.text, "技能已加载完成");
    const first = gw.requests[0].body;
    assert.ok(first.system.includes("可用技能"));
    assert.ok(first.system.includes("demo"));
    assert.ok(first.tools.some((t) => t.name === "Skill"));
    const second = gw.requests[1].body;
    const tool_result = second.messages[second.messages.length - 1].content[0];
    assert.match(tool_result.content, /Base directory for this skill/);
    assert.match(tool_result.content, /按 ABC 执行演示步骤/);
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("AgentRunner：步数上限触发收尾模式（不执行超限工具）", async () => {
  const tmp = MakeTempDir_();
  let tool_runs = 0;
  const gw = await StartFakeGateway_((rec, res) => {
    const final_mode = String(rec.body.system || "").includes("收尾模式");
    if (final_mode) {
      WriteSse_(res, BuildAnthropicSse_({ text: "最终总结", stop_reason: "end_turn" }));
    } else if (rec.body.messages.length === 1) {
      WriteSse_(res, BuildAnthropicSse_({ tools: [{ id: "t1", name: "RunTool", input: {} }] }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ tools: [{ id: "t2", name: "RunTool", input: {} }] }));
    }
  });
  try {
    const config = MakeConfig_(tmp, gw.base_url);
    config.max_steps = 1;
    const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
    store.Create({ cwd: tmp.dir });
    const runner = new AgentRunner({
      config, session: store,
      permission: new PermissionManager({ mode: "bypassPermissions", roots: NormalizeRoots_(tmp.dir) }),
      tool_executor: async (name) => { tool_runs++; return `ran ${name}`; },
    });
    const notices = [];
    const result = await runner.RunTurn("go", { hooks: { onNotice: (x) => notices.push(x) } });
    assert.equal(result.text, "最终总结");
    assert.equal(tool_runs, 1, "第二次 tool_use 超过步数上限不应执行");
    assert.equal(gw.requests.length, 3);
    const final_req = gw.requests[2].body;
    assert.ok(String(final_req.system).includes("收尾模式"));
    assert.equal(final_req.tools, undefined);
    assert.ok(notices.some((n) => n.includes("上限")));
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("AgentRunner：HTTP 错误可读 + 失败回滚历史与持久化", async () => {
  const tmp = MakeTempDir_();
  const gw = await StartFakeGateway_((rec, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid api key" } }));
  });
  try {
    const config = MakeConfig_(tmp, gw.base_url);
    const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
    store.Create({ cwd: tmp.dir });
    const runner = MakeRunner_(config, store);
    await assert.rejects(() => runner.RunTurn("hi", {}), /API Key 无效或未授权（HTTP 401）/);
    assert.equal(runner.messages.length, 0);
    assert.equal(store.GetMessages().length, 0);
    const loaded = LoadSessionFile_(store.FilePath());
    assert.equal(loaded.messages.length, 0);
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("AgentRunner：500 重试后成功（可注入重试间隔）", async () => {
  const tmp = MakeTempDir_();
  const gw = await StartFakeGateway_((rec, res, n) => {
    if (n === 1) {
      res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "0" });
      res.end("overloaded");
      return;
    }
    WriteSse_(res, BuildAnthropicSse_({ text: "重试成功" }));
  });
  try {
    const config = MakeConfig_(tmp, gw.base_url);
    const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
    store.Create({ cwd: tmp.dir });
    const runner = MakeRunner_(config, store);
    // 用 max_retries=1 的自定义 client 避免 500ms 默认等待过久？默认 500ms 可接受。
    const retries = [];
    const result = await runner.RunTurn("hi", { hooks: { onRetry: (info) => retries.push(info) } });
    assert.equal(result.text, "重试成功");
    assert.equal(gw.requests.length, 2);
    assert.equal(retries.length, 1);
    assert.ok(retries[0].delay_ms >= 0);
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("AgentRunner：AbortSignal 取消请求抛 AbortError 并回滚", async () => {
  const tmp = MakeTempDir_();
  const gw = await StartFakeGateway_((rec, res) => {
    // 故意延迟响应，等待客户端 abort
    setTimeout(() => {
      if (!res.writableEnded) WriteSse_(res, BuildAnthropicSse_({ text: "late" }));
    }, 400);
  });
  try {
    const config = MakeConfig_(tmp, gw.base_url);
    const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
    store.Create({ cwd: tmp.dir });
    const runner = MakeRunner_(config, store);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(
      () => runner.RunTurn("hi", { signal: ac.signal, hooks: {} }),
      (err) => IsAbortError_(err),
    );
    assert.equal(runner.messages.length, 0);
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("AgentRunner：Compact_ 摘要压缩历史并持久化", async () => {
  const tmp = MakeTempDir_();
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.body.stream === false) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        content: [{ type: "text", text: "这是摘要：讨论了 alpha 和 beta。" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 8, output_tokens: 4 },
      }));
      return;
    }
    WriteSse_(res, BuildAnthropicSse_({ text: "ok" }));
  });
  try {
    const config = MakeConfig_(tmp, gw.base_url);
    config.context_limit = 500;
    const store = new CliSessionStore({ sessions_dir: config.sessions_dir });
    store.Create({ cwd: tmp.dir });
    const runner = MakeRunner_(config, store);
    for (let i = 0; i < 6; i++) {
      runner.messages.push({ role: "user", content: `用户消息 ${i}: ${"内容".repeat(80)} alpha beta` });
      runner.messages.push({ role: "assistant", content: [{ type: "text", text: `助手回复 ${i}: ${"内容".repeat(80)}` }] });
    }
    store.ReplaceMessages(runner.messages);
    const notices = [];
    const res = await runner.Compact_(null, { onNotice: (n) => notices.push(n) }, { force: true });
    assert.equal(res.ok, true);
    assert.match(res.summary, /这是摘要/);
    assert.ok(runner.messages.length < 12);
    assert.ok(String(runner.messages[0].content).includes("[此前对话摘要]"));
    assert.ok(String(runner.messages[0].content).includes("这是摘要"));
    assert.ok(notices.some((n) => n.includes("已压缩历史上下文")));
    const loaded = LoadSessionFile_(store.FilePath());
    assert.equal(loaded.messages.length, runner.messages.length);
    // CompleteText_ 调用计入成本/用量
    assert.ok(runner.usage.it >= 8 && runner.usage.ot >= 4);
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("BuildCliConfig_：读取 ~/.sessiondae/.sedae-config.yaml（YAML 自有配置）与 data_dir 覆盖", () => {
  const tmp = MakeTempDir_();
  try {
    const home = join(tmp.dir, "home");
    const cfg_dir = join(home, ".sessiondae");
    mkdirSync(cfg_dir, { recursive: true });
    const yaml_path = join(cfg_dir, ".sedae-config.yaml");
    writeFileSync(yaml_path, [
      "# sessionDae 自有配置",
      "version: 1",
      "source: manual",
      "base_url: https://yaml-gw.example.com/anthropic/",
      'api_key: "sk-yaml-test-key"',
      "model: yaml-model",
      "models:",
      "  - yaml-model",
      '  - "other[1M]"',
    ].join("\n"), "utf8");
    const env = { HOME: home, USERPROFILE: home };
    assert.equal(ResolveOwnConfigPath_(env), yaml_path);
    const config = BuildCliConfig_(ParseArgs_([]), { env, cwd: tmp.dir });
    assert.equal(config.base_url, "https://yaml-gw.example.com/anthropic");
    assert.equal(config.token, "sk-yaml-test-key");
    assert.equal(config.model, "yaml-model");
    assert.equal(config.own_config_path, yaml_path);

    // SESSIONDAE_WEB_DATA_DIR 覆盖时配置也位于数据目录
    const data_dir = join(tmp.dir, "data-yaml");
    mkdirSync(data_dir, { recursive: true });
    const data_cfg = join(data_dir, ".sedae-config.yaml");
    writeFileSync(data_cfg, "base_url: https://data-gw.example.com\napi_key: k-data\nmodel: data-model\n", "utf8");
    const env2 = { HOME: home, USERPROFILE: home, SESSIONDAE_WEB_DATA_DIR: data_dir };
    assert.equal(ResolveOwnConfigPath_(env2), data_cfg);
    const config2 = BuildCliConfig_(ParseArgs_([]), { env: env2, cwd: tmp.dir });
    assert.equal(config2.base_url, "https://data-gw.example.com");
    assert.equal(config2.token, "k-data");
  } finally {
    tmp.Cleanup();
  }
});
