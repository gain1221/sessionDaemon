// web/server/services/session-storage.mjs
//
// Per-session append-only storage: one raw-byte log per session under
// `{data_dir}/sessions/{id}/raw.log`, no write-time spinner filtering.
// Replaces the legacy `scrollback.mjs` ring buffer.
//
// Design references:
//   docs/superpowers/specs/2026-06-02-session-management-redesign-design.md
//     §4.2 SessionStorage API
//     §4.8 Sync semantics + PTY exit ordering
//     §4.9 Integrity check

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  renameSync,
  statSync,
  truncateSync,
  writeSync,
  constants as fs_constants,
  existsSync,
} from "node:fs";
import { join, resolve, relative } from "node:path";
import { Buffer } from "node:buffer";
import { AssertSafeSessionId } from "./session-id.mjs";

const RAW_TAIL_BYTES = 2 * 1024 * 1024;   // §4.2: 2MB tail ring
const TRUNC_AT_BYTES = 8 * 1024 * 1024;   // §4.2: compact when file > 8MB
// 深读上限(2026-11-25):与 TRUNC_AT_BYTES 对齐 —— raw.log 超过 8MB 即被压到
// 2MB,再宽没有意义。仅供快照 raw 臂的「2MB 尾窗 0 事件」升级路径使用。
export const DEEP_TAIL_MAX_BYTES = 8 * 1024 * 1024;
const TRUNC_TARGET   = 2 * 1024 * 1024;   // §4.2: keep last 2MB after compaction
const INTEGRITY_TAIL = 4096;              // §4.9: scan last 4KB for partial ESC

export class SessionStorage {
  constructor(data_dir) {
    if (!data_dir) {
      throw new Error("SessionStorage requires a non-empty data_dir");
    }
    this.dir_ = join(data_dir, "sessions");
    this.fds_ = new Map();           // session_id → append fd
    // session_id → { buf: Buffer (size RAW_TAIL_BYTES), head: number, filled: boolean }
    // True circular buffer: `head` is the next-write position and also points
    // one past the newest byte. When `filled` is false, the valid bytes are
    // buf[0..head] (linear). When `filled` is true, the valid range wraps —
    // logical order is buf[head..cap] then buf[0..head]. This makes Append
    // O(N) in the *chunk size*, not O(cap), which the old shift-based ring
    // could not guarantee.
    this.tail_cache_ = new Map();
    this.snapshot_seq_ = new Map();  // session_id → monotonic int (in-memory only — see §4.3)
    // H-2: Bytes appended since last TruncateHead. Used to trigger periodic
    // compaction without statSync per Append. See AppendBytesSinceTrunc_
    // threshold below.
    this.bytes_since_trunc_ = new Map();  // session_id → bytes since last truncation
    // Per-session re-entrancy guard. Sync ops on Node's event loop cannot
    // truly race, but the guard catches accidental nested calls and provides
    // a clear failure mode if a future change introduces async paths.
    this.in_progress_ = new Set();
  }

  // --- Path helpers ---

  SessionDir_(session_id) {
    AssertSafeSessionId(session_id);
    const dir = resolve(this.dir_, session_id);
    const rel = relative(resolve(this.dir_), dir);
    if (rel === "" || rel.startsWith("..") || rel.includes(":")) {
      throw new Error(`SessionStorage: session path escapes storage root for ${JSON.stringify(session_id)}`);
    }
    return dir;
  }

  RawLogPath_(session_id) {
    return join(this.SessionDir_(session_id), "raw.log");
  }

  // --- Lifecycle ---

