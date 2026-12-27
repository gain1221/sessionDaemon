// web/server/services/session-migration.mjs
//
// One-time, idempotent migration from the legacy ScrollbackManager file layout
// to per-session storage. The ScrollbackManager itself is gone — this module
// now does a raw byte copy only; render-time spinner filtering happens in
// services/session-snapshot.mjs.
//
// Design reference:
//   docs/superpowers/specs/2026-06-02-session-management-redesign-design.md §7
//
// Behavior:
//   - For each session in ctx.session_store.List(), check whether
//     {data_dir}/sessions/{id}/raw.log already exists with content. If so,
//     skip (idempotent re-run).
//   - Otherwise, source content from one of:
//       (a) {data_dir}/scrollback/{id}.log   — preferred (session-isolated)
//       (b) {workspace}/.sessionDae/scrollback.log  — legacy shared fallback
//   - Write the resulting bytes verbatim to the new path.
//
// Migration is async (fs.promises) so the event loop stays responsive for
// large installs (~50 sessions × 2MB each). The snapshot reader reads only
// from SessionStorage; an unmigrated session simply renders an empty tail
// until the next live Append populates raw.log.

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { IsSafeSessionId } from "./session-id.mjs";

async function SafeRegularFile_(path) {
  try {
    const st = await fs.lstat(path);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

async function SafeRegularFileUnderRoot_(root, path) {
  if (!IsInside_(root, path) || await HasSymlinkAncestor_(root, path)) return false;
  return SafeRegularFile_(path);
}

function IsInside_(root, path) {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !rel.includes(":"));
}

async function HasSymlinkAncestor_(root, path) {
  const resolved_root = resolve(root);
  const rel = relative(resolved_root, resolve(path));
  if (!rel || rel.startsWith("..") || rel.includes(":")) return false;

  let current = resolved_root;
  try {
    if ((await fs.lstat(current)).isSymbolicLink()) return true;
  } catch {
    return true;
  }
  for (const part of rel.split(/[/\\]+/).filter(Boolean).slice(0, -1)) {
    current = join(current, part);
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) return true;
    } catch {
      return true;
    }
  }
  return false;
}

async function SafeWorkspaceScrollback_(ctx, workspace, path) {
  if (!workspace || typeof workspace !== "string") return false;
  const workspace_root_config = ctx.config.factory_workspace_cwd || ctx.config.effective_home || ctx.config.home_dir;
  if (!workspace_root_config || typeof workspace_root_config !== "string") return false;
  const workspace_root = resolve(workspace_root_config);
  if (!IsInside_(workspace_root, workspace) || !IsInside_(workspace, path)) return false;
  try {
    const st = await fs.lstat(workspace);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  if (await HasSymlinkAncestor_(workspace, path)) return false;
  return SafeRegularFile_(path);
}

async function WriteFileAtomic_(path, content) {
  await fs.mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}.${randomUUID()}`;
  let handle;
  try {
    handle = await fs.open(tmp, "wx");
    await handle.writeFile(content);
    await handle.sync();
  } catch (err) {
    // A handled write/sync failure must unlink its tmp — otherwise it leaks
    // .tmp debris exactly like a crash.
    if (handle) { try { await handle.close(); } catch {} handle = null; }
    try { await fs.unlink(tmp); } catch {}
    throw err;
  } finally {
    if (handle) { try { await handle.close(); } catch {} }
  }
  try {
    await fs.rename(tmp, path);
  } catch (err) {
    try { await fs.unlink(tmp); } catch {}
    throw err;
  }
}

/**
 * Walk every session in the store and copy its legacy scrollback content
 * into the new per-session storage path.
 *
 * Idempotent: a second run is essentially a no-op (each session's stat check
 * short-circuits when the target already has content).
 *
 * @param {object} ctx — AppContext
 */
export async function MigrateLegacyScrollback(ctx) {
  const sessions = ctx.session_store.List();
  const total = sessions.length;
  let copied = 0;
  let skipped = 0;
  let missing = 0;

  for (const session of sessions) {
    if (!IsSafeSessionId(session.id)) {
      skipped += 1;
      console.warn(`[migration] skipped unsafe session id ${JSON.stringify(session.id)}`);
      continue;
    }
    const new_path = join(ctx.config.data_dir, "sessions", session.id, "raw.log");

    // Skip if target already populated (idempotent re-run).
    try {
      const st = await fs.stat(new_path).catch(() => null);
      if (st && st.size > 0) {
        skipped += 1;
        continue;
      }
    } catch {
      // fall through and attempt migration
    }

    // Source candidates: session-isolated first, legacy shared fallback second.
    const legacy_a = join(ctx.config.data_dir, "scrollback", `${session.id}.log`);
    const legacy_b = session.workspace
      ? join(session.workspace, ".sessionDae", "scrollback.log")
      : null;

    let content = null;
    let source = null;
    if (await SafeRegularFileUnderRoot_(ctx.config.data_dir, legacy_a)) {
      try {
        content = await fs.readFile(legacy_a);
        source = legacy_a;
      } catch (err) {
        console.warn(`[migration] read ${legacy_a} failed: ${err.message}`);
      }
    }
    if (content === null && legacy_b && await SafeWorkspaceScrollback_(ctx, session.workspace, legacy_b)) {
      try {
        content = await fs.readFile(legacy_b);
        source = legacy_b;
      } catch (err) {
        console.warn(`[migration] read ${legacy_b} failed: ${err.message}`);
      }
    }

    if (content === null) {
      missing += 1;
      continue;
    }

    try {
      await WriteFileAtomic_(new_path, content);
      copied += 1;
      console.log(`[migration] copied ${content.length}B for session ${session.id} (from ${source})`);
    } catch (err) {
      console.error(`[migration] write ${new_path} failed: ${err.message}`);
    }
  }

  console.log(`[migration] done — ${total} sessions checked (copied=${copied}, skipped=${skipped}, missing=${missing})`);
}
