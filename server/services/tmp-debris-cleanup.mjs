// web/server/services/tmp-debris-cleanup.mjs
//
// Startup cleanup for stale atomic-write tmp debris (issue #89).
//
// Atomic writes unlink their tmp on handled failures, but a hard crash / kill
// between open and rename leaves the tmp file behind. Known pid-bearing tmp
// naming shapes:
//   - session-store WriteNow_/WriteNowSync_ (current):
//       <file>.tmp.<pid>.<gen>.<hex8>
//   - session-store pre-#253 (legacy shape still present on disk):
//       <file>.tmp.<pid>
//   - session-migration / container-home-adoption:
//       <file>.tmp.<pid>.<uuid>
//   - gen0-migration:
//       <file>.tmp.<pid>.<hex8>
//
// Bare `.tmp` shapes (no pid: session-storage TruncateHead raw.log.tmp,
// transcript-mirror meta.json.tmp / snapshot .jsonl.tmp) are intentionally NOT
// touched: they carry no liveness signal, so a concurrent writer could still
// own them.
//
// Safety rules:
//   1. Only match exact known tmp shapes anchored on the authoritative file
//      name (never other files, backups, corrupt-* dumps, or arbitrary .tmp).
//   2. Only delete when the authoritative file exists — a tmp with no base
//      file may be the only copy of data and is left for manual recovery.
//   3. Skip tmp paths currently in flight in this process (shared inflight
//      registry) so an in-progress write never loses its tmp.
//   4. Skip tmp files whose pid belongs to a live process: another server
//      instance may be mid-write. Dead-pid files are crash debris.
//      (pid === process.pid is our own stale file unless registered in flight.)
//   5. Never throws — cleanup failure must not block boot.

import { existsSync, lstatSync, readdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const INFLIGHT_TMP_PATHS_ = new Set();

export function MarkTmpInFlight_(path) {
  INFLIGHT_TMP_PATHS_.add(path);
}

export function UnmarkTmpInFlight_(path) {
  INFLIGHT_TMP_PATHS_.delete(path);
}

export function IsTmpInFlight_(path) {
  return INFLIGHT_TMP_PATHS_.has(path);
}

function EscapeRegExp_(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const HEX8 = "[0-9a-f]{8}";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * Build the anchored tmp-name matcher for an authoritative file name.
 * Capturing group 1 is the writer pid.
 */
export function BuildTmpDebrisRegExp_(file_name) {
  const escaped = EscapeRegExp_(file_name);
  return new RegExp(
    `^${escaped}\\.tmp\\.(\\d+)` +
    `(?:\\.\\d+\\.${HEX8}|\\.${HEX8}|\\.${UUID})?$`,
  );
}

export function IsPidAlive_(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = exists but not ours → conservatively treat as alive.
    return err?.code === "EPERM";
  }
}

/**
 * Delete matching tmp names in `dir` for the anchors, updating stats.
 * `names` is the already-read directory listing (one readdir per dir).
 */
function SweepNames_(dir, names, anchors, stats, opts) {
  const is_alive_fn = typeof opts.is_alive_fn === "function" ? opts.is_alive_fn : IsPidAlive_;
  for (const name of names) {
    let match_anchor = null;
    let match = null;
    for (const anchor of anchors) {
      const m = anchor.name_re.exec(name);
      if (m) { match_anchor = anchor; match = m; break; }
    }
    if (!match_anchor) continue;
    if (!match_anchor.base_exists) continue;
    const tmp_path = join(dir, name);
    if (IsTmpInFlight_(tmp_path)) {
      stats.skipped += 1;
      continue;
    }
    const pid = Number(match[1]);
    if (pid !== process.pid && is_alive_fn(pid)) {
      stats.skipped += 1;
      continue;
    }
    let st;
    try {
      st = lstatSync(tmp_path);
    } catch (err) {
      if (err?.code === "ENOENT") { stats.skipped += 1; continue; }
      stats.failed += 1;
      continue;
    }
    if (!st.isFile() || st.isSymbolicLink()) {
      stats.skipped += 1;
      continue;
    }
    try {
      unlinkSync(tmp_path);
      stats.removed += 1;
      stats.bytes += st.size;
    } catch (err) {
      if (err?.code === "ENOENT") stats.skipped += 1;
      else stats.failed += 1;
    }
  }
}

/**
 * Delete stale tmp debris for one authoritative file in its directory.
 *
 * @param {string} file_path — authoritative file path (e.g. <data_dir>/sessions.json)
 * @param {{
 *   is_alive_fn?: (pid:number)=>boolean,
 *   log_label?: string,
 *   quiet?: boolean,
 * }} [opts]
 * @returns {{removed:number, bytes:number, skipped:number, failed:number}}
 */
export function CleanupStaleTmpDebris_(file_path, opts = {}) {
  const stats = { removed: 0, bytes: 0, skipped: 0, failed: 0 };
  try {
    const dir = dirname(file_path);
    const anchor = {
      name_re: BuildTmpDebrisRegExp_(basename(file_path)),
      // No authoritative file: a stray tmp may be the only copy of the data.
      // Leave everything for manual recovery.
      base_exists: existsSync(file_path),
    };
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return stats;
    }
    SweepNames_(dir, names, [anchor], stats, opts);
    if (!opts.quiet && stats.removed > 0) {
      const label = opts.log_label || "[tmp-cleanup]";
      console.log(`${label} cleaned ${stats.removed} stale tmp file(s) (${stats.bytes} bytes) for ${file_path}`);
    }
  } catch (err) {
    console.warn(`[tmp-cleanup] cleanup failed for ${file_path} (non-fatal): ${err.message}`);
  }
  return stats;
}

/**
 * Sweep `<data_dir>/sessions/<id>/` for per-session tmp debris (raw.log /
 * structured.log atomic writes). Retention policy is out of scope — this only
 * removes known pid-bearing tmp shapes. Never throws.
 *
 * @param {string} data_dir
 * @param {{is_alive_fn?: (pid:number)=>boolean, log_label?: string}} [opts]
 */
export function CleanupSessionDirTmpDebris_(data_dir, opts = {}) {
  const stats = {
    removed: 0, bytes: 0, skipped: 0, failed: 0,
    sessions_scanned: 0, sessions_cleaned: 0,
  };
  try {
    const root = join(data_dir, "sessions");
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      return stats;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const session_dir = join(root, entry.name);
      try {
        if (!lstatSync(session_dir).isDirectory()) continue;
      } catch {
        continue;
      }
      stats.sessions_scanned += 1;
      let names;
      try {
        names = readdirSync(session_dir);
      } catch {
        continue;
      }
      const before = stats.removed;
      const anchors = [
        { name_re: BuildTmpDebrisRegExp_("raw.log"), base_exists: existsSync(join(session_dir, "raw.log")) },
        { name_re: BuildTmpDebrisRegExp_("structured.log"), base_exists: existsSync(join(session_dir, "structured.log")) },
      ];
      SweepNames_(session_dir, names, anchors, stats, opts);
      if (stats.removed > before) stats.sessions_cleaned += 1;
    }
    if (stats.removed > 0) {
      const label = opts.log_label || "[session-storage]";
      console.log(
        `${label} cleaned ${stats.removed} stale tmp file(s) (${stats.bytes} bytes) ` +
        `across ${stats.sessions_cleaned} session dir(s) (scanned ${stats.sessions_scanned})`,
      );
    }
  } catch (err) {
    console.warn(`[tmp-cleanup] session-dir cleanup failed (non-fatal): ${err.message}`);
  }
  return stats;
}