// web/server/services/cli-capability.mjs
//
// CLI capability probe (native bubble UI spec §5.1, adjudication D2): decide
// at server-startup time whether the sessionDae CLI is new enough to drive the
// bubble rendering arm. The probe runs once per process (single-flight), is
// cached at module level, and is read synchronously via GetCliCaps_ (the
// session-store Create paths are sync and cannot await).
//
// Version parsing (plan OQ4): `<cli> --version` prints `X.Y.Z (Claude Code)`
// on the first line (dev builds: `X.Y.Z-dev.<date>.t<time>.sha<sha>`). We take
// the first whitespace token, strip the `-dev.*` suffix, and compare the first
// three numeric segments with >= semantics. Every failure mode (no output,
// non-zero exit, unparseable output, spawn error, 8s hang) resolves
// conservatively to { bubble: false, raw_version: "" } — an unknown CLI never
// opts into the new arm.
//
// The hang insurance is self-managed (spawn + 8s wall-clock timer + process
// group kill), not an external `timeout` binary, so it stays portable and
// testable via injected deps.

import { spawn as SpawnDefault_, spawnSync as SpawnSyncDefault_ } from "node:child_process";
import { tmpdir } from "node:os";

/**
 * A cwd that is guaranteed to exist for the probe spawn. The server process
 * may have inherited a deleted directory (autoupdate temp cleanup) — on Linux
 * spawning with an invalid cwd fails with ENOENT before the CLI even starts,
 * which used to degrade the probe silently. `tmpdir()` always exists.
 */
export function SafeProcessCwd_(deps = {}) {
  const cwd_fn = deps.cwd_fn ?? process.cwd;
  try {
    return cwd_fn();
  } catch {
    return tmpdir();
  }
}

/**
 * Minimum CLI version that speaks the tui_dialog event stream. OQ4: pinned to
 * the sessionDae version shipping this feature (verified against
 * sessionDae/package.json @ 9669a6b at MR time). Future CLI upgrades do not
 * touch this constant (>= semantics).
 */
export const MIN_BUBBLE_CLI_VERSION = "2.1.87";

const PROBE_TIMEOUT_MS = 8000;

// probe_status (2026-11-25 incident): distinguishes a DEFINITIVE below-minimum
// verdict ("ok") from a probe that never reached a verdict. Startup awaits the
// first probe; when it merely timed out (boot-time load spike), the process
// used to stay pinned at bubble:false forever because the single-flight cache
// remembered the failure. The recovery scheduler (services/caps-retry.mjs) keys
// on probe_status !== "ok" to retry with backoff, so the distinction is part of
// the contract, not just observability.
const NO_CAPS_ = Object.freeze({ bubble: false, raw_version: "", probe_status: "unknown" });

// Module-level single-flight cache: the probe runs once per process. A
// SESSIONDAE_CLI_PATH change after boot does NOT re-probe (spec §5.1).
let cli_caps_promise_ = null;

/**
 * Drop the single-flight cache so the next ResolveCliCaps_ REALLY re-probes.
 * Production use: the caps-retry scheduler (services/caps-retry.mjs) invalidates
 * before each backoff attempt — without this the cached failed promise is
 * returned forever (2026-11-25 blank-session incident). Test use:
 * ResetCliCapsForTest_ (kept as the historical entry point).
 */
export function InvalidateCliCaps_() {
  cli_caps_promise_ = null;
}

/** Test-only alias — same behavior, historical name. */
export function ResetCliCapsForTest_() {
  InvalidateCliCaps_();
}

/**
 * Probe the CLI at `cli_path` and resolve
 * `{ bubble: boolean, raw_version: string }`. Never rejects — all failure
 * modes resolve conservatively to `{ bubble: false, raw_version: "" }`.
 * Concurrent (and all later) calls share the first probe's promise.
 */
