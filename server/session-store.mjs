// sessionDae/server/session-store.mjs
//
// 会话持久化存储：sessions.json 的原子读写与 schema 迁移（当前 v5）、默认特性、Token 账本/会话 DB/附件注册表钩子，以及删除时同步清理 per-session 存储。

import { randomUUID } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, renameSync,
  openSync, writeSync, fsyncSync, closeSync, unlinkSync,
} from "node:fs";
import { open as fsPromisesOpen, rename as fsPromisesRename, unlink as fsPromisesUnlink } from "node:fs/promises";
import { join } from "node:path";
import { IsSafeSessionId, AssertSafeSessionId } from "./services/session-id.mjs";
import { TOKEN_LEDGER_FIELDS } from "./services/token-ledger.mjs";
import { ClearRegistry } from "./services/attachment-registry.mjs";
import {
  CleanupStaleTmpDebris_,
  MarkTmpInFlight_,
  UnmarkTmpInFlight_,
} from "./services/tmp-debris-cleanup.mjs";

const DEFAULT_FEATURES = {
  bypass_permissions: true,
  model: "",
  thinking: "enabled",
  effort: "high",
  provider: "",
};

const SESSIONS_FILE = "sessions.json";

// On-disk schema version. Bumped when the persisted shape changes so that
// NormalizeLoadedSession_ can backfill older records without data loss.
//   v2 → v3 (2026-06-18): added `cli_backend_id` per-session field. Older
//   records get backfilled to "sessionDae" since every session that predates
//   multi-backend support was a sessionDae session.
//   v3 → v4 (2026-06-25): added `feedback` boolean per-session field
//   (issue #329). Older records get backfilled to false — a non-feedback
//   session. The field is a pure UI hint (FeatureBar button + badge) and
//   does not affect PTY lifecycle, so a wrong default cannot strand a
//   session.
//   v4 → v5 (2026-11-08): added dispatch-orchestration fields (spec
//   2026-11-07-session-dispatch-orchestration §4.1): `parent_session_id`
//   (string|null — dispatcher session id; null = not a dispatched child),
//   `dispatch_meta` (object|null — auq deadline / last event bookkeeping),
//   `dispatch_token` (string|null — loopback auth token for the session's
//   CLI; NEVER exposed through Get/List exits, strip in CopySession_).
//   All three backfill null for pre-v5 records — zero behavior change.
const SCHEMA_VERSION = 5;
// Default backend id used when a session record predates cli_backend_id.
const DEFAULT_CLI_BACKEND_ID = "sessionDae";
// Only these backend ids exist; anything else (missing, corrupt, or written
// under a retired backend name) coerces to the default so the resume path,
// parser, and feature handling always see a known value.
const KNOWN_CLI_BACKEND_IDS = new Set([DEFAULT_CLI_BACKEND_ID, "pi"]);
function NormalizeCliBackendId_(raw) {
  return typeof raw === "string" && KNOWN_CLI_BACKEND_IDS.has(raw) ? raw : DEFAULT_CLI_BACKEND_ID;
}

export class SessionStore {
  /**
   * @param {string} data_dir — directory for sessions.json (e.g. ~/.sessionDae)
   * @param {{legacy_data_dirs?: string[]}} opts
   */
  constructor(data_dir, opts = {}) {
    const legacy_data_dirs = Array.isArray(opts.legacy_data_dirs) ? opts.legacy_data_dirs : [];

    this.data_dir_ = data_dir;
    this.file_path_ = join(data_dir, SESSIONS_FILE);
    this.legacy_file_paths_ = legacy_data_dirs.map((dir) => join(dir, SESSIONS_FILE));
    this.sessions_ = new Map();
    /** @type {Set<string>} Canonical IDs explicitly deleted — never re-import from history scanner. */
    this.deleted_ids_ = new Set();
    /** @type {Set<string>} Legacy tombstones used only to filter read-only overlays/imports. */
    this.legacy_deleted_ids_ = new Set();
    /** @type {Set<string>} Session IDs loaded from legacy overlay roots. */
    this.legacy_session_ids_ = new Set();
    /** @type {ReturnType<typeof setTimeout> | null} debounce timer for Save_ */
    this.save_timer_ = null;
    /**
     * @type {number} Monotonically increasing write generation counter. Each
     * write (async WriteNow_ or sync WriteNowSync_) increments it at entry and
     * captures its own generation. WriteNow_ re-checks before its rename — if
     * the gen has advanced, another write began after this one's snapshot, so
     * this stale async write abandons its rename to let the newer (sync
     * tombstone or otherwise) write win. Closes the write-write race where a
     * deleted session's tombstone was clobbered by an in-flight async save.
     */
    this.write_gen_ = 0;
    /**
     * @type {Map<string, string>} workspace_uuid → live session_id index. Lets
     * HandleSessionRestore dedup repeated history-scanner imports and lets
     * HandleSessionSwitch resolve a tombstoned client-held ID to its successor.
     * Updated ONLY on Create/Update-with-uuid/Delete/Load_ (resolves B-7) so
     * the high-frequency PTY-data Update path stays index-free.
     */
    this.source_uuid_index_ = new Map();
    /**
     * @type {?object} SessionStorage handle injected by index.mjs after both
     * stores are constructed (resolves §4.6 circular-dep concern via setter).
     * When null (tests, fixtures), Delete skips the storage cleanup.
     */
    this.storage_ = null;
    /**
     * @type {?object} Resolved CLI capabilities + config injected via
     * SetUiCaps (index.mjs startup, before any Create — spec §5.1 Y2 eager
     * probe). Null in tests/fixtures → Create skips the ui_generation marker.
     */
    this.cli_caps_ = null;
    this.config_ = null;
    /**
     * @type {?object} pi 后端能力(pi bubble arm spec 2026-10-05 §7.2),
     * SetPiCaps 注入(SetUiCaps setter 先例镜像)。Null in tests/fixtures
     * → pi Create 不盖戳(legacy pi → 诚实卡)。
     */
    this.pi_caps_ = null;
    /**
     * @type {?object} SessionDb handle injected via SetSessionDb (t-b7, spec
     * §5.1 lifecycle discriminator). Create's storage_gen stamp notifies
     * RegisterFresh_ at the same birth event — the only path that ever
     * notifies. Null in tests / pre-wiring startup → Create skips the notify.
     */
    this.session_db_ = null;
    /**
     * @type {?TokenLedger} token 段账 ledger(MR-3 spec §3.3,issue #5),
     * SetTokenLedger 注入(SetSessionDb 先例镜像)。Null in tests/fixtures
     * → Update 拦截直通原 merge 行为。
     */
    this.token_ledger_ = null;
    this.Load_();
    // Startup tmp-debris sweep (issue #89): clean sessions.json.tmp.* left by
    // a crashed/killed prior process. Runs after Load_ so a crash-corrupt
    // backup rename has already happened and the authoritative file state is
    // settled. Only dead-pid shapes are removed; in-flight and live-pid tmps
    // are skipped. Best-effort, never throws.
    CleanupStaleTmpDebris_(this.file_path_, { log_label: "[session-store]" });
  }

