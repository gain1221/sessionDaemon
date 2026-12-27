#!/usr/bin/env node
// sessionDae/desktop/launcher.mjs
//
// sessionDae 桌面外壳（轻量）：Node 启动器 + 系统 Edge 应用模式窗口（不打包浏览器内核）。
//
// 职责：
//   1. 单实例锁（~/.sessionDae/desktop-launcher.lock）：重复启动时复用已有实例直接再开窗口；
//   2. 选择端口（优先沿用上次端口，保持 origin 不变；被占用则选空闲端口）并拉起 `server/index.mjs`（本地模式：SESSIONDAE_AUTH_MODE=local，
//      SESSIONDAE_RELAY_DISABLED=1，SESSIONDAE_CLIENT_DIST=<client/dist>），日志落 logs/；
//   3. 等待 /api/health 就绪，读取 ~/.sessionDae/local-token；
//   4. 打开独立应用窗口：msedge --app=http://127.0.0.1:<port>/?local_token=<token>
//      （独立 --user-data-dir，无地址栏/标签栏，自动完成本机认证）；
//      Edge 缺失时回退系统默认浏览器；
//   5. 守护：服务异常退出 → 退避重启（1s/2s/4s/8s，最多连续 5 次快速失败，超限打开错误页）；
//      窗口关闭 → 结束服务进程并释放锁。
//
// 跨平台：Windows 优先（Edge/Chrome 应用模式）；macOS / Linux 使用等价的 Chromium 系浏览器
// --app 模式或 `open` / `xdg-open` 回退。
//
// 用法:
//   node desktop/launcher.mjs            # 正常启动
//   node desktop/launcher.mjs --dry-run  # 只打印计划（端口/服务/窗口命令），不实际启动
//   node desktop/launcher.mjs --no-window # 只启动并守护服务（不开窗口，测试/调试用）
//   node desktop/launcher.mjs --port 3000

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = (() => { try { return dirname(fileURLToPath(import.meta.url)); } catch { return dirname(process.execPath); } })();

