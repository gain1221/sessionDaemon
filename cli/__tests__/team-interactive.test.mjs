// sessionDae/cli/__tests__/team-interactive.test.mjs
// 交互模式与 -p 模式的团队协作集成测试（fake HTTP 团队服务端 + fake gateway + 子进程 CLI）：
//   - 运行中收到的 <teammate-message> / 普通整行输入进入队列，回合结束后按 FIFO 自动处理；
//   - 权限对话框打开期间到达的 teammate 消息被缓冲，不触发数字快捷键 / 确认 / 取消，结束后再处理；
//   - `/<团队名> <prompt>` 斜杠命令（用法提示 / 未知命令 / 内置命令优先 / tasks-loopback）；
//   - `/exit` 触发 /leave 释放当前任务并停止心跳；
//   - `-p` 模式：准备团队会话、注册团队工具、调用团队工具、结束 leave；stream-json init 工具列表含团队工具。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ParseArgs_ } from "../src/args.mjs";
import { BuildCliConfig_ } from "../src/config.mjs";
import { RunPrint_ } from "../src/app/print.mjs";
import { TEAM_TOOL_NAMES } from "../src/team/tools.mjs";
import { StripAnsi_ } from "../src/ui/claude-tui.mjs";
import { MakeTempDir_, StartFakeGateway_, BuildAnthropicSse_, WriteSse_ } from "./helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(__dirname, "../index.mjs");
const TEAM_ENV_ALL_KEYS = [
  "SESSIONDAE_TEAM_ID", "SESSIONDAE_AGENT_ID", "SESSIONDAE_AGENT_ROLE", "SESSIONDAE_TEAM_DIR",
  "SESSIONDAE_WEB_PORT", "SESSIONDAE_TEAM_TOKEN", "SESSIONDAE_SESSION_ID", "SESSIONDAE_TEAM_HEARTBEAT_MS",
];

const Sleep_ = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function FakeOut_() {
  let data = "";
  return { write(s) { data += String(s); }, get text() { return data; } };
}

function TeamMeta_(over = {}) {
  return {
    id: "team-1",
    name: "alpha",
    workspace: "",
    status: "active",
    lead_agent_id: "a-lead",
    team_token: "tok-abc",
    member_sessions: [
      { agent_id: "a-lead", agent_name: "boss", session_id: "s-lead" },
      { agent_id: "a-work", agent_name: "worker-a", session_id: "s-a" },
    ],
    ...over,
  };
}

function TeamEnv_(port, over = {}) {
  return {
    SESSIONDAE_TEAM_ID: "team-1",
    SESSIONDAE_AGENT_ID: "a-lead",
    SESSIONDAE_AGENT_ROLE: "lead",
    SESSIONDAE_TEAM_DIR: "/tmp/teams/team-1",
    SESSIONDAE_WEB_PORT: String(port),
    SESSIONDAE_TEAM_TOKEN: "tok-abc",
    SESSIONDAE_SESSION_ID: "s-lead",
    ...over,
  };
}

function CleanEnv_(extra = {}) {
  const env = { ...process.env };
  for (const k of TEAM_ENV_ALL_KEYS) delete env[k];
  delete env.SESSIONDAE_LOCAL_TOKEN;
  return { ...env, ...extra };
}

function CliEnv_(tmp, gateway_url, extra = {}) {
  return CleanEnv_({
    ANTHROPIC_BASE_URL: gateway_url,
    ANTHROPIC_AUTH_TOKEN: "sk-team-test-1234",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
    SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
    SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
    SESSIONDAE_CLI_SESSIONS_DIR: join(tmp.dir, "sessions"),
    ...extra,
  });
}

function LastUserText_(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      const texts = m.content.filter((b) => b && b.type === "text").map((b) => b.text || "");
      if (texts.length > 0) return texts.join("\n");
      return JSON.stringify(m.content);
    }
  }
  return "";
}

async function StartTeamHttp_(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); } catch { body = null; }
      const rec = { method: req.method, path: req.url, headers: req.headers, body };
      requests.push(rec);
      try {
        const out = await handler(rec, res, requests.length);
        if (res.writableEnded) return;
        if (out === undefined) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "not_found" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out));
      } catch (err) {
        if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err?.message || err) }));
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    port,
    requests,
    CountPath_: (path) => requests.filter((r) => r.path === path).length,
    Close: () => new Promise((r) => server.close(r)),
  };
}