  /**
   * Inject the SessionStorage handle. Called once from index.mjs after both
   * stores are constructed. See spec §4.6.
   */
  SetStorage(storage) {
    this.storage_ = storage;
  }

  /**
   * Inject the resolved CLI capabilities + config (bubble_render flag).
   * Called once from index.mjs startup, before any Create can happen (spec
   * §5.1 Y2: eager probe in the startup chain, cached here so the
   * synchronous Create path reads it without awaiting). Follows the
   * SetStorage setter precedent.
   */
  SetUiCaps(caps, config) {
    this.cli_caps_ = caps;
    this.config_ = config;
  }

  /** pi 后端能力注入(spec 2026-10-05 §7.2)—— SetUiCaps setter 先例镜像。
   *  Create 盖戳单点按后端读取:sessionDae 看 cli_caps_,pi 看 pi_caps_(S7:
   *  四条 Create 路径含 pi 历史恢复路径,全部流经此单点,零改)。 */
  SetPiCaps(caps, config) {
    this.pi_caps_ = caps;
    this.config_ = config;
  }

  /**
   * Inject the SessionDb handle (spec §5.1 lifecycle discriminator, R2/RED-B;
   * mirrors the SetStorage setter precedent). Create's storage_gen stamp
   * block notifies db.RegisterFresh_(id) at the same birth event —
   * Create-only: load/Update/Import never notify, so fresh-open authority
   * belongs exclusively to sessions born in THIS process.
   */
  SetSessionDb(db) {
    this.session_db_ = db;
  }

  /** MR-3(spec §3.3,issue #5)注入 token 段账 ledger —— SetSessionDb
   *  setter 先例镜像。Update 五字段 patch 经 ledger.Observe 段账合成
   *  (§3.1)后以展示值替换再走原 merge;无注入 = 原行为零变化。 */
  SetTokenLedger(ledger) {
    this.token_ledger_ = ledger;
  }

  /** Read-only bubble-capability probe — the SAME source the two Create stamp
   *  conditions read (cli_caps_?.bubble === true). gen0 migration's gate uses
   *  this so "would Create stamp today?" and "may this old session migrate?"
   *  can never drift apart. pi 记录走 pi_caps_,不读本值。 */
  IsBubbleCapable() {
    return this.cli_caps_?.bubble === true;
  }

