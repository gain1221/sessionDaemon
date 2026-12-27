// web/server/services/shell-output.mjs
//
// Bubble shells panel output reader (spec 2026-10-15 bubble-shells-entry
// §5.2). Reads a bounded byte range of one shell's output file.
//
// Security boundary: the client sends ONLY (session_id, task_id, offset).
// The path comes from the server's shells cache (the CLI's own state file),
// and is accepted only if it still looks like the CLI task-output layout:
//   - task_id matches the CLI generateTaskId alphabet (no path chars)
//   - basename === `${task_id}.output` and parent dir name === "tasks",
//     both before AND after realpath (a symlink cannot escape)
//   - the target is a regular file
// Anything else → { error: "unavailable" }. A vanished file → "gone".
// Never throws.

import { open, realpath, lstat } from "node:fs/promises";
import { basename, dirname } from "node:path";

export const SHELL_OUTPUT_CHUNK = 64 * 1024;
export const TASK_ID_RE = /^[a-z0-9]{1,32}$/;

function LooksLikeTaskOutput_(p, task_id) {
  return basename(p) === `${task_id}.output` && basename(dirname(p)) === "tasks";
}

/** Largest n' <= n such that buf[0, n') ends on a complete UTF-8 char. */
export function Utf8SafeEnd_(buf, n) {
  let i = n - 1;
  let cont = 0;
  while (i >= 0 && cont < 3 && (buf[i] & 0xc0) === 0x80) { i--; cont++; }
  if (i < 0) return n;
  const lead = buf[i];
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return n - i >= need ? n : i;
}

function ErrCode_(err) {
  return err && typeof err === "object" && "code" in err ? err.code : undefined;
}

/**
 * @returns {Promise<{offset:number,next_offset:number,data:string,size:number,head_truncated:boolean}|{error:"unavailable"|"gone"}>}
 */
export async function ReadShellOutput_(ctx, sid, task_id, offset) {
  if (typeof task_id !== "string" || !TASK_ID_RE.test(task_id)) return { error: "unavailable" };
  const path = ctx.shell_state?.GetOutputPath_(sid, task_id);
  if (typeof path !== "string" || !LooksLikeTaskOutput_(path, task_id)) return { error: "unavailable" };
  let fh;
  try {
    const real = await realpath(path);
    if (!LooksLikeTaskOutput_(real, task_id)) return { error: "unavailable" };
    const st = await lstat(real);
    if (!st.isFile()) return { error: "unavailable" };
    const size = st.size;
    let start;
    if (typeof offset !== "number" || !Number.isFinite(offset) || offset < 0) {
      start = Math.max(0, size - SHELL_OUTPUT_CHUNK); // tail read
    } else if (offset > size) {
      start = 0; // file shrank/was replaced — restart from the top
    } else {
      start = Math.floor(offset);
    }
    const len = Math.min(SHELL_OUTPUT_CHUNK, size - start);
    let data = "";
    let read = 0;
    if (len > 0) {
      fh = await open(real, "r");
      const buf = Buffer.alloc(len);
      ({ bytesRead: read } = await fh.read(buf, 0, len, start));
      // Never split a UTF-8 sequence at the chunk END: back off to the
      // last lead byte so the next incremental read re-reads it whole.
      read = Utf8SafeEnd_(buf, read);
      data = buf.subarray(0, read).toString("utf8");
    }
    return { offset: start, next_offset: start + read, data, size, head_truncated: start > 0 };
  } catch (err) {
    return { error: ErrCode_(err) === "ENOENT" ? "gone" : "unavailable" };
  } finally {
    try { await fh?.close(); } catch { /* ignore */ }
  }
}
