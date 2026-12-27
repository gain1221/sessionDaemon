// web/server/services/wsl-exec.mjs
//
// Work-item sessions on a Windows node run their CLI inside WSL2, under the same bubblewrap sandbox as a Linux node
// (personal-assistant M8, design 2026-12-11-standby-m8-wsl-design.md). The server, its git, the clone and the session
// HOME stay on Windows; the session reaches them through the WSL mount (/mnt/c/...). This module is the whole of
// what is WSL-specific: path translation, the readiness probe and its cache, the launch (wsl.exe + a tiny launcher), the env
// handed across (WSLENV — nothing crosses that is not listed), and stopping a session's Linux processes.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { RunToExitAsync } from "./win32-procs.mjs";

export const WSL_EXE = "wsl.exe";
export const DEFAULT_WSL_CLI = "$HOME/.local/bin/sessionDae";

/** C:\a\b → <mount_root>c/a/b (mount_root ends with "/", e.g. "/mnt/"). Throws on anything but a drive path. */
export function WinToWslPath(win_path, mount_root = "/mnt/") {
  // A drive ROOT ("C:", "C:\\") or a path under it — never a drive-relative "C:foo" (review fix).
  const m = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(String(win_path ?? ""));
  if (m == null) throw new Error(`not a Windows drive path: ${win_path}`);
  if (typeof mount_root !== "string" || !mount_root.startsWith("/") || !mount_root.endsWith("/")) throw new Error(`bad WSL mount root: ${mount_root}`);
  const rest = (m[2] ?? "").split(/[\\/]+/).filter((x) => x !== "" && x !== ".");
  if (rest.includes("..")) throw new Error(`refusing a path with "..": ${win_path}`);
  return `${mount_root}${m[1].toLowerCase()}${rest.length > 0 ? `/${rest.join("/")}` : ""}`;
}

/** The mount root as a directory to deny ("/mnt/" → "/mnt"): every Windows drive at once. */
export function MountRootDir(mount_root) {
  const d = String(mount_root ?? "").replace(/\/+$/, "");
  if (!d.startsWith("/") || d === "") throw new Error(`bad WSL mount root: ${mount_root}`);
  return d;
}

/** The session's temp dir inside WSL: a real directory on the Linux filesystem (unix sockets do not work on the
 *  Windows mount — the sandbox's network bridge needs them), short, per user and per session HOME. */
export function WslTmpDir(uid, home_win) {
  const tag = createHash("sha256").update(String(home_win)).digest("hex").slice(0, 12);
  return `/tmp/fcsa-${Number.isInteger(uid) ? uid : 0}-${tag}`;
}

// ---- readiness ------------------------------------------------------------------------------------------------------

// One call into WSL answers everything the spawn needs: the distro's name, the tools the sandbox needs (executable),
// the CLI (its absolute path), the interop switch (on = a Windows program runs from Linux OUTSIDE the sandbox — a
// hole), the mount root, the WSL user's HOME and uid, rg's path. Lines of key=value; the CLI path is "$1".
const PROBE_SH = [
  'echo "distro=$WSL_DISTRO_NAME"',
  'for t in bwrap socat rg git; do p=$(command -v "$t" 2>/dev/null); if [ -n "$p" ] && [ -x "$p" ]; then echo "tool_$t=$p"; else echo "missing=$t"; fi; done',
  'cli=$(eval echo "$1"); if [ -x "$cli" ] && [ -f "$cli" ]; then echo "cli=$cli"; else echo "missing_cli=$cli"; fi',
  'for f in /proc/sys/fs/binfmt_misc/WSLInterop /proc/sys/fs/binfmt_misc/WSLInterop-late; do if [ -e "$f" ] && grep -q "^enabled" "$f" 2>/dev/null; then echo "interop=on"; fi; done',
  'echo "mount_root=$(wslpath -u "C:\\\\" 2>/dev/null | sed "s#c/*\\$##")"',
  'echo "home=$HOME"',
  'echo "uid=$(id -u)"',
].join("\n");