  /** Create a new session and persist. */
  Create({ id: id_param = null, name, workspace, features = {}, source_workspace_uuid = null,
           name_source = "user", last_renamed_at_count = 0, created_at = null,
           cli_backend_id = DEFAULT_CLI_BACKEND_ID,
           feedback = false }) {
    let id;
    if (id_param) {
      // Explicit id path (pi restore + external-session import, spec
      // 2026-11-11 §4.7). Defense layer MUST run before sessions_.set — the
      // import path passes a source transcript UUID here to keep --resume
      // anchored to the original conversation.
      AssertSafeSessionId(id_param, "explicit Create id");                       // R1 shape
      if (this.sessions_.has(id_param)
          || this.deleted_ids_.has(id_param)
          || this.legacy_deleted_ids_.has(id_param)) {                           // R2 collision + tombstone
        throw new Error(`Create: id already exists or is tombstoned: ${id_param}`);
      }
      id = id_param;
    } else {
      id = randomUUID();
    }
    const now = Date.now();
    // Historical imports know the transcript's real creation time before
    // Create. Normal creates leave it null and use the wall clock.
    const initial_created_at = Number.isFinite(created_at) ? created_at : now;
    // I-2: name_source="default" is only valid for auto-generated names that
    // match the session-<timestamp> shape. Anything else (user input, AI
    // rename, history-imported name) should not be flagged as "default" — the
    // AI auto-renamer only acts on default-named sessions, so a wrong tag here
    // would cause real user names to get clobbered.
    let resolved_name_source = name_source;
    if (resolved_name_source === "default" && !/^session-\d{10,}$/.test(name || "")) {
      console.warn(`[session-store] Create: name_source="default" but name "${name}" fails session-<ts> regex; downgrading to "user"`);
      resolved_name_source = "user";
    }
    const session = {
      id,
      name: name || "untitled",
      workspace: workspace || process.cwd(),
      status: "idle",
      pid: null,
      created_at: initial_created_at,
      last_active_at: now,
      cost_usd: 0,
      context_tokens: 0,
      context_limit: 200000,
      exit_code: null,
      agents: 0,
      bg: 0,  // background task count (from CLI OSC 9998 / state file); 0 until CLI reports
      features: { ...DEFAULT_FEATURES, ...features },
      source_workspace_uuid: source_workspace_uuid || null,
      name_source: resolved_name_source,
      last_renamed_at_count,
      // cli_backend_id: which CLI this session drives. Defaults to sessionDae
      // so every pre-multi-backend caller keeps its current behavior.
      cli_backend_id: NormalizeCliBackendId_(cli_backend_id),
      // feedback (issue #329, scoped down in #327): the 💬 对话 UI button
      // that triggered this path was removed from Sidebar, but the field is
      // intentionally retained for backward compatibility — old session
      // records still carry it, and the WS handler still accepts it in
      // session-create messages. It's a pure UI hint with no effect on PTY
      // lifecycle or persistence. Safe to remove in a future format bump.
      feedback: feedback === true,
      // v5 dispatch-orchestration fields (spec 2026-11-07 §4.1): defaults
      // for every Create path. parent_session_id is stamped post-spawn by
      // dispatch-registry (child sessions only); dispatch_token is minted
      // by the spawn pipeline (session-spawn.mjs) for the session's own
      // CLI auth — never here (Create stays zero-knowledge about dispatch).
      // Side chats share a workspace only. Dispatch must never cascade a stop.
      // A missing field on the wire identifies a legacy node.
      side_parent_id: null,
      parent_session_id: null,
      dispatch_meta: null,
      dispatch_token: null,
      // 2026-11-09 waiting-for-answer indicator (design A): the open native
      // dialog for THIS session, `{ request_id, kind, opened_at } | null`.
      // Maintained by the structured tap on tui_dialog open/close and
      // shipped verbatim in every session row (session-list / status extras)
      // — the sidebar's cross-session truth, independent of pane interests.
      // Transient by nature: NormalizeLoadedSession_ nulls it on load
      // (a dialog cannot survive a server restart).
      pending_dialog: null,
    };
    // ui_generation marker (spec §5.1 / D2, additive): sessionDae/pi 各看各的
    // caps(S7 pi 历史恢复路径同样盖戳 → 空气泡占位而非诚实卡,§11 备案)——
    // backend-matched sessions created while a bubble-capable CLI build is
    // detected AND bubble_render is not disabled carry "bubble". The decision
    // lives in this single point — all four Create call paths (session-spawn /
    // WS restore / pi restore / team-spawner) flow through here unchanged.
    // Records persisted before this field read back without it and are
    // never backfilled (D1: old sessions stay on the compat arm). No schema
    // version bump — the downgrade canary covers unknown-field round-trip.
    const caps = session.cli_backend_id === "pi" ? this.pi_caps_ : this.cli_caps_;
    if (caps?.bubble === true && this.config_?.bubble_render !== false) {
      session.ui_generation = "bubble";
    }
    // storage_gen stamp (2026-09-17 spec §5.1 / H1, additive — mirrors the
    // ui_generation precedent above): sessionDae/pi 各看各的 caps(S7 pi 历史
    // 恢复路径同样盖戳 → 空气泡占位而非诚实卡,§11 备案)—— a bubble
    // session created with BOTH render switches on persists to structured.log
    // only. Absent means absent (never false) — every check is truthy-based.
    // Immutable for the session lifetime; flips only affect NEW sessions.
    if (caps?.bubble === true && this.config_?.bubble_render !== false
        && this.config_?.structured_render !== false) {
      session.storage_gen = "structured";
      // Fresh-birth notification (spec §5.1 lifecycle discriminator,
      // R2/RED-B): the stamp IS the birth event — the same point registers
      // the session in SessionDb's fresh set, the gate that lets only
      // THIS-process Creates fresh-open a DB (restored sessions can never
      // enter it: load/Update/Import have no notify). A notify failure
      // degrades the DB side to the restored-session path — it must never
      // block Create, the record is already good.
      try {
        this.session_db_?.RegisterFresh_(id);
      } catch (e) {
        console.warn(`[session-store] RegisterFresh_ ${id} failed: ${e.message}`);
      }
    }
    this.sessions_.set(id, session);
    this.legacy_session_ids_.delete(id);
    if (source_workspace_uuid) {
      this.source_uuid_index_.set(source_workspace_uuid, id);
    }
    this.Save_();
    return { ...session };
  }

  /** Get session by ID (returns copy or null). */
  Get(id) {
    const s = this.sessions_.get(id);
    if (!s) return null;
    return this.CopySession_(s);
  }

  // The original side-session prompt is durable retry state. It is consumed
  // only by the authenticated create-retry path and must never be sent in a
  // session snapshot to other browser clients.
  GetSideFirstInput_(id) {
    const s = this.sessions_.get(id);
    return typeof s?.side_first_input === "string" ? s.side_first_input : null;
  }

  /** §8.3 path whitelist: is `p` already used by some live session?
   *  Used by NormalizeSourceWorkspace_ to reject arbitrary paths from the
   *  client (defense against side-channel filesystem probing). */
  IsKnownWorkspace(p) {
    if (!p || typeof p !== "string") return false;
    for (const s of this.sessions_.values()) {
      if (s.workspace === p) return true;
    }
    return false;
  }

  /**
   * Dispatch-orchestration auth read (spec 2026-11-07 §4.2): the RAW
   * dispatch_token of a row — bypassing the CopySession_ exit strip. For
   * spawn-env injection + loopback auth ONLY (never serialize out).
   * Returns null when the session or token is absent.
   */
  GetDispatchToken_(id) {
    const s = this.sessions_.get(id);
    return (s && typeof s.dispatch_token === "string") ? s.dispatch_token : null;
  }

  /** List all sessions (returns copies). */
  List() {
    return Array.from(this.sessions_.values()).map((s) => this.CopySession_(s));
  }

