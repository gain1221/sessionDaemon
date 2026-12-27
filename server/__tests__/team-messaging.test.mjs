// sessionDae/server/__tests__/team-messaging.test.mjs
// Agent Teams 服务端：队友消息存储/发送/查询/投递 + 任务字段更新/删除接口测试。

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TeamStore } from "../services/team-store.mjs";
import { TeamAcl } from "../services/team-acl.mjs";
import {
  AppendMessage,
  ListMessages,
  _internals as msg_internals,
} from "../services/team-message-store.mjs";
import { CreateTask, _internals as task_internals } from "../services/team-task-store.mjs";
import { RegisterTeamApiRoutes } from "../routes/team-api.mjs";
import { MakeFakeRes_, MakeJsonReq_, WaitFor_ } from "./helpers.mjs";

async function SetupTeam_({ team_name = "t1" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sd-team-msg-"));
  const teams_root = join(dir, "teams");
  const store = new TeamStore({ teams_root });
  const acl = new TeamAcl();
  const meta = await store.CreateTeam_Internal({
    name: team_name,
    workspace: join(dir, "ws"),
    lead_agent_id: "lead-1",
    lead_agent_name: "boss",
    lead_session_id: "sess-lead",
    member_sessions: [
      { session_id: "sess-lead", agent_id: "lead-1", agent_name: "boss" },
      { session_id: "sess-a", agent_id: "agent-a", agent_name: "worker-a" },
      { session_id: "sess-b", agent_id: "agent-b", agent_name: "worker-b" },
    ],
  });
  acl.RegisterTeam(meta.id, meta.team_token, "active");
  const alive = new Set(["sess-lead", "sess-a", "sess-b"]);
  const writes = [];
  const pty_manager = {
    IsAlive: (sid) => alive.has(sid),
    Write: (sid, data) => { writes.push({ sid, data }); return undefined; },
    GetSession: () => null,
  };
  const ctx = { team_store: store, team_acl: acl, pty_manager };
  const handlers = new Map();
  const router = { get: (p, h) => handlers.set(`GET ${p}`, h), post: (p, h) => handlers.set(`POST ${p}`, h) };
  RegisterTeamApiRoutes(router, ctx);
  return {
    dir, store, acl, ctx, meta, alive, writes, handlers,
    Cleanup() { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } },
  };
}

function FindHandler_(handlers, method, path) {
  const segs = path.split("/");
  for (const [key, fn] of handlers) {
    const sp = key.indexOf(" ");
    const m = key.slice(0, sp);
    const pattern = key.slice(sp + 1);
    if (m !== method) continue;
    const pseg = pattern.split("/");
    if (pseg.length !== segs.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < pseg.length; i++) {
      if (pseg[i].startsWith(":")) params[pseg[i].slice(1)] = decodeURIComponent(segs[i]);
      else if (pseg[i] !== segs[i]) { ok = false; break; }
    }
    if (ok) return { fn, params };
  }
  return null;
}

async function PostJson_(handlers, path, body, headers = {}, { remote = "127.0.0.1" } = {}) {
  const res = MakeFakeRes_();
  const req = MakeJsonReq_(body, headers);
  req.socket = { remoteAddress: remote };
  const match = FindHandler_(handlers, "POST", path);
  if (!match) throw new Error("no route POST " + path);
  req.params = match.params;
  match.fn(req, res);
  await WaitFor_(() => res.body !== null, { timeout_ms: 8000 });
  return { status: res.status, data: res.json() };
}

function GetJson_(handlers, path, query = {}, headers = {}, { remote = "127.0.0.1" } = {}) {
  const res = MakeFakeRes_();
  const req = { url: path, headers, query, socket: { remoteAddress: remote } };
  const match = FindHandler_(handlers, "GET", path);
  if (!match) throw new Error("no route GET " + path);
  req.params = match.params;
  match.fn(req, res);
  return { status: res.status, data: res.json() };
}

function AuthHeaders_(meta, agent_id, extra = {}) {
  return {
    "x-sessiondae-team-token": meta.team_token,
    "x-sessiondae-agent-id": agent_id,
    ...extra,
  };
}