function StartCli_(env, cwd) {
  const child = spawn(process.execPath, [CLI_ENTRY], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  let exit_code = null;
  child.stdout.on("data", (d) => { out += String(d); });
  child.stderr.on("data", (d) => { err += String(d); });
  child.on("exit", (code) => { exit_code = code; });

  const waitFor_ = async (fn, timeout_ms = 15000, label = "condition") => {
    const start = Date.now();
    for (;;) {
      if (fn()) return;
      if (Date.now() - start > timeout_ms) {
        throw new Error(`timeout waiting for ${label}; out tail:\n${out.slice(-1800)}\nerr tail:\n${err.slice(-800)}`);
      }
      await Sleep_(25);
    }
  };
  const events_ = () => {
    const evs = [];
    const re = /\x1b\]9997;([^\x07]+)\x07/g;
    let m;
    while ((m = re.exec(out))) {
      try { evs.push(JSON.parse(Buffer.from(m[1], "base64").toString("utf8"))); } catch { /* ignore */ }
    }
    return evs;
  };
  return {
    child,
    out: () => out,
    err: () => err,
    clean: () => StripAnsi_(out),
    events: events_,
    waitFor: waitFor_,
    write: (s) => { child.stdin.write(s); },
    waitExit: async (timeout_ms = 8000) => {
      await waitFor_(() => exit_code !== null, timeout_ms, "process exit");
      return exit_code;
    },
    stop: () => { try { child.kill(); } catch { /* ignore */ } },
  };
}

// ---------- 1. 运行中消息排队 ----------

test("交互模式：运行中收到的 teammate 消息与整行输入排队，回合结束后按 FIFO 自动处理", async () => {
  const tmp = MakeTempDir_();
  let release_first = null;
  const first_gate = new Promise((r) => { release_first = r; });
  const gateway = await StartFakeGateway_(async (rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const last = LastUserText_(rec.body.messages);
    if (rec.body.messages.length === 1) {
      await first_gate;
      WriteSse_(res, BuildAnthropicSse_({ text: "第一回合完成", input_tokens: 10, output_tokens: 5 }));
    } else if (last.includes("<teammate-message")) {
      WriteSse_(res, BuildAnthropicSse_({ text: "已处理队友消息", input_tokens: 11, output_tokens: 6 }));
    } else if (last.includes("第二条排队")) {
      WriteSse_(res, BuildAnthropicSse_({ text: "已处理第二条", input_tokens: 12, output_tokens: 7 }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "其他回复" }));
    }
  });
  let cli = null;
  try {
    const env = CliEnv_(tmp, gateway.base_url);
    cli = StartCli_(env, tmp.dir);
    await cli.waitFor(() => cli.out().includes("sessionDae CLI") && cli.out().includes("❯"), 12000, "banner+prompt");

    cli.write("开始第一回合\r");
    await cli.waitFor(() => gateway.requests.length >= 1, 10000, "first request");

    // 运行中注入 teammate 消息（与 pty-submit 一致：括号粘贴帧 + 延迟回车），再来一条普通输入
    const teammate = '<teammate-message teammate_id="a-work" from="worker-a" role="member" team="alpha" message_id="m1">\n开始任务 1\n</teammate-message>';
    cli.write(`\x1b[200~${teammate}\x1b[201~`);
    await Sleep_(30);
    cli.write("\r");
    cli.write("第二条排队\r");
    await Sleep_(120);
    assert.equal(gateway.requests.length, 1, "第一回合仍在进行，不应提前发起新请求");

    release_first();
    await cli.waitFor(() => gateway.requests.length >= 3, 15000, "3 requests");
    await cli.waitFor(() => cli.clean().includes("已处理第二条"), 8000, "final answer");

    // 请求顺序与内容：第一回合未被打断 → teammate 消息 → 第二条排队
    const req2_messages = gateway.requests[1].body.messages;
    const last2 = LastUserText_(req2_messages);
    assert.ok(last2.includes("<teammate-message"), `req2 last user should be teammate message: ${last2}`);
    assert.ok(last2.includes('from="worker-a"'));
    assert.ok(last2.includes("开始任务 1"));
    assert.ok(JSON.stringify(req2_messages).includes("第一回合完成"), "first turn must finish before queued message");
    const last3 = LastUserText_(gateway.requests[2].body.messages);
    assert.ok(last3.includes("第二条排队"), `req3 last user should be second queued input: ${last3}`);

    assert.ok(!cli.clean().includes("已中断"), "running turn must not be interrupted by teammate message");
    const events = cli.events();
    assert.ok(events.some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("第一回合完成")));
    assert.ok(events.some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("已处理队友消息")));
    assert.ok(events.some((e) => e.type === "user_message" && String(e.content?.text || "").includes("<teammate-message")));

    cli.write("\x04");
    await cli.waitExit();
  } finally {
    try { cli?.stop(); } catch { /* ignore */ }
    await gateway.Close();
    tmp.Cleanup();
  }
});

