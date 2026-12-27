// web/server/services/node-view-decrypt.mjs
//
// cross-node-access m2-t6a (plan D4 + GREEN §6): machine-A consumer-side
// decryption utilities. Machine B publishes two kinds of opaque content to the
// relay:
//
//   1. /v3 session records + /v1/node-events: each item carries `content` as a
//      base64 AES-256-GCM v0 bundle whose plaintext is JSON.stringify(payload)
//      encrypted with B's machine DEK (32-byte key). See
//      relay-machine-client.mjs `_FlushSessionOutput` L2299 and
//      `_PublishNodeEvent` L2369 — both call `_EncryptWithDataKey`.
//
//   2. node-api-request RPC: B's `_HandleRpcRequest` decrypts `data.params`
//      (base64 of the same AES-256-GCM v0 bundle) with B's machine DEK, then
//      encrypts the response with the same key (RMC L822-824, L1074).
//
// B seals its machine DEK once per relay account (multi-recipient v1 envelope
// `_BuildMultiRecipientDek`, RMC L364-381) so every account peer — including
// A — can unseal it with its own nacl box secretKey. The relay stores the
// sealed envelope opaque on the machine row's `dataEncryptionKey` field.
//
// A's own nacl box keypair lives at `~/.sessionDae/access.key`
// (`_LoadOrCreateAccessKey`, RMC L234-260): a JSON record
// `{ publicKey: <base64 32B>, secretKey: <base64 32B> }`. A loads it (read-
// only — never creates here), unseals B's envelope to get B's DEK, then uses
// the DEK to decrypt /v3 records, node-events, and node-api-request responses,
// and to encrypt outgoing node-api-request params.
//
// Format grounding (all mirrors of RMC, do NOT diverge):
//   AES-256-GCM v0 bundle:    [version=0](1) + nonce(12) + ciphertext + authTag(16)
//                              (RMC L262-292 — tweetnacl NOT involved, node:crypto only)
//   Multi-recipient DEK v1:   [version=1](1) + count(4 LE) + per-bundle
//                              (4 LE length + libsodiumSeal bytes)
//                              libsodiumSeal = ephemeralPubKey(32) + nonce(24) + ciphertext
//                              (RMC L345-381 — tweetnacl nacl.box)
//
// IRON RULE: additive only, read-only on access.key. Never modifies
// relay-machine-client.mjs or relay-session-client.mjs. Cross-verification
// of the AES bundle format against RMC's output lives in the smoke script
// (this module's own round-trip is necessary but not sufficient — see the
// task spec note on cross-verifying with RMC).

import { createRequire } from "node:module";
import { existsSync as FsExistsSync, readFileSync as FsReadFileSync } from "node:fs";
import { join as PathJoin } from "node:path";
import { homedir as OsHomedir } from "node:os";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { gunzipSync } from "node:zlib";

const require_ = createRequire(import.meta.url);

// Lazy-loaded tweetnacl (same pattern as RMC L220-224). Resolves from
// web/server/node_modules/tweetnacl via the createRequire(import.meta.url)
// hook — worktree shares node_modules with the parent repo, so the lazy
// require is robust to cwd resets between Bash calls.
let _nacl = null;
function Nacl_() {
  if (!_nacl) _nacl = require_("tweetnacl");
  return _nacl;
}

// Module-level DEK cache: machine_id → 32-byte Buffer. GREEN §6 "permanent
// once acquired" — the envelope is sealed once per B restart, so a cached
// DEK is valid for the lifetime of this process. No negative cache (a
// transient fetch failure or a not-yet-registered publicKey should retry
// on the next call). Test hook ClearDekCache_() empties the map.
const dek_cache_ = new Map();

