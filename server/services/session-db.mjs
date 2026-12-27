// web/server/services/session-db.mjs
//
// Structured storage v2 write-side core (MR②, issue #6): one SQLite DB per
// session at `{data_dir}/sessions/{id}/session.db`, fed from the structured
// tap through StructuredStorage.Append's forwarding hook (t-b12). The log
// stays the recovery source of truth — it always lands first and DB failure
// never affects it (spec §5.1); session.db is the derived, queryable twin.
//
// t-b1 scope: open/DDL/seq-counter core + read stubs. t-b3: Append_ write
// routing (foldable streaming 三支 + events + skip). t-b4: terminal-row
// routing — 终态化 UPDATE / 终态覆盖 (ChooseComplete_ incremental mirror) /
// 孤立三态. t-b5: Migrate_ — §6.3 single-transaction boot migration (log
// replayed through the SAME routing) + §6.6 journal read-only usage/model
// backfill. t-b6: §7.4 AssembleMessageEvents_ — the pure F1/F2 assembly
// formula (migration-equivalence invariant ① consumer; MR③ ReadWindow_
// reuses THIS export, ledger #17 — never a second assembly formula).
// t-b7: RegisterFresh_ — the §5.1 fresh-set registration. SessionStore.
// Create's storage_gen stamp block notifies at the same birth event
// (Create-only: load/Update/Import never notify), replacing the "no DB
// file" ad-hoc shape check with the birth event itself (修复铁律 5).
// t-b8: the Append_ lifecycle discriminator — the four-way split that
// makes "restored sessions are NEVER fresh-opened" structurally impossible
// (R2/RED-B): (a) fresh-set/zero-stock → fresh-form Open_; (b) no DB +
// stocked log → buffer + §6.1 self-heal worker spawn; (c) DB ready →
// direct routing; (d) DB present-not-ready / worker in flight → buffer.
// t-b9: the §6.2 drain hardened to the full §5.5/§11.1-③ contract — the
// 行号过滤门 stays ONE gate with exactly two trigger sites
// (RunMigrationWorkerOnce_ + Migrate_'s own commit point: a boot direct
// Migrate_ with no worker absorbs its stale buffer through the SAME gate,
// 无第三机制), time never participates in the predicate (v1 假不变量已
// 废弃), the cursor advances to the batch max inside the drain transaction
// (③(a) replay idempotency), and drain rows continue the seq space through
// the same RouteRow_/NextSeq_ (③ chrono monotonic, §4.3).
// t-b10: the two failure catch faces closed into the §5.4/§6.7 degraded
// state — (1) an Append_ batch's ENVIRONMENTAL failure (disk full / handle
// lost / CANTOPEN — anything that is not a SQLITE_CONSTRAINT data
// violation, classified by errcode in ONE place, never by message text) is
// absorbed by the single RouteArmedBatch_ guard face both route arms share:
// warn + the session enters the degraded_log_only_ set + meta.db_ready
// flips to 0 in its OWN tiny transaction (a flip riding the rolled-back
// batch would be undone with it) + the cursor stays at the last successful
// transaction (失败批不推进 — no holes) + subsequent batches are absorbed
// log-only (never re-buffered, never routed — a direct route on a holed DB
// would compound the hole); data failures still rethrow (§5.3, the t-b8
// single-transaction lock); (2) a migration worker's environmental failure
// RELEASES the buffer (ledger #6: buffer exists ⟺ a drain attempt is
// pending — the failed→retry open window would otherwise grow unboundedly;
// every buffered row is already durable in the log, zero loss) + degrades
// the session; the retry authority moves to the NEXT boot/activation
// worker, which takes over from the log's fixed-length snapshot wholesale
// (全量接手), re-buffers only its own window's arrivals (bounded), and
// re-arms direct routing on success. Migrate_'s commit-point drain catch
// splits keep-vs-release on workers_.has: a worker in flight keeps the
// buffer (its own same-gate drain retries — releasing here would no-op the
// retry into a false success + re-arm + DB hole); no worker (boot direct,
// no in-instance retry) releases + degrades. t-b11 closes the boot half of
// the §5.5 contract: Reconcile_ — the two trigger arms' ONE mechanism (skip
// the committed log_rows prefix, route the suffix through the same RouteRow_,
// cursor-to-full + the db_ready=1 flip in the SAME transaction — a mid-batch
// failure rolls rows/cursor/flip back together and the retry re-enters the
// SAME arm with the cursor unmoved, 零双拼) — plus BootRoute_, the §6.1 gate
// + §6.7 binary routing the boot sweep walks per session: meta row present +
// db_ready=0 (degraded restart) → Reconcile_ repair transfer, NEVER Migrate_
// (replaying Migrate_ over committed partial rows hits message_id UNIQUE →
// environmental classification → an every-boot death loop, §5.4/Y-D); meta
// row absent (atomic-rollback empty / migration-pending / newer version) →
// Migrate_'s idempotent full replay (the newer-version refusal stays
// Migrate_'s loud face); db_ready=1 with the cursor behind the log's
// complete-line count → in-place Reconcile_ heal; cursor current → no-op
// meta return (Migrate_'s idempotent shape mirrored). The gate orders gen-0
// sessions OUT (IsStructuredGen_ — the existing MaybeMigrateGen0_ chain
// converts them first; 排序 only, no gen-0 logic here). Reconcile_ never
// touches the buffer and never drains — the 行号过滤门 keeps its exactly-two
// trigger sites (t-b9 lock); a boot-window buffer is absorbed by the existing
// gate / the boot worker's release face. The t-b13 production wiring is IN:
// SpawnBootMigrations_ (module export — index.mjs's boot sweep over the
// was-active 强制集, gate = BootWorkPending_ probing the same §6.7 forms,
// worker body = RunBootMigrationOnce_ routing through BootRoute_ with the
// t-b10 failure faces ported) and CheckpointAndClose_ (the §7.7 shutdown
// WAL-checkpoint + close sweep — shutdown.mjs PreExitDrain slot after the
// fd sweep).
//
// MR③ t-c1: ReadWindow_ — the §7.2 three-slot interleave cold window (F1
// scan DESC + F2 membership-keyed + events time-cold), the snapshot cold
// segment's DB source. Byte measure = F1 output only (台账 #8); the scan
// measures the fallback-form F1 (complete_json is not in the §7.2
// projection) and the crossing row belongs to the window. The events lower
// bound is DERIVED (messages_below probe): an events-only head/below region
// joins the window whenever no messages remain below it — a literal
// seq >= oldest would strand those rows, break invariant ① on bounded
// reads, and make paging never terminate. reached_begin = !messages_below.
//
// Design references:
//   docs/superpowers/specs/2026-09-19-structured-storage-v2-design.md
//     §4.1 DDL verbatim (PRAGMA user_version = 1 is the schema gate)
//     §4.2 meta single row / events UNIQUE multi-NULL / partial index, no FK
//     §4.3 seq single space — per-session counter, MAX(...)+1 on open,
//          re-open resumes the same formula (ledger #10), only increases
//     §5.1 fresh open writes the meta row immediately; session record
//          absent → record_json '{}' ; the Append_ lifecycle discriminator
//          (t-b8) is the ONLY caller that may reach a fresh-form Open_ —
//          fresh-set membership (Create 打戳 birth event) ∨ zero-stock log;
//          restored sessions with stocked logs are structurally barred
//          (R2/RED-B: the「无 DB 文件」ad-hoc shape check is replaced by the
//          birth event, 修复铁律 5 — fresh-open beside a stocked log would
//          produce a partial-history DB, the poisoning form)
//     §6.1 运行中恢复自愈:restored stocked session's first Append_ spawns
//          the per-session migration worker (MR②'s only migration entry for
//          running-restored sessions; boot/lazy triggers join later)
//     §6.2 buffer: per-session in-memory {row, log_row} with 行号随行
//          (batch-internally ascending from first_log_row); bounded = the
//          single-try window (ledger #6 — buffer exists ⟺ a drain is
//          pending: worker in flight, or the boot migration not yet run);
//          drain 行号过滤门 (t-b9): ONE gate, exactly two trigger sites —
//          RunMigrationWorkerOnce_ (worker 单次尝试, incl. the Migrate_
//          idempotent no-op return) and Migrate_'s own commit point (the
//          boot direct call with no worker absorbs its stale buffer through
//          the SAME gate, 无第三机制); only entries with log_row >
//          committed log_rows are applied (≤ N were replayed by the
//          migration exactly once; time NEVER participates — v1 假不变量
//          已废弃), the cursor advances to the batch max INSIDE the same
//          transaction (§5.5 replay idempotency), and drain rows continue
//          the seq space via the same RouteRow_/NextSeq_ (§4.3, 不变量③)
//     §6.7 state machine: mutually exclusive on-disk forms (no DB / DB
//          without meta row / meta db_ready=0 / db_ready=1) drive the
//          discriminator — no undefined transitions
//     §5.2 write routing table — single criterion = FoldableMessageId_
//          (imported from structured-fold.mjs, K3: never a second copy);
//          lookup key = CLI 组键 (row.message_id), NEVER the minted
//          incremental-row id (裁决 2: messages 行数恒 = 消息数)
//     §5.2 终态化 UPDATE (complete_* 五列 + status + mtime) / 终态覆盖注
//          (Y1: ChooseComplete_ :339-347 的增量镜像 — 序无关;覆盖判定的
//          contentful 钉死为选择-contentful = IsContentfulComplete_ 原样,
//          不查 truncated,与 §7.4 F1 公式的内容-contentful 是两谓词两用途,
//          R2/Y-B) / 孤立三支 (非截断直造 R2/Y-A;截断 → events 规则 5 例外)
//     §5.3 text/thinking append-only (终态行 NEVER 追加); agent_id 只在
//          INSERT 时取行值; one transaction per Append_ batch
//     §5.5 log_rows cursor advances in the SAME transaction as the batch
//          writes (replay idempotency; part-fail rolls back both together);
//          boot reconcile (t-b11): trigger arms (a) db_ready=1 + cursor
//          behind the log's complete-line count (crash-window batch gap; a
//          failed Reconcile_ rolls cursor and flip back → the retry
//          re-enters the SAME arm) and (b) db_ready=0 + meta row present
//          (degraded restart → repair TRANSFER to Reconcile_, never
//          Migrate_); the meta-absent form stays Migrate_'s; both arms share
//          ONE mechanism — skip the ≤ log_rows prefix (committed exactly
//          once already), route the suffix, cursor advance + db_ready flip
//          in the SAME transaction
//     §6.1 gate + boot binary routing (t-b11): kill-switch on ∧
//          storage_gen === 'structured' (gen-0 sessions take the existing
//          MaybeMigrateGen0_ chain FIRST — the gate passes them only after
//          conversion) ∧ structured.log exists; meta row present与否 is the
//          binary router's ONE criterion (§6.7 four mutually-exclusive
//          on-disk forms, no undefined transitions)
//     §6.3 migration = the log replayed as-if-live through RouteRow_ (one
//          code path, equivalence by construction), meta finalized in the
//          SAME transaction (db_ready flips only on COMMIT; a crash leaves
//          NO meta row — the §6.1/§6.7 binary-routing marker)
//     §6.5 data-failure discipline: 畸形行 skip + counted, migration
//          continues, db_ready still flips (毒丸形态 eliminated at the
//          schema root, Y3)
//     §6.6 journal usage/model backfill: READ-ONLY join (台账 #19 red line
//          — journal write paths zero contact); miss → NULL (忠实缺省,
//          ledger #13); fills only NULL columns, never overwrites
//     §7.4 read-side F1/F2 assembly (AssembleMessageEvents_): the {...first}
//          envelope + type/status overrides mirror EmitF1_, the content
//          branch mirrors F1Content_ :382-387 (内容-contentful = with the
//          truncated check — a DIFFERENT predicate from §5.2's
//          选择-contentful, two predicates two purposes, R2/Y-B), the
//          metadata branch mirrors OrTruncated_, isolated rows reproduce
//          SynthesizeF1FromComplete_ through the same literal; slotting is
//          caller-owned per §7.2 (F1 → row.seq, F2 → row.complete_seq)
//     §10 MR② read stubs throw not-ready naming MR③
//   ledger #20 kill-switch: ctx.config.db_storage === false → disabled
//     instance; every entry point no-ops and nothing ever touches disk.
//     undefined (config absent, tests, pre-t-b12 config.mjs) = enabled.
//   web/server/services/structured-storage.mjs — symmetric SessionDir_ /
//   path-escape guard / sessions-root layout (port, not rewrite).

import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AssertSafeSessionId } from "./session-id.mjs";
import { IsStructuredGen_ } from "./storage-gen.mjs";
import { FoldableMessageId_, IsContentfulComplete_, SerializedEventBytes_ } from "./structured-fold.mjs";

// §4.2: SQLite-native schema version gate. cost_usd evolution is a future
// v2 `ALTER TABLE ADD COLUMN` (§14 deferred list) — an unknown newer version
// must never be silently re-initialized.
const SCHEMA_VERSION = 1;

// §4.1 DDL verbatim (meta log_rows row-end comma restored — transcription
// slip in the spec, zero semantic change).
const DDL_SQL = `
CREATE TABLE meta (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  record_json  TEXT NOT NULL,
  db_ready     INTEGER NOT NULL DEFAULT 0,
  migrated_at  INTEGER,
  source       TEXT,
  log_rows     INTEGER NOT NULL DEFAULT 0,
  skipped_rows INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE messages (
  seq             INTEGER NOT NULL UNIQUE,   -- 输出行序(消息首行分配;与 events 共享单一计数器)
  message_id      TEXT NOT NULL UNIQUE,      -- CLI 组键 = 行 message_id 域(路由查找键;post-B 增量行 minted id ≠ 组键)
  first_event_id  TEXT UNIQUE,               -- F1.id(三源反查第一源)
  agent_id        TEXT,                      -- NULL = 主线程(裁决 5)
  first_json      TEXT NOT NULL,             -- F1 信封 verbatim
  complete_json   TEXT,                      -- F2 verbatim;NULL = 未终态
  complete_seq    INTEGER,                   -- F2 的 chrono 槽
  complete_event_id TEXT,                    -- 三源 dedup 锚点之二
  text            TEXT NOT NULL DEFAULT '',
  thinking        TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'streaming',
  frag_truncated  INTEGER NOT NULL DEFAULT 0,  -- 增量行 metadata.truncated 之 OR
  usage_json      TEXT,                      -- content.token_usage verbatim(SDK 四字段,裁决 3)
  model           TEXT,
  mtime           INTEGER NOT NULL
);
CREATE INDEX idx_messages_agent ON messages(agent_id, seq DESC);
CREATE TABLE events (
  seq          INTEGER NOT NULL UNIQUE,   -- 同一 seq 空间
  event_id     TEXT UNIQUE,               -- 可空——SQLite UNIQUE 多 NULL 合法共存;无 id 行不去重(镜像 fold seen_ids)
  agent_id     TEXT,
  message_id   TEXT,
  time         INTEGER,                   -- NULL = 行不携带,谓词恒冷(与文件路径 null time 同判)
  payload_json TEXT NOT NULL              -- 原行 JSON verbatim(整行)
);
CREATE INDEX idx_events_message ON events(message_id) WHERE message_id IS NOT NULL;
CREATE INDEX idx_events_agent   ON events(agent_id)   WHERE agent_id IS NOT NULL;
`;

// 2026-11-23:agent 形状通知行的 task_id 部分索引 —— 终态兜底读面
// (AGENT_NOTIFICATION_ROWS_SQL)按 task_id 归属通知行,没有该索引就只能
// 扫 seq 尾部。纯附加索引、不改任何数据;既有库在 Open_ 时 IF NOT EXISTS
// 懒建一次(首次构建 ~数十 ms,此后零成本)。不属于 schema 版本变更。
const NOTIFICATION_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_events_notification_task " +
  "ON events(json_extract(payload_json,'$.content.task_id')) " +
  "WHERE json_extract(payload_json,'$.type') = 'task_notification'";

// §5.1 fresh open commits db_ready=1 in the same transaction as the DDL —
// a crash mid-open rolls the whole thing back to user_version=0, so the
// next open re-runs the fresh path instead of hitting half-created tables.
const FRESH_META_SQL =
  "INSERT INTO meta (id, record_json, db_ready, migrated_at, source, log_rows, skipped_rows) " +
  "VALUES (1, ?, 1, NULL, 'fresh', 0, 0)";

// §4.3 / ledger #10: the durable counter state IS the written rows — open
// derives the next seq from all three seq slots. MAX ignores NULL
// (un-finalized complete_seq) and COALESCE maps an empty DB to 0.
const NEXT_SEQ_SQL =
  "SELECT COALESCE(MAX(v), 0) + 1 AS next FROM (" +
  "SELECT seq AS v FROM messages " +
  "UNION ALL SELECT complete_seq FROM messages " +
  "UNION ALL SELECT seq AS v FROM events)";

// --- §5.2 write-routing statements (t-b3) -----------------------------------
//
// Lookup key = the CLI 组键 (row.message_id). A post-B incremental row's
// minted id is NEVER the key — an id-keyed lookup would INSERT one messages
// row per 32KB segment, the exact 备选乙 裁决 2 rejects (行数恒 = 消息数).

// (1) foldable streaming, 组键查无 → INSERT (status pinned 'streaming';
// complete_*/usage_json/model stay NULL until t-b4's 终态化).
const MSG_INSERT_SQL =
  "INSERT INTO messages (seq, message_id, first_event_id, agent_id, first_json, " +
  "text, thinking, status, frag_truncated, mtime) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, 'streaming', ?, ?)";

// (2)/(3) existing row (streaming, or complete receiving a 迟到片段) →
// append-only UPDATE: 顺序 concat + frag_truncated OR 累积 (§5.3: text/
// thinking 只 append,永不重写;终态行 content 永不进入此轨).
const MSG_APPEND_SQL =
  "UPDATE messages SET text = text || ?, thinking = thinking || ?, " +
  "frag_truncated = MAX(frag_truncated, ?), mtime = ? WHERE message_id = ?";

// 组键查行(§5.2 单一查找面,streaming/complete 两轨共用):existence +
// 现状态 + 现终态行 verbatim —— 覆盖判定对「现终态」跑与 fold 同一条
// 选择谓词(IsContentfulComplete_,import 复用,K3)。
const MSG_LOOKUP_SQL = "SELECT status, complete_json FROM messages WHERE message_id = ?";

// 终态化 UPDATE(§5.2):complete_* 五列 + status + mtime。text/thinking/
// first_* 恒不回写(§5.3:覆盖是终态选择的序无关化,不是内容重写);旧
// complete_seq 作废,新槽 = next(seq 空间允许空洞,§4.3)。
const MSG_FINALIZE_SQL =
  "UPDATE messages SET status = 'complete', complete_seq = ?, complete_json = ?, " +
  "complete_event_id = ?, usage_json = ?, model = ?, mtime = ? WHERE message_id = ?";

// 孤立非截断 complete 直造(§5.2):INSERT + complete_* 同批 —— synth-F1 与
// F2 同 id 相邻(first_event_id == complete_event_id == 行 id;seq 与
// complete_seq 相邻,各耗一槽)。text/thinking = ''(终态行 NEVER 追加,
// §5.3);frag_truncated = 0(无增量行可 OR)。孤立普通壳(空 content 无
// truncated 标记)同走此轨 —— 孤立轨谓词 = truncated !== true,不查
// contentful(R2/Y-A)。
const MSG_ISOLATED_INSERT_SQL =
  "INSERT INTO messages (seq, message_id, first_event_id, agent_id, first_json, " +
  "complete_json, complete_seq, complete_event_id, text, thinking, status, frag_truncated, " +
  "usage_json, model, mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', 'complete', 0, ?, ?, ?)";

// (4) 非 foldable → events verbatim. OR IGNORE = the event_id UNIQUE dedup
// (multi-NULL coexist — 无 id 行不去重, fold seen_ids mirror :77-80).
const EVENT_INSERT_SQL =
  "INSERT OR IGNORE INTO events (seq, event_id, agent_id, message_id, time, payload_json) " +
  "VALUES (?, ?, ?, ?, ?, ?)";

// §5.5 cursor: advances to the batch's last line in the SAME transaction;
// MAX keeps it monotonic (只增不减) against any out-of-order caller.
const META_ADVANCE_LOG_ROWS_SQL =
  "UPDATE meta SET log_rows = MAX(log_rows, ?) WHERE id = 1";

// (5) Y3 skip counter.
const META_BUMP_SKIPPED_SQL =
  "UPDATE meta SET skipped_rows = skipped_rows + ? WHERE id = 1";

// --- §6.3/§6.6 migration statements (t-b5) -----------------------------------

const META_GET_SQL = "SELECT * FROM meta WHERE id = 1";

// §6.3 step 3: the whole migration's meta finalization — db_ready flips to 1
// only inside the same transaction as every row write, so a crash before
// COMMIT leaves NO meta row at all (the §6.1/§6.7 binary-routing marker for
// "Migrate_ full replay" vs "Reconcile_ 续放").
const MIGRATE_META_SQL =
  "INSERT INTO meta (id, record_json, db_ready, migrated_at, source, log_rows, skipped_rows) " +
  "VALUES (1, ?, 1, ?, 'migrated-log', ?, ?)";

// --- §5.4 degraded-state statement (t-b10) ------------------------------------
//
// The ONLY db_ready=0 write face (集中错误映射: no other code flips the
// flag). An UPDATE, never an INSERT — it can only demote an existing meta
// row (no-meta-row forms are already not-ready; flipping them is a no-op),
// and it runs in its OWN tiny transaction inside DegradeSession_, never
// riding the just-rolled-back failed batch (that transaction's rollback
// would undo the flip with it).
const META_DEGRADE_SQL = "UPDATE meta SET db_ready = 0 WHERE id = 1";

// --- §5.5 reconcile statement (t-b11) -----------------------------------------
//
// The db_ready=1 transactional flip — the only db_ready=1 write face besides
// the fresh/migrate meta-row births (both single-transaction births; this is
// the repair transfer's own UPDATE, riding Reconcile_'s transaction WITH the
// cursor advance and the row writes: a mid-batch failure rolls all three
// back together, so the retry re-enters the same arm with the cursor unmoved
// — never a half-flipped state). Exactly one execution site (inside
// Reconcile_); never rides a batch it did not open.
const RECONCILE_READY_SQL = "UPDATE meta SET db_ready = 1 WHERE id = 1";

