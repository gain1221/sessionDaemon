// web/server/services/session-import-scan.mjs
//
// External-session discovery for the migration importer (spec 2026-11-11
// §4.5). Read-only: this module never touches the source transcripts.
//
// Two sources:
//   - Claude Code: ~/.claude/projects/<sanitized-cwd>/<uuid>.jsonl
//   - Codex:       ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
//
// Both scanners return the SAME row shape consumed by GET /api/import/sessions
// and by SessionImportService.Import (which re-scans to locate the file, so a
// client can never hand us an arbitrary path).
//
// Scanning cost is bounded: only a 64KB head window is parsed per file, at
// most MAX_IMPORT_SCAN sessions are returned per source (newest first), and
// files whose cwd lives under the OS temp dir are skipped (test/build residue).

import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { IsResumableTranscript_ } from "./transcript-validator.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 64 * 1024;
const HEAD_LINES = 200;
export const MAX_IMPORT_SCAN = 2000;

function IsDirectoryNoSymlink_(path) {
  try {
    const st = lstatSync(path);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function IsFileNoSymlink_(path) {
  try {
    const st = lstatSync(path);
    return st.isFile() && !st.isSymbolicLink() ? st : null;
  } catch {
    return null;
  }
}

function IsTempDirCwd_(cwd) {
  if (!cwd || typeof cwd !== "string") return false;
  try {
    const tmp = resolve(tmpdir());
    const resolved = resolve(cwd);
    if (resolved === tmp) return true;
    return resolved.startsWith(tmp.endsWith(sep) ? tmp : tmp + sep);
  } catch {
    return false;
  }
}

/**
 * Read at most HEAD_LINES complete lines from the first HEAD_BYTES of a file.
 * A line straddling the byte cap is discarded (the next scan/import pass reads
 * the full file).
 * @param {string} path
 * @returns {string[]}
 */
function ReadHeadLines_(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    // Expand the window when the first line is larger than HEAD_BYTES (real
    // Codex session_meta lines are ~21-27KB and a >64KB first paste is
    // possible). Stop at 1MB — beyond that a scan is not worth it.
    for (let cap = HEAD_BYTES; cap <= 1024 * 1024; cap *= 2) {
      const buf = Buffer.alloc(cap);
      const n = readSync(fd, buf, 0, cap, 0);
      if (n <= 0) return [];
      const text = buf.subarray(0, n).toString("utf8");
      if (!text.includes("\n")) {
        // No line terminator yet. At EOF this IS the only (complete) line.
        if (n < cap) return [text];
        continue; // window full — grow and retry
      }
      const complete = text.endsWith("\n") ? text : text.slice(0, text.lastIndexOf("\n") + 1);
      return complete.split("\n").slice(0, HEAD_LINES);
    }
    // 1MB with no newline: return the raw head so the caller can still try.
    const buf = Buffer.alloc(1024 * 1024);
    const n = readSync(fd, buf, 0, 1024 * 1024, 0);
    return n > 0 ? [buf.subarray(0, n).toString("utf8")] : [];
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function CleanName_(text, fallback) {
  const cleaned = String(text || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return fallback;
  return cleaned.length > 50 ? cleaned.slice(0, 50) + "..." : cleaned;
}

function FirstUserText_(record) {
  if (!record || record.type !== "user" || record.isSidechain || record.isMeta) return "";
  const content = record.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text);
  return parts.join("\n");
}

/**
 * Parse a Claude Code transcript head for identity + display name.
 * Returns null when it carries no usable cwd.
 */
function ParseClaudeHead_(lines, fallback_id) {
  let session_id = fallback_id;
  let cwd = "";
  let name = "";
  let saw_message = false;
  for (const line of lines) {
    if (!line) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (!record || typeof record !== "object") continue;
    if (typeof record.sessionId === "string" && UUID_RE.test(record.sessionId)) {
      session_id = record.sessionId;
    }
    if (!cwd && typeof record.cwd === "string" && record.cwd) cwd = record.cwd;
    if (!saw_message && (record.type === "user" || record.type === "assistant") && record.message) {
      saw_message = true;
    }
    if (!name) name = FirstUserText_(record);
    if (cwd && name && saw_message) break;
  }
  if (!cwd) return null;
  return { id: fallback_id, session_id, cwd, name: CleanName_(name, `claude-${fallback_id.slice(0, 8)}`), saw_message };
}

function RowFromSource_(session_store, { id, name, workspace, updated_at, read_only, source_path }) {
  const existing = session_store?.Get?.(id) ?? null;
  const deleted = session_store?.IsTombstoned?.(id) === true;
  return {
    id,
    name,
    workspace,
    updated_at,
    already_imported: existing !== null,
    deleted,
    read_only: read_only === true,
    workspace_missing: !workspace || !existsSync(workspace),
    // Internal only — routes strip this before serializing (a client must
    // never be able to hand the importer an arbitrary path).
    source_path,
  };
}

function SortCap_(rows) {
  rows.sort((a, b) => b.updated_at - a.updated_at);
  const truncated = rows.length > MAX_IMPORT_SCAN;
  return { sessions: truncated ? rows.slice(0, MAX_IMPORT_SCAN) : rows, truncated };
}

/**
 * Scan Codex rollout sessions (import is read-only — Codex cannot be resumed).
 * @param {string} codex_sessions_root — e.g. ~/.codex/sessions
 * @param {SessionStore|null} session_store
 * @returns {Promise<{sessions: object[], truncated: boolean}>}
 */
export async function ScanCodexSessions_(codex_sessions_root, session_store = null) {
  if (!codex_sessions_root || !existsSync(codex_sessions_root)) {
    return { sessions: [], truncated: false };
  }
  const names = ReadCodexIndexNames_(codex_sessions_root);
  const by_id = new Map();
  for (const day_dir of ListCodexDayDirs_(codex_sessions_root)) {
    let entries;
    try { entries = readdirSync(day_dir); } catch { continue; }
    for (const entry of entries) {
      if (!entry.startsWith("rollout-") || !entry.endsWith(".jsonl")) continue;
      const file_path = resolve(day_dir, entry);
      const st = IsFileNoSymlink_(file_path);
      if (!st || st.size === 0) continue;
      const parsed = ParseCodexHead_(ReadHeadLines_(file_path));
      if (!parsed || !parsed.id) continue;
      if (IsTempDirCwd_(parsed.cwd)) continue;
      const name = CleanName_(names.get(parsed.id), CleanName_(parsed.first_user_text, `codex-${parsed.id.slice(0, 8)}`));
      const row = RowFromSource_(session_store, {
        id: parsed.id,
        name,
        workspace: parsed.cwd || "",
        updated_at: st.mtimeMs,
        read_only: false,
        source_path: file_path,
      });
      const prev = by_id.get(parsed.id);
      if (!prev || row.updated_at > prev.updated_at) by_id.set(parsed.id, row);
    }
  }
  return SortCap_([...by_id.values()]);
}

/** ~/.codex/session_index.jsonl → Map(id → thread_name). Best effort. */
function ReadCodexIndexNames_(codex_sessions_root) {
  const map = new Map();
  const index_path = join(resolve(codex_sessions_root, ".."), "session_index.jsonl");
  if (!existsSync(index_path)) return map;
  let lines;
  try { lines = ReadHeadLines_(index_path); } catch { return map; }
  for (const line of lines) {
    if (!line) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && typeof rec.id === "string" && typeof rec.thread_name === "string" && rec.thread_name.trim()) {
        map.set(rec.id, rec.thread_name);
      }
    } catch { /* skip */ }
  }
  return map;
}

/** Enumerate <root>/YYYY/MM/DD directories (bounded depth, no symlink follow). */
function ListCodexDayDirs_(root) {
  const out = [];
  let years;
  try { years = readdirSync(root); } catch { return out; }
  for (const year of years) {
    if (!/^\d{4}$/.test(year)) continue;
    const year_dir = resolve(root, year);
    if (!IsDirectoryNoSymlink_(year_dir)) continue;
    let months;
    try { months = readdirSync(year_dir); } catch { continue; }
    for (const month of months) {
      if (!/^\d{2}$/.test(month)) continue;
      const month_dir = resolve(year_dir, month);
      if (!IsDirectoryNoSymlink_(month_dir)) continue;
      let days;
      try { days = readdirSync(month_dir); } catch { continue; }
      for (const day of days) {
        if (!/^\d{2}$/.test(day)) continue;
        const day_dir = resolve(month_dir, day);
        if (IsDirectoryNoSymlink_(day_dir)) out.push(day_dir);
      }
    }
  }
  return out;
}

/** Parse session_meta + first user message from a rollout head. */
function ParseCodexHead_(lines) {
  let id = "";
  let cwd = "";
  let first_user_text = "";
  for (const line of lines) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || typeof rec !== "object") continue;
    if (rec.type === "session_meta" && rec.payload && typeof rec.payload === "object") {
      if (typeof rec.payload.id === "string" && UUID_RE.test(rec.payload.id)) id = rec.payload.id;
      if (!cwd && typeof rec.payload.cwd === "string") cwd = rec.payload.cwd;
      continue;
    }
    if (!first_user_text && rec.type === "event_msg" && rec.payload
        && rec.payload.type === "user_message" && typeof rec.payload.message === "string") {
      first_user_text = rec.payload.message;
    }
    if (id && cwd && first_user_text) break;
  }
  if (!id) return null;
  return { id, cwd, first_user_text };
}
 /**
 * Scan Claude Code project dirs.
 * @param {string[]} claude_dirs — each is a ~/.claude (or EFFECTIVE_HOME/.claude) root
 * @param {SessionStore|null} session_store — for already_imported/deleted flags
 * @returns {Promise<{sessions: object[], truncated: boolean}>}
 */