// ---------- 2. 对话框防误触 ----------

test("交互模式：权限对话框期间注入含数字的 teammate 消息不误触，结束后再排队处理", async () => {
  const tmp = MakeTempDir_();
  const gateway = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const last = LastUserText_(rec.body.messages);
    if (rec.body.messages.length === 1) {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_perm", name: "Bash", input: { command: "touch perm-marker.txt" } }],
        input_tokens: 20, output_tokens: 10,
      }));
    } else if (last.includes("请处理任务A")) {
      WriteSse_(res, BuildAnthropicSse_({ text: "已处理对话框后的队友消息", input_tokens: 30, output_tokens: 12 }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "对话框后完成", input_tokens: 25, output_tokens: 8 }));
    }
  });
  let cli = null;
  try {
    // 默认权限模式：Bash `touch` 不在只读命令集合 → 弹出权限确认对话框
    const env = CliEnv_(tmp, gateway.base_url);
    cli = StartCli_(env, tmp.dir);
    await cli.waitFor(() => cli.out().includes("sessionDae CLI") && cli.out().includes("❯"), 12000, "banner+prompt");

    cli.write("执行写文件\r");
    await cli.waitFor(() => cli.events().some((e) => e.type === "tui_dialog" && e.content?.status === "open"), 10000, "permission dialog open");

    // 对话框期间注入含数字 1 的 teammate 消息 + 回车
    const teammate = '<teammate-message teammate_id="a-work" from="worker-a" role="member" team="alpha" message_id="m2">\n1. 请处理任务A\n</teammate-message>';
    cli.write(`\x1b[200~${teammate}\x1b[201~`);
    await Sleep_(30);
    cli.write("\r");
    await Sleep_(220);

    const evs_mid = cli.events();
    const open_count = evs_mid.filter((e) => e.type === "tui_dialog" && e.content?.status === "open").length;
    const closed_mid = evs_mid.filter((e) => e.type === "tui_dialog" && e.content?.status === "closed").length;
    assert.ok(open_count >= 1, "dialog should be open");
    assert.equal(closed_mid, 0, "teammate message must not confirm/cancel the dialog");
    assert.ok(!cli.clean().includes("已选择：允许一次"), "digit 1 inside teammate message must not pick option 1");
    assert.ok(!cli.clean().includes("已选择：本会话"), "digit 1 inside teammate message must not pick always-allow");
    assert.equal(existsSync(join(tmp.dir, "perm-marker.txt")), false, "denied tool must not have run");

    // 用户按 3（拒绝）关闭对话框
    cli.write("3");
    await cli.waitFor(() => cli.events().some((e) => e.type === "tui_dialog" && e.content?.status === "closed"), 5000, "dialog closed");
    await cli.waitFor(() => gateway.requests.length >= 3, 15000, "3 requests after dialog");
    await cli.waitFor(() => cli.clean().includes("已处理对话框后的队友消息"), 8000, "queued teammate message processed");

    // 被拒绝的工具结果 → 回合继续完成 → 之后才处理排队的 teammate 消息
    const req2 = gateway.requests[1].body.messages;
    assert.ok(JSON.stringify(req2).includes("用户拒绝了该操作"), "tool_result should record denial");
    const last3 = LastUserText_(gateway.requests[2].body.messages);
    assert.ok(last3.includes("<teammate-message"), `third turn should be queued teammate message: ${last3}`);
    assert.ok(last3.includes("请处理任务A"));
    assert.equal(existsSync(join(tmp.dir, "perm-marker.txt")), false, "denied tool must not have run after dialog close");
    assert.ok(cli.clean().includes("对话框后完成"));

    cli.write("\x04");
    await cli.waitExit();
  } finally {
    try { cli?.stop(); } catch { /* ignore */ }
    await gateway.Close();
    tmp.Cleanup();
  }
});

// ---------- 3. 团队斜杠命令 ----------

