// web/server/services/structured-storage.mjs
//
// Per-session structured-event retention (bubble history backfill): one
// JSONL log per session under `{data_dir}/sessions/{id}/structured.log`,
// written verbatim from the live structured tap's batch flush. Every line
// after the header is the event's own JSON serialization — CLI-native ids
// are never re-stamped (spec §3 iron rule 2), so the client's event-id
// dedup surface covers snapshot, live and backfilled events uniformly.
//
// The file is append-only and NEVER truncated (H2): byte offsets issued as
// backfill cursors stay stable for the file's lifetime — any head rewrite
// would invalidate every outstanding cursor. The first line is a one-time
// header written only at file creation (d4); an existing file is continued
// as-is across restarts with no header rewrite (d5). The session is
// materialized lazily by the first Append (R1-Y1) — no external
// EnsureSession wiring exists, so every path that reaches the tap
// (fresh spawn, respawn reactivation, future callers) retains for free.
//
// Design references:
//   docs/superpowers/specs/2026-09-16-bubble-history-backfill-design.md
//     §5.1 retention service + header + restart semantics
//     §3 iron rules 2 (verbatim) / 3 (storage-position cursors)
//     H2 append-only; H5 page caps symmetric to snapshot attach caps
//   docs/superpowers/specs/2026-09-17-bubble-structured-only-storage-design.md
//     §5.5 FindLineOffsetById_ R1 dual-key anchor (id | metadata.osc_id)
//     / §5.6 ReadLastEvents_ (EOF tail read, snapshot source for stamped
//     sessions) + H5 header stops recording the raw.log size at create
//     / §5.7 CloseAllFds (shutdown fd sweep)
//   docs/superpowers/specs/2026-09-19-structured-storage-v2-design.md
//     §5.1 / §3.2 原则 2 (t-b12): Append is the dual-write 单咽喉 — after the
//     log lines are durable, the SAME batch forwards to the injected
//     SessionDb with first_log_row (per-session complete-line counter,
//     header = 行 1) in an independent try/catch: log 永远先落, DB 失败绝不
//     影响 log (warn-absorbed; the gap heals via boot reconcile). The
//     kill-switch (SESSIONDAE_DB_STORAGE=0) lives INSIDE the SessionDb instance,
//     so this throat never mode-checks.
//   web/server/services/session-storage.mjs — symmetric Guard_/Release_,
//   CloseFd_/FsyncFd_/SessionDir_ patterns

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  writeSync,
  constants as fs_constants,
} from "node:fs";
import { join, resolve, relative } from "node:path";
import { Buffer } from "node:buffer";
import { AssertSafeSessionId } from "./session-id.mjs";

// d4: written exactly once, at file creation.
const HEADER_LINE = { v: 1, kind: "structured-log-header" };

// Backward read-window growth for ReadPageBefore_ (§5.1): a line straddling
// the window head is discarded as a partial line, so the window doubles
// until the page is unambiguous or this cap is reached.
const SL_READ_WINDOW_BYTES = 512 * 1024;
const SL_READ_WINDOW_MAX_BYTES = 8 * 1024 * 1024;
// Forward scan chunk for FindLineOffsetById_; a line straddling a chunk
// boundary is carried into the next chunk.
const SL_SCAN_CHUNK_BYTES = 1024 * 1024;
// Backward line-read chunk for OpenBackwardLineReader_ (spec 2026-09-18
// §5.3 implementation discipline): 1MB, same chunk-size precedent as the
// forward scan — a line straddling a chunk boundary is carried between
// chunks, so no line is lost or split.
const SL_BACKWARD_CHUNK_BYTES = 1024 * 1024;

// HasDataLines_ head probe: the header line is ~120 bytes; 512 gives
// headroom without reading data content.
const HEADER_PROBE_BYTES = 512;

