// web/server/services/key-credential-store.mjs
// Business-key credential persistence at ~/.sessionDae/key-credential.json.
// Key-only auth chain (litellm business "sk-" key); mirrors relay-device-credential-store.mjs.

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
const CREDENTIAL_DIR = ".sessionDae";
const KEY_CREDENTIAL_FILE = "key-credential.json";

function IsPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function IsNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function KeyDir_(home_dir) {
  return join(home_dir || homedir(), CREDENTIAL_DIR);
}

function KeyCredentialFile_(home_dir) {
  return join(KeyDir_(home_dir), KEY_CREDENTIAL_FILE);
}

// Ported verbatim from relay-device-credential-store.mjs AtomicWriteJson_
// (tmp = `${path}.${pid}.${randomUUID()}.tmp`, 0600 + fsync + rename; failure
// unlinks tmp and rethrows; credential dir 0700 recursive).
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
      if (written <= 0) throw new Error("failed to write key credential tmp file");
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

export class KeyCredentialStore {
  constructor(home_dir) {
    this.home_dir_ = home_dir || homedir();
    this.path_ = KeyCredentialFile_(this.home_dir_);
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
    if (!IsNonEmptyString(parsed.key)) return { ok: false };
    if (!IsNonEmptyString(parsed.base_url)) return { ok: false };
    if (!Number.isFinite(parsed.verified_at)) return { ok: false };
    return {
      ok: true,
      key: parsed.key,
      base_url: parsed.base_url,
      verified_at: parsed.verified_at,
    };
  }

  HasFreshKey() {
    // Pure presence check (spec §4.1): business keys carry no expires_at —
    // "fresh" means "present"; revocation surfaces via litellm 401 feedback (spec §7).
    return this.Read().ok;
  }

  Write({ key, base_url, verified_at }) {
    if (!IsNonEmptyString(key)) {
      throw new Error("KeyCredentialStore.Write: key required");
    }
    if (!IsNonEmptyString(base_url)) {
      throw new Error("KeyCredentialStore.Write: base_url required");
    }
    AtomicWriteJson_(this.path_, {
      schema_version: SCHEMA_VERSION,
      key,
      base_url,
      verified_at: Number.isFinite(verified_at) ? verified_at : Date.now(),
    });
  }

  Clear() {
    if (!existsSync(this.path_)) return;
    try { unlinkSync(this.path_); } catch {}
  }
}

export const _Internal = {
  KeyDir_,
  KeyCredentialFile_,
  SCHEMA_VERSION,
  OWNER_ONLY_MODE,
};
