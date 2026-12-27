// web/server/history-scanner-pi.mjs
//
// Pure helpers for parsing pi session JSONL files. No FS, no I/O — kept
// separate from history-scanner.mjs so the sessionDae scan path stays
// byte-for-byte unchanged (iron rule) and these are trivially unit-testable.
//
// pi filename shape: <ISO-ts-dashes>_<uuidv7>.jsonl
//   ISO-ts-dashes = ISO timestamp with ':' AND '.' replaced by '-'
//   e.g. 2026-06-12T15-24-02-601Z_019ebc6e-dca9-7bf7-a300-fe131c049d30.jsonl
const PI_SESSION_FILE_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
// NOTE: UUIDv7 is 5 hyphen groups (8-4-4-4-12), NOT 6. Verified against real
// sample 019ebc6e-dca9-7bf7-a300-fe131c049d30. An off-by-one here makes
// IsPiSessionFile_ reject every real pi file and Scan() finds zero sessions.

/** True iff filename matches the pi session JSONL naming convention. */
export function IsPiSessionFile_(filename) {
  return typeof filename === "string" && PI_SESSION_FILE_RE.test(filename);
}

/**
 * Parse the first line of a pi session JSONL (the SessionHeader).
 * Returns {id, cwd, timestamp} or null if the line is not a valid header.
 * timestamp is the raw ISO string from the header; callers convert to ms.
 */
export function ParsePiSessionHeader_(line) {
  try {
    const obj = JSON.parse(line);
    if (!obj || obj.type !== "session") return null;
    if (typeof obj.id !== "string" || typeof obj.cwd !== "string" || typeof obj.timestamp !== "string") return null;
    return { id: obj.id, cwd: obj.cwd, timestamp: obj.timestamp };
  } catch {
    return null;
  }
}

/**
 * Extract the best display name from already-JSON-parsed entry objects.
 * Priority: latest SessionInfoEntry.name → first user message text → session-<uuid8>.
 * `entries` is an array of parsed objects (caller does JSON.parse per line).
 * `fallback_id` is the session uuid (used for the session-<uuid8> fallback).
 */
export function ExtractPiName_(entries, fallback_id) {
  let name = null;
  let first_user_text = null;
  for (const obj of entries) {
    if (!obj || typeof obj !== "object") continue;
    // latest session_info.name wins (later lines overwrite earlier)
    if (obj.type === "session_info" && typeof obj.name === "string" && obj.name.trim()) {
      name = obj.name;
    }
    // first user message text (content may be string or array of {type,text})
    if (first_user_text === null && obj.type === "message" && obj.message &&
        obj.message.role === "user") {
      const content = obj.message.content;
      if (typeof content === "string") {
        first_user_text = content.trim();
      } else if (Array.isArray(content)) {
        for (const c of content) {
          if (c && c.type === "text" && typeof c.text === "string" && c.text.trim()) {
            first_user_text = c.text.trim();
            break;
          }
        }
      }
    }
  }
  if (name) return name;
  if (first_user_text) {
    return first_user_text.substring(0, 50) + (first_user_text.length > 50 ? "..." : "");
  }
  const short = (fallback_id && typeof fallback_id === "string") ? fallback_id.substring(0, 8) : "unknown";
  return `session-${short}`;
}

/**
 * Extract the uuidv7 segment from a pi session filename.
 * Returns lowercase uuid string, or "" if the filename is not a pi file.
 * FS-free — used by ScanDirectory and restore-time re-validation to locate
 * a pi conversation file by UUID across sanitized-cwd subdirs.
 */
export function PiSessionIdFromFilename_(filename) {
  if (typeof filename !== "string") return "";
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(filename);
  return m ? m[2].toLowerCase() : "";
}