export async function ResolveCliCaps_(cli_path, deps = {}) {
  if (cli_caps_promise_) return cli_caps_promise_;
  cli_caps_promise_ = ProbeOnce_(cli_path, {
    spawn: deps.spawn ?? SpawnDefault_,
    group_kill: deps.group_kill ?? ((pid, signal) => process.kill(pid, signal)),
    setTimeout_: deps.setTimeout_ ?? setTimeout,
    clearTimeout_: deps.clearTimeout_ ?? clearTimeout,
    timeout_ms: deps.timeout_ms ?? PROBE_TIMEOUT_MS,
    cwd: deps.cwd,
    warn: deps.warn ?? console.warn,
  });
  return cli_caps_promise_;
}

/**
 * Synchronous cache read for the (sync) Create paths. Callers wire the probe
 * result into `ctx.cli_caps` during the startup sequence (index.mjs, before
 * listen). Unset/failed ⇒ conservative `{ bubble: false }`.
 */
export function GetCliCaps_(ctx) {
  return ctx.cli_caps ?? NO_CAPS_;
}

// --- pi capability probe (pi bubble arm spec 2026-10-05 §7.1, task out-1) ---
//
// Full mirror of the sessionDae probe above for the second CLI: the pi binary
// gets its own single-flight cache, the same 8s hang insurance + process
// group kill, and the same conservative-failure contract ({bubble:false} on
// every failure mode). Version parsing reuses the sessionDae-side pure helpers
// (FirstVersionToken_ / ParseVersionTriple_); `pi --version` prints the bare
// version token first (0.79.x). Wiring into ctx/session-store is task out-2 —
// this module only exposes the probe itself.

/**
 * Minimum pi version that ships PiStructuredEmitter (the first pi release
 * emitting structured events under SESSIONDAE_WEB=1). >= semantics, so future
 * pi upgrades do not touch this constant.
 */
export const MIN_PI_BUBBLE_VERSION = "0.79.12";

// Module-level single-flight cache for the pi probe (mirrors
// cli_caps_promise_): runs once per process, path changes never re-probe.
let pi_caps_cache_ = null;

/** Drop the pi single-flight cache so the next ResolvePiCaps_ re-probes. */
export function InvalidatePiCaps_() {
  pi_caps_cache_ = null;
}

/** Test-only alias — same behavior, historical name. */
export function ResetPiCapsForTest_() {
  InvalidatePiCaps_();
}

/**
 * Probe the pi CLI at `pi_cli_path` and resolve
 * `{ bubble: boolean, raw_version: string }`. Never rejects — all failure
 * modes resolve conservatively to `{ bubble: false, raw_version: "" }`.
 * Concurrent (and all later) calls share the first probe's promise.
 */
export async function ResolvePiCaps_(pi_cli_path, deps = {}) {
  if (pi_caps_cache_) return pi_caps_cache_;
  pi_caps_cache_ = ProbePiOnce_(pi_cli_path, {
    spawn: deps.spawn ?? SpawnDefault_,
    group_kill: deps.group_kill ?? ((pid, signal) => process.kill(pid, signal)),
    setTimeout_: deps.setTimeout_ ?? setTimeout,
    clearTimeout_: deps.clearTimeout_ ?? clearTimeout,
    timeout_ms: deps.timeout_ms ?? PROBE_TIMEOUT_MS,
    cwd: deps.cwd,
    warn: deps.warn ?? console.warn,
  });
  return pi_caps_cache_;
}

/**
 * Synchronous ctx.pi_caps read (GetCliCaps_ mirror) for the pi-side sync
 * Create paths. Unset/failed ⇒ conservative `{ bubble: false }`.
 */
export function GetPiCaps_(ctx) {
  return ctx.pi_caps ?? NO_CAPS_;
}

async function ProbeOnce_(cli_path, deps) {
  try {
    return await new Promise((resolve) => RunProbe_(cli_path, deps, resolve));
  } catch (err) {
    deps.warn(`[cli-capability] sessionDae probe threw: ${err?.message || err}`);
    return { bubble: false, raw_version: "", probe_status: "spawn_error" };
  }
}

