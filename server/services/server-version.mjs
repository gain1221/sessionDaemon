// web/server/services/server-version.mjs
//
// The installed-version source of truth (spec §4.4). Two callers share it:
// index.mjs (server-hello + auto-update) and the boot-time settings
// migration gate — ONE candidate-path table, so the two can never drift.
//
// ExtractInstalledVersion_ moved here from auto-update-client.mjs
// (spec §7: 版本串解析下沉,auto-update-client.mjs 反向 import) so the
// version-string parsing has a single source. The re-export in
// auto-update-client.mjs keeps auto-update-client-state.mjs's import path
// valid (it imports ExtractInstalledVersion_ from ./auto-update-client.mjs).

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** The suite version when nothing resolvable is on disk. */
export const UNKNOWN_VERSION = "unknown";

/**
 * Extract a version string from a VERSION-file body.
 * - "suite: 1.0.76"  → "1.0.76"
 * - "1.0.76"         → "1.0.76"
 * - "" / non-string  → null
 *
 * Moved verbatim from auto-update-client.mjs (behavior unchanged).
 */
export function ExtractInstalledVersion_(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const suite_match = trimmed.match(/^\s*suite:\s*(\S+)/m);
  if (suite_match) return suite_match[1];
  return trimmed.split(/\r?\n/)[0].trim() || null;
}

/**
 * Resolve the installed suite version.
 *
 * Candidate order (identical to the block index.mjs used to inline):
 *   1. <server_dir>/../../VERSION
 *   2. <server_dir>/../../../VERSION
 *   3. <effective_home>/.autoupdate-client/sessionDae-submodule.version
 *
 * Never throws — a bad server_dir / unreadable file degrades to "unknown".
 *
 * @param {{server_dir?: string, effective_home?: string}} args
 * @returns {string} the version string, or "unknown"
 */
export function ResolveServerVersion_({ server_dir, effective_home } = {}) {
  try {
    const candidates = [
      resolve(server_dir, "../../VERSION"),
      resolve(server_dir, "../../../VERSION"),
      resolve(effective_home, ".autoupdate-client", "sessionDae-submodule.version"),
    ];
    for (const p of candidates) {
      if (!existsSync(p)) continue;
      const v = ExtractInstalledVersion_(readFileSync(p, "utf-8"));
      if (v) return v;
    }
  } catch { /* ignore */ }
  return UNKNOWN_VERSION;
}

/** This stamp comes from the packaged VERSION on Unix and Windows, not from
 * the updater's claimed version or the mutable git checkout on the host. */
export function ResolveServerBuild_({ server_dir } = {}) {
  try {
    for (const relative of ["../../VERSION", "../../../VERSION"]) {
      const path = resolve(server_dir, relative);
      if (!existsSync(path)) continue;
      return /^repo_sha:[ \t]*([0-9a-f]{7,40})[ \t]*\r?$/m.exec(readFileSync(path, "utf8"))?.[1];
    }
  } catch { /* Development and legacy installs can lack a build stamp. */ }
}