// SEA（单文件 exe）模式下 __dirname 指向快照内；用环境变量或可执行文件所在目录定位项目根。
function ResolveRoot_() {
  if (process.env.SESSIONDAE_LAUNCHER_ROOT) return resolve(process.env.SESSIONDAE_LAUNCHER_ROOT);
  const exeName = (process.execPath.split(/[\\/]/).pop() || "").toLowerCase();
  const isSea = (() => { try { return process.isSea === true; } catch { return false; } })()
    || !/^(node|nodejs)(\.exe)?$/.test(exeName);
  if (isSea) {
    // 单文件 exe（Node SEA）：从 exe 所在目录向上查找包含 server/index.mjs 与 client/dist 的项目根。
    let dir = dirname(process.execPath);
    for (let i = 0; i < 6; i++) {
      if (existsSync(join(dir, "server", "index.mjs")) && existsSync(join(dir, "client", "dist", "index.html"))) return resolve(dir);
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return resolve(dirname(process.execPath));
  }
  return resolve(__dirname, "..");
}

const ROOT = ResolveRoot_();
// 分发包内置 Node 运行时路径（<项目根>/runtime/node.exe|node）。
function BundledNodePath_(root = ROOT, platform = process.platform) {
  return join(root, "runtime", platform === "win32" ? "node.exe" : "node");
}
/**
 * 运行服务端的 Node 可执行文件：
 *   - 正常用 node 运行时 → 当前 node（process.execPath）；
 *   - SEA 单文件模式（execPath 是 sessionDae.exe）→ 优先分发包内置 runtime/node，其次 SESSIONDAE_NODE_PATH，最后系统 node。
 */
function ResolveNodeBin_({ root = ROOT, platform = process.platform, exists = existsSync, env = process.env, exec_path = process.execPath } = {}) {
  const exeName = (exec_path.split(/[\\/]/).pop() || "").toLowerCase();
  if (/^(node|nodejs)(\.exe)?$/.test(exeName)) return exec_path;
  const bundled = BundledNodePath_(root, platform);
  if (exists(bundled)) return bundled;
  return env.SESSIONDAE_NODE_PATH || "node";
}
/** 把目录前置到 env 的 PATH（Windows 键名可能是 Path/PATH，保持原有大小写）。 */
function PrependPathEnv_(env, dir, platform = process.platform) {
  if (!env || !dir) return;
  const sep = platform === "win32" ? ";" : ":";
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  const cur = env[key] || "";
  env[key] = cur ? `${dir}${sep}${cur}` : dir;
}

// 把分发包的 cli 目录写入当前用户 PATH（HKCU\Environment\Path，保留注册表值类型/大小写与既有条目；
// 成功后广播 WM_SETTINGCHANGE 让新开的终端生效）。目录/注册表键通过环境变量传入，避免命令行转义问题。
const CLI_PATH_PS_ = [
  "$cli=$env:SD_CLI_DIR; $reg=$env:SD_REG_KEY;",
  "$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($reg,$true);",
  "if($null -eq $key){ [Console]::Error.WriteLine('missing registry key'); exit 2 }",
  "try {",
  "  $kind=[Microsoft.Win32.RegistryValueKind]::ExpandString; $raw='';",
  "  if($key.GetValueNames() -contains 'Path'){ $raw=[string]$key.GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $kind=$key.GetValueKind('Path') }",
  "  $parts=@($raw -split ';' | Where-Object { $_ });",
  "  if($parts -notcontains $cli){",
  "    $key.SetValue('Path', ((@($parts)+$cli) -join ';'), $kind);",
  "    Add-Type -Namespace SD -Name Native -MemberDefinition '[DllImport(\"user32.dll\", CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);';",
  "    $r=[UIntPtr]::Zero; [void][SD.Native]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 3000, [ref]$r);",
  "    Write-Output 'added'",
  "  } else { Write-Output 'exists' }",
  "} finally { $key.Close() }",
].join(" ");

/**
 * 分发包首次启动时把 <ROOT>/cli 加入当前用户 PATH（幂等；仅当存在内置 runtime/node 时启用，
 * 开发目录不修改 PATH）。失败静默，不阻塞应用启动。
 */
function EnsureCliOnUserPath_({ root = ROOT, platform = process.platform, exists = existsSync, env = process.env, run = spawnSync } = {}) {
  if (platform !== "win32") return { ok: false, skipped: "non-win32" };
  if (env.SESSIONDAE_NO_CLI_PATH === "1") return { ok: false, skipped: "disabled" };
  if (!exists(BundledNodePath_(root, platform))) return { ok: false, skipped: "not-packaged" };
  const cli_dir = join(root, "cli");
  if (!exists(cli_dir)) return { ok: false, skipped: "no-cli-dir" };
  const reg_key = env.SESSIONDAE_CLI_PATH_REG_KEY || "Environment";
  // 优先用绝对路径的 Windows PowerShell（PATH 被精简时也能找到）
  const ps_abs = env.SystemRoot ? join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "";
  const ps_exe = ps_abs && exists(ps_abs) ? ps_abs : "powershell.exe";
  try {
    const r = run(ps_exe, ["-NoProfile", "-NonInteractive", "-Command", CLI_PATH_PS_], {
      env: { ...env, SD_CLI_DIR: cli_dir, SD_REG_KEY: reg_key },
      windowsHide: true,
      encoding: "utf8",
      timeout: 15000,
    });
    return { ok: r?.status === 0, status: r?.status ?? -1, stdout: String(r?.stdout || "").trim(), skipped: null };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), skipped: null };
  }
}
const NODE_BIN = ResolveNodeBin_();
const ARGS = new Set(process.argv.slice(2));
const DRY_RUN = ARGS.has("--dry-run");
const NO_WINDOW = ARGS.has("--no-window");
const argValue = (flag) => { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : undefined; };

export function FindFreePort_(host = "127.0.0.1") {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, host, () => { const p = srv.address().port; srv.close(() => resolvePort(p)); });
  });
}

