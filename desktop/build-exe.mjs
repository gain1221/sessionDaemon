#!/usr/bin/env node
// sessionDae/desktop/build-exe.mjs
//
// 可选：用 Node.js Single Executable Application（SEA）把 desktop/launcher.mjs 打成单文件
// desktop/dist/sessionDae.exe（仍复用系统 Node 无关 —— 启动的服务端仍用系统 Node 运行，
// 单文件只免去用户手动输入 `node launcher.mjs`）。
//
// 依赖 tools/node_modules/postject（执行 node scripts/install.mjs 已安装）。
// 用法: node desktop/build-exe.mjs

import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

/**
 * Windows 控制台子系统 → GUI 子系统：把 PE OptionalHeader 的 Subsystem 字段从 3 (CUI) 改成 2 (GUI)。
 * node.exe 是控制台程序，SEA 复制出来后双击会先弹黑色终端窗口；改成 GUI 子系统后双击/快捷方式直接开应用窗口，
 * 不分配控制台（launcher 只写日志文件与 Edge 窗口）。PE32/PE32+ 的 Subsystem 字段都在 OptionalHeader+68。
 */
function PatchPeSubsystemToGui_(exe_path) {
  const fd = openSync(exe_path, "r+");
  try {
    const dos = Buffer.alloc(64);
    readSync(fd, dos, 0, 64, 0);
    if (dos.readUInt16LE(0) !== 0x5a4d) throw new Error("not a PE file (missing MZ)");
    const pe_off = dos.readUInt32LE(0x3c);
    const opt = Buffer.alloc(72);
    readSync(fd, opt, 0, 72, pe_off);
    if (opt.readUInt32LE(0) !== 0x00004550) throw new Error("not a PE file (missing PE signature)");
    const magic = opt.readUInt16LE(24);
    if (magic !== 0x20b && magic !== 0x10b) throw new Error(`unknown PE optional header magic: 0x${magic.toString(16)}`);
    const subsystem_off = pe_off + 24 + 68;
    const cur = Buffer.alloc(2);
    readSync(fd, cur, 0, 2, subsystem_off);
    const before = cur.readUInt16LE(0);
    if (before !== 2) {
      const next = Buffer.alloc(2);
      next.writeUInt16LE(2, 0);
      writeSync(fd, next, 0, 2, subsystem_off);
    }
    return { before, after: 2 };
  } finally {
    closeSync(fd);
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT_DIR = join(__dirname, "dist");
const BLOB = join(OUT_DIR, "sea-prep.blob");
const EXE = join(OUT_DIR, "sessionDae.exe");
const require_ = createRequire(join(ROOT, "tools/package.json"));
// rolldown 位于 client/node_modules（前端构建依赖）
const requireClient_ = createRequire(join(ROOT, "client/package.json"));

mkdirSync(OUT_DIR, { recursive: true });
const cfgPath = join(OUT_DIR, "sea-config.json");
const bundleCjs = join(OUT_DIR, "launcher-sea.cjs");

// Node SEA 的入口目前以 CommonJS 执行：用客户端依赖里的 rolldown 把 ESM 启动器打包成单文件 CJS。
console.log("[build-exe] step 0/3: 打包 launcher.mjs → desktop/dist/launcher-sea.cjs（rolldown）");
try {
  const { rolldown } = await import(pathToFileURL(requireClient_.resolve("rolldown")).href);
  const bundle = await rolldown({ input: join(__dirname, "launcher.mjs"), platform: "node", logLevel: "warn" });
  await bundle.write({ file: bundleCjs, format: "cjs" });
  await bundle.close();
} catch (err) {
  console.error("[build-exe] 打包失败（需要 client/node_modules 的 rolldown）：", err?.message || err);
  process.exit(1);
}
writeFileSync(cfgPath, JSON.stringify({ main: bundleCjs, output: BLOB, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }, null, 2));

console.log("[build-exe] step 1/3: 生成 SEA blob");
let r = spawnSync(process.execPath, ["--experimental-sea-config", cfgPath], { stdio: "inherit", cwd: ROOT });
if (r.status !== 0) process.exit(r.status || 1);

console.log("[build-exe] step 2/3: 复制 node 可执行文件 → desktop/dist/sessionDae.exe");
if (existsSync(EXE)) rmSync(EXE, { force: true });
copyFileSync(process.execPath, EXE);

console.log("[build-exe] step 3/3: postject 注入 blob（FUSE 标记）");
let postjectBin;
try {
  postjectBin = require_.resolve("postject/dist/cli.js");
} catch {
  console.error("[build-exe] 未找到 postject，请执行: cd tools && npm install");
  process.exit(1);
}
r = spawnSync(process.execPath, [postjectBin, EXE, "NODE_SEA_BLOB", BLOB, "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"], { stdio: "inherit" });
if (r.status !== 0) process.exit(r.status || 1);
if (process.platform === "win32") {
  try {
    const patched = PatchPeSubsystemToGui_(EXE);
    console.log(`[build-exe] step 4/4: Windows 子系统 CUI(${patched.before}) → GUI(${patched.after})（双击不再弹出终端窗口）`);
  } catch (err) {
    console.error("[build-exe] 修改 Windows GUI 子系统失败：", err?.message || err);
    process.exit(1);
  }
}
console.log(`[build-exe] 完成: ${EXE}`);
console.log("[build-exe] 说明：把 sessionDae.exe 放在项目目录内（如 desktop/dist/ 或项目根目录），或设置 SESSIONDAE_LAUNCHER_ROOT 指向项目根即可运行；");
console.log("[build-exe]       服务端仍由系统 Node 运行；也可直接双击 desktop/sessionDae.vbs（无需打包）。");
