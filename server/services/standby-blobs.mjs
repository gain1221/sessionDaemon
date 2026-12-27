// web/server/services/standby-blobs.mjs
//
// Content-addressed blobs (spec §4.3): long text — request originals, people's messages, briefings, working notes,
// digests — never rides inside events. It is written as a blob first and the event carries only the hash, so events
// stay small and so do the log segments. A blob is written once: temp file in the shard dir, fsync, rename over the
// final name, fsync the directory; the same content written twice is one file.
//
// Reading caps the bytes given out (plan m1-t2) and says so, so a consumer can tell a truncation from the real end.
// The module also carries WriteFileAtomic_, the same tmp → fsync → rename → fsync-dir discipline for the agent's
// small own files (agent.json, the owner-token hash): those are secrets and must never be half-written.

import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { RenameRetrying } from "./long-task-lock.mjs";
import { createHash, randomUUID } from "node:crypto";

export class BlobError extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;
export function IsValidBlobHash(v) {
  return typeof v === "string" && HEX64.test(v);
}

export function Sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// fsync a file; Windows only flushes through a handle that may write.
function SyncFile_(file) {
  const fd = openSync(file, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// fsync a directory; unsupported on some platforms (Windows cannot open one) — tolerated, real I/O errors are not.
function SyncDir_(dir) {
  const UNSUPPORTED = new Set(["EPERM", "EACCES", "EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
  let fd = null;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch (e) {
    if (!UNSUPPORTED.has(e?.code)) throw e;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Write text to a small agent-owned file atomically: temp file beside the target, fsync, rename, fsync the
 * directory the rename landed in. A crash leaves the old file or the new one — never a truncated JSON that the
 * loader cannot read. `mode` is 0600 for the agent's own files (a rewrite keeps the old mode otherwise).
 */
export function WriteFileAtomic_(file, text, mode) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // An existing dir keeps its old mode: harden it too (best effort on platforms without modes).
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(text, "utf8");
  let fd;
  try {
    fd = openSync(tmp, "w", mode);
    let offset = 0;
    while (offset < bytes.length) {
      const n = writeSync(fd, bytes, offset, bytes.length - offset);
      if (n <= 0) throw new BlobError(`failed to write temp file for ${file}`);
      offset += n;
    }
    try { chmodSync(tmp, mode); } catch { /* best effort: the platform may not support modes */ }
    fsyncSync(fd);
  } catch (e) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
  try { closeSync(fd); } catch { /* ignore */ }
  let renamed = false;
  try {
    RenameRetrying(tmp, file); // Windows: a reader or a scanner holding the file briefly refuses the rename (M8)
    renamed = true;
    try { chmodSync(file, mode); } catch { /* best effort, as above */ }
    SyncDir_(dir); // the rename's directory entry is what has to survive the crash, not just the bytes
  } catch (e) {
    if (!renamed) { try { unlinkSync(tmp); } catch { /* ignore */ } }
    throw e;
  }
}

/**
 * Write text as a blob. Returns the blob's hash. `paths` is an AgentPaths result (blob() gives the shard path).
 * Content is hashed here, not trusted from the caller.
 */
export function WriteBlob(paths, text) {
  if (typeof text !== "string") throw new BlobError("blob content must be a string");
  const hash = Sha256(text);
  const target = paths.blob(hash);
  const shard = dirname(target);
  // `mode` only applies at creation: a shard or blob written by an earlier build keeps its old mode without
  // these (review round-2: the pre-M5 lineage stayed world-readable on every write that replayed a blob).
  // Blob content is the requirements' and threads' actual text — the project writes its own files 0600.
  mkdirSync(shard, { recursive: true, mode: 0o700 });
  try { chmodSync(paths.blobs_dir, 0o700); } catch { /* best effort on platforms without modes */ }
  try { chmodSync(shard, 0o700); } catch { /* best effort, as above */ }
  if (existsSync(target) && statSync(target).isFile()) {
    try { chmodSync(target, 0o600); } catch { /* best effort, as above */ }
    return hash;
  }
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(text, "utf8");
  let fd;
  try {
    fd = openSync(tmp, "w", 0o600);
    let offset = 0;
    while (offset < bytes.length) {
      const n = writeSync(fd, bytes, offset, bytes.length - offset);
      if (n <= 0) throw new BlobError(`failed to write blob temp file for ${hash}`);
      offset += n;
    }
    fsyncSync(fd);
  } catch (e) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
  try { closeSync(fd); } catch { /* ignore */ }
  let renamed = false;
  try {
    RenameRetrying(tmp, target);
    renamed = true;
    SyncFile_(target);
    // The temp file and the target both live in the shard dir — that is the directory entry the rename changed.
    SyncDir_(dirname(target));
  } catch (e) {
    if (!renamed) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
    }
    throw e;
  }
  return hash;
}

/**
 * Read a blob by hash, capped. `max_bytes` defaults to 1 MiB; a read that hits the cap returns what it got and
 * `truncated: true` — never silently less than the whole.
 */
export function ReadBlob(paths, hash, { max_bytes = 1024 * 1024 } = {}) {
  if (!IsValidBlobHash(hash)) throw new BlobError(`invalid blob hash: ${JSON.stringify(hash)}`);
  let bytes;
  try {
    bytes = readFileSync(paths.blob(hash));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  return Capped_(hash, bytes, max_bytes);
}

/**
 * The same read, off the event loop (MR !810 review #30: the page's views render a whole thread's blobs per
 * request — synchronously that froze every session's PTY output and every other request meanwhile). Same
 * contract as ReadBlob — the cap, the truncation mark, null for an absent blob — over fs/promises.
 */
export async function ReadBlobAsync(paths, hash, { max_bytes = 1024 * 1024 } = {}) {
  if (!IsValidBlobHash(hash)) throw new BlobError(`invalid blob hash: ${JSON.stringify(hash)}`);
  let bytes;
  try {
    bytes = await readFile(paths.blob(hash));
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
  return Capped_(hash, bytes, max_bytes);
}

// The capped answer over bytes already read — the one rule both readers share.
function Capped_(hash, bytes, max_bytes) {
  if (bytes.length > max_bytes) {
    // Never cut a multi-byte character in half (review: the truncated read used to emit U+FFFD at the
    // boundary): back up over UTF-8 continuation bytes (10xxxxxx) to the character's lead byte.
    let end = max_bytes;
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
    return { hash, text: bytes.subarray(0, end).toString("utf8"), truncated: true, size: bytes.length };
  }
  return { hash, text: bytes.toString("utf8"), truncated: false, size: bytes.length };
}

/**
 * A text cut to at most `cap` UTF-8 bytes, never splitting a code point (a cut multi-byte character decodes to
 * U+FFFD, a cut surrogate pair to mojibake), with `marker` — whose bytes are reserved inside the cap — appended
 * when anything was cut. The one walk for both sides that cut a text for transport: the outbound's 64 KiB
 * comments and the GitLab reader's 16 KiB quotes each carried a private copy of it, and a change to one
 * boundary left the other drifting (review 810, round 2). Incremental: each code point is measured once.
 */
export function TruncateBytes(text, cap, marker = "") {
  const s = String(text ?? "");
  if (Buffer.byteLength(s, "utf8") <= cap) return s;
  const room = cap - Buffer.byteLength(marker, "utf8");
  const kept = [];
  let used = 0;
  for (const ch of s) {
    const bytes = Buffer.byteLength(ch, "utf8");
    if (used + bytes > room) break;
    kept.push(ch);
    used += bytes;
  }
  return kept.join("") + marker;
}