export class StructuredStorage {
  constructor(data_dir) {
    if (!data_dir) {
      throw new Error("StructuredStorage requires a non-empty data_dir");
    }
    this.dir_ = join(data_dir, "sessions");
    this.fds_ = new Map();           // session_id → append fd
    // t-b12 dual-write state: per-session complete-line counter (header =
    // 行 1, the SAME line space session-db's ReadLogSnapshot_ /
    // CountCompleteLogLines_ count) + the injected SessionDb handle (null
    // until SetSessionDb_ wires it — tests / pre-wiring keep Append's `?.`
    // throat a no-op).
    this.line_counts_ = new Map();   // session_id → complete log lines
    this.session_db_ = null;         // SessionDb handle (SetSessionDb_, t-b12)
    // Re-entrancy guard, symmetric with SessionStorage: sync ops on Node's
    // event loop cannot truly race, but the guard catches accidental nested
    // calls and gives a clear failure mode if async paths ever appear.
    this.in_progress_ = new Set();
  }

  // --- Path helpers ---

  SessionDir_(session_id) {
    AssertSafeSessionId(session_id);
    const dir = resolve(this.dir_, session_id);
    const rel = relative(resolve(this.dir_), dir);
    if (rel === "" || rel.startsWith("..") || rel.includes(":")) {
      throw new Error(`StructuredStorage: session path escapes storage root for ${JSON.stringify(session_id)}`);
    }
    return dir;
  }

  LogPath_(session_id) {
    return join(this.SessionDir_(session_id), "structured.log");
  }

  // --- Lifecycle ---

  /**
   * Inject the SessionDb handle (t-b12, spec §5.1 / §3.2 原则 2 dual-write
   * 单咽喉). The plan names THIS side with the trailing underscore —
   * SessionStore's own SetSessionDb (t-b7) is the no-underscore twin. Null
   * default = no DB forwarding (tests / pre-wiring startup); Append's `?.`
   * throat stays unchanged, and the kill-switch (ledger #20) lives INSIDE
   * the SessionDb instance so no call site ever mode-checks.
   */
  SetSessionDb_(db) {
    this.session_db_ = db;
  }

  /**
   * Idempotent: creates the session directory and opens an O_APPEND fd,
   * writing the header line exactly once — only when the file is being
   * created. An existing file is continued as-is (d5 restart semantics).
   * Production wiring never calls this externally; Append lazy-creates
   * through the same locked helper (R1-Y1).
   */
  EnsureSession(session_id) {
    this.Guard_(session_id, "EnsureSession");
    try {
      this.EnsureSessionLocked_(session_id);
    } finally {
      this.Release_(session_id);
    }
  }

  /**
   * Append events as one JSONL line each — `JSON.stringify(event) + "\n"`,
   * verbatim, in batch order. Empty batches are a no-op. Throws on write
   * failure; the caller (structured tap FlushBatch_) absorbs with a warn so
   * retention failure never affects the broadcast path. The session is
   * created lazily on the first non-empty batch (R1-Y1).
   *
   * t-b12 dual-write 单咽喉 (spec 2026-09-19 §5.1 / §3.2 原则 2): once the
   * log lines above are durable, the SAME batch forwards to the injected
   * SessionDb with `first_log_row` (the physical line number this batch's
   * first row occupies — header = 行 1, the per-session complete-line
   * counter's space, the t-b9/t-b11 行号过滤门 truth premise) in an
   * independent try/catch: log 永远先落, DB 失败绝不影响 log (warn-absorbed,
   * never rethrown — boot reconcile heals the gap). The counter advances
   * PAST a failed forward too: those rows are already durable in the log,
   * and the log is the recovery source of truth. Every caller (tap
   * FlushBatch_ :181 / DrainAccumulator_ :226 / future) converges HERE — no
   * second entry point can bypass the forwarding or the counter.
   */
  Append(session_id, events) {
    if (!Array.isArray(events) || events.length === 0) return;
    this.Guard_(session_id, "Append");
    try {
      if (!this.fds_.has(session_id)) {
        this.EnsureSessionLocked_(session_id);
      }
      const fd = this.fds_.get(session_id);
      for (const event of events) {
        const line = Buffer.from(JSON.stringify(event) + "\n", "utf-8");
        let written = 0;
        while (written < line.length) {
          const n = writeSync(fd, line, written, line.length - written);
          if (n <= 0) {
            throw new Error(`StructuredStorage.Append: writeSync returned ${n} for session ${session_id}`);
          }
          written += n;
        }
      }
      const first_log_row = this.line_counts_.get(session_id) + 1;
      try {
        this.session_db_?.Append_(session_id, events, first_log_row);
      } catch (err) {
        console.warn(`[structured-storage] DB append ${session_id} failed: ${err?.message ?? err}`);
      }
      this.line_counts_.set(session_id, first_log_row + events.length - 1);
    } finally {
      this.Release_(session_id);
    }
  }

