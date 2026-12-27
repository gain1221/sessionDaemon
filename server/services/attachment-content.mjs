// sessionDae/server/services/attachment-content.mjs
//
// 附件内容读取/解码辅助：把已登记附件投影为文本或可预览内容（供会话气泡与文件预览使用）。

import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, statSync, constants, realpathSync } from "node:fs";
import { sep } from "node:path";

// Each in-flight upload retains only a SHA state. Resume after eviction,
// process restart or offset rewind rebuilds the prefix in bounded blocks.
const partials = new Map();
function prefixHash(path, length) {
  const hash = createHash("sha256");
  if (!length) return hash;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buf = Buffer.allocUnsafe(Math.min(length, 256 * 1024));
    let pos = 0;
    while (pos < length) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, length-pos), pos);
      if (!n) throw Error("Unexpected end of attachment");
      hash.update(buf.subarray(0,n));
      pos += n;
    }
    return hash;
  } finally { closeSync(fd); }
}

export function hashChunk(path, offset, body, received, final) {
  const prev = partials.get(path);
  partials.delete(path);
  const stat = statSync(path);
  const aligned = received === offset + body.length;
  const hash = !aligned ? prefixHash(path, received)
    : prev && prev.offset === offset && prev.ino === stat.ino ? prev.hash
    : prefixHash(path, offset);
  if (aligned) hash.update(body);
  if (final) return hash.digest("hex");
  if (partials.size >= 256) partials.delete(partials.keys().next().value);
  partials.set(path, {hash, offset:received, ino:stat.ino});
}

export function contentOf(dir, path, entry) {
  try {
    if (!realpathSync(path).startsWith(realpathSync(dir) + sep)) return;
    const stat = statSync(path);
    if (!stat.isFile() || stat.size !== entry.size) return;
    if (entry.sha256 && entry.content_mtime === stat.mtimeMs) return entry.sha256;
    return prefixHash(path, entry.size).digest("hex");
  } catch { return undefined; }
}