export async function ScanClaudeCodeSessions_(claude_dirs, session_store = null) {
  const by_id = new Map();
  for (const claude_dir of claude_dirs || []) {
    const projects_dir = resolve(claude_dir, "projects");
    if (!existsSync(projects_dir)) continue;
    let project_dirs;
    try { project_dirs = readdirSync(projects_dir); } catch { continue; }
    for (const project_name of project_dirs) {
      const project_path = resolve(projects_dir, project_name);
      if (!IsDirectoryNoSymlink_(project_path)) continue;
      let entries;
      try { entries = readdirSync(project_path); } catch { continue; }
      for (const entry of entries) {
        if (!entry.endsWith(".jsonl")) continue;
        const id = entry.slice(0, -6);
        if (!UUID_RE.test(id)) continue;
        const file_path = resolve(project_path, entry);
        const st = IsFileNoSymlink_(file_path);
        if (!st || st.size === 0) continue;
        const parsed = ParseClaudeHead_(ReadHeadLines_(file_path), id);
        if (!parsed) continue;
        if (!parsed.saw_message && !IsResumableTranscript_(file_path)) continue;
        if (IsTempDirCwd_(parsed.cwd)) continue;
        const row = RowFromSource_(session_store, {
          id,
          name: parsed.name,
          workspace: parsed.cwd,
          updated_at: st.mtimeMs,
          read_only: false,
          source_path: file_path,
        });
        const prev = by_id.get(id);
        if (!prev || row.updated_at > prev.updated_at) by_id.set(id, row);
      }
    }
  }
  return SortCap_([...by_id.values()]);
}