/**
 * 启动 `--version` 探测子进程。
 *
 * Windows 兼容（2026-12-25 修复）：
 *   - `.cmd` / `.bat` 包装器（如内置桥接 CLI）直接 spawn 会 ENOENT，必须经 cmd.exe 启动；
 *   - 但 `detached: true` + 管道 + 「cmd.exe → node 孙进程」在本机 Node 24/Windows 上会出现
 *     exit 0 且 stdout 为空（探测永远失败 → 新会话被盖成 gen-0 早期格式），
 *     因此 .cmd 包装器改用非 detached 启动，超时清理由 KillProcessGroup_ 的 taskkill /T /F 兜底。
 */
function SpawnVersionProbe_(deps, cli_path) {
  const cwd = deps.cwd ?? SafeProcessCwd_(deps);
  const is_cmd_wrapper = process.platform === "win32" && /\.(cmd|bat)$/i.test(String(cli_path));
  if (is_cmd_wrapper) {
    return deps.spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${cli_path}" --version`], {
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
      windowsVerbatimArguments: true,
      windowsHide: true,
      cwd,
    });
  }
  // detached ⇒ own process group, so a hung CLI can be killed as a whole
  // group (kill -- -pgid semantics) instead of leaving orphans behind.
  return deps.spawn(cli_path, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    cwd,
  });
}