  /** Flush + close fd. Keeps the file on disk. */
  CloseSession(session_id) {
    this.Guard_(session_id, "CloseSession");
    try {
      this.FsyncFd_(session_id);
      this.CloseFd_(session_id);
    } finally {
      this.Release_(session_id);
    }
  }

  /** Shutdown fd sweep (spec 2026-09-17 §5.7): flush + close every open
   *  append fd, best-effort per session. Idempotent — the Map is empty on
   *  a second call, and one session's failure never blocks the rest. */
  CloseAllFds() {
    for (const [session_id] of this.fds_) {
      try { this.CloseSession(session_id); } catch { /* ignore */ }
    }
  }

  // --- Readers ---

  /**
   * Read one backward page of events strictly before `byte_offset` (the
   * anchor line's start — the already-served boundary). Returns
   * `{ events, next_offset, hit_head }`:
   *   - events: chrono order (in-page old → new) — the newest suffix of the
   *     pre-anchor region fitting max_events / max_bytes (H5, symmetric to
   *     CapStructuredEvents_: oldest dropped first, and a single event whose
   *     serialized line alone exceeds max_bytes is dropped too);
   *   - next_offset: line start of the page's oldest event (the next
   *     anchor); null when the page is empty;
   *   - hit_head: true iff nothing earlier remains in this file — the page
   *     covers every data line before the anchor.
   * A segment straddling the window head is discarded as a partial line;
   * the window doubles (512KB → up to SL_READ_WINDOW_MAX_BYTES) while the
   * page is ambiguous — once it reaches offset 0, the head segment is the
   * header line and is skipped. At the window cap with the head still
   * unresolved, hit_head stays conservatively false.
   */
  ReadPageBefore_(session_id, byte_offset, max_events = 500, max_bytes = 512 * 1024) {
    this.Guard_(session_id, "ReadPageBefore_");
    try {
      const path = this.LogPath_(session_id);
      if (!existsSync(path)) {
        return { events: [], next_offset: null, hit_head: true };
      }
      const size = statSync(path).size;
      const end = Math.min(byte_offset, size);
      if (!(end > 0)) {
        return { events: [], next_offset: null, hit_head: true };
      }
      let window = SL_READ_WINDOW_BYTES;
      let start = 0;
      let parsed;
      for (;;) {
        start = Math.max(0, end - window);
        const buf = this.ReadFileRange_(path, start, end - start);
        parsed = ParseWindowAndCap_(buf, start, max_events, max_bytes);
        if (start === 0) break;            // whole file head visible
        if (parsed.kept_from > 0) break;   // caps dropped older events → page final
        if (window >= SL_READ_WINDOW_MAX_BYTES) break;
        window *= 2;
      }
      const page = parsed.region.slice(parsed.kept_from);
      return {
        events: page.map((entry) => entry.event),
        next_offset: page.length > 0 ? page[0].line_start : null,
        hit_head: parsed.kept_from === 0 && start === 0,
      };
    } finally {
      this.Release_(session_id);
    }
  }

