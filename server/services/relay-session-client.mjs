// web/server/services/relay-session-client.mjs
// Pure HTTP helper module: POST /v1/sessions + POST /v3/sessions/:sid/messages
// + metadata builder. The socket + per-session state machine (Start/Stop/reconnect/
// alive/update/echo/flush/sent_local_ids) was migrated into relay-machine-client.mjs
// (session control channel multiplexed onto the machine socket, t-2..t-5).
// Encryption primitives retained for _CreateServerSession metadata encryption
// (machine client has its own copy of the same functions — avoiding circular import).

import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { hostname as OsHostname, homedir as OsHomedir, type as OsType } from "node:os";
import { join as PathJoin } from "node:path";
import {
  FormatNetError_,
  IsTransientNetStatus_,
  NewThrottledLog_,
} from "../utils/net-error-log.mjs";

const FETCH_TIMEOUT_MS = 30000;
// Retry-After is read as whole seconds and clamped to this window (spec 4.3 #4).
const RETRY_AFTER_MIN_MS = 1000;
const RETRY_AFTER_MAX_MS = 60000;

/**
 * Parse an HTTP Retry-After header into milliseconds. Whole seconds only;
 * anything else (HTTP date, negative, text) is ignored. Clamped to 1-60 s.
 */
export function ParseRetryAfterMs_(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const ms = Number(trimmed) * 1000;
  if (!Number.isFinite(ms)) return null;
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, ms));
}

// issue #90: relay 重试回路上逐次 console.warn 的 fetch 失败（每 20s 会话存活
// tick / 退避重试反复触发）会刷屏淹没真正错误。瞬时错误按 key 墙钟限频聚合；
// 真实 4xx 失败仍立即输出。日志降噪不改变任何返回值/重试语义。
const net_warn_ = NewThrottledLog_();

// ---------- Encryption primitives (match happy-cli encryption.ts, shared with relay-machine-client) ----------

// AES-256-GCM with 32-byte DEK. Bundle: [version=0](1) + nonce(12) + ciphertext + authTag(16)
function _EncryptWithDataKey(plainBytes, dek) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dek, nonce);
  const encrypted = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const bundle = Buffer.alloc(1 + 12 + encrypted.length + 16);
  bundle[0] = 0;
  nonce.copy(bundle, 1);
  encrypted.copy(bundle, 13);
  authTag.copy(bundle, 13 + encrypted.length);
  return bundle.toString("base64");
}

function _DecryptWithDataKey(b64, dek) {
  try {
    const buf = Buffer.from(b64, "base64");
    if (buf.length < 1 + 12 + 16) return null;
    if (buf[0] !== 0) return null;
    const nonce = buf.subarray(1, 13);
    const authTag = buf.subarray(buf.length - 16);
    const ciphertext = buf.subarray(13, buf.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", dek, nonce);
    decipher.setAuthTag(authTag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain;
  } catch { return null; }
}

// ---------- Session creation (POST /v1/sessions) ----------
// Exported for relay-machine-client (multiplex): called once per PTY session from
// the machine client's _StartSession to create the server-side session record.
// metadata is encrypted with the machine DEK; dataEncryptionKey is the sealed DEK
// (sealed machineKey from MachineSyncClient.GetSealedDek()) so the server can
// unseal the machine DEK once and decrypt both machine + session payloads.
export async function _CreateServerSession({ serverUrl, token, tag, metadata, dek, dataEncryptionKey }) {
  const url = `${serverUrl}/v1/sessions`;
  const encMeta = _EncryptWithDataKey(Buffer.from(JSON.stringify(metadata || {})), dek);
  const body = { tag, metadata: encMeta, agentState: null };
  if (dataEncryptionKey) body.dataEncryptionKey = dataEncryptionKey;
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!resp.ok) {
      const line = `[relay-session-client] create session failed: ${resp.status}`;
      if (IsTransientNetStatus_(resp.status)) net_warn_.Warn_("create_session_status", line);
      else console.warn(line);
      return null;
    }
    const data = await resp.json();
    return data?.session?.id ?? null;
  } catch (e) {
    net_warn_.Warn_("create_session", `[relay-session-client] create session error: ${FormatNetError_(e)}`);
    return null;
  }
}

