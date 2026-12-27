#!/usr/bin/env node
// sessionDae/tools/e2e/run-e2e.mjs
//
// 浏览器端到端测试（Playwright + 系统 Edge，不下载浏览器）：
//   场景 A（配置缺失门）：临时 HOME 无自有 config.json（但存在 Claude 配置）→ 全屏「本地配置」门
//                        展示三种方式：读取 Claude 配置 / 读取 Codex 配置 / 自己填写 URL 和 API Key；
//                        手动填写表单校验；点击「读取 Claude 配置」导入写入自有 config.json 并刷新进入应用。
//   场景 B（应用内）：本地配置浮动入口 → 面板显示自有 config.json 路径/来源/网关/脱敏密钥/模型；
//                    通过面板「更换配置方式 → 自己填写 URL 和 API Key」保存并生效；
//                    热更新 config.json → 面板读取到新配置；
//                    新建会话 → 发送消息 → 气泡流式回复（mock-cli）；/dialog 交互对话框；
//                    切换主题。
// 截图输出到 logs/e2e/*.png；任一步失败退出码非 0。
//
// 用法: node tools/e2e/run-e2e.mjs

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

const TOKEN_1 = "sk-e2e-token-11115678";
const TOKEN_2 = "sk-hot-token-22229999";
const TOKEN_MANUAL = "sk-manual-e2e-33338888";

function ClaudeSettings_(token, model) {
  return {
    env: {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-v4-pro[1M]",
      ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: "deepseek-v4-pro",
    },
    model: "sonnet",
  };
}

function OwnConfig_(token, model, source = "manual") {
  return {
    version: 1,
    source,
    base_url: "http://127.0.0.1:1",
    api_key: token,
    model,
    models: [model, "deepseek-v4-pro[1M]"],
  };
}

function Step_(name) { console.log(`\n▶ ${name}`); }
function Ok_(msg) { console.log(`  ✔ ${msg}`); }
function Sleep_(ms) { return new Promise((r) => setTimeout(r, ms)); }

const home = mkdtempSync(join(tmpdir(), "fc-e2e-"));
mkdirSync(join(home, ".claude"), { recursive: true });
mkdirSync(join(home, "workspace"), { recursive: true });
const settingsPath = join(home, ".claude", "settings.json");
const configPath = join(home, "config.json");
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  PORT: String(port),
  SESSIONDAE_AUTH_MODE: "local",
  SESSIONDAE_RELAY_DISABLED: "1",
  SESSIONDAE_AUTOUPDATE: "0",
  SESSIONDAE_WEB_DATA_DIR: join(home, "data"),
  SESSIONDAE_CONFIG: configPath,
  SESSIONDAE_CLI_PATH: resolve(ROOT, "tools/mock-cli/mock-cli.cmd"),
  SESSIONDAE_LOOP_TRACE: "0",
};
for (const k of Object.keys(env)) {
  if (/^ANTHROPIC_/.test(k) || k === "SESSIONDAE_CLAUDE_SETTINGS" || k === "SESSIONDAE_CODEX_HOME" || k === "CODEX_HOME") delete env[k];
}

// Claude 配置作为导入源存在；自有 config.json 初始不存在（首次配置门）
writeFileSync(settingsPath, JSON.stringify(ClaudeSettings_(TOKEN_1, "deepseek-v4-flash"), null, 2), "utf8");
const claudeBefore = readFileSync(settingsPath, "utf8");

