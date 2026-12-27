// sessionDae/cli/__tests__/team-cli-e2e.test.mjs
// 端到端：真实服务端（temp home + 自有 CLI + fake gateway）+ WS team-create 拉起 lead/member 会话：
//   lead 模型脚本化调用 TaskCreate → TaskUpdate(owner) + SendMessage + SpawnTeammate → 完成；
//   worker-a 收到注入的 <teammate-message> 后自动开始回合：Claim → Submit → 完成；
//   验证 tasks.json（completed/assignee/result_summary）、messages.jsonl、meta.json（worker-c 加入）、
//   events.log 审计与 WS 结构化事件（成员收到 teammate-message 并提交任务）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { StartFakeGateway_, BuildAnthropicSse_, WriteSse_, WaitFor_, Sleep_ } from "../../server/__tests__/helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");
const SERVER_DIR = join(ROOT, "server");
// ws 是服务端依赖（server/node_modules），CLI 目录没有自己的 node_modules —— 从 server 解析
const { WebSocket } = createRequire(join(SERVER_DIR, "package.json"))("ws");
const CLI_CMD = process.platform === "win32"
  ? resolve(ROOT, "cli", "sessiondae.cmd")
  : resolve(ROOT, "cli", "sessiondae");

function TeamAgentOf_(system) {
  const s = String(system || "");
  const m = s.match(/作为 (?:lead（负责人）|成员（member）)「([^」]+)」/);
  return m ? m[1] : "";
}

