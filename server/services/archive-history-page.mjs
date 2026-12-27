// web/server/services/archive-history-page.mjs
//
// I12 (2026-12-19 refactor program §4.3 C5/C6, §5): answer a browser's
// history request from a session's archive while the node is away.
//
// The rows of an archive are the rows of the node's own session database
// (both tables, every column, each with its seq). They are put into a
// session database that lives in memory, with the node's own tables, and the
// request is then answered by the same function the node uses
// (DbHistoryAnswer_). There is one set of paging rules, not two, so a request
// answered here comes back as it would from the node.
//
// What is held: the in-memory databases, one per archived session, bounded
// in total size, dropped when the consumer stops. Nothing is written to disk.
//
// The relay serves an archive only once its manifest is complete, so what is
// loaded here is always a finished archive. It can still be behind the node:
// a session that went on after it was archived has rows the archive lacks.
// A request that needs such rows is answered "needs the node", never with a
// page that silently leaves them out.

import { DatabaseSync } from "node:sqlite";

import { MakeHistoryReplyMessage } from "../protocol.mjs";
import { SessionDb } from "./session-db.mjs";
import { DbHistoryAnswer_, DecodeCursor_ } from "./session-history.mjs";
import { ARCHIVE_NEWEST_BEFORE_SEQ, ARCHIVE_READ_LIMIT, ARCHIVE_READ_TIMEOUT_MS } from "./archive-history-reader.mjs";

export const NODE_REQUIRED_REASON = "node-required";
// The interface takes a position among the archive's rows, not a chunk
// number, and answers with a batch of its newest chunks below that position.
// There is no way to ask for the chunks around one position, and every page
// is cut from the archive's beginning up to the requested position. So a
// session is read whole, newest batch first, before its first page.
const READ_BATCH = ARCHIVE_READ_LIMIT;
// A session whose archive has more chunks than this is not paged from the
// archive: its rows have to be in memory all at once.
export const ARCHIVE_SESSION_MAX_CHUNKS = 64;
// The most the loaded rows of all sessions together may take.
export const ARCHIVE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
// One request may spend this long reading before the browser's own wait
// (10 s) runs out. What was read stays loaded, so the browser's retry
// continues from there.
export const ARCHIVE_LOAD_BUDGET_MS = 6_000;
const READ_MIN_MS = 500;

/** The frame that says the rest of this request needs the node. */
export function NodeRequiredReply_(msg) {
  const session_id = typeof msg?.session_id === "string" ? msg.session_id : "";
  return MakeHistoryReplyMessage(session_id, [], null, false, false, NODE_REQUIRED_REASON, msg?.agent_id);
}