function RunProbe_(cli_path, deps, resolve) {
  const child = SpawnVersionProbe_(deps, cli_path);
  let stdout = "";
  let settled = false;
  const timer_id = deps.setTimeout_(() => {
    if (settled) return;
    settled = true;
    KillProcessGroup_(child, deps);
    deps.warn(`[cli-capability] sessionDae probe timed out after ${deps.timeout_ms}ms`);
    resolve({ bubble: false, raw_version: "", probe_status: "timeout" });
  }, deps.timeout_ms);
  if (child.stdout) {
    child.stdout.on("data", (chunk) => {
      stdout += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
  }
  // Drain stderr so backpressure can never wedge a chatty-but-failing CLI.
  if (child.stderr) child.stderr.on("data", () => {});
  child.on("error", (err) => {
    if (settled) return;
    settled = true;
    deps.clearTimeout_(timer_id);
    deps.warn(`[cli-capability] sessionDae probe spawn failed: ${err?.code || err?.message || err}`);
    resolve({ bubble: false, raw_version: "", probe_status: "spawn_error" });
  });
  // `close` (not `exit`) fires after the stdio streams drained, so `stdout`
  // is complete for a print-and-exit CLI.
  child.on("close", (code) => {
    if (settled) return;
    settled = true;
    deps.clearTimeout_(timer_id);
    const caps = CapsFromVersionOutput_(code, stdout);
    if (!caps.bubble) {
      deps.warn(
        `[cli-capability] sessionDae probe failed: `
        + ProbeFailureReason_(code, stdout, MIN_BUBBLE_CLI_VERSION),
      );
    }
    resolve(caps);
  });
}

/** Human-readable reason a probe settled on the conservative bubble:false. */
function ProbeFailureReason_(exit_code, stdout, min_version) {
  if (exit_code !== 0) return `exit ${exit_code}`;
  const version_token = FirstVersionToken_(stdout);
  if (version_token === "") return "no version output";
  if (ParseVersionTriple_(version_token) === null) return `unparseable version output: ${version_token}`;
  return `version ${version_token} below minimum ${min_version}`;
}

function KillProcessGroup_(child, deps) {
  if (process.platform === "win32") {
    // Windows 不支持负 pid 组信号；对 cmd.exe 包装器用 taskkill /T 连孙进程树一起结束。
    if (child.pid != null) {
      try {
        const spawn_sync = deps.spawn_sync ?? SpawnSyncDefault_;
        spawn_sync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } catch { /* best-effort */ }
    }
    try { child.kill("SIGKILL"); } catch { /* child already gone */ }
    return;
  }
  if (child.pid != null) {
    try { deps.group_kill(-child.pid, "SIGKILL"); } catch { /* group already gone */ }
  }
  try { child.kill("SIGKILL"); } catch { /* child already gone */ }
}

function CapsFromVersionOutput_(exit_code, stdout) {
  // Non-zero exit / unparseable output = the probe never reached a verdict
  // (transient: env, loader, crash) → "bad_output" (retryable).
  if (exit_code !== 0) return { bubble: false, raw_version: "", probe_status: "bad_output" };
  const version_token = FirstVersionToken_(stdout);
  if (version_token === "") return { bubble: false, raw_version: "", probe_status: "bad_output" };
  const triple = ParseVersionTriple_(version_token);
  if (triple === null) return { bubble: false, raw_version: "", probe_status: "bad_output" };
  // A parsed version IS a verdict — below-minimum included ("ok" here means
  // "the probe answered", never "bubble is on"; see NO_CAPS_ above).
  return { bubble: IsVersionAtLeast_(triple), raw_version: version_token, probe_status: "ok" };
}

function FirstVersionToken_(stdout) {
  const first_line = String(stdout || "").split("\n")[0] || "";
  return first_line.trim().split(/\s+/)[0] || "";
}

function ParseVersionTriple_(version_token) {
  const release = version_token.replace(/-dev\..*$/, "");
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(release);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function IsVersionAtLeast_(triple) {
  const min = ParseVersionTriple_(MIN_BUBBLE_CLI_VERSION);
  if (min === null) return false;  // constant itself unparseable — stay conservative
  for (let i = 0; i < 3; i++) {
    if (triple[i] !== min[i]) return triple[i] > min[i];
  }
  return true;
}

async function ProbePiOnce_(pi_cli_path, deps) {
  try {
    return await new Promise((resolve) => RunPiProbe_(pi_cli_path, deps, resolve));
  } catch (err) {
    deps.warn(`[cli-capability] pi probe threw: ${err?.message || err}`);
    return { bubble: false, raw_version: "", probe_status: "spawn_error" };
  }
}

function RunPiProbe_(pi_cli_path, deps, resolve) {
  const child = SpawnVersionProbe_(deps, pi_cli_path);
  let stdout = "";
  let settled = false;
  const timer_id = deps.setTimeout_(() => {
    if (settled) return;
    settled = true;
    KillProcessGroup_(child, deps);
    deps.warn(`[cli-capability] pi probe timed out after ${deps.timeout_ms}ms`);
    resolve({ bubble: false, raw_version: "", probe_status: "timeout" });
  }, deps.timeout_ms);
  if (child.stdout) {
    child.stdout.on("data", (chunk) => {
      stdout += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
  }
  // Drain stderr so backpressure can never wedge a chatty-but-failing pi.
  if (child.stderr) child.stderr.on("data", () => {});
  child.on("error", (err) => {
    if (settled) return;
    settled = true;
    deps.clearTimeout_(timer_id);
    deps.warn(`[cli-capability] pi probe spawn failed: ${err?.code || err?.message || err}`);
    resolve({ bubble: false, raw_version: "", probe_status: "spawn_error" });
  });
  // `close` (not `exit`) fires after the stdio streams drained, so `stdout`
  // is complete for a print-and-exit CLI.
  child.on("close", (code) => {
    if (settled) return;
    settled = true;
    deps.clearTimeout_(timer_id);
    const caps = PiCapsFromVersionOutput_(code, stdout);
    if (!caps.bubble) {
      deps.warn(
        `[cli-capability] pi probe failed: `
        + ProbeFailureReason_(code, stdout, MIN_PI_BUBBLE_VERSION),
      );
    }
    resolve(caps);
  });
}

function PiCapsFromVersionOutput_(exit_code, stdout) {
  if (exit_code !== 0) return { bubble: false, raw_version: "", probe_status: "bad_output" };
  const version_token = FirstVersionToken_(stdout);
  if (version_token === "") return { bubble: false, raw_version: "", probe_status: "bad_output" };
  const triple = ParseVersionTriple_(version_token);
  if (triple === null) return { bubble: false, raw_version: "", probe_status: "bad_output" };
  return { bubble: IsPiVersionAtLeast_(triple), raw_version: version_token, probe_status: "ok" };
}

function IsPiVersionAtLeast_(triple) {
  const min = ParseVersionTriple_(MIN_PI_BUBBLE_VERSION);
  if (min === null) return false;  // constant itself unparseable — stay conservative
  for (let i = 0; i < 3; i++) {
    if (triple[i] !== min[i]) return triple[i] > min[i];
  }
  return true;
}