/** 端口是否空闲（尝试在回环地址上监听一次，随即关闭）。 */
export function IsPortFree_(port, host = "127.0.0.1") {
  return new Promise((resolveFree) => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return resolveFree(false);
    const srv = createServer();
    srv.once("error", () => resolveFree(false));
    srv.listen(port, host, () => { srv.close(() => resolveFree(true)); });
  });
}

/** 读取上次保存的端口（0 = 没有记录或已损坏）。 */
export function ReadSavedPort_(file) {
  try {
    const n = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0;
  } catch { return 0; }
}

/**
 * 选择服务端口：优先沿用上次的端口（保持 http://127.0.0.1:<port> 这个 origin 不变，
 * 浏览器 localStorage 里的配对令牌 / 偏好才能跨重启保留）；端口被占用或没有记录时再找随机空闲端口。
 */
export async function PickPort_(preferred = 0, host = "127.0.0.1") {
  if (Number.isInteger(preferred) && preferred > 0 && preferred < 65536 && await IsPortFree_(preferred, host)) return preferred;
  return FindFreePort_(host);
}

/** 本机是否已安装 WSL 发行版（Windows；wsl.exe -l -q 有输出）。用于默认开启智能伙伴的工作项 WSL 沙箱。 */
export function HasWslDistro_({ platform = process.platform, spawnSync_ = spawnSync } = {}) {
  if (platform !== "win32") return false;
  try {
    const r = spawnSync_("wsl.exe", ["-l", "-q"], { encoding: "utf8", timeout: 5000, windowsHide: true });
    if (r.error || r.status !== 0) return false;
    const text = String(r.stdout || "").replace(/\0/g, "");
    return text.split(/\r?\n/).some((l) => l.trim() !== "");
  } catch { return false; }
}


/** 计算从 127.0.0.1 的端口构建的应用 URL（带本地 token 一次性交换参数）。 */
export function BuildAppUrl_(port, localToken) {
  const base = `http://127.0.0.1:${port}/`;
  return localToken ? `${base}?local_token=${encodeURIComponent(localToken)}` : base;
}