  /**
   * Read the newest `max_events` / `max_bytes` window of events measured
   * backwards from EOF (snapshot source for storage_gen-stamped sessions,
   * spec 2026-09-17 §5.6 / H4). Returns `{ events, has_more }`:
   *   - events: chrono order (old → new) — the newest suffix of complete
   *     data lines fitting the caps (H5-symmetric: oldest dropped first, a
   *     single event whose serialized line alone exceeds max_bytes is
   *     dropped too);
   *   - has_more: true iff the caps dropped older complete data lines, OR
   *     the window reached SL_READ_WINDOW_MAX_BYTES with earlier bytes
   *     unscanned (conservative, §12.7); false when the whole file head is
   *     visible and served.
   * File absent (0-event session, lazy create never triggered) or empty →
   * `{ events: [], has_more: false }`, never throws. A trailing unterminated
   * line (crash remnant) is dropped — same tolerance as ReadPageBefore_.
   * Implementation mirrors ReadPageBefore_'s window-growth loop over
   * [start, EOF), reusing ReadFileRange_ + the line-boundary parse/cap
   * helpers; the header line at start === 0 is skipped like any non-event
   * line.
   */
  ReadLastEvents_(session_id, max_events = 500, max_bytes = 512 * 1024) {
    this.Guard_(session_id, "ReadLastEvents_");
    try {
      const path = this.LogPath_(session_id);
      if (!existsSync(path)) return { events: [], has_more: false };
      const size = statSync(path).size;
      if (size === 0) return { events: [], has_more: false };
      let window = SL_READ_WINDOW_BYTES;
      let start = 0;
      let parsed;
      for (;;) {
        start = Math.max(0, size - window);
        const buf = this.ReadFileRange_(path, start, size - start);
        parsed = ParseWindowAndCap_(buf, start, max_events, max_bytes);
        if (start === 0) break;            // whole file head visible
        if (parsed.kept_from > 0) break;   // caps dropped older events → final
        if (window >= SL_READ_WINDOW_MAX_BYTES) break;
        window *= 2;
      }
      // kept_from > 0 → caps dropped older complete data lines; start > 0 at
      // loop exit only happens at the window cap with earlier bytes unscanned
      // (both other breaks leave start === 0 or kept_from > 0). Conservative.
      const has_more = parsed.kept_from > 0 || start > 0;
      return {
        events: parsed.region.slice(parsed.kept_from).map((entry) => entry.event),
        has_more,
      };
    } finally {
      this.Release_(session_id);
    }
  }

  /**
   * Linear scan for the line whose event id or frame-level metadata.osc_id
   * (R1 dual-key, 2026-09-17 spec §5.5) equals `event_id`; returns that
   * line's start offset, or null when absent (§5.3 bootstrap: a one-time
   * cost). Scans in SL_SCAN_CHUNK_BYTES chunks; a line straddling a chunk
   * boundary is carried into the next chunk. Only newline-terminated lines
   * are matched — an unterminated trailing line (crash remnant) is never
   * anchored, mirroring ReadPageBefore_ which never serves it either.
   */
  FindLineOffsetById_(session_id, event_id) {
    this.Guard_(session_id, "FindLineOffsetById_");
    try {
      if (typeof event_id !== "string" || event_id.length === 0) return null;
      const path = this.LogPath_(session_id);
      if (!existsSync(path)) return null;
      const size = statSync(path).size;
      if (size === 0) return null;
      const fd = openSync(path, fs_constants.O_RDONLY);
      try {
        let file_pos = 0;      // absolute offset of the next chunk read
        let carry = Buffer.alloc(0);   // unfinished line bytes from prior chunks
        let carry_start = 0;   // absolute offset of carry[0]
        while (file_pos < size) {
          const want = Math.min(SL_SCAN_CHUNK_BYTES, size - file_pos);
          const chunk = Buffer.allocUnsafe(want);
          let read = 0;
          while (read < want) {
            const n = readSync(fd, chunk, read, want - read, file_pos + read);
            if (n <= 0) break;
            read += n;
          }
          if (read < want) break;   // short read (append-only file shrank?) — stop
          file_pos += want;
          const combined = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
          const base = carry_start;
          let seg_start = 0;
          for (let i = 0; i < combined.length; i += 1) {
            if (combined[i] !== 0x0a) continue;
            if (i > seg_start) {
              const event = TryParseJson_(combined.subarray(seg_start, i));
              // R1 dual-key (2026-09-17 spec §5.5): the client bootstrap anchor is the
              // FRAME-level key (first?.metadata?.osc_id ?? first?.id — sharded events
              // stamp the group id into metadata.osc_id while event.id stays the inner
              // id, osc-structured-stream-parser.mjs:241-246); the two key spaces are
              // disjoint by construction. First hit in file order = the frame's
              // earliest event line.
              if (event !== null
                  && (event.id === event_id || event.metadata?.osc_id === event_id)) {
                return base + seg_start;
              }
            }
            seg_start = i + 1;
          }
          carry = Buffer.from(combined.subarray(seg_start));
          carry_start = base + seg_start;
        }
        return null;
      } finally {
        closeSync(fd);
      }
    } finally {
      this.Release_(session_id);
    }
  }

