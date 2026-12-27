// web/server/services/machine-identity.mjs
//
// The THREE local identity files this machine owns, in one place:
//
//   machine-id    — UUID registered as `Machine.id` on the relay (GLOBAL PK)
//   machine-key   — 32-byte AES-256-GCM DEK sealing machine metadata/sessions
//   access.key    — nacl box keypair (publicKey published to the relay; peers
//                   seal their DEKs to it, so it can decrypt their envelopes)
//
// They live in the same directory (~/.sessionDae by default), which means
// ANY way of copying a home directory — cloning a container image, sharing a
// volume, handing over a dev box — copies all three together. On 2026-11-23 a
// container copied from another user arrived with a foreign machine-id, and
// because that id is a GLOBAL primary key the relay rejected every
// registration with a 500 that the client retried forever.
//
// Rotating only `machine-id` would fix the visible symptom and leave the real
// hole open: the inherited `access.key` is a recipient on the original owner's
// DEK envelopes, so whoever holds it can decrypt their peers' data. Rotation
// therefore always replaces all three, and always BACKS UP the old files
// (`*.pre-rebind-<iso>`) instead of deleting them — the old material may still
// be the only copy of something and the iron rule is "never lose data".
//
// Rotation is only ever triggered by a CONFIRMED relay verdict
// (409 MACHINE_ID_CONFLICT). Heuristics (hostname / file mtime / cgroup
// fingerprints) are deliberately absent: a k8s pod restart changes all of them
// and rotating on that basis would strand the real row and detach sessions.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { homedir as OsHomedir, hostname as OsHostname } from "node:os";
import { join as PathJoin } from "node:path";
import { createRequire } from "node:module";

// tweetnacl is a CommonJS dep — same loader pattern as relay-machine-client.mjs
// and node-view-decrypt.mjs.
const require_ = createRequire(import.meta.url);

let _nacl = null;
function Nacl_() {
  if (!_nacl) _nacl = require_("tweetnacl");
  return _nacl;
}

/** `~/.sessionDae`, honouring the same override every sibling service uses. */
export function HappyDir_(home_dir) {
  return process.env.SESSIONDAE_WEB_HOME_DIR || PathJoin(home_dir || OsHomedir(), ".sessionDae");
}

export function MachineIdPath_(home_dir) {
  return PathJoin(HappyDir_(home_dir), "machine-id");
}
export function MachineKeyPath_(home_dir) {
  return PathJoin(HappyDir_(home_dir), "machine-key");
}
export function AccessKeyPath_(home_dir) {
  return PathJoin(HappyDir_(home_dir), "access.key");
}
export function MachineMetaPath_(home_dir) {
  return PathJoin(HappyDir_(home_dir), "machine-id.meta.json");
}

// The three files rotation must move together. Order matters only for the
// backup suffix (they all share one timestamp).
const IDENTITY_FILES_ = ["machine-id", "machine-key", "access.key"];

