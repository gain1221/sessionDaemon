// sessionDae/tools/mock-cli/launcher.test.mjs
// 桌面启动器（desktop/launcher.mjs）：纯函数单测 + --no-window 生命周期冒烟。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import {
  BuildAppUrl_, BuildWindowArgs_, BackoffDelay_, IsPortFree_, PickPort_, ReadSavedPort_, _Internal,
} from "../../desktop/launcher.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");

test("BuildAppUrl_：本地 token 经 query 传递并正确编码", () => {
  assert.equal(BuildAppUrl_(3000, ""), "http://127.0.0.1:3000/");
  assert.equal(BuildAppUrl_(3000, "abc-_123"), "http://127.0.0.1:3000/?local_token=abc-_123");
  assert.equal(BuildAppUrl_(4000, "a b&c"), "http://127.0.0.1:4000/?local_token=a%20b%26c");
});

test("BuildWindowArgs_：Edge/Chrome 使用 --app 与独立 user-data-dir；缺浏览器回退默认浏览器", () => {
  const edge = { kind: "edge", path: "C:/Edge/msedge.exe" };
  const w = BuildWindowArgs_(edge, "http://127.0.0.1:3000/?local_token=t", "C:/data/app-profile");
  assert.equal(w.cmd, edge.path);
  assert.ok(w.args.includes("--app=http://127.0.0.1:3000/?local_token=t"));
  assert.ok(w.args.includes("--user-data-dir=C:/data/app-profile"));
  assert.ok(w.args.includes("--window-size=1280,860"));
  const fallbackWin = BuildWindowArgs_({ kind: null, path: null }, "http://x/", "p", { platform: "win32" });
  assert.equal(fallbackWin.cmd, "cmd.exe");
  assert.deepEqual(fallbackWin.args.slice(0, 3), ["/c", "start", ""]);
  const fallbackMac = BuildWindowArgs_({ kind: null, path: null }, "http://x/", "p", { platform: "darwin" });
  assert.equal(fallbackMac.cmd, "open");
  const fallbackLinux = BuildWindowArgs_({ kind: null, path: null }, "http://x/", "p", { platform: "linux" });
  assert.equal(fallbackLinux.cmd, "xdg-open");
});

test("BackoffDelay_：1s → 2s → 4s → 8s 封顶", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 10].map((n) => BackoffDelay_(n)), [1000, 2000, 4000, 8000, 8000, 8000]);
});

test("FindBrowser_：按平台候选路径探测（注入 exists）", () => {
  const edgePath = join("C:\\PF86", "Microsoft/Edge/Application/msedge.exe");
  const b = _Internal.FindBrowser_({
    platform: "win32",
    env: { "ProgramFiles(x86)": "C:\\PF86", ProgramFiles: "C:\\PF", LOCALAPPDATA: "C:\\L" },
    exists: (p) => p === edgePath,
    spawnSync_: () => ({ status: 1, stdout: "" }),
  });
  assert.equal(b.kind, "edge");
  assert.equal(b.path, edgePath);
  const none = _Internal.FindBrowser_({ platform: "linux", env: {}, exists: () => false, spawnSync_: () => ({ status: 1, stdout: "" }) });
  assert.equal(none.kind, null);
});

test("IsPidAlive_：当前进程存活，非法 pid 为 false", () => {
  assert.equal(_Internal.IsPidAlive_(process.pid), true);
  assert.equal(_Internal.IsPidAlive_(0), false);
  assert.equal(_Internal.IsPidAlive_(-1), false);
});

