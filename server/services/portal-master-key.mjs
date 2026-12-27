// web/server/services/portal-master-key.mjs
//
// webai 主密钥（PORTAL_MASTER_KEY）是单点：换一把密钥，所有 cookie 和身份文件都会失效，
// 所有用户要重新登录。这里提供两样东西（目标架构 7.2，I15）：
//
//   1. 密钥环：当前密钥 + 可选的上一把密钥（PORTAL_MASTER_KEY_PREVIOUS）。cookie 和身份
//      文件用这两把密钥中的任何一把签发或加密的都能被接受；新写入的一律用当前密钥。
//      密钥编号 = SHA-256(key) 的前 12 个十六进制字符，由密钥本身算出，不需要额外配置。
//   2. 指纹记录：<home>/.sessionDae/portal/master-key.json 记录上一次启动用的密钥编号。
//      启动时当前密钥既不是记录的那一把、也不是声明的上一把，说明密钥被误改或丢失，
//      这时拒绝启动。有意轮换的做法是把新密钥放进 PORTAL_MASTER_KEY、旧密钥放进
//      PORTAL_MASTER_KEY_PREVIOUS。
//
// 没有跳过指纹校验的开关：被误改的密钥会让进程签出别人无法验证的凭证，拒绝启动才是
// 正确的结果。恢复步骤见 docs/runbooks/2026-12-19-webai-master-key.md。

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const PORTAL_MASTER_KEY_ENV = "PORTAL_MASTER_KEY";
export const PORTAL_MASTER_KEY_PREVIOUS_ENV = "PORTAL_MASTER_KEY_PREVIOUS";
export const MASTER_KEY_RECORD_VERSION = 1;
export const MASTER_KEY_RUNBOOK = "docs/runbooks/2026-12-19-webai-master-key.md";

const KEY_LENGTH = 32;
const OWNER_ONLY_MODE = 0o600;
const OWNER_ONLY_DIR_MODE = 0o700;

export function PortalMasterKeyRecordPath_(home_dir) {
  return join(home_dir, ".sessionDae", "portal", "master-key.json");
}

/** 密钥编号：SHA-256(key) 的前 12 个十六进制字符。 */
export function KeyId_(key) {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

function DecodeKey_(raw, name) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  let buf = null;
  try {
    buf = Buffer.from(raw, "base64");
  } catch {
    return null;
  }
  if (!Buffer.isBuffer(buf) || buf.length !== KEY_LENGTH) return null;
  // 解码规则与改动前的启动入口保持一致（只看长度）：升级不能让原本能启动的密钥失效。
  return buf;
}

/**
 * 从环境变量加载密钥环。密钥缺失或格式不对时调用 on_invalid（默认打印错误并退出进程）。
 * @returns {{current_key: Buffer, current_id: string, previous_key: Buffer|null, previous_id: string|null}}
 */
export function LoadPortalMasterKeyRing_({
  env = process.env,
  on_invalid = (message) => {
    console.error(message);
    process.exit(1);
  },
  warn = console.warn,
} = {}) {
  const current_key = DecodeKey_(env?.[PORTAL_MASTER_KEY_ENV]);
  if (current_key === null) {
    on_invalid("PORTAL_MASTER_KEY missing or malformed (expected base64 of 32 bytes); aborting");
  }
  const malformed = (name) => on_invalid(`${name} malformed (expected base64 of 32 bytes); aborting`);

  let previous_key = null;
  const raw_previous = env?.[PORTAL_MASTER_KEY_PREVIOUS_ENV];
  if (typeof raw_previous === "string" && raw_previous.length > 0) {
    previous_key = DecodeKey_(raw_previous);
    if (previous_key === null) malformed(PORTAL_MASTER_KEY_PREVIOUS_ENV);
    if (previous_key !== null && KeyId_(previous_key) === KeyId_(current_key)) {
      warn(`[portal-master-key] ${PORTAL_MASTER_KEY_PREVIOUS_ENV} equals ${PORTAL_MASTER_KEY_ENV}; ignoring it`);
      previous_key = null;
    }
  }
  return {
    current_key,
    current_id: KeyId_(current_key),
    previous_key,
    previous_id: previous_key === null ? null : KeyId_(previous_key),
  };
}

function ReadRecord_(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    // ENOTDIR：上级路径不是目录（例如数据目录不可用），不存在可读的记录。
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return { exists: false };
    return { exists: true, corrupt: true };
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.version === MASTER_KEY_RECORD_VERSION && typeof parsed.key_id === "string" && /^[0-9a-f]{12}$/.test(parsed.key_id)) {
      return { exists: true, key_id: parsed.key_id };
    }
  } catch { /* 按损坏处理 */ }
  return { exists: true, corrupt: true };
}

// 与 portal-identity-pool 的 AtomicWriteBlob_ 同形态：tmp + fsync + rename。
function WriteRecord_(path, key_id, now_ms) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  const payload = Buffer.from(JSON.stringify({ version: MASTER_KEY_RECORD_VERSION, key_id, recorded_at_ms: now_ms() }, null, 2), "utf8");
  const tmp = `${path}.${process.pid}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "w", OWNER_ONLY_MODE);
    writeSync(fd, payload);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, path);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * 启动时校验主密钥指纹，并在需要时更新记录。
 *
 * @returns {{ok: true, outcome: "recorded"|"unchanged"|"rotated"}
 *          | {ok: false, reason: "fingerprint_mismatch"|"record_corrupt", recorded_id: string|null, current_id: string, message: string}}
 */
export function CheckMasterKeyRecord_({ ring, home_dir, now_ms = Date.now, warn = console.warn } = {}) {
  const path = PortalMasterKeyRecordPath_(home_dir);
  const record = ReadRecord_(path);
  if (record.corrupt) {
    return {
      ok: false,
      reason: "record_corrupt",
      recorded_id: null,
      current_id: ring.current_id,
      message:
        `master-key fingerprint record is corrupt (${path}). Restore it from backup or confirm the key was lost, ` +
        `then follow ${MASTER_KEY_RUNBOOK}; refusing to start.`,
    };
  }
  if (!record.exists) {
    try {
      WriteRecord_(path, ring.current_id, now_ms);
    } catch (err) {
      warn(`[portal-master-key] could not write the master-key fingerprint record (${err?.code ?? err?.message}); continuing without it`);
    }
    return { ok: true, outcome: "recorded" };
  }
  if (record.key_id === ring.current_id) return { ok: true, outcome: "unchanged" };
  if (ring.previous_id !== null && record.key_id === ring.previous_id) {
    try {
      WriteRecord_(path, ring.current_id, now_ms);
    } catch (err) {
      warn(`[portal-master-key] could not update the master-key fingerprint record (${err?.code ?? err?.message}); continuing`);
    }
    return { ok: true, outcome: "rotated" };
  }
  return {
    ok: false,
    reason: "fingerprint_mismatch",
    recorded_id: record.key_id,
    current_id: ring.current_id,
    message:
      `PORTAL_MASTER_KEY does not match the key this portal last started with (recorded key id ${record.key_id}, ` +
      `current key id ${ring.current_id}). Put the previous key in ${PORTAL_MASTER_KEY_PREVIOUS_ENV} to rotate, ` +
      `or restore the original key; see ${MASTER_KEY_RUNBOOK}. Refusing to start.`,
  };
}
