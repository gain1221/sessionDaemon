#!/usr/bin/env node
// sessionDae/scripts/pack.mjs
//
// 打自包含分发包（目标用户机器无需安装 Node.js）：
//   release/sessionDae/                                  ← 解压后双击 install.exe 安装
//   release/sessionDae-<version>-<platform>-<arch>.zip   ← 发给用户的分发包
//
// 包内容：
//   runtime/node.exe   便携 Node 运行时（复制当前构建机 node；服务端/CLI/子进程全部使用它）
//   server/            服务端（精简后的 node_modules：去掉 .pdb/.map、node-pty 源码与多平台预编译）
//   client/dist/       前端构建产物
//   cli/               项目自有 CLI（.cmd/.sh 包装脚本优先用 ..\runtime\node.exe）
//   desktop/           launcher.mjs、error.html、assets/icon.ico（新图标）
//   sessionDae.exe     应用启动器（C# 编译，无控制台窗口；用 runtime/node.exe 运行 desktop\launcher.mjs）
//   install.exe        安装器：复制到 %LOCALAPPDATA%\Programs\sessionDae、桌面/开始菜单/源文件夹快捷方式、CLI 加入用户 PATH、启动应用
//   uninstall.exe      卸载器：结束进程、删快捷方式、从 PATH 移除、删除安装目录（保留 ~/.sessionDae 数据）
//   使用说明.txt
//
// 无需安装 .NET SDK：三个 exe 用 Windows 自带的 .NET Framework 4.x csc.exe 编译（源码在 desktop/win/*.cs）。
//
// 用法: node scripts/pack.mjs [--skip-build] [--no-zip] [--out <dir>]

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const ARGS = new Set(process.argv.slice(2));
const argValue = (flag) => { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : undefined; };

const PLATFORM = process.platform; // win32 / darwin / linux
const ARCH = process.arch;         // x64 / arm64
// 面向用户的平台标签：Node 的 process.platform 在 Windows 上是 "win32"（Win32 API 历史命名，不代表 32 位），
// 分发包文件名改用更直观的 "windows"（如 sessionDae-1.0.0-windows-x64.zip）。
const PLATFORM_LABEL = PLATFORM === "win32" ? "windows" : PLATFORM;
const NODE_EXE_NAME = PLATFORM === "win32" ? "node.exe" : "node";
const version = (() => {
  try { return JSON.parse(readFileSync(join(ROOT, "client", "package.json"), "utf8")).version || "0.0.0"; }
  catch { return "0.0.0"; }
})();
const RELEASE_DIR = resolve(argValue("--out") || join(ROOT, "release"));
const OUT_DIR = join(RELEASE_DIR, "sessionDae");
const ZIP_PATH = join(RELEASE_DIR, `sessionDae-${version}-${PLATFORM_LABEL}-${ARCH}.zip`);

function RunNode_(script, label) {
  console.log(`[pack] ${label}: node ${relative(ROOT, script) || script}`);
  const r = spawnSync(process.execPath, [script], { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`[pack] ${label} 失败（exit ${r.status}）`);
    process.exit(r.status || 1);
  }
}

function RelFromRoot_(p) {
  return relative(ROOT, p).replace(/\\/g, "/");
}

function DirSize_(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) total += DirSize_(p);
    else if (entry.isFile()) { try { total += statSync(p).size; } catch { /* ignore */ } }
  }
  return total;
}

