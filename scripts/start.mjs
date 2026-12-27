#!/usr/bin/env node
// sessionDae/scripts/start.mjs
//
// 启动本地服务（生产模式：使用 client/dist 产物）：
//   - 若 client/dist/index.html 不存在则先调用 scripts/build.mjs；
//   - 以 `node server/index.mjs` 启动后端（后端自行读取 server/.env 与环境变量）；
//   - 默认本地模式（SESSIONDAE_AUTH_MODE=local）：读取应用自有 config.json（首次由页面选择配置方式）；
//   - 自动探测：CLI 默认走 tools/mock-cli（见 server/config.mjs）。
//
// 用法: node scripts/start.mjs [--port 3000] [--no-build]

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const argv = process.argv.slice(2);
let portArg = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--port") portArg = argv[++i];
}
const noBuild = argv.includes("--no-build");

const distHtml = join(ROOT, "client", "dist", "index.html");
const serverEntry = join(ROOT, "server", "index.mjs");
if (!existsSync(serverEntry)) { console.error("[start] 缺少 server/index.mjs"); process.exit(1); }
if (!existsSync(distHtml)) {
  if (noBuild) { console.error("[start] 缺少 client/dist/index.html，请先执行 node scripts/build.mjs"); process.exit(1); }
  console.log("[start] 未找到前端产物，先执行构建…");
  const b = spawnSync(process.execPath, [join(__dirname, "build.mjs")], { stdio: "inherit" });
  if (b.status !== 0) process.exit(b.status || 1);
}

const env = {
  ...process.env,
  SESSIONDAE_AUTH_MODE: process.env.SESSIONDAE_AUTH_MODE || "local",
  SESSIONDAE_RELAY_DISABLED: process.env.SESSIONDAE_RELAY_DISABLED || "1",
  SESSIONDAE_CLIENT_DIST: process.env.SESSIONDAE_CLIENT_DIST || join(ROOT, "client", "dist"),
  // 默认启用开发桥接 CLI 的实时模式：直接调用 ~/.claude/settings.json 配置的模型网关（真实模型回复）。
  // 若已通过 SESSIONDAE_CLI_PATH 指向真实 sessionDae CLI，此变量无影响；设为 0 可回到离线演示回复。
  MOCK_CLI_LIVE: process.env.MOCK_CLI_LIVE ?? "1",
};
// 本机装有 WSL 发行版时，智能伙伴的工作项会话默认走 WSL 的 Linux 沙箱；显式设置始终优先。
if (process.env.SESSIONDAE_WSL_WORK_ITEMS == null) {
  try {
    const r = spawnSync("wsl.exe", ["-l", "-q"], { encoding: "utf8", timeout: 5000, windowsHide: true });
    const names = r.status === 0 && !r.error ? String(r.stdout || "").replace(/\0/g, "").split(/\r?\n/).filter((l) => l.trim() !== "") : [];
    if (process.platform === "win32" && names.length > 0) env.SESSIONDAE_WSL_WORK_ITEMS = "1";
  } catch { /* 没有 WSL：保持原生 */ }
}
if (portArg) env.PORT = portArg;

console.log(`[start] 启动 sessionDae 服务（auth_mode=${env.SESSIONDAE_AUTH_MODE}，数据目录=${env.SESSIONDAE_WEB_DATA_DIR || "~/.sessionDae"}）`);
const child = spawn(process.execPath, ["index.mjs"], { cwd: join(ROOT, "server"), env, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { try { child.kill(sig); } catch { /* ignore */ } });
}
