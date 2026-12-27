// web/server/services/data-dir-lock.mjs
//
// 一个数据目录只对应一个实例（目标架构 5.8 规则 1）。两个实例共用 ~/.sessionDae
// 时 machine-id 相同，relay 不知道该把请求转给哪一个；而且第二个实例启动时会把
// 第一个实例的活跃会话全部标记为 stopped。所以启动时在数据目录写锁文件，发现
// 存活的实例就拒绝启动。
//
// 锁文件 instance.lock 记录 {pid, host, ts}。判定持有者是否存活：
//   1. pid 是否存在（process.kill(pid, 0)）；不存在 = 残留锁。
//   2. pid 存在时，它的启动时间是不是早于锁的写入时间。崩溃留下的锁，pid 迟早会被
//      别的进程复用；复用它的进程一定在写锁之后启动，据此判为残留，不看命令行。
//   3. 启动时间读不到时看命令行是不是 sessionDae 服务端；命令行也读不到（Windows
//      上系统进程的 CommandLine 为空），或读到的不是服务端（用相对路径
//      `node index.mjs` 启动的实例）：按数据目录里的 server-port 问一次本机实例的身份，
//      /api/instance 报出的 machine-id 与本数据目录一致才算存活。都证实不了时：锁是
//      刚写的（实例可能还在启动）就拒绝，放久了的视为残留。
// 都无法证实时宁可拒绝启动，也不并发出两个实例；日志里给出关闭开关
// SESSIONDAE_DATA_DIR_LOCK=0。
//
// 接管残留锁（读持有者 → 删除 → 重新加锁）不是原子操作：两个进程同时接管时，后一个
// 可能删掉前一个刚写的新锁。所以删除之前必须先独占创建 instance.lock.takeover
// 标记，只有拿到标记的进程才允许删锁，并且只删自己读过的那一个文件（比对 inode）。
//
// 锁文件写不出来（数据目录只读等）只告警：锁是保护措施，不能让本来能跑的实例起不来。
//
// 「数据目录」在代码里有两种指法：身份文件（machine-id / local-token 等）在身份目录
// （SESSIONDAE_WEB_HOME_DIR 或 ~/.sessionDae），会话存储在 config.data_dir
// （SESSIONDAE_WEB_DATA_DIR 或 ~/.sessionDae）。两者通常相同；只设其一时第二个实例会
// 共用另一半。所以实例启动时两处都加锁（相同时只有一把），AcquireInstanceLocks_ /
// ReleaseInstanceLocks_ 是启动和关停用的入口。

import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";

import { HappyDir_ } from "./machine-identity.mjs";
import { ReadServerPortFile_ } from "./server-port-file.mjs";

export const DATA_DIR_LOCK_NAME = "instance.lock";
const TAKEOVER_MARKER_NAME = `${DATA_DIR_LOCK_NAME}.takeover`;

// 内容残缺的锁文件按修改时间判新旧：刚创建还没写完的不抢，放久了的视为残留。
const CORRUPT_LOCK_FRESH_MS = 60_000;
// 命令行读不到时：锁的写入时间距今不足这么久，持有者可能是还在启动的实例。
const UNVERIFIED_FRESH_MS = 60_000;
// 接管标记的持有者进程在创建和删除标记之间卡住这么久，视为标记残留。
const TAKEOVER_MARKER_STALE_MS = 30_000;
const TAKEOVER_ATTEMPTS = 6;
const TAKEOVER_RETRY_MS = 25;
const PROBE_TIMEOUT_MS = 2000;
// `ps -o etime=` 只精确到秒：启动时间比锁的写入时间晚出这么多以上，才算 pid 被复用。
const START_TIME_SLACK_MS = 2000;

const OWNER_ONLY_MODE = 0o600;

const SERVER_COMMAND_RE = /[\\/]+web[\\/]+server[\\/]+index\.mjs(?:\s|$)/;

export function DataDirLockPath_(home_dir) {
  return join(HappyDir_(home_dir), DATA_DIR_LOCK_NAME);
}

function DefaultIsAlive_(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM：进程存在但不属于当前系统用户。
    return err?.code === "EPERM";
  }
}