  /**
   * Idempotent: creates the session directory, runs the integrity check,
   * and opens an O_APPEND fd. Safe to call multiple times.
   */
  EnsureSession(session_id) {
    this.Guard_(session_id, "EnsureSession");
    try {
      const dir = this.SessionDir_(session_id);
      mkdirSync(dir, { recursive: true });

      const path = this.RawLogPath_(session_id);
      // Crash recovery: if file exists with trailing partial ANSI escape,
      // truncate the bad tail. See §4.9.
      if (existsSync(path)) {
        this.IntegrityCheck_(path);
      }

      // Reopen fd if already open — this can happen if EnsureSession is
      // called after a stop without an intervening CloseSession.
      this.CloseFd_(session_id);
      // O_APPEND guarantees every write lands at end-of-file even if other
      // processes append concurrently. We are the single writer (I7) but
      // O_APPEND is still defensive against unexpected concurrency.
      const fd = openSync(path, fs_constants.O_WRONLY | fs_constants.O_CREAT | fs_constants.O_APPEND, 0o644);
      this.fds_.set(session_id, fd);
      // H-2: Seed the bytes-since-trunc counter with the current file size
      // so a server restart on a near-full log triggers compaction at the
      // expected size, not after another TRUNC_AT_BYTES bytes are appended.
      let initial_size = 0;
      try { initial_size = statSync(path).size; } catch { /* ignore */ }
      this.bytes_since_trunc_.set(session_id, initial_size);
      // Seed the ring from the disk tail at fd-open time. Without this, the
      // ring is born from the first Append after (re)open — for a respawned
      // session that first Append is the CLI's resume re-render, so the ring
      // holds ONLY post-respawn bytes and ReadTail's warm fast path never
      // merges the pre-restart history back in: snapshots go blind to the
      // entire on-disk session. Mirrors TruncateHead's reseed (I2: disk is
      // the source of truth; the ring is only a warm cache of its tail).
      if (initial_size > 0) {
        // Best-effort: the ring is only a warm cache (I2) — a seed failure
        // (EMFILE, EACCES, transient fs error) must never fail session open.
        // Degrade to the pre-seed behavior: ring born lazily from the first
        // Append / first cold ReadTail.
        try {
          const tail = this.ReadFileTailLocked_(path, RAW_TAIL_BYTES);
          if (tail !== null && tail.length > 0) {
            this.SeedRingFrom_(session_id, tail);
          }
        } catch (err) {
          console.warn(`[session-storage] ring seed ${session_id} failed (degrading to lazy warm): ${err.message}`);
        }
      }
    } finally {
      this.Release_(session_id);
    }
  }

  /** Flush + close fd. Keeps file on disk. */
  CloseSession(session_id) {
    this.Guard_(session_id, "CloseSession");
    try {
      this.FsyncFd_(session_id);
      this.CloseFd_(session_id);
      this.tail_cache_.delete(session_id);
      this.bytes_since_trunc_.delete(session_id);
      // Keep snapshot_seq_ — sequence numbers persist across stop within the
      // server lifetime; only `DeleteSession` clears them.
    } finally {
      this.Release_(session_id);
    }
  }

  /** Flush + close fd + recursively remove session directory. */
  DeleteSession(session_id) {
    this.Guard_(session_id, "DeleteSession");
    try {
      this.FsyncFd_(session_id);
      this.CloseFd_(session_id);
      this.tail_cache_.delete(session_id);
      this.snapshot_seq_.delete(session_id);
      this.bytes_since_trunc_.delete(session_id);
      const dir = this.SessionDir_(session_id);
      rmSync(dir, { recursive: true, force: true });
    } finally {
      this.Release_(session_id);
    }
  }

  // --- Single writer (sync) ---