  /**
   * Open a BACKWARD chunked line reader over [0, from_byte) (spec 2026-09-18
   * §5.3 implementation discipline + §5.5 zero-open scan source). Returns
   * `{ ReadChunk_(), Close_() }`:
   *   - ReadChunk_() → `{ rows, head_reached, bytes_scanned, skipped_lines }`,
   *     FULLY SYNCHRONOUS per call (Guard_ single-call sync invariant kept);
   *     rows in NEWEST → OLDEST order (the scan order), each
   *     `{ start_byte, time, type, message_id, status, raw, line_bytes }`:
   *     raw = the parsed line object verbatim, start_byte = the line's first
   *     byte offset, line_bytes = serialized line length without "\n" (the
   *     byte metric for max_folded_bytes / advisory caps). A line straddling
   *     a chunk boundary is carried between chunks — never lost or split.
   *     Malformed lines (bad JSON / empty / header-form / non-string type)
   *     are skipped and counted in skipped_lines (corruption-tolerant read,
   *     ParseWindowAndCap_ precedent). head_reached = true iff byte 0 has
   *     been scanned. from_byte = Infinity → EOF; from_byte = a byte anchor
   *     → lines with start_byte < from_byte only (a line whose tail crosses
   *     from_byte is included whole — the anchor semantics are "strictly
   *     before from_byte by line start").
   *   - Guard_ is held ONLY inside a ReadChunk_() call, never across chunks:
   *     the CALLER's assembly loop yields (setImmediate) between chunks, and
   *     those yield gaps legally admit tap-flush Appends (§5.3 Q4: new
   *     writes' time > cut, excluded by the cold-side time predicate).
   *   - Close_() is idempotent; ReadChunk_() after Close_() throws.
   * Absent file / zero window → every chunk is empty with head_reached true.
   */
  OpenBackwardLineReader_(session_id, from_byte) {
    const path = this.LogPath_(session_id);
    let file_size = 0;
    try { file_size = statSync(path).size; } catch { file_size = 0; }
    const window_end = from_byte === Infinity ? file_size : Math.min(from_byte, file_size);
    // pending: the line whose terminator sits at `term` (absolute, above the
    // scan frontier); its visible body bytes [pos, term) accumulate as the
    // scan descends (a long line spans several chunks). term null until the
    // first terminator is seen — the bytes above it (a line straddling the
    // window top: unterminated tail / cross-anchor partial) are dropped,
    // ReadPageBefore_ tolerance.
    const pending = { term: null, body: Buffer.alloc(0) };
    const state = { closed: false, pos: window_end, total_scanned: 0, skipped: 0, flushed: false };
    const reader = this;
    return {
      session_id,
      ReadChunk_() {
        if (state.closed) {
          throw new Error(`StructuredStorage: ReadChunk_ on closed backward reader (session ${session_id})`);
        }
        if (!(state.pos > 0) || state.flushed) {
          return { rows: [], head_reached: true, bytes_scanned: state.total_scanned, skipped_lines: state.skipped };
        }
        reader.Guard_(session_id, "OpenBackwardLineReader_.ReadChunk_");
        try {
          const want = Math.min(SL_BACKWARD_CHUNK_BYTES, state.pos);
          const chunk_start = state.pos - want;
          const buf = reader.ReadFileRange_(path, chunk_start, want);
          state.total_scanned += want;
          state.pos = chunk_start;
          const rows = [];
          // Walk terminators ("\\n") from the chunk top downward. A line is
          // bounded by two consecutive terminators: its own (above its body)
          // and the previous line's (below, = body start − 1). The first
          // terminator pairs with `pending` (the line straddling down from
          // the previous chunk); each subsequent one closes the line above it.
          let term_abs = pending.term;
          let term_rel = buf.length;
          let found = false;
          let first_pair = true;
          for (let i = buf.length - 1; i >= 0; i -= 1) {
            if (buf[i] !== 0x0a) continue;
            found = true;
            if (term_abs !== null) {
              const seg = buf.subarray(i + 1, term_rel);
              const line = first_pair
                ? Buffer.concat([seg, pending.body])
                : seg;
              if (line.length === 0) {
                state.skipped += 1;               // empty line between terminators
              } else {
                const row = ParseScanRow_(line, chunk_start + i + 1);
                if (row !== null) rows.push(row);
                else state.skipped += 1;
              }
              first_pair = false;
            }
            // else (term_abs === null): the segment above the first
            // terminator is a cross-window-top partial (unterminated tail or
            // mid-line from_byte anchor) — dropped, not counted.
            term_abs = chunk_start + i;
            term_rel = i;
          }
          if (found) {
            // New pending = the line whose terminator is the lowest one found
            // (term_abs): body so far = buf[0, term_rel) — the bytes below it.
            pending.term = term_abs;
            pending.body = Buffer.from(buf.subarray(0, term_rel));
          } else {
            // No terminator in this chunk: the whole chunk is body bytes of
            // the pending line — extend from below (older bytes first).
            pending.body = Buffer.concat([Buffer.from(buf), pending.body]);
          }
          // Head flush: at byte 0 the pending line is the file's first line
          // (its start is 0 by construction). The structured-log header is a
          // structural skip (silent); anything else goes through the row
          // filter (counted as malformed when unparseable).
          if (state.pos === 0) {
            state.flushed = true;
            if (pending.term !== null && pending.body.length > 0) {
              const first = TryParseJson_(pending.body);
              if (!(first !== null && first.kind === "structured-log-header")) {
                const row = ParseScanRow_(pending.body, 0);
                if (row !== null) rows.push(row);
                else state.skipped += 1;
              }
            }
          }
          return { rows, head_reached: state.pos === 0, bytes_scanned: state.total_scanned, skipped_lines: state.skipped };
        } finally {
          reader.Release_(session_id);
        }
      },
      Close_() { state.closed = true; },
    };
  }