// Portal identity-mode DEK self-heal (spec 2026-11-11-portal-login-dek-warm
// §4.1). A brand-new portal viewer's publicKey lands in the relay AFTER the
// daemon-facing `new-machine` event, and the public-key route only emits
// `update-machine` (which daemons ignore) — so a target machine's sealed DEK
// envelope does not cover the new viewer until that daemon's own 5-minute
// periodic rewrap. The relay already exposes POST /v1/machines/:id/rewrap-key
// (daemon RPC → fresh single-recipient envelope, relay persists it + emits
// update-machine), so identity mode heals on demand instead of waiting.
//
// Cooldown + in-flight dedupe keyed by machine_id (process-wide, like
// dek_cache_): a successful heal fills the shared cache, so at most one heal
// per machine per process survives; failures cool down to one attempt per
// DEFAULT_DEK_HEAL_COOLDOWN_MS (the relay rate-limits rewrap at 10/min per
// user+machine, so this stays well under the cap).
const DEFAULT_DEK_HEAL_COOLDOWN_MS = 60_000;
const dek_heal_last_attempt_ms_ = new Map(); // machine_id → attempt wall-clock ms
const dek_heal_inflight_ = new Map(); // machine_id → Promise<Buffer|null>

// PORTAL_DEK_HEAL=0 is a hard kill-switch (read at call time; tests inject
// `env`). Disabled → identity mode behaves exactly like the pre-heal code.
function DekHealEnabled_(env) {
  const source = env ?? process.env;
  return source?.PORTAL_DEK_HEAL !== "0";
}

/**
 * POST /v1/machines/:id/rewrap-key — ask the target machine's daemon to
 * re-seal its machineKey to `public_key_b64` (this viewer's contentPublicKey).
 * Returns the fresh base64 v1 envelope, or null on any failure. Never throws.
 *
 * Params are plaintext by contract (the caller cannot encrypt them — not
 * having the machine key IS the problem; the daemon whitelists this method to
 * skip param-decrypt).
 */
export async function RewrapMachineKey_({
  machine_id, server_url, token, public_key_b64, fetch_impl,
} = {}) {
  if (typeof machine_id !== "string" || machine_id.length === 0) return null;
  if (typeof server_url !== "string" || server_url.length === 0) return null;
  if (typeof token !== "string" || token.length === 0) return null;
  if (typeof public_key_b64 !== "string" || public_key_b64.length === 0) return null;
  const base = NormalizeServerUrl_(server_url);
  const fetch_fn = fetch_impl || fetch;
  try {
    const resp = await fetch_fn(
      `${base}/v1/machines/${encodeURIComponent(machine_id)}/rewrap-key`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ contentPublicKey: public_key_b64 }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    const envelope = data?.dataEncryptionKey;
    return typeof envelope === "string" && envelope.length > 0 ? envelope : null;
  } catch {
    return null;
  }
}

// Cooldown-gated, in-flight-deduped heal. Returns the unsealed DEK (cached) or
// null. `now_ms` comes from the caller so tests can drive an incrementing
// clock (a constant clock would make the cooldown unreachable — see the OOM
// postmortem).
async function HealDekForViewer_({
  machine_id, server_url, token, public_key_b64, secret_key, fetch_impl, now_ms,
}) {
  try {
    // In-flight first: a concurrent caller must join the live heal even though
    // the attempt marker (set by the leader) is inside the cooldown window.
    const inflight = dek_heal_inflight_.get(machine_id);
    if (inflight) return inflight;
    const last = dek_heal_last_attempt_ms_.get(machine_id) || 0;
    if (now_ms - last < DEFAULT_DEK_HEAL_COOLDOWN_MS) {
      // A concurrent roster pass may have started before the leader filled the
      // cache (its own top-of-function cache check missed) and reach this bail
      // after the leader finished. Returning the cached DEK keeps that pass's
      // `has_dek` flip correct instead of resetting a just-healed machine.
      return dek_cache_.get(machine_id) ?? null;
    }
    // Mark BEFORE the async work: a failure must also cool down, otherwise the
    // next decrypt attempt for the same machine would hammer the relay.
    dek_heal_last_attempt_ms_.set(machine_id, now_ms);
    const t0 = Date.now();
    const promise = (async () => {
      try {
        const envelope = await RewrapMachineKey_({
          machine_id, server_url, token, public_key_b64, fetch_impl,
        });
        if (!envelope) {
          console.warn(`[portal-dek-heal] machine=${machine_id} failed reason=rewrap`);
          return null;
        }
        const dek = UnsealMultiRecipientDek_(envelope, secret_key);
        if (!dek || dek.length !== 32) {
          console.warn(`[portal-dek-heal] machine=${machine_id} failed reason=unseal`);
          return null;
        }
        dek_cache_.set(machine_id, dek);
        console.log(`[portal-dek-heal] machine=${machine_id} healed ms=${Date.now() - t0}`);
        return dek;
      } catch (e) {
        console.warn(`[portal-dek-heal] machine=${machine_id} failed reason=exception: ${e?.message || e}`);
        return null;
      } finally {
        dek_heal_inflight_.delete(machine_id);
      }
    })();
    dek_heal_inflight_.set(machine_id, promise);
    return promise;
  } catch {
    return null;
  }
}