/** `ps -o etime=` 的输出（[[dd-]hh:]mm:ss）换算成毫秒；格式不认识返回 null。 */
function ParseElapsedMs_(token) {
  const m = /^((?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(token);
  if (!m) return null;
  return (((Number(m[2]) || 0) * 24 + (Number(m[3]) || 0)) * 60 + Number(m[4])) * 60_000 + Number(m[5]) * 1000;
}

/**
 * 读进程的命令行、启动时间（epoch 毫秒）和是否已是僵尸。任何一项读不到就是 null / false，
 * 全部读不到返回 null。僵尸 = 已退出但父进程还没回收：pid 仍然存在，但进程已经死了。
 * 启动时间用来识别 pid 复用：在锁写入之后才启动的进程不可能是写锁的那个实例。
 */
export function DefaultInspectProcess_(pid, now_ms = Date.now) {
  if (process.platform === "win32") {
    const query = spawnSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}'; if ($p) { @{ c = $p.CommandLine; s = $(if ($p.CreationDate) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } else { $null }) } | ConvertTo-Json -Compress }`,
    ], { encoding: "utf8", timeout: 15000 });
    if (query.status !== 0 || typeof query.stdout !== "string" || query.stdout.trim() === "") return null;
    try {
      const parsed = JSON.parse(query.stdout);
      return {
        command: typeof parsed?.c === "string" && parsed.c !== "" ? parsed.c : null,
        start_ms: Number.isFinite(parsed?.s) ? parsed.s : null,
        zombie: false,
      };
    } catch {
      return { command: null, start_ms: null, zombie: false };
    }
  }
  let command = null;
  if (process.platform === "linux") {
    try {
      const raw = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (raw.length > 0) command = raw.split("\0").join(" ");
    } catch { /* 没有 /proc 时退到 ps */ }
  }
  const ps = spawnSync("ps", ["-o", "etime=,stat=,command=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
  if (ps.status !== 0 || typeof ps.stdout !== "string" || ps.stdout.trim() === "") {
    return command === null ? null : { command, start_ms: null, zombie: false };
  }
  const [elapsed_token, state] = ps.stdout.trim().split(/\s+/);
  const elapsed_ms = ParseElapsedMs_(elapsed_token);
  return {
    command: command ?? ps.stdout.trim().replace(/^\S+\s+\S+\s+/, ""),
    start_ms: elapsed_ms === null ? null : now_ms() - elapsed_ms,
    zombie: /^Z/.test(state ?? ""),
  };
}

/**
 * 问本数据目录记录的实际端口上是不是本数据目录的实例。
 * @returns {Promise<"self"|"other"|"none">} 没有端口记录 / 连不上 = none
 */
export async function DefaultProbeInstance_({ home_dir, fetch_impl = globalThis.fetch }) {
  const recorded = ReadServerPortFile_(home_dir);
  if (!recorded) return "none";
  try {
    const resp = await fetch_impl(`http://127.0.0.1:${recorded.port}/api/instance`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const body = await resp.json();
    const prefix = typeof body?.machine_id_prefix === "string" ? body.machine_id_prefix : "";
    return prefix && recorded.machine_id.startsWith(prefix) ? "self" : "other";
  } catch {
    return "none";
  }
}

function InodeOf_(path) {
  try {
    return statSync(path).ino;
  } catch {
    return null;
  }
}

function ReadHolder_(path, now_ms) {
  const ino = InodeOf_(path);
  if (ino === null) return null; // 锁刚被释放，调用方重试即可
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
    let age_ms = Infinity;
    try { age_ms = now_ms() - statSync(path).mtimeMs; } catch { /* 读不到修改时间就当作新建 */ }
    return { malformed: true, fresh: age_ms < CORRUPT_LOCK_FRESH_MS, ino };
  }
  return {
    malformed: false,
    pid: parsed.pid,
    host: typeof parsed.host === "string" ? parsed.host : null,
    ts: Number.isFinite(parsed.ts) ? parsed.ts : null,
    ino,
  };
}

function IsServerProcess_(command) {
  return typeof command === "string" && SERVER_COMMAND_RE.test(command);
}

/** pid 存在时的判定：live = 存活的实例；unknown = 无法证实；stale = 残留锁。 */
async function JudgeLiveHolder_({ holder, command, start_ms, zombie, now_ms, probe }) {
  if (zombie) return "stale";
  // 命令行就是服务端：以它为准。锁的写入时间是墙钟、启动时间是按经过时间倒推的，
  // 墙钟向前跳（休眠唤醒、NTP 步进）会让存活的实例看起来像被复用的 pid，不能据此接管。
  if (IsServerProcess_(command)) return "live";
  // 写锁的进程一定早于锁的写入时间启动；比它晚启动 = pid 已被别的进程复用。
  if (holder.ts !== null && start_ms !== null && start_ms > holder.ts + START_TIME_SLACK_MS) return "stale";
  const probed = await probe();
  if (probed === "self") return "live";
  if (command === null) {
    // 命令行读不到（Windows 上系统进程的 CommandLine 为空）。启动时间对得上就是写锁的
    // 那个进程；否则刚写的锁可能对应还在启动的实例，不放行，放久了的视为残留。
    if (start_ms !== null) return "live";
    return holder.ts !== null && now_ms() - holder.ts < UNVERIFIED_FRESH_MS ? "unknown" : "stale";
  }
  // 启动时间对得上、命令行却不像服务端：用相对路径 `node index.mjs` 启动的实例。
  if (start_ms !== null) return "live";
  return "stale";
}

function WriteLock_(path, pid, host, now_ms) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fd = openSync(path, "wx", OWNER_ONLY_MODE);
  try {
    writeSync(fd, JSON.stringify({ pid, host, ts: now_ms() }));
  } finally {
    closeSync(fd);
  }
}

