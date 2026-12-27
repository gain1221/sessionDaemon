// web/server/services/win32-procs.mjs
//
// Windows process control (personal-assistant M8). Windows has no process groups and no /proc, so the two things
// the Linux paths do with them are done here:
//   - a process TREE is stopped with `taskkill /T /F` — it walks the parent links of LIVE processes, so it must run
//     BEFORE the root is killed (once the root is gone its children are orphans taskkill cannot reach from it);
//   - a process is FOUND by its command line (CIM's Win32_Process — another process's environment is not readable
//     on Windows, its command line is). A pid alone proves nothing (pids are reused): a process is the same one only
//     while pid AND creation time match.
// Used by the assistant's model calls (long-task-procs StopGroup / StopProcesses), its boot sweep for a wake left
// running (standby-service FindWakeMarked) and its work-item sessions (pty-manager Kill).
//
// Every call that starts a process on a live server's path (stopping a call, a work-item session's tree, the boot
// sweep for a wake left running — it also runs when an agent dir is attached while the server is live) is the
// asynchronous form: `taskkill` takes up to 5 s and the PowerShell process list up to 30 s to answer, and the
// synchronous forms hold the event loop for all of it — every session's PTY output, WebSocket and HTTP request
// with them. The synchronous forms remain for the legacy blocking shutdown (pty-manager KillAll) and as the default
// matcher's list (FindByCommandLinePath, whose every production caller hands it a list it read itself).

import { spawn, spawnSync } from "node:child_process";

const TASKKILL_OK = (code) => code === 0 || code === 128;

/** taskkill /T /F on `pid`'s tree. true when it ran (or the process was already gone — taskkill's 128). */
export function KillTreeWin32(pid, { spawn_sync = spawnSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const r = spawn_sync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 });
    return !r.error && TASKKILL_OK(r.status);
  } catch {
    return false;
  }
}

/**
 * `file args` run to its end in a process of its own, the event loop free meanwhile. Resolves `{code, stdout}` —
 * `code` null when the process would not start or did not end within `timeout_ms` (it is killed then); `stdout`
 * (UTF-8) only when `stdout: true` is asked for. Never rejects.
 */
export function RunToExitAsync(file, args, { timeout_ms, stdout = false, env = undefined, spawn_ = spawn } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn_(file, args, { windowsHide: true, stdio: stdout ? ["ignore", "pipe", "ignore"] : "ignore", ...(env ? { env } : {}) });
    } catch {
      resolve({ code: null, stdout: "" });
      return;
    }
    const chunks = [];
    if (stdout) child.stdout?.on("data", (c) => chunks.push(c));
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: stdout ? Buffer.concat(chunks).toString("utf8") : "" });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(null);
    }, timeout_ms);
    timer.unref?.();
    // "close", not "exit": with a pipe, the last of the output can arrive after "exit".
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

// One CIM query: pid, parent, creation time (UTC ISO — the identity beside the pid) and command line, as UTF-8 JSON
// (a command line may hold a non-ASCII path; the console's code page would garble it).
const LIST_PS = [
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p = $_.ProcessId; pp = $_.ParentProcessId; t = $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null }); c = $_.CommandLine } } | ConvertTo-Json -Compress",
].join("; ");
const LIST_TIMEOUT_MS = 30_000;
const LIST_MAX_BYTES = 64 * 1024 * 1024;

/** The CIM JSON of the process list as [{pid, ppid, start_time, cmd}], or null when it is not that. */
function ParseProcessList_(text) {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  const parsed = JSON.parse(trimmed);
  return (Array.isArray(parsed) ? parsed : [parsed])
    .filter((x) => x != null && Number.isInteger(x.p))
    .map((x) => ({ pid: x.p, ppid: Number.isInteger(x.pp) ? x.pp : null, start_time: typeof x.t === "string" ? x.t : null, cmd: typeof x.c === "string" ? x.c : "" }));
}

/** Every process as {pid, ppid, start_time, cmd}, or null when the list could not be read (never throws). Blocks. */
export function ListProcessesWin32({ spawn_sync = spawnSync } = {}) {
  try {
    const r = spawn_sync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", LIST_PS], {
      windowsHide: true,
      encoding: "utf8",
      timeout: LIST_TIMEOUT_MS,
      maxBuffer: LIST_MAX_BYTES,
    });
    if (r.error || r.status !== 0) return null;
    return ParseProcessList_(String(r.stdout ?? ""));
  } catch {
    return null;
  }
}

/** ListProcessesWin32 without blocking the event loop: null when the list could not be read or did not answer in time. */
export function ListProcessesWin32Async({ spawn_ = spawn } = {}) {
  return RunToExitAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", LIST_PS], { timeout_ms: LIST_TIMEOUT_MS, stdout: true, spawn_ })
    .then((r) => {
      if (r.code !== 0 || r.stdout.length > LIST_MAX_BYTES) return null;
      try {
        return ParseProcessList_(r.stdout);
      } catch {
        return null;
      }
    });
}

/** A path as it appears in a Windows command line, for a containment test: backslashes, lower case. */
export function CmdPathKey(path) {
  return String(path ?? "").replace(/\//g, "\\").toLowerCase();
}

/** The processes whose command line names `path` (any spelling of its separators, any case) — and, when given,
 *  also carries `require_token` (an option name: an editor or a `tail -f` that merely opens the file never matches). */
export function FindByCommandLinePath(path, { list = ListProcessesWin32, require_token = null } = {}) {
  const key = CmdPathKey(path);
  if (key.length < 8) return []; // never a match on a root or a near-empty path
  const procs = list();
  if (procs == null) return [];
  return procs
    .filter((p) => p.pid !== process.pid && CmdPathKey(p.cmd).includes(key) && (require_token == null || p.cmd.split(/\s+/).includes(require_token)))
    .map((p) => ({ pid: p.pid, start_time: p.start_time }));
}

/**
 * Stops processes found earlier ({pid, start_time}): each tree is killed only while that very process (pid AND
 * creation time) is still there — a pid handed to someone else meanwhile is left alone. Resolves true once none of
 * them is left. Nothing here blocks the event loop: the process list is read and the trees are killed in processes
 * of their own, and every poll waits for the list to answer before the deadline is looked at again.
 */
export async function StopProcessesWin32(procs, { list = ListProcessesWin32Async, kill_tree = KillTreeWin32Async, wait_ms = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const Left = async () => {
    const now = await list();
    if (now == null) return null;
    return procs.filter((p) => now.some((q) => q.pid === p.pid && (p.start_time == null || q.start_time === p.start_time)));
  };
  const first = await Left();
  if (first == null) return false;
  await Promise.all(first.map((p) => kill_tree(p.pid)));
  for (const deadline = Date.now() + wait_ms; ;) {
    const left = await Left();
    if (left != null && left.length === 0) return true;
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
}

/** Whether `pid` is alive (signal 0 — Windows has no zombies to tell apart). */
export function PidAliveWin32(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/** KillTreeWin32 without blocking the event loop (a stop on a live server, shutdown: every session's tree at once). */
export function KillTreeWin32Async(pid, { spawn_ = spawn } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(false);
  return RunToExitAsync("taskkill", ["/PID", String(pid), "/T", "/F"], { timeout_ms: 5000, spawn_ })
    .then((r) => r.code !== null && TASKKILL_OK(r.code));
}