// ---------- POST messages (PTY output) ----------
// Exported for relay-machine-client (multiplex): _FlushSessionOutput calls this
// per-batch to stream PTY output to the server-side session. Returns (never throws):
//   { ok: true }                                              — any 2xx (incl. empty-messages short-circuit)
//   { ok: false, category: "auth", status: 401 }              — 401 (on401 awaited inside, unchanged)
//   { ok: false, category: "rate_limit", status: 429 }        — 429 (on401 NOT invoked)
//   { ok: false, category: "rejected", status: <code> }       — every other 4xx (400/403/404/413/422/…)
//   { ok: false, category: "transient", status: <code|undefined> } — 5xx / timeout / fetch throw
export async function _PostMessages({ serverUrl, token, serverSessionId, messages, on401 }) {
  if (!messages || messages.length === 0) return { ok: true };
  const url = `${serverUrl}/v3/sessions/${encodeURIComponent(serverSessionId)}/messages`;
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.ok) return { ok: true };
    if (resp.status === 401) {
      try { await on401?.(); } catch (e) { console.warn("[relay-session-client] on401 error:", e.message); }
      return { ok: false, category: "auth", status: 401 };
    }
    const status_line = `[relay-session-client] post messages non-2xx: ${resp.status}`;
    // issue #90: 429/5xx 是 relay 侧可预期瞬时错误（drain 回路会退避重试成功，
    // 一次 429 风暴曾刷出 890+ 行），限频聚合；确定性 4xx 立即输出。
    if (IsTransientNetStatus_(resp.status)) net_warn_.Warn_("post_messages_status", status_line);
    else console.warn(status_line);
    // Retry-After on 429 / 5xx only (spec 4.3 #4): the drain backs off on the
    // larger of this and its exponential step.
    const retry_after_ms = ParseRetryAfterMs_(typeof resp.headers?.get === "function" ? resp.headers.get("retry-after") : null);
    if (resp.status === 429) {
      return retry_after_ms === null
        ? { ok: false, category: "rate_limit", status: 429 }
        : { ok: false, category: "rate_limit", status: 429, retry_after_ms };
    }
    if (resp.status >= 400 && resp.status < 500) {
      return { ok: false, category: "rejected", status: resp.status };
    }
    return retry_after_ms === null
      ? { ok: false, category: "transient", status: resp.status }
      : { ok: false, category: "transient", status: resp.status, retry_after_ms };
  } catch (e) {
    net_warn_.Warn_("post_messages", `[relay-session-client] post messages error: ${FormatNetError_(e)}`);
    return { ok: false, category: "transient" };
  }
}

// ---------- PATCH session title (PATCH /v1/sessions/:sid) ----------
// Exported for relay-machine-client: caller invokes this when the local session
// title changes to sync the new title to the server-side session record. Returns
// true on 2xx, false otherwise (never throws — caller may retry on false).
export async function _PatchServerSessionTitle({ serverUrl, token, serverSessionId, title }) {
  const url = `${serverUrl}/v1/sessions/${encodeURIComponent(serverSessionId)}`;
  const body = { title };
  try {
    const resp = await fetch(url, {
      method: "PATCH",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!resp.ok) {
      const line = `[relay-session-client] patch session title failed: ${resp.status}`;
      if (IsTransientNetStatus_(resp.status)) net_warn_.Warn_("patch_title_status", line);
      else console.warn(line);
      return false;
    }
    return true;
  } catch (e) {
    net_warn_.Warn_("patch_title", `[relay-session-client] patch session title error: ${FormatNetError_(e)}`);
    return false;
  }
}

// ---------- Metadata builder (exported) ----------
// Exported so relay-machine-client can build session metadata with the same
// shape per-PTY (machineId + per-session cwd/features) without re-implementing
// the field layout. App groups sessions by machineId; `source: "sessionDae"`
// identifies the producer on the server side.
function _HappyDir() {
  return process.env.SESSIONDAE_WEB_HOME_DIR || PathJoin(OsHomedir(), ".sessionDae");
}

function _OsLabel() {
  const type = OsType();
  if (type === "Darwin") return "mac";
  if (type === "Linux") return "linux";
  if (type === "Windows_NT") return "win";
  return type.toLowerCase();
}

export function _BuildMetadata(machineId, cwd, features, localSessionId) {
  const workspace = cwd || process.cwd();
  const now = Date.now();
  return {
    workspace,
    path: workspace,
    machineId: machineId,            // app uses this to group sessions by machine
    features: features || {},
    source: "sessionDae",
    renderMode: "terminal-structured", // relay-app: render as structured text (not raw xterm)
    localSessionId: localSessionId || null, // required for machine-scoped remote control paths
    host: OsHostname(),
    os: _OsLabel(),
    homeDir: OsHomedir(),
    happyHomeDir: _HappyDir(),
    startedFromDaemon: true,
    startedBy: "daemon",
    lifecycleState: "running",
    lifecycleStateSince: now,
  };
}
