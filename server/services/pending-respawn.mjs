// web/server/services/pending-respawn.mjs
//
// Pending-respawn handoff (spec 2026-11-09-autoupdate-session-restore).
//
// 自动/手动安装会在退出前杀掉全部 PTY（防止孤儿 PTY），PTY 退出处理器会把
// 会话刷成 stopped 并落盘 —— 于是下一次 boot 的 D0(b)「was active」集合为空，
// 更新前活着的会话不会被自动拉起（2026-11-09 实弹：15 个会话全部显示停止）。
//
// 本模块提供一条独立于 sessions.json 状态的交接通道：
//   1) 安装退出前 SnapshotPendingRespawn_ 把「更新前活跃会话」写成
//      <data_dir>/pending-respawn.json（原子写，失败绝不阻断安装）；
//   2) 新版本 boot 时 CollectBootRespawnIds_ 只在「当前版本 == target_version」
//      时消费该清单，与 was_active_ids 去重并集后交给 D0(b) LazyRespawn。
//      中间被 launchd 拉起的旧版本实例版本不匹配，不消费、不删除。
//
// 失败语义：全路径 best-effort —— 任何异常只 warn，不影响安装退出或 boot。

import {
  existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { IsLiveSessionStatus_ } from "./session-status.mjs";

export const PENDING_RESPAWN_FILE = "pending-respawn.json";
export const PENDING_RESPAWN_TTL_MS = 24 * 60 * 60 * 1000;
export const PENDING_RESPAWN_MAX_IDS = 100;
const SCHEMA = 1;
const UNKNOWN_VERSION = "unknown";
const MAX_ID_LEN = 128;

function Warn_(msg) {
  console.warn(`[pending-respawn] ${msg}`);
}

/** Absolute snapshot path, or null when the data dir is unavailable. */
export function PendingRespawnPath_({ data_dir } = {}) {
  if (typeof data_dir !== "string" || data_dir.length === 0) return null;
  return resolve(data_dir, PENDING_RESPAWN_FILE);
}

function NormalizeEntry_(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.id;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LEN) return null;
  const la = Number(raw.last_active_at);
  return { id, last_active_at: Number.isFinite(la) && la > 0 ? la : 0 };
}

/**
 * @returns {{ok: true, entry: {target_version: string, created_at: number, sessions: {id: string, last_active_at: number}[]}}
 *          | {ok: false, reason: "missing" | "corrupt" | "unreadable"}}
 */
function ReadSnapshot_(path) {
  let text;
  try {
    text = readFileSync(path, "utf-8");
  } catch (err) {
    if (err && err.code === "ENOENT") return { ok: false, reason: "missing" };
    // EACCES / EIO / EISDIR: a transient read failure must NOT be classified
    // as corruption — the caller deletes corrupt files, which would destroy a
    // valid handoff. The next boot retries; a later successful snapshot
    // overwrites it (and it is a tiny file).
    return { ok: false, reason: "unreadable" };
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { ok: false, reason: "corrupt" }; }
  if (!parsed || typeof parsed !== "object" || parsed.schema !== SCHEMA) {
    return { ok: false, reason: "corrupt" };
  }
  if (typeof parsed.target_version !== "string" || parsed.target_version.length === 0) {
    return { ok: false, reason: "corrupt" };
  }
  const created_at = Number(parsed.created_at);
  if (!Number.isFinite(created_at) || created_at <= 0 || !Array.isArray(parsed.sessions)) {
    return { ok: false, reason: "corrupt" };
  }
  const sessions = [];
  const seen = new Set();
  for (const raw of parsed.sessions) {
    const entry = NormalizeEntry_(raw);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    sessions.push(entry);
  }
  return {
    ok: true,
    entry: { target_version: parsed.target_version, created_at, sessions },
  };
}

function RemoveSnapshot_(path) {
  try { unlinkSync(path); }
  catch (err) {
    if (err && err.code !== "ENOENT") Warn_(`unlink ${path} failed: ${err?.message}`);
  }
}

/**
 * 安装退出前快照「更新前活跃会话」。TTL 内已有未消费清单时按 id 并集合并
 * （覆盖安装失败后重试的路径：第一次退出已把会话杀掉，直接覆盖会丢恢复集合）。
 *
 * @param {object} ctx AppContext（需要 config.data_dir + session_store.List）
 * @param {{target_version?: string, now?: number}} [opts]
 * @returns {boolean} true = 清单已落盘
 */
export function SnapshotPendingRespawn_(ctx, { target_version, now = Date.now() } = {}) {
  try {
    const path = PendingRespawnPath_(ctx?.config);
    if (!path) return false;
    if (typeof target_version !== "string" || target_version.length === 0
        || target_version === UNKNOWN_VERSION) {
      return false;
    }

    const by_id = new Map();
    const existing = ReadSnapshot_(path);
    if (existing.ok && now - existing.entry.created_at <= PENDING_RESPAWN_TTL_MS) {
      for (const entry of existing.entry.sessions) by_id.set(entry.id, entry);
    }

    const sessions = ctx?.session_store?.List?.() || [];
    for (const session of sessions) {
      if (!session || !IsLiveSessionStatus_(session.status)) continue;
      const entry = NormalizeEntry_({ id: session.id, last_active_at: session.last_active_at });
      if (!entry) continue;
      const prev = by_id.get(entry.id);
      by_id.set(entry.id, prev
        ? { id: entry.id, last_active_at: Math.max(prev.last_active_at, entry.last_active_at) }
        : entry);
    }

    const ordered = [...by_id.values()]
      .sort((a, b) => b.last_active_at - a.last_active_at)
      .slice(0, PENDING_RESPAWN_MAX_IDS);
    if (ordered.length === 0) return false;

    const payload = JSON.stringify({
      schema: SCHEMA,
      target_version,
      created_at: now,
      sessions: ordered,
    }, null, 2) + "\n";
    const tmp_path = `${path}.tmp.${process.pid}`;
    // data_dir normally already exists (sessions.json lives there); create it
    // defensively so a fresh instance's very first layout can't turn the
    // handoff into a silent no-op.
    mkdirSync(ctx.config.data_dir, { recursive: true });
    writeFileSync(tmp_path, payload, { mode: 0o600 });
    renameSync(tmp_path, path);
    return true;
  } catch (err) {
    Warn_(`snapshot failed: ${err?.message}`);
    return false;
  }
}

