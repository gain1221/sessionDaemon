// web/server/services/relay-machine-client.mjs
// Machine-scoped client: connects to happy-server via Socket.IO, syncs machine
// metadata/daemonState, and accepts RPC (spawn-happy-session/stop-session/etc).
//
// Adapted from happy-cli's ApiMachineClient (relay/packages/happy-cli/src/api/apiMachine.ts).
// sessionDae is the session owner (pty-manager.mjs), so RPC handlers call injected
// deps.spawn_session / deps.stop_session / deps.write_to_session instead of spawning
// child happy-cli processes.
//
// IRON RULE: additive only. Does not modify session-store / pty-manager. Reads via
// injected deps. Isolated: outbound relay client only.
//
// Phase 4a (2026-07-07): switched from legacy secretbox to dataKey (AES-256-GCM) +
// DEK flow. Machine generates a machineKey (DEK) in memory, POSTs publicKey to
// /v1/machines/:id/public-key, implements rewrap-machine-key RPC (seals machineKey
// to app's contentPublicKey). App unseals DEK → can decrypt machine metadata/sessions.
// See findings.md Section 9 for the full protocol analysis.

import { createRequire } from "node:module";
import { hostname as OsHostname } from "node:os";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join as PathJoin } from "node:path";
import { homedir as OsHomedir } from "node:os";
import { randomUUID, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
// Local identity material (machine-id / machine-key / access.key). Shared with
// the login CLI's `--rebind` path so both sides rotate the SAME three files.
import { EnsureIdentity_, ReadIdentity_, RotateIdentity_ } from "./machine-identity.mjs";
import { IsListRead, NewListTransfers } from "./node-read-transfer.mjs";
import { ReadGroup } from "./node-read-policy.mjs";
import { LinkMetric, TrackSocket } from "./link-metrics.mjs";
import { NormalizeLinkDiag_ } from "./link-diag.mjs";
import { NewNodeEventQueue, SealLargeNodeEvent } from "./node-event-queue.mjs";
import { NODE_EVENT_REPLAY_TYPES } from "./node-events-schema.mjs";
import { INTERNAL_TOKEN_HEADER } from "./local-token.mjs";

/**
 * node-api-request 桥接请求的构造（spec 2026-12-08-shared-node-identity-isolation §4.4）。
 *
 * 两件事必须成立，否则「A 的节点把 relay 请求代理进 B 的实例」这条串路径不会关：
 *   1. 端口取**实际绑定**的端口（http_server.address()），不是 config.port ——
 *      配置端口可能不是本进程真正监听的那个。
 *   2. 内部凭证头 `x-sessiondae-internal` **最后**写入，调用方 params.headers 里
 *      的同名键不能覆盖它（否则远端可以伪造「我是本进程自己的桥接」）。
 *
 * 导出以便单测（handler 本身要驱动 socket.io + libsodium 才能跑）。
 */
export function BuildBridgeRequest_({ ctx, method, path, body_buf, content_type, extra_headers = {} }) {
  const bound = ctx?.http_server?.address?.();
  // 未绑定（address() 为 null / 非对象）→ 返回 null，调用方按 not_listening 处理。
  // **绝不**回落 ctx.config.port：那正是「A 的节点把 relay 请求代理进 B 的实例」
  // 的入口（review A YELLOW：回落会把这条串路径重新打开）。
  if (!bound || typeof bound !== "object" || !Number.isFinite(bound.port)) return null;
  const port = bound.port;
  const headers = { "content-type": content_type, ...extra_headers };
  if (typeof ctx?.internal_token === "string" && ctx.internal_token.length > 0) {
    headers[INTERNAL_TOKEN_HEADER] = ctx.internal_token;
  }
  return {
    url: `http://127.0.0.1:${port}${path}`,
    init: { method, headers, body: body_buf },
  };
}

const require_ = createRequire(import.meta.url);

// HTTP helpers + metadata builder for per-session server-session lifecycle.
// Session-state migrates from per-PTY SessionSyncClient into MachineSyncClient
// (spec §"session state 迁入 MachineSyncClient"); the machine socket becomes
// the single control channel, PTY output is streamed via these HTTP helpers.
// t-2: skeleton only (RegisterSession + _StartSession create + map set).
// Full flush/echo logic lands in t-3/t-4/t-5.
import {
  _CreateServerSession,
  _PostMessages,
  _BuildMetadata,
  _PatchServerSessionTitle,
} from "./relay-session-client.mjs";
// t-12 swap (spec §4.2.1): replaces the removed heuristic converter
// (raw-bytes → text records; deleted as dead code) with
// OscStructuredStreamParser + StructuredWireEncoder
// (PTY bytes → OSC 9997 → StructuredEvent[] → StructuredWireRecord[]).
// The new pipeline is the sole source of structured records POSTed to relay.
import { OscStructuredStreamParser } from "./osc-structured-stream-parser.mjs";
import { NewStructuredWireEncoder } from "./structured-wire-encoder.mjs";
// Cross-flush streaming-fragment coalescer (spec 2026-11-07 §4.1/§4.2):
// holds the open (message_id, key) run for a bounded window so fragments that
// land in different 16ms flushes become ONE relay record.
import {
  NewRelayDeltaCoalescer,
  DEFAULT_DELTA_COALESCE_MS,
  DEFAULT_DELTA_COALESCE_MAX_BYTES,
} from "./relay-delta-coalescer.mjs";
// Outgoing node-event publish policy (spec 2026-11-07 §4.3): content-hash
// dedupe window + large-payload gzip before encryption.
import {
  NewNodeEventPublishPolicy,
  DEFAULT_NODE_EVENT_DEDUPE_MS,
  DEFAULT_NODE_EVENT_GZIP_MIN_BYTES,
} from "./node-event-publish-policy.mjs";
import { GetAgentList, BuildAgentSummary } from "./agent-registry.mjs";
// Shared whole-line submit semantics for relay-app user input (paste-threshold
// split + delayed \r) — single source with the web input-submit path (§4.6).
import { SubmitToSession_ } from "./pty-submit.mjs";
// cross-node-access m2-t5b (addendum #4 ③): account-identity authority for the
// m2-t7 ⑫ 403 gate. relay-identity.mjs is a sibling service; the static import
// is fine — the module has no state that requires lazy init.
import { FetchRelayVerifyIdentity_ } from "./relay-identity.mjs";
// 2026-10-25 audit fix: shared /v1/machines bare-array extractor (the relay's
// actual contract). node-view-decrypt.mjs imports only node stdlib — no cycle.
import { ExtractMachineRows_ } from "./node-view-decrypt.mjs";
import { SESSIONLESS_CLIENT_TYPES, MSG } from "../protocol.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import {
  FormatNetError_,
  IsTransientNetStatus_,
  NewThrottledLog_,
} from "../utils/net-error-log.mjs";

// issue #90: relay 重试回路（register 退避 / 会话创建 20s 补跑 / rewrap 周期）
// 上的瞬时 fetch 失败逐次 console.warn 会刷屏。模块级 helper 的日志用本实例
// 限频聚合；工厂闭包内的会话日志各用 per-client 实例（见 NewMachineSyncClient）。
const net_warn_module_ = NewThrottledLog_();
import { FilterBridgeHeaders } from "./node-api-headers.mjs";

export const RELAY_SERVER_URL = (process.env.SESSIONDAE_RELAY_BASE_URL || "https://relay.sessiondae.invalid:11002").replace(/\/+$/, "");
const SOCKET_PATH = "/v1/updates";
const RECONNECT_INTERVAL_MS = 3000;
const NO_TOKEN_BACKOFF_STEPS_MS = [3000, 5000, 10000, 30000]; // cap 30s
// Registration failures back off exponentially. Before 2026-11-23 every
// failure reused RECONNECT_INTERVAL_MS (3s, forever), so a permanently
// rejected registration produced an unbounded storm. This ladder remains
// independent of the supervisor transport and auth deadlines.
const REGISTER_BACKOFF_STEPS_MS = [3000, 5000, 10000, 30000, 60000, 300000];
const AUTH_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
// How long a relay's "no v2 route" verdict (404) is trusted before the atomic
// registration is tried again. A relay upgraded while this node keeps running
// is picked up within this window; an old relay sees at most one extra failed
// request per window.
const ATOMIC_REGISTER_RETRY_MS = 10 * 60 * 1000;
// Upper bound on the `delay_ms` a relay-handoff may ask for (contract C4).
const HANDOFF_DELAY_MAX_MS = 60_000;
const MACHINE_ALIVE_INTERVAL_MS = 20000;
// 20s session-alive interval (match relay-session-client.mjs L23). Single global
// timer multiplexes all sessions_ (replaces N per-session timers in the old
// per-PTY SessionSyncClient model — spec §"单个全局 alive timer").
const SESSION_ALIVE_INTERVAL_MS = 20000;
const FETCH_TIMEOUT_MS = 15000;
// 16ms PTY output batch window (match relay-session-client.mjs L24).
// Chunks arriving within the window are concatenated + POSTed in one
// /v3/sessions/:sid/messages to keep throughput reasonable.
const OUTPUT_BATCH_MS = 16;
// Cross-flush streaming-fragment coalescing (spec 2026-11-07 §4.2). The 16ms
// flush above only merges fragments inside one flush; this window lets the
// delta coalescer merge fragments across flushes into ONE relay record.
// 60ms default (spec 2026-11-12-webai-stream-smooth §4.1 — lowered from 300ms
// so the portal mirror refresh follows the provider delta cadence; the old
// 300ms value remains available via the env override below). Env overrides
// are defensive-parsed.
const DELTA_COALESCE_ENV = "SESSIONDAE_RELAY_DELTA_COALESCE_MS";
const DELTA_COALESCE_MAX_BYTES_ENV = "SESSIONDAE_RELAY_DELTA_COALESCE_MAX_BYTES";
function _ParsePositiveIntEnv_(name, fallback) {
  const raw = process.env[name];
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
// Node-event publish policy env knobs (spec 2026-11-07 §4.3). A dedupe value
// of 0 disables dedupe; anything else non-numeric falls back to the default.
const NODE_EVENT_DEDUPE_ENV = "SESSIONDAE_NODE_EVENT_DEDUPE_MS";
const NODE_EVENT_GZIP_MIN_BYTES_ENV = "SESSIONDAE_NODE_EVENT_GZIP_MIN_BYTES";
function _ParseNonNegativeIntEnv_(name, fallback) {
  const raw = process.env[name];
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
// Echo-loop guard ring cap (match relay-session-client.mjs L155).
// ~16s of output at 60 chunks/s — plenty for the echo window (server echoes
// back our POST via `update`/`new-message`, we filter by localId).
const SENT_LOCAL_IDS_MAX = 1000;
// B1 (spec §3.2): pending_records queue caps (drop-oldest past either).
// Records are already-encoded (id/seq/time/localId fixed) — the caps bound the
// remote-mirror retry backlog during sustained relay outage; raw.log retains
// all bytes either way, so dropping is mirror-only data loss.
const PENDING_RECORDS_MAX = 20000;
const PENDING_QUEUE_BYTES_MAX = 64 * 1024 * 1024;
// Raw-PTY byte buffer cap (spec 2026-11-24-unlogged-pending-output-leak §4).
// pending_output buffers chunks until a server session exists — on an UNLOGGED
// node no relay token ever arrives, so without a cap every active session's
// terminal output accumulates without bound (measured: 2000 × 32KB = 63MB
// retained per session, never released). 32MB covers the legitimate window
// (the _StartSession POST + its 3 retries ≈ a few seconds of output) with huge
// headroom; oldest chunks drop past it — mirror-only, raw.log keeps every byte.
const PENDING_OUTPUT_BYTES_MAX = 32 * 1024 * 1024;
// Companion COUNT cap — same dual-cap shape as pending_records above.
// Bytes alone are not enough here: PTY chunk size scales inversely with output
// rate, so a chatty 64-byte-per-write stream reaches 32MB at ~524k array
// elements. Evicting one element per feed then costs a full memmove
// (measured: 387µs/feed at that length — enough to saturate a core and make
// the unlogged node worse than the leak it replaced). Capping the element
// COUNT bounds both the eviction batch (one splice instead of N shifts) and
// the retained descriptor memory. 8192 keeps the legitimate pre-session window
// fully intact (a few seconds of output at typical chunk sizes is far below
// this) while making steady-state eviction O(dropped-batch).
const PENDING_OUTPUT_CHUNKS_MAX = 8192;
// Drop-warn rate limit (wall-clock — never status-based, per project rule 6).
const PENDING_DROP_WARN_INTERVAL_MS = 30000;
// B2 (spec §3.2): POST chunk dual limits — either trip splits the chunk
// (≤500 records/request AND ≤32MB/request). 32MB is 3× headroom under the
// relay-server body limit (100MB) so envelope + JSON overhead can't trip it.
const POST_CHUNK_MAX_RECORDS = 500;
const POST_CHUNK_MAX_BYTES = 32 * 1024 * 1024;
// B3 (spec §3.2): retry backoff for transient/rate-limited drain failures —
// a stopped drain retries via a timer (1s base, doubling, 30s cap) instead of
// hammering on the next 16ms flush tick (audit: 184K futile POSTs during a
// relay outage). 401 is exempt: on401 → _RefreshTokenAndReconnect owns
// recovery (no backoff, no timer — path unchanged).
const FLUSH_RETRY_BACKOFF_BASE_MS = 1000;
const FLUSH_RETRY_BACKOFF_MAX_MS = 30000;

// Node-events publish (cross-node-access m2-t5a): micro-batch queue + retry
// policy for POST /v1/node-events. The publish path is fire-and-forget from
// the node-mirror tap — failures must never throw into callers (iron law
// §5.2). Bounded queue caps memory if the relay is down: OLDEST events drop
// with a warn (only node-level state at stake — relay batch cap is 500).
const NODE_EVENT_BATCH_MAX = 50;             // flush threshold (queue length)
const NODE_EVENT_FLUSH_MS = 250;             // max age of oldest pending event
const NODE_EVENT_TIMEOUT_MS = 10000;         // AbortSignal.timeout for POST
const NODE_EVENT_RETRY_DELAY_MS = 1000;      // single retry wait
// spec 4.3 #4: a 429/5xx Retry-After (whole seconds, clamped 1-10 s) sets the
// next wait; replay events (NODE_EVENT_REPLAY_TYPES) keep retrying past the
// 5-attempt cap with a capped backoff instead of being dropped.
const NODE_EVENT_RETRY_AFTER_MIN_MS = 1000;
const NODE_EVENT_RETRY_AFTER_MAX_MS = 10000;
const NODE_EVENT_REPLAY_RETRY_MAX_MS = 60_000;
const NODE_EVENT_RETRY_MAX_ATTEMPTS = 5;

/** Parse an HTTP Retry-After header for node-events: whole seconds, 1-10 s. */
export function _NodeEventRetryAfterMs_(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const ms = Number(trimmed) * 1000;
  if (!Number.isFinite(ms)) return null;
  return Math.min(NODE_EVENT_RETRY_AFTER_MAX_MS, Math.max(NODE_EVENT_RETRY_AFTER_MIN_MS, ms));
}
// node-api-request RPC (D5 size caps + attach-overhaul §6.1 闸放宽):
// request body 16MB(b64 信封路径闸衡量「解码后字节」,见 case "node-api-
// request" 的 b64 分支;对齐 A 代理 PROXY_MAX_BODY 与 relay
// maxHttpBufferSize 三道闸),8MB response body,25s loopback fetch timeout
// (relay RPC timeout is 30s — 5s RTT buffer).
const NODE_API_REQ_BODY_MAX_BYTES = 16 * 1024 * 1024;
const NODE_API_RESP_BODY_MAX_BYTES = 8 * 1024 * 1024;
const NODE_API_REQ_FETCH_TIMEOUT_MS = 25000;
// relay issue #5: the relay passes the caller's remaining wait on a
// `node-api-request` as `budgetMs` (ms left when the node received the
// request; see relay MR !91). The node then ends its loopback read at that
// time instead of at NODE_API_REQ_FETCH_TIMEOUT_MS, and answers a timeout.
// A request without a usable `budgetMs` is read exactly as before. Zero is a
// budget: the relay sends it when the caller had 100–199 ms left.
function _ReadBudgetMs_(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  // It can only shorten the read.
  return Math.min(NODE_API_REQ_FETCH_TIMEOUT_MS, Math.floor(value));
}
// cross-node-access m2-t5b (spec §⑨A, D6): DEK rewrap to same-account machine
// publicKeys. Same-account machines form the recipient set for the multi-
// recipient sealed DEK envelope so any machine in the account can decrypt
// peer machine metadata + sessions. 5min periodic rewrap keeps the set fresh
// (covers machines that were offline at the last rewrap). The relay MR !39
// surfaces publicKey additively on GET /v1/machines rows.
const MACHINES_REWRAP_INTERVAL_MS = 5 * 60 * 1000;
const MACHINES_LIST_FETCH_TIMEOUT_MS = 10000;

// Pure, exported for unit tests: 0 → 1000 → 2000 → 4000 → … → 30000 → 30000.
export function _NextFlushBackoffMs(current_ms) {
  if (!(current_ms > 0)) return FLUSH_RETRY_BACKOFF_BASE_MS;
  return Math.min(current_ms * 2, FLUSH_RETRY_BACKOFF_MAX_MS);
}

// The wait before the next drain after a rate_limit / transient POST failure
// (spec 4.3 #4): the larger of the exponential step and the relay's
// Retry-After, so a smaller header never makes the node retry more often,
// capped at the same upper bound.
export function _NextFlushWaitMs(backoff_ms, retry_after_ms) {
  const ra = Number.isFinite(retry_after_ms) && retry_after_ms > 0 ? retry_after_ms : 0;
  return Math.min(FLUSH_RETRY_BACKOFF_MAX_MS, Math.max(backoff_ms, ra));
}

// B6 (spec §3.2): pure delta coalescing between the parser output and the
// encode loop. The 16ms flush window IS the coalescing window — old CLIs
// benefit immediately (server-side fix, no CLI upgrade needed). The audit
// found GLM emits empty text deltas every tick (22.5% of one session's
// records were {"text":""} zero information) and thinking deltas word-sliced
// at ~4 chars/record (474 records for one message).
//
// Rule 1 (drop empty deltas — NO message_id/status requirement so old-CLI
//   empty floods drop too): a single-key assistant_message content whose one
//   value is an empty string (text or thinking) carries zero information.
//   Single-key ONLY — complete markers (content:{}) have zero keys and must
//   NEVER be dropped. A dropped delta does NOT break an open run: it never
//   enters the output stream, and the real-world empty flood is interleaved
//   between real deltas — breaking runs on it would defeat the coalescing.
// Rule 2 (merge ADJACENT runs): consecutive events with the SAME defined
//   message_id, status 'streaming', and the same single content key (text |
//   thinking) with non-empty string values merge into one event — the first
//   event's identity wins (type/message_id/status/…, spread semantics),
//   content is { [key]: values concatenated in order }.
// Rule 3: complete markers (content:{} at any status) and every
//   non-assistant_message type pass through untouched AND break any open run.
// m2t5a (portal-login): export the machine-field crypto helpers so the
// portal first-login registration flow can encrypt metadata with the SAME
// bundle format the relay decrypts (no duplicated crypto code).
export { _EncryptWithDataKey as EncryptMachineField_, _DecryptWithDataKey as DecryptMachineField_ };

export function _CoalesceDeltas(events) {
  const out = [];
  let open_event_ = null; // first event of the open run (identity source)
  let open_key_ = null;   // 'text' | 'thinking'
  let open_value_ = "";   // accumulated concatenation
  const FlushRun_ = () => {
    if (open_event_ === null) return;
    out.push({ ...open_event_, content: { [open_key_]: open_value_ } });
    open_event_ = null;
    open_key_ = null;
    open_value_ = "";
  };
  for (const event of events) {
    const content = event?.content;
    if (event?.type !== "assistant_message" || content === null || typeof content !== "object") {
      // Rule 3: every non-assistant_message type (and malformed shapes) passes
      // through untouched AND breaks any open run.
      FlushRun_();
      out.push(event);
      continue;
    }
    const keys = Object.keys(content);
    if (keys.length !== 1) {
      // Rule 3: complete markers (0 keys) + multi-key deltas pass through
      // untouched AND break any open run.
      FlushRun_();
      out.push(event);
      continue;
    }
    const key = keys[0];
    const value = content[key];
    if (value === "" && (key === "text" || key === "thinking")) {
      // Rule 1: zero-information empty delta — drop, run stays open.
      continue;
    }
    const mergeable =
      (key === "text" || key === "thinking") &&
      typeof value === "string" && value.length > 0 &&
      typeof event.message_id === "string" && event.message_id.length > 0 &&
      event.status === "streaming";
    if (!mergeable) {
      FlushRun_();
      out.push(event);
      continue;
    }
    if (open_event_ !== null && open_key_ === key && open_event_.message_id === event.message_id) {
      // Rule 2: extend the ADJACENT run — the head keeps the identity.
      open_value_ += value;
      continue;
    }
    FlushRun_();
    open_event_ = event;
    open_key_ = key;
    open_value_ = value;
  }
  FlushRun_();
  return out;
}

// 401 retry-once guard + auth-failure deadline live on a PER-CLIENT handle
// (`auth_state_`, constructed in NewMachineSyncClient) threaded into the
// module-level register helpers. They used to be module-level, which was
// wrong: the portal pool runs one client per user in a single process, so one
// identity's 5-minute penalty silenced every other user too.

// ---------- Encryption primitives (match happy-cli encryption.ts exactly) ----------

let _nacl = null;
function _Nacl() {
  if (!_nacl) _nacl = require_("tweetnacl");
  return _nacl;
}

function _HappyDir() {
  return process.env.SESSIONDAE_WEB_HOME_DIR || PathJoin(OsHomedir(), ".sessionDae");
}

// Identity material (machine-id / machine-key / access.key) is owned by the
// shared machine-identity module so the login CLI can rotate the same three
// files this client registers. The loaders below are thin adapters kept for
// their original soft-failure semantics (a write error warns, never throws).
function _LoadOrCreateAccessKey() {
  const { access_keypair } = EnsureIdentity_();
  return access_keypair;
}

// AES-256-GCM with 32-byte DEK. Bundle format (matches encryption.ts:encryptWithDataKey):
//   [version=0](1 byte) + nonce(12) + ciphertext + authTag(16)
// Returns base64 string. Inverse of _DecryptWithDataKey.
function _EncryptWithDataKey(plainBytes, dek) {
  const nonce = randomBytes(12); // GCM uses 12-byte nonces
  const cipher = createCipheriv("aes-256-gcm", dek, nonce);
  const encrypted = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Bundle: version(1) + nonce(12) + ciphertext + authTag(16)
  const bundle = Buffer.alloc(1 + 12 + encrypted.length + 16);
  bundle[0] = 0; // version 0
  nonce.copy(bundle, 1);
  encrypted.copy(bundle, 13);
  authTag.copy(bundle, 13 + encrypted.length);
  return bundle.toString("base64");
}

function _DecryptWithDataKey(b64, dek) {
  try {
    const buf = Buffer.from(b64, "base64");
    if (buf.length < 1 + 12 + 16) return null;
    if (buf[0] !== 0) return null; // only version 0
    const nonce = buf.subarray(1, 13);
    const authTag = buf.subarray(buf.length - 16);
    const ciphertext = buf.subarray(13, buf.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", dek, nonce);
    decipher.setAuthTag(authTag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain;
  } catch { return null; }
}

// Write decrypted relay-app input to the PTY stdin. relay-app sends encrypted
// RawRecord JSON: {role:'user', content:{type:'text', text:'...'}, meta:{...}}.
// The web-server used to write the entire JSON blob to the PTY, but the CLI's
// TUI treats stdin bytes as keystrokes — the JSON appeared in the input box
// (paste-detected > 800 chars via usePasteHandler) and was never submitted
// (onPaste only inserts text, doesn't call onSubmit).
//
// Fix: parse JSON, extract content.text, then submit just the text via
// SubmitText_ — the shared whole-line submit semantics (paste-threshold
// split + delayed \r; see services/pty-submit.mjs for the rationale).
//
// Non-JSON data (control input like Ctrl-C \x03) is written raw, no \r.
//
// Minimal stale-interrupt guard (2026-10-14 interrupt spec §6.3): relay-app
// still sends raw bytes without a turn identity, so a delayed Ctrl-C could
// land on an idle prompt (or the next turn). When `get_status` reports the
// session is not running, a control input that is EXACTLY "\x03" is dropped.
// "\x1b" is never dropped — idle slash-command dialogs need Esc to close.
export function _WriteUserInputToSession(local_sid, plainStr, write_to_session, get_status, ctx) {
  let text = null;
  let isJson = false;
  try {
    const record = JSON.parse(plainStr);
    isJson = true;
    if (record && record.role === "user") {
      if (typeof record.content === "string") {
        text = record.content;
      } else if (record.content && typeof record.content.text === "string") {
        text = record.content.text;
      }
    }
  } catch { /* not JSON — control input, write raw */ }

  // JSON that is not role:user (e.g. assistant_message echoes from relay)
  // must be silently dropped — writing raw JSON to PTY stdin would paste
  // into the TUI input box. Only role:user messages are user input from
  // the relay-app; all other JSON is our own echo (machine output).
  if (isJson && text === null) return;

  if (text === null) {
    if (plainStr === "\x03" && typeof get_status === "function" && get_status(local_sid) !== "running") return;
    // Control input (Ctrl-C, etc.) — write raw, no \r
    write_to_session?.(local_sid, plainStr);
  } else {
    // User text — the SAME single-source transport decision the web
    // input-submit path uses (spec 2026-12-11-input-delivery-guarantee §4.3 /
    // A8). Without this the mobile / remote-node entry would keep the old
    // lost-head path and "any platform" would not hold. Relay messages carry
    // no submission_id, so the server mints one; ctx (optional — unit tests
    // omit it) supplies the capability registry, the per-session submit
    // chain and the end-to-end verification arm. Never rejects.
    SubmitToSession_(ctx ?? {}, local_sid, text, undefined, {
      write_fn: (id, data) => write_to_session?.(id, data),
    }).then((res) => {
      // An IMMEDIATE failure (queue refused the frame / old CLI + paste
      // markers) never arms the verifier, so nothing else would ever report
      // it — a relay submit must not fail silently either (spec §4.7 "不静默").
      // Broadcast, not unicast: the mobile client has no socket on this
      // server, and any browser watching the session must see it too.
      if (!res || res.ok !== false || res.reason === "empty" || !ctx) return;
      try {
        Broadcast(ctx, {
          type: MSG.ERROR,
          code: "SUBMIT_NOT_DELIVERED",
          session_id: local_sid,
          submission_id: res.submission_id ?? null,
          text: res.text ?? "",
          reason: res.reason ?? null,
          message: res.reason === "paste_markers"
            ? "当前 CLI 版本无法安全提交含终端粘贴标记的文本 —— 内容已恢复为草稿，请删掉相关片段或升级客户端后重试"
            : "输入未能送达 CLI —— 内容已恢复为草稿，请重试",
        });
      } catch {
        /* observability must never break the relay input path */
      }
    }, () => {});
  }
}

/**
 * Result of a `resume-happy-session` RPC (spec 2026-11-11-session-idle-suspend
 * §4 D5). A live PTY is a plain success; a dead PTY with a surviving local
 * session row is cold-respawned via the injected dep (idle auto-suspend, user
 * stop, crash). Only a missing row is a hard error. Async since review 810,
 * round 3 #11: a resume dep that pre-clears a WSL session's Linux side before
 * respawning it is an async one, and its refusal is this result's error like
 * any other.
 *
 * Exported for unit tests (the RPC case is a thin wrapper).
 */
export async function _ResumeSessionResult_(session_id, { has_session, resume_session } = {}) {
  if (typeof session_id !== "string" || session_id.length === 0) {
    return { type: "error", errorMessage: "sessionId is required" };
  }
  if (typeof has_session === "function" && has_session(session_id)) {
    return { type: "success", sessionId: session_id };
  }
  if (typeof resume_session === "function") {
    try {
      const r = await resume_session(session_id);
      if (r && r.ok === true) return { type: "success", sessionId: session_id };
      return {
        type: "error",
        errorMessage: (r && typeof r.errorMessage === "string" && r.errorMessage)
          || "session not found or PTY exited",
      };
    } catch (err) {
      return { type: "error", errorMessage: String(err?.message || err) };
    }
  }
  return { type: "error", errorMessage: "session not found or PTY exited" };
}

// nacl box (libsodium-compatible) seal data to a recipient publicKey.
// Bundle format (matches encryption.ts:libsodiumEncryptForPublicKey):
//   ephemeralPubKey(32) + nonce(24) + ciphertext
// Returns raw Uint8Array (not base64 — caller decides encoding).
function _LibsodiumEncryptForPublicKey(data, recipientPublicKey) {
  const nacl = _Nacl();
  const ephemeral = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength); // 24
  const encrypted = nacl.box(data, nonce, recipientPublicKey, ephemeral.secretKey);
  const out = new Uint8Array(32 + nonce.length + encrypted.length);
  out.set(ephemeral.publicKey, 0);
  out.set(nonce, 32);
  out.set(encrypted, 32 + nonce.length);
  return out;
}

// Multi-recipient sealed-key envelope (v1). Matches encryption.ts:buildMultiRecipientDataEncryptionKey.
// Format: [version=1](1) + count(4 LE) + per-bundle(4 LE length + libsodiumEncryptForPublicKey bytes)
// recipients must be non-empty.
function _BuildMultiRecipientDek(machineKey, recipientPublicKeys) {
  const nacl = _Nacl();
  const bundles = [];
  for (const recipient of recipientPublicKeys) {
    bundles.push(_LibsodiumEncryptForPublicKey(machineKey, recipient));
  }
  let total = 1 + 4;
  for (const b of bundles) total += 4 + b.length;
  const envelope = Buffer.alloc(total);
  let off = 0;
  envelope[off++] = 1; // version 1 = multi-recipient
  envelope.writeUInt32LE(bundles.length, off); off += 4;
  for (const b of bundles) {
    envelope.writeUInt32LE(b.length, off); off += 4;
    envelope.set(b, off); off += b.length;
  }
  return envelope;
}

// ---------- Machine ID (persistent UUID) ----------

// Shared with the login CLI's `--rebind` path (services/machine-identity.mjs):
// the id it rotates is exactly the one this client registers.
function _LoadOrCreateMachineId() {
  return EnsureIdentity_().machine_id;
}

// ---------- Machine display name (user rename, persisted) ----------
// 2026-10-25 rename fix: the user-set display name must survive restarts and
// be readable WITHOUT the relay. Before this, /api/node-list's self entry
// hardcoded os.hostname(), so a rename never showed locally, and a restart
// reverted even the relay row (boot re-register sent the hostname default).
// Persisted beside machine-id (same dir, same soft-write pattern). Writers:
// RenameMachine (web UI) + cli-rename.mjs (`sessionDae rename`). Reader:
// GetMachineDisplayName (below) → /api/node-list self entry.

function _MachineDisplayNamePath() {
  return PathJoin(_HappyDir(), "machine-display-name");
}

/** Read + validate the persisted display name. Returns the trimmed name
 *  (1..64 chars, mirroring RenameMachine's validation) or null when
 *  absent/invalid. Never creates the file — no rename yet = hostname default. */
function _LoadMachineDisplayName() {
  try {
    const raw = readFileSync(_MachineDisplayNamePath(), "utf8").trim();
    return raw.length >= 1 && raw.length <= 64 ? raw : null;
  } catch {
    return null;
  }
}

/** Best-effort persist (fire-safe, mirrors _LoadOrCreateMachineId's soft
 *  write): a failure warns but never fails the rename — the in-memory var
 *  still carries the name for subsequent re-registrations. */
function _PersistMachineDisplayName_(name) {
  try {
    mkdirSync(_HappyDir(), { recursive: true, mode: 0o700 });
    writeFileSync(_MachineDisplayNamePath(), name, { mode: 0o600 });
  } catch (e) {
    console.warn("[relay-machine-client] machine-display-name write failed:", e.message);
  }
}

// ---------- Machine key / DEK (persistent AES-256-GCM key) ----------

function _MachineKeyPath() {
  return PathJoin(_HappyDir(), "machine-key");
}

// The machineKey (DEK) MUST persist across restarts. It is the AES-256-GCM key
// that seals machine metadata/daemonState (and per-session data). If we
// regenerated the DEK on every restart, the server would still hold the OLD
// sealed envelope, so the app would unseal the OLD DEK while our metadata is
// sealed with a NEW one → the machine renders unreadable forever. Persisting
// the DEK keeps the envelope and our metadata in the same key.
//
// Storage lives in services/machine-identity.mjs (shared with the login CLI,
// which must rotate it together with machine-id / access.key).
function _LoadOrCreateMachineKey() {
  return EnsureIdentity_().machine_key;
}

// ---------- Machine registration (POST /v1/machines) ----------
//
// Returns a STRUCTURED result so Start() can tell a permanent verdict from a
// transient one:
//   { ok: true }                              registered (or already ours)
//   { ok: false, reason: "machine_id_conflict" }  id owned by ANOTHER account
//   { ok: false, reason: "auth" }             token rejected after retry
//   { ok: false, reason: "transient" }        network / 5xx — retry later
// Before 2026-11-23 every failure collapsed into `false` and Start() retried
// on a fixed 3s timer, so a permanently-rejected id produced an unbounded
// request storm (3300+ attempts, ~50% of relay traffic at peak).

async function _RegisterMachine({ serverUrl, token, machineId, dek, metadata, daemonState, dataEncryptionKey, on401, backoff, warn = net_warn_module_ }) {
  const url = `${serverUrl}/v1/machines`;
  const body = {
    id: machineId,
    metadata: _EncryptWithDataKey(Buffer.from(JSON.stringify(metadata)), dek),
    daemonState: daemonState ? _EncryptWithDataKey(Buffer.from(JSON.stringify(daemonState)), dek) : undefined,
    dataEncryptionKey: dataEncryptionKey, // base64 sealed DEK, or undefined
  };
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.status === 200 || resp.status === 201) {
      console.log("[relay-machine-client] machine registered:", machineId);
      backoff.retried = false;
      return { ok: true };
    }
    if (resp.status === 401) {
      console.warn("[relay-machine-client] register 401, refreshing token + retry once");
      if (!backoff.retried) {
        backoff.retried = true;
        on401?.(token); // _RefreshTokenAndReconnect — will re-Start with fresh token
        return { ok: false, reason: "auth" };
      }
      console.warn("[relay-machine-client] register 401 after retry, backing off 5 min (refresh token expired, user must re-login Canon)");
      backoff.until = Date.now() + AUTH_FAILURE_BACKOFF_MS;
      return { ok: false, reason: "auth" };
    }
    if (resp.status === 409) {
      // Two very different meanings share this status:
      //   MACHINE_ID_CONFLICT — the id is registered to ANOTHER account (a home
      //     copied from someone else's install). Retrying is useless; the
      //     caller must rotate the local identity.
      //   no code            — OUR row already exists (idempotent re-register,
      //     and every pre-409 relay build behaves this way).
      const body = await _ReadJsonQuietly_(resp);
      if (body?.error?.code === "MACHINE_ID_CONFLICT") {
        console.warn("[relay-machine-client] machine id belongs to another account:", machineId);
        backoff.retried = false;
        return { ok: false, reason: "machine_id_conflict" };
      }
      console.log("[relay-machine-client] machine already registered:", machineId);
      backoff.retried = false;
      return { ok: true };
    }
    const status_line = `[relay-machine-client] register failed: ${resp.status}`;
    if (IsTransientNetStatus_(resp.status)) warn.Warn_("register_status", status_line);
    else console.warn(status_line);
    return { ok: false, reason: "transient" };
  } catch (e) {
    warn.Warn_("register", `[relay-machine-client] register error: ${FormatNetError_(e)}`);
    return { ok: false, reason: "transient" };
  }
}

/** Best-effort JSON body read; a non-JSON error page must not throw. */
async function _ReadJsonQuietly_(resp) {
  try {
    return await resp.json();
  } catch {
    return null;
  }
}

// ---------- Atomic machine registration (POST /v2/machines/register) ----------
// Contract C1 (refactor program 2026-12-19 §4.3): the machine row, its public
// key and its key envelope are written in one transaction, so viewers are
// never told about a machine whose keys are only half registered. Same
// structured result as _RegisterMachine, plus one verdict:
//   { ok: false, reason: "unsupported" }   the relay has no v2 route (404), or
//                                          already holds a different public key
//                                          for this id (409 PUBLIC_KEY_ALREADY_SET),
//                                          or rejects this request as invalid
//                                          (400 — e.g. a malformed public key)
// All mean "let the step-wise flow handle it". Only the 404 is remembered.
async function _RegisterMachineAtomic({ serverUrl, token, machineId, dek, metadata, daemonState, dataEncryptionKey, publicKey, on401, backoff, warn = net_warn_module_ }) {
  const url = `${serverUrl}/v2/machines/register`;
  const body = {
    id: machineId,
    metadata: _EncryptWithDataKey(Buffer.from(JSON.stringify(metadata)), dek),
    daemonState: _EncryptWithDataKey(Buffer.from(JSON.stringify(daemonState)), dek),
    dataEncryptionKey,
    publicKey,
  };
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.status === 200 || resp.status === 201) {
      console.log("[relay-machine-client] machine registered (atomic):", machineId);
      backoff.retried = false;
      return { ok: true };
    }
    if (resp.status === 404) {
      warn.Warn_("atomic_register_unsupported", "[relay-machine-client] relay has no atomic registration, using the step-wise flow");
      backoff.retried = false;
      return { ok: false, reason: "unsupported" };
    }
    if (resp.status === 400) {
      // The relay refused this request itself (INVALID_PUBLIC_KEY). Retrying
      // v2 cannot succeed; the step-wise flow still registers the machine row.
      console.warn("[relay-machine-client] atomic registration rejected as invalid, using the step-wise flow");
      backoff.retried = false;
      return { ok: false, reason: "unsupported", remember: false };
    }
    if (resp.status === 401) {
      console.warn("[relay-machine-client] atomic register 401, refreshing token + retry once");
      if (!backoff.retried) {
        backoff.retried = true;
        on401?.(token); // _RefreshTokenAndReconnect — will re-Start with fresh token
        return { ok: false, reason: "auth" };
      }
      console.warn("[relay-machine-client] atomic register 401 after retry, backing off 5 min (refresh token expired, user must re-login Canon)");
      backoff.until = Date.now() + AUTH_FAILURE_BACKOFF_MS;
      return { ok: false, reason: "auth" };
    }
    if (resp.status === 409) {
      const error = await _ReadJsonQuietly_(resp);
      if (error?.error?.code === "MACHINE_ID_CONFLICT") {
        console.warn("[relay-machine-client] machine id belongs to another account:", machineId);
        backoff.retried = false;
        return { ok: false, reason: "machine_id_conflict" };
      }
      // A different public key is already stored for this id. The step-wise
      // flow compares the stored key with ours and refuses on a mismatch;
      // keep that check rather than re-implementing it here.
      console.warn("[relay-machine-client] atomic registration refused:", error?.error?.code ?? resp.status);
      backoff.retried = false;
      return { ok: false, reason: "unsupported" };
    }
    const status_line = `[relay-machine-client] atomic register failed: ${resp.status}`;
    if (IsTransientNetStatus_(resp.status)) warn.Warn_("atomic_register_status", status_line);
    else console.warn(status_line);
    return { ok: false, reason: "transient" };
  } catch (e) {
    warn.Warn_("atomic_register", `[relay-machine-client] atomic register error: ${FormatNetError_(e)}`);
    return { ok: false, reason: "transient" };
  }
}

