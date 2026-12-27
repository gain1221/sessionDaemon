// web/server/services/transcript-validator.mjs
//
// Single source of truth for "is this jsonl a resumable conversation?"
// Used by transcript-mirror (D1: what to snapshot) and LazyRespawn (D3:
// whether to heal before --resume). See spec
// docs/superpowers/specs/2026-06-07-session-never-lose-design.md §3.
//
// RESUMABLE iff the file holds >= 1 real conversation message record
// (type "user"/"assistant" WITH a .message payload). Metadata-only records
// (last-prompt / pr-link / summary / system / ...) do NOT count -- the
// 419-byte stub that destroyed session 80416fad had exactly those and zero
// messages. Structural, NOT size-based: /compact legitimately shrinks the
// file while keeping it resumable.

import { existsSync, readFileSync } from "node:fs";

// Verified against a live 9.6MB transcript: only user/assistant records carry
// a .message; every other type (system, queue-operation, last-prompt, pr-link,
// file-history-snapshot, attribution-snapshot, summary) does not.
const MESSAGE_TYPES = new Set(["user", "assistant"]);

/**
 * Count real conversation message records in raw jsonl TEXT.
 * Tolerant of a truncated final line: unparseable lines are skipped, never
 * throw. Never mutates anything.
 * @param {string} text
 * @returns {number}
 */
export function CountMessageRecords_(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  let count = 0;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rec;
    try {
      rec = JSON.parse(trimmed);
    } catch {
      continue; // partial / truncated line — skip
    }
    if (rec && typeof rec === "object" && MESSAGE_TYPES.has(rec.type) && rec.message) {
      count += 1;
    }
  }
  return count;
}

/**
 * True iff the file at `file_path` is a resumable transcript (>=1 message).
 * Missing / unreadable / empty / stub → false. Read-only.
 * @param {string} file_path
 * @returns {boolean}
 */
export function IsResumableTranscript_(file_path) {
  if (!file_path || !existsSync(file_path)) return false;
  let text;
  try {
    text = readFileSync(file_path, "utf8");
  } catch {
    return false;
  }
  return CountMessageRecords_(text) >= 1;
}