// AES-256-GCM v0 bundle, mirrors RMC `_EncryptWithDataKey` (L265-277) byte-
// for-byte. Returns base64. Inverse of DecryptAesBundle_.
function EncryptAesBundle_(plainBytes, dek) {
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

// AES-256-GCM v0 bundle decrypt, mirrors RMC `_DecryptWithDataKey` (L279-292).
// Returns Buffer (plaintext) or null on any failure (wrong key, truncated
// input, auth-tag mismatch, unknown version byte).
function DecryptAesBundle_(b64, dek) {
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
  } catch {
    return null;
  }
}

/**
 * Load machine-A's nacl box keypair from `~/.sessionDae/access.key`.
 * Mirrors RMC `_LoadOrCreateAccessKey` (L234-260) read path EXACTLY — same
 * JSON `{ publicKey: <base64>, secretKey: <base64> }` format, same 32-byte
 * length check. Read-only: returns null when the file is missing, malformed,
 * or has wrong-length keys (does NOT create or regenerate — A's access.key
 * is owned by RMC, this module only consumes it).
 *
 * @param {{home_dir?: string, fs_impl?: {existsSync?: typeof existsSync, readFileSync?: typeof readFileSync}}} opts
 * @returns {{publicKey: Buffer, secretKey: Buffer} | null}
 */
