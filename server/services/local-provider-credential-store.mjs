// web/server/services/local-provider-credential-store.mjs
// Local provider credential marker store (spec §4.1).
// Mirrors KeyCredentialStore (key-credential-store.mjs) but stores NO
// credentials — only a mode marker + base_url snapshot. The real
// credential (token) lives in ~/.claude/settings.json; this store only
// marks "local provider login applied" + base_url for status display.
//
// ReadLocalProviderConfig (spec §13 F2): fresh-reads settings.json env
// (ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN||ANTHROPIC_API_KEY).
// Zero-dependency (node fs/path only) — provider.mjs can one-way import
// (mirror key-credential-store import at provider.mjs:10) without cycle.

import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  ReadLocalClaudeConfig,
  ResolveClaudeSettingsPath,
  LOCAL_CONFIG_MISSING,
} from "./local-claude-config.mjs";

export { LOCAL_CONFIG_MISSING };

const SCHEMA_VERSION = 1;
const OWNER_ONLY_MODE = 0o600;
const CREDENTIAL_DIR = ".sessionDae";
const LOCAL_PROVIDER_FILE = "local-provider-credential.json";
const CLAUDE_SUBDIR = ".claude";
const SETTINGS_FILENAME = "settings.json";

function IsPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function IsNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function LocalDir_(home_dir) {
  return join(home_dir || homedir(), CREDENTIAL_DIR);
}

function LocalProviderFile_(home_dir) {
  return join(LocalDir_(home_dir), LOCAL_PROVIDER_FILE);
}

// Ported verbatim from key-credential-store.mjs AtomicWriteJson_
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
      if (written <= 0) throw new Error("failed to write local provider tmp file");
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

export class LocalProviderCredentialStore {
  constructor(home_dir) {
    this.home_dir_ = home_dir || homedir();
    this.path_ = LocalProviderFile_(this.home_dir_);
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
    if (!IsNonEmptyString(parsed.base_url)) return { ok: false };
    if (!Number.isFinite(parsed.applied_at)) return { ok: false };
    return {
      ok: true,
      base_url: parsed.base_url,
      applied_at: parsed.applied_at,
    };
  }

  HasLocalLogin() {
    return this.Read().ok;
  }

  Write({ base_url, applied_at }) {
    if (!IsNonEmptyString(base_url)) {
      throw new Error("LocalProviderCredentialStore.Write: base_url required");
    }
    AtomicWriteJson_(this.path_, {
      schema_version: SCHEMA_VERSION,
      base_url,
      applied_at: Number.isFinite(applied_at) ? applied_at : Date.now(),
    });
  }

  Clear() {
    if (!existsSync(this.path_)) return;
    try { unlinkSync(this.path_); } catch {}
  }
}

// Fresh-read ~/.claude/settings.json env (spec §4.1/§13 F2).
// NEVER throws. Returns { ok: true, base_url, token, auth_token, api_key } or
// { ok: false, code: LOCAL_CONFIG_MISSING }. token may be "" (no-auth local
// gateway). base_url has trailing slash(es) stripped.
// auth_token / api_key carry the two settings.json keys SEPARATELY (additive):
// a gateway may accept only one of them (litellm rejects a Bearer token that
// is not a valid virtual key while x-api-key works), so server-side callers
// must be able to send each header with its own value. `token` keeps its old
// meaning (AUTH_TOKEN || API_KEY) for existing callers.
export function ReadLocalProviderConfig(home_dir) {
  // 委托给 local-claude-config.mjs 的统一读取器（同一份规则：base_url 去尾斜杠、
  // auth_token / api_key 分离、token = auth_token || api_key）。失败时保持旧返回
  // 形状 { ok:false, code:LOCAL_CONFIG_MISSING }，兼容所有既有调用方。
  const snap = ReadLocalClaudeConfig(ResolveClaudeSettingsPath(home_dir || homedir()));
  if (!snap.ok) return { ok: false, code: LOCAL_CONFIG_MISSING };
  return {
    ok: true,
    base_url: snap.base_url,
    token: snap.token,
    auth_token: snap.auth_token,
    api_key: snap.api_key,
  };
}

export const _Internal = {
  AtomicWriteJson_,  // exported for rename-throw test seam (spec §13 Y1)
  LocalDir_,
  LocalProviderFile_,
  SCHEMA_VERSION,
  OWNER_ONLY_MODE,
};