/**
 * boot 侧：读取并消费（版本匹配时）更新交接清单，返回 was_active_ids ∪ 清单 ids。
 *
 * 版本门：中间被 launchd 拉起的旧版本实例 target_version !== current_version，
 * 不消费也不删除；只有真正的新版本 boot 才消费。任一侧 "unknown" 同样不消费
 * （避免误判），由 TTL 清理兜底。
 *
 * @param {object} ctx AppContext（需要 config.data_dir）
 * @param {{was_active_ids?: string[], was_active_entries?: {id,last_active_at}[], current_version?: string, now?: number}} [opts]
 * @returns {{id: string, last_active_at: number}[]} 去重后的 respawn 条目（was_active 在前）
 */
export function CollectBootRespawnEntries_(ctx, {
  was_active_ids = [], was_active_entries = null, current_version, now = Date.now(),
} = {}) {
  const out = [];
  const seen = new Set();
  const push = (id, last_active_at) => {
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LEN) return;
    if (seen.has(id)) return;
    // Suspended rows have no PTY: never auto-respawn them, even if a prior
    // snapshot (or an Update list) still names them (spec §5).
    if (ctx?.session_store?.Get?.(id)?.status === "suspended") return;
    seen.add(id);
    const la = Number(last_active_at);
    out.push({ id, last_active_at: Number.isFinite(la) && la > 0 ? la : 0 });
  };
  try {
    // Recency must come from BEFORE the boot reset (Update() rewrites
    // last_active_at to Date.now()); callers pass pre-reset entries.
    if (Array.isArray(was_active_entries)) {
      for (const e of was_active_entries) push(e?.id, e?.last_active_at);
    } else {
      for (const id of Array.isArray(was_active_ids) ? was_active_ids : []) push(id, 0);
    }

    const path = PendingRespawnPath_(ctx?.config);
    if (!path || !existsSync(path)) return out;

    const read = ReadSnapshot_(path);
    if (!read.ok) {
      if (read.reason === "corrupt") {
        Warn_("discarding corrupt pending-respawn snapshot");
        RemoveSnapshot_(path);
      } else if (read.reason === "unreadable") {
        Warn_("snapshot unreadable; keeping it for the next boot");
      }
      return out;
    }
    const entry = read.entry;
    if (now - entry.created_at > PENDING_RESPAWN_TTL_MS) {
      Warn_("discarding expired pending-respawn snapshot");
      RemoveSnapshot_(path);
      return out;
    }
    if (typeof current_version !== "string" || current_version.length === 0
        || current_version === UNKNOWN_VERSION
        || entry.target_version === UNKNOWN_VERSION) {
      return out;
    }
    if (entry.target_version !== current_version) return out;

    RemoveSnapshot_(path);
    const pending_entries = [...entry.sessions]
      .sort((a, b) => b.last_active_at - a.last_active_at);
    for (const s of pending_entries) push(s.id, s.last_active_at);
    if (pending_entries.length > 0) {
      console.log(
        `[pending-respawn] restoring ${pending_entries.length} session(s) after update to ${current_version}`,
      );
    }
    return out;
  } catch (err) {
    Warn_(`collect failed: ${err?.message}`);
    return out;
  }
}

/** Id-only compatibility wrapper (existing callers/tests). */
export function CollectBootRespawnIds_(ctx, opts = {}) {
  return CollectBootRespawnEntries_(ctx, opts).map((e) => e.id);
}

/**
 * Boot respawn budget (spec 2026-11-11-session-idle-suspend §4 D4).
 *
 * A restart with many previously-active sessions must not spawn them all at
 * once (each CLI is ~200-600MB). Sort by recency and split into the sessions
 * to LazyRespawn now (`spawn`) and the ones to leave resumable (`defer`).
 * Pure: entries are `{ id, last_active_at }`; unknown/junk entries are dropped.
 */
export function PartitionBootRespawn_(entries, max) {
  const rows = [];
  if (Array.isArray(entries)) {
    for (let idx = 0; idx < entries.length; idx += 1) {
      const e = entries[idx];
      if (!e || typeof e.id !== "string" || e.id.length === 0) continue;
      const la = Number(e.last_active_at);
      rows.push({ id: e.id, last_active_at: Number.isFinite(la) && la > 0 ? la : 0, idx });
    }
  }
  rows.sort((a, b) => (b.last_active_at - a.last_active_at) || (a.idx - b.idx));
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0;
  return {
    spawn: rows.slice(0, limit).map((r) => r.id),
    defer: rows.slice(limit).map((r) => r.id),
  };
}
