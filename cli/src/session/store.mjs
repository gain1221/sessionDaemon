// sessionDae/cli/src/session/store.mjs
//
// CLI 会话持久化：<data_dir>/cli/sessions/<session-id>.jsonl
//   - 第一行 meta（id / cwd / model / effort / thinking / 创建时间等）
//   - message 行保存 API 历史消息（role / content），用于 --resume / --continue
//   - meta_update 行记录模型/effort/usage 等更新（读取时合并）
//   - ReplaceMessages_ 用于 /clear、/compact、失败回滚时原子重写文件

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";

const SESSION_FILE_VERSION = 1;

export function IsSafeSessionId_(id) {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) && !id.includes("..");
}

export function SessionFilePath_(sessions_dir, id) {
  return join(resolve(sessions_dir), `${id}.jsonl`);
}

function SameCwd_(a, b) {
  const ra = resolve(String(a || ""));
  const rb = resolve(String(b || ""));
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function ParseJsonLine_(line) {
  const text = String(line || "").trim();
  if (!text) return null;
  try {
    const obj = JSON.parse(text);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

/** 读取一个会话文件（meta + messages）。不存在/无效返回 null。 */
export function LoadSessionFile_(file_path) {
  if (!existsSync(file_path)) return null;
  let raw;
  try {
    raw = readFileSync(file_path, "utf8");
  } catch {
    return null;
  }
  let meta = null;
  const messages = [];
  for (const line of raw.split(/\r?\n/)) {
    const obj = ParseJsonLine_(line);
    if (!obj) continue;
    if (obj.type === "meta" && !meta) {
      meta = { ...obj };
      delete meta.type;
    } else if (obj.type === "meta_update") {
      const patch = { ...obj };
      delete patch.type;
      delete patch.ts;
      meta = { ...(meta || {}), ...patch, usage: { ...((meta || {}).usage || {}), ...(patch.usage || {}) } };
    } else if (obj.type === "message" && obj.message && typeof obj.message === "object") {
      messages.push(obj.message);
    }
  }
  if (!meta) return null;
  return { meta, messages };
}

/** 在当前目录查找最近更新的会话（--continue）。 */
export function FindLatestSessionForCwd_(sessions_dir, cwd) {
  const dir = resolve(sessions_dir);
  let entries;
  try {
    entries = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return null;
  }
  const candidates = [];
  for (const name of entries) {
    const path = join(dir, name);
    try {
      const st = statSync(path);
      if (!st.isFile()) continue;
      candidates.push({ path, mtime: st.mtimeMs });
    } catch { /* skip */ }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  for (const c of candidates) {
    const loaded = LoadSessionFile_(c.path);
    if (!loaded) continue;
    if (loaded.meta?.cwd && SameCwd_(loaded.meta.cwd, cwd)) return loaded;
  }
  return null;
}

export class CliSessionStore {
  /**
   * @param {{ sessions_dir: string, persistence?: boolean }} opts
   */
  constructor({ sessions_dir, persistence = true } = {}) {
    this.sessions_dir = resolve(sessions_dir || "");
    this.persistence = persistence !== false;
    this.meta = null;
    this.messages = [];
    this.resumed = false;
    this._file_created = false;
  }

  /** 新建会话（可选指定 id；若文件已存在则加载续用）。 */
  Create({ id = "", cwd = process.cwd(), model = "", effort = "", thinking = "", permission_mode = "" } = {}) {
    let sid = String(id || "").trim();
    if (sid && !IsSafeSessionId_(sid)) {
      throw new Error(`无效的会话 id：${sid}`);
    }
    if (!sid) sid = randomUUID();
    const path = SessionFilePath_(this.sessions_dir, sid);
    if (this.persistence && existsSync(path)) {
      const loaded = LoadSessionFile_(path);
      if (loaded) {
        this.meta = loaded.meta;
        this.messages = loaded.messages;
        this.resumed = true;
        this._file_created = true;
        return { id: sid, resumed: true, meta: this.meta, messages: this.messages };
      }
    }
    const now = Date.now();
    this.meta = {
      version: SESSION_FILE_VERSION,
      id: sid,
      cwd: resolve(cwd),
      model,
      effort,
      thinking,
      permission_mode,
      created_at: now,
      updated_at: now,
      usage: { it: 0, ot: 0, cr: 0, cc: 0, cost: 0, turns: 0 },
    };
    this.messages = [];
    this.resumed = false;
    this._file_created = false;
    return { id: sid, resumed: false, meta: this.meta, messages: this.messages };
  }

  /** 按 id 恢复会话。 */
  Resume(id) {
    const sid = String(id || "").trim();
    if (!sid || !IsSafeSessionId_(sid)) throw new Error(`无效的会话 id：${sid}`);
    const path = SessionFilePath_(this.sessions_dir, sid);
    const loaded = this.persistence ? LoadSessionFile_(path) : null;
    if (!loaded) throw new Error(`会话不存在：${sid}`);
    this.meta = loaded.meta;
    this.messages = loaded.messages;
    this.resumed = true;
    this._file_created = true;
    return { id: sid, resumed: true, meta: this.meta, messages: this.messages };
  }

  /** 恢复当前目录最近会话；找不到返回 null。 */
  Continue(cwd) {
    if (!this.persistence) return null;
    const loaded = FindLatestSessionForCwd_(this.sessions_dir, cwd);
    if (!loaded) return null;
    this.meta = loaded.meta;
    this.messages = loaded.messages;
    this.resumed = true;
    this._file_created = true;
    return { id: this.meta.id, resumed: true, meta: this.meta, messages: this.messages };
  }

  GetId() {
    return this.meta?.id || "";
  }

  GetMeta() {
    return this.meta;
  }

  GetMessages() {
    return this.messages;
  }

  FilePath() {
    return this.meta?.id ? SessionFilePath_(this.sessions_dir, this.meta.id) : "";
  }

  _EnsureDir_() {
    if (!this.persistence) return;
    mkdirSync(this.sessions_dir, { recursive: true });
  }

  _EnsureFile_() {
    if (!this.persistence || !this.meta || this._file_created) return;
    this._EnsureDir_();
    const path = this.FilePath();
    const line = JSON.stringify({ type: "meta", ts: Date.now(), ...this.meta });
    writeFileSync(path, line + "\n", "utf8");
    this._file_created = true;
  }

  /** 追加一条 API 消息。 */
  AppendMessage(message) {
    this.messages.push(message);
    if (!this.persistence) return;
    this._EnsureFile_();
    this.meta.updated_at = Date.now();
    try {
      appendFileSync(this.FilePath(), JSON.stringify({ type: "message", ts: Date.now(), message }) + "\n", "utf8");
    } catch { /* persistence best-effort */ }
  }

  /** 原子重写全部消息（/clear、/compact、回滚）。 */
  ReplaceMessages(messages) {
    this.messages = Array.isArray(messages) ? messages.map((m) => m) : [];
    if (!this.persistence || !this.meta) return;
    this._EnsureDir_();
    this.meta.updated_at = Date.now();
    const path = this.FilePath();
    const lines = [JSON.stringify({ type: "meta", ts: Date.now(), ...this.meta })];
    for (const message of this.messages) {
      lines.push(JSON.stringify({ type: "message", ts: Date.now(), message }));
    }
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, lines.join("\n") + "\n", "utf8");
      renameSync(tmp, path);
      this._file_created = true;
    } catch {
      try { unlinkSync(tmp); } catch { /* ignore */ }
    }
  }

  /** 回滚到指定消息数量（失败回滚用）。 */
  RollbackTo(count) {
    const n = Math.max(0, Math.min(this.messages.length, Math.floor(Number(count) || 0)));
    this.ReplaceMessages(this.messages.slice(0, n));
  }

  /** 更新 meta 中的字段（model / effort / usage 等）。 */
  UpdateMeta(patch = {}) {
    if (!this.meta || !patch || typeof patch !== "object") return;
    const next = { ...patch };
    if (next.usage && typeof next.usage === "object") {
      next.usage = { ...(this.meta.usage || {}), ...next.usage };
    }
    this.meta = { ...this.meta, ...next, updated_at: Date.now() };
    if (!this.persistence) return;
    if (!this._file_created) {
      this._EnsureFile_();
      return;
    }
    try {
      appendFileSync(this.FilePath(), JSON.stringify({ type: "meta_update", ts: Date.now(), ...patch }) + "\n", "utf8");
    } catch { /* best-effort */ }
  }

  /** 清空对话（保留同一个会话文件与 id）。 */
  ClearMessages() {
    this.ReplaceMessages([]);
  }
}

export const _Internal = { SameCwd_, ParseJsonLine_, SESSION_FILE_VERSION, relative, isAbsolute };