  /**
   * True when the file exists and has at least one byte after the header
   * line (R2-Y1: a header-only file is NOT data — byte size alone cannot
   * express that). Conservative on malformed files: any content counts.
   */
  HasDataLines_(session_id) {
    this.Guard_(session_id, "HasDataLines_");
    try {
      const path = this.LogPath_(session_id);
      if (!existsSync(path)) return false;
      const size = statSync(path).size;
      if (size === 0) return false;
      const probe = this.ReadFileRange_(path, 0, Math.min(size, HEADER_PROBE_BYTES));
      const nl = probe.indexOf(0x0a);
      if (nl < 0) return true;   // no newline in the probe — treat as data
      const first = TryParseJson_(probe.subarray(0, nl));
      if (first !== null && first.kind === "structured-log-header") {
        return size > nl + 1;
      }
      return true;               // headerless / malformed — any byte counts as data
    } finally {
      this.Release_(session_id);
    }
  }

  /** True when the structured.log file exists (§5.3 reason discrimination). */
  HasLogFile_(session_id) {
    return existsSync(this.LogPath_(session_id));
  }

  // --- Internal helpers ---

  Guard_(session_id, op) {
    if (this.in_progress_.has(session_id)) {
      throw new Error(`StructuredStorage: re-entrant ${op} on session ${session_id}`);
    }
    this.in_progress_.add(session_id);
  }

  Release_(session_id) {
    this.in_progress_.delete(session_id);
  }

  CloseFd_(session_id) {
    const fd = this.fds_.get(session_id);
    if (fd === undefined) return;
    try { closeSync(fd); } catch { /* ignore */ }
    this.fds_.delete(session_id);
  }

  FsyncFd_(session_id) {
    const fd = this.fds_.get(session_id);
    if (fd === undefined) return;
    try { fsyncSync(fd); } catch { /* ignore */ }
  }

