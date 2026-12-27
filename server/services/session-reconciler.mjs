// web/server/services/session-reconciler.mjs
//
// Startup reconciler. Walks `{data_dir}/sessions/` and reconciles disk state
// against `session_store`. Detects orphan storage directories (no session
// record) and tombstoned IDs whose storage still exists.
//
// Design reference:
//   docs/superpowers/specs/2026-06-02-session-management-redesign-design.md §4.10
//
// Active mode (dry_run=false) removes orphan/tombstoned storage dirs via
// `session_storage.DeleteSession(id)` and evicts the attachment-registry
// memory cache for every removed id (t-8 same-root closure — reconciler
// bypasses SessionStore.Delete's single-point ClearRegistry). Boot path
// (index.mjs) calls this in active mode after migration. Dry-run mode is
// kept for diagnostics.

import { ClearRegistry } from "./attachment-registry.mjs";

/**
 * @param {object} ctx
 * @param {object} [opts]
 * @param {boolean} [opts.dry_run=true] — when true, log orphans without deleting.
 */
export function Reconcile(ctx, opts = {}) {
  const dry_run = opts.dry_run !== false; // default true
  const { session_store, session_storage } = ctx;

  if (!session_storage) {
    console.warn("[reconcile] session_storage not available — skipping");
    return { orphan_count: 0, tombstoned_count: 0, dry_run };
  }

  const known_ids = new Set(session_store.List().map((s) => s.id));
  // session_store today exposes `DeletedIds()` (Set) — treat as tombstones.
  const tombstoned = typeof session_store.DeletedIds === "function"
    ? new Set(session_store.DeletedIds())
    : new Set();

  let orphan_count = 0;
  let tombstoned_count = 0;
  let storage_ids = [];
  try {
    storage_ids = session_storage.ListSessions();
  } catch (err) {
    console.warn(`[reconcile] ListSessions failed: ${err.message}`);
    return { orphan_count, tombstoned_count, dry_run };
  }

  for (const id of storage_ids) {
    if (known_ids.has(id)) {
      continue;
    }
    if (tombstoned.has(id)) {
      tombstoned_count++;
      const action = dry_run ? "would remove (DRY-RUN)" : "removing";
      console.log(`[reconcile] tombstoned storage detected for ${id} — ${action}`);
      if (!dry_run) {
        // t-8 同根收口:reconciler 直连 storage 删除,绕过
        // SessionStore.Delete 的 ClearRegistry 单点;此处补清附件注册表
        // 内存缓存(幂等,Map.delete)。今天 boot 时缓存是冷的,但未来任何
        // 缓存预热调用方都会让陈旧 #token 展开复活 —— 单点之外的直连
        // 删除路径全收口。放 try 之前:DeleteSession 失败也无害,惰性
        // 重载仍以盘上真相为准。
        ClearRegistry(id);
        try { session_storage.DeleteSession(id); } catch (err) {
          console.warn(`[reconcile] DeleteSession ${id} failed: ${err.message}`);
        }
      }
      continue;
    }
    if (!known_ids.has(id)) {
      orphan_count++;
      const action = dry_run ? "would remove (DRY-RUN)" : "removing";
      console.log(`[reconcile] orphan storage detected for ${id} — ${action}`);
      if (!dry_run) {
        ClearRegistry(id); // 同上:直连删除绕过单点,补清注册表缓存(幂等)
        try { session_storage.DeleteSession(id); } catch (err) {
          console.warn(`[reconcile] DeleteSession ${id} failed: ${err.message}`);
        }
      }
    }
  }

  if (orphan_count === 0 && tombstoned_count === 0) {
    console.log(`[reconcile] no orphans found across ${storage_ids.length} storage dir(s)${dry_run ? " (DRY-RUN)" : ""}`);
  } else {
    console.log(`[reconcile] summary: ${orphan_count} orphan, ${tombstoned_count} tombstoned${dry_run ? " (DRY-RUN — no action taken)" : ""}`);
  }

  return { orphan_count, tombstoned_count, dry_run };
}
