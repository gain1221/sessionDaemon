// web/server/services/session-import.mjs
//
// Import transaction for external CLI sessions (spec 2026-11-11 §4.7).
//
// Import = scan → convert → Create/Update → structured.log append → (Claude
// Code) canonical transcript copy → broadcast. The source files are read-only
// throughout. A failure after Create rolls the record back WITHOUT a tombstone
// so the user can retry; the import is idempotent by source UUID.

import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  ScanClaudeCodeSessions_,
  ScanCodexSessions_,
} from "./session-import-scan.mjs";
import {
  ConvertClaudeCodeLines_,
  ConvertCodexLines_,
  CapEvents_,
  PrependImportNotice_,
  IMPORT_SOURCE_CLAUDE,
  IMPORT_SOURCE_CODEX,
} from "./session-import-convert.mjs";
import {
  CanonicalTranscriptPath_,
  CliTranscriptKeyPath_,
  CopyTranscriptToCanonical_,
  GetSessionCwd_,
  ProjectLookupRoots_,
} from "./session-utils.mjs";
import { IsResumableTranscript_ } from "./transcript-validator.mjs";
import { ResolveCreationEffort_ } from "./model-capabilities.mjs";
import { MakeSessionCreatedMessage } from "../protocol.mjs";
import { Broadcast } from "../utils/broadcast.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 256MB hard ceiling; above this even a truncated import is not attempted.
export const IMPORT_MAX_FILE_BYTES = 256 * 1024 * 1024;
// Above 128MB only the tail is parsed (spec §4.6); 64MB bounds the synchronous
// read so a 150-250MB transcript can never stall the main thread for tens of
// seconds or balloon the heap (review 2026-11-11 P1).
export const IMPORT_TRUNCATE_BYTES = 128 * 1024 * 1024;
export const IMPORT_TAIL_BYTES = 64 * 1024 * 1024;

/**
 * Read a transcript into JSONL lines, tail-bounded above the truncation
 * threshold. The first (possibly partial) line of a tail read is discarded.
 * Thresholds are injectable for tests.
 */
export function ReadTranscriptLines_(path, opts = {}) {
  const truncate_bytes = opts.truncate_bytes ?? IMPORT_TRUNCATE_BYTES;
  const tail_bytes = opts.tail_bytes ?? IMPORT_TAIL_BYTES;
  const size = statSync(path).size;
  if (size <= truncate_bytes) {
    return { lines: readFileSync(path, "utf8").split("\n"), truncated: false, size };
  }
  const text = ReadTailText_(path, size, tail_bytes);
  const first_nl = text.indexOf("\n");
  const body = first_nl === -1 ? text : text.slice(first_nl + 1);
  return { lines: body.split("\n"), truncated: true, size };
}

function ReadTailText_(path, size, tail_bytes) {
  const start = Math.max(0, size - tail_bytes);
  const len = size - start;
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    let offset = 0;
    while (offset < len) {
      const n = readSync(fd, buf, offset, len - offset, start + offset);
      if (n <= 0) break;
      offset += n;
    }
    return buf.subarray(0, offset).toString("utf8");
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
}
const KNOWN_SOURCES = new Set([IMPORT_SOURCE_CLAUDE, IMPORT_SOURCE_CODEX]);

export class SessionImportService {
  /**
   * @param {object} ctx — AppContext
   * @param {{claude_dirs: string[]}} opts — every ~/.claude root to scan
   */
  constructor(ctx, { claude_dirs = [] } = {}) {
    this.ctx = ctx;
    this.claude_dirs = Array.isArray(claude_dirs) ? claude_dirs : [claude_dirs];
    this.in_flight = new Set();
  }

  /** @returns {Promise<{source: string, sessions: object[], truncated: boolean}>} */
  async Scan(source) {
    if (source === IMPORT_SOURCE_CLAUDE) {
      const result = await ScanClaudeCodeSessions_(this.claude_dirs, this.ctx.session_store);
      return { source, ...result };
    }
    if (source === IMPORT_SOURCE_CODEX) {
      const result = await ScanCodexSessions_(this.ctx.config?.codex_sessions_root, this.ctx.session_store);
      return { source, ...result };
    }
    return { source, sessions: [], truncated: false };
  }

