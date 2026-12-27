// web/server/services/session-archive-store.mjs
//
// I11 节点会话历史归档：本机归档进度。
//
// 记录每个会话「已归档到哪个序号、已提交哪些块、清单是否已提交」。它放在
// `<HappyDir>/session-archive/state.db`，与 `sessions/` 目录完全分开 —— 归档
// 不在会话目录里写任何东西。
//
// 进度只在块上传成功之后提交，所以进程在任何时刻被杀，重新打开时看到的
// 都是上一次成功提交的位置。发出之前先把这一块的密文存进 `staged_chunks`；
// 提交进度时一并清除。这样「PUT 成功、本机提交之前」被杀之后的重传发送的
// 是同一份字节，relay 按摘要去重。
//
// Spec: docs/superpowers/specs/2026-12-19-node-relay-webai-refactor-program-design.md §5 I11、§6
// Plan: docs/superpowers/plans/2026-12-19-i11-node-archive-upload.md (t-2)

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ManifestDigest_ } from "./session-archive-chunker.mjs";

const DDL = `
CREATE TABLE IF NOT EXISTS meta (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  machine_id  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  local_sid             TEXT PRIMARY KEY,
  relay_sid             TEXT,
  archived_to_seq       INTEGER NOT NULL DEFAULT 0,
  chunk_count           INTEGER NOT NULL DEFAULT 0,
  complete              INTEGER NOT NULL DEFAULT 0,
  manifest_archived_to  INTEGER NOT NULL DEFAULT 0,
  manifest_digest       TEXT NOT NULL DEFAULT '',
  source_seq            INTEGER NOT NULL DEFAULT 0,
  source_changed_at     INTEGER NOT NULL DEFAULT 0,
  attempts              INTEGER NOT NULL DEFAULT 0,
  next_attempt_at       INTEGER NOT NULL DEFAULT 0,
  failed                INTEGER NOT NULL DEFAULT 0,
  last_error            TEXT,
  updated_at            INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS staged_chunks (
  local_sid    TEXT PRIMARY KEY,
  n            INTEGER NOT NULL,
  first_seq    INTEGER NOT NULL,
  last_seq     INTEGER NOT NULL,
  count        INTEGER NOT NULL,
  digest       TEXT NOT NULL,
  data_b64     TEXT NOT NULL,
  db_last_seq  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chunks (
  local_sid  TEXT NOT NULL,
  n          INTEGER NOT NULL,
  first_seq  INTEGER NOT NULL,
  last_seq   INTEGER NOT NULL,
  count      INTEGER NOT NULL,
  digest     TEXT NOT NULL,
  PRIMARY KEY (local_sid, n)
);
`;

const SESSION_FIELDS = new Set([
  "relay_sid", "archived_to_seq", "chunk_count", "complete", "manifest_archived_to",
  "manifest_digest", "source_seq", "source_changed_at", "attempts", "next_attempt_at",
  "failed", "last_error", "updated_at",
]);

const ROW_COLUMNS = ["local_sid", ...SESSION_FIELDS];

function WriteError_(cause) {
  const err = new Error(`archive store write failed: ${cause?.message || cause}`);
  err.code = "ARCHIVE_STORE_WRITE_FAILED";
  err.cause = cause;
  return err;
}

/**
 * Open (creating on first use) the archive progress db. Returns null when the
 * file cannot be opened or initialised — the caller then leaves archiving
 * off instead of touching any other location.
 */
