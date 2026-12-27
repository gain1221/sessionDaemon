// sessionDae/server/services/team-message-store.mjs
//
// Agent Teams 成员间消息的持久化存储（append-only JSONL）：
//   <team_dir>/messages.jsonl  每行一个 JSON 记录：
//     { seq, id, from_agent_id, from_agent_name, to, content, ts }
//
// 并发模型与 team-task-store 一致：
//   - 同进程按 team 目录排队（async-mutex FIFO），避免多个请求互相抢文件锁；
//   - proper-lockfile 锁 messages.jsonl 作为跨进程保护（stale 10s 自动回收）。
//
// 读取容错：跳过损坏行（不计入结果），永不抛出。

import { readFileSync, appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Mutex } from "async-mutex";
import lockfile from "proper-lockfile";

export const MAX_MESSAGE_CONTENT_BYTES = 32 * 1024;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

const MESSAGES_PATH = (team_dir) => join(team_dir, "messages.jsonl");

const _dir_mutexes = new Map();
function GetDirMutex(team_dir) {
  let mu = _dir_mutexes.get(team_dir);
  if (!mu) {
    mu = new Mutex();
    _dir_mutexes.set(team_dir, mu);
  }
  return mu;
}

async function WithLock(team_dir, fn) {
  return GetDirMutex(team_dir).runExclusive(async () => {
    const p = MESSAGES_PATH(team_dir);
    if (!existsSync(p)) {
      try { writeFileSync(p, "", "utf8"); } catch { /* AppendMessage will surface the error */ }
    }
    let release = null;
    try {
      release = await lockfile.lock(p, {
        retries: { retries: 10, minTimeout: 20, maxTimeout: 200, randomize: true },
        stale: 10_000,
      });
    } catch (err) {
      return { ok: false, reason: err?.message || "lock_failed" };
    }
    try {
      return await fn();
    } finally {
      try { await release(); } catch { /* ignore */ }
    }
  });
}

function ParseRecords_(raw) {
  const records = [];
  const skipped = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { skipped.push("bad_json"); continue; }
    if (!parsed || typeof parsed !== "object" || typeof parsed.seq !== "number" || !Number.isFinite(parsed.seq)) {
      skipped.push("bad_record");
      continue;
    }
    records.push(parsed);
  }
  return { records, skipped };
}

function ReadAllMessages_(team_dir) {
  const p = MESSAGES_PATH(team_dir);
  if (!existsSync(p)) return { records: [], skipped: [] };
  let raw;
  try { raw = readFileSync(p, "utf8"); } catch { return { records: [], skipped: ["unreadable"] }; }
  return ParseRecords_(raw);
}

/**
 * 追加一条队友消息（持久化 + 分配递增 seq）。
 * 内容校验：非空字符串、UTF-8 字节数 ≤ 32 KiB。
 * @returns {Promise<{ok:true, message:object} | {ok:false, reason:string}>}
 */
export async function AppendMessage(team_dir, { from_agent_id, from_agent_name, to, content } = {}) {
  if (typeof content !== "string" || content.trim().length === 0) {
    return { ok: false, reason: "content_required" };
  }
  if (Buffer.byteLength(content, "utf8") > MAX_MESSAGE_CONTENT_BYTES) {
    return { ok: false, reason: "content_too_long" };
  }
  if (typeof to !== "string" || to.trim().length === 0) {
    return { ok: false, reason: "recipient_required" };
  }
  return WithLock(team_dir, async () => {
    const p = MESSAGES_PATH(team_dir);
    const { records } = ReadAllMessages_(team_dir);
    let max_seq = 0;
    for (const r of records) if (r.seq > max_seq) max_seq = r.seq;
    const record = {
      seq: max_seq + 1,
      id: randomUUID(),
      from_agent_id: String(from_agent_id || ""),
      from_agent_name: String(from_agent_name || ""),
      to: to.trim(),
      content,
      ts: Date.now(),
    };
    try {
      appendFileSync(p, JSON.stringify(record) + "\n", "utf8");
    } catch (err) {
      return { ok: false, reason: err?.message || "append_failed" };
    }
    return { ok: true, message: record };
  });
}

/**
 * 增量查询：返回 seq > after_seq 的按 seq 升序的最多 limit 条消息。
 * @returns {{ messages: object[], next_seq: number }}
 */
export function ListMessages(team_dir, { after_seq = 0, limit = DEFAULT_LIST_LIMIT } = {}) {
  const after = Number.isFinite(Number(after_seq)) && Number(after_seq) > 0 ? Math.floor(Number(after_seq)) : 0;
  const lim_raw = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : DEFAULT_LIST_LIMIT;
  const lim = Math.min(lim_raw, MAX_LIST_LIMIT);
  const { records } = ReadAllMessages_(team_dir);
  const filtered = records
    .filter((r) => r.seq > after)
    .sort((a, b) => a.seq - b.seq)
    .slice(0, lim);
  const next_seq = filtered.length > 0 ? filtered[filtered.length - 1].seq : after;
  return { messages: filtered, next_seq };
}

export const _internals = {
  MAX_MESSAGE_CONTENT_BYTES,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  MESSAGES_PATH,
  ParseRecords_,
};