  /**
   * Append raw bytes. Updates ring cache and writes through to fd.
   * Throws if EnsureSession has not been called for this session.
   */
  Append(session_id, data) {
    this.Guard_(session_id, "Append");
    let needs_truncate = false;
    try {
      const fd = this.fds_.get(session_id);
      if (fd === undefined) {
        throw new Error(`SessionStorage.Append: session ${session_id} not opened (call EnsureSession first)`);
      }

      // Coerce to Buffer for write + ring update.
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (buf.length === 0) return;

      // I2 invariant — disk is the source of truth. Write to disk FIRST; only
      // update the in-memory ring after the write fully succeeds. If writeSync
      // throws partway (EINTR, EBADF, ENOSPC) the ring stays in lockstep with
      // disk: callers see ReadTail without the failed bytes, and the next
      // EnsureSession's IntegrityCheck_ trims any partial trailing bytes from
      // the file. Reverse order would leave phantom bytes in the cache that
      // disk never received.
      let written = 0;
      while (written < buf.length) {
        const n = writeSync(fd, buf, written, buf.length - written);
        if (n <= 0) {
          throw new Error(`SessionStorage.Append: writeSync returned ${n} for session ${session_id}`);
        }
        written += n;
      }

      // Disk write committed — now safe to mirror into the ring cache.
      this.UpdateRing_(session_id, buf);

      // H-2: Track bytes since last truncation. When the projected file size
      // (start + bytes_since_trunc) reaches TRUNC_AT_BYTES, trigger TruncateHead.
      // Threshold = TRUNC_AT_BYTES - TRUNC_TARGET would only be right when
      // start = TRUNC_TARGET; the simpler invariant "running counter ≥
      // TRUNC_AT_BYTES" tracks the actual file size because EnsureSession
      // seeds the counter with the file's initial bytes.
      const prev = this.bytes_since_trunc_.get(session_id) ?? 0;
      const next_count = prev + buf.length;
      this.bytes_since_trunc_.set(session_id, next_count);
      if (next_count >= TRUNC_AT_BYTES) {
        needs_truncate = true;
      }
    } finally {
      this.Release_(session_id);
    }
    // Run TruncateHead outside the Guard_ window — TruncateHead takes the
    // guard itself, and re-entrant calls throw. This is still single-threaded
    // (Node event loop) so no real race exists; ordering is preserved.
    if (needs_truncate) {
      try {
        this.TruncateHead(session_id, TRUNC_TARGET);
        // After successful truncate, file holds exactly TRUNC_TARGET bytes.
        this.bytes_since_trunc_.set(session_id, TRUNC_TARGET);
      } catch (err) {
        // Don't propagate — Append already succeeded. Worst case the file
        // grows past TRUNC_AT_BYTES until the next attempt. Reset the
        // counter modestly so we retry every TRUNC_AT_BYTES - TRUNC_TARGET
        // bytes rather than every Append.
        console.warn(`[session-storage] TruncateHead ${session_id} failed: ${err.message}`);
        this.bytes_since_trunc_.set(session_id, TRUNC_TARGET);
      }
    }
  }

  // --- Readers ---

  /**
   * Return last `max_bytes` from this session's raw log as a Buffer.
   * Serves from cache if warm; otherwise reads from disk.
   * Returns an empty Buffer when the session has no data or doesn't exist.
   */
  ReadTail(session_id, max_bytes = RAW_TAIL_BYTES) {
    this.Guard_(session_id, "ReadTail");
    try {
      const cap = Math.max(0, Math.min(max_bytes, RAW_TAIL_BYTES));
      if (cap === 0) return Buffer.alloc(0);

      // Warm cache fast path.
      const cached = this.tail_cache_.get(session_id);
      if (cached) {
        const tail = ExtractRingTail_(cached, cap);
        if (tail.length > 0) return tail;
      }

      // Cold path: read from disk.
      const path = this.RawLogPath_(session_id);
      const tail = this.ReadFileTailLocked_(path, cap);
      if (tail === null || tail.length === 0) return Buffer.alloc(0);
      // Warm the cache so subsequent reads avoid disk.
      this.SeedRingFrom_(session_id, tail);
      return tail;
    } finally {
      this.Release_(session_id);
    }
  }

  /**
   * Bounded DEEP tail read for the snapshot raw-arm escalation (2026-11-25).
   *
   * Why it exists: unstamped (compat) sessions rebuild their structured events
   * by re-parsing the raw tail. The standard ReadTail caps at 2MB, but a long
   * streaming session pushes its OSC 9997 frames further back (measured: last
   * frame 2.9MB from EOF), so the parse yields 0 events and the bubble column
   * renders blank. This reads up to DEEP_TAIL_MAX_BYTES straight from disk.
   *
   * Invariants:
   *   - NEVER touches tail_cache_ (the ring is ReadTail's hot-path state; a
   *     deep read must not seed or widen it, or later 2MB windows would return
   *     out-of-window bytes).
   *   - Own O_RDONLY fd, never the append fd cursor.
   *   - Missing / empty / unreadable → null (callers fall back to the shallow
   *     tail; this path must never throw into a snapshot).
   *
   * @returns {Buffer|null}
   */
  ReadTailDeep_(session_id, max_bytes = DEEP_TAIL_MAX_BYTES) {
    this.Guard_(session_id, "ReadTailDeep");
    try {
      const cap = Math.max(0, Math.min(max_bytes, DEEP_TAIL_MAX_BYTES));
      if (cap === 0) return null;
      const path = this.RawLogPath_(session_id);
      const tail = this.ReadFileTailLocked_(path, cap);
      if (tail === null || tail.length === 0) return null;
      return tail;
    } catch {
      // Disk races (file deleted mid-read) are expected on this dead-end path.
      return null;
    } finally {
      this.Release_(session_id);
    }
  }

