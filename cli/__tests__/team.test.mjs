// sessionDae/cli/__tests__/team.test.mjs
// CLI Agent Teams 核心模块单测：环境识别、loopback 客户端、运行态与心跳、
// 6 个团队工具、系统提示注入、权限自动放行、工具注册过滤与 -p/交互接入的配置准备。

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { ParseArgs_ } from "../src/args.mjs";
import { BuildCliConfig_ } from "../src/config.mjs";
import { GetTeamConfig_, ResolveLoopbackPort_, TEAM_ENV_KEYS } from "../src/team/env.mjs";
import { CreateTeamClient_, DescribeTeamApiError_, TEAM_ERROR_HINTS_ } from "../src/team/client.mjs";
import { CreateTeamRuntime_ } from "../src/team/state.mjs";
import { ExecuteTeamTool_, TEAM_TOOL_NAMES, TEAM_TOOL_DEFINITIONS } from "../src/team/tools.mjs";
import { BuildTeamPrompt_ } from "../src/team/prompt.mjs";
import { PrepareTeamSession_ } from "../src/team/session.mjs";
import { BuildSystemPrompt_ } from "../src/agent/prompt.mjs";
import { AgentRunner } from "../src/agent/loop.mjs";
import { BuildToolDefinitions_, BASE_TOOL_DEFINITIONS, ExecuteTool_ } from "../src/tools/registry.mjs";
import { PermissionManager } from "../src/tools/permissions.mjs";
import { NormalizeRoots_ } from "../src/tools/paths.mjs";
import { MakeTempDir_ } from "./helpers.mjs";

const Sleep_ = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function BaseEnv_(tmp, extra = {}) {
  return {
    ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
    ANTHROPIC_AUTH_TOKEN: "sk-test-token-1234",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
    SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
    SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
    SESSIONDAE_CLI_SESSIONS_DIR: join(tmp.dir, "sessions"),
    ...extra,
  };
}

function TeamEnv_(over = {}) {
  return {
    SESSIONDAE_TEAM_ID: "team-1",
    SESSIONDAE_AGENT_ID: "a-lead",
    SESSIONDAE_AGENT_ROLE: "lead",
    SESSIONDAE_TEAM_DIR: "/tmp/teams/team-1",
    SESSIONDAE_WEB_PORT: "3456",
    SESSIONDAE_TEAM_TOKEN: "tok-abc",
    SESSIONDAE_SESSION_ID: "s-lead",
    ...over,
  };
}

function TeamCfg_(over = {}) {
  return {
    team_id: "team-1",
    agent_id: "a-lead",
    role: "lead",
    team_dir: "/tmp/teams/team-1",
    web_port: 3456,
    team_token: "tok-abc",
    session_id: "s-lead",
    ...over,
  };
}

function Meta_(over = {}) {
  return {
    id: "team-1",
    name: "alpha",
    workspace: "/tmp/ws",
    status: "active",
    lead_agent_id: "a-lead",
    team_token: "tok-abc",
    member_sessions: [
      { agent_id: "a-lead", agent_name: "boss", session_id: "s-lead" },
      { agent_id: "a-work", agent_name: "worker-a", session_id: "s-a" },
      { agent_id: "a-work2", agent_name: "worker-b", session_id: "s-b" },
    ],
    ...over,
  };
}

function Resp_(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body ?? {}) };
}

function MakeFetch_(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = new URL(url);
    const method = String(init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    const rec = { method, path: u.pathname + u.search, headers: init.headers || {}, body };
    calls.push(rec);
    const handler = routes[`${method} ${u.pathname}`];
    if (!handler) return Resp_(404, { error: "not_found" });
    const out = typeof handler === "function" ? await handler(rec) : handler;
    if (out && typeof out === "object" && "status" in out && "body" in out) return Resp_(out.status, out.body);
    return Resp_(200, out ?? {});
  };
  fn.calls = calls;
  return fn;
}

function MakeRuntimeClient_(meta, logs = []) {
  return {
    GetTeam: async (id) => { logs.push(["GetTeam", id]); return meta; },
    ReRegister: async (p) => { logs.push(["ReRegister", p]); return { ok: true }; },
    ClaimTask: async (id) => { logs.push(["ClaimTask", id]); return { ok: true, task: { id, title: "T-" + id, status: "in_progress" } }; },
    SubmitTask: async (id, p) => { logs.push(["SubmitTask", id, p]); return { ok: true }; },
    Heartbeat: async (id) => { logs.push(["Heartbeat", id]); return { ok: true }; },
    Leave: async (p) => { logs.push(["Leave", p]); return { ok: true }; },
    Logs: () => logs,
  };
}

async function MakeTeamCtx_({ agent_id = "a-lead", role = "lead", tasks = [], overrides = {}, meta_mutator = null } = {}) {
  const meta = Meta_();
  if (typeof meta_mutator === "function") meta_mutator(meta);
  const calls = [];
  const tasks_state = Array.isArray(tasks) ? tasks : [];
  const client = {
    GetTeam: async () => meta,
    ReRegister: async () => ({ ok: true }),
    ListTasks: async () => { calls.push({ m: "ListTasks" }); return tasks_state; },
    CreateTask: async (p) => { calls.push({ m: "CreateTask", p }); return { ok: true, task_id: "t-new" }; },
    UpdateTask: async (id, p) => { calls.push({ m: "UpdateTask", id, p }); return { ok: true, task: { id, ...p }, changed: Object.keys(p) }; },
    DeleteTask: async (id) => { calls.push({ m: "DeleteTask", id }); return { ok: true }; },
    ClaimTask: async (id) => { calls.push({ m: "ClaimTask", id }); return { ok: true, task: { id, title: "实现登录", status: "in_progress" } }; },
    SubmitTask: async (id, p) => { calls.push({ m: "SubmitTask", id, p }); return { ok: true }; },
    Heartbeat: async () => ({ ok: true }),
    SpawnTeammate: async (p) => { calls.push({ m: "SpawnTeammate", p }); return { ok: true, member: { agent_id: p.agent_id, agent_name: p.agent_name, session_id: "s-new" } }; },
    SendMessage: async (p) => { calls.push({ m: "SendMessage", p }); return { ok: true, message_id: "m1", seq: 1, delivered: [{ agent_id: "a-work", agent_name: "worker-a", session_id: "s-a" }], failed: [] }; },
    Leave: async (p) => { calls.push({ m: "Leave", p }); return { ok: true }; },
    ...overrides,
  };
  const team = CreateTeamRuntime_({ config: { team: TeamCfg_({ agent_id, role }) }, client, heartbeat_ms: 60000 });
  const prep = await team.Prepare_();
  assert.equal(prep.ok, true, `prepare failed: ${prep.warning}`);
  return { team, calls, meta, tasks_state };
}