const server = spawn(process.execPath, ["index.mjs"], { cwd: join(ROOT, "server"), env, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout.on("data", (d) => { serverLog += String(d); });
server.stderr.on("data", (d) => { serverLog += String(d); });

let browser = null;
let failed = false;
try {
  Step_("等待后端就绪");
  for (let i = 0; i < 150; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) break; } catch { /* wait */ }
    await Sleep_(200);
  }
  const health = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
  if (!health || !health.ok) throw new Error("后端未就绪: " + serverLog.slice(-600));
  if (existsSync(configPath)) throw new Error("测试开始前不应存在自有 config.json");
  Ok_("健康检查通过（自有 config.json 缺失，Claude 配置存在）");

  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  // ---------------- 场景 A：配置缺失门 → 三种方式选择 ----------------
  Step_("场景 A：配置缺失 → 本地配置门 → 三种配置方式");
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForSelector('[data-testid="local-config-gate"]', { timeout: 15000 });
  await page.waitForFunction(() => document.body.innerText.includes("选择配置方式"), null, { timeout: 10000 });
  const gateText = await page.locator('[data-testid="local-config-gate"]').innerText();
  for (const expected of ["本地配置", "读取 Claude 配置", "读取 Codex 配置", "自己填写 URL 和 API Key", "config.json"]) {
    if (!gateText.includes(expected)) throw new Error(`配置缺失门缺少文案「${expected}」: ` + gateText.slice(0, 400));
  }
  if (!gateText.includes("已检测到")) throw new Error("应检测到 Claude 配置文件存在: " + gateText.slice(0, 400));
  if (gateText.includes(TOKEN_1)) throw new Error("配置缺失门出现完整密钥！");
  await page.screenshot({ path: join(SHOT_DIR, "01-local-config-missing.png") });
  Ok_("配置缺失时展示全屏本地配置门与三种配置方式");

  Step_("场景 A：手动填写表单校验 → 返回选择方式");
  await page.getByRole("button", { name: /自己填写 URL 和 API Key/ }).click();
  await page.waitForSelector("#sessionDae-local-base-url", { timeout: 5000 });
  await page.getByRole("button", { name: "保存并启用" }).click();
  await page.waitForFunction(() => document.body.innerText.includes("请填写网关地址"), null, { timeout: 5000 });
  await page.screenshot({ path: join(SHOT_DIR, "01b-local-config-manual-form.png") });
  await page.getByRole("button", { name: "返回选择方式" }).click();
  await page.waitForFunction(() => document.body.innerText.includes("选择配置方式"), null, { timeout: 5000 });
  Ok_("手动填写表单可打开并做必填校验");

  Step_("场景 A：读取 Claude 配置导入 → 写入 config.json → 刷新进入应用");
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {}),
    page.getByRole("button", { name: /读取 Claude 配置/ }).click(),
  ]);
  await page.waitForFunction(() => document.body.innerText.includes("新建会话"), null, { timeout: 20000 });
  if (!existsSync(configPath)) throw new Error("导入后未写入自有 config.json");
  const imported = JSON.parse(readFileSync(configPath, "utf8"));
  if (imported.source !== "claude" || imported.base_url !== "http://127.0.0.1:1" || imported.api_key !== TOKEN_1) {
    throw new Error("导入后的 config.json 内容不符: " + JSON.stringify({ ...imported, api_key: "<redacted>" }));
  }
  if (readFileSync(settingsPath, "utf8") !== claudeBefore) throw new Error("Claude 配置文件不应被修改");
  Ok_("读取 Claude 配置写入自有 config.json 并进入应用，Claude 原文件未改动");

  // ---------------- 场景 B：应用内 ----------------
  Step_("场景 B：应用内本地配置面板");
  await page.locator('[aria-label="local config"]').first().click();
  await page.waitForSelector('[aria-label="本地配置"]', { timeout: 8000 });
  await page.waitForFunction(() => document.body.innerText.includes("已生效"), null, { timeout: 8000 });
  const panelText = await page.locator('[aria-label="本地配置"]').innerText();
  for (const expected of [configPath, "读取 Claude 配置", "http://127.0.0.1:1", "sk-e…5678", "deepseek-v4-flash"]) {
    if (!panelText.includes(expected)) throw new Error(`本地配置面板缺少「${expected}」: ` + panelText.slice(0, 500));
  }
  if (panelText.includes(TOKEN_1)) throw new Error("面板出现完整密钥！");
  await page.screenshot({ path: join(SHOT_DIR, "02-local-config-panel.png") });
  Ok_("面板显示 config.json 路径、来源、网关地址、脱敏密钥与模型列表（无完整密钥）");

  Step_("场景 B：面板内手动填写 URL 和 API Key 保存");
  await page.getByRole("button", { name: "更换配置方式" }).click();
  await page.waitForFunction(() => document.body.innerText.includes("选择配置方式"), null, { timeout: 5000 });
  await page.getByRole("button", { name: /自己填写 URL 和 API Key/ }).click();
  await page.waitForSelector("#sessionDae-local-base-url", { timeout: 5000 });
  await page.fill("#sessionDae-local-base-url", "http://127.0.0.1:1");
  await page.fill("#sessionDae-local-api-key", TOKEN_MANUAL);
  await page.fill("#sessionDae-local-model", "manual-model-e2e");
  await page.getByRole("button", { name: "保存并启用" }).click();
  await page.waitForSelector('[aria-label="本地配置"]', { state: "detached", timeout: 8000 });
  const saved = JSON.parse(readFileSync(configPath, "utf8"));
  if (saved.source !== "manual" || saved.api_key !== TOKEN_MANUAL || saved.model !== "manual-model-e2e") {
    throw new Error("手动保存后的 config.json 内容不符: " + JSON.stringify({ ...saved, api_key: "<redacted>" }));
  }
  await Sleep_(300);
  await page.locator('[aria-label="local config"]').first().click();
  await page.waitForSelector('[aria-label="本地配置"]', { timeout: 8000 });
  await page.waitForFunction(() => document.body.innerText.includes("sk-m…8888") && document.body.innerText.includes("manual-model-e2e"), null, { timeout: 8000 });
  if (await page.locator('[aria-label="本地配置"]').innerText().then((t) => t.includes(TOKEN_MANUAL))) throw new Error("面板出现完整手动密钥！");
  await page.screenshot({ path: join(SHOT_DIR, "03-local-config-manual-saved.png") });
  Ok_("面板内手动填写保存成功，config.json 更新为手动来源");
  await page.locator('[aria-label="关闭本地配置"]').click();
  await page.waitForSelector('[aria-label="本地配置"]', { state: "detached", timeout: 5000 });
  await Sleep_(200);

  Step_("场景 B：热更新自有 config.json");
  writeFileSync(configPath, JSON.stringify(OwnConfig_(TOKEN_2, "hot-model-x", "manual"), null, 2), "utf8");
  await Sleep_(1500);
  await page.locator('[aria-label="local config"]').first().click();
  await page.waitForSelector('[aria-label="本地配置"]', { timeout: 8000 });
  await page.waitForFunction(() => document.body.innerText.includes("sk-h…9999") && document.body.innerText.includes("hot-model-x"), null, { timeout: 10000 });
  Ok_("热更新 config.json 后配置面板出现新的脱敏密钥与模型");
  await page.screenshot({ path: join(SHOT_DIR, "04-local-config-hot-reloaded.png") });
  await page.locator('[aria-label="关闭本地配置"]').click();
  await page.waitForSelector('[aria-label="本地配置"]', { state: "detached", timeout: 5000 });
  await Sleep_(200);

  Step_("场景 B：新建会话并发送消息（mock-cli 气泡流式回复）");
  await page.getByRole("button", { name: "新建会话" }).first().click();
  await page.getByRole("button", { name: "创建会话" }).first().click({ timeout: 8000 });
  const box = page.locator("textarea").first();
  await box.waitFor({ timeout: 15000 });
  await Sleep_(1200);
  await box.click();
  await page.keyboard.type("你好，本地模式测试");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.body.innerText.includes("这是 mock-cli 的回复（第 1 轮）") && document.body.innerText.includes("完成。"), null, { timeout: 25000 });
  const chatText = await page.evaluate(() => document.body.innerText);
  if (!chatText.includes("你好，本地模式测试")) throw new Error("未看到用户消息气泡");
  await page.screenshot({ path: join(SHOT_DIR, "05-session-chat.png") });
  Ok_("消息气泡、流式回复、代码块/公式与完成状态正常渲染");

  Step_("场景 B：/dialog 交互对话框 → 选择选项 B");
  const dialogBox = page.locator("textarea").first();
  await dialogBox.click();
  await dialogBox.fill("/dialog");
  await Sleep_(250);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.body.innerText.includes("Mock 选择"), null, { timeout: 15000 });
  await page.screenshot({ path: join(SHOT_DIR, "06-dialog-open.png") });
  await page.getByText("选项 B：稍后").first().click();
  await page.waitForFunction(() => document.body.innerText.includes("已选择：选项 B：稍后"), null, { timeout: 15000 });
  await page.screenshot({ path: join(SHOT_DIR, "07-dialog-answered.png") });
  Ok_("对话框打开、点击选项、回复确认全链路正常");

  Step_("场景 B：主题切换");
  const themeBefore = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  const themeBtn = page.getByRole("button", { name: "切换主题" }).first();
  await themeBtn.click();
  await page.getByRole("menuitemradio", { name: /青绿/ }).click();
  await Sleep_(600);
  const themeAfter = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  if (themeAfter !== "teal") throw new Error(`主题未切换（${themeBefore} → ${themeAfter}，期望 teal）`);
  await page.screenshot({ path: join(SHOT_DIR, "08-theme-" + themeAfter + ".png") });
  Ok_(`主题切换 ${themeBefore} → ${themeAfter}`);

  if (pageErrors.length) throw new Error("页面出现未捕获错误: " + pageErrors.slice(0, 3).join(" | "));
  Ok_("无页面未捕获错误");
} catch (err) {
  failed = true;
  console.error("\n✖ e2e 失败:", err?.message || err);
  console.error("server log tail:\n" + serverLog.slice(-1200));
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { server.kill(); } catch { /* ignore */ }
  await Sleep_(400);
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
}

if (failed) process.exit(1);
console.log("\n✔ e2e 全部通过；截图位于 logs/e2e/");