// §6.6 join candidates: MAIN-THREAD terminal rows only — agent rows are not
// in the join face (their transcripts live in agent-<id>.jsonl, never read;
// 台账 #19). complete_seq order = DB chrono.
const JOIN_CANDIDATES_SQL =
  "SELECT message_id, complete_json FROM messages " +
  "WHERE complete_json IS NOT NULL AND agent_id IS NULL ORDER BY complete_seq";

// §6.6 backfill: per-column COALESCE — only NULL columns take the journal
// value; a carrier that already carried token_usage/model (MR① 世代) keeps
// its own, even when it participates in the ordinal walk.
const JOIN_BACKFILL_SQL =
  "UPDATE messages SET usage_json = COALESCE(usage_json, ?), model = COALESCE(model, ?) " +
  "WHERE message_id = ?";

// §6.6 join tolerance: a terminal structured row and its journal assistant
// line are written at the same message-stop moment; 30s absorbs emit/write
// skew while the monotonic consume keeps adjacent messages from crossing.
// The real-session hit rate is the #13 复核点 (实弹 8410854b) — tune here.
const JOURNAL_JOIN_TOLERANCE_MS = 30_000;

// --- MR-4 per-slot partition reads(主槽 = agent_id IS NULL,agent 槽 = agent_id = ?)---
const READ_F1_MAIN_SQL =
  "SELECT seq, message_id, first_json, text, thinking, status, frag_truncated, agent_id " +
  "FROM messages WHERE agent_id IS NULL ORDER BY seq DESC LIMIT ?";
const READ_F1_AGENT_SQL =
  "SELECT seq, message_id, first_json, text, thinking, status, frag_truncated, agent_id " +
  "FROM messages WHERE agent_id = ? ORDER BY seq DESC LIMIT ?";
const READ_F2_MAIN_SQL =
  "SELECT seq, complete_seq, complete_json FROM messages " +
  "WHERE agent_id IS NULL AND seq >= ? AND complete_json IS NOT NULL ORDER BY complete_seq DESC";
const READ_F2_AGENT_SQL =
  "SELECT seq, complete_seq, complete_json FROM messages " +
  "WHERE agent_id = ? AND seq >= ? AND complete_json IS NOT NULL ORDER BY complete_seq DESC";
const PAGE_F1_MAIN_SQL =
  "SELECT seq, message_id, first_json, text, thinking, status, frag_truncated, agent_id " +
  "FROM messages WHERE agent_id IS NULL AND seq < ? ORDER BY seq DESC LIMIT ?";
const PAGE_F1_AGENT_SQL =
  "SELECT seq, message_id, first_json, text, thinking, status, frag_truncated, agent_id " +
  "FROM messages WHERE agent_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?";
const PAGE_F2_MAIN_SQL =
  "SELECT seq, complete_seq, complete_json FROM messages " +
  "WHERE agent_id IS NULL AND seq < ? AND seq >= ? AND complete_json IS NOT NULL ORDER BY complete_seq DESC";
const PAGE_F2_AGENT_SQL =
  "SELECT seq, complete_seq, complete_json FROM messages " +
  "WHERE agent_id = ? AND seq < ? AND seq >= ? AND complete_json IS NOT NULL ORDER BY complete_seq DESC";
const READ_EVENTS_MAIN_PREDICATE_SQL = "agent_id IS NULL";
const READ_EVENTS_AGENT_SQL_HEAD =
  "SELECT seq, payload_json FROM events WHERE agent_id = ?";
const PAGE_EVENTS_AGENT_SQL =
  "SELECT seq, payload_json FROM events WHERE agent_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?";
const PAGE_EVENTS_AGENT_OPEN_SQL =
  "SELECT seq, payload_json FROM events WHERE agent_id = ? ORDER BY seq DESC LIMIT ?";
const ACTIVE_AGENTS_SQL =
  "SELECT agent_id, MAX(seq) AS last_seq FROM (" +
  "  SELECT agent_id, seq FROM messages WHERE agent_id IS NOT NULL" +
  "  UNION ALL" +
  "  SELECT agent_id, seq FROM events WHERE agent_id IS NOT NULL" +
  ") GROUP BY agent_id ORDER BY last_seq DESC LIMIT ?";
// 页侧 per-agent 常量(§4.7;a_page 对称主链页,a_page_ev 承接 AE_max 页面角色)
export const AGENT_PAGE_MAX_MESSAGES = 50;
export const AGENT_PAGE_EVENTS = 2000;
export const AGENT_PAGE_BOOTSTRAP = Symbol("agent-page-bootstrap"); // 仅服务端内部初唤(§4.2 三态)

// --- §7.2 read statements(MR-4 t-5:per-slot 分区读,双桶扫描/ OR-arm 退役)---
//
// Three-slot interleave (§7.2 shapes): the F1/F2 faces are the MR-4 per-slot
// constants above (READ_F1_MAIN/READ_F1_AGENT/READ_F2_MAIN/READ_F2_AGENT —
// each slot its OWN partitioned SQL carrying LIMIT, JS keeps only the byte
// stop line in ScanSlotF1_, 台账 #8 fallback-form measure). F2 membership
// key = the message row's seq × its slot's floor(§3.2.1 二维键)—— NEVER
// complete_seq (no orphan F2, t-c3 RED-A lock target); the per-slot
// predicate closes BOTH the stranding mode (a MIN-keyed single floor lets
// the agent flood push main rows below the floor → main F2 excluded while
// main F1 stays) and the F2 map unbounded-read mode. Kept a SEPARATE query
// (not folded into the F1 scan) precisely so the RED-A red-first battery can
// construct the complete_seq-keyed variant and watch it fail. null floor
// (slot empty) = 恒空界: the slot's F2 query is skipped at the call site.

// messages_below probe (§3.2.1 主线程感知): does any MAIN-THREAD message row
// sit below the window's main floor? The ONE criterion for both the
// events-slot lower bound and reached_begin (Y1: the criterion follows the
// pager — keyed main_floor).
const READ_MESSAGES_BELOW_SQL =
  "SELECT EXISTS(SELECT 1 FROM messages WHERE seq < ? AND agent_id IS NULL) AS hit";

// --- §7.2/§7.5 page + anchor statements (MR③ t-c2; MR④ t-6 main-only 页) --------
//
// PageBefore_ keyset shapes (§7.2 history page, §4.2 main-only): F1 = the
// MAIN slot strictly below main_cursor DESC (paging reaches rows the window
// face SKIPPED — stranding at the page seam closed the same way; the page is
// the main-chain page: agent rows are served by PageAgentBefore_'s
// per-agent dual axes, never hitchhiking the main page). F2 = page members
// ONLY (member seq × [page_main_floor, main_cursor) 二维键) — the member's
// complete_seq may sit AT or ABOVE main_cursor: the terminal follows its
// F1's page EXACTLY ONCE (契约④ holds in-batch: member seq < complete_seq
// always, so F1 precedes F2 in chrono ASC); the newer read excludes it by
// the SAME member key, so globally exactly-once across the snapshot/page
// boundary. events strictly below the MAIN cursor, MAIN slot only
// (READ_EVENTS_MAIN_PREDICATE_SQL), lower bound = the page's main floor —
// pages are ALL-COLD by semantics, NO time predicate (the file page call
// omits time_cut, fold :163 mirror). Byte stop line mirrors t-c1 (crossing
// row belongs to the page). PAGE_EVENTS_* carry NO trailing ORDER BY —
// composed at the call site with READ_EVENTS_ORDER_SQL so the main-slot
// predicate appends (每谓词字面一常量).

// events lower bound = the page's own main floor when !reached_begin; when
// the page's main bucket is EMPTY (main exhausted → the events-only final
// page) NO lower bound — every MAIN-slot event below the main cursor is
// served in one terminal page, so paging terminates without stranding an
// events-only head region (the page-face counterpart of ReadWindow_'s
// messages_below derivation).
const PAGE_EVENTS_SQL =
  "SELECT seq, payload_json FROM events WHERE seq < ? AND seq >= ?";
const PAGE_EVENTS_OPEN_SQL =
  "SELECT seq, payload_json FROM events WHERE seq < ?";

// Page reached_begin probe (§3.2.1 主线程感知): ANY older MAIN-THREAD row
// (message OR event) below the page's main floor means an older page exists
// (the caller's has_more).
const READ_EVENTS_BELOW_SQL =
  "SELECT EXISTS(SELECT 1 FROM events WHERE seq < ? AND agent_id IS NULL) AS hit";

// §7.5 anchor three-source lookups — order matters: first_event_id (the F1
// slot) wins over complete_event_id, so an ISOLATED message's dual-slot id
// (first_event_id == complete_event_id) anchors at its F1 slot (the tighter
// page — everything strictly below the whole message). messages.message_id
// (CLI 组键) is NOT a source: the two id spaces stay disjoint (裁决 2 — the
// minted-id/组键 split means a 组键 must never resolve to a slot).
const FIND_BY_FIRST_SQL = "SELECT seq FROM messages WHERE first_event_id = ?";
const FIND_BY_COMPLETE_SQL = "SELECT complete_seq FROM messages WHERE complete_event_id = ?";
const FIND_BY_EVENT_SQL = "SELECT seq FROM events WHERE event_id = ?";
// MR③ review R1(RED 修复):帧级组键源 —— 客户端 bootstrap 锚是
// first?.metadata?.osc_id ?? first?.id(BubblePaneView :383),分片帧组键落在
// 行 JSON 的 metadata.osc_id(osc-structured-stream-parser stamp),与三个行
// id 列分立。镜像文件臂双键(structured-storage.mjs FindLineOffsetById_
// R1:「id 或 metadata.osc_id,文件序首行胜」)→ 每源取 MIN(槽位),跨源
// 再取 MIN = 帧组最早行。bootstrap-only 单次调用,messages/events 行数以
// 会话生命周期为界,json_extract 全扫与既有 complete_event_id 无索引面
// 同量级(台账:可接受)。
const FIND_BY_OSC_FIRST_SQL =
  "SELECT seq FROM messages WHERE json_extract(first_json, '$.metadata.osc_id') = ? ORDER BY seq ASC LIMIT 1";
const FIND_BY_OSC_COMPLETE_SQL =
  "SELECT complete_seq FROM messages WHERE json_extract(complete_json, '$.metadata.osc_id') = ?"
  + " AND complete_seq IS NOT NULL ORDER BY complete_seq ASC LIMIT 1";
const FIND_BY_OSC_EVENT_SQL =
  "SELECT seq FROM events WHERE json_extract(payload_json, '$.metadata.osc_id') = ? ORDER BY seq ASC LIMIT 1";

// MR-3(spec §3.4,issue #5)usage totals 全会话聚合 —— D8:agent 行不加
// 过滤(agent 行是同一进程级账的组成部分,§1.3;主线程 only 口径会结构性
// 少算整个 agent 贡献);json_valid 守卫畸形行(C11);per-session DB 文
// 件,无需会话谓词。SDK 四字段键名 = UsageJson_ 落库形态。cost_usd 不参
// 与 DB 聚合(D15:v2 无 cost 列,不扩表)。
const USAGE_TOTALS_SQL =
  "SELECT " +
  "SUM(json_extract(usage_json,'$.input_tokens')) AS input_tokens, " +
  "SUM(json_extract(usage_json,'$.cache_read_input_tokens')) AS cache_read, " +
  "SUM(json_extract(usage_json,'$.cache_creation_input_tokens')) AS cache_creation, " +
  "SUM(json_extract(usage_json,'$.output_tokens')) AS output_tokens " +
  "FROM messages " +
  "WHERE usage_json IS NOT NULL AND json_valid(usage_json)";

// ── MR-5(§4.2)会话状态三查询:活动事实 = 双表时间列并集(ND-2 ——
// append 只推 mtime 不推 seq,seq 最大 ≠ 最后活动;主槽谓词 agent_id IS NULL)。
const MAIN_LAST_ACTIVITY_SQL =
  "SELECT MAX(v) AS last_time FROM (" +
  "SELECT mtime AS v FROM messages WHERE agent_id IS NULL " +
  "UNION ALL " +
  "SELECT time AS v FROM events WHERE agent_id IS NULL AND time IS NOT NULL)";
const AGENT_ACTIVITY_SQL =
  "SELECT agent_id, MAX(v) AS last_time FROM (" +
  "SELECT agent_id, mtime AS v FROM messages WHERE agent_id IS NOT NULL " +
  "UNION ALL " +
  "SELECT agent_id, time AS v FROM events WHERE agent_id IS NOT NULL AND time IS NOT NULL" +
  ") GROUP BY agent_id ORDER BY last_time DESC LIMIT ?";
const AGENT_TOTAL_SQL =
  "SELECT COUNT(*) AS total FROM (" +
  "SELECT agent_id FROM messages WHERE agent_id IS NOT NULL " +
  "UNION " +
  "SELECT agent_id FROM events WHERE agent_id IS NOT NULL)";

// 事故 c144d092(agent 状态权威对账,S1):per-agent own-task 终态派生 —— 该
// agent 的最后一条 own-task 生命周期行。own-task 谓词 = content.task_id 与行
// agent_id 同值(CLI local_agent 任务的 task.id 即 agentId,framework.ts
// task_started 发射三件套与 TaskState 写入同源;子代理派生 local_bash / 他人
// 任务的 task_* 行 task_id ≠ 归属 agent_id,不参与该 agent 自身终态 ——
// post-resume zombie 回放诈尸事件的防御面)。ORDER BY seq DESC LIMIT 1:
// task_end 在最后 → 终态三元;更新的 task_started(run-2 在途)→ 调用方判
// kind 全 null。usage 三元 = task_end 载荷契约 {total_tokens, tool_uses,
// duration_ms}(route.test 六类矩阵 :205-211 同源)。骑既有 idx_events_agent
// (本 MR 不加新索引;canary <300ms 界仍由本文件测试面持)。
// 2026-11-23 事故(task_end 漏发):终态事实不再只认 task_end —— CLI 在
// 「backgrounded agent 完成」路径可能只发 task_notification「Agent ... completed」
// 而漏发 task_end(DB 实证 session 1d4d4fe2 / agent a739da1c…),旧查询只看
// task_started|task_end → 权威永远 running。
//
// 性能约束(review c-1 RED):终态派生在 snapshot / 30s reconcile 热路径上,
// 每个 active agent 各查一次。把 notification 塞进同一个 OR 谓词会让 SQLite
// 放弃 idx_events_agent 改走全表扫描(实测 106ms/snapshot)。因此拆成两段:
//   ① 生命周期行:per-agent 绑定查询,骑 idx_events_agent(与改动前同量级);
//   ② 通知行:一次会话级查询,骑部分索引 idx_events_notification_task
//      (只扫通知行,与事件总量无关);不带 ORDER BY(否则规划器改走 seq
//      索引全扫),排序在 JS。LIMIT 4096 是 wire/内存预算上界,超过时明确
//      告警(当前真实库最大 117 条)。
// 两段结果交 SelectTerminalFact_ 做唯一决策(终态信号单出口)。
const AGENT_LIFECYCLE_ROWS_SQL =
  "SELECT seq, json_extract(payload_json,'$.type') AS kind, time AS row_time, " +
  "json_extract(payload_json,'$.content.status') AS status, " +
  "json_extract(payload_json,'$.content.usage.total_tokens') AS total_tokens, " +
  "json_extract(payload_json,'$.content.usage.tool_uses') AS tool_uses, " +
  "json_extract(payload_json,'$.content.usage.duration_ms') AS duration_ms, " +
  "json_extract(payload_json,'$.content.usage.context_tokens') AS context_tokens, " +
  "json_extract(payload_json,'$.content.usage.context_limit') AS context_limit " +
  "FROM events WHERE agent_id = ? " +
  "AND json_extract(payload_json,'$.type') IN ('task_started','task_end') " +
  "AND json_extract(payload_json,'$.content.task_id') = agent_id " +
  "ORDER BY seq DESC LIMIT 8";

/** 会话级 agent 形状通知行(seq 下界由调用方给;见上方性能约束)。
 *  agent 形状 = 新数据 content.task_kind='agent',旧数据 description 前缀
 *  `Agent "`(bash 通知前缀 'Background command ' 不撞)。 */
const AGENT_NOTIFICATION_ROWS_SQL =
  "SELECT seq, json_extract(payload_json,'$.content.task_id') AS task_id, " +
  "time AS row_time, json_extract(payload_json,'$.content.status') AS status, " +
  "json_extract(payload_json,'$.content.description') AS description, " +
  "json_extract(payload_json,'$.content.usage.total_tokens') AS total_tokens, " +
  "json_extract(payload_json,'$.content.usage.tool_uses') AS tool_uses, " +
  "json_extract(payload_json,'$.content.usage.duration_ms') AS duration_ms " +
  "FROM events WHERE json_extract(payload_json,'$.type') = 'task_notification' " +
  "AND json_extract(payload_json,'$.content.task_id') IS NOT NULL " +
  "AND (json_extract(payload_json,'$.content.task_kind') = 'agent' " +
  "     OR json_extract(payload_json,'$.content.description') LIKE 'Agent \"%') " +
  "LIMIT 4096";

/** 终态 notification 的状态分类(2026-11-23 事故;server 侧唯一字符串适配点)。
 *  - content.status 在场(新 CLI):completed→completed / failed→failed /
 *    stopped→killed / running(进度/超时 ping)→ null;
 *  - status 缺席(旧数据,本次事故行):按 description 形状兜底 ——
 *    `Agent "..." completed` / `... failed: ...` / `... was stopped`;
 *    其余(含 "may be stuck")→ null。新增数据一律走 status 字段。 */
function NotificationTerminalStatus_(status, description) {
  if (typeof status === "string" && status !== "") {
    if (status === "completed") return "completed";
    if (status === "failed") return "failed";
    if (status === "stopped") return "killed";
    return null; // running / 未知值 —— 非终态
  }
  const text = typeof description === "string" ? description.trim() : "";
  if (!text.startsWith('Agent "')) return null;
  if (/\scompleted$/.test(text)) return "completed";
  if (/\sfailed(?:$|:)/.test(text)) return "failed";
  if (/\swas stopped$/.test(text)) return "killed";
  return null;
}

/** 通知行 → 终态事实行(task_end 归一形;context 两键缺 → null 诚实降级)。 */
function NormalizeNotificationRow_(row, status) {
  return {
    kind: "task_end",
    terminal_time: row.row_time,
    status,
    total_tokens: row.total_tokens,
    tool_uses: row.tool_uses,
    duration_ms: row.duration_ms,
    context_tokens: null,
    context_limit: null,
  };
}

/** 终态事实决策单点(active / ended / 对账读三面共享)。
 *  输入 = 该 agent 的生命周期行(seq DESC,仅 started/end)+ 最新一条
 *  agent 形状通知行(可 null)。
 *   ① 最新生命周期行是 task_end → 终态(usage/context 最全;正常 agent
 *      task_end 后跟 notification 时行为与改动前一致);
 *   ② 最新是 task_started → 在途;但若通知行严格更新且为终态 → 终态
 *      (本次事故形:task_end 漏发,通知是唯一终态事实);
 *   ③ 无生命周期行 → 仅有终态通知则终态,否则在途(无事实)。 */
function SelectTerminalFact_(rows, notification) {
  const newest = rows[0];
  const note_status = notification != null
    ? NotificationTerminalStatus_(notification.status, notification.description)
    : null;
  const note_fact = note_status !== null
    ? NormalizeNotificationRow_(notification, note_status)
    : null;
  if (newest !== undefined && newest.kind === "task_end") {
    return { kind: "task_end", row: NormalizeEndRow_(newest) };
  }
  if (newest !== undefined) {
    // 最新生命周期行是 task_started:run-2 在途,只有更晚的终态通知能翻。
    if (note_fact !== null && notification.seq > newest.seq) {
      return { kind: "task_end", row: note_fact };
    }
    return { kind: "in_flight" };
  }
  if (note_fact !== null) return { kind: "task_end", row: note_fact };
  return { kind: "in_flight" };
}

/** 通知行按 task_id 归并(首个 = seq 最大 = 最新)。SQL 不带 ORDER BY:
 *  ORDER BY seq DESC 会让查询规划器改走 seq 索引全扫(实测 13ms);不带
 *  ORDER BY 则命中 idx_events_notification_task 部分索引(只扫通知行),
 *  少量行的排序放到 JS。 */
function NotificationsByTask_(rows) {
  const by_seq_desc = [...rows].sort((a, b) => b.seq - a.seq);
  const map = new Map();
  for (const row of by_seq_desc) {
    const task_id = row.task_id;
    if (typeof task_id !== "string" || task_id === "") continue;
    if (!map.has(task_id)) map.set(task_id, row);
  }
  return map;
}

/** task_end 候选行 → DeriveAgentEntry_ 消费形(字段名 terminal_time 化)。 */
function NormalizeEndRow_(row) {
  return {
    kind: "task_end",
    terminal_time: row.row_time,
    status: row.status,
    total_tokens: row.total_tokens,
    tool_uses: row.tool_uses,
    duration_ms: row.duration_ms,
    context_tokens: row.context_tokens,
    context_limit: row.context_limit,
  };
}

/** 事故 c144d092:task_end content.status 防御归一 —— wire 契约三值
 *  {completed, failed, killed};failed/killed 原样,缺席/未知值保守归
 *  completed(镜像 client agent-roster TerminalStatus_;上游 CLI 只发三值,
 *  此处是防御归一面,不是语义分支)。 */
function ServerTerminalStatus_(status) {
  return status === "failed" || status === "killed" ? status : "completed";
}