  /**
   * Create the session dir + open the O_APPEND fd; write the header line
   * only when the file is new (size 0 — also self-heals an empty file left
   * by a failed header write). No Guard_ — callers already hold it.
   */
  EnsureSessionLocked_(session_id) {
    const dir = this.SessionDir_(session_id);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "structured.log");
    let initial_size = 0;
    try { initial_size = statSync(path).size; } catch { /* absent */ }
    // Reopen if already open (stop→reactivate without an intervening close).
    this.CloseFd_(session_id);
    const fd = openSync(path, fs_constants.O_WRONLY | fs_constants.O_CREAT | fs_constants.O_APPEND, 0o644);
    this.fds_.set(session_id, fd);
    if (initial_size === 0) {
      const header = { ...HEADER_LINE, created_at: Date.now() };
      const line = Buffer.from(JSON.stringify(header) + "\n", "utf-8");
      try {
        let written = 0;
        while (written < line.length) {
          const n = writeSync(fd, line, written, line.length - written);
          if (n <= 0) throw new Error(`StructuredStorage: header writeSync returned ${n}`);
          written += n;
        }
      } catch (err) {
        // Header-once invariant: never leave an fd that Append would use to
        // write header-less data lines. Close and rethrow; the partial bytes
        // are never trimmed (H2: the log is append-only — its head is never
        // rewritten). Recovery splits by how much of the header landed:
        //   - zero bytes → the file is still empty, so the next open takes
        //     the size-0 branch and retries the header as a new file;
        //   - partial line (~120 bytes, e.g. ENOSPC mid-write) → the file is
        //     non-empty, the header is never retried, and the session
        //     continues as a headerless JSONL. That degrades gracefully: the
        //     partial header is unterminated, so the first event line glues
        //     onto it and the merged line is unparseable — skipped by
        //     ReadPageBefore_ / FindLineOffsetById_ like any corruption;
        //     HasDataLines_ stays conservative-true; and an anchor miss
        //     reaches the honest `anchor-not-found` terminal (single-source
        //     history, spec §5.5 — the raw.log fallback was deleted; a
        //     stamped session has no raw.log to fall back to).
        this.CloseFd_(session_id);
        throw err;
      }
      this.line_counts_.set(session_id, 1); // header = 行 1 (fresh file)
    } else if (!this.line_counts_.has(session_id)) {
      // d5 restart continue: recover the complete-line count from disk so
      // first_log_row stays in the file's REAL line space — restarting at 2
      // beside a stocked log would break the t-b9/t-b11 行号过滤门 exactly-
      // once invariants (first_log_row 是 drain/reconcile 的唯一真值源). A
      // same-process reopen (stop→reactivate) keeps the in-memory counter:
      // the file only ever grew through this instance's Appends, which keep
      // it in sync. An unterminated crash-remnant tail line is NOT a line
      // yet — the same complete-line semantics ReadLogSnapshot_ counts.
      this.line_counts_.set(session_id, this.CountCompleteLines_(path, initial_size));
    }
  }

  /**
   * Read `[start, start + len)` as a fresh Buffer (short-read safe). Opens
   * its own O_RDONLY fd — never the append fd. No Guard_ — callers hold it.
   */
  ReadFileRange_(path, start, len) {
    if (len <= 0) return Buffer.alloc(0);
    const buf = Buffer.allocUnsafe(len);
    const fd = openSync(path, fs_constants.O_RDONLY);
    try {
      let read = 0;
      while (read < len) {
        const n = readSync(fd, buf, read, len - read, start + read);
        if (n <= 0) break;
        read += n;
      }
      return read < len ? Buffer.from(buf.subarray(0, read)) : Buffer.from(buf);
    } finally {
      closeSync(fd);
    }
  }

  /**
   * t-b12: count complete (newline-terminated) lines in [0, bound) of
   * `path` — the SAME line space session-db's ReadLogSnapshot_ /
   * CountCompleteLogLines_ count (byte-level 0x0a counting; UTF-8 multibyte
   * sequences never contain 0x0a, so byte count ≡ text newline count; an
   * unterminated crash-remnant tail is not a line yet). Chunked at
   * SL_SCAN_CHUNK_BYTES so a marathon log (tens of MB) is never buffered
   * whole — this runs once per session per open epoch, never per batch. No
   * Guard_ — callers hold it.
   */
  CountCompleteLines_(path, bound) {
    let count = 0;
    for (let start = 0; start < bound; start += SL_SCAN_CHUNK_BYTES) {
      const len = Math.min(SL_SCAN_CHUNK_BYTES, bound - start);
      const buf = this.ReadFileRange_(path, start, len);
      for (let i = 0; i < buf.length; i += 1) {
        if (buf[i] === 0x0a) count += 1;
      }
      if (buf.length < len) break; // short read (file shrank?) — count what's readable
    }
    return count;
  }
}

