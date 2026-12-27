// web/server/services/zip-safe.mjs
//
// Shared ZIP-safety helpers used by both skill install and plugin install.
// Reject zip-slip, Unix symlinks, Windows drive-letter paths, and null bytes
// BEFORE any extraction. Flatten single-top-level-dir nesting when the
// caller-supplied marker file lives one directory deep.

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Validate every zip entry for zip-slip / symlink / Windows-path attacks
 *  BEFORE writing anything. Throws Error{status:400} on the first unsafe
 *  entry; the caller may then discard the staging dir without risk. */
export function ValidateZipEntries(zip) {
  for (const entry of zip.getEntries()) {
    // Symlink check MUST run before path checks: symlinks bypass the
    // ".." validator because they resolve at extraction time, not at
    // entry-name parse time.  Unix file-type bits live in the high 4
    // bits of the upper 16 of external attr; 0xA000 == S_IFLNK.
    const unix_mode = (entry.header.attr >>> 16) & 0xF000;
    if (unix_mode === 0xA000) {
      const e = new Error(`zip contains symlink: ${entry.entryName}`);
      e.status = 400;
      throw e;
    }
    // Reject Windows drive-letter paths even on POSIX — they can confuse
    // downstream tooling.  Check raw entryName before slash-normalising.
    if (/^[a-zA-Z]:[\\/]/.test(entry.entryName)) {
      const e = new Error(`Unsafe zip entry: ${entry.entryName}`);
      e.status = 400;
      throw e;
    }
    const name = entry.entryName.replace(/\\/g, "/");
    if (
      name === "" ||
      name.startsWith("/") ||
      name.includes("..") ||
      name.includes("\x00")
    ) {
      const e = new Error(`Unsafe zip entry: ${entry.entryName}`);
      e.status = 400;
      throw e;
    }
  }
}

/** If extraction produced a single top-level dir containing the marker file
 *  (relative path segments), return that subdir; otherwise return the
 *  original dir.  `marker_segments` is e.g. ["SKILL.md"] for skills or
 *  [".claude-plugin", "plugin.json"] for plugins. */
export function FlattenIfNested(dir, marker_segments = ["SKILL.md"]) {
  let entries;
  try { entries = readdirSync(dir); } catch { return dir; }
  if (entries.length !== 1) return dir;
  const sub = join(dir, entries[0]);
  try {
    if (statSync(sub).isDirectory() && existsSync(join(sub, ...marker_segments))) {
      return sub;
    }
  } catch { /* ignore */ }
  return dir;
}