test("交互模式：/<团队名> <prompt> 斜杠命令（提交 / 用法 / 未知命令 / 内置优先）", async () => {
  const tmp = MakeTempDir_();
  const team_http = await StartTeamHttp_((rec) => {
    if (rec.method === "GET" && rec.path === "/api/teams") {
      return {
        teams: [
          { id: "team-1", name: "test-team", status: "active" },
          { id: "team-2", name: "other", status: "dissolved" },
        ],
      };
    }
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/tasks-loopback") {
      return { ok: true, task_id: "t-slash-1" };
    }
    return undefined;
  });
  const gateway = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    WriteSse_(res, BuildAnthropicSse_({ text: "不应调用模型" }));
  });
  let cli = null;
  try {
    const env = CliEnv_(tmp, gateway.base_url, {
      SESSIONDAE_WEB_PORT: String(team_http.port),
      SESSIONDAE_LOCAL_TOKEN: "lt-slash",
    });
    cli = StartCli_(env, tmp.dir);
    await cli.waitFor(() => cli.out().includes("sessionDae CLI") && cli.out().includes("❯"), 12000, "banner+prompt");

    // 提交任务
    cli.write("/test-team 检查登录模块\r");
    await cli.waitFor(() => cli.clean().includes("已向团队「test-team」提交任务：t-slash-1"), 8000, "slash task submitted");
    const loop_reqs = team_http.requests.filter((r) => r.path === "/api/teams/team-1/tasks-loopback");
    assert.equal(loop_reqs.length, 1);
    assert.deepEqual(loop_reqs[0].body, { prompt: "检查登录模块" });
    assert.equal(loop_reqs[0].headers["x-sessiondae-local-token"], "lt-slash");
    const teams_get = team_http.requests.find((r) => r.method === "GET" && r.path === "/api/teams");
    assert.ok(teams_get, "should query /api/teams");
    assert.equal(teams_get.headers["x-sessiondae-local-token"], "lt-slash");

    // 缺少 prompt → 用法提示，不调用接口
    cli.write("/test-team\r");
    await cli.waitFor(() => cli.clean().includes("用法：/test-team <prompt>"), 8000, "usage message");
    assert.equal(team_http.requests.filter((r) => r.path === "/api/teams/team-1/tasks-loopback").length, 1, "usage must not submit");

    // 不存在的团队 → 原有未知命令提示
    cli.write("/ghost hello\r");
    await cli.waitFor(() => cli.clean().includes("未知命令：/ghost"), 8000, "unknown command ghost");

    // 已解散的团队不算匹配（仅 active）
    cli.write("/other hello\r");
    await cli.waitFor(() => cli.clean().includes("未知命令：/other"), 8000, "dissolved team should not match");

    // 内置命令优先：/help 不查询团队列表
    const before_help = team_http.requests.length;
    cli.write("/help\r");
    await cli.waitFor(() => cli.clean().includes("当前工具："), 8000, "help output");
    assert.equal(team_http.requests.length, before_help, "builtin /help must not hit /api/teams");
    assert.equal(gateway.requests.length, 0, "slash commands must not call the model");

    cli.write("\x04");
    await cli.waitExit();
  } finally {
    try { cli?.stop(); } catch { /* ignore */ }
    await gateway.Close();
    await team_http.Close();
    tmp.Cleanup();
  }
});

// ---------- 4. 团队会话：工具调用 / 心跳 / /exit 清理 ----------

