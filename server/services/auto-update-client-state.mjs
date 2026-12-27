// web/server/services/auto-update-client-state.mjs
//
// Read-only/small state helpers for the web-side auto-update client. Keep
// download/check orchestration in auto-update-client.mjs; this module only owns
// local state-file parsing and snapshot assembly.

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseMeta_, ExtractInstalledVersion_ } from "./auto-update-client.mjs";

export function ReadCurrentVersion_({ installed_version_file, version_file }) {
  // Only consult the installed VERSION when the path was explicitly provided.
  // Callers without a resolved install path (tests, dev runtimes) pass null;
  // falling back to cwd-relative resolution silently picks up a sibling
  // project's VERSION and reports the wrong suite version.
  if (installed_version_file) {
    try {
      const installed = ExtractInstalledVersion_(readFileSync(installed_version_file, "utf-8"));
      if (installed) return installed;
    } catch { /* fall back to legacy autoupdate state */ }
  }
  try {
    return ExtractInstalledVersion_(readFileSync(version_file, "utf-8"));
  } catch { return null; }
}

/**
 * Semantic version comparison for X.Y.Z numeric release strings.
 *
 * Returns 1 if `local` is newer than `remote`, -1 if older, 0 if equal.
 *
 * If either side is not a pure 3-segment dotted-numeric string (pre-release
 * tags, different arity, or null), we cannot safely do semantic comparison —
 * fall back to string comparison so any difference surfaces as ±1 and a
 * missing version never reports as "equal" (which would silently suppress a
 * legitimate update).
 *
 * Why: the autoupdate client used to only compare version strings for
 * equality. When local was 0.0.113 (installed via package-all.sh) but the
 * server advertised 0.0.112, "112" !== "113" → kept staging 112 →
 * download/trampoline/cleanup death loop. CompareVersions_ lets the caller
 * detect "local already newer" and skip staging instead of downgrading.
 */
export function CompareVersions_(local, remote) {
  if (local == null || remote == null || local === "" || remote === "") {
    return local === remote ? 0 : (local < remote ? -1 : 1);
  }
  const la = String(local).split(".");
  const ra = String(remote).split(".");
  if (la.length !== 3 || ra.length !== 3) {
    return local === remote ? 0 : (local < remote ? -1 : 1);
  }
  if (!la.every((s) => /^\d+$/.test(s)) || !ra.every((s) => /^\d+$/.test(s))) {
    return local === remote ? 0 : (local < remote ? -1 : 1);
  }
  for (let i = 0; i < 3; i++) {
    const li = Number(la[i]);
    const ri = Number(ra[i]);
    if (li > ri) return 1;
    if (li < ri) return -1;
  }
  return 0;
}

// ── Trampoline-failure circuit breaker ───────────────────────────────
//
// When a staged tarball is corrupt (truncated, bad inner layout), the
// trampoline exits 6 (tar -xzf failed) or 7 (no install.sh), wipes staging,
// and the next autoupdate tick re-downloads + re-fails — forever. The death
// loop only stops when the server publishes a different version. This breaker
// counts consecutive failures per remote_version and refuses to re-stage
// after CIRCUIT_BREAKER_THRESHOLD attempts.
//
// State file: <state_dir>/<FAIL_STATE_FILE_NAME>, two lines:
//   <remote_version>
//   <count>
// Keyed by remote_version so a new server-side publish auto-resets.

export const CIRCUIT_BREAKER_THRESHOLD = 3;
export const FAIL_STATE_FILE_NAME = "trampoline_fail";

// Trampoline exit codes that count toward the breaker. exit 8 (install.sh
// logic failure) is deliberately excluded — bytes are good, re-downloading
// is pointless but shouldn't burn the breaker (see trampoline.mjs comment).
const TRAMPOLINE_FAIL_EXITS = new Set([6, 7]);

/**
 * Read the persisted failure state. Returns {version, count} or a zero
 * state when the file is missing/corrupt. Never throws.
 */
export function ReadFailState_(state_dir) {
  try {
    const path = resolve(state_dir, FAIL_STATE_FILE_NAME);
    if (!existsSync(path)) return { version: null, count: 0 };
    const text = readFileSync(path, "utf-8");
    const lines = text.split("\n");
    const version = (lines[0] || "").trim() || null;
    const raw_count = parseInt((lines[1] || "0").trim(), 10);
    const count = Number.isFinite(raw_count) && raw_count > 0 ? raw_count : 0;
    return { version, count };
  } catch {
    return { version: null, count: 0 };
  }
}

/**
 * Returns true if the autoupdate client should skip staging for this
 * remote_version (breaker tripped). Failures recorded against a different
 * version do not count — server-side publish auto-resets.
 */
export function ShouldSkipDueToFailures_({ remote_version, fail_state }) {
  if (!fail_state || !remote_version) return false;
  if (fail_state.version !== remote_version) return false;
  return fail_state.count >= CIRCUIT_BREAKER_THRESHOLD;
}

/**
 * Record a trampoline outcome. exit 6/7 increment the counter for
 * remote_version; exit 0 resets it; other exits (8 install-logic failure,
 * network errors, etc.) leave the state untouched. Version changes reset
 * the counter to a fresh single failure on the new version. Never throws.
 */
export function RecordTrampolineOutcome_({ state_dir, remote_version, exit_code }) {
  if (!state_dir || !remote_version) return;
  try {
    const path = resolve(state_dir, FAIL_STATE_FILE_NAME);
    const prev = ReadFailState_(state_dir);
    let next_version = prev.version;
    let next_count = prev.count;
    if (exit_code === 0) {
      // Success — clear state entirely so the breaker doesn't linger.
      next_count = 0;
      next_version = remote_version;
    } else if (TRAMPOLINE_FAIL_EXITS.has(exit_code)) {
      // Version changed → start counting the new version from 1.
      if (prev.version !== remote_version) {
        next_version = remote_version;
        next_count = 1;
      } else {
        next_count = prev.count + 1;
      }
    } else {
      // exit 8 / unknown → leave state untouched (return early).
      return;
    }
    writeFileSync(path, `${next_version}\n${next_count}\n`);
  } catch {
    /* best-effort: never throw from a state write */
  }
}

export function ReadStagedMeta_({ project_staging }) {
  try {
    const meta_path = resolve(project_staging, "meta");
    if (!existsSync(meta_path)) return null;
    return ParseMeta_(readFileSync(meta_path, "utf-8"));
  } catch { return null; }
}

export function StagedAt_({ project_staging }) {
  try {
    const meta_path = resolve(project_staging, "meta");
    return existsSync(meta_path) ? statSync(meta_path).mtimeMs : 0;
  } catch { return 0; }
}

export function BuildSnapshot_({ project_id, host, current_version, staged_meta, staged_at, last_check_at }) {
  return {
    enabled: true,
    project: project_id,
    hostname: host,
    current_version,
    staged: staged_meta ? {
      version: staged_meta.remote_version,
      artifact: staged_meta.artifact_name,
      staged_at,
    } : null,
    last_check_at,
  };
}
