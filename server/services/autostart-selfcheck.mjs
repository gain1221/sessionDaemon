// web/server/services/autostart-selfcheck.mjs
//
// 支柱 5 (spec docs/superpowers/specs/2026-10-22-update-no-lost-machine-design.md §4.5):
// boot-time self-check of the autostart registration.
//
// The invariant the next launch depends on is "registration item exists AND
// points at the recovery anchor AND the anchor script exists" — NOT "is the
// service running". So we inspect registration FILES / task definitions only.
//
// IRON RULE: the service is live while this runs. Repair must be registration
// file writes ONLY, delegated to the shared registration script in --write-only
// mode. NEVER launchctl bootstrap/kickstart, systemctl restart or
// Start-ScheduledTask here — any runtime op would kill in-flight WS connections
// and PTY sessions. The runtime effect lands on the next login/reboot, which is
// exactly what this check guarantees.
//
// Every entry point degrades to a value; nothing here may block boot.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

// Anchor / registration constants — MUST match scripts/installer/register-autostart.sh
// and register-autostart.ps1 (relocated across-language structure pin lives in
// the installer verification suite).
export const AUTOSTART_ANCHOR_REL_DIR = ".local/share/sessionDae-anchor";
export const AUTOSTART_ANCHOR_SCRIPT_NAME = "sessionDae-launcher.sh";
export const AUTOSTART_ANCHOR_PS1_NAME = "sessionDae-launcher.ps1";
export const AUTOSTART_REGISTER_SCRIPT_NAME = "register-autostart.sh";
export const AUTOSTART_REGISTER_PS1_NAME = "register-autostart.ps1";
export const AUTOSTART_DATA_DIR_NAME = "sessionDae";
export const AUTOSTART_LABEL = "com.sessionDae.web";
export const AUTOSTART_TASK_NAME = "SessionDaemonWeb";

export function ResolveAutostartPaths_({
  effective_home, install_dir, platform = process.platform, localappdata = process.env.LOCALAPPDATA,
}) {
  // Windows DataDir = %LOCALAPPDATA%\sessionDae (spec §4.3.1 Q3, install.ps1 L49-53):
  // anchor + register script live OUTSIDE the install dir (which the updater swaps).
  const is_win = platform === "win32";
  const anchor_dir = is_win
    ? resolve(localappdata || resolve(effective_home, "AppData", "Local"), AUTOSTART_DATA_DIR_NAME)
    : resolve(effective_home, AUTOSTART_ANCHOR_REL_DIR);
  return {
    anchor_dir,
    anchor_script: resolve(anchor_dir, is_win ? AUTOSTART_ANCHOR_PS1_NAME : AUTOSTART_ANCHOR_SCRIPT_NAME),
    register_script: resolve(install_dir, is_win ? AUTOSTART_REGISTER_PS1_NAME : AUTOSTART_REGISTER_SCRIPT_NAME),
    plist_path: resolve(effective_home, "Library/LaunchAgents", `${AUTOSTART_LABEL}.plist`),
    unit_path: resolve(effective_home, ".config/systemd/user/sessionDae.service"),
    vbs_path: resolve(install_dir, "bin/sessionDae-hidden.vbs"),
    task_name: AUTOSTART_TASK_NAME,
  };
}

