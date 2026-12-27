// web/server/services/server-build-id.mjs

/**
 * Attach-overhaul MR-A (spec §6.6, Y3): server-side build fingerprint.
 *
 * Old-tab immunity needs a like-for-like comparison anchor. server-hello's
 * `version` is the suite version ("1.0.83") — a different value domain from
 * any client build fingerprint, so comparing them never matches (spec-review
 * Y3). Instead the server computes a fingerprint of its OWN client dist at
 * boot and sends it as the additive `build_id` field in server-hello. The
 * client compares server build_id across hellos (first vs latest) — same
 * domain, so the comparison is meaningful.
 *
 * Fingerprint = sha256 over sorted (filename, size) pairs of all .js files
 * in the dist tree. Vite contenthash filenames already encode content, so
 * filename+size is a stable dist identity without reading file contents
 * (zero IO pressure on large dists — review_focus in the plan).
 *
 * Never throws: missing/empty/unreadable dist → null (test environments,
 * bare runs) — a null build_id means the client banner can never fire
 * (absent-gate, spec §6.6).
 */

import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

function CollectJsFiles_(dir, root, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // unreadable dir → skip (never throw)
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      CollectJsFiles_(full, root, out);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      let size;
      try {
        size = statSync(full).size;
      } catch {
        continue; // raced away — skip
      }
      out.push({ rel: relative(root, full).split("\\").join("/"), size });
    }
  }
}

export function ComputeServerBuildId_(client_dist_dir) {
  if (typeof client_dist_dir !== "string" || client_dist_dir.length === 0) {
    return null;
  }
  const files = [];
  try {
    CollectJsFiles_(client_dist_dir, client_dist_dir, files);
  } catch {
    return null;
  }
  if (files.length === 0) return null; // empty/missing dist → null
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const aggregate = files.map((f) => `${f.rel}:${f.size}`).join("|");
  return createHash("sha256").update(aggregate).digest("hex").slice(0, 12);
}