/** Parses the probe's output into {distro, tools, cli, interop, mount_root, home, uid, missing: [..]}. Pure. */
export function ParseWslProbe(text) {
  const out = { distro: null, tools: {}, cli: null, interop: false, mount_root: null, home: null, uid: null, missing: [] };
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k === "distro") out.distro = v || null;
    else if (k.startsWith("tool_")) out.tools[k.slice(5)] = v;
    else if (k === "missing") out.missing.push(v);
    else if (k === "missing_cli") out.missing.push(`the sessionDae CLI (${v})`);
    else if (k === "cli") out.cli = v;
    else if (k === "interop" && v === "on") out.interop = true;
    else if (k === "mount_root") out.mount_root = v.endsWith("/") ? v : `${v}/`;
    else if (k === "home") out.home = v || null;
    else if (k === "uid") out.uid = /^\d+$/.test(v) ? Number(v) : null;
  }
  return out;
}

/** What the probe says is wrong, or null: the reason a work-item session cannot start on this node. Pure. */
export function WslProblem(p, distro_wanted = null) {
  if (p == null) return "WSL is not available on this node (install it: wsl --install -d Ubuntu-22.04, then the packages in the M8 WSL guide)";
  if (p.distro == null) return `the WSL distribution${distro_wanted ? ` ${distro_wanted}` : ""} did not answer`;
  if (p.missing.length > 0) return `the work-item sandbox in WSL (${p.distro}) needs ${p.missing.join(", ")} (sudo apt install bubblewrap socat ripgrep git; the Linux sessionDae CLI at ~/.local/bin/sessionDae)`;
  if (p.interop) return `WSL interop is on in ${p.distro}: a Windows program started from the session would run outside the sandbox — set [interop] enabled=false and appendWindowsPath=false in /etc/wsl.conf, then wsl --shutdown`;
  if (p.mount_root == null || !p.mount_root.startsWith("/")) return `the WSL mount root of ${p.distro} could not be read`;
  // The sandbox denies the Windows drives as ONE directory (the mount root): a root of "/" would deny everything.
  if (p.mount_root === "/") return `the WSL automount root of ${p.distro} is "/" — the sandbox needs the Windows drives under one directory: set [automount] root=/mnt/ in /etc/wsl.conf, then wsl --shutdown`;
  if (p.home == null || !p.home.startsWith("/") || p.uid == null) return `the WSL user of ${p.distro} could not be read`;
  return null;
}

/** Runs the probe (one wsl.exe call). Returns the parsed probe, or null when wsl.exe did not run. Blocks. */
export function ProbeWsl({ distro = null, cli = DEFAULT_WSL_CLI, spawn_sync = spawnSync } = {}) {
  try {
    const r = spawn_sync(WSL_EXE, ProbeArgs_(distro, cli), { encoding: "utf8", timeout: PROBE_TIMEOUT_MS, windowsHide: true, env: ProbeEnv_() });
    if (r.error || r.status !== 0) return null;
    return ParseWslProbe(r.stdout);
  } catch {
    return null;
  }
}

/** The same probe without blocking the event loop. */
export function ProbeWslAsync({ distro = null, cli = DEFAULT_WSL_CLI, spawn_ = spawn } = {}) {
  return RunToExitAsync(WSL_EXE, ProbeArgs_(distro, cli), { timeout_ms: PROBE_TIMEOUT_MS, stdout: true, spawn_, env: ProbeEnv_() })
    .then((r) => (r.code === 0 ? ParseWslProbe(r.stdout) : null));
}

const PROBE_TIMEOUT_MS = 30_000;
const ProbeArgs_ = (distro, cli) => [...(distro ? ["-d", distro] : []), "--exec", "/bin/sh", "-c", PROBE_SH, "probe", cli];
const ProbeEnv_ = () => ({ ...process.env, WSL_UTF8: "1" });

// ---- the readiness cache ---------------------------------------------------------------------------------------------

// The answer for a distro and CLI is held WSL_PROBE_TTL_MS while ready. A failing one is held WSL_PROBE_RETRY_MS:
// short, so the owner's fix is seen by the next attempt — and long enough that the retries of one work item's spawn
// (and the two reads of one spawn) do not each start wsl.exe again on a node whose WSL is not set up.
export const WSL_PROBE_TTL_MS = 60_000;
export const WSL_PROBE_RETRY_MS = 30_000;