// ---------- Public key registration (POST /v1/machines/:id/public-key) ----------

async function _RegisterPublicKey({ serverUrl, token, machineId, publicKeyBase64, on401, backoff, warn = net_warn_module_ }) {
  const url = `${serverUrl}/v1/machines/${encodeURIComponent(machineId)}/public-key`;
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ publicKey: publicKeyBase64 }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.status === 200 || resp.status === 201) {
      console.log("[relay-machine-client] public key registered:", machineId);
      backoff.retried = false;
      return true;
    }
    if (resp.status === 401) {
      console.warn("[relay-machine-client] public-key register 401, refreshing token + retry once");
      if (!backoff.retried) {
        backoff.retried = true;
        on401?.(token);
        return false;
      }
      console.warn("[relay-machine-client] public-key register 401 after retry, backing off 5 min (refresh token expired, user must re-login Canon)");
      backoff.until = Date.now() + AUTH_FAILURE_BACKOFF_MS;
      return false;
    }
    if (resp.status === 409) {
      // A publicKey is already registered. Verify it matches ours — a different
      // key could indicate substitution (attacker with Canon token or DB write
      // access pre-registered a different key). If mismatch, refuse + retry
      // next Start. Impact of mismatch: app can't decrypt (rewrap still seals
      // to app's contentPublicKey, not the stored key) — not data exfiltration,
      // but the substitution goes undetected without this check.
      //
      // Unreadable stored key (null — relay blip / 5xx on the probe) is NOT
      // success: reporting "registered" would flip public_key_registered_ and
      // suppress the retry that would confirm the key. Treat as failure.
      const stored = await _FetchMachinePublicKey({ serverUrl, token, machineId, warn });
      if (stored === null) {
        console.warn("[relay-machine-client] public-key 409 but stored key unreadable for", machineId,
          "— retrying on next Start");
        return false;
      }
      if (stored !== publicKeyBase64) {
        console.warn("[relay-machine-client] public key MISMATCH for", machineId,
          "— stored:", stored, "ours:", publicKeyBase64, "— possible substitution, refusing");
        return false;
      }
      console.log("[relay-machine-client] public key already registered:", machineId);
      backoff.retried = false;
      return true;
    }
    const status_line = `[relay-machine-client] public-key register failed: ${resp.status}`;
    if (IsTransientNetStatus_(resp.status)) warn.Warn_("public_key_status", status_line);
    else console.warn(status_line);
    return false;
  } catch (e) {
    warn.Warn_("public_key", `[relay-machine-client] public-key register error: ${FormatNetError_(e)}`);
    return false;
  }
}

// ---------- Fetch machine publicKey (GET /v1/machines/:id) ----------