test("ResolveNodeBin_：分发包优先内置 runtime/node，其次 SESSIONDAE_NODE_PATH，最后 node", () => {
  const R = _Internal.ResolveNodeBin_;
  // 普通 node 运行时 → 使用当前 node
  assert.equal(R({ exec_path: "C:/nvm/node.exe", exists: () => false, env: {} }), "C:/nvm/node.exe");
  // SEA 模式（exec_path 为 sessionDae.exe）：存在内置 runtime → 用内置
  const bundled = join("C:/pkg", "runtime", "node.exe");
  assert.equal(
    R({ root: "C:/pkg", platform: "win32", exec_path: "C:/pkg/sessionDae.exe", exists: (p) => p === bundled, env: {} }),
    bundled,
  );
  // 无内置 → SESSIONDAE_NODE_PATH → 最后回退 PATH 上的 node
  assert.equal(
    R({ root: "C:/pkg", platform: "win32", exec_path: "C:/pkg/sessionDae.exe", exists: () => false, env: { SESSIONDAE_NODE_PATH: "D:/node/node.exe" } }),
    "D:/node/node.exe",
  );
  assert.equal(
    R({ root: "C:/pkg", platform: "win32", exec_path: "C:/pkg/sessionDae.exe", exists: () => false, env: {} }),
    "node",
  );
});

test("PrependPathEnv_：保留原有 Path/PATH 大小写并前置目录", () => {
  const env = { Path: "C:\\Windows" };
  _Internal.PrependPathEnv_(env, "C:\\pkg\\runtime", "win32");
  assert.equal(env.Path, "C:\\pkg\\runtime;C:\\Windows");
  assert.equal(env.PATH, undefined);
  const empty = {};
  _Internal.PrependPathEnv_(empty, "/opt/sd/runtime", "linux");
  assert.equal(empty.PATH, "/opt/sd/runtime");
});

test("EnsureCliOnUserPath_：仅分发包启用、可禁用、调用 PowerShell 时传入 cli 目录与注册表键", () => {
  const E = _Internal.EnsureCliOnUserPath_;
  // 非 Windows / 禁用 / 开发目录（无内置 runtime）→ 跳过，不执行命令
  let called = 0;
  const run = () => { called++; return { status: 0, stdout: "added\n" }; };
  assert.equal(E({ platform: "linux", exists: () => true, env: {}, run }).skipped, "non-win32");
  assert.equal(E({ platform: "win32", root: "C:/pkg", exists: () => true, env: { SESSIONDAE_NO_CLI_PATH: "1" }, run }).skipped, "disabled");
  assert.equal(E({ platform: "win32", root: "C:/pkg", exists: (p) => !String(p).includes("runtime"), env: {}, run }).skipped, "not-packaged");
  assert.equal(called, 0, "跳过场景不应调用外部命令");

  // 分发包：调用 powershell 并传入 cli 目录/注册表键；默认注册表键为 Environment
  const calls = [];
  const run_ok = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 0, stdout: "added\n" }; };
  const res = E({ platform: "win32", root: "C:/pkg", exists: () => true, env: {}, run: run_ok });
  assert.equal(res.ok, true);
  assert.equal(res.stdout, "added");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "powershell.exe");
  assert.ok(calls[0].args.includes("-Command"));
  assert.equal(calls[0].opts.env.SD_CLI_DIR, join("C:/pkg", "cli"));
  assert.equal(calls[0].opts.env.SD_REG_KEY, "Environment");

  // 自定义注册表键（测试用）与失败透传
  const calls2 = [];
  const res2 = E({
    platform: "win32", root: "C:/pkg", exists: () => true,
    env: { SESSIONDAE_CLI_PATH_REG_KEY: "Software\\Test\\Environment" },
    run: (cmd, args, opts) => { calls2.push(opts); return { status: 1, stdout: "" }; },
  });
  assert.equal(res2.ok, false);
  assert.equal(calls2[0].env.SD_REG_KEY, "Software\\Test\\Environment");
});