const cache_ = new Map(); // `${distro}\0${cli}` → {at, value}
const inflight_ = new Map(); // the same key → the refresh running
// The blocking probe stays what it was for: the paths that run off the live event loop (boot). WslReadiness does
// not use it — it reads the cache and refreshes in the background.
let probe_async_ = (opts) => ProbeWslAsync(opts);

/** Tests: replace the probe (null = the real one; the second, async argument is the one the readiness paths use and
 *  defaults to the first's result); clears the cache. */
export function SetWslProbeForTests(fn, async_fn = null) {
  probe_async_ = typeof async_fn === "function" ? async_fn : (typeof fn === "function" ? (opts) => Promise.resolve(fn(opts)) : (opts) => ProbeWslAsync(opts));
  cache_.clear();
  inflight_.clear();
}

const ReadinessKey_ = (distro, cli) => `${distro ?? ""}\u0000${cli}`;
const Judge_ = (probe, distro, problem = null) => ({ probe, problem: problem ?? WslProblem(probe, distro) });
const Fresh_ = (hit, now) => hit != null && now() - hit.at < (hit.value.problem == null ? WSL_PROBE_TTL_MS : WSL_PROBE_RETRY_MS);

/** What the spawn paths answer while the first probe of this server process is still running: not ready YET. */
export const WSL_PROBING_PROBLEM = "WSL readiness is being checked on this node — the session starts once the probe answered (try again in a moment)";

/**
 * The node's WSL readiness for work-item sessions: {probe, problem} — read from the cache, NEVER by blocking: the
 * spawn paths run on the live server's event loop, and a probe of a node whose WSL hangs is up to PROBE_TIMEOUT_MS
 * during which every session, HTTP and WS request would freeze. The fresh cached answer; else the last one this
 * process got (ready or not), with one probe started in the background to replace it; with no answer at all yet,
 * the problem WSL_PROBING_PROBLEM and that background probe. A caller that can wait takes RefreshWslReadiness
 * before asking (standby-workitems' prepare and spawn do), so the first spawn of a work item finds the answer.
 */
export function WslReadiness({ distro = process.env.SESSIONDAE_WSL_DISTRO || null, cli = process.env.SESSIONDAE_WSL_CLI || DEFAULT_WSL_CLI, now = Date.now } = {}) {
  const key = ReadinessKey_(distro, cli);
  const hit = cache_.get(key);
  if (Fresh_(hit, now)) return hit.value;
  RefreshWslReadiness({ distro, cli, now }); // never rejects; one at a time per distro and CLI
  return hit?.value ?? Judge_(null, distro, WSL_PROBING_PROBLEM);
}

/**
 * The same answer without blocking the event loop: the fresh cached one, else a probe run in a process of its own —
 * one at a time per distro and CLI, shared by every caller that arrives while it runs. Resolves to
 * {probe, problem}; never rejects. A node that did not opt in, or is not Windows, never gets here: nothing asks.
 */
export function RefreshWslReadiness({ distro = process.env.SESSIONDAE_WSL_DISTRO || null, cli = process.env.SESSIONDAE_WSL_CLI || DEFAULT_WSL_CLI, now = Date.now } = {}) {
  const key = ReadinessKey_(distro, cli);
  const hit = cache_.get(key);
  if (Fresh_(hit, now)) return Promise.resolve(hit.value);
  const running = inflight_.get(key);
  if (running != null) return running;
  const started = Promise.resolve()
    .then(() => probe_async_({ distro, cli }))
    .then(
      (probe) => {
        const value = Judge_(probe, distro);
        cache_.set(key, { at: now(), value });
        inflight_.delete(key);
        return value;
      },
      () => {
        inflight_.delete(key);
        return Judge_(null, distro);
      },
    );
  inflight_.set(key, started);
  return started;
}

// ---- the launch -----------------------------------------------------------------------------------------------------