function FmtMB_(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ---- 0. 前置检查 ----
const node_major = Number(String(process.versions.node || "0").split(".")[0]);
if (!Number.isFinite(node_major) || node_major < 22) {
  console.error(`[pack] 需要 Node >= 22 构建（当前 ${process.version}）`);
  process.exit(1);
}
if (PLATFORM !== "win32") {
  console.error("[pack] 当前打包脚本只支持在 Windows 上构建 Windows 分发包（win32-x64）；其他平台请分别打包。");
  process.exit(1);
}

// ---- 1. 构建前端产物 ----
if (!ARGS.has("--skip-build")) {
  RunNode_(join(ROOT, "scripts", "build.mjs"), "构建前端");
}
if (!existsSync(join(ROOT, "client", "dist", "index.html"))) {
  console.error("[pack] 缺少 client/dist/index.html，请先执行 node scripts/build.mjs（或去掉 --skip-build）");
  process.exit(1);
}

// ---- 2. 清空并准备输出目录 ----
rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

// ---- 3. 便携 Node 运行时 ----
mkdirSync(join(OUT_DIR, "runtime"), { recursive: true });
copyFileSync(process.execPath, join(OUT_DIR, "runtime", NODE_EXE_NAME));
console.log(`[pack] runtime/${NODE_EXE_NAME}: Node ${process.version}`);

// ---- 4. server/（精简 node_modules） ----
const server_filter = (src) => {
  const rel = RelFromRoot_(src);
  if (!rel.startsWith("server")) return true;
  const sub = rel.slice("server".length).replace(/^\/+/, "");
  if (sub === "") return true;
  if (sub === "__tests__" || sub.startsWith("__tests__/")) return false;
  if (sub === ".env" || (sub.startsWith(".env.") && sub !== ".env.example")) return false;
  if (sub.startsWith("node_modules/") || sub.startsWith("node_modules\\")) {
    const nm = sub.replace(/\\/g, "/");
    if (nm.endsWith(".pdb") || nm.endsWith(".map")) return false;
    if (/^node_modules\/@homebridge\/node-pty-prebuilt-multiarch\/(prebuilds|deps|third_party|src|scripts|typings)(\/|$)/.test(nm)) return false;
    if (/^node_modules\/@homebridge\/node-pty-prebuilt-multiarch\/build\/Debug(\/|$)/.test(nm)) return false;
    if (/^node_modules\/@homebridge\/node-pty-prebuilt-multiarch\/lib\/.*\.test\.js$/.test(nm)) return false;
  }
  return true;
};
cpSync(join(ROOT, "server"), join(OUT_DIR, "server"), { recursive: true, filter: server_filter });
console.log("[pack] server/ (精简 node_modules)");

// ---- 5. client/dist ----
cpSync(join(ROOT, "client", "dist"), join(OUT_DIR, "client", "dist"), { recursive: true });
console.log("[pack] client/dist/");

// ---- 6. cli/ ----
cpSync(join(ROOT, "cli"), join(OUT_DIR, "cli"), {
  recursive: true,
  filter: (src) => {
    const rel = RelFromRoot_(src).replace(/^cli\/?/, "");
    if (rel === "__tests__" || rel.startsWith("__tests__/")) return false;
    return true;
  },
});
console.log("[pack] cli/");

// ---- 7. desktop/（启动器运行时文件、错误页、图标） ----
mkdirSync(join(OUT_DIR, "desktop"), { recursive: true });
for (const name of ["launcher.mjs", "error.html"]) {
  const src = join(ROOT, "desktop", name);
  if (existsSync(src)) copyFileSync(src, join(OUT_DIR, "desktop", name));
}
if (existsSync(join(ROOT, "desktop", "assets"))) {
  cpSync(join(ROOT, "desktop", "assets"), join(OUT_DIR, "desktop", "assets"), { recursive: true });
}
rmSync(join(OUT_DIR, "desktop", "dist"), { recursive: true, force: true });
console.log("[pack] desktop/ (launcher.mjs, error.html, assets)");

// ---- 8. 编译三个 Windows 原生 exe（sessionDae.exe / install.exe / uninstall.exe） ----
function FindCsc_() {
  const windir = process.env.WINDIR || process.env.SystemRoot || "C:\\Windows";
  const candidates = [
    join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}
function CompileCSharp_(csc, out_exe, sources, icon_path) {
  const args = [
    "/nologo", "/optimize+", "/target:winexe",
    "/r:System.dll", "/r:System.Windows.Forms.dll",
    `/win32icon:${icon_path}`,
    `/out:${out_exe}`,
    ...sources,
  ];
  const r = spawnSync(csc, args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) {
    console.error(`[pack] 编译失败 ${relative(ROOT, out_exe)}\n${r.stdout || ""}${r.stderr || ""}`);
    process.exit(1);
  }
  console.log(`[pack] 编译 ${relative(ROOT, out_exe)} (${statSync(out_exe).size} bytes)`);
}
const csc = FindCsc_();
if (!csc) {
  console.error("[pack] 未找到 csc.exe（Windows 自带 .NET Framework 4.x：C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe）");
  process.exit(1);
}
const win_src = join(ROOT, "desktop", "win");
const icon_path = join(ROOT, "desktop", "assets", "icon.ico");
const common_cs = join(win_src, "Common.cs");
CompileCSharp_(csc, join(OUT_DIR, "sessionDae.exe"), [common_cs, join(win_src, "Launcher.cs")], icon_path);
CompileCSharp_(csc, join(OUT_DIR, "install.exe"), [common_cs, join(win_src, "Installer.cs")], icon_path);
CompileCSharp_(csc, join(OUT_DIR, "uninstall.exe"), [common_cs, join(win_src, "Uninstaller.cs")], icon_path);

const readme = [
  "sessionDae 使用说明",
  "==================",
  "",
  "一、安装（必选）",
  "  1. 解压本压缩包到任意目录（无需安装 Node.js，安装包已内置运行时）；",
  "  2. 双击 install.exe：自动安装到 %LOCALAPPDATA%\\Programs\\sessionDae，",
  "     创建桌面与开始菜单快捷方式（指向安装目录下的 sessionDae.exe），",
  "     把 CLI 目录加入当前用户 PATH（新开终端可直接运行 sessiondae / sedae），",
  "     并在本文件夹放一个 sessionDae.lnk 快捷方式，随后自动启动应用；",
  "  3. 以后从桌面 / 开始菜单的「sessionDae」或安装目录里的 sessionDae.exe 启动。",
  "     安装完成后可删除本压缩包解压出来的文件夹（快捷方式指向安装目录，不依赖它）。",
  "",
  "二、命令行 CLI",
  "  安装后新开一个命令行窗口即可直接运行：",
  "    sessiondae --version            查看版本",
  "    sessiondae                      交互式终端模式",
  "    sessiondae -p \"解释这个项目\"    单次无头模式",
  "    sessiondae --resume <id>        恢复指定会话",
  "    sedae                           同 sessiondae",
  "  （CLI 使用安装目录内 runtime\\node.exe，无需安装 Node.js）",
  "",
  "三、首次配置模型",
  "  首次启动后按页面提示配置模型网关：可手动填写 URL 和 API Key，或只读导入本机 Claude / Codex 配置；",
  "  配置保存在 ~/.sessiondae/.sedae-config.yaml。",
  "",
  "四、数据与卸载",
  "  - 数据目录：~/.sessionDae（会话记录、技能、日志等，卸载不会删除）；",
  "  - 卸载：运行安装目录下的 uninstall.exe（会结束正在运行的进程、删除桌面/开始菜单快捷方式、",
  "    从用户 PATH 移除 CLI 路径并删除安装目录；用户数据保留）。",
  "",
].join("\r\n");
writeFileSync(join(OUT_DIR, "使用说明.txt"), readme, "utf8");

if (existsSync(join(ROOT, "README.md"))) copyFileSync(join(ROOT, "README.md"), join(OUT_DIR, "README.md"));

// ---- 9. 打包 ZIP ----
let zip_written = false;
if (!ARGS.has("--no-zip")) {
  if (existsSync(ZIP_PATH)) rmSync(ZIP_PATH, { force: true });
  console.log(`[pack] 压缩 → ${relative(ROOT, ZIP_PATH)}`);
  const ps = spawnSync("powershell", [
    "-NoProfile", "-Command",
    `Compress-Archive -Path '${OUT_DIR}' -DestinationPath '${ZIP_PATH}' -CompressionLevel Optimal -Force`,
  ], { stdio: "inherit" });
  if (ps.status !== 0 || !existsSync(ZIP_PATH)) {
    console.error("[pack] 压缩失败（可用 --no-zip 只生成目录）");
    process.exit(1);
  }
  zip_written = true;
}

// ---- 10. 汇总 ----
const dir_size = DirSize_(OUT_DIR);
console.log("");
console.log("[pack] 完成");
console.log(`  目录: ${OUT_DIR}  (${FmtMB_(dir_size)})`);
if (zip_written) console.log(`  ZIP : ${ZIP_PATH}  (${FmtMB_(statSync(ZIP_PATH).size)})`);
console.log(`  运行时: Node ${process.version} (${NODE_EXE_NAME})`);
console.log("  用户机器无需安装 Node：解压后双击 install.exe 安装，之后用桌面快捷方式或 sessionDae.exe 启动。");