/** 独占创建接管标记。@returns {boolean} true = 由本进程接管 */
function EnterTakeover_(marker_path, now_ms) {
  const dir = dirname(marker_path);
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* 写不出来时下面会失败 */ }
  try {
    const fd = openSync(marker_path, "wx", OWNER_ONLY_MODE);
    closeSync(fd);
    return true;
  } catch (err) {
    if (err?.code !== "EEXIST") return false;
  }
  try {
    const age_ms = now_ms() - statSync(marker_path).mtimeMs;
    if (age_ms < TAKEOVER_MARKER_STALE_MS) return false;
    unlinkSync(marker_path);
  } catch {
    return false;
  }
  try {
    const fd = openSync(marker_path, "wx", OWNER_ONLY_MODE);
    closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

function LeaveTakeover_(marker_path) {
  try { unlinkSync(marker_path); } catch { /* 已被当作残留清掉 */ }
}

/**
 * 取数据目录锁。`dir` 直接指定数据目录；不传时用身份目录（SESSIONDAE_WEB_HOME_DIR
 * 或 <home_dir>/.sessionDae）。
 *
 * @returns {Promise<{ok: true, path: string, took_over?: boolean, disabled?: boolean, error?: string}
 *          | {ok: false, path: string, reason: "live_instance"|"holder_unverified"|"takeover_in_progress", holder: object}>}
 */
export async function AcquireDataDirLock_({
  home_dir,
  dir,
  pid = process.pid,
  host = hostname(),
  now_ms = Date.now,
  env = process.env,
  is_alive = DefaultIsAlive_,
  inspect_process = DefaultInspectProcess_,
  probe = () => DefaultProbeInstance_({ home_dir }),
  sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (env?.SESSIONDAE_DATA_DIR_LOCK === "0") return { ok: true, path: null, disabled: true };
  const path = join(dir ?? HappyDir_(home_dir), DATA_DIR_LOCK_NAME);
  const marker_path = `${path}.takeover`;
  let last = null;
  let marker_busy = false;
  for (let attempt = 0; attempt < TAKEOVER_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep_ms(TAKEOVER_RETRY_MS);
    try {
      WriteLock_(path, pid, host, now_ms);
      return { ok: true, path, took_over: attempt > 0 };
    } catch (err) {
      if (err?.code !== "EEXIST") {
        return { ok: true, path, error: `lock_unavailable: ${err?.code ?? err?.message ?? "unknown"}` };
      }
    }
    const holder = ReadHolder_(path, now_ms);
    if (holder === null) continue; // 持有者刚释放，重试
    // 锁上记的是本进程：没有别的进程能同时持有这个 pid，这把锁就是自己的。
    if (!holder.malformed && holder.pid === pid) return { ok: true, path, own: true };
    last = holder;
    let stale = false;
    if (holder.malformed) {
      if (holder.fresh) return { ok: false, path, reason: "holder_unverified", holder };
      stale = true;
    } else {
      const alive = holder.pid === pid ? true : await is_alive(holder.pid);
      if (alive) {
        const seen = inspect_process(holder.pid);
        const verdict = await JudgeLiveHolder_({
          holder,
          command: seen?.command ?? null,
          start_ms: seen?.start_ms ?? null,
          zombie: seen?.zombie === true,
          now_ms,
          probe,
        });
        if (verdict === "live") return { ok: false, path, reason: "live_instance", holder };
        if (verdict === "unknown") return { ok: false, path, reason: "holder_unverified", holder };
        stale = verdict === "stale";
      } else {
        stale = true;
      }
    }
    if (stale) {
      if (!EnterTakeover_(marker_path, now_ms)) {
        marker_busy = true; // 另一个进程正在接管，等它写完再判定
        continue;
      }
      marker_busy = false;
      try {
        // 只删自己读过的那一个文件：期间被别人换掉（释放后重新加锁）就不动它。
        if (InodeOf_(path) === holder.ino) {
          try { unlinkSync(path); } catch { /* 已被别人清掉 */ }
        }
      } finally {
        LeaveTakeover_(marker_path);
      }
    }
  }
  // 接管标记一直被占着：持有标记的进程卡在了删除残留锁和写新锁之间。
  const reason = marker_busy ? "takeover_in_progress" : last?.malformed ? "holder_unverified" : "live_instance";
  return { ok: false, path, reason, holder: last ?? undefined };
}

/** 释放本进程写入的锁。别的进程持有的锁不动。@returns {boolean} */
export function ReleaseDataDirLock_({ home_dir, dir, pid = process.pid, now_ms = Date.now } = {}) {
  const path = join(dir ?? HappyDir_(home_dir), DATA_DIR_LOCK_NAME);
  return ReleaseLockFile_(path, pid, now_ms);
}

function ReleaseLockFile_(path, pid, now_ms) {
  const holder = ReadHolder_(path, now_ms);
  if (holder === null || holder.malformed || holder.pid !== pid) return false;
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}

function LockedDirs_({ home_dir, data_dir }) {
  const identity_dir = HappyDir_(home_dir);
  if (typeof data_dir !== "string" || data_dir === "" || resolve(data_dir) === resolve(identity_dir)) {
    return [identity_dir];
  }
  return [identity_dir, data_dir];
}

/**
 * 实例启动入口：身份目录和会话数据目录都加锁。第二处加不上时把第一处放掉。
 * @returns 与 AcquireDataDirLock_ 相同，失败时 holder 对应加不上的那一处。
 */
export async function AcquireInstanceLocks_({ home_dir, data_dir, ...opts } = {}) {
  const dirs = LockedDirs_({ home_dir, data_dir });
  const first = await AcquireDataDirLock_({ ...opts, home_dir, dir: dirs[0] });
  if (dirs.length === 1 || !first.ok || first.disabled) return first;
  const second = await AcquireDataDirLock_({ ...opts, home_dir, dir: dirs[1] });
  if (second.ok) return { ...first, paths: [first.path, second.path] };
  if (!first.own) ReleaseLockFile_(first.path, opts.pid ?? process.pid, opts.now_ms ?? Date.now);
  return second;
}

/** 关停入口：释放 AcquireInstanceLocks_ 取得的锁。 */
export function ReleaseInstanceLocks_({ home_dir, data_dir, pid = process.pid, now_ms = Date.now } = {}) {
  let released = false;
  for (const dir of LockedDirs_({ home_dir, data_dir })) {
    if (ReleaseLockFile_(join(dir, DATA_DIR_LOCK_NAME), pid, now_ms)) released = true;
  }
  return released;
}
