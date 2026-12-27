// web/server/services/session-transcript.mjs
//
// Pure helpers for discovering and parsing a CLI session's per-session JSONL
// transcript on disk. No LLM, no ctx — just filesystem + stream parsing.
//
// The CLI writes one JSONL file per conversation under
// ~/.claude/projects/<sanitized-workspace>/<session_id>.jsonl. We reuse
// FindCliProjectDir_ from session-utils so the prefix/hash-suffix encoding
// stays consistent with LazyRespawn/HasCliConversation_.

import { createReadStream, existsSync, readdirSync, lstatSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { FindCliProjectDir_ } from "./session-utils.mjs";

// UUID-shape guard for session_id. Defense-in-depth: session_id originates
// from server-generated UUIDs, but interpolating it into a path without
// validation would let a crafted "../foo" escape the project dir via resolve().
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Extract the trailing UUID from a pi transcript filename
 *  (`<timestamp>_<uuid>.jsonl`). Returns lowercase uuid or null. Mirrors
 *  history-scanner's PiSessionIdFromFilename_ so the two lookups agree. */
function PiSessionIdFromFilename_(name) {
  const m = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(name);
  return m ? m[0].toLowerCase() : null;
}

/** Locate a pi conversation file by UUID across sanitized-cwd subdirs under
 *  pi_root. Reused from history-scanner's FindPiSessionOnDisk_ shape. Returns
 *  absolute path or null. Symlinks (dirs + leaves) are rejected. */
function FindPiSessionOnDisk_(pi_root, session_id) {
  if (!pi_root || !session_id) return null;
  const target = String(session_id).toLowerCase();
  let cwd_dirs;
  try { cwd_dirs = readdirSync(pi_root); } catch { return null; }
  for (const cwd_dir of cwd_dirs) {
    const cwd_path = resolve(pi_root, cwd_dir);
    let st;
    try { st = lstatSync(cwd_path); } catch { continue; }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    let files;
    try { files = readdirSync(cwd_path); } catch { continue; }
    for (const f of files) {
      if (PiSessionIdFromFilename_(f) !== target) continue;
      const file_path = resolve(cwd_path, f);
      let fst;
      try { fst = lstatSync(file_path); } catch { continue; }
      if (!fst.isFile() || fst.isSymbolicLink()) continue;
      return file_path;
    }
  }
  return null;
}

/**
 * Resolve the CLI JSONL transcript path for a session.
 * Returns the absolute path if both the project dir and the JSONL file exist,
 * or null otherwise.
 *
 * @param {string} workspace — absolute workspace path (the value stored on the
 *                             session record).
 * @param {string} session_id — web session UUID; matches the JSONL filename
 *                              when the PTY was launched with --session-id.
 * @param {object} [opts]
 * @param {string} [opts.base_dir] — override for the projects root (defaults to
 *                                   ~/.claude/projects). Tests inject a tmpdir
 *                                   here so production callers stay unchanged.
 * @returns {string|null}
 */
export function LookupSessionJsonl_(workspace, session_id, opts = {}) {
  if (!workspace || !session_id) return null;
  if (!UUID_RE.test(session_id)) return null;
  // pi backend: transcripts live under ~/.pi/agent/sessions/<sanitized-cwd>/
  // as <timestamp>_<uuid>.jsonl (NOT ~/.claude/projects/...). The pi CLI
  // owns this layout; we locate the file by UUID across cwd subdirs.
  if (opts.backend === "pi") {
    const pi_root = opts.base_dir || join(homedir(), ".pi", "agent", "sessions");
    return FindPiSessionOnDisk_(pi_root, session_id);
  }
  const base_dir = opts.base_dir || join(homedir(), ".claude", "projects");
  const project_dir = FindCliProjectDir_(base_dir, workspace);
  if (!project_dir) return null;
  const jsonl_path = resolve(project_dir, `${session_id}.jsonl`);
  if (!existsSync(jsonl_path)) return null;
  return jsonl_path;
}

/**
 * Pull the text out of a user message's content, normalizing the two shapes
 * the CLI writes:
 *   1. content is a string → use directly.
 *   2. content is an array → concatenate text from {type:"text", text}
 *      blocks; SKIP entirely if any {type:"tool_result"} block is present
 *      (those lines are tool replies, NOT human turns).
 * Returns null when the line should be ignored.
 */
function ExtractUserText_(content) {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (!Array.isArray(content)) return null;
  // Hard exclude: any tool_result block disqualifies the whole line.
  for (const block of content) {
    if (block && typeof block === "object" && block.type === "tool_result") {
      return null;
    }
  }
  const parts = [];
  for (const block of content) {
    if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  if (parts.length === 0) return null;
  const joined = parts.join("\n").trim();
  return joined.length > 0 ? joined : null;
}

/**
 * Pull a flat text rendering out of an assistant message's content for the
 * messages_tail. Joins text blocks and ignores thinking/tool_use blocks. Falls
 * back to an empty string rather than null because assistant turns are kept
 * as context even when they only contained tool calls.
 */
function ExtractAssistantText_(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

/**
 * Stream-read the JSONL file and return summary stats plus a tail slice.
 *
 * Mirrors the line-by-line createReadStream + readline.createInterface pattern
 * in history-scanner.mjs#ExtractFirstPrompt_ so we never buffer the whole file.
 * Malformed lines are silently skipped.
 *
 * @param {string} jsonl_path
 * @param {object} [opts]
 * @param {number} [opts.tail_k=20]            — number of trailing qualifying
 *                                                user turns whose adjacent
 *                                                assistant turns we keep.
 * @param {number} [opts.max_chars_per_msg=4096] — truncation cap per message.
 * @returns {Promise<{user_msg_count:number, total_user_chars:number,
 *                    total_assistant_chars:number,
 *                    messages_tail:Array<{role:string, content:string}>}>}
 */
export function ReadSessionTranscript_(jsonl_path, opts = {}) {
  const tail_k = opts.tail_k ?? 20;
  const max_chars_per_msg = opts.max_chars_per_msg ?? 4096;
  const is_pi = opts.backend === "pi";

  return new Promise((resolve_p) => {
    const all_turns = []; // {role:"user"|"assistant", content:string, is_qualifying_user:boolean}
    let user_msg_count = 0;
    let total_user_chars = 0;
    let total_assistant_chars = 0;

    const stream = createReadStream(jsonl_path, { encoding: "utf-8" });
    const rl = createInterface({ input: stream });

    rl.on("line", (line) => {
      if (!line) return;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        return; // malformed line — skip
      }
      if (!obj || typeof obj !== "object") return;
      // sessionDae writes {type:"user"|"assistant", message:{role,content}};
      // pi writes {type:"message", message:{role,content}}. Normalize the role
      // detection so both backends feed the same gate/title pipeline.
      let role;
      let content;
      if (is_pi) {
        if (obj.type !== "message") return; // session/model_change/… — skip
        const msg = obj.message || {};
        role = typeof msg.role === "string" ? msg.role : "";
        content = msg.content;
      } else {
        const msg = obj.message || {};
        content = msg.content;
        if (obj.type === "user") role = "user";
        else if (obj.type === "assistant") role = "assistant";
      }
      if (role === "user") {
        const text = ExtractUserText_(content);
        if (text === null) return; // tool_result or empty — not a human turn
        user_msg_count += 1;
        total_user_chars += text.length;
        all_turns.push({ role: "user", content: text, is_qualifying_user: true });
      } else if (role === "assistant") {
        const text = ExtractAssistantText_(content);
        total_assistant_chars += text.length;
        all_turns.push({ role: "assistant", content: text, is_qualifying_user: false });
      }
    });

    rl.on("close", () => finalize());
    rl.on("error", () => finalize());
    stream.on("error", () => finalize());

    let done = false;
    function finalize() {
      if (done) return;
      done = true;

      // Walk from the end to find the index of the (tail_k)th-from-last
      // qualifying user turn — we keep everything from there onward.
      let kept_users = 0;
      let start_idx = 0;
      for (let i = all_turns.length - 1; i >= 0; i--) {
        if (all_turns[i].is_qualifying_user) {
          kept_users += 1;
          if (kept_users >= tail_k) {
            start_idx = i;
            break;
          }
        }
      }

      const messages_tail = [];
      for (let i = start_idx; i < all_turns.length; i++) {
        const turn = all_turns[i];
        let content = turn.content;
        if (content.length > max_chars_per_msg) {
          content = content.slice(0, max_chars_per_msg);
        }
        messages_tail.push({ role: turn.role, content });
      }

      resolve_p({ user_msg_count, total_user_chars, total_assistant_chars, messages_tail });
    }
  });
}
