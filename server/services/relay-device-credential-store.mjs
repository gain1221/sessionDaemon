// web/server/services/relay-device-credential-store.mjs
// Device-scoped relay credential persistence at ~/.sessionDae/relay-device.json.
// This is NOT Canon auth.json: it stores only relay-scoped device tokens.

import {
  chmodSync,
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
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

const SCHEMA_VERSION = 1;
const OWNER_ONLY_MODE = 0o600;
const FRESH_SKEW_MS = 60 * 1000;
const RELAY_DIR = ".sessionDae";
const RELAY_DEVICE_FILE = "relay-device.json";

function IsPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function IsNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function RelayDir_(home_dir) {
  return join(home_dir || homedir(), RELAY_DIR);
}

function RelayDeviceFile_(home_dir) {
  return join(RelayDir_(home_dir), RELAY_DEVICE_FILE);
}

function AtomicWriteJson_(path, value) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(JSON.stringify(value, null, 2), "utf8");
  let fd;
  try {
    fd = openSync(tmp, "w", OWNER_ONLY_MODE);
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset);
      if (written <= 0) throw new Error("failed to write relay device tmp file");
      offset += written;
    }
    try { chmodSync(tmp, OWNER_ONLY_MODE); } catch {}
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
  try { closeSync(fd); } catch {}
  let renamed = false;
  try {
    renameSync(tmp, path);
    renamed = true;
    try { chmodSync(path, OWNER_ONLY_MODE); } catch {}
  } catch (err) {
    if (!renamed) { try { unlinkSync(tmp); } catch {} }
    throw err;
  }
}

export class RelayDeviceCredentialStore {
  constructor(home_dir) {
    this.home_dir_ = home_dir || homedir();
    this.path_ = RelayDeviceFile_(this.home_dir_);
  }

  FilePath() { return this.path_; }

  Read() {
    if (!existsSync(this.path_)) return { ok: false };
    let raw;
    try {
      raw = readFileSync(this.path_, "utf8");
    } catch {
      return { ok: false };
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
    if (!IsPlainObject(parsed)) return { ok: false };
    if (parsed.schema_version !== SCHEMA_VERSION) return { ok: false };
    if (!IsNonEmptyString(parsed.token)) return { ok: false };
    return {
      ok: true,
      token: parsed.token,
      account_id: IsNonEmptyString(parsed.account_id) ? parsed.account_id : null,
      user: IsPlainObject(parsed.user) ? parsed.user : null,
      scopes: Array.isArray(parsed.scopes) ? parsed.scopes.filter(IsNonEmptyString) : [],
      expires_at: Number.isFinite(parsed.expires_at) ? parsed.expires_at : null,
      last_touched_at: Number.isFinite(parsed.last_touched_at) ? parsed.last_touched_at : null,
      // spec 2026-12-08 §4.8：凭证绑定到 machine-id（可选字段，schema_version 不变，
      // 存量文件照常可读 —— 缺失时由 device-credential-binding.mjs 走懒绑定）。
      machine_id: IsNonEmptyString(parsed.machine_id) ? parsed.machine_id : null,
    };
  }

  // Email of the account this credential belongs to, or null when the file
  // is missing, unreadable, or carries no email.
  Email() {
    const read = this.Read();
    return read.ok && IsNonEmptyString(read.user?.email) ? read.user.email : null;
  }

  HasFreshToken() {
    const read = this.Read();
    if (!read.ok) return false;
    if (!Number.isFinite(read.expires_at)) return true;
    return read.expires_at > Date.now() + FRESH_SKEW_MS;
  }

  Write({ token, account_id, user, scopes, expires_at, machine_id }) {
    if (!IsNonEmptyString(token)) {
      throw new Error("RelayDeviceCredentialStore.Write: token required");
    }
    AtomicWriteJson_(this.path_, {
      schema_version: SCHEMA_VERSION,
      token,
      account_id: IsNonEmptyString(account_id) ? account_id : null,
      user: IsPlainObject(user) ? user : null,
      scopes: Array.isArray(scopes) ? scopes.filter(IsNonEmptyString) : [],
      expires_at: Number.isFinite(expires_at) ? expires_at : null,
      last_touched_at: Date.now(),
      // 可选：凭证绑定到的 machine-id（spec 2026-12-08 §4.8）。
      ...(IsNonEmptyString(machine_id) ? { machine_id } : {}),
    });
  }

  Clear() {
    if (!existsSync(this.path_)) return;
    try { unlinkSync(this.path_); } catch {}
  }
}

export const _Internal = {
  RelayDir_,
  RelayDeviceFile_,
  SCHEMA_VERSION,
  OWNER_ONLY_MODE,
};