// Used to verify a 409 from public-key registration: if a different key is
// already stored, it indicates substitution (see _RegisterPublicKey 409 path).
async function _FetchMachinePublicKey({ serverUrl, token, machineId, warn = net_warn_module_ }) {
  const url = `${serverUrl}/v1/machines/${encodeURIComponent(machineId)}`;
  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: { "Authorization": `Bearer ${token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data?.machine?.publicKey ?? null;
  } catch (e) {
    warn.Warn_("fetch_machine_public_key", `[relay-machine-client] fetch machine public key error: ${FormatNetError_(e)}`);
    return null;
  }
}

async function _FetchAccountContentPublicKeys({ serverUrl, token, warn = net_warn_module_ }) {
  // Merge BOTH the singular (AccountKey.accountContentPublicKey — the
  // server-brokered AK's publicKey) AND the plural (AccountContentPublicKey
  // rows — all keys the app registered via PUT /v1/account/public-keys).
  // The singular used to be returned alone (skipping the plural when it
  // succeeded), which dropped any additional keys the app registered after
  // re-login with a new contentKeyPair. Sealing for ALL registered keys
  // (multi-recipient v1 envelope) ensures the app can unseal regardless of
  // which key it currently holds — the root cause of the 83k session-DEK
  // decrypt failures (machine_client sealed for a stale singular key while
  // the app held a newer plural-registered key).
  const keys = new Set();
  try {
    const singular = await fetch(`${serverUrl}/v1/account/account-public-key`, {
      method: "GET",
      headers: { "Authorization": `Bearer ${token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (singular.ok) {
      const data = await singular.json();
      if (typeof data?.accountContentPublicKey === "string") {
        keys.add(data.accountContentPublicKey);
      }
    }
  } catch (e) {
    warn.Warn_("fetch_account_public_key", `[relay-machine-client] fetch account public key error: ${FormatNetError_(e)}`);
  }

  try {
    const legacy_set = await fetch(`${serverUrl}/v1/account/public-keys`, {
      method: "GET",
      headers: { "Authorization": `Bearer ${token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (legacy_set.ok) {
      const data = await legacy_set.json();
      if (Array.isArray(data?.publicKeys)) {
        for (const k of data.publicKeys) {
          if (typeof k === "string") keys.add(k);
        }
      }
    }
  } catch (e) {
    warn.Warn_("fetch_account_public_keys", `[relay-machine-client] fetch account public keys error: ${FormatNetError_(e)}`);
  }

  return Array.from(keys);
}

// ---------- Machine socket handshake (contract C3) ----------
// `handshake.auth.caps` is a string array. "inputAck" promises the relay that
// this node answers an acknowledged `node-input` with {ok:true} / {ok:false,
// code}; a node that declares it and stays silent is reported as node_timeout.
// The declaration follows what the bridge can do right now (the ack entry
// point exists), never a version number, so the node client and the bridge
// may ship in either order.
export function BuildMachineHandshakeAuth({ token, machineId, suiteVersion, linkRole, bridge, diag, trace }) {
  const caps = typeof bridge?.DispatchInputWithAck === "function" ? ["inputAck"] : [];
  const auth = {
    token,
    clientType: "machine-scoped",
    machineId,
    happyClient: "sessionDae/1.0",
    suiteVersion,
    linkRole,
    caps,
  };
  // spec 4.4 #6-3: node stall evidence rides along when available; absent
  // fields stay byte-identical to the old handshake for old relays/nodes.
  const normalized_diag = NormalizeLinkDiag_(diag);
  if (normalized_diag) auth.diag = normalized_diag;
  if (trace) auth.linkTrace = trace;
  return auth;
}

// Hand one acknowledged `node-input` to the bridge's ack entry point. The
// bridge calls `ack({ok:true})` once the input is written to the terminal and
// `ack({ok:false, code})` to refuse it; the answer is passed to the socket
// callback exactly as given. Only the first answer is forwarded. A bridge
// that throws, or refuses without answering, is answered here with a refusal:
// an acknowledged input must never be left unanswered by the node itself.
function _DispatchAcknowledgedNodeInput_(bridge, machine_id, session_id, msg, socket_ack) {
  let settled = false;
  const answer = (value) => {
    if (settled) return;
    settled = true;
    try { socket_ack(value); } catch { /* the relay's own timeout covers a lost answer */ }
  };
  let outcome;
  try {
    outcome = bridge.DispatchInputWithAck(machine_id, session_id, msg, { ack: answer });
  } catch {
    answer({ ok: false, code: "node_error" });
    return;
  }
  if (settled || !outcome || typeof outcome !== "object" || outcome.accepted !== false) return;
  answer({ ok: false, code: typeof outcome.reason === "string" && outcome.reason ? outcome.reason : "node_error" });
}

// ---------- Factory ----------

export function NewMachineSyncClient({ ctx, disabled = false, deps = {} }) {
  // m1t6 portal identity pool (spec §A): when `deps.identity` is supplied, the
  // client skips all disk reads/writes for machine identity material (machine-id,
  // access.key, machine-key) and all relay registration POSTs. The identity is
  // pre-registered at portal login time (MR-2) and held fully in-memory by the
  // pool; this client just rides the relay socket as the data channel. Explicit
  // deps (deps.ensure_token / deps.machine_id / deps.machine_key) keep priority
  // over identity so existing tests that inject only one of them still work.
  const identity_ = deps.identity ?? null;
  const suiteVersion = /^1\.0\.\d{1,5}$/.test(ctx?.config?.server_version) ? ctx.config.server_version : "unknown";
  const link = identity_ ? null : ctx?.relay_supervisor?.machine;
  const ensure_token_ = deps.ensure_token
    ?? (identity_ ? (async () => identity_.token) : _DefaultEnsureToken);
  // `let` because the identity can be rotated underneath a running process
  // (`sessionDae login --rebind`) and Start() adopts the new one from disk.
  let machine_id_ = deps.machine_id ?? identity_?.machine_id ?? _LoadOrCreateMachineId();
  // Identity rotation seam. `deps.rotate_identity` lets tests (and embedders
  // that pin an identity) supply rotation without touching a real home dir.
  const rotate_identity_ = deps.rotate_identity
    ?? ((opts) => RotateIdentity_(opts));
  // A pinned machine_id means an external owner of the identity — rotating the
  // on-disk one underneath it would be wrong.
  const identity_pinned_ = typeof deps.machine_id === "string" && deps.machine_id.length > 0;
  // Auth-failure gate is PER CLIENT. It used to be a module-level scalar, which
  // meant one identity's 5-minute penalty silenced every other client in the
  // process — the portal pool runs one client per user, so a single user's
  // expired token would have blacked out everyone else for 5 minutes.
  // Per-client auth state shared with the module-level register helpers.
  const auth_state_ = { until: 0, retried: false };
  const server_url_ = deps.server_url ?? RELAY_SERVER_URL;
  const hostname_ = deps.hostname ?? (() => OsHostname());
  // identity_.access_keypair takes precedence (the portal's identity is the
  // main entry); deps.access_keypair is a symmetric seam for tests that don't
  // want to touch disk but don't have a full identity either.
  // `let` for the same rotation reason as machine_id_ (see _AdoptIdentityFromDisk).
  let access_keypair_ = identity_?.access_keypair ?? (deps.access_keypair ?? _LoadOrCreateAccessKey());
  let machine_key_ = deps.machine_key ?? identity_?.machine_key ?? _LoadOrCreateMachineKey();
  let public_key_b64_ = Buffer.from(access_keypair_.publicKey).toString("base64");
  // Injected session ops (so RPC handlers don't touch pty_manager/session_store directly)
  const spawn_session_ = deps.spawn_session ?? null;     // (directory, agent) => session_id
  const stop_session_ = deps.stop_session ?? null;        // (session_id) => void
  const write_to_session_ = deps.write_to_session ?? null; // (session_id, text) => void
  const has_session_ = deps.has_session ?? null;          // (session_id) => boolean (for resume)
  const resume_session_ = deps.resume_session ?? null;    // (session_id) => { ok, errorMessage? } (cold respawn)
  const on_ready_ = deps.on_ready ?? null;                // () => void, called after socket connect
  const socket_factory_ = deps.socket_factory ?? _DefaultSocketFactory;
  // B1 (spec §3.2): pending_records queue caps — test-injectable via deps,
  // defaults are the production constants.
  const pending_records_max_ = deps.pending_records_max ?? PENDING_RECORDS_MAX;
  const pending_queue_bytes_max_ = deps.pending_queue_bytes_max ?? PENDING_QUEUE_BYTES_MAX;
  // Raw-PTY buffer dual cap (spec 2026-11-24-unlogged-pending-output-leak §4)
  // — same test-injectable seam shape as the two caps above.
  const pending_output_bytes_max_ = deps.pending_output_bytes_max ?? PENDING_OUTPUT_BYTES_MAX;
  const pending_output_chunks_max_ = deps.pending_output_chunks_max ?? PENDING_OUTPUT_CHUNKS_MAX;
  // B2 (spec §3.2): POST chunk dual limits — test-injectable via deps,
  // defaults are the production constants.
  const post_chunk_max_records_ = deps.post_chunk_max_records ?? POST_CHUNK_MAX_RECORDS;
  const post_chunk_max_bytes_ = deps.post_chunk_max_bytes ?? POST_CHUNK_MAX_BYTES;
  // Cross-flush delta coalescing window (spec 2026-11-07 §4.2) — test-injectable.
  const delta_coalesce_ms_ = deps.delta_coalesce_ms
    ?? _ParsePositiveIntEnv_(DELTA_COALESCE_ENV, DEFAULT_DELTA_COALESCE_MS);
  const delta_coalesce_max_bytes_ = deps.delta_coalesce_max_bytes
    ?? _ParsePositiveIntEnv_(DELTA_COALESCE_MAX_BYTES_ENV, DEFAULT_DELTA_COALESCE_MAX_BYTES);
  // Outgoing node-event dedupe/gzip policy (spec 2026-11-07 §4.3).
  const node_event_publish_policy_ = NewNodeEventPublishPolicy({
    dedupe_window_ms: deps.node_event_dedupe_ms
      ?? _ParseNonNegativeIntEnv_(NODE_EVENT_DEDUPE_ENV, DEFAULT_NODE_EVENT_DEDUPE_MS),
    gzip_min_bytes: deps.node_event_gzip_min_bytes
      ?? _ParsePositiveIntEnv_(NODE_EVENT_GZIP_MIN_BYTES_ENV, DEFAULT_NODE_EVENT_GZIP_MIN_BYTES),
  });
  // Node-events retry seams (spec 4.3 #4) — test-injectable; defaults are the
  // production constants.
  const node_event_retry_delay_ms_ = deps.node_event_retry_delay_ms ?? NODE_EVENT_RETRY_DELAY_MS;
  const node_event_retry_jitter_ms_ = deps.node_event_retry_jitter_ms ?? 250;
  const node_event_replay_retry_max_ms_ = deps.node_event_replay_retry_max_ms ?? NODE_EVENT_REPLAY_RETRY_MAX_MS;

  // Account/app contentPublicKeys used to build the multi-recipient
  // dataEncryptionKey envelope sent in POST /v1/machines and /v1/sessions.
  // The relay-app decrypts with the matching account/app private key; the
  // machine's own publicKey is only for machine RPC rewrap and is not a valid
  // relay-app recipient. Additional app keys are collected from rewrap calls.
  // Base64 strings for dedup. Overridable via deps.app_content_public_keys for tests.
  const app_content_public_keys_ = deps.app_content_public_keys ?? new Set();

  // cross-node-access m2-t5b (spec §⑨A, D6): same-account machine publicKeys
  // (b64 strings). Combined with app_content_public_keys_ at _BuildSealedDek
  // time so the relay row's dataEncryptionKey envelope carries a wider recipient
  // set — any machine in this account can decrypt peer machine metadata +
  // sessions. Excludes self (machine_id_) — self owns the DEK, doesn't need to
  // be a recipient. Overridable via deps.machines_public_keys for tests.
  const machines_public_keys_ = deps.machines_public_keys ?? new Set();
  // Periodic rewrap timer (5min, unref'd) — keeps machines_public_keys_ fresh
  // for machines that were offline at the last rewrap. Cleared in Stop().
  let machines_rewrap_timer_ = null;
  // cross-node-access m2-t5b (addendum #4 ③): cached relay-device identity for
  // the m2-t7 ⑫ 403 gate. Resolved via FetchRelayVerifyIdentity_ (POST
  // /v1/auth/relay/device/verify). null when not yet resolved (no negative
  // cache — transient relay failures shouldn't pin null; only call when cache
  // empty to avoid hammering the relay).
  let device_token_account_ = null;
  // cross-node-access m2-t5b (spec §⑬, D6 file-map ⑥): user-set display name.
  // When set, _BuildMachineMetadata uses this instead of the hostname-default;
  // re-registrations keep the custom name. 2026-10-25 fix: seeded from the
  // persisted machine-display-name file at boot (rename survives restarts —
  // previously a boot re-register reverted the relay row to the hostname
  // default). deps.machine_display_name injection mirrors deps.machine_id.
  let machine_display_name_ = deps.machine_display_name ?? _LoadMachineDisplayName();

  let socket_ = null;
  let untrack_ = null;
  let missing_ = false;
  let checking_ = null;
  let check_after_ = 0;
  let probe_failures_ = 0;
  let token_ = null;
  let stopped_ = false;
  let reconnect_timer_ = null;
  let planned_departure_socket_ = null;
  let no_token_backoff_timer_ = null;
  let no_token_step_ = 0;
  // Registration-failure backoff ladder position (reset on success). Separate
  // from no_token_step_ — "no credential yet" and "relay rejected us" are
  // different conditions with different recovery paths.
  let registered_step_ = 0;
  // Date.now() of the relay's last "no v2 route" verdict; 0 = none remembered.
  let atomic_unsupported_at_ = 0;
  let alive_timer_ = null;
  // Single global session-alive timer (multiplex). Fires every SESSION_ALIVE_INTERVAL_MS
  // and emits session-alive for every sessions_ entry with a server_session_id. Replaces
  // the N per-session timers in the old SessionSyncClient model (spec §"单个全局 alive timer").
  let session_alive_timer_ = null;
  let auth_fail_count_ = 0;
  let metadata_version_ = 0;
  let daemon_state_version_ = 0;
  let registered_ = false;
  let public_key_registered_ = false;
  // B2 (spec §3.2): wall-clock ms of the last rejected-chunk drop warn.
  // Rate-limits the console.warn for dropped 4xx chunks to once per 30s
  // (wall-clock, never status-based — per project rule 6).
  let chunk_drop_warn_at_ = 0;
  // issue #90: per-client 墙钟限频聚合日志（relay 瞬时网络失败重试回路逐次
  // console.warn 刷屏）。独立实例保证 portal 池里一个用户的限频窗口不会吞掉
  // 另一个用户的日志，也保证测试之间互不串扰。
  const net_warn_ = NewThrottledLog_();

  // ---------- RPC method list (base names) ----------
  // Each registers as `${machineId}:${baseMethod}` via rpc-register on connect.
  const RPC_METHODS = [
    "spawn-happy-session",
    "stop-session",
    "resume-happy-session",
    "stop-daemon",
    "rewrap-machine-key",
    "list-agents",  // relay-app agent list fetch (step 3, spec §4.3)
    "set-session-param", // app 切模型反向 RPC (spec §5.5 + §4.2.3, t-13)
    // cross-node-access m2-t5a (plan D4/D5 + GREEN #4): request-plane RPC lets
    // another machine's relay-app issue a loopback fetch against this machine's
    // own HTTP server. The 25s fetch timeout is shorter than relay's 30s RPC
    // timeout (5s RTT buffer). Body caps: 1MB request, 8MB response.
    "node-api-request",
    // cross-node-reliability t-control-b (spec §4 R2/R3): control-plane RPC
    // rides the ack'd RPC envelope. Another machine's relay-app (or A-side
    // consumer) forwards a machine-scope control message (the 7-type
    // MACHINE_SCOPE_CONTROL_TYPES set) to this machine's B-side bridge via
    // ctx.virtual_connection_manager.DispatchInput. The case body returns the
    // SAME {ok:true}/{ok:false,error} envelope shape node-api-request uses —
    // the A-side decodes with NodeApiRequest's envelope handler. Accepted →
    // {ok:true} receipt (the handler kickoff is fire-and-forget inside
    // DispatchInput; the receipt means "B accepted into its handler pipeline",
    // NOT "handler completed"). Rejected → {ok:false, error: outcome.reason}.
    // Exception (contract C5): a history-request is answered in the RPC's
    // return value — see the case body.
    "node-control-request",
  ];

  // Methods whose request params AND response payload are plain base64(JSON)
  // instead of machine-DEK-encrypted bundles (rewrap-machine-key carries no
  // sensitive content and its caller cannot obtain this machine's DEK).
  const PLAINTEXT_RPC_METHODS = new Set(["rewrap-machine-key"]);

  function _PrefixedMethod(base) { return `${machine_id_}:${base}`; }

  // ---------- Machine metadata builder ----------
  // Renamed from _BuildMetadata to avoid shadowing the imported _BuildMetadata
  // (3-arg, session shape {workspace, path, machineId, features, source}) from
  // relay-session-client.mjs. _StartSession calls the import for session-shape
  // metadata; this local builder is machine-shape only (host/displayName/...).
  function _BuildMachineMetadata() {
    const platform = process.platform;
    let osType;
    if (platform === "darwin") osType = "mac";
    else if (platform === "win32") osType = "win";
    else if (platform === "linux") {
      // 容器检测: /.dockerenv 或 /home/caros(CLAUDE.md 容器环境标志)
      osType = (existsSync("/.dockerenv") || existsSync("/home/caros")) ? "container" : "linux";
    } else osType = platform;
    const hostname = hostname_();
    const now = Date.now();
    const rpcAvailable = has_session_ != null;
    // Field shape MUST satisfy relay-app's MachineMetadataSchema (Zod). happyHomeDir
    // is a top-level required string; cliAvailability/resumeSupport are optional but,
    // IF present, are validated as COMPLETE objects — a partial object (missing
    // detectedAt / requiresSameMachine / requiresHappyAgentAuth) fails safeParse and
    // the whole metadata decrypts to null, so the machine renders as an unreadable
    // machine-id. Mirror happy-cli's detectCLIAvailability/detectResumeSupport shape.
    return {
      host: hostname,
      // cross-node-access m2-t5b (spec §⑬, D6 file-map ⑥): user-set name wins;
      // null falls back to the os-type-suffixed hostname default below.
      // displayName: `${hostname} (${osType})` — app shows this as machine name, 带系统类型 or user-set name
      displayName: machine_display_name_ ?? `${hostname} (${osType})`,
      homeDir: OsHomedir(),     // app uses for path resolution
      happyHomeDir: _HappyDir(), // required by schema; sessionDae state dir (~/.sessionDae)
      platform: process.platform,
      happyCliVersion: "sessionDae/1.0",
      // P3 boot-data family (issue #37): advertise this node's suite version so
      // portal/peer consumers can show the TARGET node's version (top bar) and
      // detect legacy nodes (serverVersion absent = code predates the boot-data
      // family). Additive and safe: relay-app's MachineMetadataSchema is a
      // non-strict Zod object (unknown keys stripped, never rejected). null
      // when the entry never set ctx.config.server_version — serializes as an
      // explicit null, which the consumer's tri-state gate reads the same as
      // an absent key (both mean "did not advertise").
      serverVersion: ctx?.config?.server_version ?? null,
      cliAvailability: { claude: true, codex: false, gemini: false, openclaw: false, detectedAt: now },
      resumeSupport: {
        rpcAvailable,
        requiresSameMachine: true,
        requiresHappyAgentAuth: false,
        happyAgentAuthenticated: false,
        detectedAt: now,
      },
      // Contract C5: `history_rpc: true` tells webai this node answers a
      // history-request in the RPC return value. Read from the bridge each
      // time metadata is built, so the declaration never runs ahead of what
      // the installed bridge can do (webai keeps the node-input path otherwise).
      caps: { history_rpc: ctx?.virtual_connection_manager?.capabilities?.history_rpc === true },
    };
  }

  function _BuildDaemonState() {
    return {
      status: "running",
      pid: process.pid,
      httpPort: ctx?.config?.port ?? 0,
      startedAt: Date.now(),
      shutdownRequestedAt: null,
      shutdownSource: null,
    };
  }

  // ---------- Build sealed DEK (for POST /v1/machines + rewrap) ----------
  // cross-node-access m2-t5b (spec §⑨A, D6): recipients = app content
  // publicKeys ∪ same-account machine publicKeys. The relay-app unseals with
  // the matching account/app private key; same-account peer machines unseal
  // with their own machine nacl-box private key (the access.key pair). Dedup
  // by b64 string — a key that's both an app key and a machine key only needs
  // one bundle. Decode b64 + keep only 32-byte buffers (silently drop garbage
  // — same defense as the original app-key-only path). Both sets empty →
  // return undefined so the no-recipient gate in _RegisterMachine stays
  // untouched (POST body's dataEncryptionKey stays undefined; the relay-app
  // rewrap healer fires later once any key lands).
  function _BuildSealedDek() {
    if (app_content_public_keys_.size === 0 && machines_public_keys_.size === 0) return undefined;
    const seen_b64_ = new Set();
    const recipients = [];
    for (const set of [app_content_public_keys_, machines_public_keys_]) {
      for (const b64 of set) {
        if (typeof b64 !== "string" || b64.length === 0) continue;
        if (seen_b64_.has(b64)) continue;
        const pk = Buffer.from(b64, "base64");
        if (pk.length === 32) {
          seen_b64_.add(b64);
          recipients.push(pk);
        }
      }
    }
    if (recipients.length === 0) return undefined;
    return Buffer.from(_BuildMultiRecipientDek(machine_key_, recipients)).toString("base64");
  }

  // Backfill sessions that were skipped in _StartSession because no app
  // contentPublicKey was known yet (rewrap hadn't happened). Called from the
  // rewrap-machine-key RPC handler after a fresh contentPublicKey is added.
  // Walks sessions_ and re-invokes _StartSession for any entry without a
  // server_session_id and not stopped. _StartSession's idempotency guard
  // (line ~954) + the now-non-undefined _BuildSealedDek() keep this safe even
  // if invoked multiple times or concurrently with an in-flight Start.
  async function _BackfillPendingDekSessions() {
    if (stopped_) return;
    // Snapshot the keys before iteration: _StartSession may delete/replace
    // entries during await (Stop/NotifyPtyExit from other paths), and a Map
    // iterator invalidated mid-iteration throws.
    const local_sids = [...sessions_.keys()];
    for (const local_sid of local_sids) {
      const st = sessions_.get(local_sid);
      if (!st || st.server_session_id || st.stopped) continue;
      try {
        await _StartSession(local_sid, { cwd: st.cwd, features: st.features });
      } catch (e) {
        net_warn_.Warn_("backfill_start", `[relay-machine-client] backfill start failed for ${local_sid}: ${FormatNetError_(e)}`);
      }
    }
  }

  // ---------- RPC handlers (decrypt params, encrypt response) ----------
  async function _HandleRpcRequest(data, callback, transfers) {
    const baseMethod = data.method.includes(":") ? data.method.split(":").slice(1).join(":") : data.method;
    try {
      // Decrypt params (base64 encrypted string). rewrap-machine-key is
      // plaintext (see PLAINTEXT_RPC_METHODS).
      let params;
      if (PLAINTEXT_RPC_METHODS.has(baseMethod)) {
        params = data.params ? JSON.parse(Buffer.from(data.params, "base64").toString("utf8")) : {};
      } else if (data.params) {
        const plain = _DecryptWithDataKey(data.params, machine_key_);
        params = plain ? JSON.parse(plain.toString("utf8")) : {};
      } else {
        params = {};
      }

      let result;
      switch (baseMethod) {
        case "spawn-happy-session": {
          if (!spawn_session_) { result = { type: "error", errorMessage: "spawn not available" }; break; }
          const dir = params.directory || process.cwd();
          // null = No Agent (default). Matches web-client "No Agent (normal
          // session)" semantics — CLI runs with default model only.
          const agent = params.agent || null;
          try {
            // Await spawn_session_ since t-B2: SpawnSessionForRpc is now async
            // (awaits WaitForServerSessionId for race-fix). Sync await here
            // ensures the RPC response (sessionId) lands only after the
            // server-side POST /v1/sessions completes (or 5s timeout) —
            // relay-app's refreshSessions + navigateToSession then see the
            // session before navigating. resume-happy-session is awaited too
            // (review 810 round 3 #11: its dep pre-clears a WSL session's
            // Linux side before the cold respawn); stop-session and
            // rewrap-machine-key remain sync.
            // R2 fix (spec §4.2): forward agent_source_workspace + agent_def_cache
            // from the wire payload (SpawnSessionWirePayload already carries them
            // post-W-4) to spawn_session_ opts → SpawnSessionForRpc opts → shared
            // SpawnSession params → ResolveAgentDef tier-1/tier-3. Without this,
            // agent metadata was silently dropped at the call site, stranding
            // sessions after server restart when the .md was deleted (iron rule #1).
            const sid = await spawn_session_(dir, agent, {
              features: params.features || {},
              cli_backend_id: params.cli_backend_id,
              name: params.name,
              agent_source_workspace: params.agent_source_workspace,
              agent_def_cache: params.agent_def_cache,
            });
            result = { type: "success", sessionId: sid };
          } catch (e) {
            result = { type: "error", errorMessage: String(e?.message || e) };
          }
          break;
        }
        case "stop-session": {
          if (stop_session_ && params.sessionId) stop_session_(params.sessionId);
          result = { message: "Session stopped" };
          break;
        }
        case "resume-happy-session": {
          // params: { sessionId, model, permissionMode }
          // sessionDae owns the PTY; if the session is still alive, the app
          // can view it via GET /v1/sessions/:id/messages + session-scoped socket.
          // If the PTY died (user stop / idle auto-suspend / crash), the local
          // session row may still exist — wake it via the injected
          // resume_session dep (cold LazyRespawn --resume; the dep itself is
          // async since review 810 round 3 #11 — a WSL row's Linux side is
          // cleared off the event loop before the respawn). Only a missing row
          // is a hard error.
          result = await _ResumeSessionResult_(params?.sessionId, {
            has_session: has_session_,
            resume_session: resume_session_,
          });
          break;
        }
        case "stop-daemon":
          // Not applicable — sessionDae is the daemon. No-op.
          result = { message: "stop-daemon not applicable to sessionDae" };
          break;
        case "rewrap-machine-key": {
          // params (plaintext): { contentPublicKey } — app's nacl box publicKey (base64)
          // result (plaintext): { dataEncryptionKey } — machineKey sealed to app's
          //   contentPublicKey as a v1 multi-recipient envelope (base64)
          const cpk = params?.contentPublicKey;
          if (typeof cpk !== "string" || cpk.length === 0) {
            throw new Error("contentPublicKey is required");
          }
          let recipientPk;
          try {
            recipientPk = Buffer.from(cpk, "base64");
          } catch {
            throw new Error("contentPublicKey must be valid base64");
          }
          if (recipientPk.length !== 32) {
            throw new Error(`contentPublicKey must decode to 32 bytes (got ${recipientPk.length})`);
          }
          // Seal machineKey to the app's contentPublicKey as a v1 multi-recipient
          // envelope (single recipient). The app's decryptEncryptionKey switches
          // on the envelope's leading version byte (0 = legacy self-sealed,
          // 1 = multi-recipient). A raw _LibsodiumEncryptForPublicKey bundle has
          // NO version byte — its first byte is a random ephemeral-pubkey byte,
          // so the app reads it as an unknown version, returns null, and the
          // machine stays permanently undecryptable (renders as an unreadable
          // machine id instead of the real hostname). Emitting the same v1
          // envelope the normal registration path uses (_BuildSealedDek /
          // _BuildMultiRecipientDek) keeps the wire format consistent so the
          // app's decryptV1MultiRecipient can unseal it.
          const sealed = _BuildMultiRecipientDek(machine_key_, [recipientPk]);
          const dek = Buffer.from(sealed).toString("base64");
          // Track this app contentPublicKey for future POST /v1/machines (multi-recipient envelope).
          // Set this BEFORE computing the backfill's _BuildSealedDek(), so the
          // first rewrap itself counts as a known key and the backfill flushes
          // any pending session that was skipped in _StartSession.
          app_content_public_keys_.add(cpk);
          result = { dataEncryptionKey: dek };
          // Backfill any sessions that were skipped because no app key was
          // known when their _StartSession ran. Fire-and-forget — the RPC
          // response is the sealed DEK; backfill POSTs run on their own.
          // _BackfillPendingDekSessions snapshots sessions_ keys then awaits
          // each _StartSession; this handler's await on the RPC has already
          // resolved, so the backfill runs in the background.
          _BackfillPendingDekSessions().catch((e) =>
            net_warn_.Warn_("backfill_after_rewrap", `[relay-machine-client] backfill after rewrap failed: ${FormatNetError_(e)}`)
          );
          break;
        }
        case "list-agents": {
          // params: { workspace?: string } — optional, omit = user-level only
          // (mirrors /api/agents behavior). Returns { agents: AgentTemplateWireShape[] }
          // via relay-server pure pass-through back to relay-app. No HTTP hop —
          // same-process GetAgentList(ctx, workspace) + BuildAgentSummary projection
          // (spec §4.3). Response encrypted with _EncryptWithDataKey below (Y4 note).
          try {
            const workspace = params?.workspace;
            const agents = GetAgentList(ctx, workspace).map(BuildAgentSummary);
            result = { agents };
          } catch (e) {
            result = { error: String(e?.message || e) };
          }
          break;
        }
        case "set-session-param": {
          // Spec §5.5 (app 切模型反向 RPC) + §4.2.3 (ParamChangeDispatcher
          // P0 边界) + §3.2 不变式 #13. params shape:
          //   { sessionId: string, params: { model?, thinking_effort?, ... } }
          // Flow: app ParamDispatcher → relay RPC set-session-param →
          // _HandleRpcRequest case "set-session-param" →
          // session_store.Update(features) + write NDJSON control_request
          // envelope to CLI stdin via write_to_session_ → CLI re-init →
          // emit param_change → OSC 9997 → _NotifyParamChange broadcasts to
          // relay → relay broadcasts to all subscribed app sockets
          // (including initiator). Closes the 反向 RPC loop.
          // P0 边界 (§4.2.3): 「不动 PTY」= 不修改 PTY execution/storage/
          // broadcast/xterm.js; 但调用现有 write_to_session_ deps 写入
          // NDJSON control_request envelope (对齐 sessionDae/src/cli/
          // structuredIO.ts:442 接受的 control_request NDJSON 格式) IS
          // allowed (analog to _NotifyStatusChange reusing _EmitSessionAlive).
          const sid = params?.sessionId;
          if (typeof sid !== "string" || sid.length === 0) {
            result = { type: "error", errorMessage: "sessionId is required" };
            break;
          }
          if (typeof params?.params !== "object" || params.params === null) {
            result = { type: "error", errorMessage: "params is required" };
            break;
          }
          // has_session_ dep (deps.has_session) — same lookup pattern as
          // case "resume-happy-session" at line 602. The web server's
          // pty_manager.IsAlive is the typical implementation.
          if (has_session_ && !has_session_(sid)) {
            result = { type: "error", errorMessage: "session not found" };
            break;
          }
          try {
            // Mirror ws/input-handlers.mjs "model"/"thinking"/"effort"/
            // "provider" cases (line 240/256/265/274/280) — same
            // session_store.Update(sid, { features: { ... } }) API.
            ctx?.session_store?.Update?.(sid, { features: params.params });
            // Write NDJSON control_request envelope to CLI stdin. Envelope
            // shape: { type: "control_request", request_id: <uuid>,
            // request: { subtype, params } } — matches what
            // sessionDae/src/cli/structuredIO.ts:442 `processLine` accepts.
            // The CLI side (Wave 1 ParamChangeHook + control_request handler)
            // consumes this + re-emits param_change → OSC 9997 →
            // _NotifyParamChange broadcasts (forward direction, t-11).
            const envelope = JSON.stringify({
              type: "control_request",
              request_id: randomUUID(),
              request: { subtype: "set_session_param", params: params.params },
            });
            write_to_session_?.(sid, envelope);
            result = { type: "success", sessionId: sid };
          } catch (e) {
            result = { type: "error", errorMessage: String(e?.message || e) };
          }
          break;
        }
        case "node-api-request": {
          // Continuations never fetch loopback, even on a replacement socket.
          // No path in a pull request: an older peer rejects it without I/O.
          if (params?.list_next) {
            result = transfers.pull(params.list_next.path, params.list_next);
            break;
          }
          // cross-node-access m2-t5a (plan D4/D5 + GREEN #4 loopback trust):
          // another machine's relay-app issues an authenticated loopback fetch
          // against this machine's own HTTP server. params shape (post standard
          // decrypt): { method?, path, body?, headers? }.
          // 25s fetch timeout < 30s relay RPC timeout → 5s RTT buffer.
          // Origin header is NOT set — Node fetch omits it by default and the
          // loopback trust boundary is enforced at the HTTP server (GREEN #4).
          const path = params?.path;
          if (typeof path !== "string" || path.length === 0 || !path.startsWith("/")) {
            result = { ok: false, error: "INVALID_PATH" };
            break;
          }
          const method = (typeof params.method === "string" && params.method.length > 0)
            ? params.method
            : "GET";
          // issue #36: null AND undefined both mean "no body" (params.body != null).
          // The previous `!== undefined` check let a literal null through as
          // body_json = "null" → GET-with-body → undici TypeError → fetch_failed
          // (every /node/<id>/api/* GET died through the proxy). Defense in
          // depth: A's NodeApiRequest now normalizes null to a missing key, and
          // this side accepts either form — old A sides are healed too.
          //
          // attach-overhaul §6.1 V3 (b64 信封解码透传): a cross-node upload
          // chunk arrives as { b64: "<base64>" } — binary cannot survive the
          // JSON.parse→UTF-8-string→JSON.stringify round trip (F2 root cause:
          // every byte >0x7F mangled → B-side 400 INVALID_PARAMS). The client
          // base64-encodes the chunk; we decode it here and forward RAW
          // octet-stream bytes to the local /api/upload/chunk endpoint. Bodies
          // without a b64 string field take the legacy JSON path unchanged
          // (backward compatible both directions). The size gate measures the
          // DECODED payload (effective bytes), not the envelope text.
          let body_buf = undefined; // string(旧 JSON 路径) | Buffer(b64 路径)
          let content_type = "application/json";
          if (
            params.body != null &&
            typeof params.body === "object" &&
            typeof params.body.b64 === "string"
          ) {
            body_buf = Buffer.from(params.body.b64, "base64");
            if (body_buf.length > NODE_API_REQ_BODY_MAX_BYTES) {
              result = {
                ok: false,
                error: "PAYLOAD_TOO_LARGE",
                limit: "16MB",
                actual_bytes: body_buf.length,
              };
              break;
            }
            content_type = "application/octet-stream";
          } else {
            const body_json = (params.body != null) ? JSON.stringify(params.body) : undefined;
            if (body_json && body_json.length > NODE_API_REQ_BODY_MAX_BYTES) {
              result = {
                ok: false,
                error: "PAYLOAD_TOO_LARGE",
                // attach-overhaul §6.1: 闸放宽 1MB→16MB,limit 字符串对齐实际值。
                limit: "16MB",
                actual_bytes: body_json.length,
              };
              break;
            }
            body_buf = body_json;
          }
          // The caller's headers cross (main's design) — minus the identity / framing ones (a smuggled cookie,
          // x-forwarded-for, x-sessiondae-*, a CRLF value), and the standby owner token only on /api/standby/… (personal-
          // assistant §10 item 6 a). The internal credential is still written last by BuildBridgeRequest_.
          const extra_headers = FilterBridgeHeaders(path, params.headers);
          // spec 2026-12-08-shared-node-identity-isolation §4.4：未监听时拒绝
          // （进程可能在 listen 失败窗口里收到 RPC），端口取**实际绑定**的端口，
          // 内部凭证头最后写入（调用方 headers 不能覆盖它）。
          const bridge = BuildBridgeRequest_({
            ctx,
            method,
            path,
            body_buf,
            content_type,
            extra_headers,
          });
          // 未监听 / 未绑定 → 不发请求（半死节点绝不代理）。
          if (bridge === null || ctx?.http_listening !== true) {
            result = { ok: false, error: "not_listening" };
            break;
          }
          const budget_ms = _ReadBudgetMs_(data.budgetMs);
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), budget_ms ?? NODE_API_REQ_FETCH_TIMEOUT_MS);
          const group = params.measure === true && ReadGroup(method, path);
          const started = performance.now();
          try {
            const resp = await (deps.fetch_impl ?? fetch)(bridge.url, {
              ...bridge.init,
              signal: controller.signal,
            });
            const resp_text = await resp.text();
            if (resp_text.length > NODE_API_RESP_BODY_MAX_BYTES) {
              result = {
                ok: false,
                error: "PAYLOAD_TOO_LARGE",
                limit: "8MB",
                actual_bytes: resp_text.length,
              };
              break;
            }
            result = { ok: true, result: { status: resp.status, body: resp_text } };
          } catch (e) {
            result = {
              ok: false,
              error: (e?.name === "AbortError") ? "timeout" : "fetch_failed",
              // The caller's budget ran out, not the node's own 25 s.
              ...((e?.name === "AbortError" && budget_ms !== null) ? { code: "timeout" } : {}),
            };
          } finally {
            clearTimeout(timer);
            if (group && result) {
              result.bridge_ms = Math.round(performance.now() - started);
              LinkMetric(`bridge.${group}`, result.bridge_ms);
            }
          }
          if (params.list_transfer === 1 && IsListRead(method, path) && params.body == null) {
            result = await transfers.start(path, result, started + (budget_ms ?? 5000));
          }
          break;
        }
        case "node-control-request": {
          // cross-node-reliability t-control-b (spec §4 R2/R3): control-plane
          // RPC. The A-side relay-app (or sibling A-side consumer) forwards a
          // machine-scope control message to B's bridge. params shape (post
          // standard decrypt): { msg: { type, session_id?, ...payload } }.
          // The machine_id prefix on `data.method` IS the target machine —
          // mirror baseMethod's parsing (line 897) for the prefix half:
          //   baseMethod = data.method.split(":").slice(1).join(":")
          //   machine_id = data.method.split(":")[0]
          // (when data.method has no ":", the whole string is baseMethod and
          // the dispatch should not happen — but the relay only routes
          // prefixed methods to this handler, so the prefix always exists.)
          const machine_id = data.method.includes(":")
            ? data.method.split(":")[0]
            : machine_id_;
          if (typeof machine_id !== "string" || machine_id.length === 0) {
            result = { ok: false, error: "invalid_shape" };
            break;
          }
          if (!params || typeof params !== "object" || typeof params.msg !== "object" || params.msg === null) {
            result = { ok: false, error: "invalid_shape" };
            break;
          }
          // Dispatch through the B-side bridge. DispatchInput returns a typed
          // outcome: {accepted:true} or {accepted:false, reason}. The reason
          // values (invalid_shape / session_required / unknown_control_type)
          // are mirrored verbatim into the {ok:false, error} envelope — the
          // A-side reads `ok` for routing and `error` for surfacing.
          const vcm = ctx?.virtual_connection_manager;
          if (!vcm || typeof vcm.DispatchInput !== "function") {
            // No virtual_connection_manager wired (e.g. legacy boot path or
            // bridge not yet initialized). Reject as invalid_shape — the
            // A-side cannot distinguish "B has no bridge" from "B rejected
            // the message", and either way the dispatch did not land.
            result = { ok: false, error: "invalid_shape" };
            break;
          }
          // Contract C5: a history-request is answered in this RPC's return
          // value. The bridge captures the history-reply frame the handler
          // sends and hands it back as `history_result`; that capture result
          // ({ok:true, result} | {ok:false, error}) IS the return value. It
          // must not be wrapped: webai reads the outer `ok`, so a failure
          // wrapped as {ok:true, result:{ok:false,...}} would be taken for a
          // reply frame instead of falling back to the node-input path. The
          // generic RPC layer below encrypts the return value once; webai
          // decrypts it once.
          const is_history = params.msg.type === "history-request";
          const outcome = is_history
            ? vcm.DispatchInput(machine_id, params.msg.session_id ?? null, params.msg, null, { history_result: true })
            : vcm.DispatchInput(machine_id, params.msg.session_id ?? null, params.msg);
          // Other types keep the {ok:true}/{ok:false,error} envelope shape
          // node-api-request uses (the sibling A-side decodes with
          // NodeApiRequest's envelope handler). Do NOT invent a new envelope.
          if (outcome?.accepted === false) {
            result = { ok: false, error: outcome.reason };
          } else if (is_history && outcome?.history_result) {
            const captured = await outcome.history_result;
            // The capture is always {ok:true,result} | {ok:false,error}; anything
            // else means the bridge broke its promise, which is a lost answer.
            result = captured && typeof captured === "object" && !Array.isArray(captured)
              ? captured
              : { ok: false, error: "TIMEOUT" };
          } else {
            // A bridge that did not capture publishes the reply on the node
            // event channel: a bare receipt, with no `result` key.
            result = { ok: true };
          }
          break;
        }
        default:
          result = { error: `unknown method: ${baseMethod}` };
      }

      // Encrypt response (base64). Plaintext methods return base64(JSON) so
      // callers without this machine's DEK can read the result.
      let responseStr;
      if (PLAINTEXT_RPC_METHODS.has(baseMethod)) {
        responseStr = Buffer.from(JSON.stringify(result)).toString("base64");
      } else {
        responseStr = _EncryptWithDataKey(Buffer.from(JSON.stringify(result)), machine_key_);
      }
      callback?.(responseStr);
    } catch (e) {
      const errResp = { error: String(e?.message || e) };
      // 明文方法的调用方没有 machine key，error response 也要用 plaintext
      // (参考 RpcHandlerManager.ts L110-112)
      const errStr = PLAINTEXT_RPC_METHODS.has(baseMethod)
        ? Buffer.from(JSON.stringify(errResp)).toString("base64")
        : _EncryptWithDataKey(Buffer.from(JSON.stringify(errResp)), machine_key_);
      callback?.(errStr);
    }
  }

  // ---------- sync events ----------
  function _EmitMachineAlive() {
    if (missing_ || !socket_ || !socket_.connected) return;
    socket_.emit("machine-alive", { machineId: machine_id_, time: Date.now() });
  }

  async function _EmitMachineMetadata() {
    if (!socket_ || !socket_.connected) return;
    const meta = _BuildMachineMetadata();
    const enc = _EncryptWithDataKey(Buffer.from(JSON.stringify(meta)), machine_key_);
    try {
      const answer = await socket_.emitWithAck("machine-update-metadata", {
        machineId: machine_id_,
        metadata: enc,
        expectedVersion: metadata_version_, // current version, not pre-incremented
      });
      if (answer?.result === "success") {
        metadata_version_ = answer.version;
      } else if (answer?.result === "version-mismatch") {
        if (answer.version > metadata_version_) {
          metadata_version_ = answer.version;
        }
      }
    } catch (e) {
      console.warn("[relay-machine-client] metadata emit failed:", e?.message);
    }
  }

  async function _EmitDaemonState() {
    if (!socket_ || !socket_.connected) return;
    const state = _BuildDaemonState();
    const enc = _EncryptWithDataKey(Buffer.from(JSON.stringify(state)), machine_key_);
    try {
      const answer = await socket_.emitWithAck("machine-update-state", {
        machineId: machine_id_,
        daemonState: enc,
        expectedVersion: daemon_state_version_,
      });
      if (answer?.result === "success") {
        daemon_state_version_ = answer.version;
      } else if (answer?.result === "version-mismatch") {
        if (answer.version > daemon_state_version_) daemon_state_version_ = answer.version;
      }
    } catch (e) {
      console.warn("[relay-machine-client] state emit failed:", e?.message);
    }
  }

  // cross-node-access m2-t5b (spec §⑨A, D6): GET ${base}/v1/machines returns
  // the same-account machine list with an additive `publicKey` field per row
  // (relay MR !39). Bearer-token authorized (relay-server scopes the list to
  // the caller's account). Returns a Set of b64 publicKey strings for all
  // machines except self (machine_id_) — self owns the DEK, doesn't need to be
  // a recipient of its own sealed envelope. Never throws (returns null on any
  // failure — fetch error, non-ok, malformed JSON, parse error). 10s timeout
  // via AbortSignal.timeout. The caller (_RewrapToMachinePublicKeys_) treats
  // null as "skip this round" — a transient relay failure doesn't clear the
  // last-known set (which would shrink the envelope + break peer decryption).
  async function _FetchSameAccountMachinePublicKeys_() {
    if (!token_ || !server_url_) return null;
    const base_url = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
    const url = `${base_url}/v1/machines`;
    const sentToken = token_;
    if (AuthPaused_()) return null;
    try {
      const resp = await fetch(url, {
        method: "GET",
        headers: { "Authorization": `Bearer ${token_}` },
        signal: AbortSignal.timeout(MACHINES_LIST_FETCH_TIMEOUT_MS),
      });
      if (sentToken !== token_ || stopped_) return null;
      if (resp.status === 401 && link) void RejectCredential(sentToken);
      if (!resp.ok) return null;
      // 2026-10-25 audit fix: /v1/machines returns a BARE ARRAY (the relay
      // contract — relay-app parses it the same way; see ExtractMachineRows_
      // in node-view-decrypt.mjs). The old `{machines}` parse always got []
      // → machines_public_keys_ stayed empty → the DEK envelope was never
      // rewrapped for peers → NO other machine could ever decrypt this
      // machine's metadata/sessions (cross-node E2E dead at the source).
      const rows = ExtractMachineRows_(await resp.json());
      if (sentToken !== token_ || stopped_) return null;
      const keys = new Set();
      for (const row of rows) {
        if (!row || row.id === machine_id_) continue;
        const pk = row.publicKey;
        if (typeof pk === "string" && pk.length > 0) keys.add(pk);
      }
      return keys;
    } catch (e) {
      net_warn_.Warn_("same_account_public_keys", `[relay-machine-client] fetch same-account machine publicKeys failed: ${FormatNetError_(e)}`);
      return null;
    }
  }

  // cross-node-access m2-t5b (spec §⑨A, D6): fetch the latest same-account
  // machine publicKey set; if it differs from machines_public_keys_, update
  // the set + re-register the machine so the relay row's dataEncryptionKey
  // envelope carries the wider recipient list. The relay stores the latest
  // sealed DEK keyed by machine-id; a peer machine that comes online will fetch
  // /v1/machines, see us in the list with our publicKey, and (via its own
  // _RewrapToMachinePublicKeys_) re-register ITS row sealing to OUR publicKey
  // too. We do not touch peer rows from here — the relay only accepts writes
  // to the caller's own row. Fire-and-forget from Start (after initial
  // registration), the 5min periodic timer, and the socket "new-machine"
  // update event. Never throws — iron law §5.2 (registration/session flow
  // must never break).
  async function _RewrapToMachinePublicKeys_() {
    if (!token_ || !server_url_) return;
    let fetched;
    try {
      fetched = await _FetchSameAccountMachinePublicKeys_();
    } catch (e) {
      net_warn_.Warn_("rewrap_fetch", `[relay-machine-client] rewrap fetch exception: ${FormatNetError_(e)}`);
      return;
    }
    if (fetched === null) {
      // Transient relay failure — don't clear the cached set (a stale set
      // still decrypts for the machines it covers; clearing would shrink the
      // envelope + break peer decryption for known-good recipients). issue #90:
      // 走统一墙钟限频聚合（原 30s 本地计数并入 net_warn_）。
      net_warn_.Warn_("rewrap_skipped", "[relay-machine-client] rewrap skipped: /v1/machines fetch failed (keeping cached recipients)");
      return;
    }
    // No change → no-op. Same size AND every element present in the cached set
    // (a smaller fetched set is a shrink — a machine went offline; we keep the
    // wider cached set so the offline machine can still decrypt historical
    // metadata when it comes back, since its row's dataEncryptionKey was
    // sealed to it earlier — relay row's dataEncryptionKey is overwrite-in-
    // place, so we don't want to remove a recipient that still has a valid
    // private key). A larger set = new machine online → widen the envelope.
    let changed = false;
    if (fetched.size > machines_public_keys_.size) {
      changed = true;
    } else if (fetched.size === machines_public_keys_.size) {
      for (const k of fetched) {
        if (!machines_public_keys_.has(k)) { changed = true; break; }
      }
    } else {
      // fetched.size < machines_public_keys_.size: a machine went offline.
      // Still call _RegisterMachine so the relay row's DEK envelope reflects
      // the smaller recipient set (a peer machine that's gone shouldn't keep
      // being able to decrypt new metadata — defense in depth). The cost is
      // one extra POST /v1/machines; the benefit is recipient-set hygiene.
      changed = true;
    }
    if (!changed) return;
    // Update the cached set BEFORE re-registering so _BuildSealedDek uses the
    // new recipient list. _RegisterMachine reads _BuildSealedDek via the
    // _ReRegisterMachine helper below.
    machines_public_keys_.clear();
    for (const k of fetched) machines_public_keys_.add(k);
    try {
      const registered = await _ReRegisterMachine();
      if (!registered.ok) {
        net_warn_.Warn_("rewrap_reregister", "[relay-machine-client] rewrap re-register failed (cached set updated; will retry next rewrap tick)");
      }
    } catch (e) {
      net_warn_.Warn_("rewrap_reregister_exception", `[relay-machine-client] rewrap re-register exception: ${FormatNetError_(e)}`);
    }
  }

  // cross-node-access m2-t5b (addendum #4 ③, spec ⑫): cached relay-device
  // account identity for the 403 gate. Returns a plain { id, email,
  // displayName } object on success; null when not yet resolved OR when the
  // relay is currently unreachable (no negative cache — transient failures
  // must not pin null, but we only re-fetch when cache is empty to avoid
  // hammering the relay). m2-t7's ⑫ 403 gate consumes this to decide whether
  // a cross-node request from machine B to machine A is same-account (allow)
  // or foreign (403). The cache is per-client (one device token per client
  // instance — relay-device token's account identity is stable for the
  // client's lifetime).
  async function GetDeviceTokenAccount() {
    if (device_token_account_) return device_token_account_;
    if (!token_ || !server_url_) return null;
    const base_url = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
    try {
      const result = await FetchRelayVerifyIdentity_({ server_url: base_url, token: token_ });
      if (result?.ok && result.identity?.email) {
        device_token_account_ = {
          id: result.identity.id,
          email: result.identity.email,
          displayName: result.identity.displayName,
        };
        return device_token_account_;
      }
      return null;
    } catch (e) {
      net_warn_.Warn_("device_token_account", `[relay-machine-client] GetDeviceTokenAccount verify error: ${FormatNetError_(e)}`);
      return null;
    }
  }

  // cross-node-access m2-t5b (spec §⑬, D6 file-map ⑥): user-initiated machine
  // rename. Validates the name (1..64 chars trimmed), caches it in
  // machine_display_name_ so _BuildMachineMetadata uses it for all subsequent
  // re-registrations (rewrap-triggered re-registers included — the name
  // survives periodic rewrap), and re-runs POST /v1/machines so the relay
  // row's metadata carries the new displayName immediately. Returns
  // {ok:true, name} on success, {ok:false, message} on validation/HTTP
  // failure. Fire-and-forget safe — the caller (sessionDae rename
  // subcommand) awaits but treats a failure as a soft warning.
  // 2026-10-25 fix: also persists to the machine-display-name file so the
  // name survives restarts (GetMachineDisplayName + the next boot's
  // re-register read it). Persist-on-set mirrors the in-memory var's
  // intent-survival semantics: a re-register failure keeps the intent, and
  // any later successful re-register (rewrap/heal) converges the relay row.
  async function RenameMachine(name) {
    if (typeof name !== "string") {
      return { ok: false, message: "name must be a string" };
    }
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 64) {
      return { ok: false, message: "name must be 1..64 chars (after trim)" };
    }
    machine_display_name_ = trimmed;
    _PersistMachineDisplayName_(trimmed);
    try {
      const registered = await _ReRegisterMachine();
      if (!registered.ok) return { ok: false, message: "machine re-register failed" };
      return { ok: true, name: trimmed };
    } catch (e) {
      return { ok: false, message: String(e?.message || e) };
    }
  }

  // Internal: re-run POST /v1/machines with the current state (cached
  // displayName + machines_public_keys_ recipient set). Reused by Start's
  // initial registration, _RewrapToMachinePublicKeys_, and RenameMachine so
  // the wire shape stays identical across the three paths (POST body never
  // drifts — relay-server's idempotent UPDATE semantics rely on the same
  // {id, metadata, daemonState, dataEncryptionKey} shape). Returns true on
  // success (200/201/409), false otherwise.
  async function _ReRegisterMachine({ atomic = false } = {}) {
    if (missing_) return {ok:false, reason:"transient"};
    // m1t6 portal identity: the identity was pre-registered at portal login
    // (MR-2) and the portal machine doesn't run sessions, so re-registering
    // would just 409 (idempotent) and waste a round-trip. Skip the entire
    // path. One gate covers all three call sites — Start's initial
    // registration (line ~1419), _RewrapToMachinePublicKeys_'s rewrap
    // re-register (line ~1284), and RenameMachine's re-register (line ~1349)
    // — all funnel through this single helper.
    // The OTHER call sites (rewrap, RenameMachine) only care about success;
    // they check `.ok`. Start() reads `.reason` to distinguish a permanent
    // id conflict from a retryable hiccup.
    if (identity_) return { ok: true };
    if (!token_ || !server_url_) return { ok: false, reason: "transient" };
    const dataEncryptionKey = _BuildSealedDek(); // undefined when no recipients yet
    // Contract C1: the startup registration (also the one after an identity
    // rotation, which re-enters here) registers row + public key + key
    // envelope in one request. It needs both the envelope and the public key;
    // without a recipient key yet the step-wise flow registers the row and
    // the envelope follows with the first rewrap. The rewrap and rename call
    // sites keep the step-wise request unchanged.
    if (atomic && Date.now() - atomic_unsupported_at_ >= ATOMIC_REGISTER_RETRY_MS
        && dataEncryptionKey && public_key_b64_) {
      const atomic_outcome = await _RegisterMachineAtomic({
        serverUrl: server_url_,
        token: token_,
        machineId: machine_id_,
        dek: machine_key_,
        metadata: _BuildMachineMetadata(),
        daemonState: _BuildDaemonState(),
        dataEncryptionKey,
        publicKey: public_key_b64_,
        on401: _RefreshTokenAndReconnect,
        backoff: auth_state_,
        warn: net_warn_,
      });
      if (atomic_outcome.ok) {
        public_key_registered_ = true; // the key was written by the same request
        return { ok: true };
      }
      if (atomic_outcome.reason !== "unsupported") return atomic_outcome;
      if (atomic_outcome.remember !== false) atomic_unsupported_at_ = Date.now();
    }
    return await _RegisterMachine({
      serverUrl: server_url_,
      token: token_,
      machineId: machine_id_,
      dek: machine_key_,
      metadata: _BuildMachineMetadata(),
      daemonState: _BuildDaemonState(),
      dataEncryptionKey,
      on401: _RefreshTokenAndReconnect,
      backoff: auth_state_,
      warn: net_warn_,
    });
  }

  // Populate the account content-publicKey recipient set. Called on the first
  // Start and AGAIN right after an identity rotation (which clears the set):
  // without the second call the re-register posts no dataEncryptionKey and the
  // row sits at has_dek=false, which the node-view roster gate hides. Errors
  // are warn-only — a failed fetch must never fail Start.
  async function _RefetchAccountContentPublicKeys_() {
    // A caller-injected set is authoritative (tests / embedders).
    if (deps.app_content_public_keys) return false;
    const keys = await _FetchAccountContentPublicKeys({ serverUrl: server_url_, token: token_, warn: net_warn_ });
    for (const key of keys) {
      const raw = Buffer.from(key, "base64");
      if (raw.length === 32) app_content_public_keys_.add(key);
    }
    return app_content_public_keys_.size > 0;
  }

  // Identity-mode self-heal: ensure the portal viewer machine row + its
  // publicKey + the ACCOUNT-level publicKey registration exist on the relay.
  //
  // Why each piece:
  //   - machine row: same-account daemons rebuild their DEK rewrap recipient
  //     set from GET /v1/machines (peer rows' publicKey), and its lastActiveAt
  //     is what relay machine retention sweeps on. A row retired after
  //     MACHINE_RETENTION_DAYS of idleness can never be revived by
  //     machine-alive (isMachineValid drops unknown ids) — only a fresh
  //     POST /v1/machines can.
  //   - machine publicKey: first-login registered it once; retention deletes
  //     it together with the row.
  //   - account publicKey (PUT /v1/account/public-keys): account-scoped and
  //     never swept with machines. Daemons seal their DEKs to the union of
  //     account keys and peer machine keys, so this is the durable recipient
  //     that keeps the viewer decryptable across retention sweeps.
  //
  // Losing both recipients makes every same-account session DEK unsealable
  // for this identity — the portal renders zero sessions ("brand-new
  // account") with no self-heal path. Never throws; returns true when the
  // machine-scoped pair is in place (flag flipped by the caller).
  async function _EnsureIdentityMachineRegistration_() {
    if (!token_ || !server_url_) return false;
    const base_url = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:").replace(/\/+$/, "");
    const auth = { Authorization: `Bearer ${token_}` };
    // The account-level key is INDEPENDENT of the machine-scoped repair and is
    // the retention-proof recipient. Start it CONCURRENTLY: a slow/blackholed
    // row probe must neither block it nor chain its 15s timeout on top (worst
    // case is the slower of the two, not the sum). Idempotent; 409 public-key
    // cap and transport errors are non-fatal. No unhandled rejection — the
    // whole body is try/catch-wrapped.
    const account_key_put = (async () => {
      try {
        const acct_resp = await fetch(`${base_url}/v1/account/public-keys`, {
          method: "PUT",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ publicKey: public_key_b64_ }),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!acct_resp.ok && acct_resp.status !== 409) {
          const status_line = `[relay-machine-client] account public-key register failed: ${acct_resp.status}`;
          if (IsTransientNetStatus_(acct_resp.status)) net_warn_.Warn_("account_public_key_status", status_line);
          else console.warn(status_line);
        }
      } catch (e) {
        net_warn_.Warn_("account_public_key", `[relay-machine-client] account public-key register error: ${FormatNetError_(e)}`);
      }
    })();
    let machine_ok = false;
    try {
      const get_resp = await fetch(`${base_url}/v1/machines/${encodeURIComponent(machine_id_)}`, {
        headers: auth,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (get_resp.ok) {
        const machine = (await get_resp.json())?.machine ?? null;
        machine_ok = machine?.publicKey === public_key_b64_
          ? true
          : await _RegisterPublicKey({
              serverUrl: server_url_,
              token: token_,
              machineId: machine_id_,
              publicKeyBase64: public_key_b64_,
              on401: _RefreshTokenAndReconnect,
              backoff: auth_state_,
              warn: net_warn_,
            });
      } else if (get_resp.status === 404) {
        // Row retired (or never landed) — recreate it metadata-only: the
        // portal viewer holds its DEK in memory and publishes no sealed
        // envelope, exactly like portal first-login.
        const metadata = _EncryptWithDataKey(
          Buffer.from(JSON.stringify({ host: hostname_(), kind: "portal-viewer" })),
          machine_key_,
        );
        const create_resp = await fetch(`${base_url}/v1/machines`, {
          method: "POST",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ id: machine_id_, metadata }),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (create_resp.ok || create_resp.status === 409) {
          // 409 = a concurrent heal already re-created the row; don't claim
          // we re-created it in the log.
          if (create_resp.status !== 409) {
            console.log("[relay-machine-client] identity machine row re-created:", machine_id_);
          }
          machine_ok = await _RegisterPublicKey({
            serverUrl: server_url_,
            token: token_,
            machineId: machine_id_,
            publicKeyBase64: public_key_b64_,
            on401: _RefreshTokenAndReconnect,
            backoff: auth_state_,
            warn: net_warn_,
          });
        } else {
          const status_line = `[relay-machine-client] identity machine re-register failed: ${create_resp.status}`;
          if (IsTransientNetStatus_(create_resp.status)) net_warn_.Warn_("identity_reregister_status", status_line);
          else console.warn(status_line);
        }
      } else {
        const status_line = `[relay-machine-client] identity machine probe failed: ${get_resp.status}`;
        if (IsTransientNetStatus_(get_resp.status)) net_warn_.Warn_("identity_probe_status", status_line);
        else console.warn(status_line);
      }
    } catch (e) {
      net_warn_.Warn_("identity_ensure", `[relay-machine-client] identity machine ensure error: ${FormatNetError_(e)}`);
      machine_ok = false;
    }
    await account_key_put;
    return machine_ok;
  }

  // ---------- Socket lifecycle ----------
  //
  // Identity reload (D3): `sessionDae login --rebind` rewrites machine-id /
  // machine-key / access.key on disk while this process keeps running. Without
  // re-reading, the running server would keep registering the OLD (conflicting)
  // id and the login fix would never take effect until a restart — and a
  // restart kills every PTY, which the iron rule forbids. So every Start()
  // compares the on-disk identity with the in-memory one and adopts it.
  function _AdoptIdentityFromDisk() {
    if (identity_) return false; // portal identity is in-memory by design
    // Explicit injections (tests, embedders) pin the identity — reading the
    // developer's real ~/.sessionDae would hijack it.
    if (deps.machine_id || deps.machine_key || deps.access_keypair) return false;
    let disk;
    try {
      disk = ReadIdentity_();
    } catch {
      return false;
    }
    if (!disk.machine_id || !disk.machine_key || !disk.access_keypair) return false;
    if (disk.machine_id === machine_id_) return false;
    console.warn(
      "[relay-machine-client] adopting rotated identity from disk:",
      `${String(machine_id_).slice(0, 8)} → ${disk.machine_id.slice(0, 8)}`,
    );
    machine_id_ = disk.machine_id;
    machine_key_ = disk.machine_key;
    access_keypair_ = disk.access_keypair;
    public_key_b64_ = Buffer.from(access_keypair_.publicKey).toString("base64");
    _ResetRegistrationState_();
    if (link) {
      // An owner change is not a token renewal. Drop the old viewer rather
      // than injecting another account's credential into its socket.
      ctx.node_view_consumer?.Stop?.();
      token_ = null;
    }
    return true;
  }

  // Everything derived from the identity we just replaced. Re-registration is
  // mandatory (new id), and the cached recipient/key sets belong to the OLD
  // account — keeping them would seal our DEK to strangers.
  function _ResetRegistrationState_() {
    ResetNodePublisher_();
    refreshEpoch++;
    nextRebindAt = 0;
    refresh_in_progress_ = false;
    registered_ = false;
    public_key_registered_ = false;
    machines_public_keys_.clear();
    app_content_public_keys_.clear();
    // The old account's server session ids must never be reused: posting
    // events for them under the new identity would target rows we no longer
    // own. Local sessions keep their files (D5) — only the mapping is reset.
    sid_to_local_.clear();
    for (const st of sessions_.values()) st.server_session_id = null;
  }

  // Re-entrancy guard for Start(): the body below disconnects and rebuilds
  // socket_, so two concurrent Starts would leak a socket. Concurrent callers
  // (notably a login-nudge RetryNow racing the scheduled reconnect) join the
  // in-flight run instead.
  let start_inflight_ = null;

  async function Start() {
    if (start_inflight_) return start_inflight_;
    const run = StartImpl_();
    // 2026-12-10 self-heal: an unexpected rejection (ensure_token throws, a bug
    // in the start path) must not leave the link dead with zero timers. Re-arm
    // the reconnect ladder; the rejection still reaches the caller.
    run.catch((err) => {
      if (stopped_ || disabled) return;
      net_warn_.Warn_("start_failed", `[relay-machine-client] start failed: ${FormatNetError_(err)} — retrying`);
      _ScheduleReconnect();
    });
    start_inflight_ = run.finally(() => { start_inflight_ = null; });
    return start_inflight_;
  }

  /**
   * 2026-12-10 self-heal watchdog entry (called by relay-watchdog.mjs every
   * ~30s). Idempotent: a healthy link is untouched; an unhealthy one either
   * re-arms the wake-up at its pending backoff expiry or restarts now.
   * @returns {Promise<boolean>} true when connected + registered afterwards
   */
  async function EnsureConnected() {
    if (disabled || stopped_) return true; // not applicable — nothing to heal
    if (missing_) return CheckRegistration_();
    if (socket_?.connected && registered_) return true;
    if (start_inflight_) return false;
    if (reconnect_timer_ || no_token_backoff_timer_ || link?.pending() || refresh_in_progress_) return false;
    const now = Date.now();
    if (now < auth_state_.until) {
      // A legitimate auth decision — wake exactly when it expires.
      _ScheduleStartedRetry_(auth_state_.until - now);
      return false;
    }
    console.warn(
      "[relay-machine-client] watchdog: relay link down",
      `(connected=${socket_?.connected === true}, registered=${registered_}), reconnecting`,
    );
    try {
      await Start();
    } catch (err) {
      net_warn_.Warn_("watchdog_restart", `[relay-machine-client] watchdog restart failed: ${FormatNetError_(err)}`);
    }
    return socket_?.connected === true && registered_;
  }

  // Spec 2026-11-24-login-immediate-node-visible §4.3: the loopback login-nudge
  // calls this right after `sessionDae login` completes. It clears the retry
  // ladders so Start() runs now instead of waiting out NO_TOKEN_BACKOFF_STEPS_MS
  // (up to 30s). A healthy connection is left untouched (a nudge must never
  // churn a live socket), and the 401 backoff is deliberately NOT cleared — the
  // relay explicitly rejected us and a nudge must not bypass that decision.
  async function RetryNow() {
    try {
      // An armed auth backoff means the relay explicitly rejected this machine
      // (a 401, or a machine-id conflict that survived rotation). Start()
      // short-circuits on auth_state_.until and re-arms NOTHING, so clearing the
      // pending retry here would cancel the only recovery path — the node would
      // stay unregistered until the process restarts (review rg-1 RED). Leave
      // every timer in place and report honestly that no retry happened.
      if (Date.now() < auth_state_.until) return false;
      // Explicit login nudge: permissions have been renewed by the user.
      if (missing_) {
        // An explicit login may bind another account. Discard the old
        // generation's buffered ciphertext rather than replaying it there.
        ResetNodePublisher_();
        registered_ = public_key_registered_ = false;
      }
      link?.clear();
      no_token_step_ = 0;
      registered_step_ = 0;
      if (no_token_backoff_timer_) { clearTimeout(no_token_backoff_timer_); no_token_backoff_timer_ = null; }
      if (reconnect_timer_) { clearTimeout(reconnect_timer_); reconnect_timer_ = null; }
      if (socket_?.connected && registered_) return true;
      await Start();
      return true;
    } catch (e) {
      net_warn_.Warn_("retry_now", `[relay-machine-client] RetryNow error: ${FormatNetError_(e)}`);
      return false;
    }
  }

  // spec 2026-12-09 §4.5 (B7)：接管后强制换账号重连。
  // RetryNow 有两条「什么都不做」的短路 —— 健康 socket 直接返回（「nudge 不得
  // churn 活连接」）与 auth 退避直接返回 —— 接管把盘上的凭证与机器身份都换成了
  // 另一个账号，旧账号的连接与 5 分钟退避都必须作废，否则新 owner 看到的仍是
  // 旧账号的节点。Stop() 是同步的（不 await），随后复位再 Start()。
  async function Restart() {
    // 在飞的 Start 必须先结束：StartImpl_ 在第一个 await 之前就 _AdoptIdentityFromDisk，
    // 而 Start() 命中 start_inflight_ 会直接把那次 run 的 promise 返回 —— 直接
    // Stop→Start 会让接管后仍然用**旧身份**注册（review runtime P2）。
    // 先 await 再 Stop 的另一个好处：在飞的那次 run 不会在 Stop 之后又把 socket 建回来。
    if (start_inflight_) {
      try { await start_inflight_; } catch { /* 失败不阻止重启 */ }
    }
    Stop();
    stopped_ = false;
    auth_state_.until = 0;
    auth_state_.retried = false;
    no_token_step_ = 0;
    registered_step_ = 0;
    atomic_unsupported_at_ = 0;
    await Start(); // StartImpl_ 内的 _AdoptIdentityFromDisk 采纳盘上的新身份
    return true;
  }

  async function StartImpl_() {
    if (disabled || stopped_) return;
    if (missing_) return CheckRegistration_();
    if (Date.now() < auth_state_.until) {
      // 2026-12-10: this early return used to re-arm NOTHING, so whichever call
      // landed inside the 5-minute auth backoff left the process permanently
      // silent (8-hour outage in the field). Always leave a wake-up at expiry.
      const wait_ms = auth_state_.until - Date.now();
      console.warn(
        "[relay-machine-client] in auth-failure backoff, retrying in",
        Math.ceil(wait_ms / 1000) + "s",
      );
      _ScheduleStartedRetry_(wait_ms);
      return;
    }
    if (link && refresh_in_progress_) return;
    link?.clear();
    // Pick up an identity rotated by a concurrent `login --rebind`.
    _AdoptIdentityFromDisk();
    // Clear any pending reconnect (avoid double-Start from refresh path)
    if (reconnect_timer_) { clearTimeout(reconnect_timer_); reconnect_timer_ = null; }
    if (no_token_backoff_timer_) { clearTimeout(no_token_backoff_timer_); no_token_backoff_timer_ = null; }

    const token = await ensure_token_();
    if (stopped_) return; // re-check after await
    if (!token) {
      const delay = NO_TOKEN_BACKOFF_STEPS_MS[no_token_step_];
      if (no_token_step_ === 0) {
        console.warn("[relay-machine-client] no relay device token, waiting for user login, retrying in", delay / 1000 + "s");
      }
      no_token_step_ = Math.min(no_token_step_ + 1, NO_TOKEN_BACKOFF_STEPS_MS.length - 1);
      if (no_token_backoff_timer_) clearTimeout(no_token_backoff_timer_);
      no_token_backoff_timer_ = setTimeout(() => {
        no_token_backoff_timer_ = null;
        Start().catch((err) => net_warn_.Warn_("no_token_retry", `[relay-machine-client] no-token retry failed: ${FormatNetError_(err)}`));
      }, delay);
      no_token_backoff_timer_.unref?.();
      return;
    }
    if (link && token_ && token !== token_) {
      _UpdateSessionTokens_(token);
      ctx.node_view_consumer?.ReplaceCredential?.(token_, token);
    }
    token_ = token;
    no_token_step_ = 0; // reset backoff once token obtained

    if (!deps.app_content_public_keys && app_content_public_keys_.size === 0) {
      if (await _RefetchAccountContentPublicKeys_()) {
        _BackfillPendingDekSessions().catch((e) =>
          net_warn_.Warn_("account_key_backfill", `[relay-machine-client] account-key backfill failed: ${FormatNetError_(e)}`));
      }
    }

    if (!registered_) {
      let registered_result = await _ReRegisterMachine({ atomic: true });
      if (stopped_) return; // re-check after await
      // Confirmed cross-account id collision: rotating the local identity is
      // the ONLY way forward (retrying can never succeed — Machine.id is a
      // global primary key). Do it once per Start; a second verdict means the
      // fresh id is also taken, which is a relay-side condition we must not
      // paper over by thrashing identities.
      if (!registered_result.ok && registered_result.reason === "machine_id_conflict") {
        if (identity_) {
          // Portal identities are held in memory and owned by the pool —
          // never touch disk here.
          console.warn("[relay-machine-client] identity machine id conflict; portal identity is managed by the pool, not rotating");
        } else if (identity_pinned_) {
          console.warn("[relay-machine-client] machine id conflict but the identity is pinned by a caller; not rotating");
        } else {
          const rotated = rotate_identity_({ reason: "relay_conflict" });
          machine_id_ = rotated.machine_id;
          machine_key_ = rotated.machine_key;
          access_keypair_ = rotated.access_keypair;
          public_key_b64_ = Buffer.from(access_keypair_.publicKey).toString("base64");
          _ResetRegistrationState_();
          console.warn("[relay-machine-client] rotated local identity after id conflict; re-registering as", machine_id_.slice(0, 8));
          // _ResetRegistrationState_ just dropped the recipient sets, and the
          // account-key fetch above ran BEFORE the reset — re-fetch now, or the
          // re-register below posts no dataEncryptionKey. On a single-machine
          // account the follow-up rewrap is then a no-op (no peer keys to add),
          // so the row would sit at has_dek=false and the node-view roster gate
          // hides the machine until the next disconnect→Start.
          await _RefetchAccountContentPublicKeys_();
          if (stopped_) return;
          registered_result = await _ReRegisterMachine({ atomic: true });
          if (stopped_) return;
        }
      }
      if (!registered_result.ok) {
        if (registered_result.reason === "machine_id_conflict") {
          // Still conflicting after rotation — stop hammering. A 5-minute
          // backoff matches the auth-failure policy: something is wrong that
          // only a human (or the next login) can resolve. Schedule the retry
          // explicitly: the machine socket never came up, so no connect event
          // will ever call Start() again on its own.
          console.warn(
            "[relay-machine-client] machine-id 与其他账号冲突且轮转后仍失败，退避 5 分钟",
          );
          auth_state_.until = Date.now() + AUTH_FAILURE_BACKOFF_MS;
          registered_step_ = REGISTER_BACKOFF_STEPS_MS.length - 1;
          _ScheduleStartedRetry_(AUTH_FAILURE_BACKOFF_MS);
          return;
        }
        if (registered_result.reason === "auth") {
          // 401 路径可能已经 armed 5 分钟退避（_RegisterMachine 重试后仍 401），
          // 也可能只是第一次 401 触发的 token 刷新。两种情况都必须留下一次
          // 重试：StartImpl_ 一旦返回而没有任何 timer，链路就永久静默。
          //
          // 即使 `refresh_in_progress_` 为真也要排：refresh 成功时的 `Start()`
          // 可能命中本轮的 `start_inflight_` 直接 join（不真正重连），这条短
          // 重试就是那次竞态的兜底；失败时 refresh 自己会排 5 分钟退避，届时
          // 本 timer 已存在，`_ScheduleStartedRetry_` 的 guard 会合并它们。
          const wait_ms = auth_state_.until > Date.now()
            ? auth_state_.until - Date.now()
            : RECONNECT_INTERVAL_MS;
          _ScheduleStartedRetry_(wait_ms);
          return;
        }
        _ScheduleReconnect_ForRegistration_();
        return;
      }
      registered_step_ = 0;
      registered_ = true;
      // cross-node-access m2-t5b (spec §⑨A): after initial registration,
      // fire-and-forget a DEK rewrap to same-account machine publicKeys.
      // The initial registration's envelope carries only app content keys
      // (no machine keys yet); the rewrap widens it to include peer machine
      // publicKeys so peer machines in the account can decrypt our metadata
      // + sessions immediately. The 5min periodic timer (armed below) covers
      // machines that come online later.
      _RewrapToMachinePublicKeys_().catch((e) =>
        net_warn_.Warn_("initial_rewrap", `[relay-machine-client] initial rewrap failed: ${FormatNetError_(e)}`)
      );
    }

    // cross-node-access m2-t5b (spec §⑨A): periodic DEK rewrap to same-account
    // machine publicKeys (5min, unref'd). Covers machines that were offline at
    // the last rewrap — they come online, this fires, the envelope widens.
    // Cleared in Stop() alongside the other timers.
    // m1t6 portal identity: skip arming — the portal identity machine has no
    // app content keys to rewrap to (no sessions), so the tick would only
    // emit a useless GET /v1/machines every 5min.
    if (!identity_ && !machines_rewrap_timer_) {
      machines_rewrap_timer_ = setInterval(() => {
        _RewrapToMachinePublicKeys_().catch((e) =>
          net_warn_.Warn_("periodic_rewrap", `[relay-machine-client] periodic rewrap failed: ${FormatNetError_(e)}`)
        );
      }, MACHINES_REWRAP_INTERVAL_MS);
      machines_rewrap_timer_.unref?.();
    }

    if (!public_key_registered_) {
      // Identity mode routes through the self-heal (row may have been retired
      // by relay machine retention while no consumer was attached — see
      // _EnsureIdentityMachineRegistration_); non-identity keeps the plain
      // public-key registration unchanged.
      const ok = identity_
        ? await _EnsureIdentityMachineRegistration_()
        : await _RegisterPublicKey({
            serverUrl: server_url_,
            token: token_,
            machineId: machine_id_,
            publicKeyBase64: public_key_b64_,
            on401: _RefreshTokenAndReconnect,
            backoff: auth_state_,
            warn: net_warn_,
          });
      if (stopped_) return;
      // Don't fail Start if public-key registration fails — app can't rewrap
      // without it, but machine is still registered. Retry on next Start.
      if (ok) public_key_registered_ = true;
    }

    if (stopped_ || missing_ || (link && refresh_in_progress_)) return;
    if (link && auth_state_.until > Date.now()) {
      _ScheduleStartedRetry_(auth_state_.until - Date.now());
      return;
    }
    if (socket_ && socket_ === planned_departure_socket_) link?.plannedDeparture?.();
    planned_departure_socket_ = null;
    // Retire listeners before disconnect() so a replaced socket cannot arm
    // a second retry or deliver late input to a different generation.
    untrack_?.();
    socket_?.removeAllListeners?.();
    try { socket_?.disconnect(); } catch {}
    _StopAliveTimer();
    _StopSessionAliveTimer();
    let trace;
    socket_ = socket_factory_(token_, server_url_, () => trace?.auth());
    trace = link?.bind(socket_);
    untrack_ = TrackSocket(socket_,identity_ ? "portal-machine" : "machine");

    socket_.on("connect", () => {
      if (link && (stopped_ || missing_ || AuthPaused_())) {
        socket_.disconnect();
        return;
      }
      console.log("[relay-machine-client] connected to happy-server");
      auth_fail_count_ = 0;
      if (link && !ctx.shutting_down) {
        ctx.node_view_consumer?.ResumeCredential?.(token_);
        void ctx.node_view_consumer?.EnsureStarted?.();
      }
      // A completed socket auth proves the token is accepted: the old 401
      // backoff must not delay the NEXT reconnect within its window.
      auth_state_.until = 0;
      auth_state_.retried = false;
      // Register all RPC methods: emit rpc-register for each
      for (const base of RPC_METHODS) {
        socket_.emit("rpc-register", { method: _PrefixedMethod(base) });
      }
      _EmitMachineMetadata();
      _EmitDaemonState();
      _StartAliveTimer();
      // Eager re-join (spec §"重连语义"): after a reconnect the server has lost
      // our room membership for every session — without re-joining the session
      // rooms, downstream `update`/`new-message` echoes (control input from the
      // app) stop arriving for ALL multiplexed sessions, not just new ones.
      // Walk sessions_ and emit session-alive for each entry with a server_session_id;
      // server-side dynamic join (relay PR #26) puts the machine socket back into
      // each session room. Idempotent — server treats session-alive as join-if-not-
      // present. Use timeout emit (not volatile) so stale connections are detected.
      for (const [local_sid, st] of sessions_) {
        if (st.server_session_id) {
          const transport = socket_.timeout?.(5000) ?? socket_;
          transport.emit("session-alive", {
            sid: st.server_session_id,
            time: Date.now(),
            thinking: false,
            mode: "remote",
          }, (err) => {
            if (err) {
              console.warn("[relay-machine-client] eager re-join session-alive timeout for", local_sid, "— socket may be stale");
            }
          });
        }
      }
      try { on_ready_?.(); } catch (e) { console.warn("[relay-machine-client] on_ready error:", e?.message || e); }
      // cross-node-access m2-t5a (addendum #4 GREEN #1): best-effort
      // backfill of session-lifecycle-meta for every known session. Relay-side
      // localId dedupe collapses duplicates per "slm:<local_sid>", so re-emits
      // after a reconnect are safe (idempotent). Mirrors the eager re-join
      // session-alive loop above. Fire-and-forget — never throws into connect.
      try {
        for (const [local_sid, st] of sessions_) {
          if (st.server_session_id) {
            _PublishNodeEvent("session-lifecycle-meta", st.server_session_id, {
              local_sid,
              server_session_id: st.server_session_id,
            }, { local_id: "slm:" + local_sid });
          }
        }
      } catch (e) {
        console.warn("[relay-machine-client] session-lifecycle-meta backfill on connect failed:", e?.message || e);
      }
      _StartSessionAliveTimer();
      if (link) {
        for (const [sid, st] of sessions_) {
          if (st.server_session_id && st.pending_records.length) {
            _DrainPendingRecords_(sid).catch(() => LinkMetric("publisher.drain_error"));
          }
        }
      }
      if (!missing_ && node_events_queue_.length && (!node_events_retry_ || !node_events_flush_timer_)) {
        void _FlushNodeEvents();
      }
    });

    // Contract C4: the relay sends { reason, delay_ms } before it drains for a
    // release. Reconnect once that delay has passed — not after the reconnect
    // backoff, which a long-running node may have accumulated. Until then the
    // old connection stays up; StartImpl_ replaces it. The timer is the shared
    // reconnect slot, so the disconnect that follows schedules nothing more.
    socket_.on("relay-link-ready", (ack) => {
      if (typeof ack === "function") ack(trace?.readyMs() ?? null);
    });
    socket_.on("relay-handoff", (payload) => {
      const delay_ms = payload?.delay_ms;
      if (typeof delay_ms !== "number" || !Number.isFinite(delay_ms) || delay_ms < 0 || delay_ms > HANDOFF_DELAY_MAX_MS) return;
      if (stopped_ || missing_ || (link && refresh_in_progress_)) return;
      const owner = socket_;
      _ScheduleStartedRetry_(delay_ms, () => { planned_departure_socket_ = owner; });
    });

    socket_.on("disconnect", (reason) => {
      // issue #90: 网络抖动/休眠下 socket 反复断开重连，每次 disconnected 一条
      // 曾刷出 269 行；限频聚合。
      net_warn_.Warn_("disconnected", `[relay-machine-client] disconnected: ${reason}`);
      _StopAliveTimer();
      _StopSessionAliveTimer();
      // Reset registered_ so next Start re-POSTs /v1/machines (idempotent, 409 OK).
      // If happy-server restarted and lost our machine record, skipping register
      // would leave machine-alive心跳被当成未知 machine 忽略 + RPC room 注册无效。
      registered_ = false;
      public_key_registered_ = false;
      if (!stopped_ && !missing_) _ScheduleReconnect();
    });

    socket_.on("connect_error", (err) => {
      const msg = String(err?.message || err);
      // issue #90: relay 不可达期间 connect_error 每次重连都打一条（跟 disconnected
      // 成对刷屏）；按 key 限频聚合。auth 失败仍会在下一行单独 warn。
      net_warn_.Warn_("connect_error", `[relay-machine-client] connect_error: ${msg}`);
      // Only match the server's stable auth-failure message (avoid spurious refresh)
      if (/Invalid authentication token/i.test(msg)) {
        if (link) { void RejectCredential(token_); return; }
        auth_fail_count_ += 1;
        if (auth_fail_count_ >= 2) {
          console.warn("[relay-machine-client] 2 auth failures, backing off 5 min");
          auth_state_.until = Date.now() + AUTH_FAILURE_BACKOFF_MS;
          // 退避必须自带唤醒：否则 StartImpl_ 在窗口内早退后就没人再排下一次。
          _ScheduleStartedRetry_(AUTH_FAILURE_BACKOFF_MS);
        } else {
          _RefreshTokenAndReconnect();
        }
      } else if (!stopped_) {
        _ScheduleReconnect();
      }
    });

    const transfers = NewListTransfers();
    socket_.on("disconnect", transfers.clear);
    socket_.on("rpc-request", (data, callback) => {
      _HandleRpcRequest(data, callback, transfers);
    });

    // Downstream control input (spec §"下行 update 事件 dispatch"). Migrated from
    // relay-session-client.mjs _HandleUpdate (L308-342) but routes via sid_to_local_
    // (machine socket carries updates for ALL multiplexed sessions, not just one),
    // decrypts with machine_key_ directly (machine client owns the DEK), and writes
    // via the injected write_to_session_ dep (not pty_manager_). The app POSTs control
    // input (Ctrl-C, typed text) to happy-server, which broadcasts `update`/`new-message`
    // to all session room subscribers — including us on the machine socket. We decrypt
    // + route to the right PTY. Echo filter (sent_local_ids) prevents our own POSTed PTY
    // output from round-tripping back into the PTY stdin (4af270c bug).
    socket_.on("update", (data) => {
      try {
        const body = data?.body;
        if (!body) return;
        // cross-node-access m2-t5b (spec §⑨A "B 上线即 rewrap + 周期 rewrap +
        // 枚举全部已注册公钥含离线"): a `new-machine` event on the user room
        // means another machine in our account just came online. Fire-and-
        // forget an instant DEK rewrap so the new machine can decrypt our
        // metadata + sessions without waiting for the 5min periodic timer. The
        // event payload lacks publicKey (relay only broadcasts the machine id
        // + name), so _RewrapToMachinePublicKeys_ fetches the canonical list
        // via GET /v1/machines. Never throws — iron law §5.2.
        if (body.t === "new-machine") {
          _RewrapToMachinePublicKeys_().catch((e) =>
            net_warn_.Warn_("rewrap_after_new_machine", `[relay-machine-client] rewrap after new-machine failed: ${FormatNetError_(e)}`)
          );
          return;
        }
        if (body.t !== "new-message") return;
        const local_sid = sid_to_local_.get(body.sid);
        if (!local_sid) return; // unknown server sid (stale echo / race with _StopSession)
        const st = sessions_.get(local_sid);
        if (!st) return;
        const localId = body.message?.localId;
        if (typeof localId === "string" && st.sent_local_ids.has(localId)) {
          return; // our own POSTed output echoed back — drop (4af270c echo-loop guard)
        }
        const c = body.message?.content?.c;
        if (!c) return;
        const plain = _DecryptWithDataKey(c, machine_key_);
        if (!plain) return;
        _WriteUserInputToSession(local_sid, plain.toString("utf8"), write_to_session_, (sid) => ctx?.session_store?.Get?.(sid)?.status, ctx);
      } catch (e) {
        net_warn_.Warn_("update_handler", `[relay-machine-client] update handler error: ${e?.message}`);
      }
    });

    // cross-node-access m2-t5a (plan GREEN #4): reverse input broadcast path.
    // The relay broadcasts `node-input` to the machine's room; the listener
    // ignores events whose machineId !== machine_id_ (relay may route to a
    // room the machine is in but emit data carrying another machineId on a
    // shared socket — defense in depth) and dispatches to the virtual
    // connection manager (duck-typed — manager lands in m2-t6; absent = no-op
    // with a debug log so this code is forward-compatible).
    socket_.on("node-input", (data, ack) => {
      // Contract C3: with an acknowledgement callback the relay waits (5s) for
      // {ok:true} / {ok:false, code}. The listener's own drops answer with a
      // refusal rather than staying silent; an event for another machine is
      // not ours to answer.
      const acknowledged = typeof ack === "function";
      const refuse = () => {
        if (!acknowledged) return;
        try { ack({ ok: false, code: "node_error" }); } catch {}
      };
      try {
        if (!data || data.machineId !== machine_id_) return;
        const { sessionId, msg } = data;
        // ③-1: whitelisted session-less control messages (SESSIONLESS_CLIENT_TYPES,
        // e.g. session-create) pass with sessionId=null so they reach the same
        // handler pipeline as local browser input; every other session-less
        // message stays dropped — the whitelist is the trust boundary.
        if (!msg || typeof msg !== "object") return refuse();
        if (typeof sessionId !== "string" && !SESSIONLESS_CLIENT_TYPES.has(msg?.type)) return refuse();
        const vcm = ctx?.virtual_connection_manager;
        if (acknowledged) {
          if (vcm && typeof vcm.DispatchInputWithAck === "function") {
            _DispatchAcknowledgedNodeInput_(vcm, data.machineId, sessionId, msg, ack);
          } else {
            refuse();
          }
          return;
        }
        if (vcm && typeof vcm.DispatchInput === "function") {
          vcm.DispatchInput(data.machineId, sessionId, msg);
        } else {
          if (typeof console.debug === "function") {
            console.debug("[relay-machine-client] node-input received but no virtual_connection_manager — dropping");
          }
        }
      } catch (e) {
        net_warn_.Warn_("node_input", `[relay-machine-client] node-input error: ${FormatNetError_(e)}`);
        refuse();
      }
    });
    if (link && !deps.socket_factory) socket_.connect();
  }

  function _StartAliveTimer() {
    _StopAliveTimer();
    alive_timer_ = setInterval(_EmitMachineAlive, MACHINE_ALIVE_INTERVAL_MS);
    alive_timer_.unref?.();
  }
  function _StopAliveTimer() {
    if (alive_timer_) { clearInterval(alive_timer_); alive_timer_ = null; }
  }

  // Emit session-alive for a single session. Extracted from the inline emit
  // in _StartSessionAliveTimer so _NotifyStatusChange can reuse the same
  // payload shape (with the status field) for sub-second status-change push.
  // Payload carries `status: st.status || "idle"` so relay-app sees real-time
  // running/idle transitions instead of the 10-min-timeout active/inactive flip.
  let last_alive_warn_ = 0;
  function _EmitSessionAlive(local_sid, st) {
    if (!socket_ || !socket_.connected) return;
    if (!st.server_session_id || st.stopped) return;
    // A missing session ack is not proof of a dead machine connection:
    // old relay versions never ack this event. Let Engine.IO ping/pong own
    // disconnects; timeout() releases outstanding ack callbacks on old peers.
    const transport = socket_.timeout?.(5000) ?? socket_;
    transport.emit("session-alive", {
      sid: st.server_session_id,
      time: Date.now(),
      thinking: false,
      mode: "remote",
      status: st.status || "idle",
    }, (err) => {
      if (err) {
        if (Date.now() - last_alive_warn_ >= 60000) {
          last_alive_warn_ = Date.now();
          console.warn("[relay-machine-client] delayed heartbeat ack; retaining transport");
        }
      }
    });
  }

  // PTY status change hook: pty-lifecycle.mjs calls this at the
  // ThrottledBroadcastStatus boundary when `update.status` differs from
  // `prior_status`. Updates st.status + immediately emits session-alive so
  // relay-app sees sub-second status transitions (the "立即 push" rail of
  // the dual-track design; the 20s heartbeat is the fallback rail).
  // Fire-and-forget: never throws — pty-lifecycle's hot path must not break.
  function _NotifyStatusChange(local_sid, new_status) {
    const st = sessions_.get(local_sid);
    if (!st || !st.server_session_id || st.stopped) return;
    if (st.status === new_status) return;
    st.status = new_status;
    _EmitSessionAlive(local_sid, st);
  }

  // ParamChangeDispatcher (spec §4.2.3): emit `session-param-change` socket
  // event to relay when OscStructuredStreamParser parses a param_change
  // StructuredEvent. Relay broadcasts to all app sockets subscribed to the
  // session room. Fire-and-forget — never throws: the call site (t-12's
  // _FlushSessionOutput rewrite) is on the PTY hot path; a relay hiccup
  // must not break PTY forwarding (spec §6 "param_change emit 超时" row).
  // The 20s session-alive heartbeat (_StartSessionAliveTimer, already running
  // per t-w1) is the兜底 rail — spec §3.2 不变式 #13 allows a brief
  // consistency window. Mirrors _NotifyStatusChange's session-lookup +
  // early-return guards. The trigger call site (parser → NotifyParamChange)
  // is wired in t-12's _FlushSessionOutput rewrite; this method is just the
  // emit-to-relay direction (P0 边界: 不动 PTY 本体, only emit to relay).
  // The reverse direction (set-session-param RPC) is t-13's scope.
  function _NotifyParamChange(local_sid, params) {
    const st = sessions_.get(local_sid);
    if (!st || !st.server_session_id || st.stopped) return;
    if (!socket_ || !socket_.connected) return;
    try {
      socket_.emit("session-param-change", {
        sid: st.server_session_id,
        params,
        time: Date.now(),
      });
    } catch (e) {
      console.warn("[relay-machine-client] param-change emit failed for", local_sid, ":", e?.message || e);
    }
  }

  // Single global session-alive timer (spec §"单个全局 alive timer"). Replaces the
  // N per-session timers in the old SessionSyncClient model — the core multiplex win:
  // one setInterval driving all sessions_ entries, not N timers. Walks sessions_ each
  // tick and emits session-alive for every entry with a server_session_id that isn't
  // stopped. thinking/mode default to false/"remote" (machine client has no pty_parser
  // deps in t-4; a future index.mjs injection can supply get_session_state).
  //
  // Fallback-revive gate (fix B): entries with `server_session_id === null &&
  // !stopped` trigger `_StartSession` fire-and-forget — _StartSession is idempotent
  // (early-returns if server_session_id set), so repeated ticks don't duplicate POST.
  // This self-heals the 5 early-return paths in _StartSession (!token / !sealed_dek /
  // !server_sid / 2× stopped_) by retrying on the next tick once the gate condition
  // clears (e.g. app comes online → rewrap fires → app_content_public_keys_ fills →
  // _BuildSealedDek returns non-null → POST succeeds → server_session_id lands).
  function _StartSessionAliveTimer() {
    _StopSessionAliveTimer();
    session_alive_timer_ = setInterval(() => {
      if (!socket_ || !socket_.connected) return;
      for (const [local_sid, st] of sessions_) {
        if (st.stopped) continue;
        if (!st.server_session_id) {
          _StartSession(local_sid, { cwd: st.cwd, features: st.features })
            .catch(() => {});
          continue;
        }
        _EmitSessionAlive(local_sid, st);
      }
    }, SESSION_ALIVE_INTERVAL_MS);
    session_alive_timer_.unref?.();
  }
  function _StopSessionAliveTimer() {
    if (session_alive_timer_) { clearInterval(session_alive_timer_); session_alive_timer_ = null; }
  }

  // Test seam (mirrors deps.ensure_token): the default performs the real relay
  // device-flow rebind; behavior tests inject a stub so the auth-backoff state
  // machine can be exercised without an EventSource / device flow.
  const refresh_token_ = deps.refresh_token ?? (async ({ home_dir, server_url, rejected_token }) => {
    const auth = await import("./relay-device-auth.mjs");
    return await auth.HandleRelay401({ home_dir, server_url, rejected_token });
  });

  let refresh_in_progress_ = false;
  let refreshEpoch = 0;
  let nextRebindAt = 0;
  function CoolAuth_() {
    auth_state_.until = Date.now() + AUTH_FAILURE_BACKOFF_MS;
    LinkMetric("auth.cooldown");
    _ScheduleStartedRetry_(AUTH_FAILURE_BACKOFF_MS);
  }
  // Roster, rewrap, session and transport errors share the same auth owner.
  // A stale response must never invalidate a newer login or a Portal identity.
  function AuthPaused_() {
    return link && (refresh_in_progress_ || Date.now() < auth_state_.until);
  }

  function RejectCredential(sentToken) {
    if (!link || !sentToken || sentToken !== token_ || stopped_ || missing_) return;
    return _RefreshTokenAndReconnect(sentToken);
  }

  async function _RefreshTokenAndReconnect(sentToken = token_) {
    if (stopped_ || missing_ || refresh_in_progress_ || Date.now() < auth_state_.until ||
        (token_ && sentToken !== token_)) return;
    if (identity_) return CoolAuth_();
    const epoch = ++refreshEpoch;
    const current = () => !stopped_ && epoch === refreshEpoch && (!token_ || token_ === sentToken);
    refresh_in_progress_ = true;
    try {
      if (link) {
        link.clear();
        ctx.node_view_consumer?.HoldCredential?.(sentToken);
        // Reject late opens from an old handshake during rebind. No PTY
        // teardown: only the two authenticated transports are suspended.
        socket_?.disconnect();
        // A freshly issued credential rejected again is not a network
        // failure. Avoid an endless chain of interactive device flows.
        if (Date.now() < nextRebindAt) return CoolAuth_();
        nextRebindAt = Date.now() + 60000;
        LinkMetric("auth.refresh");
      }
      const base_url = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
      const fresh = await refresh_token_({ home_dir: ctx?.config?.effective_home,
        server_url: base_url, rejected_token: sentToken });
      if (!current()) return;
      if (fresh) {
        if (link) ctx.node_view_consumer?.ReplaceCredential?.(sentToken, fresh);
        token_ = fresh;
        _UpdateSessionTokens_(fresh);
        console.log("[relay-machine-client] token refreshed, reconnecting");
        try { socket_?.disconnect(); } catch {}
        refresh_in_progress_ = false;
        if (link && start_inflight_) _ScheduleStartedRetry_(RECONNECT_INTERVAL_MS);
        Start().catch((err) => net_warn_.Warn_("post_refresh_start", `[relay-machine-client] post-refresh Start failed: ${FormatNetError_(err)}`));
      } else {
        net_warn_.Warn_("token_refresh_failed", "[relay-machine-client] token refresh failed, scheduling retry");
        auth_fail_count_ += 1;
        if (link || auth_fail_count_ >= 2) CoolAuth_();
        else _ScheduleReconnect();
      }
    } catch (e) {
      if (!current()) return;
      net_warn_.Warn_("refresh", `[relay-machine-client] refresh error: ${FormatNetError_(e)}`);
      if (link) CoolAuth_();
      else _ScheduleReconnect();
    } finally {
      if (epoch === refreshEpoch) refresh_in_progress_ = false;
    }
  }

  function _UpdateSessionTokens_(token) {
    for (const st of sessions_.values()) {
      if (st.server_session_id) st.token = token;
    }
  }

  function _ScheduleReconnect() {
    if (reconnect_timer_ || stopped_ || missing_ || (link && refresh_in_progress_)) return;
    const retry = () => {
      reconnect_timer_ = null;
      Start().catch((err) => net_warn_.Warn_("scheduled_start", `[relay-machine-client] scheduled Start failed: ${FormatNetError_(err)}`));
    };
    if (link) return link.schedule(retry);
    reconnect_timer_ = setTimeout(retry, RECONNECT_INTERVAL_MS);
    reconnect_timer_.unref?.();
  }

  // Registration failures use their own exponential ladder (see
  // REGISTER_BACKOFF_STEPS_MS), independent of transport flapping.
  function _ScheduleReconnect_ForRegistration_() {
    if (reconnect_timer_ || stopped_) return;
    const delay = REGISTER_BACKOFF_STEPS_MS[registered_step_];
    registered_step_ = Math.min(registered_step_ + 1, REGISTER_BACKOFF_STEPS_MS.length - 1);
    net_warn_.Warn_("registration_retry", `[relay-machine-client] registration failed; retrying in ${delay / 1000}s`);
    _ScheduleStartedRetry_(delay);
  }

  // One-shot retry timer shared by both registration backoff paths. Separate
  // from reconnect_timer_ semantics only in name — it reuses the same slot so
  // Stop()/Start() cancel it uniformly.
  function _ScheduleStartedRetry_(delay, beforeRetry) {
    if (reconnect_timer_ || stopped_) return;
    const retry = () => {
      reconnect_timer_ = null;
      beforeRetry?.();
      Start().catch((err) => net_warn_.Warn_("scheduled_start", `[relay-machine-client] scheduled Start failed: ${FormatNetError_(err)}`));
    };
    reconnect_timer_ = setTimeout(retry, delay);
    reconnect_timer_.unref?.();
  }

  // ---------- Per-session state (session multiplex, t-2+) ----------
  // Spec §"session state 迁入 MachineSyncClient": per-PTY SessionSyncClient is
  // being replaced by a per-session handle on the machine client. The machine
  // socket stays the single control channel; PTY output is streamed via the
  // exported HTTP helpers (_PostMessages) instead of a per-session Socket.IO.
  //
  // local session_id → SessionState {
  //   server_session_id: string | null, // null until _StartSession POSTs /v1/sessions successfully
  //   token: string | null,            // Canon token cached at Start time (for POST)
  //   cwd, features, metadata_version, // per-session metadata (t-4+ uses for alive)
  //   pending_output: Buffer[],        // 16ms batch buffer; buffers even before server_session_id is set
  //   flush_timer: NodeJS.Timer|null, // 16ms batch timer; only armed when server_session_id is set
  //   outbox_seq: number,             // monotonic localId counter (avoid Date.now() collision)
  //   sent_local_ids: Set<string>,    // echo filter: localIds of POSTed messages (await-echo window)
  //   sent_local_ids_ring: string[],  // LRU ring for sent_local_ids_ eviction (Set preserves insertion order)
  //   alive_emitted: boolean,         // (t-4+) session-alive first-emit gate
  //   stopped: boolean,               // Stop() / NotifyPtyExit() called
  // }
  const sessions_ = new Map();
  // server session id → local session_id (downstream routing of new-message
  // echoes that arrive on the machine socket back to the right PTY).
  const sid_to_local_ = new Map();
  // Waiters for `st.server_session_id` to land. SpawnSessionForRpc (RPC path)
  // awaits this so relay-app's refreshSessions + navigateToSession see the
  // session on the server before navigating — fixes the "session deleted"
  // flash race (spec §race-fix). Map<local_sid, resolver[]>.
  const serverSessionIdWaiters_ = new Map();

  /**
   * Resolve to the server_session_id once _StartSession lands it via POST
   * /v1/sessions. Returns null on timeout (default 5s) — session is still
   * created locally + on server eventually (relay-server pushes new-session
   * event, relay-app's sessionsSync.invalidate triggers refetch).
   *
   * Exposed on NewMachineSyncClient return so SpawnSessionForRpc (rpc-spawn.mjs)
   * can `await ctx.machine_client.WaitForServerSessionId(sid, 5000)`.
   */
  function WaitForServerSessionId(local_sid, timeout_ms = 5000) {
    return new Promise((resolve) => {
      const st = sessions_.get(local_sid);
      if (st?.server_session_id) { resolve(st.server_session_id); return; }
      const timer = setTimeout(() => {
        const arr = serverSessionIdWaiters_.get(local_sid) || [];
        const filtered = arr.filter(r => r !== resolver);
        if (filtered.length === 0) {
          // No more waiters for this sid — drop the Map entry so it doesn't
          // leak. _StartSession 5 early-return paths (!token / !sealed_dek /
          // !server_sid / 3× stopped_) leave st.server_session_id null, so
          // waiters pile up under failure. Code review YELLOW-2.
          serverSessionIdWaiters_.delete(local_sid);
        } else {
          serverSessionIdWaiters_.set(local_sid, filtered);
        }
        resolve(null);
      }, timeout_ms);
      // Note: do NOT call timer.unref() here. unref'ing the timer makes it
      // possible for the Node test runner (and edge-case production paths)
      // to tear down the event loop before the timer fires, leaving the
      // Promise pending. The timer keeps the loop alive so the await
      // resolves reliably. 5s is the max — production callers should not
      // hold this open longer than the POST /v1/sessions round-trip.
      const resolver = (sid) => { clearTimeout(timer); resolve(sid); };
      const arr = serverSessionIdWaiters_.get(local_sid) || [];
      arr.push(resolver);
      serverSessionIdWaiters_.set(local_sid, arr);
    });
  }

  /** Wake all waiters for a local_sid once _StartSession lands server_sid. */
  function _NotifyServerSessionReady(local_sid, server_sid) {
    const arr = serverSessionIdWaiters_.get(local_sid);
    if (arr) {
      serverSessionIdWaiters_.delete(local_sid);
      for (const resolve of arr) resolve(server_sid);
    }
  }

  /**
   * Test-only hook for unit tests: directly simulate _StartSession landing
   * the server_session_id (sets st.server_session_id + wakes waiters).
   * Mirrors the two-step write at _StartSession:1089-1093 so tests can drive
   * both the "already-set" fast path and the "wake-existing-waiters" path
   * without going through socket.io + POST /v1/sessions.
   */
  function _TestNotifyServerSessionReady(local_sid, server_sid) {
    const st = _GetOrCreateSessionState(local_sid);
    st.server_session_id = server_sid;
    _NotifyServerSessionReady(local_sid, server_sid);
  }

  // Pre-create the SessionState entry so _FeedSessionOutput can buffer PTY
  // chunks before _StartSession has finished POSTing /v1/sessions (spec §"待定
  // 问题#2"). Without this, chunks arriving during the await would be dropped
  // (the spec's "server_session_id 未设前也缓冲" invariant).
  function _GetOrCreateSessionState(local_sid) {
    let st = sessions_.get(local_sid);
    if (!st) {
      st = {
        server_session_id: null,
        token: null,
        cwd: null,
        features: null,
        metadata_version: 0,
        pending_output: [],
        pending_output_head: 0,
        // Running byte total of pending_output (spec 2026-11-24-unlogged-
        // pending-output-leak §4) + aggregated drop accounting, mirroring the
        // pending_records_bytes / pending_drop_* pair below.
        pending_output_bytes: 0,
        pending_output_drop_count: 0,
        pending_output_drop_warn_at: 0,
        flush_timer: null,
        outbox_seq: 0,
        sent_local_ids: new Set(),
        sent_local_ids_ring: [],
        // B1 (spec §3.2): already-encoded record queue. Parse + encode +
        // encrypt happen exactly ONCE per record; entries carry the final
        // POST-body shape { content:<encrypted b64>, localId, type } so a
        // retry re-sends byte-identical bytes (server dedups by localId).
        pending_records: [],
        pending_records_bytes: 0, // running estimate: content.length + localId.length + type.length
        pending_drop_count: 0,    // drops since last warn (aggregation)
        pending_drop_warn_at: 0,  // wall-clock ms of last drop warn (30s rate limit)
        encode_drop_count: 0,     // encode-isolated drops since last warn (aggregation)
        encode_drop_warn_at: 0,   // wall-clock ms of last encode-drop warn (30s rate limit)
        // B3 (spec §3.2): retry backoff for transient/rate-limited drain
        // failures. Wall-clock deadline (never status-based — project rule 6);
        // drain attempts before next_drain_at no-op and keep the armed timer.
        flush_retry_timer: null, // armed backoff timer (unref'd); earliest armed wins
        flush_backoff_ms: 0,     // current backoff step (0 = none); doubles per failure, caps 30s
        next_drain_at: 0,        // epoch-ms deadline; success resets to 0
        // B4 (spec §3.2): drain serialization flag — true while THIS session's
        // _DrainPendingRecords_ is between entry and exit (including while
        // awaiting a POST). Flush-driven re-entry during that window no-ops so
        // only ONE drain ever owns the queue splice.
        drain_in_flight: false,
        alive_emitted: false,
        // PTY status mirror ("running"/"idle"/"stopped"). Updated by
        // _NotifyStatusChange (called from pty-lifecycle.mjs ThrottledBroadcastStatus
        // boundary). Forwarded to relay-server via session-alive payload so
        // relay-app sees real-time status transitions instead of the coarse
        // 10-min-timeout active/inactive flip.
        status: null,
        stopped: false,
        // Cross-flush assistant_message delta coalescer (spec 2026-11-07 §4.2).
        // Lazy-built on the first flush; owns a one-shot window timer that
        // emits the held run through _EmitEvents_ + drain.
        delta_coalescer: null,
      };
      sessions_.set(local_sid, st);
    }
    return st;
  }

  function RegisterSession(local_sid, opts = {}) {
    // Pre-create the entry up front so FeedPtyOutput (which may be called
    // before Start's POST resolves, or even before Start is invoked at all —
    // pty-manager hooks PTY data immediately on spawn) can buffer into
    // pending_output. server_session_id stays null until Start succeeds.
    _GetOrCreateSessionState(local_sid);
    // Returns a handle whose methods delegate to per-session helpers on this
    // MachineSyncClient. Start is fire-and-forget at the call site (caught +
    // warn'd) so PTY spawn is never blocked on relay sync — machine_key_ is
    // already generated at construction (L309 randomBytes(32)), so the
    // "no-DEK retry" window SessionSyncClient had (waiting for machine client
    // init) doesn't apply here. NotifyPtyExit / Stop are full impls (t-5):
    // flush-on-exit + session-end emit + sid_to_local_/sessions_ cleanup.
    const handle = {
      Start: () => _StartSession(local_sid, opts).catch((e) =>
        net_warn_.Warn_("register_session_start", `[relay-machine-client] RegisterSession start failed for ${local_sid}: ${FormatNetError_(e)}`)
      ),
      FeedPtyOutput: (chunk) => _FeedSessionOutput(local_sid, chunk),
      NotifyPtyExit: () => _NotifySessionExit(local_sid),
      Stop: () => _StopSession(local_sid),
    };
    return handle;
  }

  async function _StartSession(local_sid, opts = {}) {
    if (stopped_) return;
    const st = _GetOrCreateSessionState(local_sid);
    // Idempotent: if a server session already exists for this local sid, skip.
    if (st.server_session_id) return;

    const token = await ensure_token_();
    if (stopped_) return;
    if (!token) {
      // issue #90: 20s 会话存活 tick 会对无 token 的会话反复补跑 _StartSession，
      // 每次单条 warn 曾刷出 318 行；按 key 限频聚合。
      net_warn_.Warn_("no_token_session", `[relay-machine-client] no relay device token, skipping server session for ${local_sid}`);
      return;
    }

    // Persist cwd/features to st BEFORE the DEK gate so the backfill path
    // (rewrap→_BackfillPendingDekSessions→_StartSession) can read them when
    // re-invoking Start. Without this, the early-skip path leaves st.cwd /
    // st.features null, and backfill would POST with null cwd → app sees a
    // session with no workspace.
    st.cwd = opts.cwd ?? st.cwd ?? null;
    st.features = opts.features ?? st.features ?? null;

    // Option A (issue: relay active sessions not visible after package-all):
    // never POST /v1/sessions without a sealed dataEncryptionKey. If we POST
    // without one, relay-server creates the session record but the app cannot
    // unseal the machineKey → metadata is undecryptable → session is invisible
    // in the relay-app. Skip POST, keep pending_output buffered locally
    // (raw.log already persists these bytes via session_storage), and let a
    // later rewrap-machine-key RPC trigger _BackfillPendingDekSessions() to
    // retry Start once the app content public key is known.
    const sealed_dek = _BuildSealedDek();
    if (!sealed_dek) {
      // issue #90: 20s 存活 tick 每 tick 对每个待建会话重复打这条（一周 851 行），
      // 同一「等 app rewrap」状态不是新错误 —— 限频聚合。
      net_warn_.Warn_("no_sealed_dek", `[relay-machine-client] no sealed DEK yet (rewrap not happened), skipping /v1/sessions POST for ${local_sid} — will retry once app contentPublicKey is learned`);
      return;
    }
    const meta = _BuildMetadata(machine_id_, opts.cwd, opts.features, local_sid);
    // Retry _CreateServerSession up to 3 times with exponential backoff
    // (1s before retry 1, 2s before retry 2 — `1000 * Math.pow(2, retry - 1)`).
    // Total max wait 3s. Per plan t-w1 + spec §"POST 失败 retry" — fixes the
    // "server_session_id null forever" root cause when POST transient-fails
    // (5xx / network blip / relay-server restart mid-POST). _CreateServerSession
    // returns null on any failure (catch-all in relay-session-client.mjs), so
    // retry is the only recovery path. Without retry, the session-alive gate
    // skips this session forever → relay-app shows "5h ago" despite live PTY.
    let server_sid = null;
    let retry = 0;
    while (!server_sid && retry < 3) {
      if (retry > 0) {
        const delay_ms = 1000 * Math.pow(2, retry - 1);  // retry=1→1s, retry=2→2s
        await new Promise((r) => setTimeout(r, delay_ms));
        if (stopped_) return;
      }
      server_sid = await _CreateServerSession({
        serverUrl: server_url_,
        token,
        tag: local_sid,
        metadata: meta,
        dek: machine_key_,
        dataEncryptionKey: sealed_dek,
      });
      retry += 1;
      if (stopped_) return;
    }
    if (!server_sid) {
      // issue #90: 同样由 20s 存活 tick 重试驱动，20s 一次/会话曾刷出 1087 行；
      // 限频聚合（内部 _CreateServerSession 的逐次失败日志也已限频）。
      net_warn_.Warn_("create_server_session_failed", `[relay-machine-client] create server session failed after 3 retries for ${local_sid}`);
      return;
    }
    // Update the existing entry (do NOT overwrite — _FeedSessionOutput may have
    // buffered chunks into pending_output during the awaits above; overwriting
    // would drop them on the floor). spec §"待定问题#2".
    st.server_session_id = server_sid;
    // Wake any SpawnSessionForRpc waiters blocked on this session's server
    // landing (race-fix). No-op if no waiters (e.g. WS-spawned sessions don't
    // go through the RPC path).
    _NotifyServerSessionReady(local_sid, server_sid);
    st.token = token;
    st.cwd = opts.cwd ?? null;
    st.features = opts.features ?? null;
    sid_to_local_.set(server_sid, local_sid);
    console.log("[relay-machine-client] server session created:", server_sid, "for", local_sid);
    // cross-node-access m2-t5a (addendum #4 GREEN #1 mapping source): emit
    // session-lifecycle-meta so machine A's browser can map machine B's local
    // sid → the canonical server session id it should display. Synchronous +
    // never throws — wraps the call in try/catch defensively even though
    // _PublishNodeEvent itself never throws (belt + suspenders: this code is
    // inside the session-start critical path, must never break it).
    try {
      _PublishNodeEvent("session-lifecycle-meta", server_sid, {
        local_sid,
        server_session_id: server_sid,
      }, { local_id: "slm:" + local_sid });
    } catch (e) {
      console.warn("[relay-machine-client] session-lifecycle-meta emit failed for", local_sid, ":", e?.message || e);
    }
    // Sync local session name to relay-server title so relay-app shows the
    // right name immediately after server-side session creation. Fire-and-forget
    // — failure here doesn't break the session (PATCH is best-effort; later
    // rename events from HandleSessionRename / RunRename_ will retry).
    try {
      const local_session = ctx?.session_store?.Get?.(local_sid);
      if (local_session?.name) {
        _SyncSessionTitle(local_sid, local_session.name);
      }
    } catch (e) {
      console.warn("[relay-machine-client] initial title sync failed for", local_sid, ":", e?.message || e);
    }
    // Flush any pending_output that arrived during the awaits. Without this,
    // bytes produced between Start() invocation and server_session_id assignment
    // would sit in pending_output until the next _FeedSessionOutput call (which
    // might not happen for an idle PTY).
    if (st.pending_output.length > 0 && !st.flush_timer && !st.stopped) {
      st.flush_timer = setTimeout(() => _FlushSessionOutput(local_sid), OUTPUT_BATCH_MS);
      st.flush_timer?.unref?.();
    }
  }

  function _FeedSessionOutput(local_sid, chunk) {
    const st = _GetOrCreateSessionState(local_sid);
    if (st.stopped) return;
    const buf = Buffer.from(chunk);
    st.pending_output.push(buf);
    st.pending_output_bytes += buf.length;
    // Cap the pre-sync buffer (spec 2026-11-24-unlogged-pending-output-leak
    // §4). Unlogged nodes never get a server_session_id, so without this the
    // buffer grows for the lifetime of the session and every flush attempt
    // stays a no-op. Drop OLDEST — the mirror wants the newest output, and
    // raw.log is the local source of truth for everything dropped here.
    //
    // Do not splice the whole live array on every feed. Release stale buffers
    // immediately, compact only when the dead prefix outgrows the live tail.
    while (st.pending_output_head < st.pending_output.length &&
           (st.pending_output_bytes > pending_output_bytes_max_ ||
            st.pending_output.length - st.pending_output_head > pending_output_chunks_max_)) {
      st.pending_output_bytes -= st.pending_output[st.pending_output_head].length;
      st.pending_output[st.pending_output_head++] = null;
      st.pending_output_drop_count++;
    }
    if (st.pending_output_head && st.pending_output_head * 2 >= st.pending_output.length) {
      st.pending_output = st.pending_output.slice(st.pending_output_head);
      st.pending_output_head = 0;
    }
    if (st.pending_output_drop_count > 0
        && Date.now() - st.pending_output_drop_warn_at >= PENDING_DROP_WARN_INTERVAL_MS) {
      console.warn(
        `[relay-machine-client] pending_output capped: dropped ${st.pending_output_drop_count} oldest chunk(s), buffer now ${st.pending_output.length - st.pending_output_head} chunks / ${st.pending_output_bytes} bytes for ${local_sid} (relay session not established; raw.log retains all bytes)`,
      );
      st.pending_output_drop_count = 0;
      st.pending_output_drop_warn_at = Date.now();
    }
    // Only arm the flush timer once server_session_id is set — before that,
    // _PostMessages has no sid to POST to. _StartSession will arm the first
    // timer once the server session is created (spec §"待定问题#2").
    if (!st.flush_timer && st.server_session_id) {
      st.flush_timer = setTimeout(() => _FlushSessionOutput(local_sid), OUTPUT_BATCH_MS);
      st.flush_timer?.unref?.();
    }
  }

  // B1 (spec §3.2): per-record byte estimate for the pending_records queue
  // cap — content base64 length + localId length + type length.
  function _EstimatePendingRecordBytes_(rec) {
    return rec.content.length + rec.localId.length + (rec.type?.length || 0);
  }

  // B1 (spec §3.2): enqueue already-encoded records into the retry queue.
  // The localId is recorded in the echo-filter ring at ENQUEUE time and is
  // NEVER retracted — a timeout-after-commit server echo must stay filtered
  // (wire records cannot inject PTY bytes, so a retained localId is harmless).
  // Dual cap (records + bytes) drops OLDEST past either bound, aggregating
  // drops into ONE rate-limited warn per 30s (wall-clock).
  function _EnqueuePendingRecords_(st, records) {
    for (const rec of records) {
      st.pending_records.push(rec);
      st.pending_records_bytes += _EstimatePendingRecordBytes_(rec);
      st.sent_local_ids.add(rec.localId);
      st.sent_local_ids_ring.push(rec.localId);
      if (st.sent_local_ids_ring.length > SENT_LOCAL_IDS_MAX) {
        const old = st.sent_local_ids_ring.shift();
        st.sent_local_ids.delete(old);
      }
      st.outbox_seq += 1;
    }
    while (st.pending_records.length > pending_records_max_ ||
           st.pending_records_bytes > pending_queue_bytes_max_) {
      const dropped = st.pending_records.shift();
      if (dropped === undefined) break;
      st.pending_records_bytes -= _EstimatePendingRecordBytes_(dropped);
      st.pending_drop_count += 1;
    }
    if (st.pending_drop_count > 0 && Date.now() - st.pending_drop_warn_at >= PENDING_DROP_WARN_INTERVAL_MS) {
      console.warn(`[relay-machine-client] pending_records capped: dropped ${st.pending_drop_count}, queue now ${st.pending_records.length} records / ${st.pending_records_bytes} bytes (raw.log retains all bytes)`);
      st.pending_drop_count = 0;
      st.pending_drop_warn_at = Date.now();
    }
  }

  // B2 (spec §3.2): peek the next POST chunk boundary — the largest queue
  // prefix satisfying BOTH dual limits (record count + bytes). Either limit
  // tripping splits the chunk. ALWAYS returns >= 1 for a non-empty queue: a
  // single record that alone exceeds the byte cap still POSTs alone (progress
  // guarantee — the drain loop must never spin on an unsplittable record).
  // Byte accounting reuses the queue's single metric (_EstimatePendingRecordBytes_
  // — content + localId + type); no second content-only metric is introduced.
  function _TakePendingChunk_(st) {
    let n = 0;
    let bytes = 0;
    while (n < st.pending_records.length && n < post_chunk_max_records_) {
      const rec_bytes = _EstimatePendingRecordBytes_(st.pending_records[n]);
      if (n > 0 && bytes + rec_bytes > post_chunk_max_bytes_) break;
      bytes += rec_bytes;
      n += 1;
    }
    return Math.max(n, 1);
  }

  // B2 (spec §3.2): splice `count` records off the queue head and subtract
  // exactly the bytes of what was actually removed. Callers pass counts
  // verified against the completing POST's own body via _SplicePostedChunk_
  // below — never a raw positional chunk length.
  function _DropPendingHead_(st, count) {
    const removed = st.pending_records.splice(0, count);
    for (const rec of removed) st.pending_records_bytes -= _EstimatePendingRecordBytes_(rec);
    return removed;
  }

  // Identity-based splice of a completing POST's own chunk. The posted records
  // stay at the queue HEAD while the POST is in flight (splice happens only on
  // completion), and the enqueue cap-drop path (_EnqueuePendingRecords_) drops
  // oldest from that same head — so by completion time the queue head may have
  // shifted past some or all of the posted records. A positional
  // splice(0, chunk_len) would then remove records that were NEVER in the POST
  // body — silently, outside pending_drop_count accounting (the cap-dropped
  // posted records were already accounted at drop time). Matching localIds
  // (unique per wire record) splices only the still-present posted prefix;
  // the shifted-in remainder stays queued and the continuing drain loop
  // delivers it.
  function _SplicePostedChunk_(st, posted) {
    let n = 0;
    while (n < posted.length && st.pending_records[n]?.localId === posted[n].localId) n++;
    return _DropPendingHead_(st, n);
  }

  // B3 (spec §3.2): arm the per-session flush-retry timer. The earliest armed
  // timer wins — re-entry during the window (drain guard below) keeps the
  // existing timer so a re-arm can never push the retry further out.
  function _ArmFlushRetry_(st, local_sid) {
    if (st.flush_retry_timer) return;
    const delay_ms = Math.max(st.next_drain_at - Date.now(), 1);
    st.flush_retry_timer = setTimeout(() => {
      st.flush_retry_timer = null;
      _FlushSessionOutput(local_sid);
    }, delay_ms);
    st.flush_retry_timer.unref?.();
  }

  // B2 (spec §3.2): drain pending_records in bounded chunks. Each step POSTs
  // one chunk (_TakePendingChunk_ boundary) and maps the outcome through the
  // centralized switch below — the ONLY place an HTTP result maps to a queue
  // action (no inline status matching scattered elsewhere):
  //   ok                    → chunk sent: identity-splice the still-present
  //                           posted prefix (_SplicePostedChunk_), continue
  //                           + B3 reset: flush_backoff_ms/next_drain_at → 0
  //   category "auth"       → keep chunk, stop drain (on401 already ran inside
  //                           _PostMessages; NO backoff, NO timer — reconnect/
  //                           next-output path owns recovery)
  //   category "rate_limit" → keep chunk, stop drain + B3 arm backoff
  //   category "rejected"   → DROP chunk (identity-splice + subtract),
  //                           rate-limited warn (chunk_drop_warn_at_, 30s
  //                           wall-clock), continue
  //   category "transient"  → keep chunk, stop drain + B3 arm backoff
  // B4 (spec §3.2): exactly ONE drain per session may be active at a time —
  // the in-flight guard below serializes flushes during a POST.
  // Retained chunks re-send byte-identical records on the next drain (same
  // localId + content — the server dedups by localId; id/seq/time never
  // regenerate, so a timeout-after-commit resend is idempotent).
  async function _DrainPendingRecords_(local_sid) {
    const st = sessions_.get(local_sid);
    if (!st || st.stopped) return;
    // B4 (spec §3.2): in-flight serialization guard. While one drain's POST is
    // awaited, a re-entrant flush (16ms timer re-fire) must NOT start a second
    // concurrent drain: two drains can POST overlapping queue prefixes, and
    // when the later drain's success splices first, the earlier drain's late
    // success splice(0,n) removes a queue head containing records that were
    // never in ITS POST body — silently deleting never-delivered records with
    // no pending_drop_count accounting (confirmed Interleaving A data loss).
    // With this guard a drain OWNS the queue for its whole lifetime, so the
    // only concurrent queue mutation is the enqueue cap-drop path, which drops
    // oldest from the same head the in-flight chunk occupies. Completion
    // therefore splices by IDENTITY, not position: _SplicePostedChunk_ matches
    // the captured posted records' localIds, so a splice removes ONLY records
    // that were in the completing POST's own body AND are still present —
    // cap-dropped posted records already left through the accounted drop path,
    // and shifted-in newer records stay queued for this drain's continuing
    // loop. The blocked flush is safe — its encode+enqueue step already ran,
    // the in-flight drain's while-loop re-reads the queue after each POST and
    // sends the new records itself; if the drain exits via backoff/auth, the
    // retry timer or the next output-driven flush picks the queue up.
    if (st.drain_in_flight || AuthPaused_()) return;
    // B3 (spec §3.2): backoff-window guard — a 16ms-flush-driven drain attempt
    // during the window is a no-op that just keeps the armed retry timer, so
    // the stopped drain retries via the timer instead of hammering each tick.
    if (Date.now() < st.next_drain_at) {
      _ArmFlushRetry_(st, local_sid);
      return;
    }
    st.drain_in_flight = true;
    try {
      while (st.pending_records.length > 0 && !st.stopped) {
        const chunk_len = _TakePendingChunk_(st);
        // Capture the chunk's records at take time — completion splices match
        // THESE localIds (identity), never a positional count: the cap-drop
        // path may shift the queue head while the POST is in flight.
        const posted = st.pending_records.slice(0, chunk_len);
        const sentToken = st.token;
        const result = await _PostMessages({
          serverUrl: server_url_,
          token: st.token,
          serverSessionId: st.server_session_id,
          messages: posted,
          on401: () => _RefreshTokenAndReconnect(sentToken),
        });
        if (result.ok) {
          _SplicePostedChunk_(st, posted);
          // B3: success clears the backoff — the next failure starts at base.
          st.flush_backoff_ms = 0;
          st.next_drain_at = 0;
          continue;
        }
        switch (result.category) {
          case "rejected": {
            // Deterministic 4xx (400/403/404/413/…): retrying can never succeed —
            // drop the chunk so the rest of the queue can still drain (otherwise
            // it head-of-line blocks forever). raw.log retains all bytes either way.
            const dropped = _SplicePostedChunk_(st, posted);
            if (Date.now() - chunk_drop_warn_at_ >= PENDING_DROP_WARN_INTERVAL_MS) {
              console.warn(`[relay-machine-client] dropped ${dropped.length} rejected record(s) (HTTP ${result.status}) from pending_records for ${local_sid} — deterministic 4xx, not retryable (raw.log retains all bytes)`);
              chunk_drop_warn_at_ = Date.now();
            }
            continue;
          }
          default: {
            // auth / rate_limit / transient → keep chunk at the queue head.
            // B3: rate_limit + transient arm exponential backoff (retry via
            // timer); auth is exempt — on401 already ran inside _PostMessages
            // and the reconnect/next-output path owns recovery (path unchanged).
            if (result.category !== "auth") {
              st.flush_backoff_ms = _NextFlushBackoffMs(st.flush_backoff_ms);
              st.next_drain_at = Date.now() + _NextFlushWaitMs(st.flush_backoff_ms, result.retry_after_ms);
              _ArmFlushRetry_(st, local_sid);
            }
            return;
          }
        }
      }
    } finally {
      // B4: release on ANY exit (loop completion, early return, throw) so a
      // crashed drain can never wedge the queue behind a stuck flag.
      st.drain_in_flight = false;
    }
  }

  // Per-session output flush. Migrated from relay-session-client.mjs _FlushOutput
  // (L255-300) + sent_local_ids_ ring (L129-142). B1 (spec §3.2): parse +
  // encode + encrypt happen exactly ONCE here — the encoded records enter the
  // pending_records queue with fixed id/seq/time/localId, and the failure path
  // NO LONGER re-buffers raw bytes (the old re-buffer + retract loop was the
  // poison-loop root: every retry re-parsed + re-encoded, regenerating every
  // record identity and snowballing the buffer).
  // Cross-flush delta coalescer (spec 2026-11-07 §4.2): one per session, lazy.
  // The window timer calls on_emit -> _EmitEvents_ + a fire-and-forget drain.
  // on_emit runs outside any await; all failures are contained here so the
  // PTY hot path never sees them.
  function _GetOrCreateDeltaCoalescer_(st, local_sid) {
    if (!st.delta_coalescer) {
      st.delta_coalescer = NewRelayDeltaCoalescer({
        window_ms: delta_coalesce_ms_,
        max_bytes: delta_coalesce_max_bytes_,
        on_emit: (events) => {
          try {
            _EmitEvents_(local_sid, events);
          } catch (e) {
            console.warn("[relay-machine-client] coalesced emit failed for", local_sid, ":", e?.message || e);
          }
          _DrainPendingRecords_(local_sid).catch((e) => {
            console.warn("[relay-machine-client] coalesced drain failed for", local_sid, ":", e?.message || e);
          });
        },
      });
    }
    return st.delta_coalescer;
  }

  // Encode + encrypt + enqueue structured events. Synchronous and total — the
  // per-event isolation below drops only the offending event. Caller owns the
  // subsequent drain (the 16ms flush awaits it; the coalescer timer fires-and-
  // forgets). Extracted from _FlushSessionOutput so the cross-flush coalescer
  // can emit a held run without a pending_output buffer.
  function _EmitEvents_(local_sid, events) {
    const st = sessions_.get(local_sid);
    if (!st || st.stopped || !events || events.length === 0) return;
    if (!st.server_session_id || !st.token) return;
    const dek = machine_key_;
    // Encode + encrypt each wire record ONCE into the POST-body envelope
    // { content:<encrypted b64>, localId, type }. The entire wire record IS
    // the encrypted payload: relay-app decrypts and JSON.parses to get the
    // full StructuredWireRecord per spec §4.5
    // (id/session_id/turn/time/seq/type/content/metadata).
    const batch = [];
    // Review YELLOW fix (2026-09-15): encode-drop accounting for the
    // aggregated, 30s wall-clock rate-limited warn after the loop — the
    // exact pending_drop pattern (count + last-warn timestamp), so a
    // sustained unknown-type stream fires one warn per window instead of
    // one per 16ms flush.
    const encode_drop_types_ = [];
    let encode_drop_error_ = "";
    for (const event of events) {
      // Per-event isolation (2026-09-15 气泡化后续修复): a single
      // undecodable event (encoder whitelist miss — the historical gap was
      // tui_dialog, the bubble spec D9 12th type, vs the old 11-type
      // whitelist) must drop ITSELF (counted for the aggregated warn below
      // naming the types), never throw out of this loop. Pre-fix, the
      // throw escaped to the flush timer as an unhandled rejection and the
      // WHOLE batch (already dequeued from pending_output above) was lost —
      // the relay mirror transcript went silent for that session. Retrying
      // a permanently undecodable record would be a poison loop; warn +
      // drop is the terminal state. Pinned by
      // relay-machine-client.encode-isolation.test.mjs.
      let wire_record;
      try {
        wire_record = st.encoder.Encode(event);
      } catch (e) {
        st.encode_drop_count += 1;
        encode_drop_types_.push(JSON.stringify(event?.type));
        encode_drop_error_ = e?.message || e;
        continue;
      }
      // `type` rides along in the plaintext envelope (spec §段3 变更一) so
      // relay-server can persist a queryable type without decrypting every
      // bundle (t-9 exclude_types). The wire record's top-level type exists
      // today for every OSC 9997 event — no CLI upgrade dependency.
      batch.push({
        content: _EncryptWithDataKey(Buffer.from(JSON.stringify(wire_record)), dek),
        localId: wire_record.id,
        type: wire_record.type,
      });
      // ParamChangeDispatcher trigger (spec §4.2.3): when parser produces a
      // param_change StructuredEvent, call _NotifyParamChange to emit
      // session-param-change to relay → relay broadcasts to subscribed apps
      // (the emit-to-relay direction; reverse set-session-param RPC is t-13).
      // Fire-and-forget per spec §6 "param_change emit 超时" row —
      // _NotifyParamChange already swallows socket.emit throws internally,
      // but the call itself is wrapped to defend the PTY hot path against
      // any unexpected throw from the lookup guards. The 20s session-alive
      // heartbeat (already running via _StartSessionAliveTimer) is the兜底
      // rail per spec §3.2 #13.
      if (event.type === "param_change") {
        try {
          _NotifyParamChange(local_sid, event.content?.params);
        } catch (e) {
          console.warn("[relay-machine-client] param_change trigger failed for", local_sid, ":", e?.message || e);
        }
      }
    }
    // Aggregated encode-drop warn (review YELLOW fix): pending_drop's exact
    // pattern — count aggregation + 30s wall-clock rate limit. The first
    // window fires immediately (warn_at starts at 0); sustained unknown-type
    // streams produce one warn per window, each naming that flush's
    // offending type(s) and the window's total. raw.log retains all bytes.
    if (st.encode_drop_count > 0 && Date.now() - st.encode_drop_warn_at >= PENDING_DROP_WARN_INTERVAL_MS) {
      console.warn(
        `[relay-machine-client] structured encode failed: dropped ${st.encode_drop_count} record(s) since last warn for ${local_sid} — latest type(s): ${encode_drop_types_.join(", ")} (${encode_drop_error_}) — raw.log retains all bytes`,
      );
      st.encode_drop_count = 0;
      st.encode_drop_warn_at = Date.now();
    }
    // A chunk with zero OSC 9997 sequences (plain ANSI text, control bytes,
    // pending shard) enqueues nothing — raw.log already has the bytes for
    // local xterm.js render — but the caller's drain still runs so a failed
    // backlog retries even when the new bytes carried no structured events.
    if (batch.length > 0) _EnqueuePendingRecords_(st, batch);
  }

  async function _FlushSessionOutput(local_sid) {
    const st = sessions_.get(local_sid);
    if (!st) return;
    st.flush_timer = null; // timer fired (or explicit best-effort flush call)
    if (!st.server_session_id || !st.token) return;
    if (st.pending_output.length === 0 && st.pending_records.length === 0
        && !st.delta_coalescer?.HasHeld()) return;
    if (st.pending_output.length > 0) {
      const merged = Buffer.concat(st.pending_output_head ? st.pending_output.slice(st.pending_output_head) : st.pending_output);
      st.pending_output_head = 0;
      st.pending_output = [];
      // Byte counter must track the buffer exactly (spec 2026-11-24-unlogged-
      // pending-output-leak §4 方案 5) — a stale counter would silently cap
      // the next session window.
      st.pending_output_bytes = 0;
      // Structured-stream pipeline (spec §4.2.1 + §4.2.4 — "只换内部 converter
      // → encoder"). Replaces the removed heuristic converter with
      // OscStructuredStreamParser (extracts OSC 9997 sequences emitted by sessionDae
      // CLI's StructuredEventEmitter, reassembles sharded messages) +
      // StructuredWireEncoder (encodes each StructuredEvent into a
      // StructuredWireRecord per spec §4.5). Local xterm.js + raw.log still
      // receive the raw bytes via the existing HandlePtyData pipeline; only the
      // relay mirror gets structured wire records.
      //
      // Lazy-init per SessionState (mirrors the old `st.converter` lazy-init
      // pattern): parser holds shard-reassembly state across chunks, encoder
      // holds the per-session seq counter, so both must persist across flushes
      // for the same session.
      if (!st.parser) st.parser = new OscStructuredStreamParser();
      if (!st.encoder) st.encoder = NewStructuredWireEncoder(local_sid);
      // B6 (spec §3.2): coalesce same-flush streaming deltas between the parser
      // and the encode loop — drop empty single-key deltas, merge adjacent
      // same-message_id runs. Pure; param_change and other non-assistant types
      // pass through untouched (the param_change trigger still fires).
      const events = _CoalesceDeltas(st.parser.Parse(merged));
      // Cross-flush coalescing (spec 2026-11-07 §4.2): the trailing open run
      // is held up to delta_coalesce_ms_ so fragments spanning multiple 16ms
      // flushes become one relay record. Everything else is emitted now, in
      // order, before any later event.
      const coalescer = _GetOrCreateDeltaCoalescer_(st, local_sid);
      _EmitEvents_(local_sid, coalescer.Push(events));
    }
    await _DrainPendingRecords_(local_sid);
  }

  // cross-node-access m2-t5a: node-events publish path (POST /v1/node-events).
  // Synchronous, fire-and-forget, NEVER throws — the node-mirror tap (m2-t2/m2-t3)
  // calls this from broadcast hot paths where a throw would break local send
  // (iron law §5.2). Builds an event {type, content, sessionId?, localId?} where
  // content is the E2E-encrypted payload (relay stays blind — it never has the
  // DEK). Micro-batches: push the event onto a queue, flush when (a) ≥50 events
  // queued, or (b) 250ms since the oldest pending event. Bounded queue (1000
  // total). Evict transient state before replay anchors. Only idempotent
  // lifecycle batches get extended retries. Stop() clears the flush timer.
  // Stop-path note: the final flush is fire-and-forget fetch — the process may
  // exit before it lands, which is acceptable (the relay is best-effort, and the
  // relay-server dedups by localId on retry from a future publish).
  const node_events_queue_ = NewNodeEventQueue({
    maxBytes: deps.node_event_queue_bytes,
    batchBytes: deps.node_event_batch_bytes,
    onDrop(event) {
      node_event_publish_policy_.Forget(event);
      LinkMetric(NODE_EVENT_REPLAY_TYPES.has(event.type) ? "publisher.drop_critical" : "publisher.drop_volatile");
    },
  });
  let node_events_flush_timer_ = null;
  let node_events_oldest_enq_ms_ = 0;
  let node_events_retry_ = 0;
  let node_events_sending_ = false;
  let node_events_generation_ = 0;

  // Invalidate the pending HTTP response as well as the encrypted queue.
  // Neither belongs to the next owner after a rebind or conflict rotation.
  function ResetNodePublisher_() {
    clearTimeout(node_events_flush_timer_);
    node_events_flush_timer_ = null;
    node_events_generation_++;
    missing_ = false;
    checking_ = null;
    check_after_ = probe_failures_ = 0;
    node_events_sending_ = false;
    node_events_retry_ = node_events_oldest_enq_ms_ = 0;
    node_events_queue_.clear();
    node_event_publish_policy_.Reset();
  }

  function _PublishNodeEvent(type, sessionId, payload, opts) {
    try {
      if (stopped_ || ((missing_ || AuthPaused_()) && !NODE_EVENT_REPLAY_TYPES.has(type))) return;
      // Guard: silent drop when client isn't configured (no token/url/machine_id).
      // This is the no-Start path — e.g. tests or early-boot publishes from
      // broadcast helpers before the machine client is wired.
      if (!token_ || !server_url_ || !machine_id_) return;
      // Type must be a non-empty string (relay validates 1..64 chars).
      if (typeof type !== "string" || type.length === 0 || type.length > 64) return;
      // Dedupe + gzip policy (spec 2026-11-07 §4.3): an identical payload for
      // the same (type, sessionId) inside the dedupe window is not republished
      // (the observed duplicate pattern is an unchanged ~674KB session-snapshot
      // every ~10 minutes). Large payloads are gzipped before encryption; the
      // consumer auto-detects the gzip magic after decrypt.
      const started = performance.now();
      const payload_json = JSON.stringify(payload ?? {});
      // Spec 2026-11-10 §4 D3: callers may opt out of content-hash dedupe
      // (user-action replies such as `error` must surface on every repeat).
      // Default stays dedupe=true for every existing caller.
      const decision = node_event_publish_policy_.Process(type, sessionId ?? null, payload_json, {
        dedupe: opts?.dedupe !== false,
        defer_large: true,
      });
      if (decision.skip) return;
      const evt = { type };
      if (sessionId) evt.sessionId = sessionId;
      if (opts?.local_id && typeof opts.local_id === "string") {
        evt.localId = opts.local_id;
      }
      if (!evt.localId && NODE_EVENT_REPLAY_TYPES.has(type)) evt.localId = randomUUID();
      node_events_queue_.push(evt, decision);
      LinkMetric("publisher.prepare", performance.now() - started);
      if (missing_ || node_events_sending_ || node_events_retry_ || AuthPaused_()) return;
      if (node_events_oldest_enq_ms_ === 0) {
        node_events_oldest_enq_ms_ = Date.now();
      }
      // Arm the flush timer if not already armed. Single repeating timer —
      // setTimeout (not setInterval) so a slow flush doesn't pile up calls.
      if (!node_events_flush_timer_) {
        node_events_flush_timer_ = setTimeout(_FlushNodeEvents, NODE_EVENT_FLUSH_MS);
        node_events_flush_timer_.unref?.();
      }
      // Threshold flush: if queue length ≥ batch max, flush immediately.
      if (node_events_queue_.length >= NODE_EVENT_BATCH_MAX) {
        if (node_events_flush_timer_) {
          clearTimeout(node_events_flush_timer_);
          node_events_flush_timer_ = null;
        }
        _FlushNodeEvents().catch((e) => {
          net_warn_.Warn_("node_events_threshold_flush", `[relay-machine-client] node-events threshold flush failed: ${FormatNetError_(e)}`);
        });
      }
    } catch (e) {
      // Defensive — should never throw, but the call site is the broadcast
      // hot path; never let a publish failure escape.
      net_warn_.Warn_("publish_node_event", `[relay-machine-client] PublishNodeEvent error: ${FormatNetError_(e)}`);
    }
  }

  // A missing row might be an intentional deletion. Never upsert/rotate in
  // response to a 404. Only a matching authorized GET or explicit login can
  // resume a publisher. The existing watchdog drives the bounded re-checks.
  async function CheckRegistration_() {
    if (checking_) return checking_;
    if (!missing_ || stopped_ || !token_ || Date.now() < Math.max(check_after_, auth_state_.until)) return false;
    const gen = node_events_generation_, token = token_, id = machine_id_;
    const base = server_url_.replace(/^wss:/,"https:").replace(/^ws:/,"http:");
    check_after_ = Date.now() + Math.min(300000,30000 * 2 ** Math.min(4,probe_failures_++)) + Math.random()*3000;
    const check = (async () => {
      try {
        const resp = await fetch(`${base}/v1/machines/${encodeURIComponent(id)}`, {
          headers:{Authorization:`Bearer ${token}`}, signal:AbortSignal.timeout(5000)
        });
        const row = resp.ok ? (await resp.json())?.machine : null;
        if (stopped_ || gen !== node_events_generation_ || token !== token_ || id !== machine_id_ || !missing_) return false;
        if (row?.id !== id || (row.publicKey && row.publicKey !== public_key_b64_)) {
          LinkMetric(resp.status === 401 ? "registration.unauthorized" :
            resp.status === 403 ? "registration.forbidden" : "registration.missing");
          return false;
        }
        missing_ = false;
        registered_ = socket_?.connected === true;
        // A GET can race another removal. Keep the backoff until an event
        // POST actually succeeds, or 404 → 200 → 404 would spin forever.
        LinkMetric("registration.verified");
        if (!socket_?.connected) _ScheduleReconnect();
        else {
          _EmitMachineAlive();
          for (const [sid,st] of sessions_) if (st.server_session_id && !st.stopped) {
            _EmitSessionAlive(sid,st);
            _PublishNodeEvent("session-lifecycle-meta",st.server_session_id,
              {local_sid:sid,server_session_id:st.server_session_id},{local_id:"slm:"+sid,dedupe:false});
          }
          if (!node_events_sending_) void _FlushNodeEvents();
        }
        return true;
      } catch { return false; }
    })();
    checking_ = check;
    try { return await check; } finally { if (checking_===check) checking_=null; }
  }

  async function _FlushNodeEvents() {
    if (node_events_sending_ || missing_) return;
    // Clear the armed timer — single owner (this call) for the queue snapshot.
    if (node_events_flush_timer_) {
      clearTimeout(node_events_flush_timer_);
      node_events_flush_timer_ = null;
    }
    // Clear an elapsed retry even while paused: connect can then drain the
    // queue without bypassing a still-active retry deadline.
    if (AuthPaused_()) return;
    // No token/url/machine_id → silent drop (e.g. Stop ran between arm + fire).
    if (!token_ || !server_url_ || !machine_id_) {
      node_events_queue_.clear();
      node_events_oldest_enq_ms_ = 0;
      return;
    }
    if (node_events_queue_.length === 0) {
      node_events_oldest_enq_ms_ = 0;
      return;
    }
    const batch = node_events_queue_.take();
    // Reset oldest-enq if the queue is fully drained (else keep the oldest age).
    if (node_events_queue_.length === 0) {
      node_events_oldest_enq_ms_ = 0;
    }
    const base_url = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
    const url = `${base_url}/v1/node-events`;
    const key = machine_key_;
    const generation = node_events_generation_;
    const sentToken = token_;
    node_events_sending_ = true;
    let transient = true;
    let wait = NODE_EVENT_FLUSH_MS;
    let retry_after_wait_ms = null;
    try {
      const started = performance.now();
      for (const item of batch) {
        if (!item.decision) continue;
        const decision = item.decision;
        item.event.content = decision.compress === undefined
          ? _EncryptWithDataKey(decision.buffer, key)
          : await SealLargeNodeEvent(decision, key);
        item.decision = null;
        if (generation !== node_events_generation_) return;
      }
      LinkMetric("publisher.seal", performance.now() - started);
      if (sentToken !== token_ || AuthPaused_()) {
        node_events_queue_.restore(batch);
        return;
      }
      const body = JSON.stringify({ machineId: machine_id_, events: batch.map(item => item.event) });
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token_}`,
          "Content-Type": "application/json",
          "X-Relay-Suite": suiteVersion,
        },
        body,
        signal: AbortSignal.timeout(NODE_EVENT_TIMEOUT_MS),
      });
      if (stopped_ || generation !== node_events_generation_) return;
      if (!resp.ok && sentToken !== token_) {
        // Never interpret an old 404 as removal of a newly authorized node.
        node_events_queue_.restore(batch.filter(item => NODE_EVENT_REPLAY_TYPES.has(item.event.type)));
        return;
      }
      if (!resp.ok) {
        if (resp.status === 401) {
          LinkMetric("registration.unauthorized");
          if (link) {
            // Keep only retry-safe lifecycle anchors; never reuse the old
            // credential while verification is outstanding.
            node_events_queue_.restore(batch, true);
            node_events_retry_ = 0;
            void RejectCredential(sentToken);
            return;
          }
          if (!identity_ && token_ === sentToken && Date.now() >= auth_state_.until && !auth_state_.retried) {
            auth_state_.retried = true;
            void _RefreshTokenAndReconnect();
          }
        }
        if (resp.status === 403) LinkMetric("registration.forbidden");
        if (resp.status === 409) LinkMetric("registration.conflict");
        if (resp.status === 404 && !identity_ && process.env.SESSIONDAE_NODE_REGISTRATION_PROBE !== "0") {
          let reason;
          try { reason = (await resp.json()).error; } catch {}
          if (stopped_ || generation !== node_events_generation_ || sentToken !== token_) return;
          if (reason !== "machine_not_found") LinkMetric("registration.unknown_404");
          if (reason === "machine_not_found") {
            missing_ = true;
            registered_ = false;
            node_events_retry_ = 0;
            node_events_queue_.restore(batch, true);
            console.warn("[relay-machine-client] machine_not_found: paused; reconnect or log in again to confirm registration");
            await CheckRegistration_();
            return;
          }
        }
        transient = resp.status === 429 || resp.status >= 500;
        // spec 4.3 #4: a 429/5xx Retry-After sets the next wait (1-10 s).
        if (transient) {
          const header = typeof resp.headers?.get === "function" ? resp.headers.get("retry-after") : null;
          retry_after_wait_ms = _NodeEventRetryAfterMs_(header);
        }
        throw new Error(`node-events POST failed: HTTP ${resp.status}`);
      }
      if (generation !== node_events_generation_) return;
      if (probe_failures_) LinkMetric("registration.recovered");
      check_after_ = probe_failures_ = 0;
      node_events_retry_ = 0;
    } catch (e) {
      if (stopped_ || generation !== node_events_generation_) return;
      // Under sustained pressure shed volatile state, never let new traffic
      // bypass the retry deadline or mutate a batch's idempotency key.
      const attempt = node_events_retry_;
      const retry = attempt === 0 ? batch : batch.filter(item => NODE_EVENT_REPLAY_TYPES.has(item.event.type));
      // spec 4.3 #4: replay events keep retrying past the 5-attempt cap with a
      // capped backoff instead of being dropped; volatile events still drop.
      const over_cap = attempt >= NODE_EVENT_RETRY_MAX_ATTEMPTS;
      const keep_replay = over_cap && retry.some(item => NODE_EVENT_REPLAY_TYPES.has(item.event.type));
      if (transient && retry.length && (!over_cap || keep_replay)) {
        node_events_retry_ += 1;
        node_events_queue_.restore(retry);
        if (!node_events_oldest_enq_ms_) node_events_oldest_enq_ms_ = Date.now();
        const exponential = node_event_retry_delay_ms_ * 2 ** Math.min(attempt, 10)
          + Math.floor(Math.random() * node_event_retry_jitter_ms_);
        if (retry_after_wait_ms !== null) {
          wait = retry_after_wait_ms;
        } else if (over_cap) {
          wait = Math.min(node_event_replay_retry_max_ms_, exponential);
        } else {
          wait = exponential;
        }
      } else {
        node_events_retry_ = 0;
        // issue #90: 同一次故障风暴里 relay 不可达会连续丢批；原有「只打一次」
        // 的 bool gate 在恢复前不会复位，但跨多次 drop/恢复循环仍刷出 104 行；
        // 改为统一墙钟限频聚合（保留原措辞以便 grep）。
        net_warn_.Warn_("node_events_dropped", `[relay-machine-client] node-events dropped ${batch.length} after failure: ${FormatNetError_(e)}`);
      }
    } finally {
      if (generation === node_events_generation_) {
        node_events_sending_ = false;
        if (!stopped_ && !missing_ && !AuthPaused_() && node_events_queue_.length && !node_events_flush_timer_) {
          node_events_flush_timer_ = setTimeout(_FlushNodeEvents, wait);
          node_events_flush_timer_.unref?.();
        }
      }
    }
  }

  function _NotifySessionExit(local_sid) {
    // Full cleanup (t-5, replaces t-2 stub). Spec §"风险#4" + §"POST 失败重缓冲":
    // flush残留 pending_output (PTY exit时可能有未flush字节, exit前 flush掉,
    // 防 remote mirror 丢数据), emit session-end on machine socket (server端
    // socket.leave + session.active=false), clear flush_timer, delete sid_to_local_
    // + sessions_ entries (防 orphan 路由——下行 new-message 用 sid_to_local_.get
    // 反查, 不删则路由到已死 session → write_to_session_ 静默但 map 积压 orphan).
    const st = sessions_.get(local_sid);
    if (!st) return;
    _FlushSessionOutput(local_sid); // fire-and-forget; best-effort flush of pending
    if (socket_?.connected && st.server_session_id) {
      socket_.emit("session-end", { sid: st.server_session_id, time: Date.now() });
    }
    if (st.flush_timer) { clearTimeout(st.flush_timer); st.flush_timer = null; }
    // B3: clear the armed retry timer (the exit flush above may have re-armed
    // it via the backoff guard) so no stray wake-up fires post-delete.
    if (st.flush_retry_timer) { clearTimeout(st.flush_retry_timer); st.flush_retry_timer = null; }
    if (st.server_session_id) sid_to_local_.delete(st.server_session_id);
    sessions_.delete(local_sid);
  }

  function _StopSession(local_sid) {
    // Full cleanup (t-5, replaces t-2 stub). 主动 stop, 不 care 残留(不 flush),
    // 但 clear flush_timer + sent_local_ids (防 Set 积压) + emit session-end +
    // delete sid_to_local_ + sessions_ entries (防 orphan 路由, 同 _NotifySessionExit).
    const st = sessions_.get(local_sid);
    if (!st) return;
    if (st.flush_timer) { clearTimeout(st.flush_timer); st.flush_timer = null; }
    if (st.flush_retry_timer) { clearTimeout(st.flush_retry_timer); st.flush_retry_timer = null; }
    // Cross-flush coalescer: discard the held run + disarm its window timer.
    // Same semantics as the flush_timer above — an explicit stop does not
    // flush residual mirror data (raw.log retains all bytes locally).
    st.delta_coalescer?.Stop();
    st.delta_coalescer = null;
    st.sent_local_ids.clear();
    st.sent_local_ids_ring.length = 0;
    if (socket_?.connected && st.server_session_id) {
      socket_.emit("session-end", { sid: st.server_session_id, time: Date.now() });
    }
    if (st.server_session_id) sid_to_local_.delete(st.server_session_id);
    sessions_.delete(local_sid);
  }

  // Sync local session title to relay-server (PATCH /v1/sessions/:sid {title}).
  // Fire-and-forget from callers — returns a promise that resolves to true/false
  // (never throws). Used by _StartSession initial sync + downstream rename events.
  // Early-returns false when the session is unknown, has no server_session_id
  // yet (pre-Start), or has no cached token.
  async function _SyncSessionTitle(local_sid, title) {
    const st = sessions_.get(local_sid);
    if (!st || !st.server_session_id || !st.token) {
      return false;
    }
    try {
      return await _PatchServerSessionTitle({
        serverUrl: server_url_,
        token: st.token,
        serverSessionId: st.server_session_id,
        title,
      });
    } catch (e) {
      net_warn_.Warn_("sync_session_title", `[relay-machine-client] sync session title failed for ${local_sid}: ${FormatNetError_(e)}`);
      return false;
    }
  }

  function Stop() {
    stopped_ = true;
    planned_departure_socket_ = null;
    refreshEpoch++;
    nextRebindAt = 0;
    refresh_in_progress_ = false;
    link?.stop();
    untrack_?.();
    untrack_ = null;
    _StopAliveTimer();
    _StopSessionAliveTimer();
    if (reconnect_timer_) { clearTimeout(reconnect_timer_); reconnect_timer_ = null; }
    if (no_token_backoff_timer_) { clearTimeout(no_token_backoff_timer_); no_token_backoff_timer_ = null; }
    // cross-node-access m2-t5b: clear the periodic rewrap timer alongside the
    // other long-lived timers.
    if (machines_rewrap_timer_) { clearInterval(machines_rewrap_timer_); machines_rewrap_timer_ = null; }
    // cross-node-access m2-t5a: best-effort cleanup of the node-events queue.
    // Clear the armed flush timer, then fire one fire-and-forget final flush
    // BEFORE socket_?.disconnect() so the POST can race the socket teardown.
    // Stop is synchronous — never await. The relay dedups by localId on a
    // future publish from a relaunch, so a dropped final flush is recoverable.
    try {
      if (node_events_flush_timer_) {
        clearTimeout(node_events_flush_timer_);
        node_events_flush_timer_ = null;
      }
      _FlushNodeEvents().catch(() => {});
      ResetNodePublisher_();
    } catch {}
    try {
      if (socket_?.connected) {
        const state = {
          status: "shutting-down",
          pid: process.pid,
          httpPort: ctx?.config?.port ?? 0,
          startedAt: Date.now(),
          shutdownRequestedAt: Date.now(),
          shutdownSource: "sessionDae-shutdown",
        };
        const enc = _EncryptWithDataKey(Buffer.from(JSON.stringify(state)), machine_key_);
        socket_.emit("machine-update-state", {
          machineId: machine_id_,
          daemonState: enc,
          expectedVersion: daemon_state_version_,
        });
      }
      socket_?.disconnect();
    } catch {}
    socket_?.removeAllListeners?.();
    registered_ = public_key_registered_ = false;
  }

  function _DefaultSocketFactory(token, serverUrl, trace) {
    const { io } = require_("socket.io-client");
    return io(serverUrl, {
      path: SOCKET_PATH,
      transports: ["websocket"],
      reconnection: false,
      autoConnect: !link,
      perMessageDeflate: false, // match happy-cli (avoid RSV1 production issues)
      // Callback form: the capability declaration is read from the bridge at
      // every connection attempt, not once when the socket is created.
      auth: (cb) => cb(BuildMachineHandshakeAuth({
        token,
        machineId: machine_id_,
        suiteVersion,
        linkRole: identity_ ? "portal" : "machine",
        bridge: ctx?.virtual_connection_manager,
        diag: ctx?.link_diag?.Read_?.() ?? null,
        trace: trace?.(),
      })),
    });
  }

  async function _DefaultEnsureToken() {
    try {
      const auth = await import("./relay-device-auth.mjs");
      const base_url = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
      return await auth.EnsureRelayDeviceToken({
        home_dir: ctx?.config?.effective_home,
        server_url: base_url,
      });
    } catch (e) {
      net_warn_.Warn_("ensure_token", `[relay-machine-client] ensure_token error: ${FormatNetError_(e)}`);
      return null;
    }
  }

  // m1t6 portal identity pool (spec §5.2.2): portal-issued identity machines
  // are reclaimable via DELETE /v1/machines/:id on the relay. The relay's
  // device-token auth only allows a machine to delete its own row (relay-side
  // zero change), so this is a thin client method that maps HTTP outcomes to
  // a structured result. Used by the pool's reclaim path. `deps.fetch_impl`
  // is the test injection seam; production uses global fetch.
  async function DeleteMachine(machine_id) {
    if (typeof machine_id !== "string" || machine_id.length === 0) {
      return { ok: false, error: "bad_arg" };
    }
    const token = await ensure_token_();
    if (!token) return { ok: false, error: "no_token" };
    const base = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
    const url = `${base}/v1/machines/${encodeURIComponent(machine_id)}`;
    try {
      const resp = await (deps.fetch_impl ?? fetch)(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (resp.status === 200 || resp.status === 204) return { ok: true };
      if (resp.status === 404) return { ok: false, error: "not_found", status: 404 };
      if (resp.status === 401) return { ok: false, error: "unauthorized", status: 401 };
      return { ok: false, error: "http_" + resp.status, status: resp.status };
    } catch (e) {
      return { ok: false, error: "network", message: String(e?.message || e) };
    }
  }

  // Boot-time reconcile: query server for active sessions belonging to this
  // machine, mark any we're not tracking locally as inactive via session-end.
  //
  // Why: web/server restart orphans PTY processes (reparented to init) —
  // machine_client's sessions_ Map is empty after boot, so the session-alive
  // timer has nothing to send. Without reconcile, server DB keeps active=true
  // until presence/timeout.ts's 10min sweep flips it. App shows "online" for
  // up to 10min after web/server crash/restart, even though the session is
  // unreachable from the web UI. Marking these inactive on boot aligns DB
  // with reality immediately.
  //
  // Idempotent + safe: server's session-end handler (sessionUpdateHandler.ts:280)
  // is idempotent. If we accidentally mark a session that's actually being
  // tracked (race with auto-respawn), the next session-alive heartbeat
  // (SESSION_ALIVE_INTERVAL_MS) flips DB back to active=true via
  // sessionCache flush (sessionCache.ts:209).
  async function _ReconcileStaleActiveSessions() {
    if (stopped_) return;
    if (!socket_?.connected) return;
    if (!server_url_ || !token_ || !machine_id_) return;

    const base_url = server_url_.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
    const url = `${base_url}/v2/sessions/active`;

    try {
      const resp = await fetch(url, {
        method: "GET",
        headers: { "Authorization": `Bearer ${token_}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!resp.ok) {
        const status_line = `[relay-machine-client] reconcile: /v2/sessions/active failed: ${resp.status}`;
        if (IsTransientNetStatus_(resp.status)) net_warn_.Warn_("reconcile_status", status_line);
        else console.warn(status_line);
        return;
      }
      const data = await resp.json();
      const sessions = Array.isArray(data?.sessions) ? data.sessions : [];

      let reconciled = 0;
      let skipped_alive = 0;
      let skipped_unverifiable = 0;
      for (const s of sessions) {
        // Only reconcile sessions for THIS machine (user may have multiple machines)
        if (s.metadata?.machineId !== machine_id_) continue;

        const local_sid = s.metadata?.localSessionId;
        // Can't verify without localSessionId — skip (don't touch what we can't verify)
        if (!local_sid) { skipped_unverifiable++; continue; }
        // Local PTY still alive (auto-respawned on boot) — skip, will get heartbeats
        if (has_session_?.(local_sid)) { skipped_alive++; continue; }

        // Stale: PTY is gone but DB still has active=true. Mark inactive via session-end.
        socket_.emit("session-end", { sid: s.id, time: Date.now() });
        reconciled++;
      }

      if (reconciled > 0 || skipped_alive > 0 || skipped_unverifiable > 0) {
        console.log(
          `[relay-machine-client] reconcile: ${reconciled} stale marked inactive, ` +
          `${skipped_alive} skipped (PTY still alive), ` +
          `${skipped_unverifiable} skipped (no localSessionId) ` +
          `for machine ${machine_id_.slice(0, 8)}`
        );
      }
    } catch (e) {
      net_warn_.Warn_("reconcile", `[relay-machine-client] reconcile stale sessions error: ${FormatNetError_(e)}`);
    }
  }

  return {
    Start,
    Stop,
    // Per-session lifecycle (session multiplex). Replaces NewSessionSyncClient's
    // per-PTY factory (spec §"pty-manager 接口变化"): pty-manager calls
    // RegisterSession(local_sid, {cwd, features}) once per PTY, then drives
    // Start/FeedPtyOutput/NotifyPtyExit/Stop through the returned handle.
    RegisterSession,
    // Race-fix hook: SpawnSessionForRpc awaits this so relay-app's
    // refreshSessions + navigateToSession see the session on the server
    // before navigating. Returns server_session_id or null on timeout.
    WaitForServerSessionId,
    // PTY status change hook: pty-lifecycle.mjs calls this at the
    // ThrottledBroadcastStatus boundary when update.status differs from
    // prior_status. Triggers immediate session-alive emit with the new
    // status field (sub-second latency — the "立即 push" rail; the 20s
    // heartbeat is the fallback rail). Without this, relay-app only sees
    // the coarse 10-min-timeout active/inactive flip.
    NotifyStatusChange: _NotifyStatusChange,
    // ParamChangeDispatcher (spec §4.2.3): emit session-param-change socket
    // event to relay when parser sees a param_change StructuredEvent. Mirror
    // of NotifyStatusChange for the param-broadcast direction. Fire-and-
    // forget; 20s session-alive heartbeat is the兜底 rail (spec §3.2 #13).
    // Call site (parser → NotifyParamChange) is wired in t-12's
    // _FlushSessionOutput rewrite.
    NotifyParamChange: _NotifyParamChange,
    // Test-only hook for direct unit-test invocation of the waiters list.
    _TestNotifyServerSessionReady,
    // Expose machineKey (DEK) + sealed DEK builder for SessionSyncClient.
    // SessionSyncClient uses machineKey to encrypt session metadata/messages
    // (same key as machine-level — simplifies key management; app unseals
    // once and decrypts both machine and session data).
    GetMachineKey: () => machine_key_,
    GetSealedDek: () => _BuildSealedDek(),
    GetMachineId: () => machine_id_,
    SyncSessionTitle: _SyncSessionTitle,
    ReconcileStaleActiveSessions: _ReconcileStaleActiveSessions,
    // cross-node-access m2-t5a: node-events mirror publish — fire-and-forget,
    // whitelist-gated by node-mirror tap.
    PublishNodeEvent: _PublishNodeEvent,
    // Spec 2026-11-24-login-immediate-node-visible §4.3: loopback login-nudge
    // entry — clear the retry ladders and register immediately.
    RetryNow,
    // 2026-12-10 self-heal: periodic health gate (relay-watchdog.mjs). Healthy
    // link → no-op; wedged link → re-arm or restart. Idempotent.
    EnsureConnected,
    RejectCredential,
    // spec 2026-12-09 §4.5: 接管后强制换账号重连（Stop → 复位 → Start）。
    Restart,
    // cross-node-access m2-t5b (addendum #4 ③, spec ⑫): cached relay-device
    // account identity for the m2-t7 ⑫ 403 gate.
    GetDeviceTokenAccount,
    // cross-node-access m2-t5b (spec §⑬, D6 file-map ⑥): user-initiated
    // machine rename via sessionDae rename subcommand (m2-t8).
    RenameMachine,
    // m1t6 portal identity pool (spec §5.2.2): reclaim a portal-issued
    // identity machine via DELETE /v1/machines/:id. Relay device-token auth
    // scopes deletion to the caller's own row.
    DeleteMachine,
    // 2026-10-25 rename fix: current display name for /api/node-list's self
    // entry. File-first — a `sessionDae rename` in another process is newer
    // than this process's boot-time copy — with the in-memory var as the
    // fallback when the persist write failed. null = never renamed (caller
    // falls back to os.hostname()).
    GetMachineDisplayName: () => _LoadMachineDisplayName() ?? machine_display_name_,
    _TestState: () => {
      // Return a redacted snapshot — NOT the live sessions_ Map by reference.
      // Each SessionState carries `token` (Canon Bearer access_token); returning
      // the Map would let any log path leak the token. Snapshot omits token +
      // returns plain objects (callers can't mutate live state). Mutable fields
      // are shallow-copied so the snapshot is a point-in-time view.
      const sessions_redacted = {};
      for (const [sid, st] of sessions_) {
        sessions_redacted[sid] = {
          server_session_id: st.server_session_id,
          cwd: st.cwd,
          stopped: st.stopped,
          pending_output_length: st.pending_output.length - st.pending_output_head,
          pending_output_bytes: st.pending_output_bytes,
          pending_output_drop_count: st.pending_output_drop_count,
          // B1 queue-level introspection (sizes only — record contents carry
          // encrypted payloads, deliberately NOT exposed here):
          pending_records_length: st.pending_records.length,
          pending_records_bytes: st.pending_records_bytes,
          pending_drop_count: st.pending_drop_count,
          // Encode-isolation introspection (aggregated drop count + 30s
          // warn wall-clock — same introspection class as pending_drop):
          encode_drop_count: st.encode_drop_count,
          encode_drop_warn_at: st.encode_drop_warn_at,
          sent_local_ids_size: st.sent_local_ids.size,
          // White-box test inspection (copies, not live refs):
          pending_output: st.pending_output.slice(st.pending_output_head),
          sent_local_ids: new Set(st.sent_local_ids),
          sent_local_ids_ring: [...st.sent_local_ids_ring],
          outbox_seq: st.outbox_seq,
          flush_timer: st.flush_timer,
          // B3 backoff introspection (timer handle + wall-clock fields; no
          // secrets involved):
          flush_retry_timer: st.flush_retry_timer,
          flush_backoff_ms: st.flush_backoff_ms,
          next_drain_at: st.next_drain_at,
          // B4 serialization flag (boolean, copied by value — no secrets).
          drain_in_flight: st.drain_in_flight,
          metadata_version: st.metadata_version,
          // token deliberately omitted (Canon Bearer secret)
        };
      }
      return {
        machineId: machine_id_,
        connected: socket_?.connected ?? false,
        registered: registered_,
        registrationMissing: missing_,
        nodeEventBytes: node_events_queue_.bytes,
        nodeEventCount: node_events_queue_.length,
        publicKeyRegistered: public_key_registered_,
        appContentPublicKeyCount: app_content_public_keys_.size,
        // cross-node-access m2-t5b: white-box test inspection of the
        // machines_public_keys_ recipient set (size only — no secrets).
        machinesPublicKeyCount: machines_public_keys_.size,
        authFailCount: auth_fail_count_,
        // Wall-clock expiry of the current 401 backoff (0 = none). Read-only
        // introspection for behavior tests — not a secret.
        authBackoffUntil: auth_state_.until,
        sessions: sessions_redacted,
        sidToLocal: Object.fromEntries(sid_to_local_),
      };
    },
  };
}