// ---------- 环境识别 ----------

test("团队环境识别：GetTeamConfig_ / ResolveLoopbackPort_ / BuildCliConfig_", () => {
  assert.deepEqual(GetTeamConfig_({}), { config: null, warning: "" });
  assert.deepEqual(GetTeamConfig_(undefined), { config: null, warning: "" });
  assert.equal(TEAM_ENV_KEYS.length, 7);

  assert.deepEqual(GetTeamConfig_(TeamEnv_()), {
    config: {
      team_id: "team-1",
      agent_id: "a-lead",
      role: "lead",
      team_dir: "/tmp/teams/team-1",
      web_port: 3456,
      team_token: "tok-abc",
      session_id: "s-lead",
    },
    warning: "",
  });

  const upper = GetTeamConfig_(TeamEnv_({
    SESSIONDAE_AGENT_ROLE: " Member ",
    SESSIONDAE_WEB_PORT: " 8080 ",
    SESSIONDAE_TEAM_ID: " team-2 ",
  }));
  assert.equal(upper.config.role, "member");
  assert.equal(upper.config.web_port, 8080);
  assert.equal(upper.config.team_id, "team-2");

  const partial_env = TeamEnv_();
  delete partial_env.SESSIONDAE_TEAM_TOKEN;
  const partial = GetTeamConfig_(partial_env);
  assert.equal(partial.config, null);
  assert.match(partial.warning, /SESSIONDAE_TEAM/);
  assert.match(partial.warning, /SESSIONDAE_TEAM_TOKEN/);

  const bad_role = GetTeamConfig_(TeamEnv_({ SESSIONDAE_AGENT_ROLE: "boss" }));
  assert.equal(bad_role.config, null);
  assert.match(bad_role.warning, /SESSIONDAE_AGENT_ROLE/);

  for (const bad_port of ["0", "65536", "abc", "3000.5", "-1"]) {
    const r = GetTeamConfig_(TeamEnv_({ SESSIONDAE_WEB_PORT: bad_port }));
    assert.equal(r.config, null, `port ${bad_port} should be invalid`);
    assert.match(r.warning, /SESSIONDAE_WEB_PORT/);
  }

  assert.equal(ResolveLoopbackPort_({}), 0);
  assert.equal(ResolveLoopbackPort_({ SESSIONDAE_WEB_PORT: "4567" }), 4567);
  assert.equal(ResolveLoopbackPort_({ SESSIONDAE_WEB_PORT: "x" }), 0);
  assert.equal(ResolveLoopbackPort_({ SESSIONDAE_WEB_PORT: "70000" }), 0);

  const tmp = MakeTempDir_();
  try {
    const c1 = BuildCliConfig_(ParseArgs_([]), { env: BaseEnv_(tmp), cwd: tmp.dir });
    assert.equal(c1.team, null);
    assert.equal(c1.team_warning, "");

    const c2 = BuildCliConfig_(ParseArgs_([]), { env: { ...BaseEnv_(tmp), ...TeamEnv_() }, cwd: tmp.dir });
    assert.equal(c2.team.team_id, "team-1");
    assert.equal(c2.team.web_port, 3456);
    assert.equal(c2.team.role, "lead");
    assert.equal(c2.team.agent_id, "a-lead");
    assert.equal(c2.team_warning, "");

    const partial_env2 = TeamEnv_();
    delete partial_env2.SESSIONDAE_AGENT_ID;
    const c3 = BuildCliConfig_(ParseArgs_([]), { env: { ...BaseEnv_(tmp), ...partial_env2 }, cwd: tmp.dir });
    assert.equal(c3.team, null);
    assert.match(c3.team_warning, /SESSIONDAE_AGENT_ID/);
  } finally {
    tmp.Cleanup();
  }
});

// ---------- TeamClient ----------