// --- Module helpers ---

function TryParseJson_(line_buf) {
  try {
    const value = JSON.parse(line_buf.toString("utf8"));
    return value !== null && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Parse one complete (newline-terminated) log line into a backward-scan row
 * (OpenBackwardLineReader_'s row shape): `{ start_byte, time, type,
 * message_id, status, raw, line_bytes }` — raw verbatim, line_bytes = the
 * serialized line length without "\n" (the byte metric for the folded-caps /
 * advisory in the scan driver). A malformed line (unparseable JSON,
 * structured-log-header form, non-string type) yields null — the reader
 * counts it in skipped_lines (corruption-tolerant read, ParseWindowAndCap_
 * precedent; the header skip here is silent-structural, mirroring
 * ReadPageBefore_'s seg_index === 0 && start === 0 header handling).
 */
function ParseScanRow_(line_buf, start_byte) {
  const event = TryParseJson_(line_buf);
  if (event === null) return null;
  if (event.kind === "structured-log-header") return null;
  if (typeof event.type !== "string" || event.type.length === 0) return null;
  return {
    start_byte,
    time: typeof event.time === "number" ? event.time : null,
    type: event.type,
    message_id: typeof event.message_id === "string" ? event.message_id : null,
    status: typeof event.status === "string" ? event.status : null,
    raw: event,
    line_bytes: line_buf.length,
  };
}

/**
 * Parse one read window into the pre-anchor event region and apply the page
 * caps. `buf` is the window content; `start` its absolute file offset.
 *
 * Segment handling at the boundaries:
 *   - head segment (before the first "\n"): when start > 0 it is a partial
 *     line straddling the window head — discarded (the expanded window
 *     recovers it); when start === 0 it is the file's first line — the
 *     header, skipped (a malformed headerless file falls through to the
 *     data path: never lose an event);
 *   - tail segment (after the last "\n"): either empty (byte_offset is a
 *     line boundary) or a partial line — never served;
 *   - unparseable middle lines are skipped (corruption-tolerant read).
 *
 * Returns `{ region, kept_from }`: region in chrono order as
 * `{ event, line_start, line_bytes }` (line_bytes = serialized line content
 * without "\n", matching CapStructuredEvents_' byte accounting), kept_from =
 * the index where the capped page begins (region.length when the page is
 * empty).
 */
function ParseWindowAndCap_(buf, start, max_events, max_bytes) {
  const region = [];
  let seg_start = 0;
  let seg_index = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] !== 0x0a) continue;
    if (i > seg_start) {
      const line = buf.subarray(seg_start, i);
      const event = TryParseJson_(line);
      if (
        event !== null &&
        !(seg_index === 0 && start > 0) &&                       // partial head
        !(seg_index === 0 && start === 0 && event.kind === "structured-log-header")
      ) {
        region.push({ event, line_start: start + seg_start, line_bytes: line.length });
      }
    }
    seg_index += 1;
    seg_start = i + 1;
  }
  const kept_from = CapRegionFrom_(region, max_events, max_bytes);
  return { region, kept_from };
}

/**
 * Cap the region to the newest suffix fitting max_events / max_bytes —
 * symmetric to CapStructuredEvents_ (session-snapshot.mjs): event cap first,
 * then byte trim from the oldest side; a single event over max_bytes alone
 * is dropped (the cap is a hard wire-size guard, not a keep-one floor).
 */
function CapRegionFrom_(region, max_events, max_bytes) {
  let kept_from = Math.max(0, region.length - Math.max(0, max_events));
  let total = 0;
  for (let i = kept_from; i < region.length; i += 1) {
    total += region[i].line_bytes;
  }
  while (kept_from < region.length && total > max_bytes) {
    total -= region[kept_from].line_bytes;
    kept_from += 1;
  }
  return kept_from;
}
