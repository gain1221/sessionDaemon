// web/server/services/session-archive.mjs
//
// I11 节点会话历史归档：服务本体。
//
// 节点把本机 `session.db` 的 `events` 和 `messages` 两张表加密后按块上传到
// relay（契约 C6），每一行带着它在会话库里的序号。本模块只以只读方式打开
// 会话库；归档进度记在
// `<HappyDir>/session-archive/state.db`，不在任何会话目录里写入。
//
// 触发：会话结束（进程不在）立即归档并把清单标为完整；活跃会话连续
// IDLE_MS 没有新事件、或未归档事件达到 LONG_SESSION_NEW_EVENTS 时归档一次，
// 清单保持未完整。
//
// 上传顺序固定为「块按序号递增，清单最后写」。本机进度只在每块 PUT 成功
// 之后提交，所以进程在任意时刻被杀，重启后都从上一次提交的位置继续；
// 同一序号的块重传时按序号覆盖，不会产生重复分块。
//
// relay 没有归档接口（旧 relay 的 404）或没有配置冷存储（503
// ARCHIVE_DISABLED）时整个服务停用，REPROBE_MS 之后再探测一次。
//
// 接口字段、摘要算法和错误码依照 W6 的接口说明（relay 分支
// feature/i10-cold-storage-archive）。
//
// Spec: docs/superpowers/specs/2026-12-19-node-relay-webai-refactor-program-design.md §4.3 C6、§4.4、§5 I11、§6
// Plan: docs/superpowers/plans/2026-12-19-i11-node-archive-upload.md (t-4 … t-8)

import { existsSync, statSync } from "node:fs";
import {
  DecryptMachineField_,
  EncryptMachineField_,
  RELAY_SERVER_URL,
} from "./relay-machine-client.mjs";
import { HappyDir_ } from "./machine-identity.mjs";
import { RelayDeviceCredentialStore } from "./relay-device-credential-store.mjs";
import {
  ARCHIVE_WIRE_VERSION,
  BuildChunkPlaintext_,
  ManifestDigest_,
  NextChunk_,
  OpenSessionEventsReader_,
  ReadHead_,
  SettledSeq_,
  Sha256Hex_,
} from "./session-archive-chunker.mjs";
import { NewArchiveRelayClient_ } from "./session-archive-relay.mjs";
import { OpenArchiveStore_ } from "./session-archive-store.mjs";

export const ARCHIVE_SWITCH_ENV = "SESSIONDAE_SESSION_ARCHIVE";
export const SCAN_INTERVAL_MS = 60 * 1000;
export const IDLE_MS = 10 * 60 * 1000;
export const LONG_SESSION_NEW_EVENTS = 5000;
export const MAX_PENDING_SESSIONS = 100;
export const REPROBE_MS = 60 * 60 * 1000;
export const FIRST_SCAN_DELAY_MS = 15 * 1000;
const BACKOFF_BASE_MS = 30 * 1000;
const BACKOFF_MAX_MS = 30 * 60 * 1000;
const RECONCILE_MAX_PAGES = 50;
const SCAN_YIELD_EVERY = 10;
// Consecutive relay errors (any session) after which a pass stops early.
const FAILURE_STREAK_LIMIT = 3;
const LOG_PREFIX = "[session-archive]";

const NO_WORK = Object.freeze({ uploaded: 0, failed: 0 });

// The write time of a session db. An empty -wal is skipped: SQLite leaves one
// behind after a read-only open, and it carries a fresh mtime that would make
// an idle session look active.
function DefaultLastWriteMs_(db_path) {
  let latest = 0;
  for (const suffix of ["", "-wal"]) {
    try {
      const stat = statSync(db_path + suffix);
      if (suffix === "-wal" && stat.size === 0) continue;
      latest = Math.max(latest, stat.mtimeMs);
    } catch { /* absent */ }
  }
  return latest;
}