test("TeamClient：路径/方法/鉴权头/查询参数", async () => {
  const fetch_fn = MakeFetch_({
    "GET /api/teams": { teams: [{ id: "t1", name: "alpha", status: "active" }] },
    "GET /api/teams/team-1": { team: { id: "team-1", name: "alpha" } },
    "GET /api/teams/team-1/tasks": { tasks: [{ id: "x", title: "T" }] },
    "POST /api/teams/team-1/tasks": (rec) => ({ ok: true, task_id: "t-1" }),
    "POST /api/teams/team-1/tasks/t-1/update": (rec) => ({ ok: true, changed: Object.keys(rec.body || {}) }),
    "POST /api/teams/team-1/tasks/t-1/delete": { ok: true },
    "POST /api/teams/team-1/tasks/t-1/claim": { ok: true, task: { id: "t-1", status: "in_progress" } },
    "POST /api/teams/team-1/tasks/t-1/submit": { ok: true },
    "POST /api/teams/team-1/tasks/t-1/heartbeat": { ok: true },
    "POST /api/teams/team-1/spawn": (rec) => ({ ok: true, member: { agent_id: rec.body?.agent_id, agent_name: rec.body?.agent_name } }),
    "POST /api/teams/team-1/messages": { ok: true, message_id: "m1", seq: 1, delivered: [], failed: [] },
    "GET /api/teams/team-1/messages": { ok: true, messages: [{ seq: 1 }], next_seq: 1 },
    "POST /api/teams/team-1/leave": { ok: true },
    "POST /api/teams/team-1/re-register": { ok: true, drifted: false },
    "POST /api/teams/team-2/tasks-loopback": (rec) => ({ ok: true, task_id: "t-slash" }),
  });
  const client = CreateTeamClient_({
    web_port: 3456,
    team_id: "team-1",
    team_token: "tok-abc",
    agent_id: "a-lead",
    local_token: "local-tok",
    fetch_impl: fetch_fn,
  });
  assert.equal(client.BaseUrl(), "http://127.0.0.1:3456");

  assert.deepEqual(await client.ListTeams(), [{ id: "t1", name: "alpha", status: "active" }]);
  assert.equal(fetch_fn.calls[0].path, "/api/teams");
  assert.equal(fetch_fn.calls[0].method, "GET");
  assert.equal(fetch_fn.calls[0].headers["Content-Type"], undefined);
  assert.equal(fetch_fn.calls[0].headers["X-SessionDae-Team-Token"], "tok-abc");
  assert.equal(fetch_fn.calls[0].headers["X-SessionDae-Agent-Id"], "a-lead");
  assert.equal(fetch_fn.calls[0].headers["x-sessiondae-local-token"], "local-tok");

  assert.equal((await client.GetTeam()).id, "team-1");
  assert.equal(fetch_fn.calls[1].path, "/api/teams/team-1");
  assert.deepEqual(await client.ListTasks(), [{ id: "x", title: "T" }]);

  assert.equal((await client.CreateTask({ title: "实现登录", description: "d" })).task_id, "t-1");
  const create_rec = fetch_fn.calls[3];
  assert.equal(create_rec.method, "POST");
  assert.equal(create_rec.path, "/api/teams/team-1/tasks");
  assert.equal(create_rec.headers["Content-Type"], "application/json");
  assert.equal(create_rec.headers["X-SessionDae-Team-Token"], "tok-abc");
  assert.deepEqual(create_rec.body, { title: "实现登录", description: "d" });

  assert.deepEqual(await client.UpdateTask("t-1", { title: "新标题" }), { ok: true, changed: ["title"] });
  assert.equal(fetch_fn.calls[4].path, "/api/teams/team-1/tasks/t-1/update");
  assert.deepEqual(fetch_fn.calls[4].body, { title: "新标题" });

  assert.deepEqual(await client.DeleteTask("t-1"), { ok: true });
  assert.equal(fetch_fn.calls[5].path, "/api/teams/team-1/tasks/t-1/delete");

  assert.equal((await client.ClaimTask("t-1")).task.status, "in_progress");
  assert.equal(fetch_fn.calls[6].path, "/api/teams/team-1/tasks/t-1/claim");

  assert.deepEqual(await client.SubmitTask("t-1", { status: "completed" }), { ok: true });
  assert.equal(fetch_fn.calls[7].path, "/api/teams/team-1/tasks/t-1/submit");
  assert.deepEqual(fetch_fn.calls[7].body, { status: "completed" });

  assert.deepEqual(await client.Heartbeat("t-1"), { ok: true });
  assert.equal(fetch_fn.calls[8].path, "/api/teams/team-1/tasks/t-1/heartbeat");

  const spawned = await client.SpawnTeammate({ agent_id: "id-new", agent_name: "worker-c" });
  assert.equal(spawned.member.agent_name, "worker-c");
  assert.equal(fetch_fn.calls[9].path, "/api/teams/team-1/spawn");

  const sent = await client.SendMessage({ to: "worker-a", message: "开始" });
  assert.equal(sent.message_id, "m1");
  assert.equal(fetch_fn.calls[10].path, "/api/teams/team-1/messages");
  assert.deepEqual(fetch_fn.calls[10].body, { to: "worker-a", message: "开始" });

  const msgs = await client.ListMessages({ after: 3, limit: 10 });
  assert.deepEqual(msgs.messages, [{ seq: 1 }]);
  assert.equal(fetch_fn.calls[11].method, "GET");
  assert.equal(fetch_fn.calls[11].path, "/api/teams/team-1/messages?after=3&limit=10");

  await client.Leave({ current_task_id: "t-1" });
  assert.equal(fetch_fn.calls[12].path, "/api/teams/team-1/leave");
  assert.deepEqual(fetch_fn.calls[12].body, { current_task_id: "t-1" });

  await client.ReRegister({ agent_id: "a-lead", session_id: "s-lead" });
  assert.equal(fetch_fn.calls[13].path, "/api/teams/team-1/re-register");

  const slash = await client.SubmitSlashTask("team-2", "检查登录模块");
  assert.equal(slash.task_id, "t-slash");
  assert.equal(fetch_fn.calls[14].path, "/api/teams/team-2/tasks-loopback");
  assert.deepEqual(fetch_fn.calls[14].body, { prompt: "检查登录模块" });
});

test("TeamClient：错误映射与网络失败", async () => {
  const for_status = (status, body) => MakeFetch_({ "POST /api/teams/team-1/tasks": { status, body } });

  for (const [status, code, pattern] of [
    [403, "not_lead", /只有 lead.*not_lead/],
    [403, "not_member", /不是该团队成员.*not_member/],
    [400, "task_not_found", /任务不存在.*task_not_found/],
    [409, "task_status_pending", /不是 pending.*task_status_pending/],
    [400, "has_dependents", /被其他任务依赖.*has_dependents/],
    [400, "content_too_long", /消息内容过长.*content_too_long/],
  ]) {
    const client = CreateTeamClient_({ web_port: 3456, team_id: "team-1", fetch_impl: for_status(status, { error: code }) });
    await assert.rejects(
      () => client.CreateTask({ title: "x" }),
      (err) => pattern.test(err.message) && err.message.includes(TEAM_ERROR_HINTS_[code]),
      `expected hint for ${code}`,
    );
  }

  const unknown = CreateTeamClient_({ web_port: 3456, team_id: "team-1", fetch_impl: for_status(500, { error: "boom" }) });
  await assert.rejects(() => unknown.CreateTask({}), /HTTP 500：boom/);

  const status_err = CreateTeamClient_({ web_port: 3456, team_id: "team-1", fetch_impl: for_status(400, { error: "status_dissolved" }) });
  await assert.rejects(() => status_err.CreateTask({}), /团队状态不允许该操作（status_dissolved）/);

  const net_err = CreateTeamClient_({ web_port: 3456, team_id: "team-1", fetch_impl: async () => { throw new Error("ECONNREFUSED"); } });
  await assert.rejects(() => net_err.CreateTask({}), /无法连接本地服务.*ECONNREFUSED/);

  assert.equal(DescribeTeamApiError_(400, { error: "not_lead" }), TEAM_ERROR_HINTS_.not_lead);
  assert.match(DescribeTeamApiError_(503, null), /团队接口错误（HTTP 503）/);
  assert.ok(TEAM_ERROR_HINTS_.unknown_recipient.includes("unknown_recipient"));
});

// ---------- 运行态：准备 / 心跳 / 认领 / 提交 / 释放 ----------

