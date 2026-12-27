// web/server/services/session-killtree.mjs
//
// Layer 1: residual sid sweep. Kill all processes whose session (field 6
// of /proc/[pid]/stat) == cli_pid. Fire-and-forget on trigger paths (a)/(b);
// awaited in KillAllTrees_ (shutdown path).
//
// node-pty setsid ⇒ pid == sid. After term.kill() (SIGTERM to CLI leader),
// background process groups spawned inside the session may survive — this
// module sweeps them by sid and escalates SIGTERM → SIGKILL leaf→root.
//
// Does NOT call pty_manager.Cleanup_ — Cleanup_ is owned by Kill() (sync)
// or wrapped_on_exit (path b). KillSessionTree_ is pure sid-sweep (R1).

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_GRACE_MS = 3000;
const DEFAULT_KILL_WAIT_MS = 1000;
const POLL_INTERVAL_MS = 50; // D14: 50ms unref'd setTimeout chain

// Per-cli_pid in-flight guard (D7/D10). Key by cli_pid (R2) so respawn with
// a new cli_pid doesn't reuse the old Promise. Entry deleted in finally
// block (Y9) regardless of success/failure/timeout.
const inflight_ = new Map();

/**
 * Scan /proc/<pid>/stat (for each numeric /proc entry) for processes whose
 * session == cli_pid. Returns [{pid, ppid, pgrp, session, state, comm}].
 * Exposed (D4: third-place-triggers-abstraction) for KillAllTrees_ post-timeout
 * re-scan. proc_root default "/proc"; tests inject tmp dir.
 *
 * ESRCH/ENOENT during scan → skip that pid (process died mid-scan).
 * Non-Linux /proc unavailable → return [] (try/catch around readdirSync).
 */
export function ScanSessionProcs_(cli_pid, proc_root = "/proc") {
  if (!cli_pid) return [];
  let entries;
  try { entries = readdirSync(proc_root); } catch { return []; }
  const out = [];
  for (const name of entries) {
    if (!/^[0-9]+$/.test(name)) continue;
    const pid = parseInt(name, 10);
    let stat;
    try { stat = readFileSync(join(proc_root, name, "stat"), "utf8"); }
    catch { continue; } // ESRCH/ENOENT: process died mid-scan
    const last_paren = stat.lastIndexOf(")");
    if (last_paren < 0) continue;
    const comm = stat.slice(stat.indexOf("(") + 1, last_paren);
    // Fields after comm: state(0) ppid(1) pgrp(2) session(3) ...
    const fields = stat.slice(last_paren + 2).split(/\s+/);
    const state = fields[0];
    const ppid = parseInt(fields[1], 10);
    const pgrp = parseInt(fields[2], 10);
    const session = parseInt(fields[3], 10);
    if (session !== cli_pid) continue;
    out.push({ pid, ppid, pgrp, session, state, comm });
  }
  return out;
}

/**
 * @param {object} ctx — AppContext (unused at module level; pass-through)
 * @param {string} session_id — for logging only
 * @param {object} opts
 * @param {number} opts.cli_pid — required
 * @param {number} [opts.grace_ms=3000]
 * @param {number} [opts.kill_wait_ms=1000]
 * @param {string} [opts.proc_root="/proc"] — /proc root for tests
 * @returns {Promise<{killed: number[], skipped: number[], timed_out: boolean}>}
 *
 * NOT marked `async` deliberately: an `async` wrapper would allocate a fresh
 * Promise per call, defeating the in-flight guard identity contract (D7:
 * concurrent callers must receive the SAME Promise object so `.then`/`.catch`
 * on either sees the same resolution). Returns the stored Promise directly.
 */
export function KillSessionTree_(ctx, session_id, opts = {}) {
  const cli_pid = opts.cli_pid;
  if (!cli_pid) return Promise.resolve({ killed: [], skipped: [], timed_out: false });
  // In-flight guard (D7): if Promise exists for this cli_pid, reuse it.
  if (inflight_.has(cli_pid)) return inflight_.get(cli_pid);

  const p = DoKill_(ctx, session_id, opts).finally(() => {
    // Y9: finally cleanup regardless of outcome — prevents guard leak
    // that would make a dead cli_pid reuse a settled Promise forever.
    inflight_.delete(cli_pid);
  });
  inflight_.set(cli_pid, p);
  return p;
}

