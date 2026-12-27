// web/server/services/frame-recovery.mjs
//
// Recover one atomic submit frame from a byte stream by the SAME rules the
// CLI's frame scanner applies (free-code `src/ink/parse-keypress.ts`
// `RouteAtomicFrames_`; spec 2026-12-13-atomic-submit-frame-v2-conpty §3.2,
// §3.6).
//
// This is the judgement behind the PTY fidelity probe
// (`scripts/pty-frame-probe.mjs`): the probe writes a frame into a real PTY on
// the local node, hands the bytes the child process actually received to
// `RecoverFrameFromStream_`, and reports whether the frame survived the
// terminal driver. "The driver keeps my bytes" is a per-platform property that
// cannot be assumed — Windows ConPTY strips bracketed-paste markers — so it is
// measured instead.
//
// Pure: no PTY, no timers, no state.

import { StringDecoder } from "node:string_decoder";

import {
  FRAME_OPENERS,
  Fnv1a32Hex_,
  ParseFrameHeader_,
} from "./submit-frame.mjs";

/**
 * Decode the chunks a child process received into one logical string. A
 * multi-byte UTF-8 character split across chunk boundaries is decoded
 * correctly (the CLI's stdin does the same through `setEncoding("utf8")`).
 *
 * @param {readonly (Buffer | string)[]} chunks
 * @returns {string}
 */
export function JoinChunks_(chunks) {
  const decoder = new StringDecoder("utf8");
  let out = "";
  for (const chunk of chunks) {
    out += decoder.write(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return out + decoder.end();
}

/**
 * Find the earliest complete frame opener at or after `from`.
 * @returns {{ index: number, opener: object } | null}
 */
function FindOpener_(stream, from) {
  let found = null;
  for (const opener of FRAME_OPENERS) {
    const index = stream.indexOf(opener.prefix, from);
    if (index >= 0 && (found === null || index < found.index)) found = { index, opener };
  }
  return found;
}

/**
 * Recover the first frame in `stream`.
 *
 * @param {string} stream the logical input stream, leading bytes allowed
 * @returns {{ version: number, ok: true, seq: number, submission_id: string, text: string }
 *   | { version: number, ok: false, reason: "header" | "incomplete" | "crc" | "end_marker" }
 *   | null} null when the stream contains no frame opener at all
 */
export function RecoverFrameFromStream_(stream) {
  const found = FindOpener_(stream, 0);
  if (found === null) return null;
  const { index, opener } = found;
  const version = opener.version;
  const header_start = index + opener.prefix.length - opener.magic.length;
  const header_end = stream.indexOf(">>", header_start + opener.magic.length);
  const parsed = header_end < 0 ? null : ParseFrameHeader_(stream.slice(header_start, header_end + 2), opener.magic);
  if (parsed === null) return { version, ok: false, reason: "header" };
  const payload_start = header_end + 2;
  if (stream.length - payload_start < parsed.len) return { version, ok: false, reason: "incomplete" };
  const text = stream.slice(payload_start, payload_start + parsed.len);
  if (opener.tail !== "" && !stream.startsWith(opener.tail, payload_start + parsed.len)) {
    return { version, ok: false, reason: "end_marker" };
  }
  if (Fnv1a32Hex_(text) !== parsed.crc) return { version, ok: false, reason: "crc" };
  return { version, ok: true, seq: parsed.seq, submission_id: parsed.submission_id, text };
}
