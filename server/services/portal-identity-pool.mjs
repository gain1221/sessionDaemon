// sessionDae/server/services/portal-identity-pool.mjs
//
// Portal 模式多用户身份池：按 email 存取加密后的 portal 身份记录。

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { KeyId_ } from "./portal-master-key.mjs";

export const PORTAL_IDENTITY_VERSION = 1;
// blob 格式：版本 1 = [1][nonce 12][密文][tag 16]；版本 2 在版本字节后带 12 字节密钥编号
// （I15）。版本 1 的文件始终可读。
//
// 只有在轮换密钥期间（声明了上一把密钥）才写版本 2、并把读到的文件改写成版本 2。没有轮换时
// 继续读写版本 1：这个版本之前的代码不认识版本 2，升级后如果回滚到旧版本，版本 2 的身份
// 文件会被旧版本当成损坏并在下次登录时重新生成。
const BLOB_VERSION_LEGACY = 1;
const BLOB_VERSION = 2;
const KEY_ID_LENGTH = 12;
const HEADER_LENGTH = 1 + KEY_ID_LENGTH;
const OWNER_ONLY_MODE = 0o600;
const OWNER_ONLY_DIR_MODE = 0o700;

export function PortalIdentityPoolRoot_(home_dir) {
  return join(home_dir, ".sessionDae", "portal", "identities");
}

export function PortalIdentityIndexPath_(home_dir) {
  return join(home_dir, ".sessionDae", "portal", "index.json");
}

export function BlobPathForEmail_(home_dir, email) {
  return join(PortalIdentityPoolRoot_(home_dir), createHash("sha256").update(email).digest("hex") + ".bin");
}

function EncryptBlob_(plain, master_key, key_id = null) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", master_key, nonce);
  const pt = Buffer.from(JSON.stringify(plain), "utf8");
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  if (key_id === null) return Buffer.concat([Buffer.from([BLOB_VERSION_LEGACY]), nonce, ct, tag]);
  return Buffer.concat([Buffer.from([BLOB_VERSION]), Buffer.from(key_id, "ascii"), nonce, ct, tag]);
}