export function NewArchiveHistoryPages({
  cache_max_bytes = ARCHIVE_CACHE_MAX_BYTES,
  load_budget_ms = ARCHIVE_LOAD_BUDGET_MS,
  read_timeout_ms = ARCHIVE_READ_TIMEOUT_MS,
  max_chunks = ARCHIVE_SESSION_MAX_CHUNKS,
  read_batch = READ_BATCH,
  now = Date.now,
} = {}) {
  const sessions_ = new Map(); // key → entry, least recently used first
  let bytes_ = 0;

  function Close_(entry) {
    try { entry.db.close(); } catch { /* already closed */ }
    bytes_ -= entry.bytes;
    entry.bytes = 0;
  }

  function Open_(key) {
    const db = new DatabaseSync(":memory:");
    // The database is in memory, but SQLite's default still puts the scratch
    // space of a sort or an index build in a file — decrypted session rows on
    // disk. The page query sorts by an unindexed column, so that scratch
    // space is really used. Keep it in memory too.
    db.exec("PRAGMA temp_store = MEMORY");
    // The node's own tables, from the node's own DDL, and the node's own
    // reader over them: no second description of either.
    const session_db = new SessionDb({});
    session_db.InitFresh_(db, key);
    session_db.dbs_.set(key, db);
    const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    return {
      key,
      db,
      session_db,
      known: { events: new Set(columns("events")), messages: new Set(columns("messages")) },
      statements: new Map(), // `${table}\0${columns}` → prepared insert
      manifest: null,
      have: new Set(), // the chunk indexes in the database
      max_seq: 0, // the highest seq among their rows
      next_before: ARCHIVE_NEWEST_BEFORE_SEQ, // where the next older batch starts
      bytes: 0,
      exhausted: false, // the whole archive is in the database
      waiting: 0, // requests whose turn on this session's chain has not come
      chain: Promise.resolve(),
    };
  }

  function Statement_(entry, table, names) {
    const id = `${table}\u0000${names.join(",")}`;
    let statement = entry.statements.get(id);
    if (!statement) {
      statement = entry.db.prepare(
        `INSERT OR REPLACE INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      );
      entry.statements.set(id, statement);
    }
    return statement;
  }

  /** Put a decrypted chunk's rows into the database. False when a row does not fit the node's table. */
  function Apply_(entry, chunk) {
    const placed = [];
    for (const row of chunk.rows) {
      const names = Object.keys(row.r);
      // Column names become part of the SQL, so they may only be the node's own.
      if (names.length === 0 || names.some((name) => !entry.known[row.t].has(name))) return false;
      const bound = [];
      for (const name of names) {
        const value = row.r[name];
        if (value !== null && typeof value !== "number" && typeof value !== "string") return false;
        bound.push(value);
      }
      placed.push([row.t, names, bound]);
    }
    entry.db.exec("BEGIN");
    try {
      for (const [table, names, bound] of placed) Statement_(entry, table, names).run(...bound);
      entry.db.exec("COMMIT");
    } catch (error) {
      entry.db.exec("ROLLBACK");
      throw error;
    }
    // Real bytes, not characters: the rows are mostly text and much of it is
    // written in Chinese, where a character is three bytes.
    const size = chunk.rows.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)), 0);
    entry.bytes += size;
    bytes_ += size;
    return true;
  }

  /** Whether answering this request takes rows: the node answers the others without any. */
  function NeedsRows_(payload) {
    const { cursor, anchor_id, agent_id } = payload;
    // Every request for an agent reads rows (its latest page when the cursor
    // is not one of its own), as DbHistoryAnswer_ does.
    if (agent_id !== undefined) return true;
    if (cursor === undefined || cursor === null) {
      return typeof anchor_id === "string" && anchor_id.length > 0;
    }
    const decoded = DecodeCursor_(cursor);
    if (decoded === null) return false; // dropped, as the node drops it
    return decoded.v === 5 || decoded.v === 4;
  }

  /** Read the rest of the archive, newest batch first, until it is all in or the budget is spent. Returns a failure code or null. */
  async function Load_(entry, relay_sid, read, deadline) {
    while (!entry.exhausted) {
      if (entry.have.size >= max_chunks) return "too_large";
      const left = deadline - now();
      if (left < READ_MIN_MS) return "slow";
      const page = await read(relay_sid, entry.next_before, read_batch, { timeout_ms: Math.min(read_timeout_ms, left) });
      if (!page.ok) return page.code;
      entry.manifest = page.manifest;
      for (const chunk of page.chunks) {
        if (entry.have.has(chunk.n)) continue;
        if (!Apply_(entry, chunk)) return "unknown_column";
        entry.have.add(chunk.n);
        if (entry.max_seq < chunk.max_seq) entry.max_seq = chunk.max_seq;
      }
      if (entry.have.size > max_chunks) return "too_large";
      if (!page.has_more) {
        // The relay says this was the oldest batch: anything missing here is
        // not a gap that another read could close.
        if (entry.have.size !== entry.manifest.chunks) return "incomplete";
        if (entry.manifest.complete !== true) return "incomplete";
        entry.exhausted = true;
        return null;
      }
      if (!(Number.isInteger(page.next_before_seq) && page.next_before_seq > 0 && page.next_before_seq < entry.next_before)) return "unavailable";
      entry.next_before = page.next_before_seq;
    }
    return null;
  }

  /**
   * The seqs a request names: each is a row the node served (a page's oldest
   * row on that axis, or an agent's event floor), so each has to be in an
   * archive that reaches it.
   */
  function CursorRows_(payload) {
    const seqs = [];
    if (Number.isInteger(payload.agent_ev_floor)) seqs.push(payload.agent_ev_floor);
    if (typeof payload.cursor !== "string") return seqs;
    const decoded = DecodeCursor_(payload.cursor);
    if (decoded === null) return seqs;
    // An agent's request reads rows by its own cursor only; any other cursor
    // it carries is one the node does not follow.
    if (decoded.v === 6) return [...seqs, decoded.f1, decoded.ev];
    if (payload.agent_id !== undefined) return seqs;
    if (decoded.v === 5) return [...seqs, decoded.main_seq];
    if (decoded.v === 4) return [...seqs, decoded.seq];
    return seqs;
  }

  function HasRow_(entry, seq) {
    return entry.db.prepare(
      "SELECT (SELECT COUNT(*) FROM events WHERE seq = ?) + (SELECT COUNT(*) FROM messages WHERE seq = ?) AS n",
    ).get(seq, seq).n > 0;
  }

  /**
   * Whether an agent's request carries its own paging cursor. The node follows
   * only a v6 cursor for an agent; any other cursor it is handed is read as
   * "no cursor", which asks for the agent's latest page.
   */
  function AgentCursor_(payload) {
    if (typeof payload.cursor !== "string") return false;
    const decoded = DecodeCursor_(payload.cursor);
    return decoded !== null && decoded.v === 6;
  }

  function Trim_(keep) {
    for (const [key, entry] of sessions_) {
      if (bytes_ <= cache_max_bytes || sessions_.size === 1) break;
      // A session with a request loading or waiting is not closed under it.
      if (entry === keep || entry.waiting > 0) continue;
      sessions_.delete(key);
      Close_(entry);
    }
  }

  /**
   * Answer one history request from the session's archive.
   *   { reply, source: "archive" }              the page, as the node would serve it
   *   { reply, source: "node-required", code }  the rest needs the node: the archive
   *                                             cannot be read, is not in a usable
   *                                             state, or does not hold what the
   *                                             request points at
   *   { timeout: true }                         not enough was read in time; the
   *                                             request stays silent and the
   *                                             browser's retry continues
   *   { dropped: true }                         a request the node drops too
   * `read(relay_sid, before, limit, options)` is the reader's Read; it never throws.
   */
  function Answer_({ relay_sid, msg, scope, read }) {
    const started = now();
    const key = `${scope ?? ""}\u0000${relay_sid}`;
    let entry = sessions_.get(key);
    if (!entry) {
      entry = Open_(key);
      sessions_.set(key, entry);
    }
    sessions_.delete(key);
    sessions_.set(key, entry);
    const payload = { cursor: msg?.cursor, anchor_id: msg?.anchor_id, agent_id: msg?.agent_id, agent_ev_floor: msg?.agent_ev_floor };
    const needed = () => NodeRequiredReply_(msg);
    // One load at a time per session: a second request waits, and then finds
    // the archive loaded.
    entry.waiting += 1;
    entry.chain = entry.chain.then(async () => {
      try {
        const code = NeedsRows_(payload) ? await Load_(entry, relay_sid, read, started + load_budget_ms) : null;
        if (code === "slow") return { timeout: true };
        Trim_(entry);
        if (code) return { reply: needed(), source: "node-required", code };
        // An agent's latest page is answered from the archive like any other
        // page, as the node answers it. The archive may be behind the node
        // (a session that went on after it was archived), so the reply says
        // where it came from and the browser can say so; see `from_archive`.
        let reply;
        try {
          reply = DbHistoryAnswer_(entry.session_db, entry.key, payload);
        } catch (error) {
          return { reply: needed(), source: "node-required", code: `unreadable:${error?.message ?? error}` };
        }
        if (reply === null) return { dropped: true };
        // The archive stops above a row the request names: a session that
        // went on after it was archived. Rows lie between the two that this
        // answer would leave out, so the request waits for the node.
        if (CursorRows_(payload).some((seq) => typeof seq === "number" && !HasRow_(entry, seq))) {
          return { reply: needed(), source: "node-required", code: "beyond_archive" };
        }
        reply = { ...reply, session_id: msg.session_id };
        if (reply.reason !== undefined) {
          // The archive does not hold what the request points at (its rows
          // are newer than the archive): the node can.
          return { reply: needed(), source: "node-required", code: reply.reason };
        }
        // An agent's latest page (a request with no agent cursor) is cut from
        // the archive's newest rows, which may be older than the agent's
        // newest rows on the node: a session that went on after it was
        // archived. The page is still the node's own answer to the request,
        // so the reply frame is unchanged; `may_be_stale` lets the browser be
        // told where the page came from. Two agent pages are exact and are
        // not marked: one cut before a cursor (the cursor rules above), and
        // one placed by an anchor the archive holds.
        const anchor_held = typeof payload.anchor_id === "string" && payload.anchor_id.length > 0 &&
          entry.session_db.FindSeqById_(entry.key, payload.anchor_id) !== null;
        return { reply, source: "archive", may_be_stale: payload.agent_id !== undefined && !AgentCursor_(payload) && !anchor_held };
      } catch (error) {
        // The session's rows were dropped while this request ran (the
        // consumer stopped): never a rejected promise.
        return { reply: needed(), source: "node-required", code: `error:${error?.message ?? error}` };
      } finally {
        entry.waiting -= 1;
      }
    });
    return entry.chain;
  }

  return {
    Answer: Answer_,
    /** How much of a session's archive is loaded; for tests and diagnostics. */
    Loaded_: (relay_sid, scope) => {
      const entry = sessions_.get(`${scope ?? ""}\u0000${relay_sid}`);
      return entry ? { chunks: entry.have.size, bytes: entry.bytes, exhausted: entry.exhausted } : null;
    },
    /** The bytes of all loaded sessions together; for tests and diagnostics. */
    Bytes_: () => bytes_,
    /** Where a loaded session's database keeps sort scratch space (2 = memory); for tests and diagnostics. */
    TempStore_: (relay_sid, scope) => {
      const entry = sessions_.get(`${scope ?? ""}\u0000${relay_sid}`);
      return entry ? entry.db.prepare("PRAGMA temp_store").get().temp_store : null;
    },
    Clear() {
      for (const entry of sessions_.values()) Close_(entry);
      sessions_.clear();
    },
  };
}
