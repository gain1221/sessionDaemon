// web/server/services/orphan-trampoline-gc.mjs
//
// One-shot orphan GC for /tmp/sessionDae-update-* leftover from buggy autoupdate
// versions <= 0.0.91. Five-guard signature check ensures we only delete dirs
// that are unambiguously ours and unambiguously orphaned. No timer / cron —
// runs once per server boot (web/server/index.mjs).
//
// Iron rule (CLAUDE.md): never touch persistent layout. This module only
// looks at /tmp (or whatever scan_root the caller passes); no session-store /
// scrollback / teams interaction.

import { readdirSync, statSync, existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { execFile as ExecFileForHandoff_ } from "node:child_process";

const NAME_RE = /^sessionDae-update-[A-Za-z0-9]{6}$/;
const REQUIRED_FILES = ["state.json", "trampoline.mjs", "node"];
const MIN_AGE_MS = 10 * 60_000;
const DEFAULT_SCAN_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_DIRS = 5000;

function ResolveTimeoutMs_(env) {
  const raw = env.SESSIONDAE_AUTOUPDATE_GC_TIMEOUT_MS;
  if (raw == null || raw === "") return DEFAULT_SCAN_TIMEOUT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SCAN_TIMEOUT_MS;
}

function ProcessExited_(pid) {
  if (typeof pid !== "number" || pid <= 0) return true;
  try { process.kill(pid, 0); return false; }
  catch { return true; }
}

/** Examines `scan_root` (e.g. /tmp), deletes only dirs that pass all 5 guards.
 *  Returns { deleted, skipped, examined, disabled, errors }.
 *
 *  Hooks (test-only):
 *    stat_fn(path) → { uid, mtimeMs }
 *    process_alive_fn(pid) → boolean
 *    env: object with SESSIONDAE_AUTOUPDATE_NO_GC / SESSIONDAE_AUTOUPDATE_GC_TIMEOUT_MS overrides
 *    max_dirs: soft cap
 *    timeout_ms: wall-clock cap
 */
export function CleanupOrphanTrampolineDirs_(scan_root, opts = {}) {
  const env = opts.env || process.env;
  if (env.SESSIONDAE_AUTOUPDATE_NO_GC === "1") {
    return { deleted: 0, skipped: 0, examined: 0, disabled: true, errors: 0 };
  }
  const stat_fn = opts.stat_fn || statSync;
  const alive_fn = opts.process_alive_fn || ((pid) => !ProcessExited_(pid));
  const max_dirs = typeof opts.max_dirs === "number" ? opts.max_dirs : DEFAULT_MAX_DIRS;
  const timeout_ms = typeof opts.timeout_ms === "number" ? opts.timeout_ms : ResolveTimeoutMs_(env);
  const own_uid = process.getuid ? process.getuid() : null;
  const own_pid = process.pid;

  let deleted = 0, skipped = 0, examined = 0, errors = 0;

  let entries;
  try { entries = readdirSync(scan_root); }
  catch { return { deleted: 0, skipped: 0, examined: 0, disabled: false, errors: 1 }; }

  const start = Date.now();
  for (const name of entries) {
    if (examined >= max_dirs) break;
    if (Date.now() - start > timeout_ms) break;
    if (!NAME_RE.test(name)) continue;
    examined += 1;
    const dir = resolve(scan_root, name);
    try {
      const st = stat_fn(dir);
      if (own_uid !== null && st.uid !== own_uid) { skipped += 1; continue; }
      let ok_files = true;
      for (const f of REQUIRED_FILES) {
        if (!existsSync(resolve(dir, f))) { ok_files = false; break; }
      }
      if (!ok_files) { skipped += 1; continue; }
      let state;
      try { state = JSON.parse(readFileSync(resolve(dir, "state.json"), "utf-8")); }
      catch { skipped += 1; continue; }
      if (!state || state.project_id !== "sessionDae-submodule") { skipped += 1; continue; }
      const pid = state.parent_pid;
      const parent_ok = (typeof pid === "number" && pid > 0 && (!alive_fn(pid) || pid === own_pid));
      if (!parent_ok) { skipped += 1; continue; }
      const age = Date.now() - (st.mtimeMs || 0);
      if (age < MIN_AGE_MS) { skipped += 1; continue; }
      try { rmSync(dir, { recursive: true, force: true }); deleted += 1; }
      catch { errors += 1; }
    } catch {
      errors += 1;
    }
  }

  return { deleted, skipped, examined, disabled: false, errors };
}

/** One-shot startup cleanup of residual Restart=no drop-in left by a
 *  crashed trampoline from old (<=1.0.64) autoupdate code. The new code
 *  never writes this drop-in, so any drop-in found at startup is a
 *  historical leak from a prior version (spec §4.3). Unconditional — no
 *  freshness/heartbeat judgment needed: there is no "live handoff" state
 *  anymore. Best-effort: never throws. daemon-reload does not affect the
 *  currently-running unit; it makes Restart=always re-take effect on the
 *  NEXT unit stop/restart. */
export function CleanupResidualSystemdHandoff_(home_dir, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== "linux") return { cleaned: false, reason: "non-linux" };
  if (!home_dir || typeof home_dir !== "string") return { cleaned: false, reason: "no-home" };
  const dropin_path = resolve(home_dir, ".config", "systemd", "user",
    "sessionDae.service.d", "autoupdate-handoff.conf");
  const exec_fn = opts.exec_fn || null;  // test injection; production uses ExecFileForHandoff_
  try {
    if (!existsSync(dropin_path)) return { cleaned: false, reason: "absent" };
    try { rmSync(dropin_path, { force: true }); }
    catch (err) { console.warn(`[server] residual drop-in rmSync failed: ${err.message}`); }
    // Best-effort daemon-reload (fire-and-forget, never throws).
    try {
      const fn = exec_fn || ExecFileForHandoff_;
      fn("systemctl", ["--user", "daemon-reload"], () => {});
    } catch (e) {
      console.warn(`[server] residual drop-in daemon-reload failed: ${e.message}`);
    }
    console.log(`[server] cleaned residual autoupdate-handoff drop-in at ${dropin_path}`);
    return { cleaned: true };
  } catch (err) {
    console.warn(`[server] residual drop-in cleanup threw: ${err.message}`);
    return { cleaned: false, reason: "error" };
  }
}