test("launcher --no-window 生命周期：拉起服务 → 健康就绪 → 写锁 → 结束清理", { timeout: 60_000 }, async () => {
  if (!existsSync(join(ROOT, "client/dist/index.html"))) {
    console.log("[launcher.test] 跳过：client/dist 未构建（先执行 node scripts/build.mjs）");
    return;
  }
  const home = mkdtempSync(join(tmpdir(), "fc-launcher-"));
  const dataDir = join(home, ".sessionDae");
  // 无配置也能启动（配置缺失不阻塞服务启动）
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const env = {
    ...process.env,
    HOME: home, USERPROFILE: home,
    PORT: String(port),
    SESSIONDAE_WEB_DATA_DIR: dataDir,
    SESSIONDAE_CONFIG: join(home, "config.json"),
    SESSIONDAE_CLI_PATH: resolve(ROOT, "tools/mock-cli/mock-cli.cmd"),
    SESSIONDAE_AUTOUPDATE: "0",
  };
  for (const k of Object.keys(env)) if (/^ANTHROPIC_/.test(k)) delete env[k];
  const child = spawn(process.execPath, [resolve(ROOT, "desktop/launcher.mjs"), "--no-window", "--port", String(port)], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  try {
    let healthy = false;
    for (let i = 0; i < 150; i++) {
      if (child.exitCode !== null) break;
      try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) { healthy = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(healthy, true, "launcher --no-window 应拉起健康服务；输出: " + out.slice(-800));
    for (let i = 0; i < 30 && !out.includes("服务就绪"); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(out.includes("服务就绪"), "应打印就绪日志；输出: " + out.slice(-400));
    const lockFile = join(dataDir, "desktop-launcher.lock");
    for (let i = 0; i < 30 && !existsSync(lockFile); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(existsSync(lockFile), true, "应写入单实例锁");
    const lock = JSON.parse(readFileSync(lockFile, "utf8"));
    assert.equal(lock.port, port);
    assert.equal(lock.pid, child.pid);
  } finally {
    try { child.kill(); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 900));
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test("ReadSavedPort_：读取上次桌面端口，缺失/非法返回 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-port-"));
  try {
    const f = join(dir, "desktop-port");
    assert.equal(ReadSavedPort_(f), 0);
    writeFileSync(f, "43210\n", "utf8");
    assert.equal(ReadSavedPort_(f), 43210);
    writeFileSync(f, "not-a-port", "utf8");
    assert.equal(ReadSavedPort_(f), 0);
    writeFileSync(f, "70000", "utf8");
    assert.equal(ReadSavedPort_(f), 0);
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
});

test("PickPort_：优先沿用空闲的旧端口；被占用或非法时换随机空闲端口", async () => {
  const free = await new Promise((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
  assert.equal(await PickPort_(free), free);
  assert.equal(await IsPortFree_(free), true);
  const occupied = net.createServer();
  await new Promise((res) => occupied.listen(0, "127.0.0.1", res));
  const busy = occupied.address().port;
  try {
    assert.equal(await IsPortFree_(busy), false);
    const picked = await PickPort_(busy);
    assert.notEqual(picked, busy);
    assert.equal(await IsPortFree_(picked), true);
  } finally { await new Promise((res) => occupied.close(res)); }
  const any = await PickPort_(0);
  assert.ok(Number.isInteger(any) && any > 0 && any < 65536);
});

test("HasWslDistro_：非 Windows 为 false；wsl -l -q 有输出为 true；失败/空输出为 false", () => {
  const { HasWslDistro_ } = _Internal;
  assert.equal(HasWslDistro_({ platform: "linux" }), false);
  assert.equal(HasWslDistro_({ platform: "win32", spawnSync_: () => ({ status: 0, stdout: "U\0b\0u\0n\0t\0u\0\r\0\n\0" }) }), true);
  assert.equal(HasWslDistro_({ platform: "win32", spawnSync_: () => ({ status: 1, stdout: "" }) }), false);
  assert.equal(HasWslDistro_({ platform: "win32", spawnSync_: () => ({ status: 0, stdout: "\0\r\0\n\0" }) }), false);
  assert.equal(HasWslDistro_({ platform: "win32", spawnSync_: () => ({ error: new Error("ENOENT"), status: null }) }), false);
});