// The launcher inside WSL: the session's temp dir (a real Linux dir, 0700, this user's — someone else's dir of that
// name refuses the start), then the CLI in its place (exec: the CLI IS the process wsl.exe waits on).
const LAUNCH_SH = 'umask 077; mkdir -p "$TMPDIR" 2>/dev/null; if [ ! -d "$TMPDIR" ] || [ -L "$TMPDIR" ] || [ ! -O "$TMPDIR" ]; then echo "sessionDae: the session temp dir $TMPDIR is not this user\'s directory" >&2; exit 97; fi; chmod 700 "$TMPDIR"; exec "$@"';

// Windows-only variables: wsl.exe itself needs them; none crosses into Linux.
const WINDOWS_ONLY = new Set(["path", "systemroot", "windir", "comspec", "pathext", "systemdrive", "processor_architecture", "number_of_processors", "userprofile", "temp", "tmp", "wslenv", "wsl_utf8"]);
// Path-valued variables WSL translates itself (WSLENV's /p flag).
const PATH_VARS = new Set(["HOME", "CLAUDE_CONFIG_DIR", "SESSIONDAE_MODELS_CACHE"]);

/**
 * The wsl.exe launch of one work-item session: {file, args, env}. `exec` is the session's resolved WSL target
 * ({distro, mount_root, cli, uid}); `cli_args` the CLI's own arguments (Windows paths in them are translated);
 * `env` the isolated session env (session-isolation.mjs) — every non-Windows variable crosses by name in WSLENV,
 * path ones translated by WSL; TMPDIR is the WSL temp dir. Pure.
 */
export function WslLaunch({ exec, cli_args, env, cwd_win }) {
  const W = (p) => WinToWslPath(p, exec.mount_root);
  const args = (cli_args ?? []).map((a) => (typeof a === "string" && /^[A-Za-z]:[\\/]/.test(a) ? W(a) : a));
  const win_env = {};
  const cross = [];
  for (const [k, v] of Object.entries(env ?? {})) {
    if (typeof v !== "string") continue;
    win_env[k] = v;
    if (WINDOWS_ONLY.has(k.toLowerCase()) || k === "TMPDIR") continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    cross.push(PATH_VARS.has(k) ? `${k}/p` : k);
  }
  win_env.TMPDIR = WslTmpDir(exec.uid, env?.HOME ?? "");
  cross.push("TMPDIR");
  win_env.WSLENV = cross.join(":");
  return {
    file: WSL_EXE,
    args: ["-d", exec.distro, "--cd", W(cwd_win), "--exec", "/bin/sh", "-c", LAUNCH_SH, "sessionDae-wsl", exec.cli, ...args],
    env: win_env,
  };
}

// ---- stopping -------------------------------------------------------------------------------------------------------

const PKILL_TIMEOUT_MS = 15_000;
// With `wait`: how long a process sent SIGKILL is given to be gone from the list, and the pause between two looks.
const WAIT_GONE_POLL_MS = 50;
const IsSessionId_ = (session_id) => /^[0-9a-f-]{8,64}$/i.test(String(session_id ?? ""));
const PkillArgs_ = (distro, session_id) => ["-d", distro, "--exec", "pkill", "-KILL", "-f", "--", String(session_id)];
// pgrep by the same key: exit 0 = at least one such process is still listed, 1 = none (pgrep never matches itself).
const PgrepArgs_ = (distro, session_id) => ["-d", distro, "--exec", "pgrep", "-f", "--", String(session_id)];
// pkill's own verdict, relayed by wsl.exe: 0 = it signalled at least one process, 1 = none matched. Anything else
// (pkill's 2 / 3, a distro that would not start, a timeout) is a pkill that did not run.
const PKILL_RAN = (status) => status === 0 || status === 1;

function RunSync_(spawn_sync, args, timeout_ms) {
  try {
    const r = spawn_sync(WSL_EXE, args, { stdio: "ignore", timeout: Math.max(1, Math.ceil(timeout_ms)), windowsHide: true });
    return r?.error == null && Number.isInteger(r?.status) ? r.status : null;
  } catch {
    return null;
  }
}

