#!/usr/bin/env node
// sessionDae/scripts/dev.mjs
//
// 开发模式：同时启动后端（默认 3000）与 Vite 开发服务器（5173，/api /ws 代理到后端）。
//   后端使用 SESSIONDAE_AUTH_MODE=local + 内置桥接 CLI（如未指定 SESSIONDAE_CLI_PATH）。
//   浏览器访问 http://localhost:5173 —— 修改前端源码即时热更新。
//
// 用法: node scripts/dev.mjs [--port 3000]

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const argv = process.argv.slice(2);
let port = process.env.PORT || "3000";
const pIdx = argv.indexOf("--port");
if (pIdx >= 0 && argv[pIdx + 1]) port = argv[pIdx + 1];

const backendEnv = {
  ...process.env,
  PORT: String(port),
  SESSIONDAE_AUTH_MODE: process.env.SESSIONDAE_AUTH_MODE || "local",
  SESSIONDAE_RELAY_DISABLED: process.env.SESSIONDAE_RELAY_DISABLED || "1",
  MOCK_CLI_LIVE: process.env.MOCK_CLI_LIVE ?? "1",
};
// 本机装有 WSL 发行版时，智能伙伴的工作项会话默认走 WSL 的 Linux 沙箱；显式设置始终优先。
if (process.env.SESSIONDAE_WSL_WORK_ITEMS == null) {
  try {
    const r = spawnSync("wsl.exe", ["-l", "-q"], { encoding: "utf8", timeout: 5000, windowsHide: true });
    const names = r.status === 0 && !r.error ? String(r.stdout || "").replace(/\0/g, "").split(/\r?\n/).filter((l) => l.trim() !== "") : [];
    if (process.platform === "win32" && names.length > 0) backendEnv.SESSIONDAE_WSL_WORK_ITEMS = "1";
  } catch { /* 没有 WSL：保持原生 */ }
}
const backend = spawn(process.execPath, ["index.mjs"], { cwd: join(ROOT, "server"), env: backendEnv, stdio: "inherit" });

const clientDir = join(ROOT, "client");
if (!existsSync(join(clientDir, "node_modules"))) {
  console.error("[dev] 未安装前端依赖，请先执行 node scripts/install.mjs");
  backend.kill();
  process.exit(1);
}
const viteBin = join(clientDir, "node_modules", "vite", "bin", "vite.js");
const frontend = spawn(process.execPath, [viteBin, "--host", "127.0.0.1"], {
  cwd: clientDir,
  env: { ...process.env, SESSIONDAE_WEB_PORT: String(port) },
  stdio: "inherit",
});

function Shutdown_() {
  for (const c of [frontend, backend]) { try { c.kill(); } catch { /* ignore */ } }
  process.exit(0);
}
process.on("SIGINT", Shutdown_);
process.on("SIGTERM", Shutdown_);
backend.on("exit", Shutdown_);
frontend.on("exit", Shutdown_);
console.log(`[dev] 后端 http://127.0.0.1:${port}  | 前端（热更新） http://127.0.0.1:5173`);