// What "the source changed" means for the head cache: mtime and size of the
// db and of a non-empty -wal.
function DefaultSourceStamp_(db_path) {
  const parts = [];
  for (const suffix of ["", "-wal"]) {
    try {
      const stat = statSync(db_path + suffix);
      if (suffix === "-wal" && stat.size === 0) continue;
      parts.push(`${stat.mtimeMs}:${stat.size}`);
    } catch { /* absent */ }
  }
  return parts.join("|");
}

function DefaultTokenReader_(ctx) {
  const store = new RelayDeviceCredentialStore(ctx?.config?.effective_home);
  return () => {
    try {
      if (!store.HasFreshToken()) return null;
      const read = store.Read();
      return read.ok ? read.token : null;
    } catch {
      return null;
    }
  };
}

/**
 * Build the archive service. Nothing runs until `Start()`. Every external
 * effect is injected through `deps` so tests never touch a real session
 * directory, credential file or relay.
 */
export function CreateSessionArchive_(ctx, deps = {}) {
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? console;
  const idle_ms = deps.idle_ms ?? IDLE_MS;
  const long_session_events = deps.long_session_events ?? LONG_SESSION_NEW_EVENTS;
  const max_pending = deps.max_pending ?? MAX_PENDING_SESSIONS;
  const reprobe_ms = deps.reprobe_ms ?? REPROBE_MS;
  const scan_interval_ms = deps.scan_interval_ms ?? SCAN_INTERVAL_MS;
  const backoff_base_ms = deps.backoff_base_ms ?? BACKOFF_BASE_MS;
  const backoff_max_ms = deps.backoff_max_ms ?? BACKOFF_MAX_MS;
  const open_store = deps.open_store ?? OpenArchiveStore_;
  const yield_ = deps.yield_ ?? (() => new Promise((resolve) => setImmediate(resolve)));
  const get_machine_key = deps.get_machine_key ?? (() => {
    try { return ctx?.machine_client?.GetMachineKey?.() ?? null; } catch { return null; }
  });
  const get_machine_id = deps.get_machine_id ?? (() => {
    try { return ctx?.machine_client?.GetMachineId?.() ?? null; } catch { return null; }
  });
  const list_local_sessions = deps.list_local_sessions ?? (() => ctx?.session_store?.List?.() ?? []);
  const is_alive = deps.is_alive ?? ((sid) => {
    try { return !!ctx?.pty_manager?.IsAlive?.(sid); } catch { return false; }
  });
  const db_path_of = deps.db_path ?? ((sid) => {
    try { return ctx?.session_db?.DbPath_?.(sid) ?? null; } catch { return null; }
  });
  const last_write_ms = deps.last_write_ms ?? DefaultLastWriteMs_;
  const source_stamp = deps.source_stamp ?? DefaultSourceStamp_;
  const open_reader = deps.open_reader ?? OpenSessionEventsReader_;
  const encrypt = deps.encrypt ?? ((plain, key) => EncryptMachineField_(plain, key));
  const decrypt = deps.decrypt ?? ((b64, key) => DecryptMachineField_(b64, key));
  const resolve_relay_sid = deps.resolve_relay_sid
    ?? ((sid) => Promise.resolve(ctx?.machine_client?.WaitForServerSessionId?.(sid, 5) ?? null));
  const get_token = deps.get_token ?? DefaultTokenReader_(ctx);
  const relay = deps.relay ?? NewArchiveRelayClient_({ base_url: RELAY_SERVER_URL, get_token });

  const state_path = deps.store_path
    ?? (() => { try { return `${HappyDir_(ctx?.config?.effective_home)}/session-archive/state.db`; } catch { return null; } })();

  let state_ = "stopped";
  let disabled_reason_ = null;
  let timer_ = null;
  let store_ = null;
  let store_retry_at_ = 0;
  let reprobe_at_ = 0;
  let reconcile_at_ = 0;
  let store_open_warned_ = false;
  // local sid → { key, max_seq }; lets a scan skip reopening databases whose
  // files did not change since the last read.
  const head_cache_ = new Map();
  let pending_count_ = 0;

  function Warn_(message) {
    try { log.warn?.(`${LOG_PREFIX} ${message}`); } catch { /* logging must never break archiving */ }
  }

  function Disable_(reason) {
    state_ = "disabled";
    disabled_reason_ = reason;
    reprobe_at_ = now() + reprobe_ms;
  }

  function EnsureStore_() {
    if (store_) return store_;
    if (now() < store_retry_at_) return null;
    const machine_id = get_machine_id();
    if (!state_path || typeof machine_id !== "string" || machine_id.length === 0) return null;
    store_ = open_store({ path: state_path, machine_id, now });
    if (!store_) {
      store_retry_at_ = now() + backoff_max_ms;
      if (!store_open_warned_) {
        store_open_warned_ = true;
        Warn_(`cannot open the progress file ${state_path}; archiving is paused`);
      }
    }
    return store_;
  }

  function Key_() {
    const key = get_machine_key();
    return Buffer.isBuffer(key) && key.length === 32 ? key : null;
  }

  // local sid → { seq, stamp }: a pass archived every row it could of the
  // database as it was at `stamp`, stopping below an unfinished message.
  const held_ = new Map();

  /** True while such a database has not changed since that pass. */
  function IsHeld_(sid, row) {
    const held = held_.get(sid);
    return !!held && !!row && held.seq === row.source_seq && held.stamp === source_stamp(db_path_of(sid));
  }

  function HasPendingWork_(row) {
    if (!row || row.failed) return false;
    if (row.source_seq > row.archived_to_seq && !IsHeld_(row.local_sid, row)) return true;
    if (row.source_seq === 0) return false;
    if (row.manifest_archived_to !== row.archived_to_seq) return true;
    return !!row.complete === is_alive(row.local_sid);
  }

  /** Decide whether `sid` needs an archive pass. Nothing is written here. */
  function ClassifySession_(sid) {
    const row = store_.GetSession(sid);
    if (HasPendingWork_(row)) return { row, triggered: true };
    const head = ReadSource_(sid);
    // No growth since the last decision: still parked (not idle yet, queue
    // full, or rejected).
    if (!head || (head.max_seq <= (row?.source_seq ?? 0) && !held_.has(sid))) return { row, triggered: false };
    if (IsHeld_(sid, row)) return { row, triggered: false };
    const archived_to = row?.archived_to_seq ?? 0;
    const alive = is_alive(sid);
    const triggered = !alive
      || head.max_seq - archived_to >= long_session_events
      || now() - last_write_ms(db_path_of(sid)) >= idle_ms;
    return { row, triggered, source_seq: head.max_seq, reset_failure: row?.failed ? 1 : 0 };
  }

  function ReadSource_(sid) {
    const path = db_path_of(sid);
    if (!path || !existsSync(path)) {
      head_cache_.delete(sid);
      return null;
    }
    const key = source_stamp(path);
    const cached = head_cache_.get(sid);
    if (cached && cached.key === key) return { max_seq: cached.max_seq };
    const reader = open_reader(path);
    if (!reader) return null;
    try {
      const head = ReadHead_(reader);
      if (head.max_seq > 0) head_cache_.set(sid, { key, max_seq: head.max_seq });
      return head;
    } finally {
      reader.Close();
    }
  }

  async function ScanOnce_() {
    const result = { queued: 0, waiting_for_id: 0 };
    if (state_ !== "running" || !EnsureStore_()) return result;
    const queued_rows = store_.ListSessions().filter(HasPendingWork_);
    const queued_ids = new Set(queued_rows.map((row) => row.local_sid));
    let slots = Math.max(0, max_pending - queued_rows.length);
    result.queued = queued_rows.filter((row) => row.relay_sid).length;
    result.waiting_for_id = queued_rows.length - result.queued;
    let examined = 0;
    for (const session of list_local_sessions()) {
      const sid = session?.id;
      if (typeof sid !== "string" || sid.length === 0) continue;
      // Reading every session db is synchronous work on the PTY's event loop;
      // hand the loop back between small batches.
      if (examined > 0 && examined % SCAN_YIELD_EVERY === 0) await yield_();
      examined += 1;
      const classified = ClassifySession_(sid);
      if (!classified.triggered) continue;
      let relay_sid = classified.row?.relay_sid ?? null;
      if (!relay_sid) {
        relay_sid = await resolve_relay_sid(sid);
        if (!relay_sid) {
          // No relay session id yet: nothing to key the archive by. It does
          // not take a queue slot.
          result.waiting_for_id += 1;
          continue;
        }
      }
      if (queued_ids.has(sid)) {
        if (!classified.row?.relay_sid) {
          store_.UpsertSession(sid, { relay_sid });
          result.waiting_for_id -= 1;
          result.queued += 1;
        }
        continue;
      }
      if (slots <= 0) continue;
      const fields = { relay_sid, source_seq: classified.source_seq };
      if (classified.reset_failure) fields.failed = 0;
      store_.UpsertSession(sid, fields);
      slots -= 1;
      result.queued += 1;
    }
    pending_count_ = result.queued + result.waiting_for_id;
    return result;
  }

  function Backoff_(row, retry_after_ms = null) {
    const attempts = (row.attempts || 0) + 1;
    // A relay Retry-After replaces the exponential step (spec 4.3 #7), clamped
    // so a bad header can neither spin nor park the row forever. The attempts
    // counter still advances so the exponential ladder resumes where it left.
    const delay = Number.isFinite(retry_after_ms) && retry_after_ms > 0
      ? Math.min(backoff_max_ms, Math.max(1000, retry_after_ms))
      : Math.min(backoff_base_ms * 2 ** (attempts - 1), backoff_max_ms);
    return { attempts, next_attempt_at: now() + delay };
  }

  /** Record a failed attempt on the row, per the outcome's kind. */
  function RecordFailure_(row, result) {
    if (result.kind === "unsupported") {
      // No archive API (old relay) or no cold storage configured: this is
      // about the relay, not the session. The row keeps its place and is
      // retried when the service probes again.
      Disable_("relay_unsupported");
      Warn_(`relay cannot accept archives (${result.code || `status ${result.status}`}); archiving is off until the next probe`);
      return;
    }
    if (result.kind === "session_gone" || result.kind === "rejected") {
      // The relay says this must not be retried as-is. Park the session until
      // its history grows.
      store_.UpsertSession(row.local_sid, {
        failed: 1,
        last_error: `${result.kind} ${result.code || `status ${result.status}`}`,
      });
      Warn_(`archive of ${row.local_sid} stopped: ${result.kind} ${result.code || `status ${result.status}`}; parked until the session grows`);
      return;
    }
    const backoff = Backoff_(row, result.retry_after_ms ?? null);
    store_.UpsertSession(row.local_sid, {
      ...backoff,
      last_error: `${result.kind} ${result.code || `status ${result.status}`}`,
    });
    // One line on the first failure, then one per backoff cap so a session
    // stuck on an expired credential is not silent forever.
    if (backoff.attempts === 1 || backoff.next_attempt_at - now() >= backoff_max_ms) {
      Warn_(`archive of ${row.local_sid} failed (${result.kind} ${result.code || `status ${result.status}`}); retrying with backoff`);
    }
  }

  /**
   * Upload every missing chunk of one session, then its manifest.
   *
   * Two sequence spaces are involved. `archived_to_seq` is the session db's
   * own `seq`, which has gaps (both tables and the completion slots share one
   * counter) and is what the reader resumes from. The numbers sent to the
   * relay are a contiguous 0-based index over the archived rows, because the
   * contract requires each chunk's `first_seq` to be the previous chunk's
   * `last_seq + 1`.
   *
   * While the session is alive the pass stops below the oldest unfinished
   * message: that row is still being rewritten, and a chunk, once accepted,
   * is never sent again. The last pass of an ended session has no such bound,
   * so the manifest's `complete` is true only after every row of both tables
   * that exists at that moment is uploaded.
   */
  /** A session database that cannot be queried must not hold a queue slot. */
  function DropUnreadable_(sid) {
    store_.DeleteSession(sid);
    held_.delete(sid);
    Warn_(`session database of ${sid} cannot be read; its archive progress row was dropped`);
  }

  async function ArchiveSession_(row) {
    const key = Key_();
    if (!key) return "skipped";
    const sid = row.local_sid;
    const reader = open_reader(db_path_of(sid));
    if (!reader) {
      // The session database is gone or unreadable. Drop this service's own
      // bookkeeping so the row cannot hold a queue slot forever.
      store_.DeleteSession(sid);
      held_.delete(sid);
      return "skipped";
    }
    // Taken once: a session that ends while this pass runs gets an incomplete
    // manifest and one more, unbounded pass — never "complete" above rows that
    // were left out.
    const alive = is_alive(sid);
    const stamp = source_stamp(db_path_of(sid));
    let upto_seq = null;
    if (alive) {
      try {
        upto_seq = SettledSeq_(reader);
      } catch {
        DropUnreadable_(sid);
        return "skipped";
      }
    }
    try {
      const committed = store_.ListChunks(sid);
      let db_after = row.archived_to_seq;
      let n = committed.length;
      let first_seq = committed.length > 0 ? committed[committed.length - 1].last_seq + 1 : 0;
      for (;;) {
        if (ctx?.shutting_down) return "skipped";
        // A chunk staged before an earlier attempt is re-sent byte for byte,
        // so the relay deduplicates it instead of seeing a second version.
        const staged = store_.GetStagedChunk(sid);
        let record;
        if (staged && staged.n === n && staged.first_seq === first_seq) {
          record = staged;
        } else {
          let chunk;
          try {
            chunk = NextChunk_(reader, db_after, upto_seq);
          } catch {
            // The database opened but cannot be queried (truncated, corrupt).
            // That must not read as "no more events": drop the row instead.
            DropUnreadable_(sid);
            return "skipped";
          }
          if (!chunk) break;
          if (staged) store_.ClearStagedChunk(sid);
          const data_b64 = encrypt(BuildChunkPlaintext_({ session_id: sid, rows: chunk.rows }), key);
          record = {
            n,
            first_seq,
            last_seq: first_seq + chunk.rows.length - 1,
            count: chunk.rows.length,
            digest: Sha256Hex_(Buffer.from(data_b64, "base64")),
            data_b64,
            db_last_seq: chunk.last_seq,
          };
          store_.StageChunk(sid, record);
        }
        // The wire body carries only the contract's fields.
        const { count, data_b64, db_last_seq, ...wire } = record;
        const result = await relay.PutChunk({ sid: row.relay_sid, ...wire, data_b64 });
        if (!result.ok) {
          RecordFailure_(row, result);
          return "failed";
        }
        // Progress is committed only after the relay accepted the chunk.
        store_.CommitChunkProgress(sid, {
          archived_to_seq: db_last_seq,
          chunk_count: n + 1,
          chunk: { n, first_seq: record.first_seq, last_seq: record.last_seq, count, digest: record.digest },
        });
        db_after = db_last_seq;
        n += 1;
        first_seq = record.last_seq + 1;
        await yield_();
      }
      if (upto_seq !== null) {
        // The pass archived all it could of the rows the database held: it
        // stopped below an unfinished message. The session is held until the
        // database changes, instead of taking a queue slot on every scan.
        held_.set(sid, { seq: row.source_seq, stamp });
      } else {
        // Nothing unfinished this time: an earlier hold no longer applies.
        held_.delete(sid);
      }
      const chunks = store_.ListChunks(sid);
      if (chunks.length === 0) return "skipped";
      // Asked again here, not taken at the start of the pass: a session that
      // came back while this pass ran is left incomplete too.
      const complete = !alive && !is_alive(sid);
      if (n === committed.length && row.manifest_archived_to === db_after && !!row.complete === complete) {
        // Nothing was added and the manifest would say exactly what the relay
        // already holds.
        return "unchanged";
      }
      const manifest = {
        v: ARCHIVE_WIRE_VERSION,
        archived_seq: chunks[chunks.length - 1].last_seq,
        chunks: chunks.length,
        complete,
        digest: ManifestDigest_(chunks.map((c) => c.digest)),
      };
      const result = await relay.PutManifest({ sid: row.relay_sid, manifest });
      if (!result.ok) {
        RecordFailure_(row, result);
        return "failed";
      }
      // The relay's answer is the authority on what "archived up to" means.
      if (result.body && (result.body.archived_seq !== manifest.archived_seq || result.body.chunks !== manifest.chunks)) {
        Warn_(`relay reported archived_seq=${result.body.archived_seq} chunks=${result.body.chunks} for ${sid}; expected ${manifest.archived_seq}/${manifest.chunks}`);
      }
      store_.CommitManifest(sid, { complete });
      store_.UpsertSession(sid, { attempts: 0, next_attempt_at: 0, last_error: null });
      return "uploaded";
    } finally {
      reader.Close();
    }
  }

  async function FlushOnce_() {
    const flush = { uploaded: 0, failed: 0 };
    if (state_ !== "running" || !EnsureStore_()) return flush;
    const due = store_.ListSessions().filter((row) => HasPendingWork_(row) && row.relay_sid && row.next_attempt_at <= now());
    let streak = 0;
    for (const row of due) {
      if (ctx?.shutting_down) break;
      try {
        const outcome = await ArchiveSession_(row);
        if (outcome === "uploaded") {
          flush.uploaded += 1;
          streak = 0;
        } else if (outcome === "failed") {
          flush.failed += 1;
          streak += 1;
        }
      } catch (error) {
        flush.failed += 1;
        streak += 1;
        if (error?.code !== "ARCHIVE_STORE_WRITE_FAILED") {
          // An error that belongs to this session only (read, encode). Park
          // the row and keep the rest of the queue moving.
          store_.UpsertSession(row.local_sid, { ...Backoff_(row), last_error: `error ${error?.code || error?.message}` });
          Warn_(`archive of ${row.local_sid} interrupted (${error?.code || error?.message}); retrying later`);
        } else {
          // A progress write failed (full disk). Committed progress is
          // unchanged, so the next attempt resends the same chunk index.
          // Reopen the store and pause every upload for a while instead of
          // spinning on a broken disk.
          try { store_?.Close(); } catch { /* ignore */ }
          store_ = null;
          store_retry_at_ = now() + backoff_base_ms;
          store_open_warned_ = false;
          Warn_(`archive progress could not be saved (${error?.message}); uploads pause and retry later`);
          break;
        }
      }
      if (streak >= FAILURE_STREAK_LIMIT) {
        Warn_(`${FAILURE_STREAK_LIMIT} archive attempts failed in a row; the rest wait for the next scan`);
        break;
      }
      if (state_ !== "running") break;
    }
    pending_count_ = store_ ? store_.ListSessions().filter(HasPendingWork_).length : pending_count_;
    return flush;
  }

  /**
   * Map local session ids to relay session ids by reading the relay's own
   * session list. Covers sessions that ended while this process was down;
   * the in-process lookup in the scan covers live ones.
   */
  async function ReconcileSessionIds_() {
    const result = { mapped: 0, error: null };
    if (state_ !== "running" || !EnsureStore_()) return result;
    const key = Key_();
    const machine_id = get_machine_id();
    if (!key || typeof machine_id !== "string") return result;
    const known = new Set(list_local_sessions().map((s) => s?.id).filter(Boolean));
    let cursor = null;
    for (let page = 0; page < RECONCILE_MAX_PAGES; page++) {
      if (ctx?.shutting_down) break;
      const listed = await relay.ListSessionPage({ cursor });
      if (!listed.ok) {
        result.error = listed.kind;
        break;
      }
      for (const session of listed.sessions) {
        const meta = DecryptMetadata_(session?.metadata, key);
        if (!meta || meta.machineId !== machine_id) continue;
        const sid = meta.localSessionId;
        if (typeof sid !== "string" || !known.has(sid)) continue;
        if (store_.GetSession(sid)?.relay_sid === session.id) continue;
        store_.UpsertSession(sid, { relay_sid: session.id });
        result.mapped += 1;
      }
      if (!listed.next_cursor) break;
      cursor = listed.next_cursor;
    }
    return result;
  }

  function DecryptMetadata_(b64, key) {
    if (typeof b64 !== "string" || b64.length === 0) return null;
    try {
      const plain = decrypt(b64, key);
      return plain ? JSON.parse(plain.toString("utf8")) : null;
    } catch {
      return null;
    }
  }

  async function Tick_() {
    timer_ = null;
    if (state_ === "disabled") {
      if (disabled_reason_ !== "relay_unsupported" || now() < reprobe_at_) {
        Schedule_();
        return;
      }
      state_ = "running";
      disabled_reason_ = null;
    }
    if (state_ !== "running") return;
    try {
      const scanned = await ScanOnce_();
      // The relay's session list is only needed to map ids for sessions the
      // in-process lookup does not know (they ended while this process was
      // down). Read it only when something is waiting, and at most once per
      // REPROBE_MS.
      if (scanned.waiting_for_id > 0 && now() >= reconcile_at_) {
        reconcile_at_ = now() + reprobe_ms;
        await ReconcileSessionIds_();
        await ScanOnce_();
      }
      await FlushOnce_();
    } catch (error) {
      Warn_(`scan failed (${error?.code || error?.message})`);
    }
    Schedule_();
  }

  function Schedule_() {
    if (state_ !== "running" && state_ !== "disabled") return;
    if (timer_) return;
    timer_ = setTimeout(() => { void Tick_(); }, scan_interval_ms);
    timer_.unref?.();
  }

  return {
    Start() {
      if (state_ !== "stopped") return;
      const enabled = deps.enabled ?? process.env[ARCHIVE_SWITCH_ENV] !== "0";
      if (!enabled) {
        state_ = "disabled";
        disabled_reason_ = "switch_off";
        log.log?.(`${LOG_PREFIX} disabled by ${ARCHIVE_SWITCH_ENV}=0`);
        return;
      }
      state_ = "running";
      timer_ = setTimeout(() => { void Tick_(); }, deps.first_scan_delay_ms ?? FIRST_SCAN_DELAY_MS);
      timer_.unref?.();
    },
    Stop() {
      if (timer_) clearTimeout(timer_);
      timer_ = null;
      state_ = "stopped";
      try { store_?.Close(); } catch { /* ignore */ }
      store_ = null;
    },
    ScanOnce_,
    FlushOnce_,
    ReconcileSessionIds_,
    Tick_,
    Status_() {
      // While the store is closed after a write failure, report the last
      // known count rather than a misleading zero.
      if (store_) {
        try { pending_count_ = store_.ListSessions().filter(HasPendingWork_).length; } catch { /* ignore */ }
      }
      return { state: state_, disabled_reason: disabled_reason_, pending: pending_count_ };
    },
  };
}

/** index.mjs wiring: build + start, never fatal to boot. */
export function StartSessionArchive_(ctx) {
  try {
    if (ctx.session_archive) return ctx.session_archive;
    const service = CreateSessionArchive_(ctx);
    ctx.session_archive = service;
    service.Start();
    return service;
  } catch (error) {
    console.warn(`${LOG_PREFIX} not started: ${error?.message || error}`);
    return null;
  }
}