// 事故 df0060c3(快照后 agent 名字对账,S1):per-agent own-task 名字派生 ——
// 该 agent 的 LATEST own task_started 行。own-task 谓词(content.task_id 与
// 行 agent_id 同值)从 AGENT_TERMINAL_SQL 逐字对称 port(不重写);type 过滤
// 收窄为 'task_started' —— task_end 不是名字源(CLI 契约 started 先于 end;
// 即便 end 行带 description 也不取,防御面钉在测试 n4)。名字两键:
// description 在 $.content.description、agent_type 在事件顶层 $.agent_type
// (events 表仅 payload_json 列,二者都在载荷内)。ORDER BY time DESC +
// seq DESC 同 time 平局裁决(决案 latest-wins:agent 复用 run-2 双 started
// → 晚者胜;缺键 → 该键 null —— run-2 缺 description 不倒退取 run-1 旧名,
// agent_type 顶层恒随 agent 事件行故不陪缺;钉在测试 n1b)。
// 无 own task_started 行(纯内容 agent / 外来行 agent)→ 行缺席 → 双键
// null(json_extract 缺键归一 null;与 terminal 三键 null 同语义:显式
//「无事实」,非缺席)。骑既有 idx_events_agent(零新索引;≤ max_agents
// 条 agent × (terminal + name) 2 条绑定查询,与既有 terminal 派生同量级,
// canary <300ms 界仍由本文件测试面持)。
const AGENT_NAME_SQL =
  "SELECT json_extract(payload_json,'$.content.description') AS description, " +
  "json_extract(payload_json,'$.agent_type') AS agent_type " +
  "FROM events " +
  "WHERE agent_id = ? AND json_extract(payload_json,'$.type') = 'task_started' " +
  "AND json_extract(payload_json,'$.content.task_id') = agent_id " +
  "ORDER BY time DESC, seq DESC LIMIT 1";

// agent-roster-reconcile t-3(spec §4 D2)ended 摘要查询:DB 已知的全部终态
// agent —— per-agent own-task 生命周期行(own-task 谓词与 AGENT_TERMINAL_SQL
// 逐字同款:content.task_id 与行 agent_id 同值,task_started|task_end)
// PARTITION BY agent_id 取 seq DESC 首行(= 最后生命周期行),过滤
// kind = 'task_end'(run-2 在途 = 首行 task_started → 不入 ended,终态不回指
// run-1),ORDER BY terminal_time DESC LIMIT ?(最新优先,wire 有界)。单条
// 窗口函数 SQL,骑既有 idx_events_agent(零新索引;与 AGENT_ACTIVITY_SQL
// 同量级,canary <300ms 界仍由本文件测试面持)。active 榜内 id 的排除在
// JS 侧(见 ReadSessionState_):过滤后条数 ≤ LIMIT 上界(上界是 wire 预算,
// 非精确 == LIMIT 语义)。
// 2026-11-23 事故:ended 摘要候选行(review round-2 P2:旧版 OR 谓词走
// 全表扫描 + 临时 b-tree,且 LIMIT 先于 JS 排序会丢最新终态)。改为与 active
// 路径同构的两段:
//   ① 全部 agent 的生命周期行 —— 骑 idx_events_agent(WHERE agent_id IS NOT
//      NULL 的部分索引按 agent_id 有序),无需临时排序;
//   ② 通知行复用 AGENT_NOTIFICATION_ROWS_SQL(部分索引)。
// 两段在 JS 侧按 agent_id 归并、经 SelectTerminalFact_ 选终态,再按
// terminal_time DESC 排序截断 —— 排序发生在截断之前,不会丢最新。
const AGENT_ENDED_LIFECYCLE_ROWS_SQL =
  "SELECT agent_id, seq, time AS row_time, json_extract(payload_json,'$.type') AS kind, " +
  "json_extract(payload_json,'$.content.status') AS status, " +
  "json_extract(payload_json,'$.content.usage.total_tokens') AS total_tokens, " +
  "json_extract(payload_json,'$.content.usage.tool_uses') AS tool_uses, " +
  "json_extract(payload_json,'$.content.usage.duration_ms') AS duration_ms, " +
  "json_extract(payload_json,'$.content.usage.context_tokens') AS context_tokens, " +
  "json_extract(payload_json,'$.content.usage.context_limit') AS context_limit " +
  "FROM events WHERE agent_id IS NOT NULL " +
  "AND json_extract(payload_json,'$.type') IN ('task_started','task_end') " +
  "AND json_extract(payload_json,'$.content.task_id') = agent_id " +
  "ORDER BY agent_id ASC, seq DESC";

// D2(spec §4.D2)ended 摘要界 backstop:session-snapshot 侧(t-6)显式注入
// ENDED_SUMMARY_MAX_AGENTS=128;此默认值仅兜底直连调用(HISTORY_PAGE_MAX
// 同款纪律:services 不反向 import 调用方)。界 [32,256]。
const ENDED_SUMMARY_BACKSTOP_MAX_ = 128;

// agent-roster-reconcile t-4(spec §4 D3)共享条目派生 helper:ReadSessionState_
// active 条目与 ReadAgentsState_ 对账条目同一 8 键公式 —— 内联派生字面量从
// ReadSessionState_ 提取为模块级函数(行为字节等价,等价性由既有 active 8 键
// 电池零改持有;SQL 单源不重写,两读面同饮 AGENT_TERMINAL_SQL/AGENT_NAME_SQL)。
// 输入三源 × 两参:
//   last   = AGENT_TERMINAL_SQL 行(该 agent own-task 最后生命周期行;
//            undefined = 无 —— 纯内容/工具事件 agent,或他人任务行被
//            own-task 谓词排除);kind 为 task_started = run-2 在途 —— 两形
//            terminal 三键同归 null;
//   named  = AGENT_NAME_SQL 行(该 agent 的 LATEST own task_started 行);
//            行缺席 → 双键 null(显式「无事实」,不发缺键形);
//   last_time = active 条目传真实双表并集 last_time;对账条目传 null
//            (请求域不计算,展示阶梯不消费 —— 诚实 null);
//   session_alive × 非 is_end → liveness = "running"/"interrupted"(事故
//            5ea93215 权威运行态:每拍现算,不落任何持久化;is_end → null,
//            终态事实已够)。
function DeriveAgentEntry_(agent_id, last, named, last_time, session_alive) {
  const is_end = last !== undefined && last.kind === "task_end";
  return {
    agent_id,
    agent_type: named?.agent_type ?? null,
    description: named?.description ?? null,
    last_time,
    liveness: is_end ? null : (session_alive ? "running" : "interrupted"),
    terminal_status: is_end ? ServerTerminalStatus_(last.status) : null,
    terminal_time: is_end ? last.terminal_time ?? null : null,
    terminal_usage: is_end
        && (last.total_tokens !== null && last.tool_uses !== null && last.duration_ms !== null)
      ? {
          total_tokens: last.total_tokens,
          tool_uses: last.tool_uses,
          duration_ms: last.duration_ms,
        }
      : null,
    // §5.3 terminal_context: context_tokens 与 context_limit 双在场才产出
    // {tokens, limit};任一缺席/null → null(半字段不出,不折成 0)。
    // null 透传:恢复视图显示"未知"而非误导性 0%。
    terminal_context: is_end
        && last.context_tokens != null
        && last.context_limit != null
      ? { tokens: last.context_tokens, limit: last.context_limit }
      : null,
  };
}

// PageBefore_ default limit — mirrors session-history.mjs
// HISTORY_PAGE_MAX_MESSAGES (t-c6 wires the constant explicitly; the value
// here only backstops direct calls — no import, services never import
// backwards into their callers).
const HISTORY_PAGE_MAX = 50;

// events slot fragments — composed at call time (2×2: lower bound × time
// predicate), so each predicate literal is one greppable constant:
//   - seq lower bound ONLY when messages remain below the window; otherwise
//     NO lower bound — the events-only head/below region (e.g. a leader user
//     row below the oldest message) joins the window, or invariant ① breaks
//     on bounded reads AND paging never terminates (stranded rows below the
//     window that reached_begin claims don't exist).
//   - time predicate = the §7.3 hot/cold seam (time > cut = hot, excluded;
//     time <= cut OR time IS NULL = cold, included — a row that carries no
//     time domain is always cold, the file-path null-time same-judgment).
//   - NO upper bound: events newer than the newest window message (head
//     region) are cold-served here or lost between cold and hot.
const READ_EVENTS_SQL_HEAD = "SELECT seq, payload_json FROM events";
const READ_EVENTS_SEQ_GE_SQL = "seq >= ?";
const READ_EVENTS_TIME_COLD_SQL = "(time IS NULL OR time <= ?)";
const READ_EVENTS_ORDER_SQL = "ORDER BY seq DESC";

// MR③ t-c5 S3 suppress 源(t-c5 调用方装配为 Set)与 DB 热行回落(t-b6 之
// DB 侧对称):suppress = messages 表 message_id 组键全集 —— 该消息的环侧
// flushed seg/term 单元整体抑制(零双服),pending 单元永不被抑制(环是
// 其唯一快照通道);HotEventsAfter_ = 环入口缺位(重启后)时的盘上热段
// 回落,seq 下界仅在冷窗未及开头时施加(与 ReadWindow_ events 槽同式:
// 窗含全部消息 → 无下界,头区并入,否则 messages_below 下方 events 行
// 会卡在冷热两不服务),时间谓词 = §7.3 不可变 time > cut。
const SELECT_ALL_MESSAGE_IDS_SQL = "SELECT message_id FROM messages";
const HOT_EVENTS_AFTER_SQL =
  "SELECT seq, payload_json FROM events WHERE seq >= ? AND time IS NOT NULL AND time > ? ORDER BY seq ASC";
const HOT_EVENTS_AFTER_OPEN_SQL =
  "SELECT seq, payload_json FROM events WHERE time IS NOT NULL AND time > ? ORDER BY seq ASC";

// §5.1 判定器零存量探针的定长前缀界:只读 log 头部附近 ≤8KB(真实 header
// ~60B)——马拉松 log(数十 MB)永不整读;前缀耗尽的未知形态保守判「有存量」
// (自愈 worker 的 Migrate_ 快照语义才是裁决者;判定器只求永不把存量误判
// 为零——fresh 开库旁造部分历史 DB 即毒害形态)。
const LOG_STOCK_PROBE_BYTES = 8192;

// 台账 #19: verbatim port of sessionDae sessionStoragePortable.ts sanitizePath
// (:311-318, Node-runtime branch) — non-alphanumerics → '-', sanitized > 200
// chars → djb2 base36 suffix over the ORIGINAL path. (The bun-compiled CLI
// hashes the overflow case with Bun.hash — a divergence there simply misses
// the journal → all NULL, the #13 faithful default; nothing is fabricated.)
const MAX_SANITIZED_LENGTH = 200;
function SanitizeProjectPath_(path) {
  const sanitized = path.replace(/[^a-zA-Z0-9]/g, "-");
  if (sanitized.length <= MAX_SANITIZED_LENGTH) return sanitized;
  let hash = 0;
  for (let i = 0; i < path.length; i += 1) {
    hash = ((hash << 5) - hash + path.charCodeAt(i)) | 0;
  }
  return `${sanitized.slice(0, MAX_SANITIZED_LENGTH)}-${Math.abs(hash).toString(36)}`;
}

// --- §7.4 read-side F1/F2 assembly (t-b6, ledger #17) -------------------------

/**
 * Assemble ONE messages row into its wire events: `[F1]` (streaming, no
 * terminal) or `[F1, F2]` (F2 = complete_json verbatim). PURE function on the
 * row object — no DB handle; MR③ ReadWindow_/PageBefore_ reuse THIS export
 * (ledger #17: one assembly formula, never two). Slotting is caller-owned per
 * §7.2: F1 occupies the row's `seq`, F2 its `complete_seq`.
 *
 * Field-by-field mirror of the fold's emitters (契约④⑤), so a migrated row
 * re-assembles BYTE-EQUAL to FoldStructuredEvents over the source log lines
 * (invariant ①, §11.1):
 *   - `{...first}` envelope + type/status overrides = EmitF1_ (first_json IS
 *     the group's first fragment, verbatim — the same envelope the fold
 *     emits from);
 *   - content = F1Content_ mirror(契约⑤修订:逐键回退、积累优先):
 *     the 内容-contentful composite (IsContentfulComplete_ &&
 *     chosen.metadata?.truncated !== true — WITH the truncated check) keys
 *     fall back PER KEY — the row's append-accumulated text/thinking (写侧
 *     积累,与 fragments concat 同语义) wins when non-empty, an empty
 *     accumulated key takes the terminal's same key (typeof string 守卫,
 *     Y4 双臂同形); anything else (shell / truncated carrier / no
 *     terminal) falls back to the row's append-accumulated text/thinking
 *     wholesale (rule 6 / concat fallback — 迟到片段 are appended into
 *     text, keeping the fold's concat equivalence);
 *   - metadata = OrTruncated_ mirror: frag_truncated (the OR over the row's
 *     incremental fragments) spreads first.metadata and forces truncated:true;
 *   - isolated rows (first_json = the complete itself) reproduce
 *     SynthesizeF1FromComplete_ through the same literal — the spread carries
 *     the complete's own envelope, the contentful branch (or the '' text
 *     fallback for plain shells) reproduces the dual-key defaults.
 *
 * Two predicates, two purposes (R2/Y-B, 钉死不得互换): THIS 内容-contentful
 * (with the truncated check) vs §5.2 RouteCompleteRow_'s 选择-contentful
 * (IsContentfulComplete_ alone) — a truncated carrier WINS terminal selection
 * but is REFUSED here (F1 falls back to row.text); interchanging them diverges
 * from the fold on exactly that shape.
 */
export function AssembleMessageEvents_(row) {
  const first = JSON.parse(row.first_json);
  const chosen = row.complete_json !== null ? JSON.parse(row.complete_json) : null;
  const contentful = chosen !== null && IsContentfulComplete_(chosen)
    && chosen.metadata?.truncated !== true; // 内容-contentful(F1Content_ :382-387 镜像,含 truncated 检查)
  const F1 = {
    ...first,
    type: "assistant_message",
    status: "streaming",
    content: contentful // 内容-contentful 谓词原样(F1Content_ 镜像,含 truncated 检查)
      ? { // 契约⑤修订:逐键回退、积累优先 —— row 折叠列(写侧积累,与 fragments concat 同语义)非空键用积累;
          // 积累空键回退终态该键(typeof string 守卫,Y4 双臂同形)
          text: row.text.length > 0 ? row.text
            : (typeof chosen.content.text === "string" ? chosen.content.text : ""),
          thinking: row.thinking.length > 0 ? row.thinking
            : (typeof chosen.content.thinking === "string" ? chosen.content.thinking : ""),
        }
      : { text: row.text, thinking: row.thinking }, // 规则 6/回退拼接(壳/截断载体/无终态,现状)
    metadata: row.frag_truncated ? { ...first.metadata, truncated: true } : first.metadata, // OrTruncated_
  };
  return chosen !== null ? [F1, chosen] : [F1]; // F2 = complete_json verbatim,于 complete_seq 槽直出
}

// --- 缺陷① fix(issue #6 fix spec §2.1.1):前向定长分块行读 ----------------------
//
// port 纪律源(structured-storage.mjs,实读核实):FindLineOffsetById_ :328-378
// (前向定长扫描 + 行跨块 carry 拼装 + 短读即停 :350)/ CountCompleteLines_
// :653-664(分块 0x0a 计数,「marathon log never buffered whole」)。本文件内
// port,不从 structured-storage import(其先例均为 class 私有方法,session-db
// 不对 StructuredStorage 实例生长依赖)。

// §2.1.5:生产默认 1MB(与 SL_SCAN_CHUNK_BYTES :65 同值,先例对齐)。V8 上限
// (0x1fffffe8)只能被单次超限字符串构造触发:分块后单次 read 恒 ≤ chunk 界、
// 单次 decode 恒 ≤ 单行长度(行跨块 carry,解码输入是完整行字节序列而非块),
// 整文件字符串构造不复存在,上限不可达(双层真实界:非载体行 ≤ CLI
// MAX_EVENT_BYTES=200KB;contentful 终态载体行豁免预算 = 单条消息全文量级,
// 各层 ≪ 512MB)。
const LOG_SCAN_CHUNK_BYTES = 1024 * 1024;

/** §2.1.1/§2.1.3:前向定长分块行读生成器——三消费面(ReadLogSnapshot_ /
 *  CountCompleteLogLines_ / JournalAssistantEntries_)共用的同一 helper。逐块
 *  openSync+readSync(显式 position),行字节段跨块 carry 拼装为完整行【字节
 *  序列】后才 yield——本体内永不 decode(§2.1.3:按行拼装后解码 ≡ 整读后
 *  切分;禁止在块边界 decode 再拼字符串,多字节序列中间会产生替换字符)。
 *
 *  bound = 绝对字节界(exclusive;调用方 statSync 尺寸界):界内裁剪(§2.1.2-1,
 *  总读界 = min(bound, 实际可读));Infinity = 读到 EOF(journal 侧无界,
 *  §2.1.4)。短读即停(:350/:661 纪律,append-only 收缩防御):短块照常消费
 *  后终止(≡ 整读拿到可读前缀)。
 *  include_tail:EOF/界前未终止尾段是否作为一段参与(journal 基线 true——
 *  split 全段含未终止尾段;log 基线 false——尾行不消费不计,§2.1.4 差异表)。
 *  完整行段含零长段(相邻 0x0a)——log 侧由 JSON.parse 失败计数、journal 侧由
 *  line === "" 过滤,两套基线各自在消费面收口。 */
function* IterateForwardLines_(path, bound, chunk_bytes, include_tail) {
  const fd = openSync(path, "r");
  try {
    let file_pos = 0;            // 下一块读的绝对偏移
    let carry = Buffer.alloc(0); // 前块未终结行字节(carry[0] 绝对偏移 = file_pos - carry.length)
    while (file_pos < bound) {
      const want = Math.min(chunk_bytes, bound - file_pos);
      const chunk = Buffer.allocUnsafe(want);
      let read = 0;
      while (read < want) {
        const n = readSync(fd, chunk, read, want - read, file_pos + read);
        if (n <= 0) break;
        read += n;
      }
      file_pos += read;
      const combined = carry.length === 0 ? chunk.subarray(0, read) : Buffer.concat([carry, chunk.subarray(0, read)]);
      let seg_start = 0;
      for (let i = 0; i < combined.length; i += 1) {
        if (combined[i] !== 0x0a) continue;
        yield combined.subarray(seg_start, i); // 完整行字节段(终止符界内才算,§2.1.2-2)
        seg_start = i + 1;
      }
      carry = Buffer.from(combined.subarray(seg_start)); // port :372 同款 copy
      if (read < want) break; // 短读即停(短块已消费)
    }
    if (include_tail && carry.length > 0) yield carry; // 未终止尾段(journal 基线参与;空尾段非段)
  } finally {
    closeSync(fd);
  }
}

/** Construct + attach the SessionDb on ctx (spec §5.1 / ledger #20).
 *  The construction site stays unconditional — the kill-switch lives inside
 *  the instance, so `ctx.session_db?.Append_(...)` call sites never need a
 *  mode check. Returns the attached instance. */
export function CreateSessionDb_(ctx) {
  const session_db = new SessionDb(ctx);
  ctx.session_db = session_db;
  return session_db;
}

export class SessionDb {
  constructor(ctx) {
    this.ctx_ = ctx;
    // Ledger #20: explicit false disables; undefined = enabled (a test ctx
    // without config injection, or config.mjs before t-b12 adds the flag).
    this.disabled_ = ctx?.config?.db_storage === false;
    const data_dir = ctx?.config?.data_dir ?? null;
    this.sessions_root_ = data_dir ? join(data_dir, "sessions") : null;
    // Spec §5.1: one instance on ctx holding per-session open tables and
    // seq counters ("per-session 打开表 + 计数器").
    this.dbs_ = new Map();      // session_id → DatabaseSync
    this.next_seq_ = new Map(); // session_id → next seq to hand out
    this.stmts_ = new Map();    // session_id → §5.2 prepared-statement set
    /** @type {Set<string>} §5.1 fresh set — sids born via THIS process's
     *  SessionStore.Create stamp (RegisterFresh_, t-b7). Consumed by
     *  Append_'s first-write discriminator (t-b8): membership grants the
     *  fresh-open path; restored sessions can never enter it. */
    this.fresh_ids_ = new Set();
    /** @type {Map<string, Array<{row: object, log_row: number}>>} §6.2
     *  per-session buffer — rows held while a migration worker attempt is
     *  pending (the (b)/(d) splits). log_row = the row's structured.log
     *  line number (行号随行 — batch-internally ascending from
     *  first_log_row), the §6.2 drain 行号过滤门 key. Bounded = the
     *  single-try window (ledger #6): the buffer exists ⟺ a worker
     *  attempt is pending — a FAILED attempt releases it (t-b10: the
     *  failed→retry open window would otherwise grow unboundedly; every
     *  buffered row is already durable in the log (log 永远先落, §5.1),
     *  so release is zero-loss and the next boot/activation worker takes
     *  over from the log snapshot wholesale) — the buffer is a queue,
     *  never the recovery source of truth. */
    this.buffers_ = new Map();
    /** @type {Map<string, Promise<void>>} ledger #6 per-session single
     *  in-flight migration worker guard — the boot 强制集 / MR③ 懒迁移 /
     *  §6.1 self-heal triggers never double-run (先到者 spawn, 后到者按
     *  §6.2 缓冲). */
    this.workers_ = new Map();
    /** @type {Set<string>} §5.4/§6.7 per-session degraded set (t-b10) —
     *  sessions whose DB writes failed environmentally in THIS process.
     *  Membership = log-only absorption at Append_'s throat (no routing,
     *  no buffering, no probing): a direct route on a session with
     *  unapplied log rows would compound a hole the cursor can never
     *  back-fill. In-memory only — the durable marker is meta.db_ready=0
     *  on disk (META_DEGRADE_SQL); a fresh process re-derives discipline
     *  from the disk form (the (d) split + boot Reconcile_), and a
     *  successful retry worker re-arms the session (degraded_log_only_
     *  .delete). */
    this.degraded_log_only_ = new Set();
    /** 缺陷①(§2.1.5):前向分块行读块尺寸——生产默认 = 模块常量
     *  LOG_SCAN_CHUNK_BYTES(1MB)。TEST-ONLY 注入面:测试以字节级小尺寸多块
     *  驱动生产代码路径(等价矩阵,fix spec §3.1);生产代码永不赋值本字段。 */
    this.log_scan_chunk_bytes_ = LOG_SCAN_CHUNK_BYTES;
  }

  // --- §5.1 lifecycle discriminator state (t-b7) --------------------------

  /** Register a fresh-born session (notified by SessionStore.Create's
   *  storage_gen stamp block at the SAME birth event — Create-only: the
   *  store's load/Update/Import paths never call this). In-memory only;
   *  a disabled instance (ledger #20) records nothing. */
  RegisterFresh_(session_id) {
    if (this.disabled_) return;
    this.fresh_ids_.add(session_id);
  }