function ReadMachineId_(home_dir) {
  try {
    const raw = readFileSync(MachineIdPath_(home_dir), "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function ReadMachineKey_(home_dir) {
  try {
    const key = Buffer.from(readFileSync(MachineKeyPath_(home_dir), "utf8").trim(), "base64");
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

function ReadAccessKey_(home_dir) {
  try {
    const parsed = JSON.parse(readFileSync(AccessKeyPath_(home_dir), "utf8"));
    const publicKey = Buffer.from(parsed.publicKey, "base64");
    const secretKey = Buffer.from(parsed.secretKey, "base64");
    if (publicKey.length !== 32 || secretKey.length !== 32) return null;
    return { publicKey, secretKey };
  } catch {
    return null;
  }
}

/**
 * Read the on-disk identity WITHOUT creating anything. Missing / corrupt
 * entries come back as null so callers can decide whether to create them.
 *
 * @returns {{ machine_id: string|null, machine_key: Buffer|null,
 *             access_keypair: {publicKey: Buffer, secretKey: Buffer}|null }}
 */
export function ReadIdentity_({ home_dir } = {}) {
  return {
    machine_id: ReadMachineId_(home_dir),
    machine_key: ReadMachineKey_(home_dir),
    access_keypair: ReadAccessKey_(home_dir),
  };
}

function WriteMachineId_(home_dir, id) {
  try {
    mkdirSync(HappyDir_(home_dir), { recursive: true, mode: 0o700 });
    writeFileSync(MachineIdPath_(home_dir), id, { mode: 0o600 });
  } catch (e) {
    console.warn("[machine-identity] machine-id write failed:", e?.message || e);
  }
}

function WriteMachineKey_(home_dir, key) {
  try {
    mkdirSync(HappyDir_(home_dir), { recursive: true, mode: 0o700 });
    writeFileSync(MachineKeyPath_(home_dir), key.toString("base64"), { mode: 0o600 });
  } catch (e) {
    console.warn("[machine-identity] machine-key write failed:", e?.message || e);
  }
}

function WriteAccessKey_(home_dir, keypair) {
  try {
    mkdirSync(HappyDir_(home_dir), { recursive: true, mode: 0o700 });
    writeFileSync(AccessKeyPath_(home_dir), JSON.stringify({
      publicKey: Buffer.from(keypair.publicKey).toString("base64"),
      secretKey: Buffer.from(keypair.secretKey).toString("base64"),
    }), { mode: 0o600 });
  } catch (e) {
    console.warn("[machine-identity] access.key write failed:", e?.message || e);
  }
}

function NewAccessKey_() {
  const nacl = Nacl_();
  const { publicKey, secretKey } = nacl.box.keyPair();
  return { publicKey: Buffer.from(publicKey), secretKey: Buffer.from(secretKey) };
}

/**
 * Write `machine-id.meta.json` — provenance only, never read back for
 * decisions. Gives the next incident a paper trail (was this id minted here,
 * or did it arrive with a copied home?) that mtime alone cannot.
 */
function WriteMeta_(home_dir, { id, rotated_from, reason }) {
  try {
    mkdirSync(HappyDir_(home_dir), { recursive: true, mode: 0o700 });
    writeFileSync(MachineMetaPath_(home_dir), JSON.stringify({
      id,
      created_at: new Date().toISOString(),
      hostname: OsHostname(),
      rotated_from: rotated_from ?? null,
      reason: reason ?? null,
    }, null, 2), { mode: 0o600 });
  } catch (e) {
    console.warn("[machine-identity] machine-id meta write failed:", e?.message || e);
  }
}

/**
 * Create whatever is MISSING and return the complete identity. Existing files
 * are returned untouched — this is the boot path, and re-minting an id that
 * already owns a relay row would orphan that row.
 */
export function EnsureIdentity_(home_dir) {
  const current = ReadIdentity_({ home_dir });
  const machine_id = current.machine_id ?? randomUUID();
  if (current.machine_id === null) {
    WriteMachineId_(home_dir, machine_id);
    WriteMeta_(home_dir, { id: machine_id, rotated_from: null, reason: "created" });
  }
  const machine_key = current.machine_key ?? randomBytes(32);
  if (current.machine_key === null) WriteMachineKey_(home_dir, machine_key);
  const access_keypair = current.access_keypair ?? NewAccessKey_();
  if (current.access_keypair === null) WriteAccessKey_(home_dir, access_keypair);
  return { machine_id, machine_key, access_keypair };
}

function BackupExistingFile_(path, stamp) {
  if (!existsSync(path)) return null;
  const backup = `${path}.pre-rebind-${stamp}`;
  try {
    writeFileSync(backup, readFileSync(path), { mode: 0o600 });
    return backup;
  } catch (e) {
    console.warn("[machine-identity] backup failed for", path, ":", e?.message || e);
    return null;
  }
}

/**
 * Replace the whole identity with fresh material, keeping the old files as
 * `*.pre-rebind-<stamp>` backups.
 *
 * ONLY call this on a confirmed cross-account id collision. Rotating a healthy
 * identity strands the machine's relay row and detaches every session.
 *
 * @param {{ home_dir?: string, reason?: string, now?: () => Date }} [opts]
 * @returns {{ machine_id: string, machine_key: Buffer,
 *             access_keypair: {publicKey: Buffer, secretKey: Buffer},
 *             rotated_from: string|null, backups: string[] }}
 */
export function RotateIdentity_({ home_dir, reason, now = () => new Date() } = {}) {
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  const previous = ReadMachineId_(home_dir);
  const backups = [];
  for (const name of IDENTITY_FILES_) {
    const backup = BackupExistingFile_(PathJoin(HappyDir_(home_dir), name), stamp);
    if (backup) backups.push(backup);
  }

  const machine_id = randomUUID();
  const machine_key = randomBytes(32);
  const access_keypair = NewAccessKey_();
  WriteMachineId_(home_dir, machine_id);
  WriteMachineKey_(home_dir, machine_key);
  WriteAccessKey_(home_dir, access_keypair);
  WriteMeta_(home_dir, { id: machine_id, rotated_from: previous, reason: reason ?? "identity_conflict" });

  console.warn(
    "[machine-identity] rotated local identity",
    previous ? `${previous.slice(0, 8)} → ${machine_id.slice(0, 8)}` : `→ ${machine_id.slice(0, 8)}`,
    `(reason: ${reason ?? "identity_conflict"}, backups: ${backups.length})`,
  );
  return { machine_id, machine_key, access_keypair, rotated_from: previous, backups };
}

/**
 * 轮换是否真的落盘 —— 三个文件逐个比对（不是只看 machine-id）。
 *
 * `RotateIdentity_` 内部对三处写盘错误只 `console.warn`（不抛），所以调用方必须
 * 回读校验。只看 machine-id 会漏掉「id 写成功、machine-key / access.key 写失败」
 * 的部分写（ENOSPC / EISDIR / EACCES）：那时凭证会绑到一个新的 machine-id，而
 * 盘上的加密材料还是继承来的 —— 轻则 relay 行解不开，重则旧 owner 的 access.key
 * 继续挂在节点上。
 *
 * @param {{home_dir?: string}} [opts]
 * @param {{machine_id: string, machine_key: Buffer,
 *          access_keypair: {publicKey: Buffer, secretKey: Buffer}}} rotated
 * @returns {boolean}
 */
export function IdentityMatchesDisk_({ home_dir } = {}, rotated) {
  const disk = ReadIdentity_({ home_dir });
  if (!rotated || typeof rotated.machine_id !== "string") return false;
  if (disk.machine_id !== rotated.machine_id) return false;
  if (!disk.machine_key || !rotated.machine_key) return false;
  if (Buffer.compare(disk.machine_key, rotated.machine_key) !== 0) return false;
  const a = disk.access_keypair;
  const b = rotated.access_keypair;
  if (!a || !b) return false;
  return Buffer.compare(a.publicKey, b.publicKey) === 0
    && Buffer.compare(a.secretKey, b.secretKey) === 0;
}

/**
 * 把 `RotateIdentity_` 留下的 `*.pre-rebind-<stamp>` 备份挪回原位。
 *
 * 接管中途失败时调用：只还原 owner.json 会留下「新 machine-id + 旧 owner」的
 * 混合盘面。绝不删除任何东西 —— 只做 rename，找不到备份就跳过（返回还原成功的
 * 条数）。备份文件名的形状由 `BackupExistingFile_` 决定（`<path>.pre-rebind-<stamp>`）。
 *
 * @param {{backups?: string[]}} [opts]
 * @returns {number} 成功还原的文件数
 */
export function RestoreIdentityBackups_({ backups = [] } = {}) {
  let restored = 0;
  for (const backup of backups) {
    if (typeof backup !== "string" || backup.length === 0) continue;
    const cut = backup.indexOf(".pre-rebind-");
    if (cut <= 0) continue;
    const original = backup.slice(0, cut);
    try {
      renameSync(backup, original);
      restored += 1;
    } catch (e) {
      console.error("[machine-identity] identity restore failed — move it back manually:", backup, "→", original, ":", e?.message || e);
    }
  }
  return restored;
}