/** 查找系统浏览器可执行文件。返回 { kind: "edge"|"chrome"|"chromium"|null, path } */
export function FindBrowser_({ platform = process.platform, env = process.env, exists = existsSync, spawnSync_ = spawnSync } = {}) {
  const fromEnv = env.SESSIONDAE_DESKTOP_BROWSER;
  if (fromEnv && exists(fromEnv)) return { kind: "custom", path: fromEnv };
  if (platform === "win32") {
    const base = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const base64 = env.ProgramFiles || "C:\\Program Files";
    const local = env.LOCALAPPDATA || "";
    const candidates = [
      join(base, "Microsoft/Edge/Application/msedge.exe"),
      join(base64, "Microsoft/Edge/Application/msedge.exe"),
      join(local, "Microsoft/Edge/Application/msedge.exe"),
      join(base64, "Google/Chrome/Application/chrome.exe"),
      join(base, "Google/Chrome/Application/chrome.exe"),
      join(local, "Google/Chrome/Application/chrome.exe"),
    ];
    for (const c of candidates) if (c && exists(c)) return { kind: c.includes("msedge") ? "edge" : "chrome", path: c };
    // where msedge / where chrome
    for (const name of ["msedge", "chrome"]) {
      try {
        const r = spawnSync_("where", [name], { encoding: "utf8" });
        if (r.status === 0 && r.stdout) {
          const line = r.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
          if (line && exists(line)) return { kind: name === "msedge" ? "edge" : "chrome", path: line };
        }
      } catch { /* ignore */ }
    }
    return { kind: null, path: null };
  }
  if (platform === "darwin") {
    const candidates = [
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ];
    for (const c of candidates) if (exists(c)) return { kind: "chromium", path: c };
    return { kind: null, path: null };
  }
  // linux
  for (const bin of ["microsoft-edge", "microsoft-edge-stable", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try {
      const r = spawnSync_("which", [bin], { encoding: "utf8" });
      const p = r.status === 0 ? String(r.stdout || "").trim() : "";
      if (p && exists(p)) return { kind: "chromium", path: p };
    } catch { /* ignore */ }
  }
  return { kind: null, path: null };
}

/** 构建应用窗口启动参数（Edge/Chrome --app 模式，独立 user-data-dir 保证独立进程与单实例聚焦）。 */
export function BuildWindowArgs_(browser, url, profileDir, { platform = process.platform } = {}) {
  if (!browser?.path) {
    // 回退：默认浏览器打开
    if (platform === "win32") return { cmd: "cmd.exe", args: ["/c", "start", "", url] };
    if (platform === "darwin") return { cmd: "open", args: [url] };
    return { cmd: "xdg-open", args: [url] };
  }
  return {
    cmd: browser.path,
    args: [
      `--app=${url}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=1280,860",
      "--no-first-run",
      "--disable-features=msEdgeStartupBoost",
      "--no-default-browser-check",
    ],
  };
}

export function BackoffDelay_(attempt) {
  return [1000, 2000, 4000, 8000][Math.min(Math.max(attempt, 0), 3)];
}

function AppendLog_(file, text) {
  try { appendFileSync(file, text, "utf8"); } catch { /* ignore */ }
}

function IsPidAlive_(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === "EPERM"; }
}

function KillTree_(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); return; } catch { /* fallthrough */ }
  }
  try { process.kill(pid, "SIGTERM"); } catch { /* ignore */ }
}

async function WaitForReady_(port, child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function ReadLocalToken_(dataDir) {
  try { return readFileSync(join(dataDir, "local-token"), "utf8").trim(); } catch { return ""; }
}

function OpenErrorPage_(browser, message, logPath) {
  const errFile = join(ROOT, "desktop", "error.html");
  const url = `file:///${errFile.replace(/\\/g, "/")}?msg=${encodeURIComponent(message)}&log=${encodeURIComponent(logPath)}`;
  const win = BuildWindowArgs_(browser.kind ? browser : { path: null }, url, join(homedir(), ".sessionDae", "app-profile-error"));
  try { spawn(win.cmd, win.args, { stdio: "ignore", detached: true }).unref(); } catch { /* ignore */ }
}

export async function Main_() {
  const HOME = homedir();
  const dataDir = process.env.SESSIONDAE_WEB_DATA_DIR || join(HOME, ".sessionDae");
  const logsDir = join(ROOT, "logs");
  const serverEntry = join(ROOT, "server", "index.mjs");
  const distDir = join(ROOT, "client", "dist");
  const profileDir = join(dataDir, "app-profile");
  const lockFile = join(dataDir, "desktop-launcher.lock");
  const portFile = join(dataDir, "desktop-port");
  const outLog = join(logsDir, "server.out.log");
  const errLog = join(logsDir, "server.err.log");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });

  if (!existsSync(serverEntry)) { console.error(`[desktop] 找不到服务端入口: ${serverEntry}`); process.exit(1); }
  if (!existsSync(join(distDir, "index.html"))) { console.error(`[desktop] 前端产物缺失（${distDir}）。请先运行 node scripts/build.mjs`); process.exit(1); }

  const browser = NO_WINDOW ? { kind: null, path: null } : FindBrowser_();

  // ---- 单实例 ----
  let prevPort = ReadSavedPort_(portFile);
  if (existsSync(lockFile)) {
    try {
      const lock = JSON.parse(readFileSync(lockFile, "utf8"));
      if (lock.pid !== process.pid && IsPidAlive_(lock.pid) && lock.port) {
        console.log(`[desktop] 已在运行（pid ${lock.pid}, 端口 ${lock.port}）— 复用已有实例并打开窗口`);
        if (!DRY_RUN && !NO_WINDOW) {
          const win = BuildWindowArgs_(browser, BuildAppUrl_(lock.port, ReadLocalToken_(dataDir)), profileDir);
          try { spawn(win.cmd, win.args, { stdio: "ignore", detached: true }).unref(); } catch { /* ignore */ }
        }
        return;
      }
      // 残留锁（上次异常退出）：沿用其中的端口
      if (Number.isInteger(lock?.port) && lock.port > 0) prevPort = lock.port;
    } catch { /* stale/broken lock → take over below */ }
  }

  const explicitPort = Number(argValue("--port")) || (process.env.PORT ? Number(process.env.PORT) : 0);
  const port = explicitPort > 0 ? explicitPort : await PickPort_(prevPort);
  const serverEnv = {
    ...process.env,
    PORT: String(port),
    SESSIONDAE_AUTH_MODE: "local",
    SESSIONDAE_RELAY_DISABLED: "1",
    SESSIONDAE_LOCAL_OPEN: "1",
    SESSIONDAE_CLIENT_DIST: distDir,
    SESSIONDAE_WEB_DATA_DIR: dataDir,
    // 反馈附加的 Server Logs 读取 <log_dir>/{sessionDae,server}.{out,err}.log；桌面外壳日志写在 <ROOT>/logs
    SESSIONDAE_LOG_DIR: logsDir,
    // 开发桥接 CLI 默认实时模式（真实调用配置的模型网关）；已设 SESSIONDAE_CLI_PATH 时无影响。
    MOCK_CLI_LIVE: process.env.MOCK_CLI_LIVE ?? "1",
    // 本机装有 WSL 发行版时，智能伙伴的工作项会话默认走 WSL 的 Linux 沙箱（sandbox: wsl）；
    // 显式设置 SESSIONDAE_WSL_WORK_ITEMS=0/1 始终优先。
    ...(process.env.SESSIONDAE_WSL_WORK_ITEMS == null && HasWslDistro_() ? { SESSIONDAE_WSL_WORK_ITEMS: "1" } : {}),
  };
  // 把运行服务端所用的 Node 目录前置到 PATH：CLI 包装脚本 / 无头子进程 / 任何 `node` 调用都优先用内置运行时。
  if (/[\\/]/.test(NODE_BIN)) PrependPathEnv_(serverEnv, dirname(NODE_BIN));

  if (DRY_RUN) {
    const win = BuildWindowArgs_(browser, BuildAppUrl_(port, "<local-token>"), profileDir);
    console.log(JSON.stringify({
      mode: "dry-run",
      root: ROOT,
      dataDir,
      port,
      server: { cmd: NODE_BIN, args: [serverEntry], cwd: ROOT, env: { PORT: String(port), SESSIONDAE_AUTH_MODE: "local", SESSIONDAE_RELAY_DISABLED: "1", SESSIONDAE_CLIENT_DIST: distDir } },
      browser: browser.kind ? browser : { kind: null, path: null, fallback: "default-browser" },
      window: win,
      logs: { out: outLog, err: errLog },
    }, null, 2));
    return;
  }

  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, port, started_at: Date.now() }), "utf8");
  try { writeFileSync(portFile, String(port), "utf8"); } catch { /* 端口记录失败不影响启动 */ }
  const cleanupLock = () => { try { if (existsSync(lockFile)) { const l = JSON.parse(readFileSync(lockFile, "utf8")); if (l.pid === process.pid) rmSync(lockFile, { force: true }); } } catch { /* ignore */ } };
  process.on("exit", cleanupLock);

  let serverChild = null;
  let browserChild = null;
  let shuttingDown = false;
  let rapidCrashes = 0;
  let restartTimer = null;
  let lastStartAt = 0;

  function Shutdown_(code = 0) {
    shuttingDown = true;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    try { if (serverChild?.pid) KillTree_(serverChild.pid); } catch { /* ignore */ }
    setTimeout(() => process.exit(code), 250);
  }
  process.on("SIGINT", () => Shutdown_(0));
  process.on("SIGTERM", () => Shutdown_(0));

  function StartServer_() {
    lastStartAt = Date.now();
    // 大日志简单轮转（> 5MB 截断）
    try { if (existsSync(outLog) && statSync(outLog).size > 5 * 1024 * 1024) writeFileSync(outLog, ""); } catch { /* ignore */ }
    serverChild = spawn(NODE_BIN, [serverEntry], { cwd: ROOT, env: serverEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    serverChild.stdout.on("data", (d) => AppendLog_(outLog, String(d)));
    serverChild.stderr.on("data", (d) => AppendLog_(errLog, String(d)));
    serverChild.on("exit", (code, signal) => {
      if (shuttingDown) return;
      const uptime = Date.now() - lastStartAt;
      AppendLog_(errLog, `\n[desktop] server exited code=${code} signal=${signal || ""} uptime=${uptime}ms\n`);
      if (uptime > 15_000) rapidCrashes = 0;
      rapidCrashes += 1;
      if (rapidCrashes > 5) {
        console.error("[desktop] 服务连续启动失败，停止重试；打开错误页（日志见 logs/server.err.log）");
        OpenErrorPage_(browser, `服务连续启动失败（${rapidCrashes} 次）。请查看日志：${errLog}`, errLog);
        Shutdown_(1);
        return;
      }
      const delay = BackoffDelay_(rapidCrashes - 1);
      console.warn(`[desktop] 服务异常退出，${delay}ms 后重启（第 ${rapidCrashes} 次）`);
      restartTimer = setTimeout(() => {
        if (shuttingDown) return;
        StartServer_();
      }, delay);
    });
  }

  StartServer_();
  const ready = await WaitForReady_(port, serverChild);
  if (!ready) {
    console.error(`[desktop] 服务启动超时（30s）。日志: ${errLog}`);
    OpenErrorPage_(browser, "服务启动超时。请检查项目目录下 config.json 配置与日志。", errLog);
    Shutdown_(1);
    return;
  }
  console.log(`[desktop] 服务就绪: http://127.0.0.1:${port}`);

  // 分发包：把 <ROOT>/cli 加入当前用户 PATH（新开的终端可直接用 sessiondae / sedae）；失败静默不阻塞。
  try {
    const cli_path_res = EnsureCliOnUserPath_();
    if (cli_path_res.ok && cli_path_res.stdout === "added") {
      console.log("[desktop] 已将 CLI 目录加入用户 PATH（新开的终端可用 sessiondae / sedae）");
    }
  } catch { /* ignore */ }

  if (NO_WINDOW) {
    console.log("[desktop] --no-window：仅守护服务，Ctrl+C 结束");
    await new Promise(() => {});
    return;
  }

  const token = ReadLocalToken_(dataDir);
  const url = BuildAppUrl_(port, token);
  const win = BuildWindowArgs_(browser, url, profileDir);
  try {
    browserChild = spawn(win.cmd, win.args, { stdio: "ignore", windowsHide: false });
  } catch (err) {
    console.error(`[desktop] 打开窗口失败: ${err.message}`);
    Shutdown_(1);
    return;
  }
  browserChild.on("error", (err) => { console.error(`[desktop] 浏览器进程错误: ${err.message}`); });
  if (browser.path && browser.kind !== null) {
    browserChild.on("exit", () => {
      if (shuttingDown) return;
      console.log("[desktop] 应用窗口已关闭，停止服务");
      Shutdown_(0);
    });
  } else {
    // 回退模式（系统默认浏览器）：启动命令立即返回，不以此判定窗口关闭；服务保持运行直到退出信号。
    console.log("[desktop] 已用系统默认浏览器打开（回退模式，服务保持运行，Ctrl+C 或结束进程退出）");
    await new Promise(() => {});
  }
}

export const _Internal = { BuildAppUrl_, BuildWindowArgs_, FindBrowser_, BackoffDelay_, IsPidAlive_, IsPortFree_, PickPort_, ReadSavedPort_, HasWslDistro_, ResolveNodeBin_, BundledNodePath_, PrependPathEnv_, EnsureCliOnUserPath_, CLI_PATH_PS_ };

const is_entry = (() => {
  try { return process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (is_entry) {
  Main_().catch((err) => { console.error("[desktop] fatal:", err?.message || err); process.exit(1); });
}