test("TeamRuntime：Prepare_ 成功解析成员并 re-register；失败场景降级", async () => {
  const meta = Meta_();
  const logs = [];
  const team = CreateTeamRuntime_({ config: { team: TeamCfg_() }, client: MakeRuntimeClient_(meta, logs), heartbeat_ms: 60000 });
  const r = await team.Prepare_();
  assert.deepEqual(r, { ok: true, warning: "" });
  assert.equal(team.info.team_id, "team-1");
  assert.equal(team.info.team_name, "alpha");
  assert.equal(team.info.workspace, "/tmp/ws");
  assert.equal(team.info.agent_id, "a-lead");
  assert.equal(team.info.agent_name, "boss");
  assert.equal(team.info.role, "lead");
  assert.equal(team.info.lead_agent_id, "a-lead");
  assert.equal(team.info.lead_agent_name, "boss");
  assert.equal(team.info.members.length, 3);
  assert.equal(team.info.status, "active");
  assert.equal(team.available, true);
  assert.equal(team.IsLead_(), true);
  assert.deepEqual(logs[0], ["GetTeam", "team-1"]);
  assert.deepEqual(logs[1], ["ReRegister", { agent_id: "a-lead", session_id: "s-lead" }]);
  // 成员查找：名称大小写不敏感 → agent_id → lead 别名
  assert.equal(team.FindMember_("WORKER-A").agent_id, "a-work");
  assert.equal(team.FindMember_("a-work2").agent_name, "worker-b");
  assert.equal(team.FindMember_("lead").agent_id, "a-lead");
  assert.equal(team.FindMember_(" Lead ").agent_id, "a-lead");
  assert.equal(team.FindMember_("ghost"), null);
  assert.equal(team.FindMember_(""), null);

  // 成员视角
  const member_team = CreateTeamRuntime_({
    config: { team: TeamCfg_({ agent_id: "a-work", role: "member" }) },
    client: MakeRuntimeClient_(Meta_(), []),
    heartbeat_ms: 60000,
  });
  assert.equal((await member_team.Prepare_()).ok, true);
  assert.equal(member_team.info.role, "member");
  assert.equal(member_team.info.agent_name, "worker-a");
  assert.equal(member_team.IsLead_(), false);

  // GET 失败 → 降级
  const failed_team = CreateTeamRuntime_({
    config: { team: TeamCfg_() },
    client: { GetTeam: async () => { throw new Error("HTTP 404"); }, ReRegister: async () => {} },
  });
  const failed = await failed_team.Prepare_();
  assert.equal(failed.ok, false);
  assert.match(failed.warning, /无法加载团队上下文/);
  assert.match(failed.warning, /404/);

  // 团队已解散
  const dissolved = await CreateTeamRuntime_({
    config: { team: TeamCfg_() },
    client: MakeRuntimeClient_(Meta_({ status: "dissolved" }), []),
  }).Prepare_();
  assert.equal(dissolved.ok, false);
  assert.match(dissolved.warning, /dissolved/);

  // 自身不在成员列表
  const ghost = await CreateTeamRuntime_({
    config: { team: TeamCfg_({ agent_id: "ghost" }) },
    client: MakeRuntimeClient_(Meta_(), []),
  }).Prepare_();
  assert.equal(ghost.ok, false);
  assert.match(ghost.warning, /ghost/);
  assert.match(ghost.warning, /不在团队/);
});

test("TeamRuntime：认领/切换释放/心跳/提交/Dispose 幂等", async () => {
  const logs = [];
  const team = CreateTeamRuntime_({
    config: { team: TeamCfg_() },
    client: MakeRuntimeClient_(Meta_(), logs),
    heartbeat_ms: 25,
  });
  await team.Prepare_();
  await team.Claim_("t1");
  assert.equal(team.current_task_id, "t1");
  assert.equal(team.HasHeartbeat_(), true);
  const n1 = logs.filter((x) => x[0] === "Heartbeat").length;
  await Sleep_(85);
  const n2 = logs.filter((x) => x[0] === "Heartbeat").length;
  assert.ok(n2 > n1, `heartbeat should tick (${n1} -> ${n2})`);
  assert.ok(logs.filter((x) => x[0] === "Heartbeat").every((x) => x[1] === "t1"));

  // 认领新任务前先释放旧任务
  await team.Claim_("t2");
  const leave_idx = logs.findIndex((x) => x[0] === "Leave");
  const claim2_idx = logs.findIndex((x) => x[0] === "ClaimTask" && x[1] === "t2");
  assert.ok(leave_idx >= 0 && leave_idx < claim2_idx, "Leave(t1) must happen before ClaimTask(t2)");
  assert.deepEqual(logs[leave_idx][1], { current_task_id: "t1" });
  assert.equal(team.current_task_id, "t2");

  // 提交后停止心跳并清空当前任务
  await team.Submit_("t2", { status: "completed", result_summary: "done", artifact_paths: [] });
  assert.equal(team.current_task_id, null);
  assert.equal(team.HasHeartbeat_(), false);
  await Sleep_(30);
  const stopped = logs.filter((x) => x[0] === "Heartbeat").length;
  await Sleep_(80);
  assert.equal(logs.filter((x) => x[0] === "Heartbeat").length, stopped, "heartbeat must stop after submit");
  const sub = logs.find((x) => x[0] === "SubmitTask");
  assert.deepEqual(sub[2], { status: "completed", result_summary: "done", artifact_paths: [] });

  // Dispose：无任务时也调用 leave({})，幂等
  await team.Dispose_();
  const leaves = logs.filter((x) => x[0] === "Leave");
  assert.deepEqual(leaves.at(-1)[1], {});
  const again = await team.Dispose_();
  assert.equal(again.skipped, true);
  assert.equal(logs.filter((x) => x[0] === "Leave").length, leaves.length);
});

test("TeamRuntime：持有任务时 Dispose 释放任务；ClearTask_ 清空；心跳间隔环境变量覆盖", async () => {
  const logs = [];
  const team = CreateTeamRuntime_({ config: { team: TeamCfg_() }, client: MakeRuntimeClient_(Meta_(), logs), heartbeat_ms: 60000 });
  await team.Prepare_();
  await team.Claim_("t9");
  await team.Dispose_();
  assert.deepEqual(logs.filter((x) => x[0] === "Leave")[0][1], { current_task_id: "t9" });
  assert.equal(team.current_task_id, null);
  assert.equal(team.HasHeartbeat_(), false);
  assert.equal(team.disposed, true);

  // ClearTask_ 不清空服务端（由调用方处理），只清本地状态与心跳
  const logs2 = [];
  const team2 = CreateTeamRuntime_({ config: { team: TeamCfg_() }, client: MakeRuntimeClient_(Meta_(), logs2), heartbeat_ms: 60000 });
  await team2.Prepare_();
  await team2.Claim_("t3");
  team2.ClearTask_();
  assert.equal(team2.current_task_id, null);
  assert.equal(team2.HasHeartbeat_(), false);
  assert.equal(logs2.filter((x) => x[0] === "Leave").length, 0);

  // 环境变量 SESSIONDAE_TEAM_HEARTBEAT_MS 覆盖默认间隔
  const prev = process.env.SESSIONDAE_TEAM_HEARTBEAT_MS;
  process.env.SESSIONDAE_TEAM_HEARTBEAT_MS = "20";
  try {
    const logs3 = [];
    const team3 = CreateTeamRuntime_({ config: { team: TeamCfg_() }, client: MakeRuntimeClient_(Meta_(), logs3) });
    await team3.Prepare_();
    await team3.Claim_("t-env");
    await Sleep_(75);
    assert.ok(logs3.filter((x) => x[0] === "Heartbeat").length >= 1, "env heartbeat interval should take effect");
    await team3.Dispose_();
  } finally {
    if (prev === undefined) delete process.env.SESSIONDAE_TEAM_HEARTBEAT_MS;
    else process.env.SESSIONDAE_TEAM_HEARTBEAT_MS = prev;
  }
});