  // --- §5.1 lifecycle discriminator (t-b8) -----------------------------------

  /** The session's on-disk observable form (§6.7 四态互斥), probed with NO
   *  side effects: "absent" (no session.db) / "ready" (meta row present,
   *  db_ready=1) / "not-ready" (DB present but unroutable — meta row absent
   *  = the migration-crashed atomic-rollback empty form; db_ready=0 = the
   *  degraded form; a newer user_version; an unreadable file). The probe
   *  NEVER opens fresh (a crashed-empty DB must not be InitFresh_'d — that
   *  would write a ready meta row beside a stocked log, the exact
   *  partial-history poisoning form R2 eliminates); fresh-open authority
   *  belongs to the discriminator's (a) arm only. */
  DbState_(session_id) {
    // kill-switch(t-c5): disabled 实例一律 "absent" —— 永不路由、也永不
    // 探盘。无此守卫时,禁用实例对已存在的 DB 文件会探出 "ready" →
    // DbGate_ 放行 → Open_ 因 disabled no-op → 读接口抛 "not open"。
    // additive-safe:生产唯一 DbState_ 消费方 Append_ 自带 disabled 早退
    // (:1206),本守卫只收紧 MR③ 读门。
    if (this.disabled_) return "absent";
    if (this.dbs_.has(session_id)) {
      const db = this.dbs_.get(session_id);
      if (db.prepare("PRAGMA user_version").get().user_version !== SCHEMA_VERSION) return "not-ready";
      const meta = db.prepare(META_GET_SQL).get();
      return meta !== undefined && meta.db_ready === 1 ? "ready" : "not-ready";
    }
    if (!this.sessions_root_) return "absent";
    const db_path = this.DbPath_(session_id);
    if (!existsSync(db_path)) return "absent";
    let db = null;
    try {
      db = new DatabaseSync(db_path);
      // version=0 = crashed-empty (no tables — DDL shares the rolled-back
      // transaction); the META query below would throw on it, so gate first.
      if (db.prepare("PRAGMA user_version").get().user_version !== SCHEMA_VERSION) return "not-ready";
      const meta = db.prepare(META_GET_SQL).get();
      return meta !== undefined && meta.db_ready === 1 ? "ready" : "not-ready";
    } catch {
      return "not-ready"; // unreadable/corrupt → conservative: never route, never fresh-open
    } finally {
      if (db !== null) db.close();
    }
  }

  /** MR-3(spec §3.4,issue #5)usage totals 读助手:无句柄/表空/SUM 全
   *  NULL → null(调用方跳过对账,C10);否则四字段对象(NULL 键原样,
   *  调用方 ?? 0)。全会话口径(D8,agent 行不加过滤);不做 JS 层缓存
   *  (D13:messages 行数 = 消息数不变式,全会话量级扫描 <5ms)。 */
  ReadUsageTotals_(session_id) {
    const db = this.dbs_.get(session_id);
    if (!db) return null;
    try {
      const row = db.prepare(USAGE_TOTALS_SQL).get();
      if (!row) return null;
      const totals = {
        input_tokens: row.input_tokens,
        cache_read: row.cache_read,
        cache_creation: row.cache_creation,
        output_tokens: row.output_tokens,
      };
      if (totals.input_tokens === null && totals.cache_read === null
          && totals.cache_creation === null && totals.output_tokens === null) return null;
      return totals;
    } catch (err) {
      console.warn(`[session-db] ReadUsageTotals_ ${session_id} failed: ${err?.message}`);
      return null;
    }
  }

  /** MR-5(spec §4.2,issue #5)会话状态块读:三语义事实(ND-2 双表时间列并集口径)。
   *  空库/无行 → { null, [], 0, [] }(正常形,非错误);错误 THROW(ND-5:
   *  MakeSnapshot 独立 catch 只缺块,不落穿)。max_agents = 调用侧注入
   *  (session-snapshot 传 MR-4 SNAPSHOT_MAX_ACTIVE_AGENTS,窗槽/清单同旋钮)。
   *  事故 c144d092(S1):active_agents 条目恒 8 键 —— 每条目对 AGENT_TERMINAL_SQL
   *  绑定查询 own-task 最后生命周期行(≤ max_agents 次,骑 idx_events_agent,
   *  与 ReadWindow_ per-agent 槽同量级):task_end 在最后 → 终态三元
   *  (ServerTerminalStatus_ 归一 + 行 time + usage 三元,usage 三键全在场
   *  才发,任一键缺席 → null,client 回退 entry.usage);
   *  task_started 在最后(run-2 在途)/ 无 own-task 行 → terminal 三键全 null。
   *  事故 df0060c3(名字对账):名字两键 = AGENT_NAME_SQL 绑定查询该 agent
   *  LATEST own task_started 行(content.description + 顶层 agent_type;与
   *  terminal 派生同族成对查询,纯 session.db 读 → restart-proof);无 own
   *  started 行 → 双键 null(显式「无事实」);run-2 双 started → 晚者胜。
   *  事故 5ea93215(权威运行态):liveness 一键 = 「own-task 最后生命周期行 ×
   *  进程存活」合取,每拍快照现算,不落任何持久化 —— is_end → null(终态
   *  事实已够);非终态(started 在途/无生命周期行)→ session_alive ?
   *  "running" : "interrupted"。存活判定源唯一 = 调用侧传入(session-snapshot
   *  读 session_store 的 status,不读 pid);第三参无默认:漏传 = undefined →
   *  falsy → 非终态全军 interrupted(静默错值非崩溃;防线 = 装配层接线锁)。
   *  8 键 = 5 既有键语义零改 + 名字两键纯增量 + liveness 一键纯增量(每拍现算,终态条目 null,服务端恒发 8 键)。
   *  服务端恒发 8 键(client types 声明为可选键 —— 旧服兼容,不对称有意)。
   *  agent-roster-reconcile t-3(spec §4 D2):第 4 键 ended_agents = DB 已知
   *  全部终态 agent 的 4 键摘要(own-task 最后生命周期行是 task_end;AGENT_
   *  ENDED_SQL 单条窗口函数)—— 恒发(空 = 正常空形,非缺席),terminal 派生
   *  复用 ServerTerminalStatus_ 归一 + usage 三键全在场才发(active 条目同规则);
   *  已在 active_agents 榜内的 id 不重复入 ended(块内单一含义;其终态事实经
   *  active 条目八键送达)。第 4 参 ended_max_agents 带 backstop 默认值
   *  (ENDED_SUMMARY_BACKSTOP_MAX_,HISTORY_PAGE_MAX 同款纪律)—— 既有三参
   *  调用照常(t-6 接线显式注入 session-snapshot 侧常量)。 */
  ReadSessionState_(session_id, max_agents, session_alive, ended_max_agents = ENDED_SUMMARY_BACKSTOP_MAX_) {
    const db = this.dbs_.get(session_id);
    if (!db) return { main_last_activity: null, active_agents: [], agents_total: 0, ended_agents: [] };
    try {
      const main = db.prepare(MAIN_LAST_ACTIVITY_SQL).get();
      const active = db.prepare(AGENT_ACTIVITY_SQL).all(max_agents);
      const total = db.prepare(AGENT_TOTAL_SQL).get();
      const lifecycle_stmt = db.prepare(AGENT_LIFECYCLE_ROWS_SQL);
      const notify_stmt = db.prepare(AGENT_NOTIFICATION_ROWS_SQL);
      const name_stmt = db.prepare(AGENT_NAME_SQL);
      const ended_life_stmt = db.prepare(AGENT_ENDED_LIFECYCLE_ROWS_SQL);
      // D2 排除:已在 active 榜内的 id 不入 ended(块内单一含义)—— JS 侧
      // 过滤(过滤后条数 ≤ ended_max_agents,非 == 上界)。
      const active_ids = new Set(active.map((r) => r.agent_id));
      // 通知行一次查询,active / ended 共用(部分索引,只扫通知行)。
      const notes = NotificationsByTask_(notify_stmt.all());
      // ended 候选:生命周期行(索引序)+ 通知行在 JS 归并,与 active 路径
      // 共享 SelectTerminalFact_ 决策单点;排序先于截断(round-2 P2)。
      const ended_life_by_agent = new Map();
      for (const r of ended_life_stmt.all()) {
        const rows = ended_life_by_agent.get(r.agent_id) ?? [];
        rows.push(r); // SQL 已 agent_id ASC, seq DESC
        ended_life_by_agent.set(r.agent_id, rows);
      }
      const ended_rows = [];
      const ended_keys = new Set([...ended_life_by_agent.keys(), ...notes.keys()]);
      for (const agent_id of ended_keys) {
        if (active_ids.has(agent_id)) continue;
        const fact = SelectTerminalFact_(
          ended_life_by_agent.get(agent_id) ?? [],
          notes.get(agent_id) ?? null,
        );
        if (fact.kind === "task_end") ended_rows.push({ agent_id, row: fact.row });
      }
      const ended = ended_rows
        .filter((r) => !active_ids.has(r.agent_id))
        .sort((a, b) => (b.row.terminal_time ?? 0) - (a.row.terminal_time ?? 0))
        .slice(0, ended_max_agents)
        .map(({ agent_id, row }) => ({
          agent_id,
          // 归一复用(active 条目同 helper):failed/killed 直通,缺席/未知 → completed
          terminal_status: ServerTerminalStatus_(row.status),
          terminal_time: row.terminal_time ?? null,
          // 三键全在场才发,任一缺席 null(active 条目同规则,client 回退 entry.usage)
          terminal_usage: (row.total_tokens !== null && row.tool_uses !== null && row.duration_ms !== null)
            ? {
                total_tokens: row.total_tokens,
                tool_uses: row.tool_uses,
                duration_ms: row.duration_ms,
              }
            : null,
          // §5.3 terminal_context:双在场才产出,半字段/null → null(与 DeriveAgentEntry_ 同构)
          terminal_context: (row.context_tokens != null && row.context_limit != null)
            ? { tokens: row.context_tokens, limit: row.context_limit }
            : null,
        }));
      return {
        main_last_activity: main?.last_time ?? null,
        active_agents: (() => {
          // 终态事实单出口(性能版):先取每个 active agent 的生命周期行(绑
          // 定索引),再以 MIN(seq) 为下界做一次会话级通知查询 —— 通知必然
          // 晚于其 agent 的 started,下界安全且扫描有界。
          const life_by_agent = new Map();
          for (const r of active) {
            life_by_agent.set(r.agent_id, lifecycle_stmt.all(r.agent_id));
          }
          // notes 复用外层同一次通知查询(部分索引,只扫通知行);
          // 排序裁决在 SelectTerminalFact_ 里按 seq 逐 agent 完成。
          return active.map((r) => {
            const fact = SelectTerminalFact_(
              life_by_agent.get(r.agent_id) ?? [],
              notes.get(r.agent_id) ?? null,
            );
            return DeriveAgentEntry_(
              r.agent_id,
              fact.kind === "task_end" ? fact.row : undefined,
              name_stmt.get(r.agent_id),
              r.last_time,
              session_alive,
            );
          });
        })(),
        agents_total: total?.total ?? 0,
        // D2:恒发第 4 键(空 = 正常空形,非缺席)
        ended_agents: ended,
      };
    } catch (err) {
      throw err; // ND-5:不吞——warn 与缺块决策在 MakeSnapshot 侧
    }
  }

  /** agent-roster-reconcile t-4(spec §4 D3)按需对账读:任意 agent-id 集
   *  的权威 8 键条目(active_agents 同形,唯 last_time 恒 null —— 请求域
   *  不计算,展示阶梯不消费,诚实 null 非缺席)。agent_ids 非数组 / 过滤后
   *  空 → [];DB 无该 agent own-task 生命周期行 → 条目省略(诚实「无事实」,
   *  client 保持本地态;LocalShellTask shell 档 C 边界 —— 它们诚实地保持
   *  running)。SQL 单源:AGENT_TERMINAL_SQL/AGENT_NAME_SQL 与
   *  ReadSessionState_ 同一查询,条目派生走共享 DeriveAgentEntry_(提取
   *  等价性由既有 active 8 键电池零改持有);DbGate_ 读门与 256 截断在
   *  handler 侧(t-5),本方法不设界。错误 THROW(handler catch —— 集中
   *  错误映射面在 ws 层)。 */
  ReadAgentsState_(session_id, agent_ids, session_alive) {
    if (!Array.isArray(agent_ids)) return [];
    const ids = agent_ids.filter((id) => typeof id === "string");
    if (ids.length === 0) return [];
    const db = this.dbs_.get(session_id);
    if (!db) return [];
    const lifecycle_stmt = db.prepare(AGENT_LIFECYCLE_ROWS_SQL);
    const notify_stmt = db.prepare(AGENT_NOTIFICATION_ROWS_SQL);
    const name_stmt = db.prepare(AGENT_NAME_SQL);
    const life_by_agent = new Map();
    for (const agent_id of ids) {
      life_by_agent.set(agent_id, lifecycle_stmt.all(agent_id));
    }
    // 一次会话级通知查询(同 ReadSessionState_ 的性能版;见上方约束)。
    const notes = NotificationsByTask_(notify_stmt.all());
    const out = [];
    for (const agent_id of ids) {
      // 无生命周期行也无 agent 形状终态 notification → 条目省略(无事实,
      // 不造全 null 形)。终态事实同样走 SelectTerminalFact_ 决策单点。
      const rows = life_by_agent.get(agent_id) ?? [];
      const note = notes.get(agent_id) ?? null;
      if (rows.length === 0 && note === null) continue;
      const fact = SelectTerminalFact_(rows, note);
      out.push(DeriveAgentEntry_(
        agent_id,
        fact.kind === "task_end" ? fact.row : undefined,
        name_stmt.get(agent_id),
        null,
        session_alive,
      ));
    }
    return out;
  }

  /** §5.1 判定器零存量探针:structured.log 无完整数据行(文件缺席/空/
   *  header-only)→ false(零存量,fresh 开库无可失历史——如打戳后进程即死、
   *  从未写行,§6.7 spawn-fresh 行);存在完整数据行 → true。「完整行」语义
   *  与 ReadLogSnapshot_ 同源(行终止符在界内才算数——不完整尾行不是存量
   *  行);首完整行非 header(防御容错形态)即视为数据行。定长前缀读
   *  (≤ LOG_STOCK_PROBE_BYTES)——马拉松 log 永不整读;前缀耗尽的未知形态
   *  保守返回 true(存量)。 */
  LogHasStock_(session_id) {
    if (!this.sessions_root_) return false;
    const log_path = join(this.SessionDir_(session_id), "structured.log");
    let size;
    try {
      size = statSync(log_path).size;
    } catch {
      return false; // 文件缺席 = 零存量
    }
    if (size === 0) return false;
    const len = Math.min(size, LOG_STOCK_PROBE_BYTES);
    const buf = Buffer.alloc(len);
    const fd = openSync(log_path, "r");
    try {
      readSync(fd, buf, 0, len, 0);
    } finally {
      closeSync(fd);
    }
    const nl1 = buf.indexOf(0x0a);
    if (nl1 === -1) return size > LOG_STOCK_PROBE_BYTES; // 前缀内零完整行:整文件单不完整行 = 零;超界未知 = 保守存量
    let header = null;
    try {
      header = JSON.parse(buf.toString("utf8", 0, nl1));
    } catch {
      header = null;
    }
    const is_header = header !== null && typeof header === "object"
      && header.kind === "structured-log-header";
    if (!is_header) return true; // 首完整行即数据行(非 header 形态)
    const nl2 = buf.indexOf(0x0a, nl1 + 1);
    if (nl2 !== -1) return true; // header 之后另有完整行 = 存量数据行
    return size > LOG_STOCK_PROBE_BYTES; // 前缀内仅 header:整文件 header-only = 零;超界未知 = 保守存量
  }

  /** §6.2 buffer intake: batch rows with their log line numbers (行号随行 —
   *  batch-internally ascending from first_log_row). */
  BufferRows_(session_id, rows, first_log_row) {
    let buffer = this.buffers_.get(session_id);
    if (buffer === undefined) {
      buffer = [];
      this.buffers_.set(session_id, buffer);
    }
    for (let i = 0; i < rows.length; i += 1) {
      buffer.push({ row: rows[i], log_row: first_log_row + i });
    }
  }

  /** §6.1 运行中恢复自愈 spawn:per-session single in-flight guard (台账
   *  #6 — boot 强制集 / MR③ 懒迁移 / 本自愈三触发先到者 spawn、后到者缓冲,
   *  永不双跑). The worker body runs via a microtask — it never blocks
   *  Append_'s return and uses no timers. Returns the in-flight promise
   *  (an existing one when already in flight; null when disabled) — the
   *  deterministic await point for tests. */
  SpawnMigrationWorker_(session_id) {
    if (this.disabled_) return null; // ledger #20: never schedules, never touches disk
    const existing = this.workers_.get(session_id);
    if (existing !== undefined) return existing; // 单 in-flight:后到者不双跑
    const worker = Promise.resolve().then(() => this.RunMigrationWorkerOnce_(session_id));
    this.workers_.set(session_id, worker);
    return worker;
  }

  /** §6.1 第三触发:MR③ 懒迁移入口(t-c7,裁决 6「② 读不动 ⇒ 触发归 ③」)
   *  —— 读侧快照/历史入口在 DbGate_ 不过时经本入口判定盘上 migration-pending
   *  领地并派同 worker。判据镜像 BootRoute_ 二分路由的 Migrate_ 臂(meta 行
   *  缺席 = 无库有 log / 原子回滚空表 version=0;更新版本同落本臂,拒迁由
   *  Migrate_ 拒开抛错 loud face 承担,§4.2 永不静默重初始化),probe 零副作用
   *  (用后即 close);meta 在场的两形态永不 spawn:db_ready=1 → DbGate_ 本应
   *  放行(非本入口形态),db_ready≠1(降级重启)→ Reconcile_/boot 对账领地
   *  (直呼 Migrate_ 会撞领地互斥 loud refusal)。喉序镜像 Append_ t-b10 层序:
   *  kill-switch → 单 in-flight 守卫(写侧自愈(§6.1)/boot 强制集(t-b13)共
   *  本表,先到者 spawn、后到者只等待,永不双跑)→ 本实例 degraded 名单
   *  (log-only 吸收面不再触该会话 DB,boot 接手)→ in-memory dbs_(fresh/
   *  续开/降级在场 = 非盘上 pending)→ 盘形态探针。读入口的 storage_gen 门与
   *  gen-0 链(MaybeMigrateGen0_,快照侧先转换)由调用方先行 —— 本入口只认
   *  盘上形态。Returns the in-flight worker promise(已在跑 → 既有 promise;
   *  disabled / 非领地 / 盘不可读 → null)。永不 throw:触发面故障绝不波及
   *  读回复(非法 id / 盘不可读 → 保守不 spawn,次 boot 重试)。 */
  MaybeSpawnLazyMigration_(session_id) {
    if (this.disabled_) return null; // ledger #20: 永不调度、永不触盘
    const existing = this.workers_.get(session_id);
    if (existing !== undefined) return existing; // 单 in-flight:在跑者让位,后到者不双跑
    if (this.degraded_log_only_.has(session_id)) return null; // 本实例降级吸收 —— boot 对账接手
    if (this.dbs_.has(session_id)) return null; // 已开库(fresh/续开/降级)= 非盘上 pending
    if (!this.sessions_root_) return null;
    try {
      AssertSafeSessionId(session_id);
      const dir = this.SessionDir_(session_id);
      statSync(join(dir, "structured.log")); // 无 structured.log → 无可迁物(缺席即抛 → 保守不 spawn)
      const db_path = join(dir, "session.db");
      if (existsSync(db_path)) {
        let probe = null;
        try {
          probe = new DatabaseSync(db_path);
          if (probe.prepare("PRAGMA user_version").get().user_version === SCHEMA_VERSION) {
            const meta = probe.prepare(META_GET_SQL).get();
            if (meta !== undefined) return null; // meta 在场:db_ready=1 → DbGate_ 领地;≠1 → Reconcile_ 领地
          }
          // version=0(原子回滚空表)→ meta 必缺席 → Migrate_ 领地;更新版本 →
          // 同落 Migrate_ 领地(拒开抛错 loud face 承担,§4.2)。
        } finally {
          if (probe !== null) probe.close();
        }
      }
    } catch {
      return null; // 非法 id / 盘不可读:保守不 spawn(次 boot 重试)
    }
    return this.SpawnMigrationWorker_(session_id); // migration-pending → 同 worker 机制(§6.1 三触发一表)
  }

  /** The pending worker promise for `session_id`, or null — the (d)-split
   *  observable and the deterministic await point (no timers anywhere). */
  PendingMigrationWorker_(session_id) {
    return this.workers_.get(session_id) ?? null;
  }

  /** The §6.2 buffer's pending entry count for `session_id` — the (b)/(d)
   *  split observable: > 0 ⟺ rows await a drain (worker in flight, or the
   *  boot migration not yet run); a committed Migrate_ retires it through
   *  the same 行号过滤门 (the deterministic boot-window drain probe). */
  BufferedRowCount_(session_id) {
    return this.buffers_.get(session_id)?.length ?? 0;
  }

  /** The §5.4 degraded-set membership for `session_id` (t-b10 observable) —
   *  true ⟺ this instance absorbs the session's rows log-only. The durable
   *  counterpart is meta.db_ready=0 on disk. */
  DegradedLogOnly_(session_id) {
    return this.degraded_log_only_.has(session_id);
  }