export function OpenArchiveStore_({ path, machine_id, now = () => Date.now() } = {}) {
  if (typeof path !== "string" || typeof machine_id !== "string" || machine_id.length === 0) return null;
  let db;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    db = new DatabaseSync(path);
    db.exec(DDL);
  } catch {
    try { db?.close(); } catch { /* ignore */ }
    return null;
  }
  const store = {
    GetSession(local_sid) {
      return db.prepare(`SELECT ${ROW_COLUMNS.join(", ")} FROM sessions WHERE local_sid = ?`).get(local_sid) ?? null;
    },
    ListSessions() {
      return db.prepare(`SELECT ${ROW_COLUMNS.join(", ")} FROM sessions ORDER BY updated_at ASC`).all();
    },
    UpsertSession(local_sid, fields = {}) {
      const sets = [];
      const values = [];
      for (const [key, value] of Object.entries(fields)) {
        if (!SESSION_FIELDS.has(key)) continue;
        sets.push(`${key} = ?`);
        values.push(value);
      }
      sets.push("updated_at = ?");
      values.push(now());
      values.push(local_sid);
      try {
        db.exec("BEGIN");
        db.prepare("INSERT OR IGNORE INTO sessions (local_sid, updated_at) VALUES (?, 0)").run(local_sid);
        db.prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE local_sid = ?`).run(...values);
        db.exec("COMMIT");
      } catch (cause) {
        Rollback_(db);
        throw WriteError_(cause);
      }
    },
    DeleteSession(local_sid) {
      try {
        db.exec("BEGIN");
        db.prepare("DELETE FROM staged_chunks WHERE local_sid = ?").run(local_sid);
        db.prepare("DELETE FROM chunks WHERE local_sid = ?").run(local_sid);
        db.prepare("DELETE FROM sessions WHERE local_sid = ?").run(local_sid);
        db.exec("COMMIT");
      } catch (cause) {
        Rollback_(db);
        throw WriteError_(cause);
      }
    },
    /**
     * Persist the exact ciphertext of a chunk BEFORE it is sent. A retry
     * after a crash re-sends these bytes, so the relay sees the same digest
     * and deduplicates instead of holding two versions of one index.
     */
    StageChunk(local_sid, chunk) {
      try {
        db.prepare(
          "INSERT OR REPLACE INTO staged_chunks (local_sid, n, first_seq, last_seq, count, digest, data_b64, db_last_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(local_sid, chunk.n, chunk.first_seq, chunk.last_seq, chunk.count, chunk.digest, chunk.data_b64, chunk.db_last_seq);
      } catch (cause) {
        throw WriteError_(cause);
      }
    },
    GetStagedChunk(local_sid) {
      const row = db.prepare(
        "SELECT n, first_seq, last_seq, count, digest, data_b64, db_last_seq FROM staged_chunks WHERE local_sid = ?",
      ).get(local_sid);
      return row ? { ...row } : null;
    },
    ClearStagedChunk(local_sid) {
      try {
        db.prepare("DELETE FROM staged_chunks WHERE local_sid = ?").run(local_sid);
      } catch (cause) {
        throw WriteError_(cause);
      }
    },
    CommitChunkProgress(local_sid, { archived_to_seq, chunk_count, chunk }) {
      try {
        db.exec("BEGIN");
        db.prepare("DELETE FROM staged_chunks WHERE local_sid = ?").run(local_sid);
        db.prepare(
          "INSERT OR REPLACE INTO chunks (local_sid, n, first_seq, last_seq, count, digest) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(local_sid, chunk.n, chunk.first_seq, chunk.last_seq, chunk.count, chunk.digest);
        db.prepare(
          "UPDATE sessions SET archived_to_seq = ?, chunk_count = ?, attempts = 0, next_attempt_at = 0, failed = 0, last_error = NULL, updated_at = ? WHERE local_sid = ?",
        ).run(archived_to_seq, chunk_count, now(), local_sid);
        db.exec("COMMIT");
      } catch (cause) {
        Rollback_(db);
        throw WriteError_(cause);
      }
    },
    CommitManifest(local_sid, { complete }) {
      try {
        db.exec("BEGIN");
        const digest = ManifestDigest_(
          db.prepare("SELECT digest FROM chunks WHERE local_sid = ? ORDER BY n ASC").all(local_sid).map((r) => r.digest),
        );
        db.prepare(
          "UPDATE sessions SET manifest_archived_to = archived_to_seq, complete = ?, manifest_digest = ?, updated_at = ? WHERE local_sid = ?",
        ).run(complete ? 1 : 0, digest, now(), local_sid);
        db.exec("COMMIT");
      } catch (cause) {
        Rollback_(db);
        throw WriteError_(cause);
      }
    },
    ListChunks(local_sid) {
      return db.prepare(
        "SELECT n, first_seq, last_seq, count, digest FROM chunks WHERE local_sid = ? ORDER BY n ASC",
      ).all(local_sid).map((row) => ({ ...row }));
    },
    Close() {
      try { db.close(); } catch { /* ignore */ }
    },
  };
  try {
    AdoptMachine_(db, machine_id);
  } catch {
    store.Close();
    return null;
  }
  return store;
}

// Relay session ids belong to one machine identity. After a rotation the old
// mapping points at sessions this machine no longer owns, so the progress
// starts over. This only clears the archive's own bookkeeping.
function AdoptMachine_(db, machine_id) {
  const row = db.prepare("SELECT machine_id FROM meta WHERE id = 1").get();
  if (!row) {
    db.prepare("INSERT INTO meta (id, machine_id) VALUES (1, ?)").run(machine_id);
    return;
  }
  if (row.machine_id === machine_id) return;
  db.exec("BEGIN");
  db.prepare("DELETE FROM staged_chunks").run();
  db.prepare("DELETE FROM chunks").run();
  db.prepare("DELETE FROM sessions").run();
  db.prepare("UPDATE meta SET machine_id = ? WHERE id = 1").run(machine_id);
  db.exec("COMMIT");
}

function Rollback_(db) {
  try { db.exec("ROLLBACK"); } catch { /* no transaction was open */ }
}