async function DoKill_(ctx, session_id, opts) {
  const proc_root = opts.proc_root || "/proc";
  const grace_ms = opts.grace_ms ?? DEFAULT_GRACE_MS;
  const kill_wait_ms = opts.kill_wait_ms ?? DEFAULT_KILL_WAIT_MS;
  const cli_pid = opts.cli_pid;
  const killed = [];
  const skipped = [];

  // Step 2: scan sid members.
  const procs = ScanSessionProcs_(cli_pid, proc_root);
  if (procs.length === 0) {
    // path b: CLI already exited, no sid members. Nothing to sweep.
    return { killed, skipped, timed_out: false };
  }

  // Step 3: SIGTERM leaf→root (deepest in ppid chain first).
  const sorted = SortLeafToRoot_(procs, cli_pid);
  for (const p of sorted) {
    try { process.kill(p.pid, "SIGTERM"); killed.push(p.pid); }
    catch (e) { if (e.code === "ESRCH") skipped.push(p.pid); else throw e; }
  }

  // Step 4: wait CLI exit OR grace_ms. Poll /proc/[cli_pid] every 50ms,
  // each setTimeout .unref() (D14). Process disappearance (ENOENT / Z
  // state) = satisfied.
  const start = Date.now();
  let cli_alive = IsPidAlive_(cli_pid, proc_root);
  while (cli_alive && Date.now() - start < grace_ms) {
    await SleepUnref_(POLL_INTERVAL_MS);
    cli_alive = IsPidAlive_(cli_pid, proc_root);
  }

  // Step 5: SIGKILL survivors (still-alive, non-Z-state), leaf→root.
  const survivors = ScanSessionProcs_(cli_pid, proc_root)
    .filter((p) => p.state !== "Z" && IsPidAlive_(p.pid, proc_root));
  for (const p of SortLeafToRoot_(survivors, cli_pid)) {
    try { process.kill(p.pid, "SIGKILL"); killed.push(p.pid); }
    catch (e) { if (e.code !== "ESRCH") console.warn(`[session-killtree] SIGKILL ${p.pid} failed: ${e?.message}`); }
  }
  if (survivors.length > 0) await SleepUnref_(kill_wait_ms);

  const timed_out = cli_alive;
  if (timed_out) {
    console.warn(`[session-killtree] ${session_id} (pid ${cli_pid}) timed out after ${grace_ms}ms grace`);
  }
  return { killed, skipped, timed_out };
}

// Private: SortLeafToRoot_ — depth-first by ppid chain (deepest first).
// Build depth from root_pid: root has depth 0 (its ppid is outside the
// session, or it IS the cli_pid itself). Each child's depth = parent's + 1.
// Sort descending so leaves get SIGTERM/SIGKILL before their parents
// (prevents dying-parent zombie-hang).
function SortLeafToRoot_(procs, root_pid) {
  const pid_to_proc = new Map(procs.map((p) => [p.pid, p]));
  const depth_cache = new Map();
  function Depth_(pid) {
    if (depth_cache.has(pid)) return depth_cache.get(pid);
    const p = pid_to_proc.get(pid);
    // Root: its ppid isn't in the session proc set, or it IS root_pid.
    if (!p || p.pid === root_pid || !pid_to_proc.has(p.ppid)) {
      depth_cache.set(pid, 0);
      return 0;
    }
    const d = Depth_(p.ppid) + 1;
    depth_cache.set(pid, d);
    return d;
  }
  return [...procs].sort((a, b) => Depth_(b.pid) - Depth_(a.pid));
}

// Private: IsPidAlive_(pid, proc_root) — existsSync(`${proc_root}/${pid}`)
// AND not Z-state. try/catch returns false on ENOENT (process gone).
function IsPidAlive_(pid, proc_root) {
  try {
    const dir = `${proc_root}/${pid}`;
    if (!existsSync(dir)) return false;
    const stat = readFileSync(`${dir}/stat`, "utf8");
    const last_paren = stat.lastIndexOf(")");
    if (last_paren < 0) return false;
    const state = stat.slice(last_paren + 2).split(/\s+/)[0];
    return state !== "Z";
  } catch {
    return false;
  }
}

// Private: SleepUnref_(ms) — Promise-wrapped setTimeout with .unref() so
// the timer never holds the event loop alive (D14). Fire-and-forget
// sweeps must not block process exit.
function SleepUnref_(ms) {
  return new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
}