// ---------- 团队工具 ----------

test("团队工具：TaskCreate / TaskList / TaskGet", async () => {
  const tasks = [
    { id: "t1", title: "实现登录", description: "写登录接口", status: "pending", assigned_to: null, dependencies: [] },
    { id: "t2", title: "写测试", description: "", status: "in_progress", assigned_to: "a-work", dependencies: ["t1"] },
  ];
  const { team, calls } = await MakeTeamCtx_({ tasks });
  const created = await ExecuteTeamTool_("TaskCreate", { subject: "新任务", description: "详情" }, { team });
  assert.match(created, /t-new/);
  assert.match(created, /新任务/);
  assert.deepEqual(calls.find((c) => c.m === "CreateTask").p, {
    title: "新任务", description: "详情", assigned_to: null, dependencies: [],
  });

  const list = await ExecuteTeamTool_("TaskList", {}, { team });
  assert.match(list, /- \[pending\] t1 · 实现登录 · 负责人: 未指派/);
  assert.match(list, /- \[in_progress\] t2 · 写测试 · 负责人: worker-a\(a-work\) · 依赖: t1/);
  assert.match(list, /写登录接口/);

  const detail = await ExecuteTeamTool_("TaskGet", { taskId: "t2" }, { team });
  assert.match(detail, /任务 t2/);
  assert.match(detail, /标题：写测试/);
  assert.match(detail, /状态：in_progress/);
  assert.match(detail, /负责人：worker-a\(a-work\)/);
  assert.match(detail, /依赖：t1/);

  await assert.rejects(ExecuteTeamTool_("TaskGet", { taskId: "nope" }, { team }), /任务不存在：nope/);
  await assert.rejects(ExecuteTeamTool_("TaskCreate", { description: "x" }, { team }), /subject/);
  await assert.rejects(ExecuteTeamTool_("TaskList", {}, { team: null }), /不在团队中/);

  const empty = await MakeTeamCtx_({ tasks: [] });
  assert.match(await ExecuteTeamTool_("TaskList", {}, { team: empty.team }), /团队任务列表为空/);

  // 服务端错误透传
  const { team: denied } = await MakeTeamCtx_({
    overrides: { CreateTask: async () => { throw new Error(TEAM_ERROR_HINTS_.not_lead); } },
  });
  await assert.rejects(ExecuteTeamTool_("TaskCreate", { subject: "s", description: "d" }, { team: denied }), /not_lead/);
});

test("团队工具：TaskUpdate 认领/提交/失败/心跳/重置报错", async () => {
  const { team, calls } = await MakeTeamCtx_({ agent_id: "a-work", role: "member" });
  const claim = await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", status: "in_progress" }, { team });
  assert.match(claim, /已认领任务 t1/);
  assert.match(claim, /实现登录/);
  assert.deepEqual(calls.find((c) => c.m === "ClaimTask"), { m: "ClaimTask", id: "t1" });
  assert.equal(team.current_task_id, "t1");
  assert.equal(team.HasHeartbeat_(), true);

  const done = await ExecuteTeamTool_(
    "TaskUpdate",
    { taskId: "t1", status: "completed", result_summary: "已修复", artifact_paths: ["a.txt", 2] },
    { team },
  );
  assert.match(done, /已提交任务 t1：completed/);
  assert.match(done, /已修复/);
  assert.deepEqual(calls.find((c) => c.m === "SubmitTask").p, {
    status: "completed", result_summary: "已修复", artifact_paths: ["a.txt"],
  });
  assert.equal(team.current_task_id, null);
  assert.equal(team.HasHeartbeat_(), false);

  await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", status: "in_progress" }, { team });
  const failed = await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", status: "failed", summary: "失败原因" }, { team });
  assert.match(failed, /已提交任务 t1：failed/);
  assert.deepEqual(calls.filter((c) => c.m === "SubmitTask").at(-1).p, {
    status: "failed", result_summary: "失败原因", artifact_paths: [],
  });
  assert.equal(team.HasHeartbeat_(), false);

  await assert.rejects(ExecuteTeamTool_("TaskUpdate", { taskId: "t1", status: "pending" }, { team }), /不支持.*pending/);
  await assert.rejects(ExecuteTeamTool_("TaskUpdate", { taskId: "t1" }, { team }), /未提供任何可更新的字段/);
  await assert.rejects(ExecuteTeamTool_("TaskUpdate", { taskId: "t1", status: "weird" }, { team }), /无效的任务状态/);
  await assert.rejects(ExecuteTeamTool_("TaskUpdate", { status: "completed" }, { team }), /taskId/);
});