  /** Raw log size in bytes (0 when the file does not exist). Read-only stat,
   *  no Guard_/fd — used by the snapshot deep-parse memo key (2026-11-25). */
  GetRawLogSize_(session_id) {
    try {
      return statSync(this.RawLogPath_(session_id)).size;
    } catch {
      return 0;
    }
  }

  /** Diagnostic helper — read the entire raw log. Avoid on large files. */
  ReadAll(session_id) {
    this.Guard_(session_id, "ReadAll");
    try {
      const path = this.RawLogPath_(session_id);
      if (!existsSync(path)) return Buffer.alloc(0);
      const st = statSync(path);
      if (st.size === 0) return Buffer.alloc(0);
      const buf = Buffer.allocUnsafe(st.size);
      const fd = openSync(path, fs_constants.O_RDONLY);
      try {
        let read = 0;
        while (read < st.size) {
          const n = readSync(fd, buf, read, st.size - read, read);
          if (n <= 0) break;
          read += n;
        }
        return read < st.size ? Buffer.from(buf.subarray(0, read)) : Buffer.from(buf);
      } finally {
        closeSync(fd);
      }
    } finally {
      this.Release_(session_id);
    }
  }

  // --- Snapshot sequence (in-memory only, per §4.3) ---

  NextSnapshotSeq(session_id) {
    this.Guard_(session_id, "NextSnapshotSeq");
    try {
      const next = (this.snapshot_seq_.get(session_id) ?? -1) + 1;
      this.snapshot_seq_.set(session_id, next);
      return next;
    } finally {
      this.Release_(session_id);
    }
  }

  GetSnapshotSeq(session_id) {
    return this.snapshot_seq_.get(session_id) ?? -1;
  }

  // --- Maintenance ---

  /**
   * Periodic compaction: when file exceeds TRUNC_AT_BYTES, rewrite it to
   * contain only the last `target_bytes`. Sync; runs while no writes are
   * in flight (caller responsibility — currently a no-op until invoked).
   */
  TruncateHead(session_id, target_bytes = TRUNC_TARGET) {
    this.Guard_(session_id, "TruncateHead");
    try {
      const path = this.RawLogPath_(session_id);
      if (!existsSync(path)) return;
      const st = statSync(path);
      if (st.size <= target_bytes) return;

      const tmp_path = path + ".tmp";
      const slice_len = Math.min(target_bytes, st.size);
      const buf = Buffer.allocUnsafe(slice_len);
      const read_fd = openSync(path, fs_constants.O_RDONLY);
      try {
        let read = 0;
        const start = st.size - slice_len;
        while (read < slice_len) {
          const n = readSync(read_fd, buf, read, slice_len - read, start + read);
          if (n <= 0) break;
          read += n;
        }
        if (read < slice_len) {
          throw new Error(`TruncateHead: short read on ${path} (${read}/${slice_len})`);
        }
      } finally {
        closeSync(read_fd);
      }

      // Close current append fd, write tmp, rename over original, reopen.
      this.FsyncFd_(session_id);
      this.CloseFd_(session_id);
      const tmp_fd = openSync(tmp_path, fs_constants.O_WRONLY | fs_constants.O_CREAT | fs_constants.O_TRUNC, 0o644);
      try {
        let written = 0;
        while (written < buf.length) {
          const n = writeSync(tmp_fd, buf, written, buf.length - written);
          if (n <= 0) throw new Error(`TruncateHead: short write on ${tmp_path}`);
          written += n;
        }
        fsyncSync(tmp_fd);
      } finally {
        closeSync(tmp_fd);
      }
      renameSync(tmp_path, path);
      const new_fd = openSync(path, fs_constants.O_WRONLY | fs_constants.O_CREAT | fs_constants.O_APPEND, 0o644);
      this.fds_.set(session_id, new_fd);
      // Reseed ring with the kept bytes.
      this.SeedRingFrom_(session_id, buf);
      // H-2: After truncation, file holds exactly `slice_len` bytes. Reset
      // the counter so direct callers stay in sync with Append's bookkeeping.
      this.bytes_since_trunc_.set(session_id, slice_len);
    } finally {
      this.Release_(session_id);
    }
  }

  /** Enumerate session_ids that have a directory under `{data_dir}/sessions/`. */
  ListSessions() {
    if (!existsSync(this.dir_)) return [];
    const entries = readdirSync(this.dir_, { withFileTypes: true });
    const ids = [];
    for (const e of entries) {
      if (e.isDirectory()) ids.push(e.name);
    }
    return ids;
  }

