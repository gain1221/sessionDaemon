// web/server/services/long-task-lock.mjs
//
// One driver per task (spec §4.3). The lock file is created exclusively and holds { pid, start_time, instance_id,
// heartbeat_at }. It is stale when its heartbeat is older than stale_ms or its process is gone — judged by pid plus
// start time, because a restarted container hands the same pids out again. Only instances that enabled long tasks
// run a driver, so a takeover needs no more than an atomic replace and a re-read; on top of that the driver checks it
// still holds the lock before every append (HoldsLock), so a holder that wakes up after being taken over writes nothing.

import { openSync, writeSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync, lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

// Linux: what /proc/<pid>/stat says about a process — its state (Z for a zombie), parent, process group and start
// time (clock ticks since boot, field 22). Elsewhere, or once the process is gone, null.
export function ProcessStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Fields after the parenthesised command name start at field 3.
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: f[0], ppid: Number(f[1]), pgrp: Number(f[2]), start_time: f[19] ?? null };
  } catch {
    return null;
  }
}

// When a process started: on Linux field 22 of /proc/<pid>/stat, on macOS what `ps -o lstart=` prints. Elsewhere null
// — and then a pid alone proves nothing about whose it is now.
export function ProcessStartTime(pid, { platform = process.platform } = {}) {
  if (platform === "darwin") {
    const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
    return (r.status === 0 && r.stdout.trim()) || null;
  }
  return ProcessStat(pid)?.start_time ?? null;
}

// A zombie has exited; only its exit status waits for a parent that may never collect it (a container whose init
// reaps nothing), so it counts as gone.
export function IsProcessAlive(pid, start_time) {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if (e.code === "ESRCH") return false;
  }
  const st = ProcessStat(pid);
  if (st?.state === "Z") return false;
  if (start_time == null) return true;
  const current = st?.start_time ?? ProcessStartTime(pid);
  return current == null || current === start_time;
}

export function LockIdentity(instance_id) {
  return { pid: process.pid, start_time: ProcessStartTime(process.pid), instance_id };
}

// Anything but a regular file reads as a corrupt lock, unread: reading a FIFO would block the whole server.
function Read_(file) {
  let text;
  try {
    if (!lstatSync(file).isFile()) return { corrupt: true };
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    const v = JSON.parse(text);
    return typeof v === "object" && v !== null ? v : { corrupt: true };
  } catch {
    return { corrupt: true };
  }
}

function Same_(a, b) {
  return Boolean(a && b) && a.pid === b.pid && a.start_time === b.start_time && a.instance_id === b.instance_id;
}

// Windows refuses a rename over a file another process (an indexer, an antivirus scan, a concurrent reader) briefly
// holds open, with EPERM / EACCES / EBUSY; the same rename succeeds moments later. Retry for about a second there.
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_TRIES = 25;
const RENAME_PAUSE_MS = 40;

function Pause_(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function RenameRetrying(from, to, { platform = process.platform, rename = renameSync, pause = Pause_ } = {}) {
  for (let k = 1; ; k++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      if (platform !== "win32" || !TRANSIENT_RENAME_CODES.has(e.code) || k >= RENAME_TRIES) throw e;
      pause(RENAME_PAUSE_MS);
    }
  }
}

// Deleting a file another process holds open fails on Windows the same way, and passes the same way moments later.
export function UnlinkRetrying(file, { platform = process.platform, unlink = unlinkSync, pause = Pause_ } = {}) {
  for (let k = 1; ; k++) {
    try {
      unlink(file);
      return;
    } catch (e) {
      if (e.code === "ENOENT") return;
      if (platform !== "win32" || !TRANSIENT_RENAME_CODES.has(e.code) || k >= RENAME_TRIES) throw e;
      pause(RENAME_PAUSE_MS);
    }
  }
}

function WriteAtomic_(file, value) {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  try {
    RenameRetrying(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // the temp file is harmless; the error that matters is the rename's
    }
    throw e;
  }
}

export function AcquireLock(file, identity, { now_ms = Date.now(), stale_ms = 5 * 60e3, is_alive = IsProcessAlive } = {}) {
  const mine = { ...identity, heartbeat_at: now_ms };
  try {
    const fd = openSync(file, "wx");
    try {
      writeSync(fd, JSON.stringify(mine));
    } finally {
      closeSync(fd);
    }
    return { acquired: true, took_over: null };
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const held = Read_(file);
  const fresh = Boolean(held) && !held.corrupt && now_ms - held.heartbeat_at <= stale_ms;
  // The same process asking again while its lock is fresh means two Ticks overlap on one task: refuse, never share.
  // A Tick heartbeats as long as it runs, so the same process's stale lock was left behind (a release that failed).
  if (Same_(held, identity) && fresh) return { acquired: false, holder: held, busy: true };
  const stale = !fresh || !is_alive(held.pid, held.start_time);
  if (!stale) return { acquired: false, holder: held };
  WriteAtomic_(file, mine);
  const check = Read_(file);
  if (!Same_(check, identity)) return { acquired: false, holder: check };
  return { acquired: true, took_over: held && !held.corrupt ? held : null };
}

export function HoldsLock(file, identity) {
  return Same_(Read_(file), identity);
}

export function HeartbeatLock(file, identity, now_ms = Date.now()) {
  if (!HoldsLock(file, identity)) return false;
  WriteAtomic_(file, { ...identity, heartbeat_at: now_ms });
  return true;
}

export function ReleaseLock(file, identity) {
  if (!HoldsLock(file, identity)) return false;
  UnlinkRetrying(file);
  return true;
}