test("团队工具：TaskUpdate 字段更新 / owner / addBlockedBy / addBlocks / deleted", async () => {
  const tasks = [
    { id: "t1", title: "旧标题", description: "旧描述", status: "pending", assigned_to: null, dependencies: ["t0"] },
    { id: "t2", title: "后续", description: "", status: "pending", assigned_to: null, dependencies: [] },
    { id: "t0", title: "基础", description: "", status: "completed", assigned_to: null, dependencies: [] },
  ];
  const { team, calls } = await MakeTeamCtx_({ tasks });

  await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", subject: "新标题", description: "新描述", owner: "worker-a" }, { team });
  let upd = calls.filter((c) => c.m === "UpdateTask").at(-1);
  assert.deepEqual(upd, {
    m: "UpdateTask", id: "t1", p: { title: "新标题", description: "新描述", assigned_to: "a-work" },
  });

  await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", owner: "" }, { team });
  assert.deepEqual(calls.filter((c) => c.m === "UpdateTask").at(-1).p, { assigned_to: null });

  await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", owner: "lead" }, { team });
  assert.deepEqual(calls.filter((c) => c.m === "UpdateTask").at(-1).p, { assigned_to: "a-lead" });

  await assert.rejects(ExecuteTeamTool_("TaskUpdate", { taskId: "t1", owner: "ghost" }, { team }), /未知成员：ghost/);

  // addBlockedBy 合并现有依赖并去重
  await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", addBlockedBy: ["t2", "t0"] }, { team });
  assert.deepEqual(calls.filter((c) => c.m === "UpdateTask").at(-1).p, { dependencies: ["t0", "t2"] });

  // addBlocks 为每个目标任务追加当前 taskId 依赖
  const before_blocks = calls.length;
  const blocks_out = await ExecuteTeamTool_("TaskUpdate", { taskId: "t2", addBlocks: ["t0", "t1"] }, { team });
  const block_updates = calls.slice(before_blocks).filter((c) => c.m === "UpdateTask");
  assert.equal(block_updates.length, 2);
  assert.deepEqual(block_updates[0], { m: "UpdateTask", id: "t0", p: { dependencies: ["t2"] } });
  assert.deepEqual(block_updates[1], { m: "UpdateTask", id: "t1", p: { dependencies: ["t0", "t2"] } });
  assert.match(blocks_out, /任务 t0 已添加依赖 t2/);
  assert.match(blocks_out, /任务 t1 已添加依赖 t2/);

  // 同时给字段与状态：先字段更新，再状态动作
  const before_combo = calls.length;
  await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", subject: "改名", status: "in_progress" }, { team });
  const combo = calls.slice(before_combo).filter((c) => c.m === "UpdateTask" || c.m === "ClaimTask");
  assert.equal(combo[0].m, "UpdateTask");
  assert.equal(combo[0].p.title, "改名");
  assert.equal(combo[1].m, "ClaimTask");
  assert.equal(combo[1].id, "t1");

  // 删除当前持有的任务会清空本地任务与心跳
  await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", status: "deleted" }, { team });
  assert.ok(calls.some((c) => c.m === "DeleteTask" && c.id === "t1"));
  assert.equal(team.current_task_id, null);
  assert.equal(team.HasHeartbeat_(), false);
  assert.match(await ExecuteTeamTool_("TaskUpdate", { taskId: "t1", status: "deleted" }, { team }), /已删除任务 t1/);

  // 服务端权限错误透传
  const { team: denied } = await MakeTeamCtx_({
    agent_id: "a-work", role: "member",
    overrides: { UpdateTask: async () => { throw new Error(TEAM_ERROR_HINTS_.not_lead); } },
  });
  await assert.rejects(ExecuteTeamTool_("TaskUpdate", { taskId: "t1", subject: "x" }, { team: denied }), /not_lead/);
});

test("团队工具：SendMessage 成功 / 部分失败 / 错误透传 / 参数校验", async () => {
  const { team, calls } = await MakeTeamCtx_();
  const ok = await ExecuteTeamTool_("SendMessage", { to: "worker-a", message: "开始任务 1", summary: "启动" }, { team });
  assert.deepEqual(calls.find((c) => c.m === "SendMessage").p, {
    to: "worker-a", message: "开始任务 1", summary: "启动",
  });
  assert.match(ok, /message_id: m1/);
  assert.match(ok, /seq: 1/);
  assert.match(ok, /已送达：worker-a/);
  assert.doesNotMatch(ok, /投递失败/);

  const { team: team2 } = await MakeTeamCtx_({
    overrides: {
      SendMessage: async () => ({
        ok: true, message_id: "m2", seq: 2,
        delivered: [{ agent_id: "a-work", agent_name: "worker-a" }],
        failed: [{ agent_id: "a-work2", agent_name: "worker-b", reason: "session_not_alive" }],
      }),
    },
  });
  const partial = await ExecuteTeamTool_("SendMessage", { to: "*", message: "同步进度" }, { team: team2 });
  assert.match(partial, /已送达：worker-a/);
  assert.match(partial, /投递失败：worker-b\(session_not_alive\)/);

  const { team: team_none } = await MakeTeamCtx_({
    overrides: {
      SendMessage: async () => ({ ok: true, message_id: "m3", seq: 3, delivered: [], failed: [{ agent_id: "x", agent_name: "x", reason: "session_not_alive" }] }),
    },
  });
  const none = await ExecuteTeamTool_("SendMessage", { to: "worker-a", message: "hi" }, { team: team_none });
  assert.match(none, /已送达：无/);
  assert.match(none, /投递失败：x\(session_not_alive\)/);

  const { team: team_err } = await MakeTeamCtx_({
    overrides: { SendMessage: async () => { throw new Error(TEAM_ERROR_HINTS_.unknown_recipient); } },
  });
  await assert.rejects(ExecuteTeamTool_("SendMessage", { to: "ghost", message: "hi" }, { team: team_err }), /unknown_recipient/);
  await assert.rejects(ExecuteTeamTool_("SendMessage", { to: "worker-a", message: "   " }, { team }), /message 不能为空/);
  await assert.rejects(ExecuteTeamTool_("SendMessage", { to: "", message: "x" }, { team }), /to/);
});

test("团队工具：SpawnTeammate 生成 UUID / 显式 id / 刷新成员 / 错误透传", async () => {
  const spawned = [];
  const { team, meta } = await MakeTeamCtx_({
    overrides: {
      SpawnTeammate: async (p) => {
        spawned.push(p);
        meta.member_sessions.push({ agent_id: p.agent_id, agent_name: p.agent_name, session_id: "s-new" });
        return { ok: true, member: { agent_id: p.agent_id, agent_name: p.agent_name, session_id: "s-new" } };
      },
    },
  });
  const out = await ExecuteTeamTool_("SpawnTeammate", { agent_name: "worker-c" }, { team });
  assert.equal(spawned.length, 1);
  assert.match(spawned[0].agent_id, /^[0-9a-f-]{36}$/);
  assert.equal(spawned[0].agent_name, "worker-c");
  assert.match(out, /已添加队友 worker-c/);
  assert.match(out, /session_id: s-new/);
  assert.equal(team.FindMember_("worker-c").agent_id, spawned[0].agent_id);
  assert.ok(team.Members_().some((m) => m.agent_name === "worker-c"));

  const out2 = await ExecuteTeamTool_("SpawnTeammate", { agent_name: "worker-d", agent_id: "fixed-id" }, { team });
  assert.equal(spawned[1].agent_id, "fixed-id");
  assert.match(out2, /fixed-id/);

  const { team: member_team } = await MakeTeamCtx_({
    agent_id: "a-work", role: "member",
    overrides: { SpawnTeammate: async () => { throw new Error(TEAM_ERROR_HINTS_.not_lead); } },
  });
  await assert.rejects(ExecuteTeamTool_("SpawnTeammate", { agent_name: "worker-c" }, { team: member_team }), /not_lead/);
  await assert.rejects(ExecuteTeamTool_("SpawnTeammate", {}, { team }), /agent_name/);
});

// ---------- 团队系统提示 ----------