test("交互模式：团队会话调用团队工具、发送心跳，/exit 释放任务并停止心跳", async () => {
  const tmp = MakeTempDir_();
  const meta = TeamMeta_({ workspace: tmp.dir });
  const task1 = { id: "t1", title: "实现登录", description: "写接口", status: "pending", assigned_to: null, dependencies: [] };
  const team_http = await StartTeamHttp_((rec) => {
    if (rec.method === "GET" && rec.path === "/api/teams/team-1") return { team: meta };
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/re-register") return { ok: true, drifted: false };
    if (rec.method === "GET" && rec.path === "/api/teams/team-1/tasks") return { tasks: [task1] };
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/tasks/t1/claim") {
      return { ok: true, task: { ...task1, status: "in_progress", assigned_to: "a-lead" } };
    }
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/tasks/t1/heartbeat") return { ok: true };
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/leave") return { ok: true };
    return undefined;
  });
  const gateway = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    if (rec.body.messages.length === 1) {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_claim", name: "TaskUpdate", input: { taskId: "t1", status: "in_progress" } }],
        input_tokens: 30, output_tokens: 12,
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "已认领任务 t1", input_tokens: 40, output_tokens: 10 }));
    }
  });
  let cli = null;
  try {
    const env = CliEnv_(tmp, gateway.base_url, {
      ...TeamEnv_(team_http.port, { SESSIONDAE_TEAM_DIR: join(tmp.dir, "teams", "team-1") }),
      SESSIONDAE_TEAM_HEARTBEAT_MS: "40",
      SESSIONDAE_LOCAL_TOKEN: "lt-team",
    });
    cli = StartCli_(env, tmp.dir);
    await cli.waitFor(() => cli.out().includes("sessionDae CLI") && cli.out().includes("❯"), 12000, "banner+prompt");

    // 启动准备：GET team + re-register；横幅显示团队信息
    assert.ok(cli.clean().includes("团队：alpha"), "banner should display team info");
    const get_team = team_http.requests.find((r) => r.method === "GET" && r.path === "/api/teams/team-1");
    assert.ok(get_team, "Prepare_ should GET team meta");
    assert.equal(get_team.headers["x-sessiondae-team-token"], "tok-abc");
    assert.equal(get_team.headers["x-sessiondae-agent-id"], "a-lead");
    assert.equal(get_team.headers["x-sessiondae-local-token"], "lt-team");
    const rereg = team_http.requests.find((r) => r.path === "/api/teams/team-1/re-register");
    assert.ok(rereg, "Prepare_ should call re-register");
    assert.deepEqual(rereg.body, { agent_id: "a-lead", session_id: "s-lead" });

    cli.write("开始任务\r");
    await cli.waitFor(() => gateway.requests.length >= 2, 15000, "2 model requests");
    await cli.waitFor(() => cli.clean().includes("已认领任务 t1"), 8000, "claim result text");

    // 模型请求携带团队工具与团队系统提示
    const req1 = gateway.requests[0].body;
    const tool_names = (req1.tools || []).map((t) => t.name);
    for (const n of ["TaskCreate", "TaskList", "TaskGet", "TaskUpdate", "SendMessage", "SpawnTeammate"]) {
      assert.ok(tool_names.includes(n), `request tools missing ${n}`);
    }
    assert.ok(String(req1.system || "").includes("# Agent Teams 协作"), "system prompt should include team section");
    assert.ok(String(req1.system || "").includes("alpha"));
    assert.ok(JSON.stringify(req1.messages).includes("开始任务"));

    // 认领后按间隔发送心跳
    const heartbeat_path = "/api/teams/team-1/tasks/t1/heartbeat";
    await cli.waitFor(() => team_http.CountPath_(heartbeat_path) >= 2, 6000, "heartbeats");
    const claim = team_http.requests.find((r) => r.path === "/api/teams/team-1/tasks/t1/claim");
    assert.ok(claim, "TaskUpdate in_progress should call claim");
    assert.equal(claim.headers["x-sessiondae-team-token"], "tok-abc");

    // /exit → /leave 释放当前任务并停止心跳
    cli.write("/exit\r");
    const code = await cli.waitExit(8000);
    assert.equal(code, 0);
    const leave = team_http.requests.find((r) => r.method === "POST" && r.path === "/api/teams/team-1/leave");
    assert.ok(leave, "exit should call /leave");
    assert.deepEqual(leave.body, { current_task_id: "t1" });
    assert.equal(leave.headers["x-sessiondae-team-token"], "tok-abc");
    assert.equal(leave.headers["x-sessiondae-agent-id"], "a-lead");
    assert.equal(leave.headers["x-sessiondae-local-token"], "lt-team");
    const hb_after_exit = team_http.CountPath_(heartbeat_path);
    await Sleep_(160);
    assert.equal(team_http.CountPath_(heartbeat_path), hb_after_exit, "heartbeat must stop after exit");
  } finally {
    try { cli?.stop(); } catch { /* ignore */ }
    await gateway.Close();
    await team_http.Close();
    tmp.Cleanup();
  }
});

// ---------- 5. -p 模式团队支持 ----------

