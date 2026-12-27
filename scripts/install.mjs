#!/usr/bin/env node
// sessionDae/scripts/install.mjs
//
// 安装本地开发/运行依赖：
//   1. 检查 Node 版本（>= 22）；
//   2. 安装 server / client / tools 三个目录的 npm 依赖；
//   3. 探测 node-pty 原生模块是否可加载（失败时给出可操作的提示）；
//   4. 同步静态资源（PDF cmap）到 client/public。
//
// 用法: node scripts/install.mjs [--skip-tools] [--skip-server] [--skip-client]

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const args = new Set(process.argv.slice(2));
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

function Run_(cmd, cmdArgs, cwd, label) {
  console.log(`\n[install] ${label}: ${cmd} ${cmdArgs.join(" ")}`);
  const result = spawnSync(cmd, cmdArgs, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) {
    console.error(`[install] ${label} 失败（exit ${result.status}）`);
    process.exit(result.status || 1);
  }
}

function NodeVersionOk_() {
  const major = Number(process.versions.node.split(".")[0]);
  if (Number.isNaN(major) || major < 22) {
    console.error(`[install] 需要 Node.js >= 22（当前 ${process.version}）。请升级 Node 后重试。`);
    process.exit(1);
  }
  console.log(`[install] Node.js ${process.version} ✓`);
}

function ProbeNodePty_() {
  const serverDir = join(ROOT, "server");
  const probe = `import("@homebridge/node-pty-prebuilt-multiarch").then((m) => { if (typeof m.spawn !== "function") throw new Error("spawn missing"); console.log("[install] node-pty ✓"); }).catch((e) => { console.error("[install] node-pty 无法加载:", e.message); console.error("[install] 可尝试：1) 使用 Node 22 LTS 运行时；2) 删除 server/node_modules 后重新 npm install；3) 若仍失败，可在 server/pty-manager.mjs 中把导入替换为 @lydell/node-pty。"); process.exit(2); })`;
  const r = spawnSync(process.execPath, ["-e", probe], { cwd: serverDir, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status || 2);
}

NodeVersionOk_();

const targets = [
  ["server", join(ROOT, "server"), !args.has("--skip-server")],
  ["client", join(ROOT, "client"), !args.has("--skip-client")],
  ["tools", join(ROOT, "tools"), !args.has("--skip-tools") && existsSync(join(ROOT, "tools", "package.json"))],
];
for (const [label, dir, enabled] of targets) {
  if (!enabled) continue;
  Run_(NPM, ["install", "--no-audit", "--no-fund"], dir, label);
}
if (!args.has("--skip-server")) ProbeNodePty_();

const sync = spawnSync(process.execPath, [join(__dirname, "sync-assets.mjs")], { stdio: "inherit" });
if (sync.status !== 0) process.exit(sync.status || 1);
console.log("\n[install] 完成。下一步: node scripts/build.mjs && node scripts/start.mjs");