test("团队系统提示：lead/member 内容与 --system-prompt 覆盖追加", async () => {
  assert.equal(BuildTeamPrompt_(null), "");
  assert.equal(BuildTeamPrompt_({ info: null }), "");

  const { team } = await MakeTeamCtx_();
  const prompt = BuildTeamPrompt_(team);
  for (const s of [
    "# Agent Teams 协作", "alpha", "team-1", "/tmp/ws", "boss", "lead（负责人）",
    "worker-a", "SendMessage", "TaskList", "TaskUpdate", "TaskGet", "result_summary",
    "teammate-message", "SpawnTeammate", "addBlockedBy", "addBlocks", "TaskCreate",
  ]) {
    assert.ok(prompt.includes(s), `lead prompt missing: ${s}`);
  }
  assert.match(prompt, /你是 lead/);

  const { team: member_team } = await MakeTeamCtx_({ agent_id: "a-work", role: "member" });
  const mp = BuildTeamPrompt_(member_team);
  assert.ok(mp.includes("成员（member）"));
  assert.ok(mp.includes("你是普通成员"));
  assert.ok(!mp.includes("你是 lead："));
  assert.ok(mp.includes("只有 lead 能创建/修改/删除任务"));

  const tmp = MakeTempDir_();
  try {
    const env = BaseEnv_(tmp);
    const cfg = BuildCliConfig_(ParseArgs_(["--dangerously-skip-permissions"]), { env, cwd: tmp.dir });
    const plain = BuildSystemPrompt_(cfg, { tools: [] });
    assert.ok(!plain.includes("Agent Teams 协作"));
    const base_len = plain.length;
    cfg.team_prompt = "";
    assert.equal(BuildSystemPrompt_(cfg, { tools: [] }), plain, "空团队提示不应改变系统提示");
    cfg.team_prompt = prompt;
    const with_team = BuildSystemPrompt_(cfg, { tools: [] });
    assert.ok(with_team.includes(prompt));
    assert.ok(with_team.length > base_len);

    // --system-prompt 覆盖时仍追加团队段
    const oc = BuildCliConfig_(ParseArgs_(["--system-prompt", "自定义提示", "--dangerously-skip-permissions"]), { env, cwd: tmp.dir });
    oc.team_prompt = prompt;
    const op = BuildSystemPrompt_(oc, { tools: [] });
    assert.ok(op.startsWith("自定义提示"));
    assert.ok(op.includes("# Agent Teams 协作"));
    assert.ok(op.includes("SendMessage"));
  } finally {
    tmp.Cleanup();
  }
});

// ---------- 注册 / 权限 / 过滤 ----------

test("工具注册与权限：条件注册、自动放行、过滤、非团队零变化", async () => {
  assert.equal(BuildToolDefinitions_(), BASE_TOOL_DEFINITIONS);
  assert.equal(BuildToolDefinitions_([], {}), BASE_TOOL_DEFINITIONS);
  const plain_names = BuildToolDefinitions_().map((t) => t.name);
  assert.deepEqual(plain_names, BASE_TOOL_DEFINITIONS.map((t) => t.name));
  for (const n of TEAM_TOOL_NAMES) assert.ok(!plain_names.includes(n), `non-team should not include ${n}`);

  const team_defs = BuildToolDefinitions_([], { team_enabled: true });
  const names = team_defs.map((t) => t.name);
  for (const n of TEAM_TOOL_NAMES) assert.ok(names.includes(n), `team defs missing ${n}`);
  assert.equal(team_defs.length, BASE_TOOL_DEFINITIONS.length + 6);
  assert.equal(TEAM_TOOL_DEFINITIONS.length, 6);
  assert.equal(new Set(names).size, names.length);
  for (const def of TEAM_TOOL_DEFINITIONS) {
    assert.equal(def.input_schema.type, "object");
    assert.ok(def.description.length > 20);
  }

  const tmp = MakeTempDir_();
  try {
    const roots = NormalizeRoots_(tmp.dir);
    for (const mode of ["default", "dontAsk", "acceptEdits", "bypassPermissions"]) {
      let asked = 0;
      const pm = new PermissionManager({ mode, roots, ask: async () => { asked++; return { value: "deny" }; } });
      for (const n of TEAM_TOOL_NAMES) {
        const v = await pm.AuthorizeTool_(n, { subject: "x", description: "y" }, { cwd: tmp.dir });
        assert.deepEqual(v, { allow: true }, `${mode} should auto-allow ${n}`);
      }
      assert.equal(asked, 0, `${mode} must not ask for team tools`);
    }
    const denied_pm = new PermissionManager({ mode: "default", roots, deny_rules: ["TaskCreate"] });
    const dv = await denied_pm.AuthorizeTool_("TaskCreate", {}, { cwd: tmp.dir });
    assert.equal(dv.allow, false);
    assert.match(dv.reason, /权限规则禁止/);

    const { team, calls } = await MakeTeamCtx_();
    const pm = new PermissionManager({ mode: "dontAsk", roots });
    const res = await ExecuteTool_("TaskList", {}, { team, permission: pm, cwd: tmp.dir });
    assert.match(res, /团队任务列表为空/);
    assert.ok(calls.some((c) => c.m === "ListTasks"));
    await assert.rejects(ExecuteTool_("TaskList", {}, { cwd: tmp.dir }), /未知工具：TaskList/);

    // AgentRunner：团队工具/提示仅在成功准备团队后注册
    const env_team = { ...BaseEnv_(tmp), ...TeamEnv_() };
    const cfg_team = BuildCliConfig_(ParseArgs_(["--dangerously-skip-permissions"]), { env: env_team, cwd: tmp.dir });
    cfg_team.team_runtime = team;
    cfg_team.team_info = team.info;
    cfg_team.team_prompt = BuildTeamPrompt_(team);
    const runner_team = new AgentRunner({ config: cfg_team, session: null, permission: null, client: {} });
    const r_names = runner_team.tool_defs.map((t) => t.name);
    for (const n of TEAM_TOOL_NAMES) assert.ok(r_names.includes(n), `runner team tools missing ${n}`);
    assert.ok(runner_team.system_prompt.includes("# Agent Teams 协作"));

    const cfg_plain = BuildCliConfig_(ParseArgs_(["--dangerously-skip-permissions"]), { env: BaseEnv_(tmp), cwd: tmp.dir });
    const runner_plain = new AgentRunner({ config: cfg_plain, session: null, permission: null, client: {} });
    const p_names = runner_plain.tool_defs.map((t) => t.name);
    for (const n of TEAM_TOOL_NAMES) assert.ok(!p_names.includes(n));
    assert.equal(p_names.length, BASE_TOOL_DEFINITIONS.length);
    assert.ok(!runner_plain.system_prompt.includes("# Agent Teams 协作"));

    // --tools 白名单
    const cfg_allow = BuildCliConfig_(ParseArgs_(["--tools", "TaskList SendMessage", "--dangerously-skip-permissions"]), { env: env_team, cwd: tmp.dir });
    cfg_allow.team_runtime = team;
    cfg_allow.team_info = team.info;
    cfg_allow.team_prompt = "";
    const r_allow = new AgentRunner({ config: cfg_allow, session: null, permission: null, client: {} });
    assert.deepEqual(r_allow.tool_defs.map((t) => t.name).sort(), ["SendMessage", "TaskList"]);

    // --disallowedTools
    const cfg_dis = BuildCliConfig_(ParseArgs_(["--disallowedTools", "TaskCreate", "--dangerously-skip-permissions"]), { env: env_team, cwd: tmp.dir });
    cfg_dis.team_runtime = team;
    cfg_dis.team_info = team.info;
    cfg_dis.team_prompt = "";
    const r_dis = new AgentRunner({ config: cfg_dis, session: null, permission: null, client: {} });
    assert.ok(!r_dis.tool_defs.some((t) => t.name === "TaskCreate"));
    assert.ok(r_dis.tool_defs.some((t) => t.name === "SendMessage"));
    assert.ok(r_dis.tool_defs.some((t) => t.name === "Read"));
  } finally {
    tmp.Cleanup();
  }
});