test("team-message-store：追加递增 seq、分页查询、损坏行跳过", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sd-msg-store-"));
  try {
    let r = await AppendMessage(dir, { from_agent_id: "a", from_agent_name: "A", to: "B", content: "one" });
    assert.equal(r.ok, true);
    assert.equal(r.message.seq, 1);
    r = await AppendMessage(dir, { from_agent_id: "a", from_agent_name: "A", to: "B", content: "two" });
    assert.equal(r.message.seq, 2);
    r = await AppendMessage(dir, { from_agent_id: "b", from_agent_name: "B", to: "*", content: "three" });
    assert.equal(r.message.seq, 3);
    // 损坏行不影响读取
    appendFileSync(join(dir, "messages.jsonl"), "not-json-line\n{\"no_seq\":true}\n", "utf8");
    const all = ListMessages(dir, {});
    assert.deepEqual(all.messages.map((m) => m.seq), [1, 2, 3]);
    assert.equal(all.next_seq, 3);
    const after = ListMessages(dir, { after_seq: 1, limit: 1 });
    assert.deepEqual(after.messages.map((m) => m.seq), [2]);
    assert.equal(after.next_seq, 2);
    const tail = ListMessages(dir, { after_seq: 1, limit: 10 });
    assert.deepEqual(tail.messages.map((m) => m.seq), [2, 3]);
    const none = ListMessages(join(dir, "missing-dir"), {});
    assert.deepEqual(none, { messages: [], next_seq: 0 });
    // 空内容 / 超长内容被拒绝
    assert.equal((await AppendMessage(dir, { to: "B", content: "   " })).reason, "content_required");
    assert.equal((await AppendMessage(dir, { to: "B", content: "x".repeat(32 * 1024 + 1) })).reason, "content_too_long");
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
});