export function GetAccessKeyPair_({ home_dir, fs_impl } = {}) {
  const fs = fs_impl || {};
  const existsSync = fs.existsSync || FsExistsSync;
  const readFileSync = fs.readFileSync || FsReadFileSync;
  const happy_dir = PathJoin(home_dir || OsHomedir(), ".sessionDae");
  const keyPath = PathJoin(happy_dir, "access.key");
  try {
    if (!existsSync(keyPath)) return null;
    const parsed = JSON.parse(readFileSync(keyPath, "utf8"));
    const publicKey = Buffer.from(parsed.publicKey, "base64");
    const secretKey = Buffer.from(parsed.secretKey, "base64");
    if (publicKey.length === 32 && secretKey.length === 32) {
      return { publicKey, secretKey };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Unseal a v1 multi-recipient DEK envelope addressed to one of this machine's
 * publicKeys. Mirrors `_BuildMultiRecipientDek` (RMC L364-381) format:
 *   [version=1](1) + count(4 LE) + per-bundle(4 LE length + libsodiumSeal bytes)
 *   libsodiumSeal = ephemeralPubKey(32) + nonce(24) + nacl.box ciphertext
 *
 * Iterates bundles in envelope order, tries `nacl.box.open` with the given
 * 32-byte secretKey against each bundle's ephemeralPubKey + nonce. First
 * success returns the 32-byte DEK. Returns null on: version != 1, parse
 * failure, no bundle unsealable (wrong recipient / corrupt data / wrong
 * secret key).
 *
 * @param {string} envelope_b64  base64 of the v1 envelope bytes
 * @param {Buffer|Uint8Array} secret_key  this machine's 32-byte nacl box secretKey
 * @returns {Buffer | null}  32-byte DEK, or null
 */
export function UnsealMultiRecipientDek_(envelope_b64, secret_key) {
  if (typeof envelope_b64 !== "string" || envelope_b64.length === 0) return null;
  const sk = Buffer.isBuffer(secret_key) ? secret_key : Buffer.from(secret_key);
  if (sk.length !== 32) return null;
  let buf;
  try {
    buf = Buffer.from(envelope_b64, "base64");
  } catch {
    return null;
  }
  if (buf.length < 1 + 4) return null;
  if (buf[0] !== 1) return null; // only version 1 = multi-recipient
  const count = buf.readUInt32LE(1);
  if (count === 0) return null;
  let off = 5;
  const nacl = Nacl_();
  for (let i = 0; i < count; i++) {
    if (off + 4 > buf.length) return null;
    const bundle_len = buf.readUInt32LE(off);
    off += 4;
    if (bundle_len < 32 + 24 + 16) return null; // ephemeralPubKey + nonce + at least 16B tag
    if (off + bundle_len > buf.length) return null;
    const bundle = buf.subarray(off, off + bundle_len);
    off += bundle_len;
    const ephemeral_pub = bundle.subarray(0, 32);
    const nonce = bundle.subarray(32, 56);
    const ciphertext = bundle.subarray(56);
    // nacl.box.open returns Uint8Array|null. tweetnacl accepts Buffer-like
    // inputs (Uint8Array view); pass subarrays directly.
    const plain = nacl.box.open(ciphertext, nonce, ephemeral_pub, sk);
    if (plain && plain.length === 32) {
      return Buffer.from(plain);
    }
  }
  return null;
}

/**
 * Decrypt a /v1/node-events `content` field (base64 AES-256-GCM v0 bundle)
 * into the original payload object. Plaintext is JSON.stringify(payload).
 * Returns null on any failure (wrong DEK, truncated, malformed JSON, etc).
 *
 * @param {string} content  base64 bundle from a node-event wire record
 * @param {Buffer|Uint8Array} dek  32-byte machine DEK
 * @returns {object | null}
 */
export function DecryptNodeEventContent_(content, dek) {
  const plain = DecryptAesBundle_(content, dek);
  if (!plain) return null;
  return DecodeJsonPlain_(plain);
}

/**
 * Decode a decrypted plaintext into a JSON object. Payloads above the
 * publisher's gzip threshold (relay-machine-client _PublishNodeEvent, spec
 * 2026-11-07 §4.3) are gzip-compressed BEFORE encryption; the gzip magic
 * (0x1f 0x8b) is detected here and inflated first. Plain JSON never starts
 * with those bytes, so the check is unambiguous. Any failure (corrupt gzip,
 * malformed JSON) returns null — never throws into the consumer.
 *
 * @param {Buffer|Uint8Array} plain
 * @returns {object | null}
 */
function DecodeJsonPlain_(plain) {
  try {
    const buf = Buffer.isBuffer(plain) ? plain : Buffer.from(plain);
    const json_bytes = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
      ? gunzipSync(buf)
      : buf;
    return JSON.parse(json_bytes.toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Decrypt a /v3 session record `content` field (base64 AES-256-GCM v0 bundle)
 * into the original StructuredWireRecord object. The wire record content
 * format is identical to node-events content — both use `_EncryptWithDataKey`
 * with the machine DEK (RMC L2299, L2369). Kept as a separate export for
 * semantic clarity + future divergence if /v3 ever carries a different
 * envelope.
 *
 * @param {string} envelope  base64 bundle from a /v3 record's content field
 * @param {Buffer|Uint8Array} dek  32-byte machine DEK
 * @returns {object | null}
 */
export function DecryptV3Content_(envelope, dek) {
  const plain = DecryptAesBundle_(envelope, dek);
  if (!plain) return null;
  return DecodeJsonPlain_(plain);
}

/**
 * Encrypt outgoing node-api-request params for B's `_HandleRpcRequest`
 * (RMC L822-824 decrypts with `_DecryptWithDataKey(data.params, machine_key_)`).
 * `obj` is JSON.stringify'd, then sealed with the v0 AES-256-GCM bundle
 * using B's DEK. Returns base64 string, or null on failure (should not fail
 * in practice — JSON.stringify + AES are total — but the caller treats null
 * as "abort the request" rather than emit garbage).
 *
 * @param {object} obj  params object (must be JSON-serializable)
 * @param {Buffer|Uint8Array} dek  32-byte machine DEK (B's DEK, looked up via EnsureDekForMachine_)
 * @returns {string | null}  base64 bundle
 */
export function EncryptNodeApiParams_(obj, dek) {
  try {
    const plain = Buffer.from(JSON.stringify(obj), "utf8");
    return EncryptAesBundle_(plain, dek);
  } catch {
    return null;
  }
}

/**
 * Extract machine rows from a GET /v1/machines response body.
 *
 * 2026-10-25 audit fix: the relay's actual contract is a BARE ARRAY
 * (machinesRoutes.ts `return machines.map(...)` — the long-standing consumer
 * relay-app parses it as an array with `activeAt`). Four web/server call
 * sites parsed `{ machines: [...] }` instead — silently getting [] every
 * time, which killed: peer DEK rewrap enumeration (RMC), A-side DEK unseal
 * (EnsureDekForMachine_ — the whole remote view), bootstrap machine
 * collection, and roster display_name/online/last_seen (RefreshMachines_).
 * Single shared extractor so the shape can never drift apart again. The
 * `{machines}` object form is still tolerated defensively.
 *
 * @param {unknown} data parsed JSON body
 * @returns {object[]}
 */
export function ExtractMachineRows_(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object" && Array.isArray(data.machines)) return data.machines;
  return [];
}

/**
 * Resolve and cache B's machine DEK for A's current access.key keypair.
 *
 * On cache hit: returns the cached 32-byte DEK (permanent per GREEN §6).
 * On cache miss:
 *   0. SELF SHORTCUT: when machine_id is THIS machine, the DEK is the local
 *      machine-key file (self is deliberately EXCLUDED from its own relay
 *      envelope's recipients — RMC `_FetchSameAccountMachinePublicKeys_`
 *      skips `row.id === machine_id_` — so unsealing can never work for
 *      self). Read-only, best-effort: a missing/malformed file falls
 *      through to the relay path.
 *   1. Load A's access.key keypair (GetAccessKeyPair_). Null → return null.
 *   2. GET {base}/v1/machines with `Authorization: Bearer <token>`,
 *      10s timeout (AbortSignal.timeout).
 *   3. Find the row whose `id === machine_id` (bare-array contract —
 *      ExtractMachineRows_).
 *   4. Unseal `row.dataEncryptionKey` (base64 v1 envelope) with A's secretKey.
 *   5. Cache + return the 32-byte DEK.
 *
 * `server_url` scheme normalization: wss:// → https://, ws:// → http://,
 * other schemes pass through unchanged. Matches the relay-server HTTP API
 * (always https in production; the ws/wss form comes from RPC config that
 * shares the host with the HTTP API).
 *
 * `fetch_impl` is injectable for tests (defaults to global fetch). `home_dir`
 * is the OS home directory containing `.sessionDae/access.key`; defaults to
 * os.homedir().
 *
 * Portal identity-pool injection seam (form 甲 — multi-user portal with
 * per-user in-memory keys): two OPTIONAL params default to null. When both
 * are null the function's behavior is byte-identical to 方案1 (no disk reads
 * are bypassed, no relay path is altered):
 *   - `explicit_dek`: a 32-byte Buffer. When valid (Buffer.isBuffer && length
 *     === 32), short-circuits the SELF SHORTCUT AND the relay path — caches
 *     the dek and returns immediately (zero disk reads, zero network). The
 *     multi-user portal resolves the DEK through its own identity pool and
 *     hands the result to the consumer.
 *   - `explicit_keypair`: `{publicKey: Buffer(32), secretKey: Buffer(32)}`.
 *     When valid (both keys present), replaces the `GetAccessKeyPair_` disk
 *     read in the relay path — the envelope is unsealed with the injected
 *     secretKey instead of A's on-disk access.key. Lets a portal session
 *     carry its keypair only in memory (no per-user disk footprint under
 *     the shared process home).
 *
 * Failures (fetch non-ok, row not found, envelope unseal fails, parse error,
 * timeout) → return null. No negative cache: the next call retries from
 * scratch (a transient network blip or a not-yet-registered publicKey should
 * not poison the cache).
 *
 * @param {{machine_id: string, server_url: string, token: string, fetch_impl?: typeof fetch, home_dir?: string, explicit_dek?: Buffer|null, explicit_keypair?: {publicKey: Buffer, secretKey: Buffer}|null, env?: object, now_fn?: () => number}} opts
 * @returns {Promise<Buffer | null>}
 */
export async function EnsureDekForMachine_({
  machine_id, server_url, token,
  fetch_impl, home_dir,
  explicit_dek = null,
  explicit_keypair = null,
  env = process.env,
  now_fn = Date.now,
} = {}) {
  const cached = dek_cache_.get(machine_id);
  if (cached) return cached;

  // Portal form 甲 injection seam — short-circuit BOTH the disk self-shortcut
  // AND the relay path when an in-memory DEK is provided by the portal's
  // identity pool. Same 32-byte invariant as the on-disk path; same cache
  // fill so subsequent calls (no explicit_dek) hit the cache. Invalid shapes
  // (non-Buffer, wrong length) fall through to the original path.
  if (Buffer.isBuffer(explicit_dek) && explicit_dek.length === 32) {
    dek_cache_.set(machine_id, explicit_dek);
    return explicit_dek;
  }

  // Self shortcut (see doc comment step 0). Read-only mirror of RMC's
  // _LoadOrCreateMachineKey READ branch — never creates anything.
  try {
    const happy_dir = PathJoin(home_dir || OsHomedir(), ".sessionDae");
    const local_machine_id = FsReadFileSync(PathJoin(happy_dir, "machine-id"), "utf8").trim();
    if (local_machine_id === machine_id) {
      const dek = Buffer.from(
        FsReadFileSync(PathJoin(happy_dir, "machine-key"), "utf8").trim(),
        "base64",
      );
      if (dek.length === 32) {
        dek_cache_.set(machine_id, dek);
        return dek;
      }
    }
  } catch {
    // Missing/short machine-id/machine-key → fall through to the relay path.
  }

  const keypair = (explicit_keypair && explicit_keypair.secretKey && explicit_keypair.publicKey)
    ? explicit_keypair
    : GetAccessKeyPair_({ home_dir });
  if (!keypair) return null;

  const base = NormalizeServerUrl_(server_url);
  const fetch_fn = fetch_impl || fetch;
  const url = `${base}/v1/machines`;
  let row_found = false;
  try {
    const resp = await fetch_fn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    const rows = ExtractMachineRows_(await resp.json());
    const row = rows.find((r) => r && r.id === machine_id);
    row_found = !!row;
    const envelope = row && typeof row.dataEncryptionKey === "string"
      ? row.dataEncryptionKey
      : null;
    if (envelope) {
      const dek = UnsealMultiRecipientDek_(envelope, keypair.secretKey);
      if (dek && dek.length === 32) {
        dek_cache_.set(machine_id, dek);
        return dek;
      }
    }
  } catch {
    return null;
  }

  // No roster row → the relay would 404 the heal request (the machine row is
  // gone). Skip: nothing to heal, and rewrap-key calls are rate limited.
  if (!row_found) return null;

  // Identity-mode self-heal (portal only — spec 2026-11-11-portal-login-dek-warm
  // §4.1): the envelope is missing or sealed to other recipients. Ask the
  // target daemon to re-seal to THIS viewer's publicKey. The non-identity path
  // (standalone/local, keypair from disk) keeps its byte-identical behavior.
  const identity_mode = !!(
    explicit_keypair && explicit_keypair.secretKey && explicit_keypair.publicKey
  );
  if (!identity_mode || !DekHealEnabled_(env)) return null;
  return HealDekForViewer_({
    machine_id,
    server_url: base,
    token,
    public_key_b64: Buffer.from(keypair.publicKey).toString("base64"),
    secret_key: keypair.secretKey,
    fetch_impl,
    now_ms: typeof now_fn === "function" ? now_fn() : Date.now(),
  });
}

/**
 * Test hook: empty the module-level DEK cache. Production code never calls
 * this — the cache is permanent for the process lifetime (GREEN §6).
 */
export function ClearDekCache_() {
  dek_cache_.clear();
}

/**
 * Test hook: clear the DEK self-heal cooldown + in-flight bookkeeping.
 * Production code never calls this.
 */
export function _ResetDekHealStateForTests() {
  dek_heal_last_attempt_ms_.clear();
  dek_heal_inflight_.clear();
}

// wss:// → https://, ws:// → http://. Other schemes pass through. A bare
// hostname (no scheme) is treated as https (production relay is always TLS).
function NormalizeServerUrl_(url) {
  if (typeof url !== "string" || url.length === 0) return url;
  if (url.startsWith("wss://")) return "https://" + url.slice("wss://".length);
  if (url.startsWith("ws://")) return "http://" + url.slice("ws://".length);
  return url;
}