// ---------- PrepareTeamSession_ ----------

test("PrepareTeamSession_：成功接入 / 失败降级告警 / 非团队静默 / stderr 告警", async () => {
  const tmp = MakeTempDir_();
  try {
    const args = ParseArgs_(["--dangerously-skip-permissions"]);
    // 非团队：静默返回，不触碰网络
    const cfg_plain = BuildCliConfig_(args, { env: BaseEnv_(tmp), cwd: tmp.dir });
    const logs_plain = [];
    const r_plain = await PrepareTeamSession_(cfg_plain, {
      logger: (m) => logs_plain.push(m),
      fetch_impl: async () => { throw new Error("should not fetch"); },
    });
    assert.equal(r_plain.available, false);
    assert.equal(r_plain.runtime, null);
    assert.equal(cfg_plain.team_runtime, null);
    assert.equal(cfg_plain.team_info, null);
    assert.equal(cfg_plain.team_prompt, "");
    assert.deepEqual(logs_plain, []);

    // 部分环境变量：stderr 输出告警，继续普通会话
    const partial_env = TeamEnv_();
    delete partial_env.SESSIONDAE_TEAM_TOKEN;
    const cfg_partial = BuildCliConfig_(args, { env: { ...BaseEnv_(tmp), ...partial_env }, cwd: tmp.dir });
    let stderr_text = "";
    const r_partial = await PrepareTeamSession_(cfg_partial, {
      stderr: { write: (s) => { stderr_text += String(s); } },
      fetch_impl: async () => { throw new Error("should not fetch"); },
    });
    assert.equal(r_partial.available, false);
    assert.match(stderr_text, /SESSIONDAE_TEAM/);
    assert.match(stderr_text, /SESSIONDAE_TEAM_TOKEN/);

    // 成功：拉 meta → re-register → 写入 runtime/info/prompt，local token 头透传
    const meta = Meta_();
    const fetch_ok = MakeFetch_({
      "GET /api/teams/team-1": { team: meta },
      "POST /api/teams/team-1/re-register": { ok: true },
      "POST /api/teams/team-1/leave": { ok: true },
    });
    const env_team = { ...BaseEnv_(tmp), ...TeamEnv_(), SESSIONDAE_LOCAL_TOKEN: "local-tok-1" };
    const cfg_team = BuildCliConfig_(args, { env: env_team, cwd: tmp.dir });
    const logs = [];
    const r = await PrepareTeamSession_(cfg_team, { logger: (m) => logs.push(m), fetch_impl: fetch_ok, local_token: "local-tok-1" });
    assert.equal(r.available, true);
    assert.ok(r.runtime);
    assert.equal(cfg_team.team_runtime, r.runtime);
    assert.equal(cfg_team.team_info.team_name, "alpha");
    assert.equal(cfg_team.team_info.agent_name, "boss");
    assert.ok(cfg_team.team_prompt.includes("# Agent Teams 协作"));
    assert.deepEqual(logs, []);
    assert.equal(fetch_ok.calls.length, 2);
    assert.equal(fetch_ok.calls[0].method, "GET");
    assert.equal(fetch_ok.calls[0].path, "/api/teams/team-1");
    assert.equal(fetch_ok.calls[0].headers["X-SessionDae-Team-Token"], "tok-abc");
    assert.equal(fetch_ok.calls[0].headers["X-SessionDae-Agent-Id"], "a-lead");
    assert.equal(fetch_ok.calls[0].headers["x-sessiondae-local-token"], "local-tok-1");
    assert.equal(fetch_ok.calls[1].method, "POST");
    assert.equal(fetch_ok.calls[1].path, "/api/teams/team-1/re-register");
    assert.deepEqual(fetch_ok.calls[1].body, { agent_id: "a-lead", session_id: "s-lead" });
    assert.equal(fetch_ok.calls[1].headers["x-sessiondae-local-token"], "local-tok-1");

    const d = await r.runtime.Dispose_();
    assert.equal(d.ok, true);
    assert.equal(fetch_ok.calls.at(-1).path, "/api/teams/team-1/leave");
    assert.deepEqual(fetch_ok.calls.at(-1).body, {});

    // 团队接口 404：降级并告警
    const cfg_404 = BuildCliConfig_(args, { env: env_team, cwd: tmp.dir });
    const logs_404 = [];
    const r_404 = await PrepareTeamSession_(cfg_404, {
      logger: (m) => logs_404.push(m),
      fetch_impl: MakeFetch_({}),
    });
    assert.equal(r_404.available, false);
    assert.equal(r_404.runtime, null);
    assert.equal(cfg_404.team_runtime, null);
    assert.equal(cfg_404.team_info, null);
    assert.equal(cfg_404.team_prompt, "");
    assert.equal(logs_404.length, 1);
    assert.match(logs_404[0], /无法加载团队上下文/);

    // 自身不在成员列表：降级并告警
    const cfg_ghost = BuildCliConfig_(args, { env: { ...BaseEnv_(tmp), ...TeamEnv_({ SESSIONDAE_AGENT_ID: "ghost" }) }, cwd: tmp.dir });
    const fetch_ghost = MakeFetch_({ "GET /api/teams/team-1": { team: meta } });
    const logs_ghost = [];
    const r_ghost = await PrepareTeamSession_(cfg_ghost, { logger: (m) => logs_ghost.push(m), fetch_impl: fetch_ghost });
    assert.equal(r_ghost.available, false);
    assert.match(logs_ghost[0], /不在团队/);
    // 非成员不应调用 re-register
    assert.equal(fetch_ghost.calls.filter((c) => c.path.endsWith("/re-register")).length, 0);
  } finally {
    tmp.Cleanup();
  }
});