  /** Worker 单次尝试:§6.3 单事务迁移(与 live dual-write 同一条 RouteRow_,
   *  等价由构造;全量路径的提交点已在 Migrate_ 内部经同一行号过滤门吸收本
   *  会话缓冲)→ 此处的显式 drain 服务 Migrate_ 幂等 no-op 返回形态(boot
   *  直呼先到者已提交、worker 的 Migrate_ 零行重放时,> N 的快照外缓冲行由
   *  本 drain 独占应用)→ db_ready 由 Migrate_ 的 COMMIT 翻位。The body is
   *  fully synchronous — single-threaded mutual exclusion with Append_
   *  keeps the drain's buffer view frozen at body start. §6.5 R2 收尾
   *  (t-b10):失败 = warn 吸收 + 缓冲释放 + degraded 名单(行已全在 log
   *  零丢失,台账 #6 敞窗切断;该会话后续 live 行 log-only 吸收,下次重试
   *  归 boot/激活的新 worker——自 log 定长快照全量接手)。成功 = re-arm
   *  (degraded 名单清除——本尝试的迁移与 drain 全程无失败面走完)。finally
   *  释放单 in-flight 守卫:失败路径同样无残留(t-b10 DoD4)。 */
  RunMigrationWorkerOnce_(session_id) {
    try {
      const meta = this.Migrate_(session_id);
      if (meta !== null && meta.db_ready === 1) {
        this.DrainBuffer_(session_id, meta.log_rows);
      }
      this.degraded_log_only_.delete(session_id); // re-arm:全程成功(释放式失败永远到不了这行)
    } catch (err) {
      console.warn(`[session-db] migration worker ${session_id} failed: ${err?.message ?? err}`);
      // 缓冲释放(台账 #6):失败→重试的敞窗无界增长在此切断;行已全在
      // structured.log,零丢失 —— 全量接手归下次重试的新 worker。
      this.buffers_.delete(session_id);
      this.DegradeSession_(session_id, "migration worker", err);
    } finally {
      this.workers_.delete(session_id);
    }
  }

  /** 数据/环境失败分类器(§5.3 vs §5.4,集中错误映射 —— 修复铁律 4:一处
   *  判据,永不散落 inline 匹配)。node:sqlite 的 SQLITE_* 错误带数字
   *  errcode;SQLite 扩展码的低 8 位 = 主码,SQLITE_CONSTRAINT 主码 = 19
   *  (实测 UNIQUE 违例 errcode=2067=19|0x800)。CONSTRAINT 族 = 数据性
   *  失败(messages 轨纪律:整批已回滚,照抛归调用方处置,t-b8 锁);其余
   *  一律环境性 —— 磁盘满(13)/打不开(14)/IOERR/句柄失效(ERR_INVALID_
   *  STATE,无 errcode)/测试 seam 的裸 Error —— 归 §5.4 降级吸收。判据
   *  只看 errcode 位,永不 message 字符串匹配。 */
  IsDataConstraintFailure_(err) {
    if (err === null || typeof err !== "object") return false;
    return typeof err.errcode === "number" && (err.errcode & 0xff) === 19; // SQLITE_CONSTRAINT
  }

  /** §5.4 降级收口(单一机制,恰四调用面:RouteArmedBatch_ 守卫 / 运行中
   *  worker catch / Migrate_ 提交点 release 分支 / t-b13 boot worker
   *  catch):warn + degraded 名单 +
   *  meta.db_ready=0 翻位。翻位走独立小事务(META_DEGRADE_SQL 自带
   *  BEGIN/COMMIT)——绝不骑在已回滚的失败批上(回滚会连翻转一起撤销);
   *  best-effort:同源环境故障连翻位也失败时只 warn,盘上停在最后成功事务,
   *  进程内名单已接管本实例纪律,boot 对账(§5.5)自盘面治愈。无 meta 行
   *  的形态(迁移从未提交)本就 not-ready,UPDATE 零行命中 = 无害 no-op;
   *  无库可翻(db 文件缺席)直接返回,绝不为翻位造库。 */
  DegradeSession_(session_id, context, err) {
    console.warn(`[session-db] ${context} ${session_id} degraded to log-only: ${err?.message ?? err}`);
    this.degraded_log_only_.add(session_id);
    let db = this.dbs_.get(session_id) ?? null;
    let opened = false;
    try {
      if (db === null) {
        const db_path = this.DbPath_(session_id);
        if (!existsSync(db_path)) return; // 无库可翻(迁移未创建)—— 不为翻位造库
        db = new DatabaseSync(db_path);
        opened = true;
      }
      // 缺陷②(§2.2):翻转前 user_version 探针(port Reconcile_ :1940-1953 /
      // DbState_ :660-664 惯例;判据只看结构值,永不 message 匹配——
      // IsDataConstraintFailure_ :842-849 同纪律)。version=0 = DDL/version/meta
      // 同事务原子回滚的 migration-crashed 空表形态(§6.7 四态互斥):无 meta
      // 行可翻,翻转无意义——盘上已是「下次 boot Migrate_ 全量重放」自愈形态,
      // 空库原样留给重放(§2.2.2 磁盘不动:skip 路径零 BEGIN/UPDATE/COMMIT;
      // in-process 纪律不减——名单已加,调用方 catch 缓冲释放照旧)。
      // 其他形态(version=SCHEMA_VERSION 无 meta 行 / > SCHEMA_VERSION)照旧走
      // UPDATE(零行命中 = 真 no-op / 成败归既有 catch——不为 skip 扩权)。
      if (db.prepare("PRAGMA user_version").get().user_version === 0) {
        console.warn(
          `[session-db] degrade flip ${session_id} skipped: migration-crashed empty DB ` +
          `(schema never committed — nothing to flip); next boot Migrate_ will full-replay ` +
          `from the log, disk stays at last committed state`,
        );
        return; // finally 收口探针句柄;空库文件原样留给下次 boot 全量重放
      }
      db.exec("BEGIN");
      db.exec(META_DEGRADE_SQL);
      db.exec("COMMIT");
    } catch (flip_err) {
      console.warn(
        `[session-db] degrade flip ${session_id} failed (disk stays at last committed state): ` +
        `${flip_err?.message ?? flip_err}`,
      );
    } finally {
      if (opened && db !== null) {
        try { db.close(); } catch { /* best-effort:句柄已失效 */ }
      }
    }
  }

  /** §6.2 drain(行号过滤门,t-b9 硬化):迁移定长快照提交(log_rows = N)后,
   *  只应用缓冲中行号 > N 的行 —— 行号 ≤ N 已被 backfill 重放恰一次,行号
   *  > N 是快照外新行,drain 独占。time 永不参与判据(v1 假不变量已废弃)。
   *  游标推进至本批最大行号与行路由同事务(§5.5 游标事务性:批中 part-fail
   *  = 行与游标一并回滚,重试自同点重放,不双拼)。drain 行经同一条
   *  RouteRow_ 路由 —— seq 从迁移提交后的计数器续接(NextSeq_ 复用,chrono
   *  单调,不变量③,零第二实现)。恰两触发位共用本门(无第三机制):
   *  (1) RunMigrationWorkerOnce_(worker 单次尝试,含 Migrate_ 幂等 no-op
   *  返回形态);(2) Migrate_ 自身的提交点(boot 直呼路径无 worker 时的
   *  陈旧缓冲吸收)。
   *  `opts.fault_before_commit_` 是 TEST-ONLY crash seam(§11.1 ③(a)):在
   *  行+游标写完后、COMMIT 前调用 —— 抛出即整批回滚。生产调用方永不传。 */
  DrainBuffer_(session_id, committed_log_rows, opts = {}) {
    const buffered = this.buffers_.get(session_id);
    if (buffered === undefined) return;
    const apply = buffered.filter((entry) => entry.log_row > committed_log_rows);
    if (apply.length === 0) {
      // 全部 ≤ N:已被迁移重放恰一次 —— 缓冲整批退役(rows durable in log)。
      this.buffers_.delete(session_id);
      return;
    }
    const db = this.dbs_.get(session_id); // Migrate_ 成功路径保持开库(t-b5)
    if (db === undefined) return; // 无可迁移物:行已全在 log,boot 对账(§5.5)接手
    const stmts = this.Statements_(session_id);
    let skipped = 0;
    let max_row = committed_log_rows;
    db.exec("BEGIN");
    try {
      for (const entry of apply) {
        if (this.RouteRow_(session_id, stmts, entry.row)) skipped += 1;
        if (entry.log_row > max_row) max_row = entry.log_row;
      }
      stmts.advance_log_rows.run(max_row);
      if (skipped > 0) stmts.bump_skipped.run(skipped);
      if (typeof opts?.fault_before_commit_ === "function") opts.fault_before_commit_();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err; // 整批回滚:游标未推进 → 下次自同点重放(§5.5);worker catch 吸收
    }
    this.buffers_.delete(session_id);
  }

  // --- Path helpers (ported from StructuredStorage — same sessions root) ---

  SessionDir_(session_id) {
    AssertSafeSessionId(session_id);
    const dir = resolve(this.sessions_root_, session_id);
    const rel = relative(resolve(this.sessions_root_), dir);
    if (rel === "" || rel.startsWith("..") || rel.includes(":")) {
      throw new Error(`SessionDb: session path escapes storage root for ${JSON.stringify(session_id)}`);
    }
    return dir;
  }

  DbPath_(session_id) {
    return join(this.SessionDir_(session_id), "session.db");
  }

  // --- Open (fresh-only at t-b1; the §5.1 Create-stamp gate is t-b8) ---