  /**
   * Import one session by source UUID. The path is always re-derived from a
   * fresh scan — client-supplied paths are never trusted.
   * @returns {Promise<{ok: true, session_id: string} | {ok: false, code: string}>}
   */
  async Import(source, id) {
    if (!KNOWN_SOURCES.has(source) || typeof id !== "string" || !UUID_RE.test(id)) {
      return { ok: false, code: "IMPORT_NOT_FOUND" };
    }
    if (this.in_flight.has(id)) return { ok: false, code: "IMPORT_IN_PROGRESS" };
    this.in_flight.add(id);
    try {
      const scan = await this.Scan(source);
      const row = scan.sessions.find((item) => item.id === id);
      if (!row) return { ok: false, code: "IMPORT_NOT_FOUND" };
      if (row.already_imported) return { ok: false, code: "IMPORT_EXISTS" };
      if (row.deleted) return { ok: false, code: "IMPORT_DELETED" };
      if (!row.source_path || !existsSync(row.source_path)) {
        return { ok: false, code: "IMPORT_NOT_FOUND" };
      }
      let size = 0;
      try { size = statSync(row.source_path).size; } catch { return { ok: false, code: "IMPORT_NOT_FOUND" }; }
      if (size > IMPORT_MAX_FILE_BYTES) return { ok: false, code: "IMPORT_TOO_LARGE" };

      const read = ReadTranscriptLines_(row.source_path);
      const opts = { session_id: id, last_active_at: row.updated_at, display_name: row.name };
      const converted = source === IMPORT_SOURCE_CLAUDE
        ? ConvertClaudeCodeLines_(read.lines, opts)
        : ConvertCodexLines_(read.lines, opts);
      let imported_events = converted.events;
      const capped = CapEvents_(imported_events, { session_id: id, import_source: source, last_active_at: row.updated_at });
      imported_events = capped.events;
      if (read.truncated && imported_events.length > 0) {
        imported_events = PrependImportNotice_(
          imported_events,
          { session_id: id, import_source: source, last_active_at: row.updated_at },
          `导入时截断：仅保留最近 ${Math.round(IMPORT_TAIL_BYTES / (1024 * 1024))}MB 内容`,
        );
      }
      if (imported_events.length === 0) return { ok: false, code: "IMPORT_EMPTY" };

      const workspace = converted.info.workspace || row.workspace || this.ctx.config?.default_workspace_root || process.cwd();
      const workspace_missing = !existsSync(workspace);

      const imported_created_at = converted.info.created_at ?? row.updated_at;
      let created = null;
      try {
        created = this.ctx.session_store.Create({
          id,
          name: converted.info.name || row.name,
          workspace,
          name_source: "user",
          created_at: imported_created_at,
          features: {
            bypass_permissions: true,
            model: "",
            thinking: "enabled",
            effort: ResolveCreationEffort_(this.ctx, ""),
            provider: "",
          },
        });
      } catch (err) {
        // Tombstone/collision raced the scan.
        return { ok: false, code: "IMPORT_EXISTS" };
      }

      try {
        this.ctx.session_store.Update(id, {
          status: "stopped",
          pid: null,
          last_active_at: row.updated_at,
          stopped_at: row.updated_at,
          name_source: "user",
          imported_from: source,
          read_only: false,
          workspace_missing,
          handoff: converted.handoff ?? null,
        });
        this.ctx.session_store.Flush();

        if (created.storage_gen !== "structured") {
          this.Rollback_(id);
          return { ok: false, code: "IMPORT_UNSUPPORTED_RENDER" };
        }

        try { this.ctx.session_storage?.EnsureSession?.(id); }
        catch (err) { console.warn(`[session-import] EnsureSession ${id} failed: ${err.message}`); }

        this.ctx.structured_storage.Append(id, imported_events);

        if (source === IMPORT_SOURCE_CLAUDE) {
          this.EnsureCanonicalTranscript_(id, workspace, row.source_path);
        }
      } catch (err) {
        this.Rollback_(id);
        throw err;
      }

      try {
        Broadcast(this.ctx, MakeSessionCreatedMessage(this.ctx.session_store.Get(id), this.ctx.config));
      } catch (err) {
        console.warn(`[session-import] broadcast ${id} failed: ${err.message}`);
      }
      console.log(`[session-import] imported ${source} session ${id}`);
      return { ok: true, session_id: id, draft: converted.handoff?.draft ?? "" };
    } finally {
      this.in_flight.delete(id);
    }
  }

  /**
   * Claude Code resume depends on `<id>.jsonl` living in the project dir the
   * CLI will probe for the session's cwd. Copy the source transcript there
   * (source untouched) unless a valid copy already exists.
   *
   * The target is derived from CliTranscriptKeyPath_ — the CLI's OWN key
   * (Windows: the session-cwd junction, POSIX: the real workspace). Writing to
   * the workspace key unconditionally is issue #69: on Windows the CLI never
   * looks there, so `--resume <id>` exits 1 with "No conversation found".
   */
  EnsureCanonicalTranscript_(id, workspace, source_path, { platform = process.platform } = {}) {
    const session_cwd = GetSessionCwd_(this.ctx, id, workspace);
    const cli_key = CliTranscriptKeyPath_(session_cwd, resolve(workspace), platform);
    const canonical = CanonicalTranscriptPath_(cli_key, ProjectLookupRoots_(this.ctx), id);
    if (!canonical) throw new Error(`cannot resolve canonical transcript path for ${id}`);
    if (resolve(source_path) === resolve(canonical)) return;
    if (existsSync(canonical) && IsResumableTranscript_(canonical)) return;
    if (!CopyTranscriptToCanonical_(source_path, canonical)) {
      throw new Error(`transcript copy failed for ${id}`);
    }
    // Land-and-verify: a partial/torn copy would leave the session silently
    // unresumable exactly like the bug we are fixing. Fail the import instead so
    // Rollback_ keeps it retryable.
    if (!IsResumableTranscript_(canonical)) {
      throw new Error(`transcript copy failed for ${id}`);
    }
  }

  /** Drop a half-imported record + storage so the import stays retryable. */
  Rollback_(id) {
    try { this.ctx.structured_storage?.CloseSession?.(id); } catch { /* ignore */ }
    try {
      if (typeof this.ctx.session_storage?.DeleteSession === "function") {
        this.ctx.session_storage.DeleteSession(id);
      } else if (this.ctx.config?.data_dir) {
        rmSync(join(this.ctx.config.data_dir, "sessions", id), { recursive: true, force: true });
      }
    } catch (err) {
      console.warn(`[session-import] rollback storage ${id} failed: ${err.message}`);
    }
    try { this.ctx.session_store.RemoveImported_(id); } catch (err) {
      console.warn(`[session-import] rollback record ${id} failed: ${err.message}`);
    }
  }
}