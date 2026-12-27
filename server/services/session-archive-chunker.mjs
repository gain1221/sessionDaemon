// sessionDae/server/services/session-archive-chunker.mjs
//
// 会话归档分块器：把 session.db 行按序号切块（供 session-archive 上传）。

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Format 2 (I12): one archive holds rows of BOTH session.db tables, and every
// row carries its own `seq` from the session database. A history page is cut
// from `messages` and `events` together, in that shared sequence, so an
// archive without either table, or without each row's seq, cannot reproduce
// the pages the node serves. The numbers a chunk carries on the wire
// (`first_seq`, `last_seq`) are still a contiguous 0-based index over the
// archived rows: the relay requires each chunk to start right after the
// previous one, and session.db seqs have gaps.
export const ARCHIVE_FORMAT_VERSION = 2;
// A different number: the version of the request bodies the relay takes.
// The relay's schema accepts exactly 1 for both a chunk and a manifest, and
// it never looks inside the ciphertext, where the format version above lives.
export const ARCHIVE_WIRE_VERSION = 1;
export const CHUNK_MAX_BYTES = 1024 * 1024;
export const CHUNK_MAX_EVENTS = 1000;

// Rows are pulled in pages so a byte-limited chunk never materialises more
// than one page past its cut.
const PAGE_ROWS = 100;
const ROW_TABLES = ["events", "messages"];

/**
 * Open a session.db strictly read-only. Returns null when the file is absent
 * or cannot be opened (corrupt, newer schema, permission) — the caller treats
 * null as "nothing to archive" and never falls back to a writable open.
 */
export function OpenSessionEventsReader_(db_path) {
  if (!existsSync(db_path)) return null;
  let db;
  try {
    db = new DatabaseSync(db_path, { readOnly: true });
  } catch {
    return null;
  }
  return {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => db.exec(sql),
    Close: () => { try { db.close(); } catch { /* already closed */ } },
  };
}

function MaxSeq_(reader, table) {
  try {
    const row = reader.prepare(`SELECT max(seq) AS max_seq FROM ${table}`).get();
    return Number(row?.max_seq) || 0;
  } catch {
    return 0;
  }
}

/** The highest `seq` of either table; `0` when both are empty or absent. */
export function ReadHead_(reader) {
  return { max_seq: Math.max(MaxSeq_(reader, "events"), MaxSeq_(reader, "messages")) };
}

/**
 * The newest seq below which no row can change any more: one below the
 * oldest `messages` row that is not complete. A streaming message has its
 * text appended and, once it completes, its final content written into the
 * same row, so a row archived before it is complete would be stale in the
 * archive for good (chunks are never rewritten). Returns null when no row is
 * unfinished.
 */
export function SettledSeq_(reader) {
  const row = reader.prepare("SELECT min(seq) AS seq FROM messages WHERE status <> 'complete'").get();
  return row?.seq == null ? null : Number(row.seq) - 1;
}

/**
 * Greedy chunk of the rows of both tables with `after_seq < seq <= upto_seq`
 * (`upto_seq` null: no upper bound), ordered by seq. Returns
 * `{ rows:[{seq, table, row}], bytes, last_seq }` or null when no row is left; `row` is the table row as it is stored, every
 * column included. `bytes` is the summed size of the rows as they are put in
 * the chunk. A database that cannot be queried makes this throw: the caller
 * must not read that as "no more rows".
 */
export function NextChunk_(reader, after_seq, upto_seq = null) {
  const pending = ROW_TABLES.map((table) => ({
    table,
    stmt: reader.prepare(`SELECT * FROM ${table} WHERE seq > ?${upto_seq === null ? "" : " AND seq <= ?"} ORDER BY seq LIMIT ${PAGE_ROWS}`),
    rows: [],
    after: after_seq,
  }));
  const Fill_ = (source) => {
    if (source.rows.length > 0) return;
    if (upto_seq !== null) {
      if (source.after >= upto_seq) return;
      source.rows = source.stmt.all(source.after, upto_seq);
    } else {
      source.rows = source.stmt.all(source.after);
    }
    if (source.rows.length > 0) source.after = Number(source.rows[source.rows.length - 1].seq);
  };
  const rows = [];
  let bytes = 0;
  for (;;) {
    pending.forEach(Fill_);
    let next = null;
    for (const source of pending) {
      const front = source.rows[0];
      if (front && (!next || Number(front.seq) < Number(next.row.seq))) next = { source, row: front };
    }
    if (!next) break;
    const seq = Number(next.row.seq);
    const row = { seq, table: next.source.table, row: next.row };
    const row_bytes = Buffer.byteLength(JSON.stringify(row.row)) + 24;
    if (rows.length > 0 && (bytes + row_bytes > CHUNK_MAX_BYTES || rows.length >= CHUNK_MAX_EVENTS)) break;
    rows.push(row);
    bytes += row_bytes;
    next.source.rows.shift();
    if (rows.length >= CHUNK_MAX_EVENTS) break;
  }
  return rows.length > 0 ? { rows, bytes, last_seq: rows[rows.length - 1].seq } : null;
}

/** Deterministic plaintext of one chunk: every row with its seq, its table and its columns as stored. */
export function BuildChunkPlaintext_({ session_id, rows }) {
  return Buffer.from(JSON.stringify({
    format: ARCHIVE_FORMAT_VERSION,
    session_id,
    count: rows.length,
    rows: rows.map((row) => ({ s: row.seq, t: row.table, r: row.row })),
  }), "utf8");
}

export function Sha256Hex_(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Manifest digest per the relay contract: each chunk digest back to its 32
 * raw bytes, concatenated in chunk order, then SHA-256.
 */
export function ManifestDigest_(chunk_digest_list) {
  return Sha256Hex_(Buffer.concat(chunk_digest_list.map((d) => Buffer.from(d, "hex"))));
}
