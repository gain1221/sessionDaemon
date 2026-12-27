// web/server/services/auto-update-spawn-helpers.mjs
//
// Pure spawn/trampoline guard helpers for the auto-update installer. These are
// kept outside the installer state machine so they can be tested and evolved
// without touching countdown, gate, watchdog, or process-exit semantics.

import { readFileSync, mkdirSync, writeFileSync, rmSync, statfsSync } from "node:fs";
import { resolve, basename } from "node:path";
import { tmpdir } from "node:os";

export const MIN_FREE_BYTES_FOR_SPAWN = 500 * 1024 * 1024;  // 500 MB
export const SPAWN_COOLDOWN_MS = 5 * 60_000;  // 5 minutes

/** Refuse to spawn when /tmp is dangerously full. Fail-open (ok=true,
 *  unknown=true) on any error — the leak-prevention safety net is in
 *  the trampoline cleanup paths, not here. */
export function CheckTmpCapacity_(path, opts = {}) {
  const fn = opts.statfs_fn || statfsSync;
  try {
    const s = fn(path);
    const bavail = typeof s.bavail === "bigint" ? Number(s.bavail) : Number(s.bavail || 0);
    const bsize = typeof s.bsize === "bigint" ? Number(s.bsize) : Number(s.bsize || 0);
    const free_bytes = bavail * bsize;
    return { ok: free_bytes >= MIN_FREE_BYTES_FOR_SPAWN, free_bytes, unknown: false };
  } catch (err) {
    return { ok: true, free_bytes: 0, unknown: true, error: err.message };
  }
}

/** Where to mkdtempSync trampoline tmp dirs. Default ~/.cache/sessionDae-autoupdate/tmp
 *  (on /home — usually plenty of space). Falls back to os.tmpdir() if home is
 *  unavailable (e.g. minimal containers). Override via SESSIONDAE_AUTOUPDATE_STAGING
 *  env (used by tests / advanced users). */
export function ResolveStagingRoot_(opts = {}) {
  const env = opts.env || process.env;
  if (env.SESSIONDAE_AUTOUPDATE_STAGING) return env.SESSIONDAE_AUTOUPDATE_STAGING;
  const home = opts.home_dir;
  if (!home || typeof home !== "string") return tmpdir();
  return resolve(home, ".cache", "sessionDae-autoupdate", "tmp");
}

/** Refuse to spawn when last spawn happened < 5 min ago. Mitigates supervisor
 *  restart storms (s41 incident: leak rate would be capped at 1 dir / 5 min
 *  even if every other safety net failed). State persisted on disk because
 *  the parent process exits between spawns. */
export function CheckSpawnCooldown_(state_dir, opts = {}) {
  const now_fn = opts.now_fn || Date.now;
  // User-initiated installs bypass the cool-down (which only caps automatic
  // trampoline storms). The timestamp is still refreshed below so the cap
  // keeps protecting subsequent automatic spawns after a user install.
  const bypass = opts.bypass === true;
  const ts_path = resolve(state_dir, "last_spawn_ts");
  let last = 0;
  try {
    const raw = readFileSync(ts_path, "utf-8").trim();
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) last = n;
  } catch { /* no prior spawn */ }
  const now = now_fn();
  if (!bypass && last > 0 && now - last < SPAWN_COOLDOWN_MS) {
    return { ok: false, wait_ms: SPAWN_COOLDOWN_MS - (now - last) };
  }
  // Update timestamp BEFORE returning ok so concurrent callers see the
  // updated value. Best-effort write; failure does not block spawn.
  try { mkdirSync(state_dir, { recursive: true }); writeFileSync(ts_path, String(now)); } catch {}
  return { ok: true };
}

/** Best-effort recursive remove of a tmp dir created by DefaultSpawnTrampoline_.
 *  Validates basename pattern as defense-in-depth — if a caller ever passes
 *  the wrong path, we refuse to delete anything outside our naming convention.
 *  Tolerates null / missing — must not throw, callers use it in catch blocks. */
export function CleanupSpawnTmpDir_(tmp) {
  if (!tmp || typeof tmp !== "string") return;
  if (!/^sessionDae-update-/.test(basename(tmp))) return;
  try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

/** Unit-managed install detection (spec §4.1). Returns true iff this
 *  process is running inside the sessionDae.service systemd user unit
 *  (cgroup v2 path or v1 systemd-controller line contains the unit name).
 *  Pure function — platform + cgroup content are injectable for tests.
 *  Decision rationale (spec §9 #8): cgroup content is the truth source
 *  for "will web exit trigger cgroup kill of our child processes?". */
export function IsUnitManagedInstall_(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== "linux") return false;
  const cgroup_fn = opts.cgroup_fn || ReadSelfCgroup_;
  let content;
  try { content = cgroup_fn(); }
  catch { return false; }
  if (typeof content !== "string") return false;
  return content.includes("sessionDae.service");
}

function ReadSelfCgroup_() {
  // /proc/self/cgroup on linux; one controller per line. v2 lines look like
  // `0::/user.slice/user-1000.slice/user@1000.service/sessionDae.service`.
  // v1 systemd controller line: `8:devices:/user.slice/.../sessionDae.service`.
  return readFileSync("/proc/self/cgroup", "utf-8");
}