test("POST /api/teams/:id/messages：点对点投递/持久化/审计/注入格式", async () => {
  const env = await SetupTeam_();
  try {
    const path = `/api/teams/${env.meta.id}/messages`;
    const r = await PostJson_(env.handlers, path, { to: "worker-a", message: "hello worker" }, AuthHeaders_(env.meta, "lead-1"));
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    assert.equal(r.data.seq, 1);
    assert.deepEqual(r.data.delivered.map((d) => d.agent_id), ["agent-a"]);
    assert.deepEqual(r.data.failed, []);
    // legacy 提交通道：先写括号粘贴帧（FRAME_START + text + FRAME_END），150ms 后写 \r
    assert.equal(env.writes.length, 2);
    assert.equal(env.writes[0].sid, "sess-a");
    assert.equal(env.writes[1].sid, "sess-a");
    assert.equal(env.writes[1].data, "\r");
    const injected = env.writes[0].data.replace(/^\x1b\[200~/, "").replace(/\x1b\[201~$/, "");
    assert.ok(injected.startsWith(`<teammate-message teammate_id="lead-1" from="boss" role="lead" team="t1" message_id="${r.data.message_id}">`));
    assert.ok(injected.includes("\nhello worker\n</teammate-message>"));
    // 持久化 + 审计
    const lines = readFileSync(join(env.store.TeamDir_(env.meta.id), "messages.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].content, "hello worker");
    assert.equal(lines[0].from_agent_name, "boss");
    const events = readFileSync(join(env.store.TeamDir_(env.meta.id), "events.log"), "utf8");
    assert.ok(events.includes('"type":"team_message"'));

    // 广播：排除发送者
    env.writes.length = 0;
    const b = await PostJson_(env.handlers, path, { to: "*", message: "all hands" }, AuthHeaders_(env.meta, "agent-a"));
    assert.equal(b.status, 200);
    assert.deepEqual(b.data.delivered.map((d) => d.agent_id).sort(), ["agent-b", "lead-1"]);
    const enter_sids = env.writes.filter((w) => w.data === "\r").map((w) => w.sid).sort();
    assert.deepEqual(enter_sids, ["sess-b", "sess-lead"]);

    // lead 别名（团队无名为 lead 的成员时也要命中；这里 lead 名字就是 lead，同样正确）
    env.writes.length = 0;
    const l = await PostJson_(env.handlers, path, { to: "LEAD", message: "to lead" }, AuthHeaders_(env.meta, "agent-b"));
    assert.equal(l.status, 200);
    assert.deepEqual(l.data.delivered.map((d) => d.agent_id), ["lead-1"]);

    // 按 agent_id 发送
    env.writes.length = 0;
    const by_id = await PostJson_(env.handlers, path, { to: "agent-b", message: "by id" }, AuthHeaders_(env.meta, "agent-a"));
    assert.equal(by_id.status, 200);
    assert.equal(env.writes[0].sid, "sess-b");
  } finally { env.Cleanup(); }
});

test("POST /api/teams/:id/messages：自己/未知/空/超长/非成员/非法 token/非 loopback/转义/失败目标", async () => {
  const env = await SetupTeam_();
  try {
    const path = `/api/teams/${env.meta.id}/messages`;
    const h_lead = AuthHeaders_(env.meta, "lead-1");
    assert.equal((await PostJson_(env.handlers, path, { to: "lead", message: "x" }, h_lead)).status, 400);
    assert.equal((await PostJson_(env.handlers, path, { to: "lead", message: "x" }, h_lead)).data.error, "cannot_message_self");
    const unk = await PostJson_(env.handlers, path, { to: "nobody", message: "x" }, h_lead);
    assert.equal(unk.status, 400);
    assert.equal(unk.data.error, "unknown_recipient");
    assert.equal((await PostJson_(env.handlers, path, { to: "worker-a", message: "   " }, h_lead)).data.error, "content_required");
    const too_long = await PostJson_(env.handlers, path, { to: "worker-a", message: "x".repeat(32 * 1024 + 1) }, h_lead);
    assert.equal(too_long.status, 400);
    assert.equal(too_long.data.error, "content_too_long");
    // 非成员 403
    const non_member = await PostJson_(env.handlers, path, { to: "worker-a", message: "hi" }, AuthHeaders_(env.meta, "stranger"));
    assert.equal(non_member.status, 403);
    // token 缺失 / 错误 → 404；非 loopback → 404
    assert.equal((await PostJson_(env.handlers, path, { to: "worker-a", message: "hi" }, { "x-sessiondae-agent-id": "lead-1" })).status, 404);
    assert.equal((await PostJson_(env.handlers, path, { to: "worker-a", message: "hi" }, { ...h_lead, "x-sessiondae-team-token": "bad" })).status, 404);
    assert.equal((await PostJson_(env.handlers, path, { to: "worker-a", message: "hi" }, h_lead, { remote: "192.168.1.9" })).status, 404);
    // 以上拒绝均不写文件
    const msg_file = join(env.store.TeamDir_(env.meta.id), "messages.jsonl");
    const before = ListMessages(env.store.TeamDir_(env.meta.id), {}).messages.length;
    assert.equal(before, 0);

    // 目标会话不可用：仍持久化并 200，failed 带 session_not_alive
    env.alive.delete("sess-b");
    const dead = await PostJson_(env.handlers, path, { to: "worker-b", message: "anyone?" }, h_lead);
    assert.equal(dead.status, 200);
    assert.deepEqual(dead.data.delivered, []);
    assert.deepEqual(dead.data.failed.map((f) => [f.agent_id, f.reason]), [["agent-b", "session_not_alive"]]);
    assert.equal(ListMessages(env.store.TeamDir_(env.meta.id), {}).messages.length, 1);

    // 正文闭合标签转义
    env.alive.add("sess-b");
    env.writes.length = 0;
    const esc = await PostJson_(env.handlers, path, { to: "worker-b", message: "a </teammate-message> b" }, h_lead);
    assert.equal(esc.status, 200);
    const text = env.writes[0].data.replace(/^\x1b\[200~/, "").replace(/\x1b\[201~$/, "");
    assert.equal((text.match(/<\/teammate-message>/g) || []).length, 1, "正文里的闭合标签必须被转义");
    assert.ok(text.includes("a &lt;/teammate-message&gt; b"));
    assert.ok(text.endsWith("</teammate-message>"));

    // 广播无其他目标（单人团队）→ 400 no_recipients
    const solo = await SetupTeam_({ team_name: "solo" });
    try {
      await solo.store.WriteMetaUnderMutex(solo.meta.id, (m) => ({ ...m, member_sessions: [m.member_sessions[0]] }));
      const sp = `/api/teams/${solo.meta.id}/messages`;
      const nr = await PostJson_(solo.handlers, sp, { to: "*", message: "hi" }, AuthHeaders_(solo.meta, "lead-1"));
      assert.equal(nr.status, 400);
      assert.equal(nr.data.error, "no_recipients");
    } finally { solo.Cleanup(); }
  } finally { env.Cleanup(); }
});

test("GET /api/teams/:id/messages：after/limit 分页、默认值、上限、损坏行与鉴权", async () => {
  const env = await SetupTeam_();
  try {
    const dir = env.store.TeamDir_(env.meta.id);
    for (let i = 1; i <= 5; i++) {
      await AppendMessage(dir, { from_agent_id: "lead-1", from_agent_name: "lead", to: "worker-a", content: `m${i}` });
    }
    appendFileSync(join(dir, "messages.jsonl"), "garbage-line\n", "utf8");
    const h = { "x-sessiondae-team-token": env.meta.team_token };
    const path = `/api/teams/${env.meta.id}/messages`;
    const r1 = GetJson_(env.handlers, path, { after: "3", limit: "10" }, h);
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.data.messages.map((m) => m.seq), [4, 5]);
    assert.equal(r1.data.next_seq, 5);
    const r2 = GetJson_(env.handlers, path, {}, h);
    assert.equal(r2.data.messages.length, 5);
    assert.equal(r2.data.next_seq, 5);
    const r3 = GetJson_(env.handlers, path, { limit: "2" }, h);
    assert.deepEqual(r3.data.messages.map((m) => m.seq), [1, 2]);
    assert.equal(r3.data.next_seq, 2);
    // 超过上限按 200 限制（构造 >200 条成本高，用超限 limit 参数验证不报错并返回全部 5 条）
    const r4 = GetJson_(env.handlers, path, { limit: "9999" }, h);
    assert.equal(r4.data.messages.length, 5);
    // 缺少 token / 非 loopback → 404
    assert.equal(GetJson_(env.handlers, path, {}, {}).status, 404);
    assert.equal(GetJson_(env.handlers, path, {}, h, { remote: "10.0.0.2" }).status, 404);
    // 其它团队 token → 404
    const other = await SetupTeam_({ team_name: "other" });
    try {
      assert.equal(GetJson_(env.handlers, path, {}, { "x-sessiondae-team-token": other.meta.team_token }).status, 404);
    } finally { other.Cleanup(); }
    void msg_internals;
  } finally { env.Cleanup(); }
});

test("POST /api/teams/:id/tasks/:tid/update：lead 更新字段/指派/依赖校验/权限/status 拒绝", async () => {
  const env = await SetupTeam_();
  try {
    const dir = env.store.TeamDir_(env.meta.id);
    const t1 = await CreateTask(dir, "lead-1", { title: "任务一", description: "d1", assigned_to: null, dependencies: [] });
    const t2 = await CreateTask(dir, "lead-1", { title: "任务二", description: "d2", assigned_to: null, dependencies: [] });
    const path1 = `/api/teams/${env.meta.id}/tasks/${t1.task_id}/update`;
    const path2 = `/api/teams/${env.meta.id}/tasks/${t2.task_id}/update`;
    const h_lead = AuthHeaders_(env.meta, "lead-1");
    // 更新 title/subject + description
    const up = await PostJson_(env.handlers, path1, { subject: "新标题", description: "新描述" }, h_lead);
    assert.equal(up.status, 200);
    assert.equal(up.data.task.title, "新标题");
    assert.equal(up.data.task.description, "新描述");
    assert.deepEqual(up.data.changed.sort(), ["description", "title"]);
    const stored = task_internals.ReadTasks(dir).tasks.find((t) => t.id === t1.task_id);
    assert.equal(stored.title, "新标题");
    assert.ok(readFileSync(join(dir, "events.log"), "utf8").includes('"type":"task_updated"'));
    // 指派 / 取消指派
    const asg = await PostJson_(env.handlers, path1, { assigned_to: "agent-a" }, h_lead);
    assert.equal(asg.status, 200);
    assert.equal(asg.data.task.assigned_to, "agent-a");
    assert.equal((await PostJson_(env.handlers, path1, { assigned_to: "stranger" }, h_lead)).data.error, "assigned_to_not_member");
    const un = await PostJson_(env.handlers, path1, { assigned_to: null }, h_lead);
    assert.equal(un.status, 200);
    assert.equal(un.data.task.assigned_to, null);
    // 依赖：合法 / 不存在 / 自依赖 / 成环
    const dep = await PostJson_(env.handlers, path1, { dependencies: [t2.task_id] }, h_lead);
    assert.equal(dep.status, 200);
    assert.deepEqual(dep.data.task.dependencies, [t2.task_id]);
    assert.equal((await PostJson_(env.handlers, path1, { dependencies: ["no-such"] }, h_lead)).data.error, "dependency_not_found");
    assert.equal((await PostJson_(env.handlers, path1, { dependencies: [t1.task_id] }, h_lead)).data.error, "dep_self");
    const cycle = await PostJson_(env.handlers, path2, { dependencies: [t1.task_id] }, h_lead);
    assert.equal(cycle.status, 400);
    assert.equal(cycle.data.error, "dependency_cycle");
    // 非 lead 403；带 status 400；空更新 400；未知任务 400
    assert.equal((await PostJson_(env.handlers, path1, { subject: "x" }, AuthHeaders_(env.meta, "agent-a"))).data.error, "not_lead");
    const with_status = await PostJson_(env.handlers, path1, { status: "in_progress" }, h_lead);
    assert.equal(with_status.status, 400);
    assert.equal(with_status.data.error, "use_claim_or_submit");
    assert.equal((await PostJson_(env.handlers, path1, {}, h_lead)).data.error, "no_fields_to_update");
    assert.equal((await PostJson_(env.handlers, `/api/teams/${env.meta.id}/tasks/${"0".repeat(8)}-0000-4000-8000-000000000000/update`, { subject: "x" }, h_lead)).data.error, "task_not_found");
    assert.equal((await PostJson_(env.handlers, path1, { subject: "x" }, AuthHeaders_(env.meta, "stranger"))).status, 403);
  } finally { env.Cleanup(); }
});

test("POST /api/teams/:id/tasks/:tid/delete：无依赖删除+广播、有依赖拒绝、非 lead 拒绝", async () => {
  const env = await SetupTeam_();
  try {
    const dir = env.store.TeamDir_(env.meta.id);
    const t1 = await CreateTask(dir, "lead-1", { title: "A", description: "", dependencies: [] });
    const t2 = await CreateTask(dir, "lead-1", { title: "B", description: "", dependencies: [t1.task_id] });
    const h_lead = AuthHeaders_(env.meta, "lead-1");
    // 被依赖的任务不能删
    const blocked = await PostJson_(env.handlers, `/api/teams/${env.meta.id}/tasks/${t1.task_id}/delete`, {}, h_lead);
    assert.equal(blocked.status, 400);
    assert.equal(blocked.data.error, "has_dependents");
    assert.equal(task_internals.ReadTasks(dir).tasks.length, 2);
    // 非 lead 不能删
    const not_lead = await PostJson_(env.handlers, `/api/teams/${env.meta.id}/tasks/${t2.task_id}/delete`, {}, AuthHeaders_(env.meta, "agent-a"));
    assert.equal(not_lead.status, 403);
    assert.equal(not_lead.data.error, "not_lead");
    // 删除无依赖任务成功 + 审计
    const ok = await PostJson_(env.handlers, `/api/teams/${env.meta.id}/tasks/${t2.task_id}/delete`, {}, h_lead);
    assert.equal(ok.status, 200);
    assert.deepEqual(task_internals.ReadTasks(dir).tasks.map((t) => t.id), [t1.task_id]);
    assert.ok(readFileSync(join(dir, "events.log"), "utf8").includes('"type":"task_deleted"'));
    // 删除未知任务
    const missing = await PostJson_(env.handlers, `/api/teams/${env.meta.id}/tasks/${"0".repeat(8)}-0000-4000-8000-000000000000/delete`, {}, h_lead);
    assert.equal(missing.status, 400);
    assert.equal(missing.data.error, "task_not_found");
  } finally { env.Cleanup(); }
});
