// web/server/services/process-janitor.mjs
//
// Layer 3: 5min cycle活孤儿收割. Mirrors agent-busy-scanner.mjs pattern
// (Start/Stop + unref timer + ScanOnce_).
//
// Match rule (R3 per-binary-class, D11):
//   - sessionDae/pi CLI: exe 精确匹配 (realpath 双侧, D12/Y3)
//   - node: AND (exe match AND argv 含 install_dir token, D18 边界匹配)
// node is a general runtime — exe-only matching would误杀 co-located node
// services. The AND rule limits node matching to本产品启动的 node 进程.
//
// Exclusions (R3 误杀防护 is CRITICAL):
//   - sid ∈ active_sids (in-progress session residuals — don't kill)
//   - pid == own_pid (server itself)
//   - pid == supervisor_pid (supervisor process)
//
// Z-state: count only, never kill (no-op — PID 1 reaps). Sentinel alerts
// at >500 Z-state (pids.max 2048 预警).
//
// Kill strategy: SIGTERM first round; SIGKILL next round for survivors
// (per-pid state machine keyed by pid).

import { realpathSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { resolve } from "node:path";
import { StripRelaySidPrefixForCli } from "./session-id.mjs";

const SCAN_INTERVAL_MS = 300_000; // 5min (D6)
const ZOMBIE_ALERT_THRESHOLD = 500;
// 内核在映像被 unlink 后给 /proc/<pid>/exe 的 readlink 结果追加此后缀。
const DELETED_SUFFIX = " (deleted)";

function RealpathSafe_(p) {
  try { return realpathSync(p); } catch { return p; }
}

/**
 * 剥掉 readlink 结果尾部的 " (deleted)"。二进制被 auto-update / 重装替换后，
 * 老进程的 exe 变 dangling symlink：realpathSync 抛 ENOENT，RealpathSafe_ 只能
 * 返回输入路径（`/proc/<pid>/exe`），永远匹配不上配置路径 —— 存量孤儿因此
 * 永久免疫 janitor（s44 200G swap 事故根因 D1）。
 */
function StripDeleted_(link) {
  if (typeof link !== "string") return "";
  return link.endsWith(DELETED_SUFFIX) ? link.slice(0, -DELETED_SUFFIX.length) : link;
}

/** readlink 失败（无权限 / 进程已消失）→ ""，调用方按「无 link」处理。 */
function SafeReadlink_(p) {
  try { return readlinkSync(p); } catch { return ""; }
}

/** /proc 是否可读（macOS / Windows 上 readdirSync 抛 ENOENT）。 */
function ProcRootAvailable_(proc_root) {
  try { readdirSync(proc_root); return true; } catch { return false; }
}

/**
 * @param {object} ctx — AppContext (uses ctx.config, ctx.pty_manager)
 * @param {object} [opts]
 * @param {string} [opts.proc_root="/proc"] — /proc root for tests
 * @param {number} [opts.scan_interval_ms=300000] — scan cycle (D6)
 * @returns {{ Start, Stop, ScanOnce_, GetLastZombieCount_, GetLastKilledCount_ }}
 */
export function CreateProcessJanitor(ctx, opts = {}) {
  const proc_root = opts.proc_root || "/proc";
  const scan_interval = opts.scan_interval_ms || SCAN_INTERVAL_MS;
  // Y6: install_dir derived from config.server_dir (= web/server/) up two
  // levels. config has no install_dir field (verified config.mjs:236/315).
  const install_dir = resolve(ctx.config.server_dir, "..", "..");
  const sessionDae_path = ctx.config.cli_paths.sessionDae;
  const pi_path = ctx.config.cli_paths.pi;
  const node_path = process.execPath;
  const sessionDae_real = RealpathSafe_(sessionDae_path);
  const pi_real = RealpathSafe_(pi_path);
  const node_real = RealpathSafe_(node_path);
  const targets = {
    sessionDae_path, pi_path, node_path,
    sessionDae_real, pi_real, node_real,
    install_dir,
  };
  const own_pid = process.pid;
  const supervisor_pid = process.ppid;

  // per-pid state machine: Map<pid, { last_term_ts, last_kill_ts }>
  const pid_state = new Map();
  let timer = null;
  let last_zombie_count = 0;
  let last_killed_count = 0;
  let disabled = false;

  function ScanOnce_() {
    if (disabled) return { zombie_count: 0, killed: 0, disabled: true };
    const candidates = ScanOrphanCandidates_(proc_root);
    let killed_this_round = 0;
    let zombie_count = 0;
    const active_sids = ctx.pty_manager?.GetActiveSids_?.() || new Set();
    // Y1: track pids acted on this round for stale-state cleanup.
    const acted_pids = new Set();
    // Lazy: 会话 id 集合只在真的需要判定 session 标记时才构建。
    let session_id_set;
    let session_id_set_built = false;
    const GetSessionIdSet_ = () => {
      if (!session_id_set_built) {
        session_id_set = BuildSessionIdSet_(ctx.session_store);
        session_id_set_built = true;
      }
      return session_id_set;
    };

    for (const p of candidates) {
      // 6. Z-state: count only, never kill (PID 1 reaps; kill is no-op).
      //    计数口径保持「挂在 PID 1 下的僵尸」，与既有告警语义一致。
      if (p.state === "Z") { if (p.ppid === 1) zombie_count++; continue; }
      // 3. Exclude self + supervisor (same boolean guard pattern).
      if (p.pid === own_pid || p.pid === supervisor_pid) continue;
      // Exclude active-session residuals (in-progress session sweep owns them).
      if (active_sids.has(p.session)) continue;

      // exe/link 先匹配，命中后才读 cmdline（避免每轮全量读 /proc/*/cmdline）。
      const kind = MatchExe_(p, targets);
      if (!kind) continue;
      const argv = ReadArgv_(proc_root, p.pid);
      // node 是通用 runtime —— 必须 AND install_dir token（D18 边界匹配）。
      if (kind === "node" && !HasInstallDirToken_(argv, targets.install_dir)) continue;
      // D1b: 父进程是存活本产品 server → 它的子进程是活会话，绝不能碰。
      if (IsLiveServerParent_(p.ppid, proc_root, targets)) continue;
      // ppid !== 1（subreaper 收养）时必须带本产品 session 标记才认定为孤儿，
      // 否则会误杀手动终端里跑的 CLI。
      if (p.ppid !== 1 && !HasOurSessionMarker_(argv, GetSessionIdSet_())) continue;

      acted_pids.add(p.pid);
      const state = pid_state.get(p.pid) || { last_term_ts: 0, last_kill_ts: 0 };
      if (state.last_term_ts > 0 && state.last_kill_ts === 0) {
        // Second round: SIGTERM'd last round but still alive → SIGKILL.
        try {
          process.kill(p.pid, "SIGKILL");
          state.last_kill_ts = Date.now();
          killed_this_round++;
        } catch (e) {
          if (e.code === "ESRCH") pid_state.delete(p.pid);
        }
      } else if (state.last_term_ts === 0) {
        // First round: SIGTERM.
        try {
          process.kill(p.pid, "SIGTERM");
          state.last_term_ts = Date.now();
          killed_this_round++;
        } catch (e) {
          if (e.code === "ESRCH") pid_state.delete(p.pid);
        }
      }
      // third_state (last_kill_ts > 0): already SIGKILL'd, skip this round.
      if (state.last_term_ts > 0 || state.last_kill_ts > 0) {
        pid_state.set(p.pid, state);
      }
    }

    // Y1: PID-reuse defense — delete pid_state entries for pids NOT present
    // in this scan's actionable orphan list. A SIGTERM'd orphan that dies
    // before the next scan leaves stale state; if its PID is reused by a
    // new orphan, the state machine would skip SIGTERM and escalate
    // directly to SIGKILL (violating spec §4.3 SIGTERM-first). Deleting
    // stale entries ensures a PID-reusing orphan starts fresh at SIGTERM.
    for (const pid of pid_state.keys()) {
      if (!acted_pids.has(pid)) pid_state.delete(pid);
    }

    last_zombie_count = zombie_count;
    last_killed_count = killed_this_round;
    if (zombie_count > ZOMBIE_ALERT_THRESHOLD) {
      console.error(
        `[process-janitor] ZOMBIE ALERT: ${zombie_count} Z-state processes under PID 1 (pids.max 2048)`,
      );
    }
    return { zombie_count, killed: killed_this_round };
  }

  function Start_() {
    if (timer) return;
    // 非 Linux（macOS / Windows）没有 /proc：以前静默空转，运维不知道孤儿
    // 收割根本没在工作。启动时告警一次，之后全部 no-op。
    if (!ProcRootAvailable_(proc_root)) {
      disabled = true;
      console.warn(
        `[process-janitor] disabled: /proc unavailable (platform=${process.platform}) — ` +
        "孤儿 CLI 进程不会被自动收割",
      );
      return;
    }
    // First scan immediately (boot-time sweep), then 5min cycle.
    try { ScanOnce_(); }
    catch (e) { console.warn(`[process-janitor] initial scan threw: ${e.message}`); }
    timer = setInterval(() => {
      try { ScanOnce_(); } catch { /* non-fatal */ }
    }, scan_interval);
    timer.unref?.();
  }
  function Stop_() { if (timer) { clearInterval(timer); timer = null; } }
  function GetLastZombieCount_() { return last_zombie_count; }
  function GetLastKilledCount_() { return last_killed_count; }

  return { Start: Start_, Stop: Stop_, ScanOnce_, GetLastZombieCount_, GetLastKilledCount_ };
}

/**
 * Scan /proc/[0-9]<star>/stat for every process.  (avoid writing the literal
 * asterisk-slash sequence inside this JSDoc block)
 * D4: own parser (different shape from session-killtree — adds exe+exe_link).
 * Returns [{pid, ppid, session, state, comm, exe, exe_link}] — cmdline 不在这里
 * 读：只有 exe 命中本产品二进制的候选才需要 argv（ReadArgv_），避免每轮全量读。
 * Per-pid try/catch: ENOENT/ESRCH mid-scan = process died, skip.
 * Non-Linux /proc unavailable → return [] (readdirSync throws, caught).
 */
function ScanOrphanCandidates_(proc_root) {
  const out = [];
  let entries;
  try { entries = readdirSync(proc_root); }
  catch { return out; } // non-Linux or unreadable /proc

  for (const name of entries) {
    if (!/^[0-9]+$/.test(name)) continue;
    const pid = parseInt(name, 10);
    const dir = `${proc_root}/${name}`;
    try {
      const stat_raw = readFileSync(`${dir}/stat`, "utf8");
      const parsed = ParseStat_(stat_raw);
      if (!parsed) continue;

      // exe: symlink in real /proc. realpathSync resolves to canonical binary.
      // Missing/unreadable (Z-state, permissions) → RealpathSafe_ returns
      // the input path string (won't match any binary — safe no-match).
      const exe = RealpathSafe_(`${dir}/exe`);
      // exe_link: 原始 readlink 结果。映像被替换后带 " (deleted)" 后缀，
      // 此时 realpathSync 必抛 ENOENT —— 匹配只能靠它（D1）。
      const exe_link = SafeReadlink_(`${dir}/exe`);

      out.push({
        pid,
        ppid: parsed.ppid,
        session: parsed.session,
        state: parsed.state,
        comm: parsed.comm,
        exe,
        exe_link,
      });
    } catch { /* ENOENT/ESRCH mid-scan — process died, skip */ }
  }
  return out;
}

/** 读 /proc/<pid>/cmdline → argv 数组。读不到（Z-state / 无权限）→ []。 */
function ReadArgv_(proc_root, pid) {
  try {
    return readFileSync(`${proc_root}/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
  } catch { return []; }
}

/**
 * D1b: 父进程是否是「存活的本产品 server」（node ∧ argv 含 install_dir token）。
 * 读不到父进程（EACCES 跨 uid / ENOENT 竞态）一律判 true —— 误判方向只能是
 * 「少杀」：一旦把跨 uid 的存活 server 判成已死，它的活跃会话会被误收割。
 */
function IsLiveServerParent_(ppid, proc_root, targets) {
  if (!ppid || ppid <= 1) return false; // PID 1 / 0 明确不是我们的 server
  const dir = `${proc_root}/${ppid}`;
  let argv;
  try {
    argv = readFileSync(`${dir}/cmdline`, "utf8").split("\0").filter(Boolean);
  } catch { return true; }
  const exe_real = RealpathSafe_(`${dir}/exe`);
  const link = StripDeleted_(SafeReadlink_(`${dir}/exe`));
  const is_node =
    exe_real === targets.node_real ||
    (link !== "" && (link === targets.node_real || link === targets.node_path));
  return is_node && HasInstallDirToken_(argv, targets.install_dir);
}

/**
 * 本产品会话 id 集合（同时收录带/不带 relay `happy-` 前缀两种形态，因为
 * argv 里是剥过前缀的纯 UUID，而 store 里可能是带前缀的内部 sid）。
 * store 不可用 / 读取抛错 → null（调用方按「无标记」保守处理）。
 */
function BuildSessionIdSet_(session_store) {
  if (!session_store || typeof session_store.List !== "function") return null;
  try {
    const ids = new Set();
    for (const s of session_store.List()) {
      if (!s || typeof s.id !== "string") continue;
      ids.add(s.id);
      ids.add(StripRelaySidPrefixForCli(s.id));
    }
    return ids;
  } catch { return null; }
}

/**
 * argv 是否带本产品会话标记（`--resume <sid>` / `--session-id <sid>`，
 * 且该 sid 存在于本 store）。ppid !== 1 的候选必须过这一关，否则会误杀
 * 用户在终端里手动跑的 CLI。
 */
function HasOurSessionMarker_(argv, session_id_set) {
  if (!session_id_set || !Array.isArray(argv)) return false;
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] !== "--resume" && argv[i] !== "--session-id") continue;
    const token = argv[i + 1];
    if (session_id_set.has(token) || session_id_set.has(StripRelaySidPrefixForCli(token))) {
      return true;
    }
  }
  return false;
}

/**
 * Parse /proc/<pid>/stat. Format: `pid (comm) state ppid pgrp session ...`
 * comm may contain spaces and parens — split after the LAST ')'.
 */
function ParseStat_(raw) {
  const last_paren = raw.lastIndexOf(")");
  if (last_paren < 0) return null;
  const before = raw.slice(0, last_paren);
  const after = raw.slice(last_paren + 2); // skip ") "
  const pid_str = before.split(" ", 1)[0];
  const pid = parseInt(pid_str, 10);
  // comm is between "pid (" and ")" — skip "pid (" (pid + " (" = +2 chars).
  const comm = before.slice(pid_str.length + 2);
  const fields = after.trim().split(/\s+/);
  // fields[0] = state, [1] = ppid, [2] = pgrp, [3] = session, ...
  return {
    pid,
    comm,
    state: fields[0] || "?",
    ppid: parseInt(fields[1], 10) || 0,
    pgrp: parseInt(fields[2], 10) || 0,
    session: parseInt(fields[3], 10) || 0,
  };
}

/**
 * R3 per-binary-class exe match（不含 argv 判定 —— node 的 AND 规则由调用方
 * 在读到 argv 后施加）。
 *   - sessionDae: exe 精确匹配 (realpath 双侧, D12/Y3)；dangling exe 走 exe_link（D1）
 *   - pi: exe 精确匹配；dangling exe 同上
 *   - node: exe 匹配即返回 "node"，调用方必须再 AND install_dir token（D18）
 * Returns 'sessionDae' | 'pi' | 'node' | null.
 */
function MatchExe_(p, targets) {
  const exe_real = RealpathSafe_(p.exe);
  if (exe_real === targets.sessionDae_real) return "sessionDae";
  if (exe_real === targets.pi_real) return "pi";
  // D1: 映像被替换后 exe 变 dangling，realpathSync 抛 ENOENT，只能用 readlink
  // 原文（剥 " (deleted)"）跟「配置路径本身」或「其 realpath」比。
  const link = StripDeleted_(p.exe_link);
  if (link && (link === targets.sessionDae_path || link === targets.sessionDae_real)) return "sessionDae";
  if (link && (link === targets.pi_path || link === targets.pi_real)) return "pi";
  if (
    exe_real === targets.node_real ||
    (link !== "" && (link === targets.node_real || link === targets.node_path))
  ) {
    return "node";
  }
  return null;
}

/**
 * D18 argv-token boundary check for node AND rule. Naive substring
 * `cmdline.includes(install_dir)` matched prefix collisions (install_dir=/root/
 * sessionDae matched a cmdline containing /root/sessionDae-backup/...).
 * Token-boundary: token === install_dir OR token.startsWith(install_dir + "/").
 */
function HasInstallDirToken_(argv, install_dir) {
  if (!argv) return false;
  for (const token of argv) {
    if (token === install_dir || token.startsWith(install_dir + "/")) return true;
  }
  return false;
}