function ReadJsonSafe_(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

test("自有 CLI Agent Teams 端到端：team-create → 任务创建/分派/认领/提交 + 队友消息投递 + SpawnTeammate", { timeout: 150_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "sd-team-e2e-"));
  const workspace = join(home, "workspace");
  const skills_dir = join(home, "skills");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(skills_dir, { recursive: true });

  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "deepseek-v4-flash", owned_by: "fake" }] }));
      return;
    }
    if (rec.method !== "POST" || rec.url !== "/v1/messages") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    const body = rec.body || {};
    const agent = TeamAgentOf_(body.system);
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const all_text = JSON.stringify(msgs);

    if (agent === "lead-agent") {
      if (!all_text.includes("已创建任务")) {
        // 阶段 1：创建任务
        WriteSse_(res, BuildAnthropicSse_({
          tools: [{ id: "toolu_tc", name: "TaskCreate", input: { subject: "实现登录", description: "写登录接口" } }],
          input_tokens: 40, output_tokens: 18,
        }));
        return;
      }
      if (!all_text.includes("已添加队友")) {
        // 阶段 2：从 TaskCreate 结果里解析 task_id，指派给 worker-a、发消息、再加一名队友
        const m = all_text.match(/已创建任务 ([0-9a-fA-F-]{36})：/);
        assert.ok(m, `lead tool_result should contain created task id: ${all_text.slice(-500)}`);
        const task_id = m[1];
        WriteSse_(res, BuildAnthropicSse_({
          tools: [
            { id: "toolu_owner", name: "TaskUpdate", input: { taskId: task_id, owner: "worker-a" } },
            { id: "toolu_msg", name: "SendMessage", input: { to: "worker-a", message: `请认领任务 ${task_id} 并完成它` } },
            { id: "toolu_spawn", name: "SpawnTeammate", input: { agent_name: "worker-c" } },
          ],
          input_tokens: 55, output_tokens: 30,
        }));
        return;
      }
      // 阶段 3：完成
      WriteSse_(res, BuildAnthropicSse_({ text: "任务已创建并分派给 worker-a，worker-c 已加入", input_tokens: 65, output_tokens: 14 }));
      return;
    }

    if (agent === "worker-a") {
      const m = all_text.match(/请认领任务 ([0-9a-fA-F-]{36})/);
      assert.ok(m, `worker should receive teammate-message with task id: ${all_text.slice(-500)}`);
      const task_id = m[1];
      if (!all_text.includes("已认领任务")) {
        WriteSse_(res, BuildAnthropicSse_({
          tools: [{ id: "toolu_claim", name: "TaskUpdate", input: { taskId: task_id, status: "in_progress" } }],
          input_tokens: 45, output_tokens: 18,
        }));
        return;
      }
      if (!all_text.includes("已提交任务")) {
        WriteSse_(res, BuildAnthropicSse_({
          tools: [{ id: "toolu_done", name: "TaskUpdate", input: { taskId: task_id, status: "completed", result_summary: "登录已实现" } }],
          input_tokens: 50, output_tokens: 20,
        }));
        return;
      }
      WriteSse_(res, BuildAnthropicSse_({ text: "任务完成", input_tokens: 60, output_tokens: 8 }));
      return;
    }

    // 其他 agent（例如新加入的 worker-c 尚无消息）：给一个普通回答
    WriteSse_(res, BuildAnthropicSse_({ text: "待命", input_tokens: 10, output_tokens: 4 }));
  });

  const config_path = join(home, "config.json");
  writeFileSync(config_path, JSON.stringify({
    version: 1,
    source: "manual",
    base_url: gw.base_url,
    api_key: "sk-team-e2e-1234",
    model: "deepseek-v4-flash",
    models: ["deepseek-v4-flash"],
  }, null, 2), "utf8");

  const net = await import("node:net");
  const port = await new Promise((resolve_port, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve_port(p)); });
  });

  const child_env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    PORT: String(port),
    SESSIONDAE_AUTH_MODE: "local",
    SESSIONDAE_RELAY_DISABLED: "1",
    SESSIONDAE_AUTOUPDATE: "0",
    SESSIONDAE_WEB_DATA_DIR: join(home, "data"),
    SESSIONDAE_CONFIG: config_path,
    SESSIONDAE_SKILLS_DIR: skills_dir,
    SESSIONDAE_CLI_PATH: CLI_CMD,
    SESSIONDAE_LOOP_TRACE: "0",
  };
  for (const k of Object.keys(child_env)) {
    if (/^ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY|MODEL|DEFAULT_|VERTEX_)/.test(k)
      || /^SESSIONDAE_TEAM_/.test(k)
      || k === "SESSIONDAE_LOCAL_TOKEN" || k === "SESSIONDAE_WEB_PORT"
      || k === "SESSIONDAE_CLAUDE_SETTINGS" || k === "SESSIONDAE_CODEX_HOME" || k === "CODEX_HOME"
      || k === "SESSIONDAE_CLI_SESSIONS_DIR" || k === "SESSIONDAE_USE_MOCK_CLI") {
      delete child_env[k];
    }
  }

  const server = spawn(process.execPath, ["index.mjs"], { cwd: SERVER_DIR, env: child_env, stdio: ["ignore", "pipe", "pipe"] });
  let server_log = "";
  server.stdout.on("data", (d) => { server_log += String(d); });
  server.stderr.on("data", (d) => { server_log += String(d); });

  let ws = null;
  try {
    await WaitFor_(async () => {
      try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); return r.ok; } catch { return false; }
    }, { timeout_ms: 30_000, interval_ms: 200 });

    const msgs = [];
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on("message", (raw) => { try { msgs.push(JSON.parse(String(raw))); } catch { /* ignore */ } });
    await WaitFor_(() => msgs.some((m) => m.type === "server-hello"), { timeout_ms: 10_000 });
    await WaitFor_(() => msgs.some((m) => m.type === "session-list"), { timeout_ms: 10_000 });

    // 通过 WS team-create 创建团队并拉起 lead + worker-a
    ws.send(JSON.stringify({
      type: "team-create",
      name: "e2e-team",
      workspace,
      lead_agent: "lead-agent",
      members: ["worker-a"],
    }));
    await WaitFor_(() => msgs.some((m) => m.type === "team-created" && m.team?.name === "e2e-team") || msgs.some((m) => m.type === "error" && m.original_type === "team-create"), { timeout_ms: 45_000, interval_ms: 100 });
    const ws_error = msgs.find((m) => m.type === "error" && m.original_type === "team-create");
    assert.equal(ws_error, undefined, `team-create failed: ${ws_error?.message}\nlog:\n${server_log.slice(-2000)}`);
    const team = msgs.find((m) => m.type === "team-created" && m.team?.name === "e2e-team").team;
    assert.ok(team?.id, "team-created should carry team.id");
    assert.equal(team.lead_agent_id !== undefined, true);
    const lead_member = team.member_sessions.find((m) => m.agent_id === team.lead_agent_id);
    const worker_member = team.member_sessions.find((m) => m.agent_name === "worker-a");
    assert.ok(lead_member && lead_member.session_id, "lead session should exist");
    assert.ok(worker_member && worker_member.session_id, "worker-a session should exist");
    const lead_sid = lead_member.session_id;
    const worker_sid = worker_member.session_id;
    const worker_agent_id = worker_member.agent_id;
    assert.equal(team.lead_session_id, lead_sid);

    // 等待两个自有 CLI 启动完成：各自 Prepare_ 完成并上报 idle 状态
    const is_idle = (sid) => msgs.some((m) => m.type === "status" && m.session_id === sid && m.status === "idle");
    await WaitFor_(() => is_idle(lead_sid), { timeout_ms: 30_000, interval_ms: 100 });
    await WaitFor_(() => is_idle(worker_sid), { timeout_ms: 30_000, interval_ms: 100 });
    await Sleep_(600); // 角色权限/终端就绪缓冲（pty-submit 启动保护窗口）

    // 给 lead 发用户输入，驱动脚本化回合
    ws.send(JSON.stringify({
      type: "input-submit",
      session_id: lead_sid,
      text: "请创建登录任务并分派给 worker-a，同时添加 worker-c",
      submission_id: "sub-team-e2e-1",
    }));

    const structured_events = (sid) => msgs
      .filter((m) => m.type === "structured-event" && (!m.session_id || m.session_id === sid))
      .flatMap((m) => m.events || []);

    // lead 完成回合
    await WaitFor_(() => structured_events(lead_sid).some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("任务已创建并分派给 worker-a")), { timeout_ms: 40_000, interval_ms: 100 });
    // worker-a 收到 teammate-message 并自动完成认领 + 提交
    await WaitFor_(() => structured_events(worker_sid).some((e) => e.type === "user_message" && String(e.content?.text || "").includes("<teammate-message")), { timeout_ms: 30_000, interval_ms: 100 });
    await WaitFor_(() => structured_events(worker_sid).some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("任务完成")), { timeout_ms: 40_000, interval_ms: 100 });

    const worker_user_msgs = structured_events(worker_sid).filter((e) => e.type === "user_message");
    const injected = worker_user_msgs.find((e) => String(e.content?.text || "").includes("<teammate-message"));
    assert.ok(injected, "worker should receive injected teammate message");
    assert.match(String(injected.content.text), /from="lead-agent"/);
    assert.match(String(injected.content.text), /role="lead"/);
    assert.match(String(injected.content.text), /请认领任务 [0-9a-fA-F-]{36} 并完成它/);

    // 网关请求核对：lead 3 轮、worker 3 轮，均携带团队工具与团队系统提示
    const chat_reqs = gw.requests.filter((r) => r.url === "/v1/messages");
    const by_agent = (name) => chat_reqs.filter((r) => TeamAgentOf_(r.body.system) === name);
    assert.equal(by_agent("lead-agent").length, 3, "lead should run 3 model rounds");
    assert.equal(by_agent("worker-a").length, 3, "worker should run 3 model rounds");
    const lead_first = by_agent("lead-agent")[0].body;
    for (const n of ["TaskCreate", "TaskList", "TaskGet", "TaskUpdate", "SendMessage", "SpawnTeammate"]) {
      assert.ok(lead_first.tools.some((t) => t.name === n), `lead request tools missing ${n}`);
    }
    assert.ok(String(lead_first.system).includes("# Agent Teams 协作"));
    assert.ok(String(lead_first.system).includes("e2e-team"));
    assert.ok(String(lead_first.system).includes("lead-agent"));
    const worker_first = by_agent("worker-a")[0].body;
    assert.ok(String(worker_first.system).includes("# Agent Teams 协作"));
    assert.ok(String(worker_first.system).includes("worker-a"));
    assert.ok(String(worker_first.system).includes("成员（member）"));

    // 磁盘校验：团队目录位于 <home>/.claude/teams/<team_id>/
    const team_dir = join(home, ".claude", "teams", team.id);
    assert.ok(existsSync(team_dir), `team dir should exist: ${team_dir}`);

    // tasks.json：任务 completed、assignee=worker-a、result_summary
    const tasks_path = join(team_dir, "tasks.json");
    await WaitFor_(() => {
      const data = ReadJsonSafe_(tasks_path);
      const t = data?.tasks?.[0];
      return t && t.status === "completed";
    }, { timeout_ms: 15_000, interval_ms: 100 });
    const tasks_data = ReadJsonSafe_(tasks_path);
    assert.equal(tasks_data.tasks.length, 1);
    const task = tasks_data.tasks[0];
    assert.equal(task.title, "实现登录");
    assert.equal(task.description, "写登录接口");
    assert.equal(task.status, "completed");
    assert.equal(task.assigned_to, worker_agent_id);
    assert.equal(task.result_summary, "登录已实现");
    assert.deepEqual(task.artifact_paths, []);
    assert.equal(task.created_by, team.lead_agent_id);

    // messages.jsonl：持久化队友消息
    const messages_path = join(team_dir, "messages.jsonl");
    await WaitFor_(() => existsSync(messages_path) && readFileSync(messages_path, "utf8").trim().length > 0, { timeout_ms: 10_000, interval_ms: 100 });
    const message_records = readFileSync(messages_path, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.ok(message_records.length >= 1);
    const rec = message_records[0];
    assert.equal(rec.seq, 1);
    assert.equal(rec.from_agent_name, "lead-agent");
    assert.equal(rec.to, "worker-a");
    assert.match(rec.content, /请认领任务 [0-9a-fA-F-]{36} 并完成它/);

    // meta.json：SpawnTeammate 后成员名单包含 worker-c；WS 收到 team-member-added
    const meta_path = join(team_dir, "meta.json");
    await WaitFor_(() => {
      const meta = ReadJsonSafe_(meta_path);
      return meta && Array.isArray(meta.member_sessions) && meta.member_sessions.some((m) => m.agent_name === "worker-c");
    }, { timeout_ms: 15_000, interval_ms: 100 });
    const meta = ReadJsonSafe_(meta_path);
    assert.equal(meta.name, "e2e-team");
    assert.equal(meta.status, "active");
    assert.equal(meta.member_sessions.length, 3);
    const worker_c = meta.member_sessions.find((m) => m.agent_name === "worker-c");
    assert.ok(worker_c.agent_id && worker_c.session_id);
    assert.ok(ws_member_added(msgs, team.id, "worker-c"), "WS should broadcast team-member-added for worker-c");

    // events.log 审计：任务创建 / 认领 / 提交 / 队友消息
    const events_path = join(team_dir, "events.log");
    await WaitFor_(() => {
      try { return readFileSync(events_path, "utf8").includes("task_submitted"); } catch { return false; }
    }, { timeout_ms: 10_000, interval_ms: 100 });
    const event_types = readFileSync(events_path, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l).type; } catch { return ""; } });
    for (const t of ["task_created", "task_claimed", "task_submitted", "team_message"]) {
      assert.ok(event_types.includes(t), `events.log should include ${t} (got ${event_types.join(",")})`);
    }
    const team_msg_event = readFileSync(events_path, "utf8").trim().split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.type === "team_message");
    assert.ok(team_msg_event);
    assert.deepEqual(team_msg_event.delivered, [worker_agent_id]);
    assert.deepEqual(team_msg_event.failed, []);

    // 任务更新广播（team-task-updated）最终出现 completed（watcher 节流 200ms）
    await WaitFor_(() => msgs.some((m) => m.type === "team-task-updated" && m.team_id === team.id && m.task?.status === "completed"), { timeout_ms: 5_000, interval_ms: 100 });
    assert.ok(msgs.some((m) => m.type === "team-task-updated" && m.team_id === team.id && m.task?.status === "completed"), "WS should broadcast completed task update");
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    await Sleep_(300);
    await gw.Close();
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function ws_member_added(msgs, team_id, agent_name) {
  return msgs.some((m) => m.type === "team-member-added" && m.team_id === team_id && m.member?.agent_name === agent_name);
}
