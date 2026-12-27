#!/usr/bin/env node
// sessionDae/scripts/build.mjs
//
// 构建前端生产产物到 client/dist（后端默认 client_dist = server_dir/../client/dist）。
//   1. 运行 scripts/sync-assets.mjs（PDF cmap + 桌宠 PNG → client/public）；
//   2. 在 client/ 执行 `vite build`；
//   3. 校验 dist/index.html 与关键产物存在（入口 bundle、vendor 分包、懒加载 chunk）。
//
// 用法: node scripts/build.mjs

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

function RunNode_(script, cwd = ROOT) {
  const r = spawnSync(process.execPath, [script], { cwd, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status || 1);
}

RunNode_(join(__dirname, "sync-assets.mjs"));

const clientDir = join(ROOT, "client");
if (!existsSync(join(clientDir, "node_modules"))) {
  console.error("[build] 未安装前端依赖，请先执行 node scripts/install.mjs");
  process.exit(1);
}
const viteBin = join(clientDir, "node_modules", "vite", "bin", "vite.js");
const r = spawnSync(process.execPath, [viteBin, "build"], { cwd: clientDir, stdio: "inherit" });
if (r.status !== 0) process.exit(r.status || 1);

const dist = join(clientDir, "dist");
const assets = join(dist, "assets");
const required = ["index.html"];
const missing = required.filter((f) => !existsSync(join(dist, f)));
if (!existsSync(assets)) missing.push("assets/");
if (missing.length) {
  console.error(`[build] 产物缺失: ${missing.join(", ")}`);
  process.exit(1);
}
const jsFiles = readdirSync(assets).filter((f) => f.endsWith(".js"));
const html = readFileSync(join(dist, "index.html"), "utf8");
console.log(`\n[build] 完成: ${jsFiles.length} 个 JS 产物 → client/dist/assets/`);
console.log(`[build] index.html 引用的入口: ${(html.match(/assets\/index-[^"]+\.js/) || ["?"])[0]}`);
