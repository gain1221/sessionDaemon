// web/server/services/cwd-guard.mjs
//
// Boot-time process cwd guard (2026-11-12 autoupdate deleted-cwd incident).
//
// The autoupdate trampoline runs install.sh from its extracted temp directory
// and that directory is deleted afterwards. The container supervisor (and the
// server it launches) used to inherit that cwd — on Linux a process whose cwd
// was deleted can no longer spawn children that inherit cwd (ENOENT), which
// silently degraded the CLI capability probe and left every new session
// unstamped (gen-0 honest card). start.sh now cd's to INSTALL_DIR; this guard
// is the defense layer for any other launcher path and for processes that
// already booted with a doomed cwd.
//
// Never throws (runs on the startup path). Falls back to config.home_dir; if
// even that is unusable it only warns — the probe has its own tmpdir fallback.

/**
 * Ensure the process cwd is usable; recover to `home_dir` when it was deleted.
 * @param {string} home_dir — stable fallback directory (config.home_dir)
 * @param {{ cwd_fn?: () => string, chdir_fn?: (p: string) => void, warn?: (...a: unknown[]) => void }} [deps]
 * @returns {string} the effective cwd ("": recovery failed)
 */
export function EnsureUsableProcessCwd_(home_dir, deps = {}) {
  const cwd_fn = deps.cwd_fn ?? process.cwd;
  const chdir_fn = deps.chdir_fn ?? process.chdir;
  const warn = deps.warn ?? console.warn;

  try {
    return cwd_fn();
  } catch (err) {
    const reason = err?.code || err?.message || String(err);
    if (typeof home_dir === "string" && home_dir) {
      try {
        chdir_fn(home_dir);
        warn(`[server] process cwd was deleted (${reason}); chdir → ${home_dir}`);
        return home_dir;
      } catch (chdir_err) {
        warn(
          `[server] process cwd was deleted (${reason}) and chdir(${home_dir}) failed: `
          + `${chdir_err?.message || chdir_err}`,
        );
        return "";
      }
    }
    warn(`[server] process cwd was deleted (${reason}) and no fallback home_dir is available`);
    return "";
  }
}
