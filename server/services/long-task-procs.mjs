// web/server/services/long-task-procs.mjs
//
// The processes of a task (spec §4.8, §4.11): each executor call runs in a process group of its own, and every process
// it starts carries the call's tag in its environment (LONG_TASK_CALL, long-task-isolation.mjs). Stopping a call is
// TERM, a grace period, KILL, and a check that nothing is left — first its group, then, on Linux, whatever carries its
// tag: a descendant that left the group (setsid, a daemonizing tool) is still the call's.
// A zombie counts as gone: it has exited, and a container whose init reaps nothing keeps it forever.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProcessStat, IsProcessAlive, ProcessStartTime } from "./long-task-lock.mjs";
import { KillTreeWin32Async, PidAliveWin32, StopProcessesWin32 } from "./win32-procs.mjs";

export const KILL_GRACE_MS = 10e3;

const Sleep_ = (ms) => new Promise((res) => setTimeout(res, ms));

// Linux: the live members of a process group, from /proc.
export function GroupMembers(pgid, { proc_root = "/proc" } = {}) {
  const out = [];
  let names;
  try {
    names = readdirSync(proc_root);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const st = ProcessStat(Number(name));
    if (st && st.pgrp === pgid && st.state !== "Z") out.push(Number(name));
  }
  return out;
}

// Whether any live process of the group is left. Elsewhere than Linux, EPERM means one is, owned by someone else.
export function GroupAlive(pgid, { platform = process.platform } = {}) {
  if (platform === "linux") return GroupMembers(pgid).length > 0;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// TERM, a grace period, KILL, and a check: resolves true once nothing of the group is left.
export async function StopGroup(pgid, { grace_ms = KILL_GRACE_MS, platform = process.platform, kill_tree = KillTreeWin32Async, alive = PidAliveWin32 } = {}) {
  if (platform === "win32") {
    // No process groups: the call's TREE, by parent links (personal-assistant M8 — killing only the leader left the
    // coordinator's MCP shim and a .cmd's real CLI running). taskkill walks LIVE parents, so the leader goes last,
    // with its tree. Forced at once: a Windows console process has no TERM to be given a grace for. The tree kill
    // runs in a process of its own (up to 5 s) — the event loop stays free while it runs.
    await kill_tree(pgid);
    for (const deadline = Date.now() + 5000; Date.now() < deadline && alive(pgid);) await Sleep_(50);
    return !alive(pgid);
  }
  const Signal = (sig) => {
    try {
      process.kill(-pgid, sig);
    } catch {
      // the group is gone, or never was
    }
  };
  Signal("SIGTERM");
  for (const deadline = Date.now() + grace_ms; Date.now() < deadline && GroupAlive(pgid);) await Sleep_(100);
  if (GroupAlive(pgid)) Signal("SIGKILL");
  for (const deadline = Date.now() + 5000; Date.now() < deadline && GroupAlive(pgid);) await Sleep_(50);
  return !GroupAlive(pgid);
}

// Linux: live processes whose environment carries LONG_TASK_CALL=<call>, each with its start time. Elsewhere none can
// be found this way.
export function FindTagged(call, { proc_root = "/proc" } = {}) {
  const want = `LONG_TASK_CALL=${call}`;
  const out = [];
  let names;
  try {
    names = readdirSync(proc_root);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let env;
    try {
      env = readFileSync(join(proc_root, name, "environ"), "latin1");
    } catch {
      continue;
    }
    if (!env.split("\0").includes(want)) continue;
    const pid = Number(name);
    const st = ProcessStat(pid);
    if (!st || st.state === "Z") continue;
    out.push({ pid, start_time: st.start_time });
  }
  return out;
}

// Liveness alone is sufficient to keep a lock, but cannot authorize a signal.
// null means the process exists and its identity cannot be confirmed.
function MatchesProcess_(pid, start_time, read_start = ProcessStartTime) {
  if (!IsProcessAlive(pid, null)) return false;
  const current = read_start(pid);
  if (start_time == null || current == null) return null;
  return current === start_time;
}

// Stops processes known by pid and start time. Each signal goes only to the process that was found: a pid handed to
// someone else meanwhile (during the grace period, say) is left alone.
export async function StopProcesses(procs, { grace_ms = KILL_GRACE_MS, platform = process.platform, stop_win32 = StopProcessesWin32, read_start = ProcessStartTime } = {}) {
  // Windows (M8): found by command line with their creation time (win32-procs) — each tree killed while the very
  // process is still there.
  if (platform === "win32") return stop_win32(procs);
  const Same = (p) => MatchesProcess_(p.pid, p.start_time, read_start);
  const Signal = (sig) => {
    for (const p of procs) {
      if (!Same(p)) continue;
      try {
        process.kill(p.pid, sig);
      } catch {
        // gone already
      }
    }
  };
  const Left = () => procs.filter(Same);
  Signal("SIGTERM");
  for (const deadline = Date.now() + grace_ms; Date.now() < deadline && Left().length > 0;) await Sleep_(100);
  if (Left().length > 0) Signal("SIGKILL");
  for (const deadline = Date.now() + 5000; Date.now() < deadline && Left().length > 0;) await Sleep_(50);
  return procs.every((p) => Same(p) === false);
}

// Stops everything of one call: its group while the leader is the very process recorded, and whatever carries its
// tag. Resolves to what was stopped; throws if something survived TERM and KILL.
export async function StopCall({ proc = null, call = null, grace_ms = KILL_GRACE_MS, is_alive = MatchesProcess_, stop_group = StopGroup, find_tagged = FindTagged } = {}) {
  const stopped = [];
  // Without a start time the pid alone proves nothing (it may be someone else's now): the group is left to the tag.
  const leader = proc?.pid && proc.start_time != null ? is_alive(proc.pid, proc.start_time) : false;
  if (leader === null) throw new Error(`cannot verify process identity for pid ${proc.pid}`);
  if (leader) {
    if (!(await stop_group(proc.pgid ?? proc.pid, { grace_ms }))) throw new Error(`process group ${proc.pgid} survived TERM and KILL`);
    stopped.push(`group ${proc.pgid ?? proc.pid}`);
  }
  if (call) {
    const tagged = find_tagged(call);
    if (tagged.length > 0) {
      if (!(await StopProcesses(tagged, { grace_ms }))) throw new Error(`processes of ${call} survived TERM and KILL: ${tagged.map((p) => p.pid).join(", ")}`);
      stopped.push(...tagged.map((p) => `pid ${p.pid}`));
    }
  }
  return { stopped };
}