test("-p 团队模式：调用团队工具并结束 leave；stream-json init 工具列表包含团队工具", async () => {
  const tmp = MakeTempDir_();
  const meta = TeamMeta_();
  const team_http = await StartTeamHttp_((rec) => {
    if (rec.method === "GET" && rec.path === "/api/teams/team-1") return { team: meta };
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/re-register") return { ok: true };
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/tasks") return { ok: true, task_id: "t-print-1" };
    if (rec.method === "POST" && rec.path === "/api/teams/team-1/leave") return { ok: true };
    return undefined;
  });
  const gateway = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    if (rec.body.messages.length === 1) {
      WriteSse_(res, BuildAnthropicSse_({
        tools: [{ id: "toolu_tc", name: "TaskCreate", input: { subject: "实现登录", description: "写接口" } }],
        input_tokens: 18, output_tokens: 9,
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "已创建任务", input_tokens: 26, output_tokens: 8 }));
    }
  });
  const prev_local = process.env.SESSIONDAE_LOCAL_TOKEN;
  process.env.SESSIONDAE_LOCAL_TOKEN = "lt-print";
  try {
    const env = {
      ANTHROPIC_BASE_URL: gateway.base_url,
      ANTHROPIC_AUTH_TOKEN: "sk-team-test-1234",
      ANTHROPIC_MODEL: "deepseek-v4-flash",
      SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
      SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
      SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
      SESSIONDAE_CLI_SESSIONS_DIR: join(tmp.dir, "sessions"),
      ...TeamEnv_(team_http.port, { SESSIONDAE_TEAM_DIR: join(tmp.dir, "teams", "team-1") }),
    };
    const args = ParseArgs_(["-p", "创建任务并完成", "--output-format", "text", "--dangerously-skip-permissions"]);
    const config = BuildCliConfig_(args, { env, cwd: tmp.dir });
    const stdout = FakeOut_();
    const stderr = FakeOut_();
    const code = await RunPrint_(config, args, { stdout, stderr });
    assert.equal(code, 0, `RunPrint_ failed: ${stderr.text}`);
    assert.equal(stderr.text, "");
    assert.equal(stdout.text.trim(), "已创建任务");

    // 工具调用通过 loopback 团队接口创建任务，携带鉴权头与 local token
    const create_req = team_http.requests.find((r) => r.method === "POST" && r.path === "/api/teams/team-1/tasks");
    assert.ok(create_req, "TaskCreate should POST /tasks");
    assert.deepEqual(create_req.body, {
      title: "实现登录", description: "写接口", assigned_to: null, dependencies: [],
    });
    assert.equal(create_req.headers["x-sessiondae-team-token"], "tok-abc");
    assert.equal(create_req.headers["x-sessiondae-agent-id"], "a-lead");
    assert.equal(create_req.headers["x-sessiondae-local-token"], "lt-print");
    // 结束调用 leave
    const leave = team_http.requests.find((r) => r.path === "/api/teams/team-1/leave");
    assert.ok(leave, "RunPrint_ should Dispose team session (leave)");
    assert.equal(team_http.requests.indexOf(leave) > team_http.requests.indexOf(create_req), true);
    // 模型请求包含团队工具与团队提示
    const req1 = gateway.requests[0].body;
    const tool_names = (req1.tools || []).map((t) => t.name);
    for (const n of TEAM_TOOL_NAMES) assert.ok(tool_names.includes(n), `-p tools missing ${n}`);
    assert.ok(String(req1.system || "").includes("# Agent Teams 协作"));

    // stream-json：init 事件的 tools 包含团队工具
    const gateway2 = await StartFakeGateway_((rec, res) => {
      if (rec.method === "GET" && rec.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      WriteSse_(res, BuildAnthropicSse_({ text: "完成" }));
    });
    try {
      const env2 = { ...env, ANTHROPIC_BASE_URL: gateway2.base_url };
      const args2 = ParseArgs_(["-p", "你好", "--output-format", "stream-json", "--no-session-persistence", "--dangerously-skip-permissions"]);
      const config2 = BuildCliConfig_(args2, { env: env2, cwd: tmp.dir });
      const stdout2 = FakeOut_();
      const stderr2 = FakeOut_();
      const code2 = await RunPrint_(config2, args2, { stdout: stdout2, stderr: stderr2 });
      assert.equal(code2, 0, `stream-json RunPrint_ failed: ${stderr2.text}`);
      const lines = stdout2.text.trim().split(/\r?\n/).map((l) => JSON.parse(l));
      const init = lines.find((l) => l.type === "system" && l.subtype === "init");
      assert.ok(init, "stream-json should emit init");
      for (const n of TEAM_TOOL_NAMES) assert.ok(init.tools.includes(n), `init tools missing ${n}`);
    } finally {
      await gateway2.Close();
    }
  } finally {
    if (prev_local === undefined) delete process.env.SESSIONDAE_LOCAL_TOKEN;
    else process.env.SESSIONDAE_LOCAL_TOKEN = prev_local;
    await gateway.Close();
    await team_http.Close();
    tmp.Cleanup();
  }
});