  /** Open (or re-attach) `sessions/<sid>/session.db`. Fresh databases get
   *  WAL + synchronous=NORMAL, the §4.1 DDL, the user_version=1 stamp and
   *  the ready meta row in ONE transaction. An already-initialized DB
   *  (user_version=1) skips the DDL and just resumes the seq counter —
   *  idempotent across restarts (ledger #10). Re-open on an already-open
   *  session of THIS instance is a no-op (the in-memory counter is the
   *  live one and must not reset). */
  Open_(session_id) {
    if (this.disabled_) return; // ledger #20: never creates files
    AssertSafeSessionId(session_id);
    if (this.dbs_.has(session_id)) return;
    if (!this.sessions_root_) {
      throw new Error("SessionDb requires ctx.config.data_dir");
    }
    const dir = this.SessionDir_(session_id);
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "session.db"));
    try {
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      const version = db.prepare("PRAGMA user_version").get().user_version;
      if (version === 0) {
        this.InitFresh_(db, session_id);
      } else if (version !== SCHEMA_VERSION) {
        throw new Error(
          `SessionDb.Open_: session.db user_version ${version} is newer than supported ${SCHEMA_VERSION} — refusing to open ${session_id}`,
        );
      } else {
        // 既有库:懒建附加索引(幂等,不改数据)。
        db.exec(NOTIFICATION_INDEX_DDL);
      }
    } catch (err) {
      db.close();
      throw err;
    }
    this.next_seq_.set(session_id, this.ComputeNextSeq_(db));
    this.dbs_.set(session_id, db);
  }

  /** Fresh-init: DDL + version stamp + ready meta row, one transaction. */
  InitFresh_(db, session_id) {
    // record_json (§4.2 meta): session-store record verbatim snapshot;
    // record absent → '{}' (§5.1).
    const record = this.ctx_?.session_store?.Get?.(session_id) ?? null;
    const record_json = record ? JSON.stringify(record) : "{}";
    db.exec("BEGIN");
    try {
      db.exec(DDL_SQL);
      db.exec(NOTIFICATION_INDEX_DDL);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      db.prepare(FRESH_META_SQL).run(record_json);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  // --- seq counter (§4.3) ---

  /** Hand out the next seq for an open session and advance the in-memory
   *  counter (only ever increases — consumed-but-unwritten values simply
   *  leave holes, which keyset semantics allow). */
  NextSeq_(session_id) {
    const next = this.next_seq_.get(session_id);
    if (next === undefined) {
      throw new Error(`SessionDb.NextSeq_: session ${JSON.stringify(session_id)} is not open`);
    }
    this.next_seq_.set(session_id, next + 1);
    return next;
  }

  ComputeNextSeq_(db) {
    return db.prepare(NEXT_SEQ_SQL).get().next;
  }

  // --- Read interface: §7.2 three-slot interleave (MR③ t-c1/t-c2) -------------

  /** MR-4 active-agent roster(§4.2 步 2,ND-10):the union of both slots'
   *  agent_id presence (messages ∪ events), recency-ordered (MAX(seq) DESC —
   *  an agent whose newest activity is an events row outranks one whose newest
   *  is an older message). Events-only agents are captured too (head-region
   *  readers must not strand them). LIMIT truncates to the most recent. */
  ActiveAgents_(session_id, max_active_agents = 1_000_000_000) {
    const db = this.dbs_.get(session_id);
    if (db === undefined) {
      throw new Error(`SessionDb.ActiveAgents_: session ${JSON.stringify(session_id)} is not open`);
    }
    return db.prepare(ACTIVE_AGENTS_SQL).all(max_active_agents).map((row) => row.agent_id);
  }

  /**
   * The snapshot cold segment's DB source (spec §7.2/§7.4, MR-4 §4.2 per-slot
   * 分区读): the newest `max_messages` MAIN-THREAD messages (byte-stop on
   * `max_folded_bytes` of F1 output, crossing row included) + per ACTIVE
   * agent its newest `agent_slot_messages` messages (byte-stop
   * `agent_slot_folded_bytes` — each slot its OWN partitioned SQL, floors
   * 各归其槽) + their terminals at complete_seq slots + the events rows in
   * the region — merged on the single seq space DESC, then reversed to
   * chrono (契约② old→new per page).
   *
   * Slots:
   *   - F1: the main slot (READ_F1_MAIN_SQL) + each active agent's slot
   *     (READ_F1_AGENT_SQL × ActiveAgents_ roster, ND-10 两槽 union) via
   *     AssembleMessageEvents_ (ledger #17 — one assembly formula; the scan
   *     projection's complete_json comes from the F2 member map, so the
   *     content branch is the TRUE terminal wholesale, not the fallback form
   *     the byte measure used);
   *   - F2: the member's chosen terminal verbatim at its complete_seq — the
   *     membership key is the message row's seq × its slot's floor (RED-A,
   *     see READ_F2_MAIN_SQL/READ_F2_AGENT_SQL);
   *   - events: the MAIN domain (payload_json verbatim, lower bound derived
   *     messages_below-keyed main_floor + §7.3 cold seam, no upper bound —
   *     head region) + per active agent its OWN events axis (lower bound =
   *     that agent's F1 floor, ND-10 null = 无谓词头区; dual stop lines
   *     row_cap/byte_cap, ND-16 截断点 S 记 agent_ev_floors)。
   *
   * Returns { cold_events, main_floor, agent_floors, agent_ev_floors,
   * reached_begin }: main_floor = the main slot's oldest row seq (null = no
   * main rows); agent_floors = per-agent oldest member seq (entry per active
   * agent, null = that agent has no message rows); agent_ev_floors = entry ⟺
   * that agent's events axis was truncated (value = S, never null);
   * reached_begin = !main_below (main-thread-aware has_more — true for zero
   * rows / exhaustion / exact-limit, false for a limit cut; 主线程感知零改).
   * Reads assume the session is already open in dbs_ (the t-c5 DbGate_ chain
   * owns kill-switch/ready gating; an un-opened session is a caller bug and
   * throws).
   */
  ReadWindow_(session_id, query = {}) {
    const db = this.dbs_.get(session_id);
    if (db === undefined) {
      throw new Error(`SessionDb.ReadWindow_: session ${JSON.stringify(session_id)} is not open`);
    }
    const max_messages = query.max_messages ?? 1_000_000_000;
    const max_folded_bytes = query.max_folded_bytes ?? 1_000_000_000_000;
    const max_active_agents = query.max_active_agents ?? 1_000_000_000;
    const agent_slot_messages = query.agent_slot_messages ?? 1_000_000_000;
    const agent_slot_folded_bytes = query.agent_slot_folded_bytes ?? 1_000_000_000_000;
    const agent_slot_events = query.agent_slot_events ?? 1_000_000_000; // 测试缝(原 agent_events_limit)
    const agent_slot_events_bytes = query.agent_slot_events_bytes ?? 1_000_000_000_000;
    const time_cut = typeof query.time_cut === "number" ? query.time_cut : null;

    // --- 步 1 主槽 F1(§4.2):per-slot SQL 自带 LIMIT,JS 只留字节停线 --------
    const main_scan = this.ScanSlotF1_(
      db, READ_F1_MAIN_SQL, [max_messages],
      { max_rows: max_messages, max_folded_bytes },
    );

    // --- 步 2/3 roster + per-agent F1 槽(独立停线,各归其槽)------------------
    const active = this.ActiveAgents_(session_id, max_active_agents);
    const agent_scans = new Map(); // agent_id → { rows, floor }
    for (const id of active) {
      agent_scans.set(id, this.ScanSlotF1_(
        db, READ_F1_AGENT_SQL, [id, agent_slot_messages],
        { max_rows: agent_slot_messages, max_folded_bytes: agent_slot_folded_bytes },
      ));
    }
    const f1_rows = [...main_scan.rows];
    for (const scan of agent_scans.values()) f1_rows.push(...scan.rows);
    const agent_floors = new Map(); // entry per active agent(null = 该 agent 无消息行)
    for (const [id, scan] of agent_scans) agent_floors.set(id, scan.floor);

    // --- has_more 探针(§3.2.1 主线程感知;Y1 判据重键):窗下还有主线程消息行?
    //     main_floor = null(全表无主线程行,§5-17)→ false → reached_begin = true。
    const main_below = main_scan.floor !== null
      && db.prepare(READ_MESSAGES_BELOW_SQL).get(main_scan.floor).hit === 1;

    // --- 步 4 F2 per-slot 成员资格(RED-A 本质不变:消息行 seq × 槽停线;
    //     每槽独立谓词关掉搁浅 + F2 map 无界读两失败模式,§3.2.1)--------------
    const member_terminal = new Map(); // member seq → {complete_seq, complete_json}
    if (main_scan.floor !== null) {
      for (const r of db.prepare(READ_F2_MAIN_SQL).iterate(main_scan.floor)) {
        member_terminal.set(r.seq, { complete_seq: r.complete_seq, complete_json: r.complete_json });
      }
    }
    for (const [id, scan] of agent_scans) {
      if (scan.floor === null) continue; // 空槽恒空界(seq >= NULL admits nothing)
      for (const r of db.prepare(READ_F2_AGENT_SQL).iterate(id, scan.floor)) {
        member_terminal.set(r.seq, { complete_seq: r.complete_seq, complete_json: r.complete_json });
      }
    }

    // --- 步 5 events 主域:下界键控 main_floor(Y1:判据跟翻页器,ONE-criterion
    //     保持)+ 时间恒冷 + 主槽谓词(OR-floor 删,agent 轴独立于步 6)--------
    const where = [];
    const params = [];
    if (main_below) {
      where.push(READ_EVENTS_SEQ_GE_SQL);
      params.push(main_scan.floor);
    }
    if (time_cut !== null) {
      where.push(READ_EVENTS_TIME_COLD_SQL);
      params.push(time_cut);
    }
    where.push(READ_EVENTS_MAIN_PREDICATE_SQL);
    const events_sql = READ_EVENTS_SQL_HEAD
      + " WHERE " + where.join(" AND ")
      + " " + READ_EVENTS_ORDER_SQL;
    const event_rows = db.prepare(events_sql).all(...params);

    // --- 步 6 per-agent events 轴(双停线 + ND-16 截断点 S)-------------------
    const agent_ev_floors = new Map(); // entry ⟺ truncated(值 = S,恒非 null)
    for (const [id, scan] of agent_scans) {
      const ev = this.ScanSlotEvents_(db, id, {
        row_cap: agent_slot_events,
        byte_cap: agent_slot_events_bytes,
        lower_bound: scan.floor,
        time_cut,
      });
      event_rows.push(...ev.rows);
      if (ev.truncated) agent_ev_floors.set(id, ev.floor);
    }

    // --- 步 7/8 三槽 interleave(共享体 InterleaveSlots_,台账 #17)+ 主感知 ---
    const cold_events = this.InterleaveSlots_(f1_rows, member_terminal, event_rows);
    return {
      cold_events,
      main_floor: main_scan.floor,
      agent_floors,
      agent_ev_floors,
      reached_begin: !main_below,
    };
  }

  // --- Read shared bodies (t-c1/t-c2 同一体,never a second formula) ----------

  /**
   * MR-4 per-slot F1 扫描(§4.2):the SQL already partitions the
   * slot (main = agent_id IS NULL / agent = agent_id = ?) and carries
   * `LIMIT max_rows`, so JS keeps only the byte stop line + floor advance.
   * The crossing row belongs to the slot (push-then-test — the 既有边界语义:
   * push 后才判满,ScanBackwardZeroOpen_ 边界行归页镜像); a row below a full
   * stop line is a non-member and the scan stops (single slot — no other
   * class to keep walking for). 台账 #8: the byte measure counts F1 OUTPUT
   * only, fallback form (content = row.text/thinking; complete_json is not
   * in the §7.2 projection — the true terminal content swaps in at assembly).
   * Returns the slot's oldest member seq (null = empty slot, 恒空界语义).
   */
  ScanSlotF1_(db, sql, params, budgets) {
    // budgets = { max_rows, max_folded_bytes } → { rows, floor }
    const rows = [];
    let folded_bytes = 0;
    let floor = null; // 最后入槽行 seq(空槽 null)
    const full = () => rows.length >= budgets.max_rows || folded_bytes >= budgets.max_folded_bytes;
    for (const row of db.prepare(sql).iterate(...params)) {
      if (full()) break; // 已满即停(停线下行非槽成员,SQL LIMIT 为 max_rows 兜底)
      rows.push(row); // 跨界行属槽(push 后才判满)
      const first = JSON.parse(row.first_json);
      const f1_bytes = SerializedEventBytes_({ // 台账 #8 计量口径不变(既有回退形公式)
        ...first,
        type: "assistant_message",
        status: "streaming",
        content: { text: row.text, thinking: row.thinking },
        metadata: row.frag_truncated ? { ...first.metadata, truncated: true } : first.metadata,
      });
      folded_bytes += f1_bytes;
      floor = row.seq;
    }
    return { rows, floor };
  }

  /**
   * MR-4 per-agent events 轴扫描(§4.2 步 6,ND-12 双停线 + ND-16 截断点):
   * the agent's events rows DESC with (a) an SQL row backstop (LIMIT
   * row_cap) and (b) a JS byte stop line on the folded output — the byte
   * line breaks the iterate so rows below it are never fetched (R1 事件循环
   * 阻塞防线: a marathon agent's 2KB×∞ tail must not be walked whole).
   * lower_bound = the agent's F1 floor: a NUMBER adds `seq >= ?` (the slot's
   * 域); null SKIPS the predicate entirely (ND-10 — an events-only agent has
   * no F1 floor, and a literal lower bound would strand its head region).
   * time_cut is the §7.3 cold seam predicate (NULL time 恒冷).
   * Returns { rows, floor, truncated }: floor = S, the truncation point =
   * the last row admitted (empty slot → null); truncated = true when a stop
   * line cut the axis (byte line hit, or row cap exactly filled — 保守真:
   * 恰满无法区分 backstop 切与自然尽), false only on iterate dry below the
   * caps. 契约(ND-16): an agent with a truncated ev slot gets an
   * agent_ev_floors entry = S; untruncated/empty agents get NO entry.
   */
  ScanSlotEvents_(db, agent_id, opts) {
    // opts = { row_cap, byte_cap, lower_bound /* number|null */, time_cut }
    const row_cap = opts.row_cap ?? 1_000_000_000;
    const byte_cap = opts.byte_cap ?? 1_000_000_000_000;
    let sql = READ_EVENTS_AGENT_SQL_HEAD;
    const params = [agent_id];
    if (typeof opts.lower_bound === "number") {
      sql += " AND " + READ_EVENTS_SEQ_GE_SQL;
      params.push(opts.lower_bound);
    }
    if (typeof opts.time_cut === "number") {
      sql += " AND " + READ_EVENTS_TIME_COLD_SQL;
      params.push(opts.time_cut);
    }
    sql += " " + READ_EVENTS_ORDER_SQL + " LIMIT ?";
    params.push(row_cap);
    const rows = [];
    let folded_bytes = 0;
    let floor = null; // 截断点 S = 最晚入槽行 seq(空槽 null)
    let truncated = false;
    for (const row of db.prepare(sql).iterate(...params)) {
      rows.push(row); // 跨界行属槽(push 后才判字节满)
      floor = row.seq;
      folded_bytes += SerializedEventBytes_(JSON.parse(row.payload_json));
      if (folded_bytes >= byte_cap) { // 字节线先停:超停线行不 fetch
        truncated = true;
        break;
      }
    }
    if (rows.length >= row_cap) truncated = true; // 行 cap 恰满保守真
    return { rows, floor, truncated };
  }

  /**
   * Three-slot merge shared by ReadWindow_/PageBefore_: F1 at its row seq,
   * F2 (the member's chosen terminal, verbatim) at complete_seq, events
   * (payload_json verbatim) at seq — sorted DESC on the single seq space
   * (no slot collisions: the counter hands each value out at most once),
   * then reversed to chrono old→new (契约②). 契约④ (F1 before F2) holds by
   * construction: complete_seq is allocated after the member seq.
   * Assembly = AssembleMessageEvents_ (ledger #17).
   */
  InterleaveSlots_(f1_rows, member_terminal, event_rows) {
    const slots = [];
    for (const row of f1_rows) {
      const terminal = member_terminal.get(row.seq);
      const assembled = AssembleMessageEvents_({
        ...row,
        complete_json: terminal !== undefined ? terminal.complete_json : null,
      });
      slots.push({ slot: row.seq, event: assembled[0] });
      if (assembled.length > 1) {
        slots.push({ slot: terminal.complete_seq, event: assembled[1] });
      }
    }
    for (const r of event_rows) {
      slots.push({ slot: r.seq, event: JSON.parse(r.payload_json) });
    }
    slots.sort((a, b) => b.slot - a.slot);
    const cold_events = slots.map((s) => s.event);
    cold_events.reverse();
    return cold_events;
  }

  // --- §7.2 history page / §7.5 anchor (MR③ t-c2; MR④ t-6 main-only) -----------

  /**
   * The MAIN-CHAIN history page's DB source (§7.2 keyset, §4.2 main-only):
   * the newest `limit` MAIN-THREAD messages strictly below main_cursor
   * (per-slot SQL; paging reaches rows the window face skipped — stranding at
   * the page seam closed the same way), their terminals at complete_seq
   * slots (member-keyed: a member's complete_seq may sit AT or ABOVE
   * main_cursor — the F2 follows its F1's page exactly once; the newer read
   * excludes it by the same member key), and the MAIN-slot events rows in
   * [page_main_floor, main_cursor) — pages are all-cold, NO time predicate.
   * Agent rows NEVER ride this page: per-agent paging is PageAgentBefore_'s
   * dual-axis domain (§4.2 — the t-5 bridge agent arm retired here).
   *
   * reached_begin = no older MAIN-THREAD row of any kind below the page's
   * main floor (message or event). An EMPTY main bucket is the events-only
   * terminal page: every MAIN-slot event below the main cursor is served at
   * once (no lower bound) and reached_begin is true — paging terminates
   * without stranding an events-only head region.
   */
  PageBefore_(session_id, main_cursor,
    limit = HISTORY_PAGE_MAX, max_folded_bytes = Infinity) {
    const db = this.dbs_.get(session_id);
    if (db === undefined) {
      throw new Error(`SessionDb.PageBefore_: session ${JSON.stringify(session_id)} is not open`);
    }
    // F1 槽:主槽页臂 [main_cursor, limit](per-slot SQL 自带 LIMIT,JS 只留
    // 字节停线,台账 #8 计量口径;跨界行属页)。
    const main_arm = this.ScanSlotF1_(
      db, PAGE_F1_MAIN_SQL, [main_cursor, limit],
      { max_rows: limit, max_folded_bytes },
    );
    const f1_rows = main_arm.rows;
    const page_main_floor = main_arm.floor;

    // F2 槽:成员 = 页内主槽成员(member seq × [page_main_floor, main_cursor)
    // 二维键;member 的 complete_seq 可位于 main_cursor 处/之上,键仍是
    // member seq,跨页恰一次)。null floor(空页)→ 跳过查询(恒空界)。
    const member_terminal = new Map(); // member seq → {complete_seq, complete_json}
    if (page_main_floor !== null) {
      for (const r of db.prepare(PAGE_F2_MAIN_SQL).iterate(main_cursor, page_main_floor)) {
        member_terminal.set(r.seq, { complete_seq: r.complete_seq, complete_json: r.complete_json });
      }
    }

    // reached_begin 双探针(§3.2.1:两 EXISTS 均主线程过滤,键 page_main_floor;
    // 页主线程桶空 → true,终末页语义保持)。
    const reached_begin = page_main_floor === null
      ? true // 终末页:主线程已尽,主槽 events 无下界全量并入,零搁浅
      : !(db.prepare(READ_MESSAGES_BELOW_SQL).get(page_main_floor).hit === 1
        || db.prepare(READ_EVENTS_BELOW_SQL).get(page_main_floor).hit === 1);

    // events 槽:上界 = main_cursor(= 上一读 events 下界);下界 = page_main_floor,
    // 施加判据 = !reached_begin(同判据同键,页域 —— 判据与翻页可用性恒同真假);
    // 主槽谓词(agent 行由 per-agent 页承接);页恒冷,无时间谓词。
    const events_base = (reached_begin ? PAGE_EVENTS_OPEN_SQL : PAGE_EVENTS_SQL)
      + " AND " + READ_EVENTS_MAIN_PREDICATE_SQL;
    const events_params = reached_begin ? [main_cursor] : [main_cursor, page_main_floor];
    const event_rows = db.prepare(events_base + " " + READ_EVENTS_ORDER_SQL).all(...events_params);

    const cold_events = this.InterleaveSlots_(f1_rows, member_terminal, event_rows);
    return { cold_events, main_floor: page_main_floor, reached_begin };
  }

  /**
   * MR-4 per-agent dual-axis page source (§4.2, ND-4 v2 / ND-12): the agent's
   * OWN two paging axes — F1 (its messages rows + member-keyed terminals) and
   * events (its events rows). Each axis's cursor has three states:
   *   NUMBER          → continue strictly below that seq;
   *   null            → axis EXHAUSTED: the axis query is SKIPPED (zero rows,
   *                     floor stays null — re-serving the latest page here
   *                     would death-loop the client; v2.1 三态锁);
   *   AGENT_PAGE_BOOTSTRAP → server-internal latest page (initial call only;
   *                     never crosses the wire).
   * F1 pages are count-only (main-chain page mirror); the F2 membership key is
   * the member row's seq × [f1_floor, f1_cursor) (契约④ — a member's
   * complete_seq may sit AT/ABOVE the axis cursor; its F2 rides this F1's
   * page exactly once); BOOTSTRAP takes the window-face F2 form (seq >=
   * f1_floor, no upper bound). The events axis is row-capped only (a_page_ev
   * carries the AE_max page role); pages are all-cold — NO time predicate,
   * no byte line. reached_begin = both floors null (the dual-axis self-probe:
   * an axis query coming back empty ⇔ nothing below it). A zero-row agent at
   * bootstrap → both floors null → reached_begin true.
   */
  PageAgentBefore_(session_id, agent_id, f1_cursor, ev_cursor,
    limit = AGENT_PAGE_MAX_MESSAGES, ev_limit = AGENT_PAGE_EVENTS) {
    const db = this.dbs_.get(session_id);
    if (db === undefined) {
      throw new Error(`SessionDb.PageAgentBefore_: session ${JSON.stringify(session_id)} is not open`);
    }

    // --- F1 轴三态 ------------------------------------------------------------
    let f1_rows = [];
    let f1_floor = null; // 页内最老 F1 行 seq(轴尽/空页恒 null)
    if (f1_cursor === AGENT_PAGE_BOOTSTRAP) {
      f1_rows = db.prepare(READ_F1_AGENT_SQL).all(agent_id, limit);
    } else if (typeof f1_cursor === "number") {
      f1_rows = db.prepare(PAGE_F1_AGENT_SQL).all(agent_id, f1_cursor, limit);
    } // null = 轴尽:跳过查询(0 行,floor 恒 null —— 绝不重 serve 最新页)
    for (const row of f1_rows) f1_floor = row.seq; // DESC → 最后即最老

    // --- F2 槽:成员 = 页内 F1 行(member seq 二维键);f1 轴尽/空页 → 无 F2 查询 -
    const member_terminal = new Map(); // member seq → {complete_seq, complete_json}
    if (f1_floor !== null) {
      const f2_bootstrap = f1_cursor === AGENT_PAGE_BOOTSTRAP;
      const f2_sql = f2_bootstrap ? READ_F2_AGENT_SQL : PAGE_F2_AGENT_SQL;
      const f2_params = f2_bootstrap ? [agent_id, f1_floor] : [agent_id, f1_cursor, f1_floor];
      for (const r of db.prepare(f2_sql).iterate(...f2_params)) {
        member_terminal.set(r.seq, { complete_seq: r.complete_seq, complete_json: r.complete_json });
      }
    }

    // --- events 轴三态(恒冷,无时间谓词)--------------------------------------
    let event_rows = [];
    let ev_floor = null; // 页内最老 events 行 seq(轴尽恒 null)
    if (ev_cursor === AGENT_PAGE_BOOTSTRAP) {
      event_rows = db.prepare(PAGE_EVENTS_AGENT_OPEN_SQL).all(agent_id, ev_limit);
    } else if (typeof ev_cursor === "number") {
      event_rows = db.prepare(PAGE_EVENTS_AGENT_SQL).all(agent_id, ev_cursor, ev_limit);
    } // null = 轴尽:跳过查询
    for (const row of event_rows) ev_floor = row.seq;

    const reached_begin = f1_floor === null && ev_floor === null;
    const cold_events = this.InterleaveSlots_(f1_rows, member_terminal, event_rows);
    return { cold_events, f1_floor, ev_floor, reached_begin };
  }

  /**
   * §7.5 anchor reverse lookup: an id the CLIENT holds → its slot seq (the
   * keyset cursor for the page strictly below it), or null.
   * Row-id sources in order: messages.first_event_id (→ the F1 slot seq) /
   * messages.complete_event_id (→ complete_seq) / events.event_id (→ seq).
   * messages.message_id (CLI 组键) is NOT a source — the 组键/minted-id id
   * spaces stay disjoint; an isolated message's dual-slot id anchors at its
   * F1 slot (the tighter page). Reads assume the session is open (t-c6 gates).
   *
   * Frame-group source (review R1 RED fix, mirrors the file arm's dual key):
   * when all three row-id sources miss, the anchor is a sharded frame's group
   * id (client bootstrap key = first?.metadata?.osc_id ?? first?.id). The
   * group id lives inside the row JSON envelopes (first_json / complete_json /
   * events.payload_json), can match several rows across both tables, and the
   * file arm resolves it to the frame's EARLIEST event line — the DB mirror
   * is MIN(slot) across the three sub-sources (first_json → row seq, the F1
   * slot; complete_json → complete_seq; payload_json → events seq; all in
   * the shared seq space). No match in any source → null (§5.5 防御分支 2
   * 'anchor-not-found' 语义复用).
   */
  FindSeqById_(session_id, anchor_id) {
    const db = this.dbs_.get(session_id);
    if (db === undefined) {
      throw new Error(`SessionDb.FindSeqById_: session ${JSON.stringify(session_id)} is not open`);
    }
    if (typeof anchor_id !== "string" || anchor_id.length === 0) return null;
    const by_first = db.prepare(FIND_BY_FIRST_SQL).get(anchor_id);
    if (by_first !== undefined) return by_first.seq;
    const by_complete = db.prepare(FIND_BY_COMPLETE_SQL).get(anchor_id);
    if (by_complete !== undefined) return by_complete.complete_seq;
    const by_event = db.prepare(FIND_BY_EVENT_SQL).get(anchor_id);
    if (by_event !== undefined) return by_event.seq;
    // 帧级组键源(review R1):三 id 源全 miss 后才触 —— 两键空间构造上
    // 分立,先行 id 源不受影响;组键可跨行/跨表多命中,取最早槽位。
    const slots = [];
    const by_osc_first = db.prepare(FIND_BY_OSC_FIRST_SQL).get(anchor_id);
    if (by_osc_first !== undefined) slots.push(by_osc_first.seq);
    const by_osc_complete = db.prepare(FIND_BY_OSC_COMPLETE_SQL).get(anchor_id);
    if (by_osc_complete !== undefined) slots.push(by_osc_complete.complete_seq);
    const by_osc_event = db.prepare(FIND_BY_OSC_EVENT_SQL).get(anchor_id);
    if (by_osc_event !== undefined) slots.push(by_osc_event.seq);
    if (slots.length > 0) return Math.min(...slots);
    return null;
  }

  /**
   * MR③ t-c5 S3 suppress 源:该会话 messages 表的 message_id 组键全集
   * (调用方装配为 Set)。语义 = 「已落库消息」清单 —— 环侧该消息的
   * flushed seg/term 单元整体抑制(读时行边界,零双服),pending 单元
   * (无 DB 行)永不抑制。全量 SELECT 无界 = 刻意:suppress 语义需要
   * 全集(漏一条即双服),messages 行数以会话生命周期为界(非马拉松
   * 无界流)。
   */
  SelectAllMessageIds_(session_id) {
    const db = this.dbs_.get(session_id);
    if (db === undefined) {
      throw new Error(`SessionDb.SelectAllMessageIds_: session ${JSON.stringify(session_id)} is not open`);
    }
    return db.prepare(SELECT_ALL_MESSAGE_IDS_SQL).all().map((r) => r.message_id);
  }

  /**
   * MR③ t-c5 DB 热行回落(t-b6 的 DB 侧对称):环入口缺位(重启后无
   * structured_tap entry)时,快照热段改从 events 表读。两条 SQL 的选择
   * 与 ReadWindow_ events 槽同一公式:reached_begin=false(冷窗未及开头)
   * → seq >= main_floor 下界(main_floor 键控,§3.2.1 同式重键 —— 冷窗
   * 下方的事件行不再进热段,冷段已含或将含它们);reached_begin=true(窗
   * 含全部主线程消息)→ 无下界,头区(比最老主线程消息更老的事件行)
   * 并入热段。时间谓词 = §7.3 不可变界(time > cut = 热),与文件臂
   * hot_rows 同判;ORDER BY seq ASC = 全库单调 seq 的 chrono 序。读时
   * Open_ 已由 DbGate_ 保证。
   */
  HotEventsAfter_(session_id, cut, main_floor, reached_begin) {
    const db = this.dbs_.get(session_id);
    if (db === undefined) {
      throw new Error(`SessionDb.HotEventsAfter_: session ${JSON.stringify(session_id)} is not open`);
    }
    const rows = reached_begin
      ? db.prepare(HOT_EVENTS_AFTER_OPEN_SQL).all(cut)
      : db.prepare(HOT_EVENTS_AFTER_SQL).all(main_floor, cut);
    return rows.map((r) => JSON.parse(r.payload_json));
  }

  // --- §5.2 write routing (t-b3) ---------------------------------------------

  /** Lazily-built per-session prepared-statement set (the DDL exists from
   *  Open_; Migrate_/drain/reconcile reuse the same statements — the routing
   *  is one code path for live dual-write and replay, §6.3). */
  Statements_(session_id) {
    let stmts = this.stmts_.get(session_id);
    if (stmts === undefined) {
      const db = this.dbs_.get(session_id);
      stmts = {
        lookup_message: db.prepare(MSG_LOOKUP_SQL),
        insert_message: db.prepare(MSG_INSERT_SQL),
        append_message: db.prepare(MSG_APPEND_SQL),
        finalize_message: db.prepare(MSG_FINALIZE_SQL),
        isolated_insert_message: db.prepare(MSG_ISOLATED_INSERT_SQL),
        insert_event: db.prepare(EVENT_INSERT_SQL),
        advance_log_rows: db.prepare(META_ADVANCE_LOG_ROWS_SQL),
        bump_skipped: db.prepare(META_BUMP_SKIPPED_SQL),
      };
      this.stmts_.set(session_id, stmts);
    }
    return stmts;
  }

  /** §5.1/§5.2/§5.3 Append_: the dual-write choke point. The LIFECYCLE
   *  DISCRIMINATOR (t-b8, R2/RED-B) runs at the throat, before any routing —
   *  the four-way split that makes "restored sessions are NEVER fresh-opened"
   *  structurally impossible (the「无 DB 文件」ad-hoc shape check is replaced
   *  by the Create-stamp birth event, 修复铁律 5):
   *    (a) fresh set (RegisterFresh_, Create 打戳生育事件) ∨ zero-stock log
   *        (打戳后进程即死、从未写行 — 无可失历史) → fresh-form Open_
   *        (db_ready=1, source='fresh') → route;
   *    (b) no DB + stocked log (恢复会话) → 不开库不置 db_ready:本批入 §6.2
   *        缓冲(行号随行)+ SpawnMigrationWorker_(运行中恢复自愈 — MR②
   *        时代恢复会话唯一迁移入口,§6.1);
   *    (c) DB present + db_ready=1 → route (cross-instance re-open resumes
   *        the seq counter, ledger #10);
   *    (d) DB present + not ready (worker 单次尝试在跑 / 降级 / 崩溃回滚
   *        空表)→ buffer — never route, never fresh-open (a fresh-open beside
   *        a stocked log would produce a partial-history DB + db_ready=1,
   *        the poisoning form that would also permanently bar the §6.1 gate).
   *  DB-presence is probed BEFORE the fresh-set disjunct: a fresh-set
   *  session with an existing DB is (c)/(d) (its first Append_ already
   *  opened it) — re-running InitFresh_ on a degraded/crashed DB of a
   *  born-here session would violate the same §5.4/§6.7 stop disciplines,
   *  so "DB present + not ready → buffer" holds unconditionally.
   *
   *  t-b10 throat layers, strictly ordered: (1) the workers_ in-flight
   *  guard FIRST — a retry worker's window rows must re-buffer (§6.5 新
   *  worker 起跑后的行重新入缓冲); (2) the degraded_log_only_ early
   *  return — log-only absorption for sessions this process failed on
   *  (行已落 log;不再缓冲敞窗、不再探盘/路由,boot 对账/新 worker 全量
   *  接手); (3) the DbState_ probe arms. Both route arms ((a)/(c)) go
   *  through the ONE RouteArmedBatch_ guard face — an environmental batch
   *  failure degrades the session there (§5.4); a data failure rethrows
   *  (§5.3). `opts` is the TEST-ONLY seam carrier (fault_before_commit_,
   *  t-b10) — production callers never pass it. */
  Append_(session_id, rows, first_log_row, opts = {}) {
    if (this.disabled_) return; // ledger #20: never touches disk
    if (!Array.isArray(rows) || rows.length === 0) return;
    // --- §5.1 判定器(t-b8):咽喉前置,先于一切路由/开库面 -------------------
    if (this.workers_.has(session_id)) {
      // (d) worker 单次尝试在跑(§6.2 有界 = 单次尝试窗口;先到者跑,后到者缓冲)。
      // 次序在 degraded 之前:重试 worker 的窗口行必须重新入缓冲(DoD3)。
      return this.BufferRows_(session_id, rows, first_log_row);
    }
    if (this.degraded_log_only_.has(session_id)) {
      // §5.4/§6.7 degraded(t-b10):log-only 吸收 —— 行已落 structured.log,
      // 本实例不再触该会话 DB(不缓冲不路由不探盘),boot 对账接手。
      return;
    }
    const db_state = this.DbState_(session_id);
    if (db_state === "ready") {
      // (c) 续开(幂等 resume,ledger #10)在守卫面内(RouteArmedBatch_ 的
      // Open_ 幂等)—— 两路由臂共用同一降级 catch 面。
      return this.RouteArmedBatch_(session_id, rows, first_log_row, opts);
    }
    if (db_state === "not-ready") {
      // (d) DB 在 + not-ready(降级/崩溃回滚空表;worker 在跑的 DB-已成形半窗)
      return this.BufferRows_(session_id, rows, first_log_row);
    }
    if (this.fresh_ids_.has(session_id) || !this.LogHasStock_(session_id)) {
      // (a) fresh 形态:Create 打戳生育事件 ∨ 零存量 —— 开库归守卫面。
      return this.RouteArmedBatch_(session_id, rows, first_log_row, opts);
    }
    this.BufferRows_(session_id, rows, first_log_row); // (b) 恢复会话存量 log
    this.SpawnMigrationWorker_(session_id); // §6.1 运行中恢复自愈(MR② 唯一迁移入口)
  }

  /** §5.2/§5.3 route ONE batch of accumulator rows in a single transaction
   *  (the discriminator's route arm — the t-b3/t-b4 body unchanged).
   *  `first_log_row` is the log line number of the batch's first row
   *  (header = line 1; dual-write forwarding passes it, t-b12) — the
   *  meta.log_rows cursor advances to the batch's last line INSIDE the same
   *  transaction (§5.5: part-fail rolls back writes and cursor together, so
   *  a replayed batch never double-appends).
   *
   *  Failure discipline: a violating events row is skipped + counted (Y3,
   *  never batch-fatal); a messages-track failure rolls back the whole
   *  batch and rethrows (§5.4 degradation/absorb belongs to the caller —
   *  RouteArmedBatch_, t-b10). `opts.fault_before_commit_` is a TEST-ONLY
   *  environmental-failure seam (t-b10): invoked after the writes, right
   *  before COMMIT — a throw rolls the batch back exactly like a real
   *  SQLITE_FULL would. Production callers never pass it. */
  RouteBatch_(session_id, rows, first_log_row, opts = {}) {
    if (!this.dbs_.has(session_id)) {
      throw new Error(`SessionDb.Append_: session ${JSON.stringify(session_id)} is not open`);
    }
    const db = this.dbs_.get(session_id);
    const stmts = this.Statements_(session_id);
    let skipped = 0;
    db.exec("BEGIN");
    try {
      for (const row of rows) {
        if (this.RouteRow_(session_id, stmts, row)) skipped += 1;
      }
      if (typeof first_log_row === "number") {
        stmts.advance_log_rows.run(first_log_row + rows.length - 1);
      }
      if (skipped > 0) stmts.bump_skipped.run(skipped);
      if (typeof opts?.fault_before_commit_ === "function") opts.fault_before_commit_();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  /** The discriminator's SINGLE guarded route face (t-b10) — both route
   *  arms ((a) fresh / (c) ready) call through here, never RouteBatch_
   *  directly. Open_ is idempotent, so the unconditional open covers the
   *  (c) re-attach (cross-instance resume, ledger #10) and the (a) fresh
   *  form identically. Failure split (ONE catch, ONE classifier):
   *  SQLITE_CONSTRAINT family = data → rethrow (§5.3 整批已回滚,照抛归
   *  调用方 — the t-b8 single-transaction lock); anything else =
   *  environmental → DegradeSession_ (§5.4 warn + degraded 名单 +
   *  db_ready=0 独立小事务翻位;游标随批回滚停在最后成功事务,不带洞)
   *  and absorb — the log already holds every row (log 永远先落), a
   *  rethrow would only crash the PTY pipeline above. */
  RouteArmedBatch_(session_id, rows, first_log_row, opts) {
    try {
      this.Open_(session_id);
      return this.RouteBatch_(session_id, rows, first_log_row, opts);
    } catch (err) {
      if (this.IsDataConstraintFailure_(err)) throw err;
      this.DegradeSession_(session_id, "append batch", err);
      return;
    }
  }

  /** MR-5(§4.2.1,ND-14)盖值钟:历史重放盖行自身 time(CLI 事件钟,
   *  与 events 侧 :1949 同源);live 写钟 / 历史行缺 time 的诚实回退。 */
  RowClock_(row, historical_time) {
    return historical_time && typeof row.time === "number"
      && Number.isFinite(row.time) && row.time > 0
      ? row.time
      : Date.now();
  }

  /** §5.2 route ONE row inside an open transaction. Returns true when the
   *  row was skipped (Y3 counter). Single criterion = FoldableMessageId_
   *  (imported — K3 forbids a second copy); lookup key = the CLI 组键. */
  RouteRow_(session_id, stmts, row, historical_time = false) {
    // Mirror the fold's malformed-input guard (structured-fold.mjs :75-76,
    // :657-658): a non-object row can enter no table — skip + count.
    if (row === null || typeof row !== "object") return true;
    const group_key = FoldableMessageId_(row);
    if (group_key === null) return this.RouteEventRow_(session_id, stmts, row);
    if (row.status === "complete") {
      return this.RouteCompleteRow_(session_id, stmts, row, group_key, historical_time);
    }
    // Foldable streaming fragment — lookup by GROUP KEY (row.message_id),
    // never by row id (minted incremental ids ≠ 组键, 裁决 2).
    const content = row.content;
    const text = typeof content.text === "string" ? content.text : "";
    const thinking = typeof content.thinking === "string" ? content.thinking : "";
    const frag_truncated = row.metadata?.truncated === true ? 1 : 0;
    if (stmts.lookup_message.get(group_key) === undefined) {
      // (1) 组键查无 → INSERT.
      stmts.insert_message.run(
        this.NextSeq_(session_id), // seq = next (DB counter; the row's own seq domain is the CLI's)
        group_key,                 // message_id = CLI 组键
        this.RowId_(row),          // first_event_id = F1.id (non-empty string id, else NULL)
        row.agent_id ?? null,      // agent_id 只在 INSERT 时取行值 (§5.3)
        JSON.stringify(row),       // first_json = 行 verbatim (= its log line)
        text,
        thinking,
        frag_truncated,
        this.RowClock_(row, historical_time), // mtime = 最后写 ms epoch (§4.1) / ND-14 盖值钟
      );
      return false;
    }
    // (2) existing streaming row / (3) existing complete row receiving a
    // 迟到片段 — the same append UPDATE (读侧规则 6 壳回退拼 row.text 的
    // 底料; §5.2 第三行). frag_truncated OR 累积; agent_id 不回填.
    stmts.append_message.run(text, thinking, frag_truncated, this.RowClock_(row, historical_time), group_key);
    return false;
  }

  /** §5.2 terminal rows: 孤立三支 / 终态化 / 终态覆盖. The overwrite
   *  decision is ChooseComplete_'s (:339-347) incremental mirror, so replaying
   *  any pre-B arrival order converges on the fold's order-independent choice
   *  (Y1). The contentful predicate is pinned to 选择-contentful =
   *  IsContentfulComplete_ VERBATIM (no truncated check — a truncated carrier
   *  counts as contentful in selection); the read-side 内容-contentful
   *  composite (F1Content_'s truncated guard, §7.4) is a different predicate
   *  for a different purpose — interchanging them lets a shell overwrite a
   *  truncated carrier in the [截断载体, 壳] order and diverges from the fold
   *  (R2/Y-B). Post-B live never reaches the overwrite branch (accumulator
   *  terminated no-op keeps one terminal row per message) — it exists for
   *  pre-B legacy-log replay. */
  RouteCompleteRow_(session_id, stmts, row, group_key, historical_time = false) {
    const existing = stmts.lookup_message.get(group_key);
    if (existing === undefined) {
      // 孤立轨 (组键查无). The actual predicate is truncated !== true
      // (structured-fold.mjs :123) — contentful is NOT consulted: an orphan
      // plain shell (empty content, no marker) takes the direct-create track
      // too (R2/Y-A); a truncated carrier has no lossless F1 to synthesize →
      // rule-5 exception, verbatim into events (read side emits it as-is).
      if (row.metadata?.truncated === true) {
        return this.RouteEventRow_(session_id, stmts, row);
      }
      const row_json = JSON.stringify(row);
      const row_id = this.RowId_(row);
      stmts.isolated_insert_message.run(
        this.NextSeq_(session_id), // seq = F1 槽
        group_key,                 // message_id = CLI 组键
        row_id,                    // first_event_id = 行 id
        row.agent_id ?? null,      // agent_id 只在 INSERT 时取行值 (§5.3)
        row_json,                  // first_json = 行 verbatim (synth-F1 信封源)
        row_json,                  // complete_json = 行 verbatim (F2)
        this.NextSeq_(session_id), // complete_seq = F2 槽,与 seq 相邻
        row_id,                    // complete_event_id —— 与 first_event_id 同值
        this.UsageJson_(row),
        this.Model_(row),
        this.RowClock_(row, historical_time), // ND-14 盖值钟
      );
      return false;
    }
    if (existing.status !== "complete") {
      // 行 streaming,首条终态(载体/合成壳/截断载体)→ 终态化。
      this.FinalizeMessage_(session_id, stmts, row, group_key, historical_time);
      return false;
    }
    // 行已 complete → 终态覆盖裁决:新行 contentful → 覆盖;新行空壳且现
    // 终态亦非 contentful → 覆盖(后壳胜,F2 verbatim 等价);新行空壳且现
    // 终态 contentful → 幂等 skip(零写入,不耗槽)。
    const current_contentful = existing.complete_json !== null
      && IsContentfulComplete_(JSON.parse(existing.complete_json));
    if (!IsContentfulComplete_(row) && current_contentful) return false;
    this.FinalizeMessage_(session_id, stmts, row, group_key, historical_time); // 覆盖 = 新槽重跑终态化
    return false;
  }

  /** §5.2 终态化:complete_* 五列 + status + mtime;text/thinking/first_*
   *  恒不动(§5.3);新槽 complete_seq = next,旧槽作废(§4.3 seq 空洞合法)。 */
  FinalizeMessage_(session_id, stmts, row, group_key, historical_time = false) {
    stmts.finalize_message.run(
      this.NextSeq_(session_id), // complete_seq = 新槽
      JSON.stringify(row),       // complete_json = 行 verbatim
      this.RowId_(row),          // complete_event_id = 行 id
      this.UsageJson_(row),      // content.token_usage verbatim,无则 NULL
      this.Model_(row),          // content.model,无则 NULL
      this.RowClock_(row, historical_time), // ND-14 盖值钟
      group_key,
    );
  }

  /** 行 content.token_usage verbatim(§4.2 反规范化,裁决 3)—— 无则 NULL。 */
  UsageJson_(row) {
    const usage = row.content?.token_usage;
    return usage === undefined ? null : JSON.stringify(usage);
  }

  /** 行 content.model(§4.2 反规范化)—— 无则 NULL。 */
  Model_(row) {
    return row.content?.model ?? null;
  }

  /** (4)/(5) events track: INSERT OR IGNORE verbatim (event_id UNIQUE
   *  dedups id-bearing rows only — multi-NULL coexist). A row that cannot
   *  be bound/stored is skipped + counted, never batch-fatal (Y3: 残余
   *  约束违规行单行 skip,永不回滚整事务). */
  RouteEventRow_(session_id, stmts, row) {
    try {
      const payload_json = JSON.stringify(row);
      stmts.insert_event.run(
        this.NextSeq_(session_id),
        this.RowId_(row),
        row.agent_id ?? null,
        row.message_id ?? null,
        row.time ?? null,
        payload_json,
      );
      return false;
    } catch {
      return true;
    }
  }

  /** Non-empty string id → itself; else NULL. Mirrors the fold's seen_ids
   *  id predicate (structured-fold.mjs :77-80): absent/empty ids are "no
   *  id" — they neither dedup (events UNIQUE multi-NULL) nor anchor. */
  RowId_(row) {
    return typeof row.id === "string" && row.id.length > 0 ? row.id : null;
  }

  // --- §6.3 migration (t-b5) ---------------------------------------------------

  /** §6.3 single-transaction migration: replay structured.log through the
   *  SAME §5.2 routing (RouteRow_ — live dual-write and migration are ONE
   *  code path, equivalence by construction, 非两套代码), backfill
   *  usage/model from the journal (§6.6, read-only), then finalize meta —
   *  everything in ONE transaction. A crash before COMMIT rolls back to an
   *  empty DB (user_version=0, no tables, no meta row), so re-running is a
   *  full idempotent replay (§6.7 migration-crashed → Migrate_).
   *
   *  The §6.1 gate (storage_gen / log presence / !db_ready / kill-switch) is
   *  the CALLER's; Migrate_ is the mechanism. Returns the committed meta row,
   *  the existing meta row when already migrated (idempotent no-op), or null
   *  when there is nothing to do (log absent / kill-switch off).
   *
   *  On success the session stays open (dbs_/next_seq_/stmts_) — the §6.2
   *  drain of the session's buffer runs at THIS commit point through the
   *  same 行号过滤门 (rows ≤ log_rows absorbed as already-replayed; rows >
   *  log_rows applied; the RunMigrationWorkerOnce_ drain serves the
   *  idempotent no-op return shape — two trigger sites, ONE gate).
   *
   *  `opts.fault_before_commit_` is a TEST-ONLY crash seam (§6.3 step 4):
   *  invoked after every write, right before COMMIT — a throw rolls the whole
   *  migration back. Production callers never pass it. */
  Migrate_(session_id, opts = {}) {
    if (this.disabled_) return null; // ledger #20: never touches disk
    AssertSafeSessionId(session_id);
    if (!this.sessions_root_) {
      throw new Error("SessionDb requires ctx.config.data_dir");
    }
    if (this.dbs_.has(session_id)) {
      const meta = this.dbs_.get(session_id).prepare(META_GET_SQL).get();
      if (meta !== undefined && meta.db_ready === 1) return meta; // idempotent no-op
      throw new Error(
        `SessionDb.Migrate_: session ${JSON.stringify(session_id)} is open and not migrated — fresh/degraded states own it, not Migrate_ (§6.7)`,
      );
    }
    const dir = this.SessionDir_(session_id);
    const log_path = join(dir, "structured.log");
    let bound = 0;
    try {
      bound = statSync(log_path).size;
    } catch {
      return null; // no structured.log → nothing to migrate (§6.1 gate territory); never creates a DB
    }
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "session.db"));
    let keep_open = false; // only a committed migration leaves the handle open
    try {
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      const version = db.prepare("PRAGMA user_version").get().user_version;
      if (version !== 0 && version !== SCHEMA_VERSION) {
        throw new Error(
          `SessionDb.Migrate_: session.db user_version ${version} is newer than supported ${SCHEMA_VERSION} — refusing to migrate ${session_id}`,
        );
      }
      if (version === SCHEMA_VERSION) {
        const meta = db.prepare(META_GET_SQL).get();
        if (meta !== undefined) {
          if (meta.db_ready === 1) return meta; // already migrated — idempotent no-op (§6.3 幂等)
          throw new Error(
            `SessionDb.Migrate_: meta row present with db_ready=0 — 降级重启形态 owns Reconcile_, not Migrate_ (§6.1 二分路由)`,
          );
        }
        // version=1 without a meta row cannot arise (DDL/version/meta share
        // one transaction in both InitFresh_ and here) — defensive: continue.
      }
      this.dbs_.set(session_id, db); // attached before BEGIN: every failure path below detaches
      const replay = this.ReadLogSnapshot_(log_path, bound);
      let skipped = replay.skipped;
      db.exec("BEGIN");
      try {
        if (version === 0) {
          db.exec(DDL_SQL);
          db.exec(NOTIFICATION_INDEX_DDL);
          db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        }
        this.next_seq_.set(session_id, this.ComputeNextSeq_(db));
        const stmts = this.Statements_(session_id);
        for (const row of replay.rows) {
          // MR-5 ND-14:历史重放盖行自身钟(live 双写保持默认参 Date.now())。
          if (this.RouteRow_(session_id, stmts, row, true)) skipped += 1;
        }
        this.BackfillUsageFromJournal_(session_id, db);
        const record = this.ctx_?.session_store?.Get?.(session_id) ?? null;
        db.prepare(MIGRATE_META_SQL).run(
          record ? JSON.stringify(record) : "{}",
          Date.now(),
          replay.log_rows,
          skipped,
        );
        if (typeof opts?.fault_before_commit_ === "function") opts.fault_before_commit_();
        db.exec("COMMIT");
        keep_open = true;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      // 缺陷③(§2.3):迁移提交后立即 checkpoint——小库内容不滞留 wal
      // (6d271eaf 实证:主文件 4096B 空壳 + 全量滞 wal,WAL autocheckpoint
      // 阈值下永久滞留至 shutdown)。best-effort(§2.3.2):失败只 warn,
      // 已提交迁移态不受影响。位置钉死:内层 try/catch 闭合后(COMMIT 后
      // 再抛绝不落入 catch 的 ROLLBACK——否则已提交迁移被伪装成失败)。
      this.CheckpointAfterCommit_(session_id, db, "post-migrate", opts);
      const meta = db.prepare(META_GET_SQL).get();
      // §6.2 同门吸收(t-b9,DoD「直接 Migrate_ 路径」实例):本提交的定长
      // 快照 N 已把行号 ≤ N 的缓冲行重放恰一次 —— 陈旧缓冲(boot 直呼提交后
      // 无 worker 的形态)经同一条行号过滤门退役;行号 > N 的快照外行由门应
      // 用。drain 失败的收尾按「本实例还有没有重试者」二分(t-b10,t-b9 OQ2
      // 的释放纪律落点):
      //   worker 在跑(workers_ 有条目)→ 保留缓冲 —— worker 自身的 drain(同
      //   一门)稍后重试;此刻释放会把那次重试变 no-op → worker 假成功 →
      //   re-arm → DB 洞(行号 N+1..M 永缺)。台账 #6 不变量保持:缓冲存在
      //   ⟺ 有 drain 尝试在跑/待跑。
      //   无 worker(boot 直呼形态)→ 本实例内无重试者 —— 缓冲释放 +
      //   degraded 名单(行已全在 log 零丢失;敞窗切断),下次 boot/激活的
      //   新 worker 自 log 定长快照全量接手。已提交的迁移不撤销也不谎报。
      try {
        this.DrainBuffer_(session_id, meta.log_rows);
      } catch (err) {
        if (this.workers_.has(session_id)) {
          console.warn(
            `[session-db] post-migrate drain ${session_id} failed (worker in flight will retry): ` +
            `${err?.message ?? err}`,
          );
        } else {
          console.warn(
            `[session-db] post-migrate drain ${session_id} failed (no in-instance retry): ` +
            `${err?.message ?? err}`,
          );
          this.buffers_.delete(session_id);
          this.DegradeSession_(session_id, "post-migrate drain", err);
        }
      }
      return meta;
    } finally {
      if (!keep_open) {
        if (this.dbs_.get(session_id) === db) {
          this.dbs_.delete(session_id);
          this.next_seq_.delete(session_id);
          this.stmts_.delete(session_id);
        }
        db.close();
      }
    }
  }

  /** §6.3 step 1: fixed-length snapshot FORWARD read of structured.log.
   *  `bound` is the statSync size taken before reading — the read is clipped
   *  to it (a log that grew between stat and read contributes only bytes up
   *  to the bound), mirroring OpenBackwardLineReader_'s fixed-size-snapshot
   *  semantics (:364-368) in the forward direction. 缺陷①(§2.1.2)分块化:
   *  读面走前向定长分块行读生成器 IterateForwardLines_(逐块 readSync,完整
   *  行字节序列跨块 carry 拼装后 yield,§2.1.3)——整文件整读不复存在,单次
   *  驻留 O(chunk);bound 界内裁剪 + 短读即停语义不变。Only COMPLETE lines
   *  (terminator within the bound) are consumed; an unterminated tail line
   *  is neither consumed nor counted — its 行号 > log_rows, left for the
   *  §6.2 drain 行号过滤门. Returns {rows, skipped, log_rows} where
   *  log_rows = the file line number of the last complete consumed line
   *  (header = line 1 — the SAME line-number space Append_'s first_log_row
   *  cursor uses), and `skipped` counts malformed lines (§6.5 skip+计数).
   *  The header line counts as consumed (it occupies a line number) but is
   *  never routed; a non-header first line falls through to the data rows.
   *
   *  `skip_lines` (t-b11, §5.5 reconcile consumer; Migrate_ keeps the
   *  default 0 = full replay, zero behavior change): lines at 行号 ≤
   *  skip_lines are the committed prefix — applied exactly once already
   *  (live Append_ / Migrate_, whose same-transaction cursor advance is the
   *  proof) — so neither their rows nor their malformed-line counts are
   *  re-produced (the prefix's skips are already in on-disk skipped_rows).
   *  The pure-line-number predicate shares the §6.2 gate's semantics: time
   *  never participates. */
  ReadLogSnapshot_(log_path, bound, skip_lines = 0) {
    // 缺陷①(§2.1.2):前向定长分块读——本方法 doc 注释自 t-b5 起声称的
    // fixed-size-snapshot 语义至此为真(bound = 调用方 statSync 尺寸界:界内
    // 裁剪 + 短读即停;只消费完整行,不完整尾行不消费不计——其行号 >
    // log_rows,归 §6.2 drain 行号过滤门)。
    const rows = [];
    let skipped = 0;
    let log_rows = 0;
    for (const line_buf of IterateForwardLines_(log_path, bound, this.log_scan_chunk_bytes_, false)) {
      log_rows += 1; // 行号空间 = 已产出完整行数(header 占行号 1,同 first_log_row)
      if (log_rows === 1) {
        let header = null;
        try {
          header = JSON.parse(line_buf.toString("utf8"));
        } catch {
          header = null;
        }
        if (header !== null && typeof header === "object" && header.kind === "structured-log-header") {
          continue; // header 占行号 1、不路由;首完整行非 header 即数据行
        }
      }
      if (log_rows <= skip_lines) {
        // §5.5 已提交前缀:首次应用已恰一次入表/计数,对账重放跳过(纯行号
        // 判据,time 永不参与)。
        continue;
      }
      try {
        rows.push(JSON.parse(line_buf.toString("utf8"))); // RouteRow_ re-checks non-object rows → skip
      } catch {
        skipped += 1; // 畸形行: skip + count, migration continues (§6.5)
      }
    }
    return { rows, skipped, log_rows };
  }

  /** §6.6 journal usage/model backfill (台账 #19 — READ-ONLY red line: the
   *  journal's write paths are never touched; a byte-identical journal after
   *  migration is the contract). complete rows join journal assistant lines
   *  by time proximity + ordinal consistency: both sequences walked forward
   *  monotonically, a journal line consumed by at most one message; any miss
   *  leaves the column NULL (忠实缺省不伪造, ledger #13). Existing values
   *  are NEVER overwritten (per-column COALESCE) — MR①-generation carriers
   *  keep their own values while still participating in the ordinal walk, so
   *  later rows keep their correct journal counterparts. Agent rows are not
   *  in the join face (their transcripts live in agent-<id>.jsonl, which is
   *  never read). Runs INSIDE the migration transaction (reads its own
   *  uncommitted rows). */
  BackfillUsageFromJournal_(session_id, db) {
    const entries = this.JournalAssistantEntries_(session_id);
    if (entries.length === 0) return;
    const candidates = [];
    for (const row of db.prepare(JOIN_CANDIDATES_SQL).all()) {
      let terminal = null;
      try {
        terminal = JSON.parse(row.complete_json);
      } catch {
        terminal = null;
      }
      const t = terminal?.time;
      if (typeof t !== "number" || !Number.isFinite(t)) continue; // no usable time → cannot match → NULL
      candidates.push({ message_id: row.message_id, t });
    }
    candidates.sort((a, b) => a.t - b.t); // stable: ties keep complete_seq (chrono) order
    const backfill = db.prepare(JOIN_BACKFILL_SQL);
    let j = 0;
    for (const cand of candidates) {
      // Skip journal lines too early for this row — they can never match this
      // or any later row (times ascend); consumed, never revisited.
      while (j < entries.length && entries[j].t < cand.t - JOURNAL_JOIN_TOLERANCE_MS) j += 1;
      if (j >= entries.length) break; // journal exhausted — remaining rows stay NULL
      // 时间近邻: among the unconsumed lines within tolerance, take the one
      // nearest in time (entries ascend, so the distance falls then rises —
      // probe forward only while strictly closer). Monotonic consume keeps
      // the ordinal discipline: one journal line per message, never backward.
      let k = j;
      while (
        k + 1 < entries.length &&
        entries[k + 1].t <= cand.t + JOURNAL_JOIN_TOLERANCE_MS &&
        Math.abs(entries[k + 1].t - cand.t) < Math.abs(entries[k].t - cand.t)
      ) {
        k += 1;
      }
      if (Math.abs(entries[k].t - cand.t) <= JOURNAL_JOIN_TOLERANCE_MS) {
        j = k + 1;
        backfill.run(entries[k].usage_json, entries[k].model, cand.message_id);
      }
      // else: the nearest unconsumed journal line is beyond tolerance → NULL
      // (忠实缺省, ledger #13); it stays available for later rows.
    }
  }

  /** 台账 #19: journal path = sessionStorage.ts getTranscriptPathForSession
   *  同式 — join(CLAUDE_CONFIG_DIR ?? ~/.claude, 'projects', slug(workspace),
   *  `${sid}.jsonl`). READ-ONLY 分块行读(台账 #19 只读红线不变);
   *  absent/unreadable → [] (全部 NULL, migration照常完成); workspace
   *  absent → [] (join skipped). Agent transcripts (subagents/agent-<id>.jsonl)
   *  are a different file — never in this join face. Assistant lines without
   *  usable usage still serve as ordinal anchors (their message simply has
   *  nothing to backfill). */
  JournalAssistantEntries_(session_id) {
    const record = this.ctx_?.session_store?.Get?.(session_id) ?? null;
    const workspace =
      typeof record?.workspace === "string" && record.workspace.length > 0 ? record.workspace : null;
    if (workspace === null) return [];
    const config_dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
    const journal_path = join(
      config_dir,
      "projects",
      SanitizeProjectPath_(workspace),
      `${session_id}.jsonl`,
    );
    const entries = [];
    // 缺陷①(§2.1.4):journal 侧分块读——两套基线差异即 spec §2.1.4 差异表:
    // bound 无界(读到 EOF)、未终止尾段【参与】(split 全段语义)、空行/过滤
    // 链 skip 全部不计数(journal 无 skipped 概念,台账 #19 只读容错)。
    // 不可读(缺席/路径被占)→ 整体 [](现 catch 语义保持,全部 NULL、迁移
    // 照常完成)。
    try {
      for (const line_buf of IterateForwardLines_(journal_path, Infinity, this.log_scan_chunk_bytes_, true)) {
        const line = line_buf.toString("utf8");
        if (line === "") continue;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          continue; // malformed journal line: not a usable anchor, never fatal
        }
        if (row === null || typeof row !== "object" || row.type !== "assistant") continue;
        const t = typeof row.timestamp === "number" ? row.timestamp : Date.parse(row.timestamp);
        if (!Number.isFinite(t)) continue;
        const message = row.message;
        const has_message = message !== null && typeof message === "object";
        const usage =
          has_message && message.usage !== null && typeof message.usage === "object" ? message.usage : null;
        const model = has_message && typeof message.model === "string" ? message.model : null;
        entries.push({ t, usage_json: usage === null ? null : JSON.stringify(usage), model });
      }
    } catch {
      return []; // 缺席/不可读 → 全部失配 NULL、迁移照常完成 (台账 #19)
    }
    entries.sort((a, b) => a.t - b.t); // stable — file order preserved on ties
    return entries;
  }

  // --- §5.5 boot reconcile + §6.1 binary routing (t-b11) -----------------------

  /** §5.5 对账续放(t-b11)——两触发支共用同一机制:
   *  (a) db_ready=1 且 meta.log_rows < structured.log 实际完整行数(崩溃窗:
   *      log 永远先落,DB 批未及提交——§5.1 双写序的间隙);
   *  (b) db_ready=0 且 meta 行在场(§5.4 降级重启形态:已提交部分行 + 游标
   *      停摆)→ 修复转移,而非 Migrate_:Migrate_ 的幂等只在原子回滚空表上
   *      成立,对已提交部分行的 DB 重放会撞 message_id UNIQUE → 事务失败 →
   *      归类环境性 → 每次 boot 重试死循环(§5.4/R2-Y-D)。
   *  机制:跳过前 log_rows 行(已提交前缀,首次应用已恰一次入表——游标与
   *  行同事务推进是证明),余下逐行过同一条 §5.2 路由(RouteRow_ 复用——
   *  live 双写与重放一码路径,§6.3 等价由构造保证);游标推进至全量(单一
   *  游标写面 advance_log_rows 复用,MAX 保单调)+ db_ready=1 翻位
   *  (RECONCILE_READY_SQL)与行写同事务——半途失败 = 行+游标+翻位一并
   *  回滚,重试自同支以未动游标重放整个 suffix,零双拼。
   *  领地纪律(与 Migrate_ 对偶支互斥,双向 loud refusal 错路由必炸非静默
   *  fallback):meta 行缺席(原子回滚空表 / 无库文件)归 Migrate_ 全量
   *  重放;探针先于一切开库——Open_ 对 user_version=0 的库会 InitFresh_
   *  (存量 log 旁造 ready meta 行 = t-b8 毒害形态),无库亦绝不为对账造库。
   *  行号过滤门恰两触发位不增(t-b9 锁,无第三机制)——boot 窗缓冲的兜底
   *  吸收归既有门与 t-b13 boot worker 接线。`opts.fault_before_commit_` 是
   *  TEST-ONLY crash seam(§11.1 ③(a) 同款):行+游标+翻位写完后、COMMIT
   *  前调用,抛出即整批回滚;生产调用方永不传。
   *  Returns the committed meta row, or null when there is no structured.log
   *  (无可对账物——log 缺席是 §6.1 gate 领地,不为对账造库)。 */
  Reconcile_(session_id, opts = {}) {
    if (this.disabled_) return null; // ledger #20: never touches disk
    AssertSafeSessionId(session_id);
    if (!this.sessions_root_) {
      throw new Error("SessionDb requires ctx.config.data_dir");
    }
    const dir = this.SessionDir_(session_id);
    const log_path = join(dir, "structured.log");
    let bound = 0;
    try {
      bound = statSync(log_path).size;
    } catch {
      return null;
    }
    let meta;
    if (this.dbs_.has(session_id)) {
      meta = this.dbs_.get(session_id).prepare(META_GET_SQL).get();
    } else {
      const db_path = join(dir, "session.db");
      if (!existsSync(db_path)) {
        throw new Error(
          `SessionDb.Reconcile_: session ${JSON.stringify(session_id)} has no session.db — the migration-pending form owns Migrate_, not Reconcile_ (§6.1 二分路由)`,
        );
      }
      let probe = null;
      try {
        probe = new DatabaseSync(db_path);
        const version = probe.prepare("PRAGMA user_version").get().user_version;
        if (version > SCHEMA_VERSION) {
          throw new Error(
            `SessionDb.Reconcile_: session.db user_version ${version} is newer than supported ${SCHEMA_VERSION} — refusing to reconcile ${session_id}`,
          );
        }
        // version=0 = 原子回滚空表(meta 行不可能在场)——同样落入缺席拒绝。
        meta = version === SCHEMA_VERSION ? probe.prepare(META_GET_SQL).get() : undefined;
      } finally {
        if (probe !== null) probe.close();
      }
    }
    if (meta === undefined) {
      throw new Error(
        `SessionDb.Reconcile_: no meta row — the meta-absent form (migration-crashed atomic rollback) owns Migrate_, not Reconcile_ (§6.1 二分路由)`,
      );
    }
    this.Open_(session_id); // 幂等续开:meta 在场 ⇒ 版本门已过;seq 计数器自盘面 MAX+1 续接
    const db = this.dbs_.get(session_id);
    const replay = this.ReadLogSnapshot_(log_path, bound, meta.log_rows);
    let skipped = replay.skipped;
    db.exec("BEGIN");
    try {
      const stmts = this.Statements_(session_id);
      for (const row of replay.rows) {
        // MR-5 ND-14:对账重放盖行自身钟(live 双写保持默认参 Date.now())。
        if (this.RouteRow_(session_id, stmts, row, true)) skipped += 1;
      }
      stmts.advance_log_rows.run(replay.log_rows); // 游标推进至全量(单一写面复用,MAX 保单调)
      if (skipped > 0) stmts.bump_skipped.run(skipped);
      db.prepare(RECONCILE_READY_SQL).run(); // db_ready=1 事务性翻位(与行+游标同 COMMIT)
      if (typeof opts?.fault_before_commit_ === "function") opts.fault_before_commit_();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err; // 行+游标+翻位一并回滚 → 重试自同支(suffix 整体重放,零双拼)
    }
    // 缺陷③(§2.3):对账提交后同款 checkpoint(COMMIT 后、return 前);
    // Reconcile_ 零缓冲零 drain(t-b11 锁),checkpoint 后无后续写面。
    // best-effort(§2.3.2)同 Migrate_ 面:失败只 warn,已提交对账态不受
    // 影响;接线在 ROLLBACK 捕获域之外(COMMIT 后再抛绝不可被 catch 伪装成
    // 失败回滚)。
    this.CheckpointAfterCommit_(session_id, db, "post-reconcile", opts);
    return db.prepare(META_GET_SQL).get();
  }

  /** §5.5a 触发判据的完整行计数:bound 界内行终止符(0x0a)数——与
   *  ReadLogSnapshot_ 的 log_rows 同一「完整行」语义(UTF-8 多字节序列内
   *  0x0a 不可能出现,字节计数 ≡ 文本换行计数;header 行亦占一行号),
   *  零 JSON 解析:boot 对 db_ready=1 会话的常态路径(游标已前)只计数
   *  不解析,落后才进 Reconcile_ 的全量快照。
   *  缺陷①(§2.1.2-8)分块化:计数面走同一前向分块行读 helper 计完整行段
   *  数(每完整行段 ⟺ 界内一个 0x0a,原整读论证反向成立),体零解码调用
   *  ——整文件整读不复存在,单次驻留 O(chunk)。 */
  CountCompleteLogLines_(log_path, bound) {
    let count = 0;
    // 缺陷①(§2.1.2-8):零解码保持——走同一分块行读 helper 计完整行段数
    // (≡ 界内 0x0a 字节计数:每完整行段 ⟺ 界内一个 0x0a;UTF-8 多字节序列
    // 内 0x0a 不可能出现,字节计数 ≡ 文本换行计数,原 :1982-1986 论证反向
    // 成立);体零解码调用;header 行亦占一行号。
    for (const _line of IterateForwardLines_(log_path, bound, this.log_scan_chunk_bytes_, false)) {
      count += 1;
    }
    return count;
  }

  /** §6.1 gate + §5.5/§6.7 boot 二分路由(t-b11)——per-session 对账/迁移
   *  入口(t-b13 SpawnBootMigrations_ 的 worker 主体逐会话调用;MR② 时代
   *  测试直呼)。gate:kill-switch(ledger #20)→ storage_gen === 'structured'
   *  (IsStructuredGen_ import 复用——gen-0 会话先走既有 MaybeMigrateGen0_
   *  链转为 structured 再入本路由;只判序,不实现 gen-0 逻辑)→
   *  structured.log 存在。
   *  二分路由(§6.7 四态互斥,无未定义转移):meta 行缺席 → Migrate_ 全量
   *  重放(§6.3 幂等;更新版本由 Migrate_ 的拒开抛错 loud face 承担,§4.2
   *  永不静默重初始化);meta 在场 + db_ready≠1(降级重启)→ Reconcile_
   *  修复转移(锁死非 Migrate_);meta 在场 + db_ready=1:游标落后 →
   *  Reconcile_ 原地愈合(§5.5a);已前 → 幂等 no-op 返回现 meta(镜像
   *  Migrate_ 幂等 no-op 返回形状)。
   *  Returns the committed/current meta row, or null when the gate does not
   *  pass(kill-switch off / 非 structured / 无 structured.log / 盘不可读
   *  保守不路由——环境修复后次 boot 重试)。 */
  BootRoute_(session_id) {
    if (this.disabled_) return null; // ledger #20 kill-switch
    if (!this.sessions_root_) return null;
    AssertSafeSessionId(session_id);
    if (!IsStructuredGen_(this.ctx_, session_id)) {
      return null; // gate 序:gen-0/未打戳会话不入本路由(既有链先行)
    }
    const dir = this.SessionDir_(session_id);
    const log_path = join(dir, "structured.log");
    let bound;
    try {
      bound = statSync(log_path).size;
    } catch {
      return null; // 无 structured.log → 无可迁可对账物
    }
    let meta = null;
    if (this.dbs_.has(session_id)) {
      meta = this.dbs_.get(session_id).prepare(META_GET_SQL).get() ?? null;
    } else {
      const db_path = join(dir, "session.db");
      if (existsSync(db_path)) {
        let probe = null;
        try {
          probe = new DatabaseSync(db_path);
          if (probe.prepare("PRAGMA user_version").get().user_version === SCHEMA_VERSION) {
            meta = probe.prepare(META_GET_SQL).get() ?? null;
          }
          // version=0(原子回滚空表)→ meta 必缺席 → Migrate_ 领地;version 更新
          // → 同落 Migrate_ 由其拒开抛错承担(§4.2 永不静默重初始化)。
        } catch {
          return null; // 盘不可读:保守不路由,环境修复后次 boot 重试
        } finally {
          if (probe !== null) probe.close();
        }
      }
    }
    if (meta === null) return this.Migrate_(session_id); // meta 缺席 → 全量重放(§6.3 幂等)
    if (meta.db_ready !== 1) return this.Reconcile_(session_id); // §5.5b 修复转移(锁死非 Migrate_)
    if (meta.log_rows < this.CountCompleteLogLines_(log_path, bound)) {
      return this.Reconcile_(session_id); // §5.5a 崩溃窗:原地愈合(仍 db_ready)
    }
    return meta; // 游标已前:幂等 no-op(镜像 Migrate_ no-op 返回形状)
  }

  /** §6.4 boot 工作面判定(t-b13):盘形态 → 该会话是否需要 boot worker。
   *  探针序镜像 BootRoute_(kill-switch → storage_gen gate → structured.log
   *  在场 → 盘形态 → meta → db_ready → 游标),判据 = 「非 BootRoute_ 的
   *  幂等 no-op 形态」:无库有 log(migration-pending)/ meta 缺席(原子回滚
   *  空表或新版库)/ db_ready≠1(降级重启)/ 游标落后完整行数(§5.5a 崩溃
   *  窗——live Append_ 的 (c) 直连永不回填游标洞,boot 是该臂的生产入口,
   *  §6.4 全形态)四领地皆 spawn;游标已前的幂等形态与 gen-0/未打戳会话
   *  gate 出零 spawn。盘不可读保守不 spawn(环境修复后次 boot 重试)。
   *  只读探针——永不写盘、永不开驻留句柄(probe 用后即 close)。 */
  BootWorkPending_(session_id) {
    if (this.disabled_) return false; // ledger #20
    if (!this.sessions_root_) return false;
    if (!IsStructuredGen_(this.ctx_, session_id)) {
      return false; // gate 序:gen-0/未打戳会话不入(既有 MaybeMigrateGen0_ 链先行)
    }
    const dir = this.SessionDir_(session_id);
    const log_path = join(dir, "structured.log");
    let bound;
    try {
      bound = statSync(log_path).size;
    } catch {
      return false; // 无 structured.log → 无可迁可对账物
    }
    const db_path = join(dir, "session.db");
    if (!existsSync(db_path)) return true; // 无库 + 存量 log → migration-pending 领地
    let meta = null;
    if (this.dbs_.has(session_id)) {
      meta = this.dbs_.get(session_id).prepare(META_GET_SQL).get() ?? null;
    } else {
      let probe = null;
      try {
        probe = new DatabaseSync(db_path);
        if (probe.prepare("PRAGMA user_version").get().user_version === SCHEMA_VERSION) {
          meta = probe.prepare(META_GET_SQL).get() ?? null;
        }
        // version 更新(未来库)→ meta 留 null → 工作面 spawn,拒迁由 worker
        // 主体的 Migrate_ loud refusal 承担(§4.2 永不静默重初始化)。
      } catch {
        return false; // 盘不可读:保守不 spawn,环境修复后次 boot 重试
      } finally {
        if (probe !== null) probe.close();
      }
    }
    if (meta === null) return true; // meta 缺席 → Migrate_ 全量重放领地
    if (meta.db_ready !== 1) return true; // 降级重启 → Reconcile_ 修复转移领地
    return meta.log_rows < this.CountCompleteLogLines_(log_path, bound); // 崩溃窗 → 原地愈合领地
  }

  /** §6.4 boot worker 单次尝试(t-b13,台账 #6):主体走 BootRoute_ 二分
   *  路由——运行中 worker(RunMigrationWorkerOnce_)直呼 Migrate_,boot 面
   *  对的强制集含降级重启/崩溃窗形态,直呼 Migrate_ 会撞领地互斥 loud
   *  refusal,故路由面必须是二分路由本身。成功 = re-arm(路由全程无失败
   *  面走完);失败 = t-b10 四面端口(warn 吸收 + 缓冲释放 + DegradeSession_
   *  降级收口;boot 窗行已全在 log,释放零丢失);finally 释放单飞守卫。
   *  零 DrainBuffer_ 直呼——boot 窗缓冲由 Migrate_ 提交点的既有行号过滤门
   *  吸收(恰两触发位不增,t-b9 锁);幂等 no-op 形态已被 BootWorkPending_
   *  gate 出,微任务序保证 gate 形态与主体形态一致。主体全同步,零 timer。 */
  RunBootMigrationOnce_(session_id) {
    try {
      this.BootRoute_(session_id);
      this.degraded_log_only_.delete(session_id); // re-arm:路由全程无失败面走完
    } catch (err) {
      console.warn(`[session-db] boot migration worker ${session_id} failed: ${err?.message ?? err}`);
      this.buffers_.delete(session_id); // 台账 #6 释放纪律(boot 窗行已全在 log)
      this.DegradeSession_(session_id, "boot migration worker", err);
    } finally {
      this.workers_.delete(session_id);
    }
  }

  /** 缺陷③(§2.3.1,issue #6 fix spec):迁移/对账 COMMIT 后的 best-effort
   *  `wal_checkpoint(TRUNCATE)`——port CheckpointAndClose_(:2134)的 pragma
   *  语句本身,不取其 close/清表语义(会话保持开库,dbs_/next_seq_/stmts_/
   *  keep_open 簿记零改动)。位置钉死:两处 COMMIT 后立即(Migrate_ 提交后
   *  drain 簿记前 / Reconcile_ return 前)。失败只 warn 不让已提交迁移失败
   *  (迁移 COMMIT 已是成功态,checkpoint 是盘面优化非正确性前提,§2.3.2:
   *  不进 DegradeSession_、不阻 drain/degrade/re-arm)。`opts.fault_at_
   *  checkpoint_` 是 TEST-ONLY 注入 seam(fault_before_commit_ 先例):在
   *  checkpoint 区内抛出 = 模拟 checkpoint 失败;生产调用方永不传。 */
  CheckpointAfterCommit_(session_id, db, context, opts = {}) {
    try {
      if (typeof opts?.fault_at_checkpoint_ === "function") opts.fault_at_checkpoint_();
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch (err) {
      console.warn(
        `[session-db] ${context} checkpoint ${session_id} failed (migration already committed — ` +
        `db stays at its committed state; content may stay in wal until the shutdown checkpoint): ` +
        `${err?.message ?? err}`,
      );
    }
  }

  /** §7.7 shutdown WAL checkpoint + close sweep (t-b13): per open session
   *  `wal_checkpoint(TRUNCATE)` + close, then clear the instance tables —
   *  the on-disk twin stays at its last committed transaction and the -wal
   *  file leaves no residue. Best-effort per session (a failed checkpoint or
   *  close only warns; the sweep continues) — the exit path never throws. */
  CheckpointAndClose_() {
    for (const [session_id, db] of this.dbs_) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch (err) {
        console.warn(`[session-db] checkpoint ${session_id} failed: ${err?.message ?? err}`);
      }
      try {
        db.close();
      } catch (err) {
        console.warn(`[session-db] close ${session_id} failed: ${err?.message ?? err}`);
      }
    }
    this.dbs_.clear();
    this.next_seq_.clear();
    this.stmts_.clear();
  }
}

/** §6.4 boot 强制集 sweep(t-b13,台账 #6/#20):index.mjs 在 respawn 环后
 *  逐 was-active 会话判定工作面(BootWorkPending_)并派微任务 worker(走
 *  BootRoute_ 二分路由)。会话间并行、单会话串行(在跑 worker 让位——单飞
 *  入口判在一切探针之前);kill-switch(ledger #20)整体早退,boot sweep
 *  永不触盘;永不被调用方 await(§6.4 异步不阻塞启动链——log 行全量在盘,
 *  每一形态都可由次 boot / 濒活重派生)。Returns the spawned worker
 *  promises (the deterministic await point for tests; empty when nothing
 *  spawned). */
export function SpawnBootMigrations_(ctx, was_active_ids) {
  const sdb = ctx?.session_db ?? null;
  if (sdb === null || sdb.disabled_) return []; // ledger #20:boot sweep 永不触盘
  const spawned = [];
  for (const session_id of Array.isArray(was_active_ids) ? was_active_ids : []) {
    if (sdb.workers_.has(session_id)) continue; // 单飞入口判:在跑 worker 让位(后到者不双跑)
    if (!sdb.BootWorkPending_(session_id)) continue; // gate + 非 no-op 形态(幂等会话零 spawn)
    const worker = Promise.resolve().then(() => sdb.RunBootMigrationOnce_(session_id));
    sdb.workers_.set(session_id, worker);
    spawned.push(worker);
  }
  if (spawned.length > 0) {
    console.log(`[session-db] boot sweep: queued ${spawned.length} session(s) for migration/reconcile`);
  }
  return spawned;
}