  /** Update fields on an existing session. */
  Update(id, fields) {
    const session = this.sessions_.get(id);
    if (!session) return null;
    this.legacy_session_ids_.delete(id);
    // B-7: only touch the source-uuid index when the patch actually sets that
    // field. The hot-path Update calls (cost, tokens, last_active_at, status)
    // never carry source_workspace_uuid so they bypass index work entirely.
    const had_old_uuid = session.source_workspace_uuid;
    const setting_uuid = Object.prototype.hasOwnProperty.call(fields, "source_workspace_uuid");
    // MR-3(spec §3.3,issue #5)五字段族落账拦截:patch 值经 ledger.Observe
    // 段账合成(§3.1)后以展示值替换再走原 merge;无 ledger 注入 / patch
    // 不含五字段族 = 原行为零变化。lazy FirstTouch:record 就在手边,
    // boot auto-respawn 早于历史导入的任意时序安全(C18)。
    if (this.token_ledger_
        && TOKEN_LEDGER_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(fields, k))) {
      if (!this.token_ledger_.HasSession_(id)) this.token_ledger_.FirstTouch(id, session);
      for (const key of TOKEN_LEDGER_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
        const value = fields[key];
        if (typeof value !== "number" || !Number.isFinite(value)) continue; // 非 finite 原样放行(现行为)
        fields[key] = this.token_ledger_.Observe(id, key, value);
      }
    }
    // 挂起徽标终态不变量(design spec §6.4 gate 1):status → stopped 且 patch 未
    // 显式给 pending_schedules 时自动清空 —— 会话停/挂起 = 挂起主张失效(session
    // 任务随进程死;durable 任务由 owner 活进程投影)。状态机收口在这里,死亡路径
    // 不再按调用点枚举:任何漏带 [] 的终态 Update(如 LazyRespawn 的 Spawn 抛错
    // catch,Kill 是静默拆除不触发 HandlePtyExit)一并关掉。suspended 与 stopped
    // 同一语义(idle-suspend spec §4 D3)。显式给键的调用方(scanner / boot reset /
    // stop / exit 路径已带 [] 或真值)不受影响。守卫在 merge 前,落盘链路也带清理。
    if ((fields.status === "stopped" || fields.status === "suspended")
        && !Object.prototype.hasOwnProperty.call(fields, "pending_schedules")) {
      fields = { ...fields, pending_schedules: [] };
    }
    // Waiting-for-answer indicator (2026-11-09 design A): a stopped/suspended
    // session cannot be waiting on a dialog — the PTY is gone (or frozen), so
    // no answer can reach it. Same single-point state-machine closure as the
    // pending_schedules invariant above: every death path that forgets to
    // null the field is covered, and explicit callers (tap close) still win.
    if ((fields.status === "stopped" || fields.status === "suspended")
        && !Object.prototype.hasOwnProperty.call(fields, "pending_dialog")) {
      fields = { ...fields, pending_dialog: null };
    }
    // stopped_at 单点盖戳:status 迁移到 stopped/suspended(prev !== next)时
    // 记录停止时间。覆盖所有停止路径(session-handlers/pty-lifecycle/session-utils/
    // index 启动清扫)。stopped_at 不可变 —— 后续 switch/rename/title 等非状态
    // Update 不碰它,Sidebar history 段按 stoppedAt 排序点击后不再跳。显式传了
    // stopped_at 的调用方(history-scanner Import)不被覆盖。
    const prev_status = session.status;
    const next_status = fields.status;
    if ((next_status === "stopped" || next_status === "suspended")
        && prev_status !== next_status
        && !Object.prototype.hasOwnProperty.call(fields, "stopped_at")) {
      fields.stopped_at = Date.now();
    }
    for (const [key, value] of Object.entries(fields)) {
      if (key === "id") continue;
      // created_at is the stable Active-list sort key. Import/backfill may
      // establish it once; later updates must never rewrite it.
      if (key === "created_at" && Number.isFinite(session.created_at)) continue;
      if (key === "features" && typeof value === "object") {
        Object.assign(session.features, value);
      } else {
        session[key] = value;
      }
    }
    if (setting_uuid) {
      // Index sync — remove any prior mapping for the old value only if this
      // session still owns it, then install the new mapping if non-null.
      if (had_old_uuid && this.source_uuid_index_.get(had_old_uuid) === id) {
        this.source_uuid_index_.delete(had_old_uuid);
      }
      const new_uuid = session.source_workspace_uuid;
      const owner = new_uuid ? this.source_uuid_index_.get(new_uuid) : null;
      if (new_uuid && (!owner || owner === id)) this.source_uuid_index_.set(new_uuid, id);
    }
    // last_active_at 单点盖戳（镜像 stopped_at 的显式优先纪律，spec
    // 2026-11-11 §4.7）：导入路径需要保留源 transcript 的 mtime，否则历史
    // 会话会全部显示为「刚刚活跃」。既有调用方都不传该字段 → 行为不变。
    if (!Object.prototype.hasOwnProperty.call(fields, "last_active_at")) {
      session.last_active_at = Date.now();
    }
    this.Save_();
    return this.CopySession_(session);
  }

  /**
   * Import rollback entry (spec 2026-11-11 §4.7). Drops a half-imported record
   * WITHOUT tombstoning it — unlike Delete, a failed import must stay
   * retryable. Storage cleanup is the caller's job (the import service removes
   * the structured-log directory first); this method only touches the record,
   * the source-uuid index, and the persistence file.
   */
  RemoveImported_(id) {
    const session = this.sessions_.get(id);
    if (!session) return false;
    this.sessions_.delete(id);
    this.legacy_session_ids_.delete(id);
    if (session.source_workspace_uuid
        && this.source_uuid_index_.get(session.source_workspace_uuid) === id) {
      this.source_uuid_index_.delete(session.source_workspace_uuid);
    }
    // Synchronous flush: a rollback must not leave a half-imported record to
    // be resurrected by a crash before the 500ms debounce fires.
    this.Flush();
    return true;
  }
   /** MR-3(spec §3.3/§3.5,issue #5)DB 对账专用直写通道 —— 绕过 Observe
   *  (§3.1/§3.5),lazy FirstTouch 后 max 合成,立即 merge 进 record 并
   *  同步落盘(Flush = 既有同步 Save 入口;§3.3「立即…防 500ms 防抖窗」
   *  只有同步写满足)。合成值 ≥ 当前 record 值(ledger.display 单调钳位
   *  + max 合成),单调安全。
   *
   *  spec 2026-11-18 §4.5:ReconcileTokenTotals_ 每次快照都会调本通道,
   *  合成值无变化时跳过 Flush —— 否则每次会话切换/停止都要全量重写
   *  1.8MB sessions.json(含 fsync),成为快照热路径上的同步 I/O 停顿源。
   *  值真变化时同步落盘契约不变。 */
  WriteTokenDisplay_(id, values) {
    const session = this.sessions_.get(id);
    if (!session || !this.token_ledger_) return null;
    if (!this.token_ledger_.HasSession_(id)) this.token_ledger_.FirstTouch(id, session);
    const synthesized = this.token_ledger_.WriteTokenDisplay_(id, values);
    let changed = false;
    for (const key of TOKEN_LEDGER_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(synthesized, key)) continue;
      if (session[key] !== synthesized[key]) changed = true;
      session[key] = synthesized[key];
    }
    session.last_active_at = Date.now();
    if (changed) this.Flush();
    return this.CopySession_(session);
  }

  /** Import a pre-built session object (for history scanner). Skips duplicates and deleted. */
  Import(session) {
    if (this.sessions_.has(session.id)) return;
    if (this.deleted_ids_.has(session.id) || this.legacy_deleted_ids_.has(session.id)) return;
    const stored = {
      ...session,
      features: { ...DEFAULT_FEATURES, ...session.features },
      source_workspace_uuid: session.source_workspace_uuid || null,
      // History-scanner imports and any other pre-multi-backend records are
      // sessionDae sessions. Unknown or retired backend ids coerce to the
      // default so callers always see a known backend.
      cli_backend_id: NormalizeCliBackendId_(session.cli_backend_id),
    };
    this.sessions_.set(session.id, stored);
    // MR-3(spec §3.3,issue #5)boot 历史导入 FirstTouch(幂等优化接线;
    // 正确性由 Update 拦截 lazy-init 兜底)。
    this.token_ledger_?.FirstTouch(session.id, stored);
    this.legacy_session_ids_.delete(session.id);
    if (stored.source_workspace_uuid) {
      this.source_uuid_index_.set(stored.source_workspace_uuid, session.id);
    }
    this.Save_();
  }

  /**
   * Sync removal that also tears down per-session storage. The single source
   * of truth for "the user wants this session gone." Storage cleanup runs
   * before the in-memory record drops so I1 (storage lifetime = record
   * lifetime) holds even if a caller crashes mid-Delete. Throws if storage
   * deletion fails — caller decides whether to retry; the record stays so
   * the next Delete attempt is still meaningful. 附件注册表缓存
   * (ClearRegistry)只在成功路径执行:storage 删除失败时方法抛错、记录
   * 与缓存一并保留(manifest 仍在盘上,展开结果仍为真);下一次重试
   * 成功时缓存一并逐出。
   *
   * See spec §4.6.
   */
  Delete(id) {
    // 1. Drop canonical storage (if storage handle is wired). The storage handle
    //    points at the canonical root, so legacy-overlay source bytes remain
    //    recoverable even for legacy-only records.
    if (this.storage_ && typeof this.storage_.DeleteSession === "function") {
      this.storage_.DeleteSession(id);
    }
    // 2. Drop the in-memory record + index, tombstone the id.
    //    t-8 (attachment spec §4.3 delete hook, systemic single point): every
    //    Delete caller — WS HandleSessionDelete (which also pre-clears at the
    //    handler layer, t-6), team-lifecycle CreateTeam/SpawnTeammate rollback,
    //    team-spawner half-spawn rollback, AGENT_RESOLVE_FAIL orphan cleanup —
    //    funnels here, so the attachment-registry memory cache dies with the
    //    record. Disk truth under {data_dir}/sessions/{id} (incl. attachments/)
    //    is removed by DeleteSession above when storage is wired. ClearRegistry
    //    is ctx-free and idempotent — a no-op for ids that never loaded a
    //    registry (tests, plain-store fixtures).
    ClearRegistry(id);
    const session = this.sessions_.get(id);
    if (session && session.source_workspace_uuid &&
        this.source_uuid_index_.get(session.source_workspace_uuid) === id) {
      this.source_uuid_index_.delete(session.source_workspace_uuid);
    }
    this.sessions_.delete(id);
    this.legacy_session_ids_.delete(id);
    this.deleted_ids_.add(id);
    // H-1: Tombstone must survive an ungraceful crash. Plain Save_ is a
    // 500ms debounce, so a kill -9 between Delete and the next tick leaves
    // the on-disk sessions.json without the tombstone — but storage was
    // already torn down (rmSync above), and the next boot's history scanner
    // will re-import the deleted session because IsTombstoned returns false.
    // Bypass the debounce with a sync write so the tombstone is durable
    // before Delete returns. Clear any pending async write to avoid a
    // redundant follow-up flush.
    if (this.save_timer_) {
      clearTimeout(this.save_timer_);
      this.save_timer_ = null;
    }
    this.WriteNowSync_();
  }

  /** Check if a session_id was permanently deleted (tombstoned). */
  IsTombstoned(id) {
    return this.deleted_ids_.has(id);
  }

  /**
   * Look up the live session that was restored from a given workspace_uuid.
   * Returns null when no such session exists, or when uuid is null/undefined
   * (so the "missing field" case never accidentally matches the first session
   * with null in the index — see §4.6 explicit null handling).
   */
  FindBySourceUuid(uuid) {
    if (!uuid) return null;
    const id = this.source_uuid_index_.get(uuid);
    if (!id) return null;
    const s = this.sessions_.get(id);
    return s ? this.CopySession_(s) : null;
  }

  /** Get set of deleted session IDs (for history scanner filtering). */
  DeletedIds() {
    const ids = new Set([...this.deleted_ids_, ...this.legacy_deleted_ids_]);
    for (const id of this.sessions_.keys()) {
      ids.delete(id);
    }
    return ids;
  }

  // --- Private ---

  CopySession_(session) {
    const copy = { ...session, features: { ...session.features } };
    if (this.legacy_session_ids_.has(session.id)) {
      copy.legacy_readonly = true;
    }
    // v5 (dispatch-orchestration spec §4.1): dispatch_token is a loopback
    // auth secret — it must never ride a snapshot/list into the browser or
    // the relay mirror tap. Internal callers (dispatch-registry VerifyToken)
    // read the raw row via sessions_ or re-Load; every Get/List exit strips.
    if ("dispatch_token" in copy) delete copy.dispatch_token;
    if ("side_first_input" in copy) delete copy.side_first_input;
    return copy;
  }


  NormalizeLoadedSession_(session) {
    // Merge DEFAULT_FEATURES so sessions saved before new feature fields were
    // added (e.g. bypass_permissions) get correct defaults on load.
    session.features = { ...DEFAULT_FEATURES, ...(session.features || {}) };
    // Backfill exit_code for sessions saved before this field existed.
    if (session.exit_code === undefined) session.exit_code = null;
    // Backfill agents (subagent count) for sessions saved before the
    // backagent-guard feature. Missing → 0; never throw / drop / delete.
    if (session.agents === undefined) session.agents = 0;
    // Backfill source_workspace_uuid for sessions saved before the redesign —
    // null means "not restored from history" (see §4.6).
    if (session.source_workspace_uuid === undefined) session.source_workspace_uuid = null;
    // Backfill created_at for ancient records that predate the field. Sidebar
    // now sorts by created_at; non-finite values would shuffle the section.
    if (typeof session.created_at !== "number" || !Number.isFinite(session.created_at)) {
      session.created_at = (typeof session.last_active_at === "number" && Number.isFinite(session.last_active_at))
        ? session.last_active_at
        : 0;
    }
    // Backfill stopped_at for stopped/suspended records saved before this field
    // existed. Sidebar history section sorts by stoppedAt; without backfill,
    // legacy stopped records would cluster at the bottom (undefined → 0 in the
    // comparator). Active records keep stopped_at undefined (no invented stop
    // time). Iron rule: no session lost, no data invented.
    if ((session.status === "stopped" || session.status === "suspended")
        && (typeof session.stopped_at !== "number" || !Number.isFinite(session.stopped_at))) {
      session.stopped_at = (typeof session.last_active_at === "number" && Number.isFinite(session.last_active_at))
        ? session.last_active_at
        : 0;
    }
    // Backfill/normalize cli_backend_id: missing values become the default,
    // and any unknown or retired backend name coerces to the default so the
    // resume path, parser, and feature handling always see a known backend
    // (the iron rule: no session ever becomes unrecoverable).
    session.cli_backend_id = NormalizeCliBackendId_(session.cli_backend_id);
    // Backfill feedback for records saved before issue #329 (v3 → v4).
    // Old sessions are not feedback sessions — false is the safe default.
    // Strict boolean coercion: a non-boolean value is forced to false so a
    // corrupt or crafted sessions.json cannot leave the field in an
    // indeterminate state.
    if (typeof session.feedback !== "boolean") {
      session.feedback = false;
    }
    // Backfill dispatch-orchestration fields for pre-v5 records (v4 → v5,
    // spec 2026-11-07-session-dispatch-orchestration §4.1). All three
    // converge to null on missing OR corrupt values — a non-string
    // parent/token or a non-object dispatch_meta must never throw on load
    // (iron rule: reading old/corrupt records never loses the session).
    if (typeof session.side_parent_id !== "string" || !session.side_parent_id ||
        session.side_parent_id === session.id) session.side_parent_id = null;
    // Migrate legacy tool restrictions when restoring linked side sessions.
    // bypass_permissions is reconciled after every row is loaded so a parent
    // later in the file is visible too (ReconcileSideBypass_).
    if (session.side_parent_id) {
      session.features.side_readonly = false;
    }
    if (typeof session.side_request_id !== "string") delete session.side_request_id;
    // A previous process may have sent this input just before it exited.
    // Its in-memory queue is gone. Require an explicit user decision.
    if (session.side_first_input_status === "pending" && typeof session.side_first_input === "string")
      session.side_first_input_status = "unknown";
    if (typeof session.parent_session_id !== "string") {
      session.parent_session_id = null;
    }
    if (session.dispatch_meta === undefined || session.dispatch_meta === null
        || typeof session.dispatch_meta !== "object" || Array.isArray(session.dispatch_meta)) {
      session.dispatch_meta = null;
    }
    if (typeof session.dispatch_token !== "string") {
      session.dispatch_token = null;
    }
    // Waiting-for-answer indicator (2026-11-09 design A): an open dialog is
    // live PTY state — it cannot survive the process that parsed it. Force
    // null on every load so a crash mid-dialog never resurrects a ghost
    // "等待回答" after restart (the client re-learns the truth from the new
    // PTY's tui_dialog events / its own snapshot dialog record).
    session.pending_dialog = null;
    // External-session import fields (spec 2026-11-11 §4.4). Additive and
    // optional: old records normalize to "not imported"; corrupt values
    // collapse to the safe default rather than throw (no session lost).
    if (session.imported_from !== "claude-code" && session.imported_from !== "codex") {
      session.imported_from = null;
    }
    if (typeof session.read_only !== "boolean") session.read_only = false;
    if (typeof session.workspace_missing !== "boolean") session.workspace_missing = false;
    if (session.handoff === undefined || session.handoff === null
        || typeof session.handoff !== "object" || Array.isArray(session.handoff)) {
      session.handoff = null;
    }
    let any_quarantined = false;
    // Step 0 quarantine skeleton — Step A 才会真的写 agent_def_json,但提前加 read
    // 路径以便万一手动注入 / autoupdate 错版本写入坏数据,单条隔离不丢整 store。
    if (session.agent_def_json !== undefined &&
        (typeof session.agent_def_json !== "object" || session.agent_def_json === null
         || Array.isArray(session.agent_def_json))) {
      console.warn(`[session-store] quarantined record=${session.id} field=agent_def_json reason=non-object`);
      session.agent_def_json_quarantined = session.agent_def_json;
      delete session.agent_def_json;
      session.agent_def_corrupt = true;
      any_quarantined = true;
    }
    return { session, any_quarantined };
  }

  LoadLegacyOverlays_() {
    const legacy_data = [];
    for (const file_path of this.legacy_file_paths_) {
      try {
        if (!existsSync(file_path)) continue;
        const st = lstatSync(file_path);
        if (!st.isFile() || st.isSymbolicLink()) {
          console.warn(`[session-store] legacy sessions overlay skipped unsafe file ${file_path}`);
          continue;
        }
        const raw = readFileSync(file_path, "utf-8");
        const data = JSON.parse(raw);
        const deleted_ids = Array.isArray(data?.deleted_ids) ? data.deleted_ids.filter((id) => IsSafeSessionId(id)) : [];
        const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
        legacy_data.push({ file_path, sessions });
        for (const id of deleted_ids) {
          this.legacy_deleted_ids_.add(id);
        }
      } catch (err) {
        console.warn(`[session-store] legacy sessions overlay skipped for ${file_path}: ${err.message}`);
      }
    }

    for (const { file_path, sessions } of legacy_data) {
      for (const s of sessions) {
        if (!s || typeof s !== "object" || Array.isArray(s) || !IsSafeSessionId(s.id)) {
          console.warn(`[session-store] legacy sessions overlay skipped malformed record in ${file_path}`);
          continue;
        }
        const loaded = this.NormalizeLoadedSession_(s);
        const id = loaded.session.id;
        if (this.sessions_.has(id) || this.deleted_ids_.has(id) || this.legacy_deleted_ids_.has(id)) continue;
        this.sessions_.set(id, loaded.session);
        this.legacy_session_ids_.add(id);
        if (loaded.session.source_workspace_uuid && !this.source_uuid_index_.has(loaded.session.source_workspace_uuid)) {
          this.source_uuid_index_.set(loaded.session.source_workspace_uuid, id);
        }
      }
    }
  }

  CanonicalSessions_() {
    return Array.from(this.sessions_.values()).filter((s) => !this.legacy_session_ids_.has(s.id));
  }

  Load_() {
    try {
      if (existsSync(this.file_path_)) {
        const raw = readFileSync(this.file_path_, "utf-8");
        const data = JSON.parse(raw);
        let any_quarantined = false;
        const deleted_ids = Array.isArray(data?.deleted_ids)
          ? data.deleted_ids.filter((id) => IsSafeSessionId(id))
          : [];
        for (const id of deleted_ids) {
          this.deleted_ids_.add(id);
        }
        const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
        for (const s of sessions) {
          if (!s || typeof s !== "object" || Array.isArray(s) || !IsSafeSessionId(s.id)) {
            console.warn("[session-store] canonical sessions skipped malformed record");
            continue;
          }
          if (this.deleted_ids_.has(s.id)) continue;
          const loaded = this.NormalizeLoadedSession_(s);
          any_quarantined = any_quarantined || loaded.any_quarantined;
          this.sessions_.set(loaded.session.id, loaded.session);
          this.legacy_session_ids_.delete(loaded.session.id);
          if (loaded.session.source_workspace_uuid && !this.source_uuid_index_.has(loaded.session.source_workspace_uuid)) {
            this.source_uuid_index_.set(loaded.session.source_workspace_uuid, loaded.session.id);
          }
        }
        if (any_quarantined) {
          // 让磁盘也变 quarantined,行为可观测;debounced Save_ 即可,reload 时仍持久化.
          this.Save_();
        }
      }
    } catch (err) {
      // §5.11 corrupt-backup: reaching this branch means the file EXISTS but
      // failed to parse/read (a missing file is guarded by existsSync in the
      // try and never throws). Atomically rename the corrupt file out of the
      // authoritative path so the next Save_ does not silently overwrite it —
      // recovery is a manual action (the backup path is logged below).
      try {
        if (existsSync(this.file_path_)) {
          // Sibling path in the SAME directory (data_dir): renameSync cannot
          // hit EXDEV. Do NOT move the backup to /tmp etc. — that reintroduces
          // cross-filesystem rename failure.
          const backup = `${this.file_path_}.corrupt-${Date.now()}-${randomUUID().slice(0, 8)}`;
          renameSync(this.file_path_, backup);
          console.error(
            `[session-store] sessions.json parse failed; backed up to ${backup} ` +
            `and starting with an empty store; inspect the backup to recover sessions. ` +
            `Cause: ${err.message}`,
          );
        }
      } catch (backup_err) {
        // Backup itself failing (EACCES / read-only fs) must not crash the
        // constructor — fall back to the original silent-reset semantics
        // (original bytes are still on disk, untouched) and just log.
        console.error(`[session-store] Failed to back up corrupt sessions.json: ${backup_err.message}`);
      }
      this.sessions_ = new Map();
      this.deleted_ids_ = new Set();
      this.legacy_deleted_ids_ = new Set();
      this.legacy_session_ids_ = new Set();
      this.source_uuid_index_ = new Map();
    }
    this.LoadLegacyOverlays_();
    this.ReconcileSideBypass_();
  }

  /**
   * Side questions inherit their parent's permission decision. Older builds
   * forcibly persisted false for every side row, and the load normalizer used
   * to do the same on every restart; reconcile once after all rows exist so
   * both legacy children and new bypass=true children resume correctly.
   */
  ReconcileSideBypass_() {
    for (const session of this.sessions_.values()) {
      if (!session.side_parent_id) continue;
      const parent = this.sessions_.get(session.side_parent_id);
      if (!parent) continue;
      const inherited = parent.features?.bypass_permissions !== false;
      if (session.features && session.features.bypass_permissions !== inherited) {
        session.features.bypass_permissions = inherited;
      }
    }
  }

  /**
   * Debounced async save — schedules a write 500ms from now.
   * Multiple rapid calls collapse into a single disk write.
   */
  Save_() {
    if (this.save_timer_) return;
    this.save_timer_ = setTimeout(() => {
      this.save_timer_ = null;
      this.WriteNow_();
    }, 500);
  }

  /** Synchronous flush — call on shutdown to ensure data is persisted. */
  Flush() {
    if (this.save_timer_) {
      clearTimeout(this.save_timer_);
      this.save_timer_ = null;
    }
    this.WriteNowSync_();
  }

  async WriteNow_() {
    const my_gen = ++this.write_gen_;
    let tmp = null;
    try {
      mkdirSync(this.data_dir_, { recursive: true });
      const json = JSON.stringify({
        _schema_version: SCHEMA_VERSION,
        sessions: this.CanonicalSessions_(),
        deleted_ids: Array.from(this.deleted_ids_),
      }, null, 2);
      // Test-only hook: suspend at snapshot point to reproduce the race
      // deterministically. No-op in production — the hook is undefined unless a
      // test sets it; the optional-chain `?.()` guards the unset case. NOT
      // env-gated because `node --test` does not set NODE_ENV=test, which would
      // silently disable the hooks and let the race tests pass without
      // reproducing the race (false confidence in a 铁律-critical fix).
      if (this.__test_wait_at_snapshot_) {
        await this.__test_wait_at_snapshot_();
      }
      tmp = `${this.file_path_}.tmp.${process.pid}.${my_gen}.${randomUUID().slice(0, 8)}`;
      MarkTmpInFlight_(tmp);
      let handle;
      try {
        handle = await fsPromisesOpen(tmp, "w");
        await handle.write(json);
        await handle.sync();
      } catch (err) {
        // A write/sync failure after the tmp was created must unlink it —
        // otherwise handled failures leak .tmp debris just like a crash.
        if (handle) { try { await handle.close(); } catch {} handle = null; }
        try { await fsPromisesUnlink(tmp); } catch {}
        throw err;
      } finally {
        if (handle) { try { await handle.close(); } catch {} }
      }
      // Generation re-check: if another write (sync tombstone or otherwise)
      // began after this snapshot, abandon this rename so the newer write
      // wins. Unlinks this write's tmp to avoid leaving debris.
      if (this.write_gen_ !== my_gen) {
        try { await fsPromisesUnlink(tmp); }
        catch (e) { console.warn(`[session-store] abandoned tmp unlink failed (non-fatal): ${e.message}`); }
        return;
      }
      // Test-only hook: suspend after gen check, before rename. Reproduces
      // the during-rename clobber window (sync write bumps gen between check
      // and rename). No-op in production.
      if (this.__test_wait_pre_rename_) {
        await this.__test_wait_pre_rename_();
        // Re-check after the hook: a sync write may have bumped gen during
        // the suspension. If so, abandon.
        if (this.write_gen_ !== my_gen) {
          try { await fsPromisesUnlink(tmp); }
          catch (e) { console.warn(`[session-store] abandoned tmp unlink failed (non-fatal): ${e.message}`); }
          return;
        }
      }
      // Synchronous rename — eliminates the event-loop yield between the gen
      // check and the rename. An awaited fsPromisesRename here would let
      // WriteNowSync_ run mid-rename, land the tombstone, then have it
      // clobbered when the stale async rename resolves. renameSync is fast
      // enough to block the loop; the slow open/write/sync stays async.
      try {
        renameSync(tmp, this.file_path_);
      } catch (err) {
        try { unlinkSync(tmp); } catch {}
        throw err;
      }
      // dir fsync — best effort
      try {
        const dir_handle = await fsPromisesOpen(this.data_dir_, "r");
        try { await dir_handle.sync(); } finally { await dir_handle.close(); }
      } catch (err) {
        console.warn(`[session-store] dir fsync (async) failed (non-fatal): ${err.message}`);
      }
    } catch (err) {
      console.error("[session-store] Async save error:", err.message);
    } finally {
      if (tmp) UnmarkTmpInFlight_(tmp);
    }
  }

  WriteNowSync_() {
    const my_gen = ++this.write_gen_;
    let json;
    try {
      mkdirSync(this.data_dir_, { recursive: true });
      json = JSON.stringify({
        _schema_version: SCHEMA_VERSION,
        sessions: this.CanonicalSessions_(),
        deleted_ids: Array.from(this.deleted_ids_),
      }, null, 2);
    } catch (err) {
      console.error("[session-store] Sync save error (serialize):", err.message);
      return;
    }
    // Unique tmp per write — prevents openSync("w") from truncating an
    // in-flight async tmp's inode (the shared-inode failure mode in the
    // repro). With WriteNow_'s gen-abandon logic this is belt-and-suspenders.
    const tmp = `${this.file_path_}.tmp.${process.pid}.${my_gen}.${randomUUID().slice(0, 8)}`;
    MarkTmpInFlight_(tmp);
    let fd;
    try {
      fd = openSync(tmp, "w");
      writeSync(fd, json);
      fsyncSync(fd);
    } catch (err) {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
      try { unlinkSync(tmp); } catch {}
      UnmarkTmpInFlight_(tmp);
      console.error("[session-store] Sync save error (tmp write):", err.message);
      return;
    }
    try { closeSync(fd); } catch {}
    try {
      renameSync(tmp, this.file_path_);
    } catch (err) {
      try { unlinkSync(tmp); } catch {}
      UnmarkTmpInFlight_(tmp);
      console.error("[session-store] Sync save error (rename):", err.message);
      return;
    }
    UnmarkTmpInFlight_(tmp);
    // dir fsync — Linux 上 rename 元数据需要 dir fsync 才落盘.
    // macOS 上目录 fsync 可能 EPERM/EINVAL — 不致命,仅记录.
    try {
      const dir_fd = openSync(this.data_dir_, "r");
      try { fsyncSync(dir_fd); } finally { closeSync(dir_fd); }
    } catch (err) {
      console.warn(`[session-store] dir fsync failed (non-fatal): ${err.message}`);
    }
  }
}
