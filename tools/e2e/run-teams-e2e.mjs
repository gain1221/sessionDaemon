#!/usr/bin/env node
// sessionDae/tools/e2e/run-teams-e2e.mjs
//
// Web 团队入口（TeamLauncher）浏览器端到端测试（Playwright + 系统 Edge headless）：
//   1. 侧栏「团队」按钮（aria-label=teams）打开团队管理弹层；
//   2. 必填校验：空表单提交在弹层内显示错误且不发送 team-create WS 消息；
//   3. 创建团队：填写名称 / 工作区 / lead agent / 成员 → WS team-create（经真实服务端）
//      → team-created 后列表出现新团队（tasks.json/meta.json 落盘、会话拉起）并显示成功提示；
//   4. 更换 leader：选择成员 → reassign-lead（带 team_token）→ 列表 lead 更新；
//   5. 查看团队：OpenTeamInPanes → 弹层关闭并出现 `Viewing team:` 顶栏；
//   6. 解散团队：二次确认 → dissolve → 团队从 active 列表消失并显示空状态；
//   7. 关闭按钮与点击遮罩均可关闭弹层。
// 截图输出到 logs/e2e/teams-*.png；任一步失败退出码非 0。
//
// 用法: node tools/e2e/run-teams-e2e.mjs

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");
const SHOT_DIR = join(ROOT, "logs", "e2e");
mkdirSync(SHOT_DIR, { recursive: true });

const TOKEN = "sk-teams-e2e-12345678";

function Step_(name) { console.log(`\n▶ ${name}`); }
function Ok_(msg) { console.log(`  ✔ ${msg}`); }
function Sleep_(ms) { return new Promise((r) => setTimeout(r, ms)); }
function Fail_(msg) { throw new Error(msg); }

const home = mkdtempSync(join(tmpdir(), "sd-teams-e2e-"));
const workspace = join(home, "workspace");
const agents_dir = join(home, ".claude", "agents");
mkdirSync(workspace, { recursive: true });
mkdirSync(agents_dir, { recursive: true });

for (const [name, desc] of [
  ["lead-agent", "团队负责人"],
  ["worker-a", "后端工程师"],
  ["worker-b", "测试工程师"],
]) {
  writeFileSync(
    join(agents_dir, `${name}.md`),
    `---\nname: ${name}\ndescription: ${desc}\n---\n你是 ${name}（${desc}）。\n`,
    "utf8",
  );
}

const config_path = join(home, "config.json");
writeFileSync(config_path, JSON.stringify({
  version: 1,
  source: "manual",
  base_url: "http://127.0.0.1:1",
  api_key: TOKEN,
  model: "deepseek-v4-flash",
  models: ["deepseek-v4-flash"],
}, null, 2), "utf8");

const port = await new Promise((r) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); });
});

const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  PORT: String(port),
  SESSIONDAE_AUTH_MODE: "local",
  SESSIONDAE_RELAY_DISABLED: "1",
  SESSIONDAE_AUTOUPDATE: "0",
  SESSIONDAE_WEB_DATA_DIR: join(home, "data"),
  SESSIONDAE_CONFIG: config_path,
  SESSIONDAE_CLI_PATH: resolve(ROOT, "tools/mock-cli/mock-cli.cmd"),
  SESSIONDAE_LOOP_TRACE: "0",
};
for (const k of Object.keys(env)) {
  if (/^ANTHROPIC_/.test(k) || /^SESSIONDAE_TEAM_/.test(k)
    || k === "SESSIONDAE_LOCAL_TOKEN" || k === "SESSIONDAE_WEB_PORT"
    || k === "SESSIONDAE_CLAUDE_SETTINGS" || k === "SESSIONDAE_CODEX_HOME" || k === "CODEX_HOME") {
    delete env[k];
  }
}