/** Pure check: registration exists + points at the anchor + anchor script exists. Returns {ok, reason}. Never throws. */
export function CheckAutostartRegistration_(paths, {
  platform, exists_fn = existsSync, read_fn = (p) => readFileSync(p, "utf8"), spawn_sync_fn = spawnSync,
} = {}) {
  try {
    if (platform === "win32") {
      if (!exists_fn(paths.anchor_script)) return { ok: false, reason: "anchor_missing" };
      // timeout: a wedged Task Scheduler must not block boot (iron rule: nothing here blocks).
      const q = spawn_sync_fn("schtasks", ["/query", "/tn", paths.task_name],
        { windowsHide: true, timeout: 5000 });
      if (!q || q.status !== 0) return { ok: false, reason: "task_missing" };
      if (!exists_fn(paths.vbs_path)) return { ok: false, reason: "vbs_missing" };
      const vbs = read_fn(paths.vbs_path);
      if (!vbs.includes(AUTOSTART_ANCHOR_PS1_NAME)) return { ok: false, reason: "vbs_points_elsewhere" };
      return { ok: true, reason: "ok" };
    }
    if (platform === "darwin") {
      if (!exists_fn(paths.plist_path)) return { ok: false, reason: "plist_missing" };
      if (!exists_fn(paths.anchor_script)) return { ok: false, reason: "anchor_missing" };
      if (!read_fn(paths.plist_path).includes(paths.anchor_script)) return { ok: false, reason: "plist_points_elsewhere" };
      return { ok: true, reason: "ok" };
    }
    // linux host (also the conservative default for other unixes)
    if (!exists_fn(paths.unit_path)) return { ok: false, reason: "unit_missing" };
    if (!exists_fn(paths.anchor_script)) return { ok: false, reason: "anchor_missing" };
    if (!read_fn(paths.unit_path).includes(`ExecStart=${paths.anchor_script}`)) return { ok: false, reason: "unit_points_elsewhere" };
    return { ok: true, reason: "ok" };
  } catch (err) {
    return { ok: false, reason: `check_threw:${err?.message || err}` };
  }
}

/** Check → missing / legacy target → idempotent overwrite registration (files only, zero runtime ops). Never throws. */
export function EnsureAutostartRegistration_({
  platform = process.platform, effective_home, install_dir,
  localappdata = process.env.LOCALAPPDATA,
  is_container = false, exists_fn = existsSync, read_fn = (p) => readFileSync(p, "utf8"),
  spawn_sync_fn = spawnSync, log_fn = console,
} = {}) {
  if (is_container) return { ok: true, action: "skipped", reason: "container" };
  if (!effective_home || !install_dir) return { ok: false, action: "skipped", reason: "no_paths" };
  const node_bin = resolve(install_dir, "bin", platform === "win32" ? "node.exe" : "node");
  if (!exists_fn(node_bin)) return { ok: true, action: "skipped", reason: "not_installed_layout" };
  const paths = ResolveAutostartPaths_({ effective_home, install_dir, platform, localappdata });
  try {
    const before = CheckAutostartRegistration_(paths, { platform, exists_fn, read_fn, spawn_sync_fn });
    if (before.ok) return { ok: true, action: "ok", reason: before.reason };
    if (!exists_fn(paths.register_script)) {
      return { ok: false, action: "repair_failed", reason: `register_script_missing (${before.reason})` };
    }
    const argv = platform === "win32"
      ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", paths.register_script, "-WriteOnly",
         "-InstallDir", install_dir, "-DataDir", paths.anchor_dir, "-TaskName", paths.task_name]
      : ["--write-only", "--install-home", effective_home, "--install-dir", install_dir,
         "--anchor-dir", paths.anchor_dir];
    const cmd = platform === "win32" ? "powershell.exe" : "/bin/sh";
    const res = spawn_sync_fn(cmd, platform === "win32" ? argv : [paths.register_script, ...argv],
      { timeout: 20000, windowsHide: true });
    if (!res || res.status !== 0) {
      return { ok: false, action: "repair_failed", reason: `spawn_status=${res && res.status}` };
    }
    const after = CheckAutostartRegistration_(paths, { platform, exists_fn, read_fn, spawn_sync_fn });
    return after.ok
      ? { ok: true, action: "registered", reason: before.reason }
      : { ok: false, action: "repair_failed", reason: `still_bad:${after.reason}` };
  } catch (err) {
    try { log_fn.warn(`[server] autostart self-check failed: ${err?.message || err}`); } catch { /* never block boot */ }
    return { ok: false, action: "repair_failed", reason: String(err?.message || err) };
  }
}