  /** Best-effort fsync + close of every open fd. Used by shutdown.mjs. */
  Shutdown() {
    for (const [session_id, fd] of this.fds_) {
      try { fsyncSync(fd); } catch { /* ignore */ }
      try { closeSync(fd); } catch { /* ignore */ }
      // Don't leave dangling fd refs.
      this.fds_.delete(session_id);
    }
    this.tail_cache_.clear();
    this.bytes_since_trunc_.clear();
    // Keep snapshot_seq_ — irrelevant after exit anyway.
  }

  // --- Internal helpers ---

  Guard_(session_id, op) {
    if (this.in_progress_.has(session_id)) {
      throw new Error(`SessionStorage: re-entrant ${op} on session ${session_id}`);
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
   * Read the last `cap` bytes of `path` (sync). Returns null when the file
   * is missing or empty; otherwise a fresh Buffer, possibly short when the
   * file shrank mid-read. No Guard_ — callers already hold it (ReadTail
   * cold path, EnsureSession ring seeding). Opens its own O_RDONLY fd —
   * never the append fd cursor.
   */
  ReadFileTailLocked_(path, cap) {
    if (!existsSync(path)) return null;
    const st = statSync(path);
    if (st.size === 0) return null;
    const slice_len = Math.min(cap, st.size);
    const buf = Buffer.allocUnsafe(slice_len);
    const read_fd = openSync(path, fs_constants.O_RDONLY);
    try {
      // Read from (size - slice_len) to size.
      let read = 0;
      const start = st.size - slice_len;
      while (read < slice_len) {
        const n = readSync(read_fd, buf, read, slice_len - read, start + read);
        if (n <= 0) break;
        read += n;
      }
      return read < slice_len
        ? Buffer.from(buf.subarray(0, read))
        : Buffer.from(buf);
    } finally {
      closeSync(read_fd);
    }
  }

  /**
   * Append `buf` into the per-session circular tail cache. Uses a head
   * pointer + `filled` flag so Append is O(incoming.length) regardless of
   * how many times the ring has wrapped — never O(cap).
   */
  UpdateRing_(session_id, buf) {
    let entry = this.tail_cache_.get(session_id);
    if (!entry) {
      entry = { buf: Buffer.allocUnsafe(RAW_TAIL_BYTES), head: 0, filled: false };
      this.tail_cache_.set(session_id, entry);
    }
    const cap = entry.buf.length;
    const incoming = buf.length;
    if (incoming >= cap) {
      // New chunk alone fills (or overruns) the whole ring — keep only its
      // last `cap` bytes, in linear order starting at offset 0.
      buf.copy(entry.buf, 0, incoming - cap, incoming);
      entry.head = 0;
      entry.filled = true;
      return;
    }
    // Write into the ring at `head`, wrapping at the cap boundary.
    const first_chunk = Math.min(cap - entry.head, incoming);
    buf.copy(entry.buf, entry.head, 0, first_chunk);
    if (first_chunk < incoming) {
      // Wrapped — write the remainder at offset 0.
      buf.copy(entry.buf, 0, first_chunk, incoming);
      entry.head = incoming - first_chunk;
      entry.filled = true;
    } else {
      entry.head += first_chunk;
      if (entry.head === cap) {
        entry.head = 0;
        entry.filled = true;
      }
    }
  }

  /** Initialize / replace the ring cache from an existing buffer (e.g. cold read). */
  SeedRingFrom_(session_id, buf) {
    const cap = RAW_TAIL_BYTES;
    const entry = { buf: Buffer.allocUnsafe(cap), head: 0, filled: false };
    const len = buf.length;
    if (len >= cap) {
      // Source already fills the ring; keep only its last `cap` bytes
      // starting at offset 0 (head=0 with filled=true → logical order is
      // buf[0..cap], i.e. linear).
      buf.copy(entry.buf, 0, len - cap, len);
      entry.head = 0;
      entry.filled = true;
    } else if (len > 0) {
      buf.copy(entry.buf, 0, 0, len);
      entry.head = len;
      entry.filled = false;
    }
    this.tail_cache_.set(session_id, entry);
  }

  /**
   * Trim trailing partial ANSI escape sequences from a file.
   * Conservative: only trims when the tail clearly ends mid-escape. Internal
   * corruption is not addressed (xterm.js handles arbitrary byte streams).
   */
  IntegrityCheck_(file_path) {
    const st = statSync(file_path);
    if (st.size === 0) return;
    const tail_len = Math.min(INTEGRITY_TAIL, st.size);
    const buf = Buffer.allocUnsafe(tail_len);
    const fd = openSync(file_path, fs_constants.O_RDONLY);
    let read = 0;
    try {
      const start = st.size - tail_len;
      while (read < tail_len) {
        const n = readSync(fd, buf, read, tail_len - read, start + read);
        if (n <= 0) break;
        read += n;
      }
    } finally {
      closeSync(fd);
    }
    const trim = FindMidSequenceTrim_(buf.subarray(0, read));
    if (trim > 0) {
      truncateSync(file_path, st.size - trim);
      console.log(`[session-storage] trimmed ${trim} trailing partial-escape bytes from ${file_path}`);
    }
  }
}

/**
 * Materialize the last `want` bytes from a circular ring entry as a fresh
 * Buffer (logical-order). Internal, depends only on the entry shape; pulled
 * out of the class so it can be exercised from tests directly.
 *
 * @param {{buf: Buffer, head: number, filled: boolean}} entry
 * @param {number} want
 * @returns {Buffer} — empty when the entry has no valid bytes.
 */
export function ExtractRingTail_(entry, want) {
  const cap = entry.buf.length;
  const valid = entry.filled ? cap : entry.head;
  const slice_len = Math.min(want, valid);
  if (slice_len <= 0) return Buffer.alloc(0);
  if (!entry.filled) {
    // Linear: data lives in buf[0..head]; want last `slice_len` bytes.
    return Buffer.from(entry.buf.subarray(entry.head - slice_len, entry.head));
  }
  // Wrapped. Newest byte is at (head-1) mod cap; oldest in the requested
  // window is at (head + cap - slice_len) mod cap.
  const start = (entry.head + (cap - slice_len)) % cap;
  if (start + slice_len <= cap) {
    // Window does not cross the seam — single copy.
    return Buffer.from(entry.buf.subarray(start, start + slice_len));
  }
  // Two-segment copy across the seam.
  const out = Buffer.allocUnsafe(slice_len);
  const first_len = cap - start;
  entry.buf.copy(out, 0, start, cap);
  entry.buf.copy(out, first_len, 0, slice_len - first_len);
  return out;
}

/**
 * Walk backwards from the end of `buf` looking for the most recent ESC (0x1B).
 * If the bytes between that ESC and the end of `buf` look like an unterminated
 * escape sequence (CSI, OSC, DCS, etc.), return the number of bytes to trim.
 * Otherwise return 0.
 */
export function FindMidSequenceTrim_(buf) {
  // Scan back up to 256 bytes for an ESC — any partial escape that's longer
  // than that is pathological and we leave it alone.
  const MAX_BACKSCAN = 256;
  const end = buf.length;
  const stop = Math.max(0, end - MAX_BACKSCAN);
  let esc = -1;
  for (let i = end - 1; i >= stop; i--) {
    if (buf[i] === 0x1b) { esc = i; break; }
  }
  if (esc < 0) return 0;

  // Bytes after ESC, inclusive of ESC.
  const tail = buf.subarray(esc, end);
  if (tail.length < 2) {
    // Just ESC — partial.
    return tail.length;
  }
  const second = tail[1];

  // CSI: ESC [ ... <final byte in 0x40..0x7E>
  if (second === 0x5b) {
    for (let i = 2; i < tail.length; i++) {
      const c = tail[i];
      if (c >= 0x40 && c <= 0x7e) return 0;        // terminated
    }
    return tail.length;                            // unterminated CSI
  }

  // OSC: ESC ] ... ST (ESC \) or BEL (0x07)
  if (second === 0x5d) {
    for (let i = 2; i < tail.length; i++) {
      if (tail[i] === 0x07) return 0;
      if (tail[i] === 0x1b && i + 1 < tail.length && tail[i + 1] === 0x5c) return 0;
    }
    return tail.length;
  }

  // DCS: ESC P ... ST
  if (second === 0x50) {
    for (let i = 2; i < tail.length; i++) {
      if (tail[i] === 0x1b && i + 1 < tail.length && tail[i + 1] === 0x5c) return 0;
    }
    return tail.length;
  }

  // Two-char escape (ESC + final) — considered terminated.
  return 0;
}