const server = spawn(process.execPath, ["index.mjs"], { cwd: join(ROOT, "server"), env, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout.on("data", (d) => { serverLog += String(d); });
server.stderr.on("data", (d) => { serverLog += String(d); });

async function ApiTeams_() {
  const r = await fetch(`http://127.0.0.1:${port}/api/teams`);
  if (!r.ok) Fail_(`GET /api/teams HTTP ${r.status}`);
  return (await r.json()).teams || [];
}

let browser = null;
let failed = false;
try {
  Step_("等待后端就绪");
  let ready = false;
  for (let i = 0; i < 150; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) { ready = true; break; } } catch { /* wait */ }
    await Sleep_(200);
  }
  if (!ready) Fail_("后端未就绪: " + serverLog.slice(-600));
  Ok_("健康检查通过");

  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  const ws_frames = [];
  page.on("websocket", (ws) => {
    ws.on("framesent", (event) => {
      try {
        const payload = typeof event.payload === "string" ? event.payload : Buffer.from(event.payload).toString("utf8");
        ws_frames.push(JSON.parse(payload));
      } catch { /* ignore non-JSON frames */ }
    });
  });

  Step_("打开应用并点击侧栏「团队」入口");
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForFunction(() => document.body.innerText.includes("新建会话"), null, { timeout: 20000 });
  const teamBtn = page.locator('[aria-label="teams"]').first();
  await teamBtn.waitFor({ timeout: 10000 });
  await teamBtn.click();
  const dialog = page.locator('[role="dialog"][aria-label="团队管理"]');
  await dialog.waitFor({ timeout: 8000 });
  const initialText = await dialog.innerText();
  for (const expected of ["Agent Teams 团队", "创建团队", "Active 团队（0）", "暂无进行中的团队"]) {
    if (!initialText.includes(expected)) Fail_(`弹层缺少文案「${expected}」: ${initialText.slice(0, 400)}`);
  }
  // /api/agents 加载后 lead 下拉出现 lead-agent / worker-a，成员复选框出现
  await page.waitForSelector('select[aria-label="lead agent"] option[value="lead-agent"]', { state: "attached", timeout: 10000 });
  const leadOptions = await page.locator('select[aria-label="lead agent"] option').evaluateAll((opts) => opts.map((o) => o.value));
  for (const expected of ["lead-agent", "worker-a", "worker-b"]) {
    if (!leadOptions.includes(expected)) Fail_(`lead agent 下拉缺少「${expected}」: ${JSON.stringify(leadOptions)}`);
  }
  await page.waitForSelector('[aria-label="member worker-a"]', { timeout: 5000 });
  if ((await page.locator("#sessionDae-team-workspace-list").count()) === 0) Fail_("缺少工作区建议 datalist");
  await page.screenshot({ path: join(SHOT_DIR, "teams-01-dialog-open.png") });
  Ok_("弹层打开，包含创建表单、空状态与来自 /api/agents 的 agent 列表");

  Step_("必填校验：空表单提交不发送 WS team-create");
  const team_create_before = ws_frames.filter((f) => f?.type === "team-create").length;
  await page.getByRole("button", { name: "创建团队", exact: true }).click();
  const errorBox = page.locator('[aria-label="创建团队错误"]');
  await errorBox.waitFor({ timeout: 5000 });
  const errText = await errorBox.innerText();
  for (const expected of ["请填写团队名称", "请填写工作区路径", "请选择或填写 lead agent"]) {
    if (!errText.includes(expected)) Fail_(`必填校验缺少「${expected}」: ${errText}`);
  }
  await Sleep_(300);
  const team_create_after_invalid = ws_frames.filter((f) => f?.type === "team-create").length;
  if (team_create_after_invalid !== team_create_before) Fail_("必填校验失败时不应发送 team-create WS 消息");
  if ((await ApiTeams_()).length !== 0) Fail_("必填校验失败后服务端不应存在团队");
  await page.screenshot({ path: join(SHOT_DIR, "teams-02-validation.png") });
  Ok_("表单内显示必填提示且未发送 team-create WS 消息");

  Step_("创建团队：填写表单 → WS team-create → 列表出现新团队");
  await page.fill("#sessionDae-team-name", "ui-team");
  await page.fill("#sessionDae-team-workspace", workspace);
  await page.selectOption('select[aria-label="lead agent"]', "lead-agent");
  await page.check('[aria-label="member worker-a"]');
  await page.getByRole("button", { name: "创建团队", exact: true }).click();
  await page.waitForSelector('[data-team-name="ui-team"]', { timeout: 30000 });
  await page.waitForFunction(() => Array.from(document.querySelectorAll('[role="status"]')).some((el) => (el.textContent || "").includes("已创建")), null, { timeout: 5000 });

  const sent_create = ws_frames.filter((f) => f?.type === "team-create");
  if (sent_create.length !== 1) Fail_(`应发送 1 条 team-create WS 消息，实际 ${sent_create.length}`);
  const sent_msg = sent_create[0];
  if (sent_msg.name !== "ui-team" || sent_msg.workspace !== workspace || sent_msg.lead_agent !== "lead-agent"
    || JSON.stringify(sent_msg.members) !== JSON.stringify(["worker-a"])) {
    Fail_("team-create 消息字段不符: " + JSON.stringify(sent_msg));
  }
  const teams_after_create = await ApiTeams_();
  const team = teams_after_create.find((t) => t.name === "ui-team");
  if (!team) Fail_("服务端 /api/teams 未出现 ui-team");
  if (team.status !== "active") Fail_(`新团队状态应为 active: ${team.status}`);
  if (team.lead_agent_name !== "lead-agent") Fail_(`lead 应为 lead-agent: ${team.lead_agent_name}`);
  if (!Array.isArray(team.member_sessions) || team.member_sessions.length !== 2) Fail_("团队成员应为 lead + worker-a 共 2 人");
  const worker = team.member_sessions.find((m) => m.agent_name === "worker-a");
  if (!worker?.agent_id) Fail_("缺少 worker-a 成员信息");
  // 磁盘落盘：<home>/.claude/teams/<team_id>/meta.json
  const meta_path = join(home, ".claude", "teams", team.id, "meta.json");
  if (!existsSync(meta_path)) Fail_("团队 meta.json 未落盘: " + meta_path);
  const meta = JSON.parse(readFileSync(meta_path, "utf8"));
  if (meta.name !== "ui-team" || meta.member_sessions.length !== 2) Fail_("meta.json 内容不符");

  const cardText = await page.locator('[data-team-name="ui-team"]').innerText();
  for (const expected of ["ui-team", "lead-agent", "worker-a", workspace]) {
    if (!cardText.includes(expected)) Fail_(`团队卡片缺少「${expected}」: ${cardText}`);
  }
  await page.screenshot({ path: join(SHOT_DIR, "teams-03-created.png") });
  Ok_("团队创建成功：列表显示新团队，WS 消息字段与磁盘 meta.json 一致");

  Step_("更换 leader：选择成员 → 确认 → 列表 lead 更新");
  await page.locator('[aria-label="更换 lead ui-team"]').click();
  await page.waitForSelector('[aria-label="选择新 lead ui-team"]', { timeout: 5000 });
  await page.selectOption('[aria-label="选择新 lead ui-team"]', worker.agent_id);
  await page.locator('[aria-label="确认更换 lead ui-team"]').click();
  await page.waitForFunction(() => {
    const card = document.querySelector('[data-team-name="ui-team"]');
    return !!card && /Lead：worker-a/.test(card.textContent || "");
  }, null, { timeout: 15000 });
  const teams_after_reassign = await ApiTeams_();
  const team_reassigned = teams_after_reassign.find((t) => t.id === team.id);
  if (team_reassigned.lead_agent_id !== worker.agent_id) Fail_("服务端 lead_agent_id 未更新为 worker-a");
  if (team_reassigned.lead_agent_name !== "worker-a") Fail_(`服务端 lead_agent_name 应为 worker-a: ${team_reassigned.lead_agent_name}`);
  await page.screenshot({ path: join(SHOT_DIR, "teams-04-reassigned.png") });
  Ok_("更换 lead 成功：列表与服务端 lead 均变为 worker-a");

  Step_("查看团队：OpenTeamInPanes → 关闭弹层并出现 Viewing team: 顶栏");
  await page.locator('[aria-label="查看团队 ui-team"]').click();
  await dialog.waitFor({ state: "detached", timeout: 5000 });
  await page.waitForFunction(() => document.body.innerText.includes("Viewing team:"), null, { timeout: 10000 });
  await page.screenshot({ path: join(SHOT_DIR, "teams-05-viewing.png") });
  Ok_("点击查看团队后进入团队分屏视图并显示 Viewing team: 顶栏");

  Step_("解散团队：二次确认 → 确认解散 → 从 active 列表移除并显示空状态");
  await teamBtn.click();
  await dialog.waitFor({ timeout: 5000 });
  await page.waitForSelector('[data-team-name="ui-team"]', { timeout: 5000 });
  await page.locator('[aria-label="解散团队 ui-team"]').click();
  await page.waitForSelector('[aria-label="确认解散 ui-team"]', { timeout: 5000 });
  await page.locator('[aria-label="确认解散团队 ui-team"]').click();
  await page.waitForSelector('[data-team-name="ui-team"]', { state: "detached", timeout: 15000 });
  await page.waitForFunction(() => document.body.innerText.includes("暂无进行中的团队"), null, { timeout: 5000 });
  await Sleep_(300);
  const teams_after_dissolve = await ApiTeams_();
  const dissolved = teams_after_dissolve.find((t) => t.id === team.id);
  if (dissolved && dissolved.status !== "dissolved") Fail_(`解散后团队状态应为 dissolved: ${dissolved.status}`);
  if (!dissolved) Fail_("解散后团队不应从 /api/teams 中消失（应保留 dissolved 记录）");
  await page.screenshot({ path: join(SHOT_DIR, "teams-06-dissolved.png") });
  Ok_("解散成功：弹层回到空状态，服务端团队状态变为 dissolved");

  Step_("关闭弹层：关闭按钮与点击遮罩");
  await page.locator('[aria-label="关闭团队"]').click();
  await dialog.waitFor({ state: "detached", timeout: 5000 });
  await teamBtn.click();
  await dialog.waitFor({ timeout: 5000 });
  await page.mouse.click(8, 8);
  await dialog.waitFor({ state: "detached", timeout: 5000 });
  Ok_("关闭按钮与遮罩点击均可关闭团队弹层");

  if (pageErrors.length) Fail_("页面出现未捕获错误: " + pageErrors.slice(0, 3).join(" | "));
  Ok_("无页面未捕获错误");
} catch (err) {
  failed = true;
  console.error("\n✖ teams e2e 失败:", err?.message || err);
  try {
    const pages = browser?.contexts()?.[0]?.pages?.() || [];
    if (pages[0]) console.error("page text:\n" + (await pages[0].evaluate(() => document.body.innerText.slice(0, 1200))));
  } catch { /* ignore */ }
  console.error("server log tail:\n" + serverLog.slice(-1500));
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { server.kill(); } catch { /* ignore */ }
  await Sleep_(400);
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
}

if (failed) process.exit(1);
console.log("\n✔ teams e2e 全部通过；截图位于 logs/e2e/teams-*.png");