// The bounded, synchronous pause between two looks at the process list (the caller is a blocking path by design).
function SleepSync_(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Ends every Linux process in `distro` whose command line names `session_id` (the CLI carries it: --session-id /
 * --resume). Killing wsl.exe on Windows does not reliably end the Linux side. pkill never matches itself.
 * The synchronous, blocking form — for what runs before a spawn of that same session (a leftover CLI must be gone
 * first; once per session per server process, see session-isolation.mjs) and the legacy blocking shutdown.
 * `timeout_ms` bounds the whole call: a wsl.exe that did not end within it (a distro that hangs, or is still
 * booting) is false — pkill may not have run. So is a pkill that did not run (any exit but its own 0 / 1).
 *
 * `wait: true` (review 810 #33): true only once the session's processes are confirmed GONE from the distro's
 * process list — pkill's exit says the signal was sent, not that it landed. A pkill that matched nothing needs no
 * look; one that signalled something is followed by the list (pgrep, the same key) until it names nothing, within
 * the same bound — a process still listed at the deadline is false, never taken for ended. Without `wait`: true
 * when the pkill ran. Never throws.
 */
export function KillWslSession({ distro, session_id, spawn_sync = spawnSync, timeout_ms = PKILL_TIMEOUT_MS, wait = false } = {}) {
  if (typeof distro !== "string" || distro === "" || !IsSessionId_(session_id)) return false;
  const deadline = Date.now() + timeout_ms;
  const signalled = RunSync_(spawn_sync, PkillArgs_(distro, session_id), timeout_ms);
  if (!PKILL_RAN(signalled)) return false;
  if (!wait || signalled === 1) return true;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    const status = RunSync_(spawn_sync, PgrepArgs_(distro, session_id), left);
    if (status === 1) return true;
    if (status !== 0) return false;
    if (Date.now() + WAIT_GONE_POLL_MS >= deadline) return false;
    SleepSync_(WAIT_GONE_POLL_MS);
  }
}

/**
 * The same pkill without blocking the event loop (a stop on a live server, shutdown: every WSL session at once).
 * Resolves true when pkill ran (its own exit 0 / 1), false when wsl.exe would not start, did not end within 15 s
 * or ended with any other code. It does not wait
 * for the session's processes to be gone: a path that starts the session again clears the Linux side itself
 * first (session-isolation.mjs, KillWslSession with wait: true).
 */
export function KillWslSessionAsync({ distro, session_id, spawn_ = spawn } = {}) {
  if (typeof distro !== "string" || distro === "" || !IsSessionId_(session_id)) return Promise.resolve(false);
  return RunToExitAsync(WSL_EXE, PkillArgs_(distro, session_id), { timeout_ms: PKILL_TIMEOUT_MS, spawn_ })
    .then((r) => PKILL_RAN(r.code));
}

/**
 * The CONFIRMED clear of a session's Linux leftovers without blocking the event loop (review 810, round 2: the
 * spawn path's clear used to hold the live server's event loop for its whole bound — every session, HTTP and WS
 * request frozen with it on a distro that answers slowly). The pkill of KillWslSessionAsync, then the process list
 * (pgrep, the same key) watched — awaited, not Atomics.wait-ed — until it names nothing, all within `timeout_ms`
 * (a spawn path's bound: 2 s). The same verdict KillWslSession's `wait: true` gives — true only once the
 * processes are confirmed gone — for a caller that can await; never rejects.
 */
export async function ClearWslLeftoversAsync({
  distro,
  session_id,
  timeout_ms = 2_000,
  spawn_ = spawn,
  sleep_ = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (typeof distro !== "string" || distro === "" || !IsSessionId_(session_id)) return false;
  const deadline = Date.now() + timeout_ms;
  const kill = await RunToExitAsync(WSL_EXE, PkillArgs_(distro, session_id), { timeout_ms, spawn_ });
  if (!PKILL_RAN(kill?.code)) return false;
  if (kill.code === 1) return true; // pkill matched nothing: no leftover, nothing to watch for
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    const listed = await RunToExitAsync(WSL_EXE, PgrepArgs_(distro, session_id), { timeout_ms: left, spawn_ });
    if (listed?.code === 1) return true;
    if (listed?.code !== 0) return false;
    if (Date.now() + WAIT_GONE_POLL_MS >= deadline) return false;
    await sleep_(WAIT_GONE_POLL_MS);
  }
}