function DecryptWithKey_(buf, offset, key) {
  const nonce = buf.subarray(offset, offset + 12);
  const tag = buf.subarray(buf.length - 16);
  const ct = buf.subarray(offset + 12, buf.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(pt.toString("utf8"));
}

/**
 * 解密 blob。keys 是密钥环：[{key, key_id}]，第一把是当前密钥。
 * 带密钥编号的 blob 只用那一把密钥；版本 1 的 blob 依次尝试。
 * @returns {{plain: object, key_id: string, version: number}}
 */
function DecryptBlob_(buf, keys) {
  if (buf.length < HEADER_LENGTH + 12 + 16) throw new Error("portal-identity-pool: blob too short");
  if (buf[0] !== BLOB_VERSION && buf[0] !== BLOB_VERSION_LEGACY) {
    throw new Error(`portal-identity-pool: unknown blob version ${buf[0]}`);
  }
  if (buf[0] === BLOB_VERSION) {
    const key_id = buf.subarray(1, HEADER_LENGTH).toString("ascii");
    const entry = keys.find((candidate) => candidate.key_id === key_id);
    if (!entry) throw new Error(`portal-identity-pool: blob was encrypted with unknown key ${key_id}`);
    return { plain: DecryptWithKey_(buf, HEADER_LENGTH, entry.key), key_id, version: BLOB_VERSION };
  }
  let last_error = null;
  for (const entry of keys) {
    try {
      return { plain: DecryptWithKey_(buf, 1, entry.key), key_id: entry.key_id, version: BLOB_VERSION_LEGACY };
    } catch (err) {
      last_error = err;
    }
  }
  throw last_error ?? new Error("portal-identity-pool: no key available");
}

// Atomic write for binary blob — crash mid-write must not leave a half-written
// blob on disk (would silently lose the identity, violating the project rule
// that no change may cause identity/session loss). Mirrors the pattern in
// relay-device-credential-store.mjs' AtomicWriteJson_, ported to Buffer input.
// `expected`：只有当目标文件此刻的内容仍等于它时才改名覆盖（用于读后改写：期间别的进程
// 写入了更新的内容就不覆盖）。返回是否完成了替换。
function AtomicWriteBlob_(path, buf, expected = null) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  try { chmodSync(dir, OWNER_ONLY_DIR_MODE); } catch { /* best effort */ }
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "w", OWNER_ONLY_MODE);
    let off = 0;
    while (off < buf.length) {
      const n = writeSync(fd, buf, off, buf.length - off);
      if (n <= 0) throw new Error("portal-identity-pool: write failed");
      off += n;
    }
    try { chmodSync(tmp, OWNER_ONLY_MODE); } catch { /* best effort */ }
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
  try { closeSync(fd); } catch {}
  try {
    if (expected !== null) {
      let current = null;
      try { current = readFileSync(path); } catch { /* 目标已不存在：不覆盖 */ }
      if (current === null || !current.equals(expected)) {
        try { unlinkSync(tmp); } catch {}
        return false;
      }
    }
    renameSync(tmp, path);
    try { chmodSync(path, OWNER_ONLY_MODE); } catch { /* best effort */ }
    return true;
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

function AtomicWriteJsonString_(path, str) {
  AtomicWriteBlob_(path, Buffer.from(str, "utf8"));
}

export function NewPortalIdentityPool({ home_dir, master_key, previous_key = null, write_blob = AtomicWriteBlob_, read_blob = readFileSync }) {
  if (typeof home_dir !== "string" || home_dir.length === 0) {
    throw new Error("PortalIdentityPool: home_dir required");
  }
  if (!Buffer.isBuffer(master_key) || master_key.length !== 32) {
    throw new Error("PortalIdentityPool: master_key must be 32-byte Buffer");
  }
  if (previous_key !== null && (!Buffer.isBuffer(previous_key) || previous_key.length !== 32)) {
    throw new Error("PortalIdentityPool: previous_key must be a 32-byte Buffer or null");
  }
  const current_id_ = KeyId_(master_key);
  const versioned_ = previous_key !== null && KeyId_(previous_key) !== current_id_;
  const keys_ = [
    { key: master_key, key_id: current_id_ },
    ...(previous_key && KeyId_(previous_key) !== current_id_ ? [{ key: previous_key, key_id: KeyId_(previous_key) }] : []),
  ];
  const root_ = PortalIdentityPoolRoot_(home_dir);
  const idx_dir_ = dirname(PortalIdentityIndexPath_(home_dir));

  /**
   * 轮换期间读一个 blob：不是用当前密钥加密的（或还是版本 1）就用当前密钥重写成版本 2。
   * 改写以「读到的内容」为准：写完临时文件后、改名之前再读一次目标文件，内容变过（例如
   * 一次登录写入了新的凭证）就放弃改写，不覆盖更新的内容。这次读取的结果照常返回。
   */
  function LoadBlob_(path, what) {
    const buf = read_blob(path);
    const { plain, key_id, version } = DecryptBlob_(buf, keys_);
    if (versioned_ && (version !== BLOB_VERSION || key_id !== current_id_)) {
      try {
        write_blob(path, EncryptBlob_(plain, master_key, current_id_), buf);
      } catch (err) {
        console.warn(`[portal-identity-pool] could not re-encrypt ${what} under the current key:`, err?.message || err);
      }
    }
    return plain;
  }

  function EnsureRoot_() {
    if (!existsSync(root_)) mkdirSync(root_, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
    try { chmodSync(root_, OWNER_ONLY_DIR_MODE); } catch { /* best effort */ }
  }

  function RebuildIndex_() {
    try {
      const list = ListIdentities();
      const idx = { version: PORTAL_IDENTITY_VERSION, identities: list };
      const idx_path = PortalIdentityIndexPath_(home_dir);
      if (!existsSync(idx_dir_)) mkdirSync(idx_dir_, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
      try { chmodSync(idx_dir_, OWNER_ONLY_DIR_MODE); } catch { /* best effort */ }
      AtomicWriteJsonString_(idx_path, JSON.stringify(idx, null, 2));
    } catch (e) {
      console.warn("[portal-identity-pool] index rebuild failed:", e?.message || e);
    }
  }

  function UpsertIdentity(plain) {
    if (typeof plain?.email !== "string" || plain.email.length === 0) {
      throw new Error("PortalIdentityPool: email required");
    }
    EnsureRoot_();
    const blob = EncryptBlob_(plain, master_key, versioned_ ? current_id_ : null);
    const path = BlobPathForEmail_(home_dir, plain.email);
    AtomicWriteBlob_(path, blob);
    RebuildIndex_();
    return { ok: true };
  }

  function GetIdentity(email) {
    const path = BlobPathForEmail_(home_dir, email);
    if (!existsSync(path)) return null;
    try {
      return LoadBlob_(path, "identity blob");
    } catch (e) {
      const email_hash = createHash("sha256").update(email).digest("hex").slice(0, 16);
      console.warn(`[portal-identity-pool] decrypt failed for ${email_hash}:`, e?.message || e);
      return null;
    }
  }

  function DeleteIdentity(email) {
    const path = BlobPathForEmail_(home_dir, email);
    let removed = false;
    if (existsSync(path)) {
      rmSync(path, { force: true });
      removed = true;
    }
    RebuildIndex_();
    return removed;
  }

  function ListIdentities() {
    if (!existsSync(root_)) return [];
    const out = [];
    for (const f of readdirSync(root_)) {
      if (!f.endsWith(".bin")) continue;
      try {
        const plain = LoadBlob_(join(root_, f), "identity blob");
        out.push({
          email: plain.email,
          account_id: plain.account_id,
          machine_id: plain.machine_id,
          created_at_ms: plain.created_at_ms,
          last_login_ms: plain.last_login_ms,
        });
      } catch { /* skip corrupt blob */ }
    }
    return out;
  }

  return {
    UpsertIdentity,
    GetIdentity,
    DeleteIdentity,
    ListIdentities,
    RebuildIndex_,
    _EncryptBlobForTest: EncryptBlob_,
    _DecryptBlobForTest: (buf, key) => DecryptBlob_(buf, [{ key, key_id: KeyId_(key) }]).plain,
    _KEY_ID_LENGTH: KEY_ID_LENGTH,
  };
}
