// web/server/services/node-view-consumer.mjs
//
// cross-node-access m2-t6b (plan §D4 + GREEN §6): machine-A web-server-side
// consumer for cross-node viewing. Opens a second user-scoped socket.io
// connection to the relay (alongside the existing machine-scoped producer
// socket owned by relay-machine-client) to RECEIVE machine B's mirrored
// node-events + /v3 new-message fanout, decrypt them with B's machine DEK
// (unsealed via node-view-decrypt.mjs), fold per session, and re-emit
// standard web-WS messages to browsers viewing /node/<machineId>/.
//
// HARD BOUNDARY (enforced by code review + grep): this file MUST NOT import
// pty-manager / session-store / session-storage / pty-parser / pty-lifecycle.
// It is a read-only consumer of the relay fanout — it does not touch the
// local session stack. The folded snapshot it emits is rebuilt from relay
// data only.
//
// MIRROR-LOOP AVOIDANCE (CRITICAL): web/server/utils/broadcast.mjs
// WsSend/Broadcast/BroadcastSession are wired (m2-t3) with the node-mirror
// tap — A re-mirrors every message its own sessions emit to the relay. If
// this consumer re-emitted B's messages through WsSend/Broadcast, A would
// re-mirror them straight back to the relay, which would fan them out to
// all nodes including A again — infinite mirror loop. This file therefore
// sends to browsers via its own private SendToBrowser_ helper that bypasses
// broadcast.mjs entirely. NEVER import WsSend / Broadcast / BroadcastSession
// in this file.

import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import {
  EnsureDekForMachine_,
  DecryptNodeEventContent_,
  DecryptV3Content_,
  EncryptNodeApiParams_,
  ExtractMachineRows_,
  GetAccessKeyPair_,
} from "./node-view-decrypt.mjs";
import {
  MakeServerHelloMessage,
  MakeSessionListMessage,
  MakeSessionStatusSnapshotMessage,
  MakeUiPrefsSnapshotMessage,
  MakeStructuredEventMessage,
  MakeCliBackendCaps_,
} from "../protocol.mjs";
import { RELAY_DEVICE_SERVER_URL } from "./relay-device-flow.mjs";
import { NODE_EVENT_FOLD_TYPES, NODE_EVENT_REPLAY_TYPES } from "./node-events-schema.mjs";
import { IsListRead, NewListScheduler, ReceiveList } from "./node-read-transfer.mjs";
import { TrackSocket, LinkMetric } from "./link-metrics.mjs";
import { NewLatencyHistogram_ } from "./latency-histogram.mjs";
import { LIVENESS_RECOVERY_MS, NewReadPolicy, ReadBudget, ReadGroup } from "./node-read-policy.mjs";
import { ARCHIVE_READ_LIMIT as ARCHIVE_READ_BATCH } from "./archive-history-reader.mjs";
import { NewMemoryReplayState } from "./node-replay-state.mjs";
import { NewArchiveHistoryReader } from "./archive-history-reader.mjs";
import { NewArchiveHistoryPages, NodeRequiredReply_ } from "./archive-history-page.mjs";
import { FormatNetError_, NewThrottledLog_ } from "../utils/net-error-log.mjs";
import { PickForwardedHeaders } from "./node-api-headers.mjs";

const require_ = createRequire(import.meta.url);

const SOCKET_PATH = "/v1/updates";

// P1 replay pacing. The relay caps `limit` at 500; the live-buffer bound keeps
// memory finite if a replay stalls while a busy machine streams status events
// (overflow aborts the replay and forces an authoritative refresh).
// I7 (§4.3 C5): history RPC budget. Strictly under the browser's 10s reply
// timeout, so a browser retry never races a call of its own that is still
// in flight (see HistoryRequest).
const HISTORY_RPC_TIMEOUT_MS = 8_000;
const REPLAY_PAGE_LIMIT = 500;
const REPLAY_LIVE_BUFFER_MAX = 2048;

// wss:// → https://, ws:// → http://, strip trailing slashes. Mirrors
// node-view-decrypt.mjs NormalizeServerUrl_ (not exported there).
function NormalizeServerUrl_(url) {
  if (typeof url !== "string" || url.length === 0) return url;
  let out = url;
  if (out.startsWith("wss://")) out = "https://" + out.slice("wss://".length);
  else if (out.startsWith("ws://")) out = "http://" + out.slice("ws://".length);
  return out.replace(/\/+$/, "");
}

// Private send helper — bypasses broadcast.mjs entirely to avoid the mirror
// loop (see file header). Never throws.
function SendToBrowser_(ws, msg) {
  try {
    if (ws && ws.readyState === ws.OPEN) {
      ws.send(typeof msg === "string" ? msg : JSON.stringify(msg));
    }
  } catch {}
}

// Throttled "no DEK" warn per machine — once per 60s. Avoids log spam when
// a machine is not yet registered or its envelope cannot be unsealed.
const dek_warn_last_ = new Map();
function ThrottledDekWarn_(machine_id) {
  try {
    const now = Date.now();
    const last = dek_warn_last_.get(machine_id) || 0;
    if (now - last > 60000) {
      dek_warn_last_.set(machine_id, now);
      console.warn(
        `[node-view-consumer] no DEK for machine ${machine_id} (unseal failed or not registered)`,
      );
    }
  } catch {}
}

// Issue #6-3: the viewer handshake tells the relay the suite version and
// role, so disconnects can be attributed by role and version. Every
// user-scoped viewer connection reports `viewer` (portal viewers included);
// the `portal` role belongs to portal-hosted machine connections, not viewers.
// An old relay ignores unknown fields; an invalid version is omitted.
const SUITE_VERSION_RE_ = /^1\.0\.\d{1,5}$/;
export function BuildViewerHandshakeAuth_({ token, suiteVersion, linkRole, trace } = {}) {
  return {
    token,
    clientType: "user-scoped",
    ...(typeof suiteVersion === "string" && SUITE_VERSION_RE_.test(suiteVersion) ? { suiteVersion } : {}),
    linkRole: linkRole === "portal" ? "portal" : "viewer",
    ...(trace ? { linkTrace: trace } : {}),
  };
}

/**
 * PURE function, module-level. Synthesize an error frame for a control-plane
 * RPC ack (spec §5.2 #2 table). Every ack shape has a destination — zero
 * silent. Returns `{type:"error", code, message} | null`. `null` = case ④
 * success (no frame). The routing layer (node-handlers.mjs) sends the frame;
 * this helper only synthesizes it (consumer does not send on the RPC path).
 *
 * Ack shapes (exhaustive):
 *   - `ack.ok===false && (code==="not_available" || !code)` → REMOTE_OP_UNREACHABLE
 *     (missing-code is the old-relay skew window — same destination).
 *   - `ack.ok===false && (code==="timeout" || code==="target_disconnected")` → REMOTE_OP_TIMEOUT
 *   - `ack.ok===false && any other code` (invalid_params/self_call/internal_error/future)
 *     → REMOTE_OP_FAILED (fallthrough; message carries ack.error + ack.code).
 *   - `ack.ok===true` → decrypt `ack.result` with the SAME envelope handling
 *     `NodeApiRequest` uses (`DecryptNodeEventContent_`) — sibling t-control-b
 *     returns the result with that SAME encoding, never a different one:
 *       * decoded `{ok:true}` → null (case ④ success, no frame)
 *       * decoded `{ok:false, error}` (rejection receipt) → REMOTE_OP_FAILED with B-side reason
 *       * decoded `{error:...}` (handler-throw shape) → REMOTE_OP_FAILED with B-side reason
 *       * decode-null / non-object inner / missing result → REMOTE_OP_FAILED
 *   - malformed ack (not object / missing ok field) → REMOTE_OP_FAILED
 *
 * @param {object|null|undefined} ack
 * @param {Buffer|Uint8Array} dek  32-byte machine DEK (only used for `ok:true` decode)
 * @returns {{type:"error", code:string, message:string} | null}
 */
export function MapControlAckError_(ack, dek) {
  try {
    if (!ack || typeof ack !== "object") {
      return {
        type: "error",
        code: "REMOTE_OP_FAILED",
        message: "malformed ack",
      };
    }
    if (ack.ok === false) {
      if (ack.code === "not_available" || !ack.code) {
        return {
          type: "error",
          code: "REMOTE_OP_UNREACHABLE",
          message: ack.error || "remote op unavailable",
        };
      }
      if (ack.code === "timeout" || ack.code === "target_disconnected") {
        return {
          type: "error",
          code: "REMOTE_OP_TIMEOUT",
          message: ack.error || "remote op timed out",
        };
      }
      return {
        type: "error",
        code: "REMOTE_OP_FAILED",
        message: ack.error || `remote op failed: ${ack.code}`,
      };
    }
    if (ack.ok === true) {
      let decoded;
      try {
        decoded = DecryptNodeEventContent_(ack.result, dek);
      } catch (e) {
        return {
          type: "error",
          code: "REMOTE_OP_FAILED",
          message: `decode failed: ${e?.message || e}`,
        };
      }
      if (!decoded || typeof decoded !== "object") {
        return {
          type: "error",
          code: "REMOTE_OP_FAILED",
          message: "decode returned non-object",
        };
      }
      if (decoded.ok === true) return null;
      const reason =
        decoded.error ||
        (decoded.ok === false ? "remote rejected" : "remote handler threw");
      return {
        type: "error",
        code: "REMOTE_OP_FAILED",
        message: reason,
      };
    }
    // ack.ok is neither true nor false — malformed (missing ok field).
    return {
      type: "error",
      code: "REMOTE_OP_FAILED",
      message: "malformed ack: missing ok field",
    };
  } catch (e) {
    return {
      type: "error",
      code: "REMOTE_OP_FAILED",
      message: `map error: ${e?.message || e}`,
    };
  }
}

/**
 * Build a node-view consumer. The consumer opens a user-scoped socket.io
 * connection to the relay, receives node-events + /v3 new-message fanout
 * for all machines, decrypts with each machine's DEK (unsealed once and
 * cached permanently), folds per-machine session state, and re-emits
 * standard web-WS messages to browsers viewing /node/<machineId>/.
 *
 * Deps (all optional, for testability):
 *   - socket_factory(token, server_url): defaults to socket.io-client
 *   - fetch_impl: defaults to global fetch
 *   - ensure_token({home_dir, server_url}): defaults to EnsureRelayDeviceToken
 *   - get_access_keypair({home_dir}): defaults to GetAccessKeyPair_
 *   - server_url: defaults to RELAY_DEVICE_SERVER_URL
 *   - identity: portal form 甲 injection — in-memory portal identity pool.
 *       { token: string,
 *         machine_id: string,
 *         machine_key: Buffer(32),
 *         access_keypair: { publicKey: Buffer(32), secretKey: Buffer(32) } }
 *       When present: ensure_token / get_access_keypair defaults serve the
 *       identity fields directly (zero disk reads under a shared process
 *       home), and the 5 EnsureDekForMachine_ call sites pass explicit_dek
 *       (for the self machine_id) / explicit_keypair (for any machine_id) so
 *       the unseal short-circuits before the disk path. Explicit deps
 *       (deps.ensure_token / deps.get_access_keypair) still win — identity is
 *       only the default when those are absent. When identity is null/absent
 *       the consumer's behavior is byte-identical to 方案1.
 *
 * Returns { Start, Stop, SendInput, NodeApiRequest, RegisterBrowserWs,
 * UnregisterBrowserWs, GetServerSessionId, GetMachineStatus, CountBrowsers,
 * RefreshMachines, PrewarmMachines, _TestState }.
 *   - PrewarmMachines(machine_ids): fire-and-forget, never-throw. Starts the
 *     same connect-gated fold replay + TTL-gated authoritative refresh a
 *     browser attach would, WITHOUT a client, so the first snapshot after a
 *     later attach already carries the session list (2026-11-11-webai-ux-perf
 *     §4.1). Once per machine per consumer lifetime; tombstoned ids skipped.
 *   - CountBrowsers(): number of browsers currently attached across all
 *     machines. Portal consumer pool (MR-2 portal v2) uses this to decide
 *     when a per-user consumer is idle and safe to reap.
 *   - RefreshMachines(): awaitable; forces a /v1/machines roster refresh +
 *     display_name decryption. The portal /api/node-list route awaits this
 *     once before reading GetMachineStatus() so the roster is immediately
 *     readable instead of waiting for the next OnConnect_ cycle.
 * All public methods are never-throw (errors caught + warn/log).
 */
export function NewNodeViewConsumer({ ctx, deps = {} }) {
  const home_dir = ctx?.config?.effective_home;
  const server_url_ = deps.server_url || RELAY_DEVICE_SERVER_URL;
  const base_url_ = NormalizeServerUrl_(server_url_);
  // Portal form 甲: identity is a per-user in-memory identity pool. Null when
  // not configured (default path — disk + relay device token). The five
  // EnsureDekForMachine_ call sites below thread explicit_dek / explicit_keypair
  // from this object; null/absent → those params are undefined → original path.
  const identity = deps.identity || null;
  // Portal identities have their own pool and must never share a device flow.
  const link = identity ? null : ctx?.relay_supervisor?.viewer;
  let credentialHeld = false;
  let startEpoch = 0;

  let socket_ = null;
  let untrack_ = null;
  let token_ = null;
  // attach-overhaul §6.1 A 侧闸值透传(V2 定论):relay 下发的 engine.io open
  // 包携带 maxPayload(socket.io-client 的 engine 以 "handshake" 事件暴露
  // data.maxPayload)。Start() 在 socket 装配后挂监听;Manager 每次
  // reconnection 重建 engine → "connect"(首连)+"reconnect"(重连)双钩
  // 重臂监听,握手后更新。undefined = 未知(头缺省,浏览器走保守默认)。
  let relay_max_payload_ = undefined;
  const clients_ = new Set(); // { ws, machine_id }
  // I6 (2026-12-19 refactor program §4.3 C9): browsers that have not
  // opened a node yet (the node list page holds a plain /ws). They get
  // what SendToBrowsers sends and no node event. The portal attaches them
  // through RegisterRosterBrowserWs once it knows which user's consumer
  // this is; they count towards CountBrowsers so the consumer is not
  // reaped while a node list is open.
  const roster_clients_ = new Set();
  // I6 (§4.3 C2): subscribers told when GetMachineStatus() has changed.
  const roster_listeners_ = new Set();
  let roster_notify_queued_ = false;
  // Bumped by every machine-state event applied; see FoldedEntry_'s
  // state_event_gen.
  let state_event_gen_ = 0;
  // D3 periodic reconcile: per-machine timer handle. Started when the first
  // browser attaches to a machine; cleared when the last browser detaches;
  // cleared for all machines in Stop(). Tick = AuthoritativeRefresh_(mid)
  // (already TTL-gated + in-flight-deduped; failures swallowed). The timer is
  // the last-resort fallback for the "missed one event, stuck forever" case
  // (B restart kills sessions without ended; relay drops packets; A-side WS
  // segment drops). Per spec §4.4.2.
  const reconcile_timers_ = new Map(); // machine_id → NodeJS.Timeout
  let last_node_seq_ = 0; // diagnostics-only global max (P1: guard is per-machine)
  // P1 replay watermark seam. Default is memory-only; portal/standalone wire a
  // disk-backed store (node-replay-state.mjs) so a rebuilt consumer replays
  // only the delta. Get/Set are sync and never throw.
  const replay_state_ = deps.replay_state || NewMemoryReplayState();
  // machine_id → { folded_seq, live_floor, live_max }
  //   folded_seq: highest FOLDED event covered (persisted watermark seed)
  //   live_floor/live_max: per-connection live seq bounds (reset on connect)
  const machine_seq_ = new Map();
  // P1 lazy replay: machine-scoped, attach-triggered, connect-gated.
  let connected_ = false;
  let connect_gen_ = 0;
  let bounded_lookup_ = false;
  // I8 (2026-12-19 refactor program §4.3 C3): the relay answers `node-input`
  // only when it advertised `inputAck`; it is re-advertised on every connect.
  let relay_input_ack_ = false;
  const recovery_timers_ = new Map();
  function ClearRecovery_(mid) {
    clearTimeout(recovery_timers_.get(mid));
    recovery_timers_.delete(mid);
  }
  // I6 (§4.3 C2): the states relay computes for a machine. Anything else on
  // the wire is not a state and is ignored.
  const MACHINE_STATES = new Set(["registering", "connecting", "online", "ready", "offline"]);

  function IsMachineState_(value) {
    return MACHINE_STATES.has(value);
  }

  // A machine-state event's `at` as a millisecond timestamp, or null when it
  // is missing or cannot be read (the relay sends a number; an ISO string is
  // accepted too).
  function MachineStateEventAt_(at) {
    if (typeof at === "number" && Number.isFinite(at)) return at;
    if (typeof at === "string" && at.trim() !== "") {
      const parsed = Date.parse(at);
      if (Number.isFinite(parsed)) return parsed;
    }
    return null;
  }

  // Issue #111: the one ordering rule for the relay's node state, used for a
  // machine-state event and for a roster row's state field alike. Returns
  // true when the observation replaces the one held, and then also records
  // its time.
  //   - Both carry the relay's time: the older one is dropped, whatever
  //     arrives last. Equal times carry no order: the later arrival wins.
  //   - A time on one side only: nothing to compare, the later arrival wins.
  //     A row without a time leaves the time already held in place — it was
  //     read after that observation, so it is not older than it.
  //   - A row is read at one moment and applied at a later one. When its
  //     time cannot order it against an event that landed in between, the
  //     event is the newer one: the row applies only while none has landed
  //     since the request went out (requested_event_gen).
  //   - The time kept is only trusted while it still describes the relay's
  //     clock. It is not when it is far ahead of this machine's clock, nor
  //     when several observations of the node in a row are all older than it
  //     while their own times keep advancing: the relay's clock has gone
  //     backwards. (A relay's old process pushing its last states again
  //     repeats a time or goes back, and does not look like that.) One late
  //     event is dropped; a clock that went back would otherwise hold every
  //     later update back until it passed the time kept.
  const STATE_TIME_AHEAD_MS = 60_000;
  const STATE_TIME_OLDER_IN_A_ROW = 3;
  function StateObservationKept_(folded, state, at, requested_event_gen = null) {
    const at_ms = MachineStateEventAt_(at);
    const kept_at = folded.state_event_at;
    if (at_ms !== null && kept_at !== null && at_ms < kept_at) {
      const advancing = at_ms > (folded.state_time_older_at ?? -Infinity);
      folded.state_time_older = advancing ? (folded.state_time_older ?? 0) + 1 : 1;
      folded.state_time_older_at = advancing ? at_ms : -Infinity;
      const trusted = kept_at <= Date.now() + STATE_TIME_AHEAD_MS && folded.state_time_older < STATE_TIME_OLDER_IN_A_ROW;
      if (trusted) return false;
    }
    if (at_ms === null && requested_event_gen !== null && folded.state_event_gen > requested_event_gen) return false;
    // An observation without a usable time leaves the time already held in
    // place: the next timed one is still measured against it. Any kept
    // observation starts the count of older ones again.
    if (at_ms !== null) folded.state_event_at = at_ms;
    folded.state_time_older = 0;
    folded.state_time_older_at = undefined;
    return true;
  }

  // Record one machine-state event. The other source, a roster row's state
  // field, is applied in LoadRoster_ through the same ordering rule
  // (StateObservationKept_). A connection state also settles `online`,
  // exactly as the relay's presence event does: online and ready are the
  // connected states.
  function ApplyMachineState_(machine_id, state, at) {
    if (typeof machine_id !== "string" || !machine_id || !IsMachineState_(state)) return false;
    // machine-retention §5.2.3: a retired machine's late state must not
    // create a fresh fold.
    if (tombstones_.has(machine_id)) return false;
    const folded = FoldedEntry_(machine_id);
    // Events can arrive out of order — during a relay release the old
    // process's last push may land after the new process's first. Without a
    // usable timestamp on either side the later arrival wins.
    if (!StateObservationKept_(folded, state, at)) return false;
    const event_at = folded.state_event_at;
    const online = state === "online" || state === "ready";
    const was_online = folded.online;
    const changed = folded.state !== state || was_online !== online;
    folded.state = state;
    folded.state_at = event_at ?? Date.now();
    folded.state_event_gen = ++state_event_gen_;
    folded.online = online;
    folded.online_at = Date.now();
    // A round trip to a node that is not connected describes nothing.
    if (!online) folded.rtt_ms = null;
    if (changed) ScheduleRosterChange_();
    SendLinkState_(machine_id);
    // The relay says the machine is connected: give the read policy the same
    // nudge a presence event gives it, so a node that is back is confirmed.
    if (online && read_policy_.offline(machine_id) && [...clients_].some(c => c.machine_id === machine_id)) {
      if (!was_online) read_policy_.wake(machine_id);
      void NodeApiRequest(machine_id, { method: "GET", path: "/api/health", recovery: true, read_kind: "recovery" });
    }
    return changed;
  }

  // Tell the roster subscribers that GetMachineStatus() has changed. One
  // notification per tick however many things changed in it.
  function ScheduleRosterChange_() {
    if (roster_notify_queued_ || roster_listeners_.size === 0) return;
    roster_notify_queued_ = true;
    const timer = setImmediate(() => {
      roster_notify_queued_ = false;
      for (const listener of [...roster_listeners_]) {
        try {
          listener();
        } catch (e) {
          console.warn("[node-view-consumer] OnRosterChange listener error:", e?.message || e);
        }
      }
    });
    timer.unref?.();
  }

  function OnRosterChange(listener) {
    if (typeof listener !== "function") return () => {};
    roster_listeners_.add(listener);
    return () => { roster_listeners_.delete(listener); };
  }

  // Send one complete frame to every browser of this consumer: those viewing
  // a node and those only attached for the roster. Never throws.
  function SendToBrowsers(msg) {
    for (const c of clients_) SendToBrowser_(c.ws, msg);
    for (const ws of roster_clients_) SendToBrowser_(ws, msg);
  }

  function RegisterRosterBrowserWs(ws) {
    if (!ws || ws.readyState === 3) return;
    try {
      roster_clients_.add(ws);
      ws.on?.("close", () => roster_clients_.delete(ws));
    } catch (e) {
      console.warn("[node-view-consumer] RegisterRosterBrowserWs error:", e?.message || e);
    }
  }

  // I6 (§4.3 C4): the relay asks its clients to come back delay_ms after a
  // release. Anything outside 0..60000 ms is not a request we can act on,
  // and the link is treated as if the relay had simply gone away.
  const RELAY_HANDOFF_DELAY_MAX_MS = 60_000;
  // The reconnect wait socket.io would use on its own (its base delay), for
  // a link that has no supervisor lane to do the backing off.
  const ORDINARY_RECONNECT_MS = 1_000;
  let handoff_timer_ = null;
  let handoff_pending_ = false;
  let release_switch_ = false;

  function ReconnectAfter_(delay_ms, keep_serving = false) {
    if (handoff_timer_) clearTimeout(handoff_timer_);
    handoff_pending_ = true;
    const owner = socket_;
    release_switch_ = keep_serving;
    // In portal mode the old Manager would otherwise auto-dial the detached
    // generation (and its packet buffer) if the old slot closes first.
    owner?.io?.reconnection?.(false);
    if (!keep_serving) {
      try { owner?.disconnect(); } catch {}
    }
    // Keep the old link serving until the negotiated C4 deadline. If it is
    // actually lost before then, disconnect still informs the browser,
    // but cannot start a second retry.
    link?.clear();
    handoff_timer_ = setTimeout(() => {
      handoff_timer_ = null;
      if (stopped_ || credentialHeld || socket_ !== owner) {
        handoff_pending_ = release_switch_ = false;
        return;
      }
      link?.plannedDeparture?.();
      try { owner?.disconnect(); } catch {}
      handoff_pending_ = false;
      AttachViewer_();
    }, delay_ms);
    handoff_timer_.unref?.();
  }

  function OnRelayHandoff_(payload) {
    const delay_ms = payload?.delay_ms;
    const valid = typeof delay_ms === "number" && Number.isFinite(delay_ms) &&
      delay_ms >= 0 && delay_ms <= RELAY_HANDOFF_DELAY_MAX_MS;
    if (valid) {
      ReconnectAfter_(delay_ms, true);
      return;
    }
    if (link) {
      // With a supervisor lane the disconnect itself schedules the usual
      // backed-off reconnect.
      try { socket_?.disconnect(); } catch {}
    } else {
      ReconnectAfter_(ORDINARY_RECONNECT_MS);
    }
  }

  // I9 (§4.3 C8): the three segments of a browser's link to a node. The
  // first is up by construction — the frame itself travels on it. The second
  // is this consumer's relay connection. The third follows the node state the
  // relay computes (contract C2), which keeps a node inside a 60 s grace
  // window after a relay restart or a dropped connection: only an `offline`
  // from the relay, or a failed read against a node the relay calls
  // connected, makes it down.
  function RelayNodeState_(machine_id) {
    const state = folded_.get(machine_id)?.state;
    if (state === "offline") return { state: "down", reason: "node_offline" };
    if (state === "connecting" || state === "registering") return { state: "connecting", reason: "grace" };
    if (read_policy_.offline(machine_id)) return { state: "down", reason: "node_unreachable" };
    // A relay that computes no node states (before I3): its presence event
    // is what says whether the node is connected.
    if (state == null && folded_.get(machine_id)?.online === false) {
      return { state: "down", reason: "node_offline" };
    }
    return { state: "up", reason: null };
  }

  function LinkStateOf_(machine_id) {
    const relay_node = RelayNodeState_(machine_id);
    return {
      type: "link-state",
      machine_id,
      browser_webai: { state: "up" },
      webai_relay: connected_ && socket_?.connected !== false
        ? { state: "up", reason: null }
        : release_switch_ ? { state: "connecting", reason: "relay_handoff" }
          : { state: "down", reason: "relay_disconnected" },
      relay_node: { ...relay_node, rtt_ms: folded_.get(machine_id)?.rtt_ms ?? null },
    };
  }

  function SendLinkState_(machine_id) {
    try { EmitToBrowsers_(machine_id, LinkStateOf_(machine_id), null); } catch {}
  }

  function SendLinkStates_() {
    const viewed = new Set([...clients_].map((c) => c.machine_id));
    for (const mid of viewed) SendLinkState_(mid);
  }

  // A node somebody is looking at is read once per interval and the round
  // trip is kept. Nothing is persisted. The interval is injectable for tests.
  const LINK_PROBE_INTERVAL_MS = Number.isFinite(deps.link_probe_interval_ms) && deps.link_probe_interval_ms > 0
    ? deps.link_probe_interval_ms
    : 10_000;
  const link_probe_timers_ = new Map();

  // Issue #112: three things can each end while a probe is in flight — the
  // relay connection (connect_gen_), the viewing of the node (its view
  // generation: bumped when the node loses its last viewer or is retired)
  // and the node's own state. A probe is sent only while all three hold,
  // and its answer is recorded only if they still hold.
  const view_gens_ = new Map(); // machine_id → generation of the current viewing
  function BumpViewGen_(machine_id) {
    view_gens_.set(machine_id, (view_gens_.get(machine_id) ?? 0) + 1);
  }
  function HasViewer_(machine_id) {
    for (const c of clients_) if (c.machine_id === machine_id) return true;
    return false;
  }
  // Whether the relay's state of the node is one a round trip can be
  // recorded for. A node the relay calls offline, connecting or registering
  // has no connection to measure; no state at all (a relay before I6) is not
  // a reason to skip.
  function NodeMeasurable_(machine_id) {
    if (tombstones_.has(machine_id)) return false;
    const state = folded_.get(machine_id)?.state;
    return state == null || state === "online" || state === "ready";
  }
  // A probe may be sent while the node is viewed and the relay is not
  // calling it offline. Inside the relay's grace window (connecting) it is
  // still sent: its outcome is what tells the read policy that the node does
  // not answer (issue #115), which no relay state says on its own.
  function ProbeSendable_(machine_id, connect_gen, view_gen) {
    return !stopped_ && connected_ && connect_gen === connect_gen_ && !tombstones_.has(machine_id) &&
      (view_gens_.get(machine_id) ?? 0) === view_gen && HasViewer_(machine_id) &&
      folded_.get(machine_id)?.state !== "offline";
  }
  // ...and its answer is a measurement only while the node is connected.
  function ProbeRecordable_(machine_id, connect_gen, view_gen) {
    return ProbeSendable_(machine_id, connect_gen, view_gen) && NodeMeasurable_(machine_id);
  }

  async function ProbeLink_(machine_id) {
    const connect_gen = connect_gen_;
    const view_gen = view_gens_.get(machine_id) ?? 0;
    if (!ProbeSendable_(machine_id, connect_gen, view_gen)) return;
    const started = performance.now();
    let ok = false;
    try {
      // A read that reached the node answers with its HTTP result, the shape
      // every caller of NodeApiRequest checks.
      const result = await NodeApiRequest(machine_id, { method: "GET", path: "/api/health", read_kind: "health" });
      ok = result?.ok === true && typeof result.result?.status === "number";
    } catch {
      ok = false;
    }
    if (ProbeRecordable_(machine_id, connect_gen, view_gen)) {
      const folded = folded_.get(machine_id);
      const rtt_ms = ok ? Math.round(performance.now() - started) : null;
      if (folded && folded.rtt_ms !== rtt_ms) {
        folded.rtt_ms = rtt_ms;
        // The frame that reported the segment change went out before this
        // measurement; the browsers get the number in its own frame.
        SendLinkState_(machine_id);
      }
      return;
    }
    // The node, the link or the viewing changed while the read was out: its
    // answer describes none of them as they are now. A newer viewing's own
    // measurement stands.
    const folded = folded_.get(machine_id);
    if (folded?.rtt_ms != null && !NodeMeasurable_(machine_id)) {
      folded.rtt_ms = null;
      SendLinkState_(machine_id);
    }
  }

  function EnsureLinkProbe_(machine_id) {
    if (link_probe_timers_.has(machine_id)) return;
    const timer = setInterval(() => { void ProbeLink_(machine_id); }, LINK_PROBE_INTERVAL_MS);
    timer.unref?.();
    link_probe_timers_.set(machine_id, timer);
    void ProbeLink_(machine_id);
  }

  function StopLinkProbe_(machine_id) {
    const timer = link_probe_timers_.get(machine_id);
    if (!timer) return;
    clearInterval(timer);
    link_probe_timers_.delete(machine_id);
    // The measurement belongs to the viewing: nobody looks at the node, so
    // nothing refreshes the number and it must not be reported as current.
    const folded = folded_.get(machine_id);
    if (folded?.rtt_ms != null) folded.rtt_ms = null;
  }

  function ScheduleProbe_(mid, attempt = 0) {
    if (recovery_timers_.has(mid) || !read_policy_.offline(mid) || !connected_ ||
        ![...clients_].some(c => c.machine_id === mid)) return;
    const gen = connect_gen_;
    const timer = setTimeout(async () => {
      recovery_timers_.delete(mid);
      if (gen !== connect_gen_ || stopped_ || !read_policy_.offline(mid)) return;
      await NodeApiRequest(mid, {method:"GET",path:"/api/health",recovery:true,read_kind:"recovery"});
      if (gen === connect_gen_) ScheduleProbe_(mid, attempt+1);
    }, [2000,5000,10000,30000][Math.min(attempt,3)] + Math.random()*250);
    timer.unref?.();
    recovery_timers_.set(mid,timer);
  }
  // Issue #115: the read the read policy decides recovery by.
  function LivenessRead_(mid, valid, deadline, mark_sent) {
    const socket = socket_;
    const current = () => !stopped_ && !tombstones_.has(mid) && socket && socket_ === socket && socket.connected !== false;
    return DispatchApi_(mid, "GET", "/api/health", null, () => current() && valid(), deadline, "recovery", null, mark_sent);
  }
  // Against a relay without bounded lookup the short budgets do not apply
  // (the rollback path in NodeApiRequest keeps the original 30 s): the
  // recovery read then keeps them too.
  function RecoveryMs_() { return bounded_lookup_ ? LIVENESS_RECOVERY_MS : 30000; }
  // Issue #116: the cause of an offline transition, folded to the three names
  // the metrics and the diagnostics route use. "draining" and "probe_failed"
  // are not what a healthy node looks like, so they count as "other".
  function FoldCause_(cause) {
    return cause === "not_available" || cause === "health_timeout" ? cause : "other";
  }
  // machine_id → { not_available, health_timeout, other }, cumulative for the
  // life of this consumer (never reset on recovery).
  const offline_causes_ = new Map();
  const lists_ = NewListScheduler();
  // Issue #116-4: per read group, the distribution of the node's own target
  // time (`read.<group>.target`), exposed by GetLinkDiagnostics.
  const read_target_hists_ = {
    health: NewLatencyHistogram_(),
    agents: NewLatencyHistogram_(),
    models: NewLatencyHistogram_(),
    other: NewLatencyHistogram_(),
  };
  const read_policy_ = NewReadPolicy({liveness: LivenessRead_, recovery_ms: RecoveryMs_, onChange: (mid, offline, cause) => {
    const kind = FoldCause_(cause);
    if (offline) {
      const counts = offline_causes_.get(mid) ?? { not_available: 0, health_timeout: 0, other: 0 };
      counts[kind]++;
      offline_causes_.set(mid, counts);
      ScheduleProbe_(mid);
      LinkMetric("rpc.offline");
      LinkMetric(`rpc.offline.${kind}`);
    } else {
      ClearRecovery_(mid);
      LinkMetric("rpc.recovered");
    }
    EmitToBrowsers_(mid, {type:"node-link-state", offline}, null);
    SendLinkState_(mid);
    if (!offline && [...clients_].some(c=>c.machine_id === mid)) {
      InvalidateSessionListCache_(mid);
      AuthoritativeRefresh_(mid).catch(() => {});
      FollowUpProviderList_(mid);
      FollowUpUiPrefs_(mid).catch(() => {});
    }
  }});
  function Blocked_(mid) {
    return !!(stopped_ || !socket_ || tombstones_.has(mid) || socket_?.connected === false || read_policy_.offline(mid));
  }
  const replay_inflight_ = new Map(); // machine_id → Promise
  const replay_buffers_ = new Map(); // machine_id → buffered live records
  const replay_pending_ = new Set(); // attach-before-connect machines
  const replay_abort_ = new Set(); // overflow/abort request per machine
  const replay_needs_refresh_ = new Set(); // force authoritative refresh after abort
  const replay_buffer_max_ = deps.replay_buffer_max ?? REPLAY_LIVE_BUFFER_MAX;
  // Prewarm bookkeeping (2026-11-11-webai-ux-perf §4.1): machines warmed ahead
  // of a browser attach by the portal roster sweep. At most once per machine
  // per consumer lifetime — marked BEFORE the async work so a failed or
  // not-yet-connected warm is never retried in a loop (a later real attach
  // replays normally from the watermark).
  const prewarmed_ = new Set();
  // machine_id → t0 for prewarms issued BEFORE the relay connection was up.
  // EnsureMachineReplay_ resolves immediately in that case (the request parks
  // in replay_pending_), so the completion log must come from OnConnect_ when
  // the parked replay actually runs — logging at issue time would report
  // applied=0 ms=0 for work that has not happened yet.
  const prewarm_pending_log_ms_ = new Map();
  const local_to_server_sid_ = new Map();
  const server_sid_to_local_ = new Map();
  const folded_ = new Map(); // machine_id → FoldedEntry
  // machine-retention §5.2.3: machine_ids retired via a relay `delete-machine`
  // update (or roster reconciliation). Every fold / per-machine cache write
  // path checks this set first, so late events, in-flight refreshes, replays
  // and consumer reconnects cannot resurrect a deleted machine. Cleared when
  // the id reappears in a VALID roster snapshot (re-registration). Process-
  // local: a rebuilt consumer starts with an empty fold, so no inheritance.
  const tombstones_ = new Set();
  let stopped_ = false;

  // 2026-11-10 webai live-loss observability: new-message frames used to be
  // dropped fully silently when the sid→local map was missing, the machine DEK
  // was unavailable, or the /v3 record failed to decrypt — the portal showed no
  // live content and the log said nothing. Count every drop (exposed via
  // _TestState) and warn once per minute per kind (wall-clock throttle — never
  // a status flag).
  const drop_counts_ = {
    new_message_no_mapping: 0,
    new_message_no_dek: 0,
    new_message_decrypt_fail: 0,
    new_message_malformed: 0,
  };
  const drop_warn_last_ = new Map(); // kind → wall-clock ms
  // issue #90: relay 链路的瞬时网络失败（replay/roster refresh/handshake/
  // disconnect 等）在断连重连期间反复打印，按 key 墙钟限频聚合。
  const net_warn_ = NewThrottledLog_();

  // 2026-11-10 webai live-loss fix (see MaybeBootstrapMachineMapping_): the
  // per-machine sid-map fallback's retry gate + in-flight bookkeeping. Declared
  // here so early paths (RemoveMachine_ / Stop) never hit a TDZ reference.
  const BOOTSTRAP_RETRY_MS = 5 * 60 * 1000;
  const bootstrap_retry_ms_ = deps.bootstrap_retry_ms ?? BOOTSTRAP_RETRY_MS;
  const bootstrap_last_attempt_ms_ = new Map(); // machine_id → wall-clock ms
  const bootstrap_inflight_ = new Set(); // machine_id

  const fetch_impl = deps.fetch_impl || fetch;
  // Spec 2026-11-24-login-immediate-node-visible §4.4/§4.5:
  //   - ensure_started_inflight_ serializes EnsureStarted (the login-nudge
  //     entry point) so a pair of nudges cannot build two sockets.
  //   - unknown_machine_refresh_at_ms_ wall-clock throttles the roster refresh
  //     an unknown-machine event schedules (a relay broadcast can emit several
  //     frames for one machine). Wall clock, never status-derived.
  //     deps seam exists so a test can compress the 2s window instead of sleeping.
  const UNKNOWN_MACHINE_REFRESH_MIN_INTERVAL_MS =
    deps.unknown_machine_refresh_min_interval_ms ?? 2000;
  let ensure_started_inflight_ = null;
  let unknown_machine_refresh_at_ms_ = 0;
  // Default chain: explicit dep → identity → disk. Identity is only consulted
  // when no explicit dep is provided (test overrides keep working).
  const get_access_keypair =
    deps.get_access_keypair ||
    (identity
      ? () => identity.access_keypair
      : ({ home_dir }) => GetAccessKeyPair_({ home_dir }));
  const ensure_token =
    deps.ensure_token ||
    (identity
      ? async () => identity.token
      : (async ({ home_dir, server_url }) => {
          const auth = await import("./relay-device-auth.mjs");
          return auth.EnsureRelayDeviceToken({ home_dir, server_url });
        }));

  // Helper: build the explicit_dek / explicit_keypair seam args for a given
  // machine_id. Returns an object spread into each EnsureDekForMachine_ call.
  //   - explicit_keypair: identity.access_keypair whenever identity is set
  //     (any machine_id — unseal with the portal's in-memory secretKey)
  //   - explicit_dek: identity.machine_key ONLY when machine_id is the portal
  //     self machine (short-circuits before the relay /v1/machines fetch)
  // When identity is null both fields are undefined → original byte path.
  function IdentitySeamArgs_(machine_id) {
    if (!identity) return {};
    return {
      explicit_keypair: identity.access_keypair,
      explicit_dek:
        machine_id === identity.machine_id ? identity.machine_key : undefined,
    };
  }

  function DefaultSocketFactory_(token, server_url, trace) {
    const { io } = require_("socket.io-client");
    return io(server_url, {
      path: SOCKET_PATH,
      transports: ["websocket"],
      forceNew: true,
      reconnection: !link,
      autoConnect: !link,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      auth: (cb) => cb(BuildViewerHandshakeAuth_({
        token,
        suiteVersion: ctx?.config?.server_version,
        linkRole: "viewer",
        trace: trace?.(),
      })),
    });
  }

  function FoldedEntry_(machine_id) {
    let entry = folded_.get(machine_id);
    if (!entry) {
      entry = {
        sessions: new Map(),
        statuses: new Map(),
        ui_prefs: null,
        display_name: null,
        online: null,
        // Wall-clock (Date.now()) of the last LIVE machine-presence event
        // applied on the CURRENT relay link. 0 = no live signal yet since the
        // link (re)connected — the roster refresh is then the authority and
        // re-derives online/offline from the DB rows. Without this, a stale
        // "offline" survives forever when the consumer's relay socket dropped
        // across the machine's reconnect (the online transition event was
        // never delivered, and the roster fill only ever wrote when null).
        online_at: 0,
        // I6 (§4.3 C2): the relay's readiness state — "registering",
        // "connecting", "online", "ready" or "offline"; null until the
        // relay gives one (an old relay never does).
        state: null,
        state_at: 0,
        // Sequence number of the last machine-state EVENT applied to this
        // machine. A roster row requested before that event must not
        // replace it: the row can be older than a live event that landed
        // while the roster request was in flight.
        state_event_gen: 0,
        // The relay's own timestamp of the last machine-state event kept
        // for this machine (null when the event carried none). Events are
        // only compared through it: the relay's clock, never ours.
        state_event_at: null,
        // I9 (§5 I9 item 3): round trip of the last probe to this node
        // (webai → relay → node → webai), or null when it failed.
        rtt_ms: null,
        last_seen: 0,
        // MR-2 portal v2: per-machine DEK-pending flag. Set to true whenever
        // EnsureDekForMachine_ returns null for this machine (envelope unseal
        // failed / rekey in flight); flipped back to false on the next event
        // once the DEK unseal succeeds. Surfaces "等待解密(约 5 分钟)" on
        // the snapshot's server-hello (see SendSnapshot_).
        dek_pending: false,
        // Roster visibility gate (2026-11-10 phantom-node fix): whether the
        // relay roster row carries a machine DEK envelope at all. Tri-state —
        // null = not learned yet (ephemeral-only entry), true/false = learned
        // from the last GET /v1/machines refresh. Distinct from dek_pending:
        // dek_pending also covers envelopes that exist but cannot be unsealed
        // YET (rewrap in flight, transient). A row with has_dek === false can
        // never be decrypted by ANY viewer — the portal viewer identity
        // registers a metadata-only row by design (portal-login.mjs omits
        // dataEncryptionKey) — so GetMachineStatus hides it from node rosters
        // instead of surfacing a permanently unnamed, permanently
        // "waiting for DEK" phantom node. A later DEK is picked up by the
        // next roster refresh (self-heal, no restart).
        has_dek: null,
        // P3 boot-data family (issue #37): the TARGET node's suite version as
        // advertised in its roster metadata (serverVersion). null = not
        // advertised — either no roster refresh has decrypted this machine's
        // metadata yet, or the node predates the version channel. Those two
        // are disambiguated by metadata_seen (the node_legacy tri-state gate
        // input), never by this field alone.
        server_version: null,
        // P3: true once a roster refresh DECRYPTED this machine's metadata.
        // Input to the node_legacy tri-state gate: distinguishes "legacy node
        // (readable metadata, no serverVersion)" from "haven't seen the
        // roster yet" — the cold-start transient (consumer idle-reaped →
        // rebuilt → fold empty until replay finishes) must not flash a false
        // legacy banner.
        metadata_seen: false,
        // I7 (2026-12-19 refactor program §4.3 C5): capability flags the node
        // advertises in its roster metadata (`caps`). null = the node declared
        // none (every node before history_rpc existed) — the legacy path.
        caps: null,
        // issue #41 (session-list authority): per-session arrival wall-clock
        // (Date.now() ms) — when a session entered the fold (a
        // session-created/-updated event, or an authoritative merge).
        // Authoritative-merge discriminator: a fold-only session whose
        // arrival is NEWER than last_authoritative_at is live-created (the
        // node's answer predates it) → kept; an older one → the node no
        // longer lists it → dropped.
        session_arrivals: new Map(),
        // issue #41: wall-clock (ms) of the last SUCCESSFUL authoritative
        // session-list refresh for this machine. 0 = never refreshed — the
        // fold is pure event state.
        last_authoritative_at: 0,
      };
      folded_.set(machine_id, entry);
    }
    return entry;
  }

  // P1: per-machine seq bookkeeping. folded_seq is seeded from the persisted
// watermark on first touch; live_floor/live_max are per-connection and reset
// by OnConnect_ (added with the lazy-replay task).
function MachineSeq_(machine_id) {
  let st = machine_seq_.get(machine_id);
  if (!st) {
    st = {
      folded_seq: replay_state_.Get(machine_id) || 0,
      live_floor: null,
      live_max: 0,
    };
    machine_seq_.set(machine_id, st);
  }
  return st;
}

// Advance the per-machine folded watermark AFTER a fold was applied. Monotone
// by construction (the consumer also skips seq <= folded_seq before applying).
function AdvanceFoldedSeq_(machine_id, seq) {
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return;
  const st = MachineSeq_(machine_id);
  if (seq <= st.folded_seq) return;
  st.folded_seq = seq;
  replay_state_.Set(machine_id, seq);
  if (seq > last_node_seq_) last_node_seq_ = seq;
}

// Merge statuses fold into sessions map values for snapshot emission.
  // Returns a fresh array — does not mutate the folded sessions map.
  function PreserveGoal_(row, ...sources) {
    for (const source of sources) {
      if (source?.goal_seq > (row.goal_seq ?? 0)) {
        row.goal_seq = source.goal_seq;
        row.goal = source.goal;
      }
    }
    return row;
  }

  function SnapshotSessions_(machine_id) {
    const folded = folded_.get(machine_id);
    if (!folded) return [];
    return [...folded.sessions.values()].map((s) => {
      const st = folded.statuses.get(s.id);
      const row = st && st.status != null ? { ...s, status: st.status } : { ...s };
      return PreserveGoal_(row, st);
    });
  }

  // Emit msg to all browsers viewing machine_id, filtered by per-session
  // interest (_interest_sessions == null → deliver all; Set → only those
  // interested). session_id null = broadcast to all interested clients.
  function EmitToBrowsers_(machine_id, msg, session_id) {
    for (const c of clients_) {
      if (c.machine_id !== machine_id) continue;
      const interest = c.ws?._interest_sessions;
      if (
        session_id &&
        interest != null &&
        typeof interest.has === "function" &&
        !interest.has(session_id)
      ) {
        continue;
      }
      SendToBrowser_(c.ws, msg);
    }
  }

  // Never-throw diagnostic for a dropped new-message. The per-kind 60s throttle
  // keeps a busy broken machine from flooding the log while still proving the
  // drop exists; the counters carry the exact totals.
  function DropWarn_(kind, detail) {
    try {
      const now = Date.now();
      const last = drop_warn_last_.get(kind) || 0;
      if (now - last < 60000) return;
      drop_warn_last_.set(kind, now);
      console.warn(
        `[node-view-consumer] new-message dropped: ${kind} (${detail}) ` +
        `[cumulative no_mapping=${drop_counts_.new_message_no_mapping} ` +
        `no_dek=${drop_counts_.new_message_no_dek} ` +
        `decrypt_fail=${drop_counts_.new_message_decrypt_fail} ` +
        `malformed=${drop_counts_.new_message_malformed}]`,
      );
    } catch {}
  }

  // P3 boot-data family (issue #37): per-machine provider-list synthesis
  // cache + TTL. Boot-time semantics per user ruling (design §11: boot once,
  // no refresh rail) — a long-lived WS keeps the catalog from connect time;
  // reconnect / re-entry self-heals. Roster-sized map, never evicted.
  const PROVIDER_LIST_TTL_MS = 60_000;
  const provider_list_cache_ = new Map(); // machine_id → { at, providers }
  const provider_list_inflight_ = new Map(); // machine_id → Promise<providers|null>

  // P3 (issue #37) node_legacy tri-state gate — NOT a naive boolean on
  // "serverVersion absent". true only when ALL three hold:
  //   ① not in a dek_pending window — metadata that cannot be decrypted at
  //     all shows ONLY the dek banner (the two banners are mutually
  //     exclusive; stacking them would show two contradictory strips on
  //     every new-identity join)
  //   ② this machine's roster metadata has been seen AND decrypted
  //     (metadata_seen) — excludes the cold-start transient where a reaped
  //     consumer is rebuilt and the fold is empty until replay finishes
  //   ③ the decrypted metadata advertised no serverVersion (node code
  //     predates the version channel)
  function NodeLegacy_(folded) {
    if (!folded) return false;
    if (folded.dek_pending === true) return false;
    if (folded.metadata_seen !== true) return false;
    return !folded.server_version;
  }

  // P3 (issue #37): fetch the TARGET node's provider catalog via the node-api
  // proxy, cached per machine (60s TTL) with in-flight dedup. RPC failure or
  // a malformed response → null → callers skip the message (status quo —
  // never worse). CRITICAL (§8 parallel protocol / P2's GET contract): the
  // call carries NO body field — GET-with-body is fatal against pre-P2
  // B-sides (body:null serializes to "null" → fetch_failed).
  async function FetchProviderList_(machine_id) {
    // machine-retention §5.2.3: retired machine — no RPC, no cache write.
    if (tombstones_.has(machine_id)) return null;
    const hit = provider_list_cache_.get(machine_id);
    if (hit && Date.now() - hit.at < PROVIDER_LIST_TTL_MS) return hit.providers;
    const inflight = provider_list_inflight_.get(machine_id);
    if (inflight) return inflight;
    const p = (async () => {
      try {
        const resp = await NodeApiRequest(machine_id, {
          method: "GET",
          path: "/api/providers",
          read_kind: "auto",
        });
        if (resp?.ok !== true || resp.result?.status !== 200) return null;
        let parsed;
        try {
          parsed = JSON.parse(resp.result.body);
        } catch {
          return null;
        }
        if (!parsed || !Array.isArray(parsed.providers)) return null;
        const providers = parsed.providers
          .filter((x) => x && typeof x.id === "string" && x.id.length > 0)
          .map((x) => ({ id: x.id, name: typeof x.name === "string" ? x.name : x.id }));
        // machine-retention §5.2.3: removed while the RPC was in flight — do
        // not repopulate this machine's cache.
        if (tombstones_.has(machine_id)) return null;
        provider_list_cache_.set(machine_id, { at: Date.now(), providers });
        return providers;
      } catch {
        return null;
      } finally {
        provider_list_inflight_.delete(machine_id);
      }
    })();
    provider_list_inflight_.set(machine_id, p);
    return p;
  }

  // P3: fire-and-forget provider-list synthesis, emitted to every browser
  // viewing this machine (session-less broadcast — session_id null bypasses
  // the interest filter). Shape mirrors provider.mjs MakeProviderListPayload
  // ({type:"provider-list", providers:[{id,name}]}) — the client's existing
  // provider-list branch consumes it with zero client changes. Never throws,
  // never blocks SendSnapshot_.
  function FollowUpProviderList_(machine_id) {
    // machine-retention §5.2.3: retired machine — no fetch, no emit.
    if (tombstones_.has(machine_id)) return;
    FetchProviderList_(machine_id)
      .then((providers) => {
        // Re-check at emit time: the fetch may have started before the
        // machine was retired (tombstone landed while it was in flight).
        if (providers && !tombstones_.has(machine_id)) {
          EmitToBrowsers_(machine_id, { type: "provider-list", providers }, null);
        }
      })
      .catch(() => {});
  }

  // P3: fire-and-forget ui-prefs boot fetch. Only called when the fold has no
  // prefs yet (no ui-prefs-changed event has landed for this machine). A
  // successful fetch is folded into folded_.ui_prefs — the fold IS the cache:
  // subsequent snapshots emit it synchronously and live ui-prefs-changed
  // events keep it fresh. Product ruling (design §11): no persistence
  // isolation — the observer IS the operator of the target node, prefs
  // flowing into the view is by-design. RPC failure → no message (status
  // quo — never worse). Whole body try/catch — this async function never
  // rejects.
  async function FollowUpUiPrefs_(machine_id) {
    // machine-retention §5.2.3: retired machine — no fold write, no emit.
    if (tombstones_.has(machine_id)) return;
    try {
      const resp = await NodeApiRequest(machine_id, {
        method: "GET",
        path: "/api/ui-prefs",
        read_kind: "auto",
      });
      if (resp?.ok !== true || resp.result?.status !== 200) return;
      let prefs;
      try {
        prefs = JSON.parse(resp.result.body);
      } catch {
        return;
      }
      if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) return;
      // machine-retention §5.2.3: removed while the RPC was in flight — do
      // not repopulate the fold or emit.
      if (tombstones_.has(machine_id)) return;
      const folded = FoldedEntry_(machine_id);
      // A live ui-prefs-changed event may have landed while the fetch was in
      // flight — the event is the fresher source; never clobber it.
      if (folded.ui_prefs) return;
      folded.ui_prefs = prefs;
      EmitToBrowsers_(machine_id, MakeUiPrefsSnapshotMessage(prefs), null);
    } catch {}
  }

  // ---- issue #41: session-list authority (portal node-view) ----
  //
  // The fold alone is an unreliable incremental stream (mirror-tap gaps lose
  // whole lifecycles; a lost end event leaves a fake running forever). The
  // TARGET node's GET /api/sessions is the authority: its session store
  // holds the full history incl. stopped sessions and real statuses. Every
  // refresh rebuilds folded.sessions from those rows ("权威为基底、live 为
  // 增量" — spec §3.2); live events keep overlaying between refreshes and
  // the 60s TTL is the wall-clock staleness bound that corrects them. RPC
  // failure or a malformed answer → skip (status quo, never worse — master
  // design red line #6). Same per-machine cache + TTL + in-flight dedup
  // pattern as the provider-list cache above (spec §7 builder decision).

  const SESSION_LIST_TTL_MS = 60_000;
  // Full-fanout family — mirrors local Broadcast (vs BroadcastSession) so
  // lifecycle/status/feature/attachment types bypass the per-browser interest
  // filter at the FoldAndEmit_ exit. Frame content.session_id is NOT touched;
  // the filter argument is separated from the wire payload (client zero-aware).
  const FULL_FANOUT_EVENT_TYPES = new Set([
    "session-created", "session-updated", "session-ended",
    "session-deleted", "session-renamed", "session-respawned",
    "status", "feature-update", "attachment-update",
    // User-action feedback (spec 2026-11-10 §4 D2): error frames are replies
    // to an explicit user action, not a per-session data stream. A
    // session-scoped rejection (e.g. session-activate at the 20-session cap)
    // must reach every viewer of the machine even when that session has no
    // open pane — otherwise the interest filter swallows the toast.
    "error",
  ]);
  // D3 reconcile timer tick interval — 60s aligns with SESSION_LIST_TTL_MS:
  // AuthoritativeRefresh_ internally TTL-throttles to ≤1 RPC/min/machine, so a
  // shorter tick interval has no effect (the tick's fetch is a no-op) and a
  // longer one extends the staleness window. Decoupled constant (carried-forward
  // debt C1) so future tuning is independent of the TTL.
  const RECONCILE_INTERVAL_MS = 60_000;
  // D3: reconcile timer tick interval — production default 60s (aligns with
  // SESSION_LIST_TTL_MS, see RECONCILE_INTERVAL_MS). Tests inject a short
  // value to observe ticks quickly. Undefined → production default.
  // Extracted AFTER the const declaration (TDZ) but BEFORE EnsureReconcileTimer_.
  const reconcile_interval_ms_ = deps.reconcile_interval_ms ?? RECONCILE_INTERVAL_MS;
  // session-created landing mid-refresh bumps the generation and re-arms one
  // more round, so the fresh session lands in the authoritative rail
  // immediately instead of waiting out the TTL. Capped so a pathological
  // created-storm cannot loop forever.
  const SESSION_LIST_REFRESH_MAX_ROUNDS = 3;
  const session_list_cache_ = new Map(); // machine_id → {rows, fetched_at}
  const session_list_inflight_ = new Map(); // machine_id → Promise<void>
  // machine_id → int, bumped on every session-created invalidation. Compared
  // at fetch start vs completion: a mid-flight created means the fetched rows
  // predate it and one more round is needed.
  const session_list_gen_ = new Map();

  function InvalidateSessionListCache_(machine_id) {
    session_list_cache_.delete(machine_id);
    session_list_gen_.set(machine_id, (session_list_gen_.get(machine_id) || 0) + 1);
  }

  // Fetch once. Never throws; returns the rows array, or null on ANY failure
  // (RPC error, non-200, malformed JSON, wrong shape) — null means "skip,
  // keep the fold as-is" (red line #6). CRITICAL (issue #36 GET contract):
  // the call carries NO body field — GET-with-body is fatal against pre-fix
  // B-sides.
  async function FetchSessionListOnce_(machine_id) {
    try {
      const resp = await NodeApiRequest(machine_id, {
        method: "GET",
        path: "/api/sessions",
        read_kind: "auto",
      });
      if (resp?.ok !== true || resp.result?.status !== 200) return null;
      let parsed;
      try {
        parsed = JSON.parse(resp.result.body);
      } catch {
        return null;
      }
      if (!parsed || !Array.isArray(parsed.sessions)) return null;
      return parsed.sessions;
    } catch {
      return null;
    }
  }

  // Sessions-map equality for the changed-detection gate on the follow-up
  // emit (per-sid JSON compare — fold sessions are JSON-shaped store rows).
  // A key-order difference at worst causes one idempotent extra frame, never
  // a missed one.
  function SessionsMapsEqual_(a, b) {
    if (a.size !== b.size) return false;
    for (const [sid, s] of a) {
      if (!b.has(sid)) return false;
      if (JSON.stringify(s) !== JSON.stringify(b.get(sid))) return false;
    }
    return true;
  }

  // Rebuild folded.sessions from authoritative rows (spec §3.2 merge
  // semantics):
  //   - every valid row becomes the session record (fresh copy; the row's
  //     status/bg/agents ARE the node truth)
  //   - fold-only sessions with arrival NEWER than the last refresh are
  //     live-created (the node's answer predates them) → kept
  //   - fold-only sessions older than that → the node no longer lists them
  //     (event lost / deleted) → dropped together with their overlay
  //   - status overlays for row-covered sessions are cleared — the row IS
  //     the truth and a stale overlay must not resurrect a fake running
  //     through SnapshotSessions_. A live status event landing AFTER this
  //     merge re-establishes the overlay and wins until the next refresh
  //     (the fresher source by definition).
  // Returns true when the sessions map changed (drives the follow-up emit).
  function MergeAuthoritativeSessions_(machine_id, rows, fetched_at) {
    // machine-retention §5.2.3: a retired machine's in-flight authoritative
    // answer is discarded before any fold write (cannot resurrect).
    if (tombstones_.has(machine_id)) return false;
    const folded = FoldedEntry_(machine_id);
    const auth = new Map();
    for (const row of rows) {
      if (!row || typeof row.id !== "string" || row.id.length === 0) continue;
      auth.set(row.id, { ...row });
    }
    const next = new Map();
    for (const [sid, row] of auth) {
      // The RPC may have started before a revocation/close arrived.
      // Preserve that event sequence independently of PTY status.
      PreserveGoal_(row, folded.sessions.get(sid), folded.statuses.get(sid));
      next.set(sid, row);
      folded.session_arrivals.set(sid, fetched_at);
    }
    for (const [sid, s] of folded.sessions) {
      if (auth.has(sid)) continue;
      if ((folded.session_arrivals.get(sid) ?? 0) > folded.last_authoritative_at) {
        next.set(sid, s);
      } else {
        folded.statuses.delete(sid);
        folded.session_arrivals.delete(sid);
      }
    }
    const changed = !SessionsMapsEqual_(folded.sessions, next);
    folded.sessions = next;
    for (const sid of auth.keys()) folded.statuses.delete(sid);
    folded.last_authoritative_at = fetched_at;
    return changed;
  }

  // Follow-up session-list frame to every browser viewing this machine
  // (session-less broadcast — session_id null bypasses the interest filter,
  // same as the provider-list / ui-prefs follow-ups). Only sent when the
  // merge actually changed the view.
  function EmitSessionListFollowUp_(machine_id) {
    EmitToBrowsers_(
      machine_id,
      MakeSessionListMessage(SnapshotSessions_(machine_id), ctx?.config),
      null,
    );
  }

  // Fire-and-forget authoritative refresh: TTL-gated, in-flight-deduped.
  // On success → cache rows, merge into the fold, emit the follow-up
  // session-list when the merged view changed. Never throws; every failure
  // path leaves the fold untouched (status quo — never worse).
  async function AuthoritativeRefresh_(machine_id) {
    try {
      // machine-retention §5.2.3: retired machine — no RPC, no cache, no fold.
      if (tombstones_.has(machine_id)) return;
      const hit = session_list_cache_.get(machine_id);
      if (hit && Date.now() - hit.fetched_at < SESSION_LIST_TTL_MS) return;
      const inflight = session_list_inflight_.get(machine_id);
      if (inflight) return inflight;
      const p = (async () => {
        try {
          for (let round = 0; round < SESSION_LIST_REFRESH_MAX_ROUNDS; round++) {
            const gen_at_start = session_list_gen_.get(machine_id) || 0;
            const rows = await FetchSessionListOnce_(machine_id);
            // machine-retention §5.2.3: removed while the fetch was in flight
            // → discard BEFORE writing the cache or merging into the fold.
            if (tombstones_.has(machine_id)) return;
            if (rows != null) {
              const fetched_at = Date.now();
              session_list_cache_.set(machine_id, { rows, fetched_at });
              const changed = MergeAuthoritativeSessions_(machine_id, rows, fetched_at);
              if (changed) EmitSessionListFollowUp_(machine_id);
              MaybeBootstrapMachineMapping_(machine_id);
            }
            if ((session_list_gen_.get(machine_id) || 0) === gen_at_start) return;
            // A session was created or the link recovered during this read.
            // Refresh again even if the older read timed out.
          }
        } catch {
        } finally {
          session_list_inflight_.delete(machine_id);
        }
      })();
      session_list_inflight_.set(machine_id, p);
      return p;
    } catch {}
  }

  // D3 per-machine periodic reconcile timer. Tick fires AuthoritativeRefresh_
  // (already TTL-gated + in-flight-deduped; failures swallowed) and then
  // re-pushes the status snapshot to attached browsers. The timer is the
  // last-resort fallback for "missed one event, stuck forever" (B restart
  // kills sessions without ended; relay drops packets; A-side WS segment
  // drops) — per spec §4.4.2. Never throws.
  function EnsureReconcileTimer_(machine_id) {
    if (reconcile_timers_.has(machine_id)) return;
    const handle = setInterval(() => {
      // Refresh first, re-push second: the pushed snapshot then reflects the
      // just-merged node rows. A TTL hit / failed refresh degrades to the
      // current fold — still never older than anything a browser can hold
      // (browsers only ever learn status from fold-derived frames).
      Promise.resolve(AuthoritativeRefresh_(machine_id))
        .catch(() => {})
        .then(() => EmitStatusSnapshotToBrowsers_(machine_id));
    }, reconcile_interval_ms_);
    if (typeof handle?.unref === "function") handle.unref(); // never block exit
    reconcile_timers_.set(machine_id, handle);
  }

  // Bounded-staleness self-heal for the consumer→browser leg.
  //
  // `status` is deliberately NOT in NODE_EVENT_REPLAY_TYPES, and the
  // authoritative refresh's session-list follow-up only fires when the FOLD
  // changed. So a single lost emit on this leg (browser ws hiccup, dropped
  // frame, consumer restart) freezes that session's row at its old status
  // forever — the fold is already correct, nothing ever re-pushes, and the
  // user only recovers by manually reloading the page. Re-pushing the compact
  // session-status-snapshot on every reconcile tick caps that staleness at
  // reconcile_interval_ms_ instead of infinity (CLAUDE.md: 不允许「错过一条
  // 事件永久卡死」).
  //
  // Never throws; no-op when no browser is viewing the machine.
  function EmitStatusSnapshotToBrowsers_(machine_id) {
    try {
      let has_client = false;
      for (const c of clients_) {
        if (c.machine_id === machine_id) { has_client = true; break; }
      }
      if (!has_client) return;
      EmitToBrowsers_(
        machine_id,
        MakeSessionStatusSnapshotMessage(SnapshotSessions_(machine_id)),
        null,
      );
    } catch (e) {
      console.warn("[node-view-consumer] status re-push failed:", e?.message || e);
    }
  }

  // Clear the timer ONLY when the LAST browser for this machine detaches —
  // keeps the timer alive across rapid reconnect / browser tab swap. Scans
  // clients_ AFTER the caller deleted the detached entry.
  function MaybeClearReconcileTimer_(machine_id) {
    let has_any = false;
    for (const c of clients_) {
      if (c.machine_id === machine_id) { has_any = true; break; }
    }
    if (!has_any) {
      const h = reconcile_timers_.get(machine_id);
      if (h) clearInterval(h);
      reconcile_timers_.delete(machine_id);
      ClearRecovery_(machine_id);
    }
  }

  function ClearAllReconcileTimers_() {
    for (const h of reconcile_timers_.values()) clearInterval(h);
    reconcile_timers_.clear();
  }

  // machine-retention §5.2.2: single removal entry point for a retired
  // machine (relay `delete-machine` update or roster reconciliation).
  // Whole-body try/catch — NEVER throws (fire-and-forget iron law). Order is
  // load-bearing: the tombstone MUST land before the fold delete so that any
  // interleaved late path (replay / live event / in-flight authoritative
  // refresh) observes it and discards instead of rebuilding.
  function RemoveMachine_(machine_id, { broadcast = true } = {}) {
    try {
      tombstones_.add(machine_id);
      if (broadcast) ScheduleRosterChange_();
      // The link probe goes first: the browsers are closed below, and a
      // close callback finds nothing to stop once they are gone.
      StopLinkProbe_(machine_id);
      BumpViewGen_(machine_id);
      ClearRecovery_(machine_id);
      read_policy_.reset(machine_id);
      lists_.reset(machine_id);
      folded_.delete(machine_id);
      // Session-list authority: drop the cached rows and bump the generation
      // so an in-flight AuthoritativeRefresh_ is discarded on completion
      // (tombstone check) rather than re-merging the retired machine.
      InvalidateSessionListCache_(machine_id);
      session_list_inflight_.delete(machine_id);
      // Bootstrap fallback bookkeeping — a retired machine must not keep
      // retry state or an in-flight page pass around (it would be discarded
      // by the tombstone check anyway; drop it eagerly).
      bootstrap_last_attempt_ms_.delete(machine_id);
      bootstrap_inflight_.delete(machine_id);
      // Provider-list boot cache — same "never resurrect" rule.
      provider_list_cache_.delete(machine_id);
      provider_list_inflight_.delete(machine_id);
      // Sid bidirectional mappings for this machine only.
      for (const [server_sid, entry] of server_sid_to_local_) {
        if (entry?.machine_id !== machine_id) continue;
        server_sid_to_local_.delete(server_sid);
        if (entry.local_sid) local_to_server_sid_.delete(entry.local_sid);
      }
      // Direct clear — MaybeClearReconcileTimer_ only clears when NO browser
      // is attached; a retired machine must never tick again even if a
      // browser still has the (now dead) node view open.
      const timer = reconcile_timers_.get(machine_id);
      if (timer != null) {
        clearInterval(timer);
        reconcile_timers_.delete(machine_id);
      }
      // Clear the old view, then close it with the same policy code as an
      // initial roster miss. A stale browser must not keep sending input.
      if (broadcast && clients_.size > 0) {
        EmitToBrowsers_(machine_id, MakeSessionListMessage([], ctx?.config), null);
        EmitToBrowsers_(machine_id, MakeSessionStatusSnapshotMessage([]), null);
        for (const c of [...clients_]) {
          if (c.machine_id !== machine_id) continue;
          clients_.delete(c);
          try { c.ws.close?.(1008,"forbidden"); } catch {}
        }
      }
    } catch (e) {
      console.warn("[node-view-consumer] RemoveMachine_ error:", e?.message || e);
    }
  }

  // Send the on-connect snapshot sequence to a (re)registered browser ws:
  // server-hello → session-list → session-status-snapshot → ui-prefs (only
  // if folded). Mirrors ws/connection.mjs:128-148 ordering. Best-effort.
  function SendSnapshot_(ws, machine_id) {
    try {
      const folded = folded_.get(machine_id);
      const hostname = folded?.display_name || "remote-node";
      const hello = MakeServerHelloMessage(
          // P3 (issue #37) version channel: the TARGET node's version from
          // its roster metadata — never this portal's own
          // ctx.config.server_version (the old source of the bogus "unknown"
          // top bar). "unknown" until a roster refresh decrypted a
          // serverVersion for this machine.
          folded?.server_version || "unknown",
          hostname,
          MakeCliBackendCaps_(ctx),
          // MR-2 portal v2: per-machine dek_pending — only true when the
          // folded entry has flagged an unsealable DEK. Default false →
          // MakeServerHelloMessage leaves the field absent → byte-identical
          // to the pre-MR-2 server-hello.
          folded?.dek_pending === true ? true : undefined,
          // P3: legacy-node flag (tri-state gate — see NodeLegacy_). Same
          // additive pattern: undefined on every non-legacy path → field
          // absent → byte-identical hello.
          NodeLegacy_(folded) === true ? true : undefined,
        );
      const blocked = Blocked_(machine_id);
      if (ctx?.config?.portal) hello.link_presence = true;
      SendToBrowser_(ws, blocked ? { ...hello, node_offline: true } : hello);
      const sessions = SnapshotSessions_(machine_id);
      SendToBrowser_(ws, MakeSessionListMessage(sessions, ctx?.config));
      SendToBrowser_(ws, MakeSessionStatusSnapshotMessage(sessions));
      if (folded?.ui_prefs) {
        SendToBrowser_(ws, MakeUiPrefsSnapshotMessage(folded.ui_prefs));
      }
      if (blocked) return;
      // P3 boot-data follow-ups (issue #37) — ASYNC, fire-and-forget. The
      // synchronous snapshot above goes out first; the synthesized boot data
      // (target-node provider catalog / ui-prefs) arrives as follow-up frames
      // and must never block or break the RegisterBrowserWs / OnConnect_
      // paths. Both helpers catch everything internally; an RPC failure
      // simply skips the message (status quo — never worse).
      FollowUpProviderList_(machine_id);
      if (!folded?.ui_prefs) {
        FollowUpUiPrefs_(machine_id);
      }
      // issue #41: authoritative session-list follow-up — same fire-and-forget
      // family as the two above. The synchronous session-list in this snapshot
      // carries the current MERGED fold view; the target node's session-store
      // truth (full history incl. stopped sessions, real statuses) arrives as
      // a follow-up session-list frame once the TTL-gated refresh merges. RPC
      // failure → skip (status quo — never worse).
      AuthoritativeRefresh_(machine_id).catch(() => {});
    } catch (e) {
      console.warn("[node-view-consumer] SendSnapshot_ error:", e?.message || e);
    }
  }

  // Fold a node-event (already decrypted) per spec §10 semantics:
  //   session-created / session-updated → upsert content.session (+ issue #41:
  //       arrival stamp; created also invalidates the authoritative cache and
  //       triggers a fire-and-forget refresh)
  //   session-ended    → issue #41: KEEP the session, status → stopped (local
  //       view semantics: stopped sessions stay in the sidebar)
  //   session-deleted  → remove by content.session_id (real node-side delete)
  //   session-renamed                    → patch name if session exists
  //   session-respawned                  → keep + mark _respawned
  //   status                             → per-session status fold
  //   ui-prefs-changed                   → folded.ui_prefs = content.prefs
  //   session-lifecycle-meta             → populate both sid maps
  //   * (default)                        → pass-through only (no fold)
  // Then re-emit {type, ...content} to browsers viewing this machine, UNLESS
  // this is a fold-only replay (P1): historical events rebuild the fold but
  // are never re-broadcast — the attach snapshot + authoritative refresh are
  // the browser-facing truth sources.
  function FoldAndEmit_(evt, content, { replaying = false } = {}) {
    const folded = FoldedEntry_(evt.machineId);
    const type = evt.type;
    switch (type) {
      case "session-created":
      case "session-updated": {
        const s = content.session;
        if (s && s.id) {
          const merged =
            folded.statuses.get(s.id)?.status != null
              ? { ...s, status: folded.statuses.get(s.id).status }
              : { ...s };
          folded.sessions.set(s.id, PreserveGoal_(merged, folded.sessions.get(s.id), folded.statuses.get(s.id)));
          // issue #41: arrival stamp — the authoritative-merge discriminator
          // (fold-only sessions newer than the last refresh are kept).
          folded.session_arrivals.set(s.id, Date.now());
          if (type === "session-created" && !replaying) {
            // issue #41: the node's /api/sessions answer predates this
            // creation — invalidate the machine's cache and trigger a
            // fire-and-forget refresh so the fresh session lands in the
            // authoritative rail immediately (goal 2: created 即时可见 +
            // refresh 兜底). Never blocks the fold/emit path.
            InvalidateSessionListCache_(evt.machineId);
            AuthoritativeRefresh_(evt.machineId).catch(() => {});
          }
        }
        break;
      }
      case "session-ended": {
        // issue #41 regression pin: an ended session STAYS in the list —
        // local-view semantics (stopped sessions remain in the sidebar; the
        // browser itself marks the session stopped when it receives this
        // very event). The fold records a stopped status (node truth mirrors
        // pty-lifecycle.mjs MakeSessionEndedMessage — not "idle", which the
        // sidebar classifies as active); the next authoritative refresh
        // reconciles from the node's rows. The pre-fix behavior (delete)
        // made every event-complete session invisible — the list only ever
        // showed sessions whose ended event was LOST (issue #41 symptom 1).
        const sid = content.session_id;
        if (sid) {
          folded.statuses.set(sid, PreserveGoal_({ status: "stopped" }, folded.statuses.get(sid)));
          if (folded.sessions.has(sid)) {
            const s = folded.sessions.get(sid);
            s.status = "stopped";
            if (content.exit_code != null) s.exit_code = content.exit_code;
          }
        }
        // D3: lifecycle change → invalidate cache + fire-and-forget refresh so
        // the node's truth (full history incl. stopped) merges immediately
        // instead of waiting out the 60s TTL. Symmetric with session-created
        // above. Never throws; AuthoritativeRefresh_ swallows all failures
        // (status quo — never worse). Suppressed during fold-only replay.
        if (!replaying) {
          InvalidateSessionListCache_(evt.machineId);
          AuthoritativeRefresh_(evt.machineId).catch(() => {});
        }
        break;
      }
      case "session-deleted": {
        // Real node-side delete — the session is gone on the target node.
        const sid = content.session_id;
        if (sid) {
          folded.sessions.delete(sid);
          folded.statuses.delete(sid);
          folded.session_arrivals.delete(sid);
        }
        // D3: symmetric with session-created/session-ended — invalidate cache
        // + fire-and-forget refresh. If the node deleted this session as a
        // side effect of store shrinkage (e.g. cleaned up other sessions),
        // the refresh pulls the node's latest truth and merges it. Never
        // throws.
        if (!replaying) {
          InvalidateSessionListCache_(evt.machineId);
          AuthoritativeRefresh_(evt.machineId).catch(() => {});
        }
        break;
      }
      case "session-renamed": {
        const sid = content.session_id;
        if (sid && folded.sessions.has(sid) && content.name != null) {
          folded.sessions.get(sid).name = content.name;
        }
        break;
      }
      case "session-respawned": {
        const sid = content.session_id;
        if (sid && folded.sessions.has(sid)) {
          folded.sessions.get(sid)._respawned = true;
        }
        break;
      }
      case "status": {
        const sid = content.session_id;
        if (sid) {
          const prev = folded.statuses.get(sid);
          folded.statuses.set(sid, prev?.goal_seq > (content.goal_seq ?? 0)
            ? { ...content, goal: prev.goal, goal_seq: prev.goal_seq }
            : content);
          if (folded.sessions.has(sid) && content.status != null) {
            folded.sessions.get(sid).status = content.status;
          }
        }
        break;
      }
      case "ui-prefs-changed": {
        folded.ui_prefs = content.prefs ?? content;
        break;
      }
      case "session-lifecycle-meta": {
        if (content.local_sid && content.server_session_id) {
          local_to_server_sid_.set(content.local_sid, content.server_session_id);
          server_sid_to_local_.set(content.server_session_id, {
            machine_id: evt.machineId,
            local_sid: content.local_sid,
          });
        }
        break;
      }
      default:
        // pass-through only — no fold side effect
        break;
    }
    if (replaying) return;
    const session_id_for_emit =
      FULL_FANOUT_EVENT_TYPES.has(type)
        ? null                                      // bypass interest filter — mirror local Broadcast
        : (content.session_id ?? evt.sessionId ?? null);  // shells-state + session-lifecycle-meta + default pass-through unchanged
    EmitToBrowsers_(evt.machineId, { type, ...content }, session_id_for_emit);
  }

  async function ProcessNodeEvent_(evt, { replaying = false } = {}) {
    if (!evt || !evt.machineId || typeof evt.seq !== "number") return false;
    // machine-retention §5.2.3: retired machine — drop before DEK resolution
    // (no relay round-trip), fold creation, or browser emit.
    if (tombstones_.has(evt.machineId)) return false;
    const folded = FoldedEntry_(evt.machineId);
    const dek = await EnsureDekForMachine_({
      machine_id: evt.machineId,
      server_url: base_url_,
      token: token_,
      fetch_impl,
      home_dir,
      ...IdentitySeamArgs_(evt.machineId),
    });
    folded.dek_pending = !dek;
    if (!dek) {
      ThrottledDekWarn_(evt.machineId);
      return false;
    }
    const content = DecryptNodeEventContent_(evt.content, dek);
    if (!content) return false;
    try {
      FoldAndEmit_(evt, content, { replaying });
      return true;
    } catch (e) {
      console.warn("[node-view-consumer] FoldAndEmit_ error:", e?.message || e);
      return false;
    }
  }

  // P1 lazy replay: page /v1/node-events for ONE machine, from its persisted
  // folded watermark, with types= (folding set) + machineId= filters. Fold-only
  // — historical events rebuild the fold but are never re-emitted. Any failure
  // (fetch non-ok, missing DEK, decode failure, abort) stops the pass and
  // leaves the watermark at the last APPLIED event; the next attach/reconnect
  // retries from there.
  async function ReplayMachineEvents_(machine_id, gen) {
    let applied = 0;
    let aborted = false;
    let after = MachineSeq_(machine_id).folded_seq;
    const types_param = [...NODE_EVENT_REPLAY_TYPES].join(",");
    try {
      while (true) {
        if (stopped_ || gen !== connect_gen_ || replay_abort_.has(machine_id)) {
          aborted = true;
          break;
        }
        const url =
          `${base_url_}/v1/node-events?after_seq=${after}&limit=${REPLAY_PAGE_LIMIT}` +
          `&types=${encodeURIComponent(types_param)}&machineId=${encodeURIComponent(machine_id)}`;
        const resp = await fetch_impl(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${token_}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!resp.ok) {
          net_warn_.Warn_("replay_fetch_non_ok", `[node-view-consumer] replay fetch non-ok: ${resp.status} ${machine_id}`);
          aborted = true; // trigger authoritative recovery, not a successful empty replay
          break;
        }
        const data = await resp.json();
        const events = Array.isArray(data?.events) ? data.events : [];
        for (const evt of events) {
          if (stopped_ || gen !== connect_gen_ || replay_abort_.has(machine_id)) {
            aborted = true;
            break;
          }
          if (!evt || evt.machineId !== machine_id || typeof evt.seq !== "number") continue;
          // Old relays ignore unknown query params (zod strips them) — never
          // fold/emit a type outside the replay set defensively.
          if (!NODE_EVENT_REPLAY_TYPES.has(evt.type)) continue;
          const st = MachineSeq_(machine_id);
          if (evt.seq <= st.folded_seq) continue;
          const ok = await ProcessNodeEvent_(evt, { replaying: true });
          if (!ok) {
            aborted = true;
            break;
          }
          st.folded_seq = evt.seq;
          replay_state_.Set(machine_id, evt.seq);
          if (evt.seq > last_node_seq_) last_node_seq_ = evt.seq;
          applied += 1;
        }
        if (aborted) break;
        if (!data?.has_more) break;
        const next =
          typeof data?.next_seq === "number"
            ? data.next_seq
            : (events.length > 0 ? events[events.length - 1].seq : after);
        if (!(next > after)) break;
        after = next;
      }
    } catch (e) {
      aborted = true;
      net_warn_.Warn_("replay_error", `[node-view-consumer] replay error: ${FormatNetError_(e)}`);
    }
    return { applied, aborted };
  }

  // Live node-event application (direct or drained from the replay buffer).
  // Per-machine monotone guard: a seq at/below either cursor was already
  // covered and is dropped.
  async function ApplyLiveNodeEvent_(evt) {
    const st = MachineSeq_(evt.machineId);
    if (evt.seq <= st.live_max || evt.seq <= st.folded_seq) return;
    st.live_max = evt.seq;
    if (st.live_floor == null) st.live_floor = evt.seq;
    const applied = await ProcessNodeEvent_(evt);
    if (applied && NODE_EVENT_FOLD_TYPES.has(evt.type)) {
      AdvanceFoldedSeq_(evt.machineId, evt.seq);
    } else if (evt.seq > last_node_seq_) {
      last_node_seq_ = evt.seq;
    }
  }

  async function DrainReplayLiveBuffer_(machine_id, buffer) {
    for (const evt of buffer) {
      if (stopped_ || tombstones_.has(machine_id)) return;
      await ApplyLiveNodeEvent_(evt);
    }
    buffer.length = 0;
  }

  // Attach-triggered, connect-gated, per-machine in-flight dedupe. The replay
  // pass rebuilds the fold; live events arriving meanwhile are buffered and
  // drained in order afterwards, so fold precedence is always "history → live".
  function EnsureMachineReplay_(machine_id, { force = false } = {}) {
    if (typeof machine_id !== "string" || machine_id.length === 0) return Promise.resolve();
    if (tombstones_.has(machine_id)) return Promise.resolve();
    if (!connected_) {
      replay_pending_.add(machine_id);
      return Promise.resolve();
    }
    const inflight = replay_inflight_.get(machine_id);
    if (inflight) {
      if (force) replay_pending_.add(machine_id);
      return inflight;
    }
    const gen = connect_gen_;
    // Reuse a retained buffer when this call is the restart of a stale pass
    // (see the !current branch below): live events that arrived while the
    // stale pass was still registered must keep their buffer slot.
    const buffer = replay_buffers_.get(machine_id) || [];
    replay_buffers_.set(machine_id, buffer);
    replay_abort_.delete(machine_id);
    const promise = (async () => {
      let result = { applied: 0, aborted: false };
      try {
        result = await ReplayMachineEvents_(machine_id, gen);
      } catch (e) {
        net_warn_.Warn_("replay_error", `[node-view-consumer] EnsureMachineReplay error: ${FormatNetError_(e)}`);
      }
      replay_inflight_.delete(machine_id);
      const current = gen === connect_gen_ && !stopped_;
      if (!current) {
        // Connection changed under this pass (disconnect/reconnect). If the
        // link is back, OnConnect_ may already have run and found this pass
        // still inflight: it parked the machine in replay_pending_, but that
        // set is consumed only inside OnConnect_ — which has finished — so
        // parking again here would strand the restart until the NEXT connect
        // and drop the retained live buffer undrained. Restart directly for
        // the new generation instead; the retained buffer keeps drain order
        // "history → live". The parked request is superseded.
        if (connected_ && !stopped_ && !tombstones_.has(machine_id)) {
          replay_pending_.delete(machine_id);
          EnsureMachineReplay_(machine_id).catch(() => {});
          return;
        }
        replay_buffers_.delete(machine_id);
        if (connected_ && !stopped_) replay_pending_.add(machine_id);
        return;
      }
      replay_buffers_.delete(machine_id);
      await DrainReplayLiveBuffer_(machine_id, buffer);
      replay_abort_.delete(machine_id);
      if (result.applied > 0) {
        // One follow-up snapshot pair instead of per-event re-emission.
        const sessions = SnapshotSessions_(machine_id);
        EmitToBrowsers_(machine_id, MakeSessionListMessage(sessions, ctx?.config), null);
        EmitToBrowsers_(machine_id, MakeSessionStatusSnapshotMessage(sessions), null);
        const folded = folded_.get(machine_id);
        if (folded?.ui_prefs) {
          EmitToBrowsers_(machine_id, MakeUiPrefsSnapshotMessage(folded.ui_prefs), null);
        }
      }
      const needs_refresh = replay_needs_refresh_.delete(machine_id);
      if (result.applied > 0 || result.aborted || needs_refresh) {
        // Replayed history can be older than the node's truth — force one
        // authoritative merge AFTER the fold is complete.
        InvalidateSessionListCache_(machine_id);
        AuthoritativeRefresh_(machine_id).catch(() => {});
      }
      // P1: mapping fallback only when lifecycle-meta coverage is missing.
      MaybeBootstrapMachineMapping_(machine_id);
      if (replay_pending_.delete(machine_id) && !stopped_ && connected_) {
        EnsureMachineReplay_(machine_id, { force: true }).catch(() => {});
      }
      return result;
    })().catch((e) => {
      net_warn_.Warn_("replay_error", `[node-view-consumer] replay completion error: ${FormatNetError_(e)}`);
      replay_inflight_.delete(machine_id);
      replay_buffers_.delete(machine_id);
    });
    replay_inflight_.set(machine_id, promise);
    return promise;
  }

  // P1: sid-map bootstrap for ONE machine. Only used as a FALLBACK when the
  // lifecycle-meta fold produced no mapping for a machine that has sessions —
  // the meta events (replayed + live) are the primary mapping source. Pages
  // /v1/sessions up to 20 times, decrypts each row's metadata with this
  // machine's DEK, keeps only rows that belong to it. Best-effort: any failure
  // breaks the loop, never throws, never creates loss. Returns the number of
  // NEW server-sid mappings added (0 on failure/no-op) — the retry gate uses
  // it to distinguish "converging" from "nothing mappable".
  async function BootstrapSessionMappingForMachine_(machine_id) {
    let added = 0;
    try {
      if (tombstones_.has(machine_id)) return 0;
      const dek = await EnsureDekForMachine_({
        machine_id,
        server_url: base_url_,
        token: token_,
        fetch_impl,
        home_dir,
        ...IdentitySeamArgs_(machine_id),
      });
      if (!dek) return 0;
      let cursor = null;
      for (let page = 0; page < 20; page++) {
        // machine-retention §5.2.3: the removal can land between pages — a
        // retired machine must never get its sid map resurrected.
        if (stopped_ || tombstones_.has(machine_id)) return added;
        const sessions_url = cursor
          ? `${base_url_}/v1/sessions?limit=500&cursor=${encodeURIComponent(cursor)}`
          : `${base_url_}/v1/sessions?limit=500`;
        const sresp = await fetch_impl(sessions_url, {
          method: "GET",
          headers: { Authorization: `Bearer ${token_}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!sresp.ok) break;
        const sdata = await sresp.json();
        // Removed while the fetch was in flight → discard BEFORE writing maps.
        if (tombstones_.has(machine_id)) return added;
        const srows = Array.isArray(sdata?.sessions) ? sdata.sessions : [];
        for (const row of srows) {
          if (!row?.id) continue;
          const metadata = DecryptNodeEventContent_(row.metadata, dek);
          if (
            metadata &&
            metadata.machineId === machine_id &&
            metadata.localSessionId
          ) {
            if (!server_sid_to_local_.has(row.id)) added += 1;
            server_sid_to_local_.set(row.id, {
              machine_id,
              local_sid: metadata.localSessionId,
            });
            local_to_server_sid_.set(metadata.localSessionId, row.id);
          }
        }
        if (!sdata?.hasNext || !sdata?.nextCursor) break;
        cursor = sdata.nextCursor;
      }
    } catch (e) {
      net_warn_.Warn_("bootstrap_session_mapping", `[node-view-consumer] BootstrapSessionMappingForMachine_ error: ${FormatNetError_(e)}`);
    }
    return added;
  }

  // A machine's live new-message delivery requires EVERY folded session to
  // have a server-sid mapping. A single mapped session (e.g., a live meta
  // event that happened to arrive after a rebuild) is NOT enough — the
  // incident family includes partial maps where the remaining sessions stay
  // silently dead. Sessions with no relay row can never map (they never
  // publish /v3 either); the wall-clock retry gate bounds their retry cost.
  function MappingCoverageComplete_(folded) {
    for (const sid of folded.sessions.keys()) {
      if (!local_to_server_sid_.has(sid)) return false;
    }
    return true;
  }

  // Fire-and-forget fallback gate: pages only when this machine has folded
  // sessions but the sid map does not cover all of them.
  //
  // 2026-11-10 webai live-loss fix: the map is in-memory and only seeded by
  // session-lifecycle-meta (a relay-deduped one-shot — a machine reconnect's
  // backfill does NOT re-emit it) or this fallback. The replay watermark is
  // persisted across consumer rebuilds (idle reap / portal restart), so a
  // rebuilt consumer replays PAST the meta and starts with an empty map. The
  // old trigger (replay completion + fold-non-empty) lost a cold-start race:
  // the fold is empty at that instant, the authoritative session-list refresh
  // lands later, and nothing retried — every live new-message for that machine
  // was then dropped at the no-mapping branch until the next browser attach.
  // The authoritative merge now calls this too (deterministic cold-start
  // healing). A per-machine wall-clock retry gate bounds /v1/sessions paging
  // when a machine's rows yield no usable mapping (don't hammer the relay).
  function MaybeBootstrapMachineMapping_(machine_id) {
    if (stopped_ || tombstones_.has(machine_id)) return;
    const folded = folded_.get(machine_id);
    if (!folded || folded.sessions.size === 0) return;
    if (MappingCoverageComplete_(folded)) return;
    if (bootstrap_inflight_.has(machine_id)) return;
    const now = Date.now();
    const last = bootstrap_last_attempt_ms_.get(machine_id) || 0;
    if (now - last < bootstrap_retry_ms_) return;
    bootstrap_last_attempt_ms_.set(machine_id, now);
    bootstrap_inflight_.add(machine_id);
    BootstrapSessionMappingForMachine_(machine_id)
      .then((added) => {
        // A productive pass frees the gate so the next authoritative refresh
        // can converge immediately (one pass may predate a machine
        // re-register). A no-op pass (transient failure / nothing mappable)
        // keeps the full retry backoff — do not hammer the relay.
        if (added > 0) bootstrap_last_attempt_ms_.delete(machine_id);
      })
      .catch(() => {})
      .finally(() => bootstrap_inflight_.delete(machine_id));
  }

  // GET /v1/machines → upsert folded entries, set online hint (only if no
  // ephemeral data yet), decrypt metadata → display_name. Best-effort.
  // A valid, complete roster is the only membership proof. Ephemeral
  // presence may update a display row but cannot grant node access.
  let roster_flight_ = null;
  let roster_epoch_ = 0;
  function RefreshMachines_({ force = false } = {}) {
    const gen = connect_gen_;
    const pending = roster_flight_;
    if (pending?.gen === gen && (!force || pending.force)) return pending.promise;
    const flight = { gen, force };
    // A gate refusal needs a snapshot started AFTER the refusal, not a
    // pre-existing ordinary poll. Queue just one follow-up per identity.
    flight.promise = (async () => {
      if (pending?.gen === gen) await pending.promise;
      if (gen !== connect_gen_ || stopped_) return { ok: false };
      return LoadRoster_(gen, roster_epoch_);
    })().finally(() => { if (roster_flight_ === flight) roster_flight_ = null; });
    roster_flight_ = flight;
    return flight.promise;
  }

  async function LoadRoster_(gen, epoch) {
    const stale = () => stopped_ || credentialHeld || gen !== connect_gen_ || epoch !== roster_epoch_;
    const failed = { ok: false };
    if (credentialHeld || (link && !token_)) return { ok: false, reason: "credential" };
    const sentToken = token_;
    try {
      const url = `${base_url_}/v1/machines`;
      const requested_event_gen = state_event_gen_;
      const resp = await fetch_impl(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${token_}` },
        signal: AbortSignal.timeout(10000),
      });
      if (link && resp.status === 401 && !stale() && sentToken === token_) {
        void ctx.machine_client?.RejectCredential?.(sentToken);
      }
      if (!resp.ok) return { ok: false, reason: resp.status === 401 ? "credential" : "upstream" };
      // 2026-10-25 audit fix: /v1/machines returns a BARE ARRAY with
      // `activeAt` (not {machines} / lastActiveAt — the relay contract,
      // see ExtractMachineRows_). The old parse always got [] → roster
      // display_name / online hint / last_seen never filled.
      const raw = await resp.json();
      const rows = ExtractMachineRows_(raw);
      if (stale() || !(Array.isArray(raw) || Array.isArray(raw?.machines)) ||
          rows.some(row => typeof row?.id !== "string" || !row.id.trim()) ||
          new Set(rows.map(row => row.id)).size !== rows.length) return failed;
      // machine-retention §5.2.5 roster full reconciliation gate. The roster
      // is authoritative for WHICH machines exist, but ONLY when the response
      // shape is valid: ExtractMachineRows_ maps every malformed shape to []
      // and removing on that would wipe the whole fold on one bad response.
      // resp.ok === false / JSON parse failure / timeout all returned or threw
      // above → fold untouched ("reconciliation never creates loss").
      if (Array.isArray(raw) || Array.isArray(raw?.machines)) {
        const roster_ids = new Set();
        for (const row of rows) {
          if (row?.id) roster_ids.add(row.id);
        }
        // Live `delete-machine` can be missed (WS drop / consumer idle-reaped
        // before the update arrived) — a valid roster that omits a folded
        // machine is the bounded self-heal for those ghosts.
        for (const mid of [...folded_.keys()]) {
          if (!roster_ids.has(mid)) RemoveMachine_(mid, { broadcast: true });
        }
        // Re-registration: an id back in the roster lifts its tombstone so the
        // per-row upsert below recreates its fold normally.
        for (const mid of roster_ids) tombstones_.delete(mid);
      }
      for (const row of rows) {
        if (stale() || tombstones_.has(row.id)) return failed;
        const folded = FoldedEntry_(row.id);
        // Authoritative reconciliation (only when no live signal exists for
        // this link — see online_at). A live machine-activity event is fresher
        // than the DB row: the relay flushes heartbeats lazily and only times
        // a machine out 10 minutes after the last one, so the row can lag both
        // directions. OnConnect_ zeroes online_at, making the post-reconnect
        // refresh always re-derive the truth; that is what heals a stale
        // offline left by transitions missed while the relay socket was down.
        if (folded.online == null || folded.online_at === 0) {
          if (folded.online !== !!row.active) ScheduleRosterChange_();
          folded.online = !!row.active;
        }
        // I6 / issue #111: the relay's state reaches this fold two ways — a
        // machine-state event and a roster row's state field — and both are
        // ordered by the same rule (StateObservationKept_). A row that says
        // the same as what is held still advances the time kept, so that a
        // late older event cannot undo it. Only a change of state is a
        // change for the roster and the browsers; a later time alone is not.
        if (IsMachineState_(row.state) && StateObservationKept_(folded, row.state, row.stateAt ?? row.state_at, requested_event_gen)) {
          if (folded.state !== row.state) {
            folded.state = row.state;
            if (row.state !== "online" && row.state !== "ready") folded.rtt_ms = null;
            ScheduleRosterChange_();
            SendLinkState_(row.id);
          }
        }
        const active_at = row.activeAt ?? row.lastActiveAt;
        if (active_at) folded.last_seen = active_at;
        // Roster visibility gate: remember whether this row ever published a
        // machine DEK. Empty-string DEKs count as absent (normalizeDekBytes
        // treats them as null). See FoldedEntry_'s has_dek comment.
        const has_dek = typeof row.dataEncryptionKey === "string" && row.dataEncryptionKey.length > 0;
        // A machine becoming visible or dropping out of the roster is a
        // roster change for whoever lists nodes.
        if (folded.has_dek !== has_dek) ScheduleRosterChange_();
        folded.has_dek = has_dek;
        if (typeof row.metadata === "string") {
          const dek = await EnsureDekForMachine_({
            machine_id: row.id,
            server_url: base_url_,
            token: token_,
            fetch_impl,
            home_dir,
            ...IdentitySeamArgs_(row.id),
          });
          if (stale() || tombstones_.has(row.id)) return failed;
          folded.dek_pending = !dek;
          if (dek) {
            // A resolved DEK proves a usable envelope exists — including one
            // healed on demand just now (spec 2026-11-11-portal-login-dek-warm
            // §4.2). The row may have carried NO envelope when fetched
            // (has_dek=false); without this flip the machine would stay hidden
            // from the roster until the relay's update-machine push or the
            // next refresh, defeating the login-time warm-up.
            if (folded.has_dek !== true) ScheduleRosterChange_();
            folded.has_dek = true;
            const m = DecryptNodeEventContent_(row.metadata, dek);
            const name = m?.displayName || (m?.host || null);
            if (name && name !== folded.display_name) {
              folded.display_name = name;
              ScheduleRosterChange_();
            }
            // P3 boot-data family (issue #37): fold the advertised version +
            // mark this machine's roster metadata as seen-and-decrypted (the
            // node_legacy tri-state gate input — a readable metadata without
            // serverVersion is a legacy node; an unreadable/missing one is
            // NOT, that's dek_pending's or the cold-start window's job).
            if (m) {
              folded.metadata_seen = true;
              folded.server_version =
                typeof m.serverVersion === "string" && m.serverVersion.length > 0
                  ? m.serverVersion
                  : null;
              folded.caps =
                m.caps !== null && typeof m.caps === "object" && !Array.isArray(m.caps)
                  ? m.caps
                  : null;
            }
          }
        }
      }
      if (stale()) return failed;
      const visibleIds = rows.filter(row => folded_.get(row.id)?.has_dek === true).map(row => row.id);
      return { ok: true, visibleIds, gen, epoch };
    } catch (e) {
      net_warn_.Warn_("roster_refresh", `[node-view-consumer] roster refresh failed ${e?.name}`);
      return failed;
    }
  }

  async function OnConnect_() {
    release_switch_ = false;
    connect_gen_ += 1;
    connected_ = true;
    SendLinkStates_();
    read_policy_.reset();
    lists_.reset();
    const gen = connect_gen_;
    const resume = new Set([...clients_].map(c => c.machine_id));
    for (const mid of resume) read_policy_.suspend(mid);
    // Per-connection live bounds reset; folded_seq (watermark coverage)
    // persists across reconnects.
    for (const st of machine_seq_.values()) {
      st.live_floor = null;
      st.live_max = 0;
    }
    // Live-presence authority reset: ephemeral machine-activity events are NOT
    // replayed, so anything that happened while this link was down was missed.
    // Zeroing online_at (not online itself — keep the last value so browsers
    // don't flash) makes the roster refresh below re-derive online/offline
    // from the DB rows; live events take over again as heartbeats arrive.
    for (const folded of folded_.values()) folded.online_at = 0;
    // P1: no account-wide replay here. Only the roster refresh runs on connect;
    // machine folds are rebuilt lazily on browser attach (or for already-
    // attached machines below, which also self-heals missed updates after a
    // relay reconnect). sid maps come from lifecycle-meta replay/live with a
    // per-machine /v1/sessions fallback — no account-wide paging.
    try {
      await RefreshMachines_();
    } catch (e) {
      net_warn_.Warn_("roster_refresh", `[node-view-consumer] RefreshMachines_ threw: ${FormatNetError_(e)}`);
    }
    if (gen !== connect_gen_ || stopped_) return;
    const machine_ids = new Set();
    for (const c of clients_) machine_ids.add(c.machine_id);
    for (const mid of replay_pending_) machine_ids.add(mid);
    replay_pending_.clear();
    for (const mid of machine_ids) {
      const replay_promise = EnsureMachineReplay_(mid, { force: true });
      // A prewarm parked while disconnected logs its completion HERE — this is
      // the pass that actually replays. Other parked machines just get the
      // rejection-swallowing catch.
      const prewarm_t0 = prewarm_pending_log_ms_.get(mid);
      if (prewarm_t0 != null) {
        prewarm_pending_log_ms_.delete(mid);
        replay_promise
          .then((r) => LogPrewarmDone_(mid, r, prewarm_t0))
          .catch(() => {});
      } else {
        replay_promise.catch(() => {});
      }
    }
    // Re-send the (possibly stale) folded snapshot to every registered
    // browser — fresh replay/authoritative follow-ups converge afterwards.
    try {
      for (const c of clients_) {
        SendSnapshot_(c.ws, c.machine_id);
      }
      for (const mid of resume) {
        if (![...clients_].some(c => c.machine_id === mid) || !read_policy_.offline(mid)) continue;
        void NodeApiRequest(mid, {method:"GET", path:"/api/health", recovery:true, read_kind:"recovery" });
        ScheduleProbe_(mid);
      }
    } catch (e) {
      console.warn("[node-view-consumer] snapshot re-send threw:", e?.message || e);
    }
  }

  // Relay "update" event. body.t === "node-event" → monotone guard + fold;
  // body.t === "new-message" → map server sid to local, decrypt v3 record,
  // strip ONLY the record-level session_id (the message-level session_id is
  // the client's routing key; the record's own session_id is the node-side
  // local id), re-emit as structured-event with every identity field
  // (id/turn/seq/time/message_id/status) intact — issue #40: stripping id
  // left portal live events id-less and poisoned the client's dedup span.
  // Other body.t values are ignored.
  async function OnUpdate_(body) {
    try {
      if (!body || typeof body !== "object" || typeof body.t !== "string") return;
      if (body.t === "node-event") {
        if (typeof body.seq !== "number" || !body.machineId) return;
        // machine-retention §5.2.3: retired machine — no fold, no cursor.
        if (tombstones_.has(body.machineId)) return;
        const evt = {
          machineId: body.machineId,
          seq: body.seq,
          type: body.type,
          content: body.content,
          sessionId: body.sessionId,
        };
        // P1 per-machine monotone guard. folded_seq covers replayed history;
        // live_max covers this connection. A live event at/below either cursor
        // was already applied (duplicate / stale overlap) → drop.
        const st = MachineSeq_(evt.machineId);
        if (evt.seq <= st.live_max || evt.seq <= st.folded_seq) return;
        // While this machine's lazy replay is in flight, buffer the live
        // event: fold precedence stays "history → live". On overflow, abort
        // the replay and fall through to the direct path; the replay
        // completion's forced authoritative refresh re-establishes truth.
        const buffer = replay_buffers_.get(evt.machineId);
        if (buffer) {
          if (buffer.length < replay_buffer_max_) {
            buffer.push(evt);
            return;
          }
          // Spec §4.3: overflow degradation warns once per abort (the buffer
          // entry is deleted right below, so this branch cannot re-fire for
          // the same machine until the next replay registers a new buffer).
          console.warn(
            "[node-view-consumer] replay live buffer overflow, aborting replay:",
            evt.machineId,
            buffer.length,
          );
          replay_abort_.add(evt.machineId);
          replay_needs_refresh_.add(evt.machineId);
          replay_buffers_.delete(evt.machineId);
          const drained = buffer.splice(0, buffer.length);
          for (const pending_evt of drained) {
            if (stopped_) return;
            await ApplyLiveNodeEvent_(pending_evt);
          }
        }
        await ApplyLiveNodeEvent_(evt);
        return;
      }
      if (body.t === "new-message") {
        const m = server_sid_to_local_.get(body.sid);
        if (!m) {
          // 2026-11-10 live-loss incident: this branch used to be a bare
          // `return` — every live assistant message for a machine whose map
          // was lost vanished with zero evidence. Count + throttled warn.
          drop_counts_.new_message_no_mapping += 1;
          DropWarn_("no sid→local mapping", `sid=${body.sid}`);
          return;
        }
        // Envelope-shape validation BEFORE DEK resolution: a malformed /
        // non-encrypted frame is a protocol-skew diagnostic, not a DEK miss —
        // keep the counters honest and avoid a pointless machine fetch.
        const c = body.message?.content;
        if (!c || c.t !== "encrypted" || typeof c.c !== "string") {
          drop_counts_.new_message_malformed += 1;
          DropWarn_("malformed content", `sid=${body.sid}`);
          return;
        }
        const dek = await EnsureDekForMachine_({
          machine_id: m.machine_id,
          server_url: base_url_,
          token: token_,
          fetch_impl,
          home_dir,
          ...IdentitySeamArgs_(m.machine_id),
        });
        const folded = FoldedEntry_(m.machine_id);
        folded.dek_pending = !dek;
        if (!dek) {
          drop_counts_.new_message_no_dek += 1;
          ThrottledDekWarn_(m.machine_id);
          return;
        }
        const record = DecryptV3Content_(c.c, dek);
        if (!record || !record.type) {
          // Stale/rotated-DEK family: decrypt failure is otherwise invisible
          // (DecryptV3Content_ returns null). Count + throttled warn.
          drop_counts_.new_message_decrypt_fail += 1;
          DropWarn_("decrypt failed", `machine=${m.machine_id} sid=${body.sid}`);
          return;
        }
        // Issue #40: strip ONLY session_id. The record's id/turn/seq/time/
        // message_id/status are event identity, not wire envelope — the
        // client's dedup/fold machine keys on event.id, and an id-less
        // event poisons the span with undefined, silently dropping every
        // subsequent live event. The id itself is NOT re-minted here: the
        // encoder (single minting point) already guarantees an id, and the
        // client synthesizes a defensive fallback for legacy no-id records.
        const { session_id, ...event } = record;
        EmitToBrowsers_(
          m.machine_id,
          MakeStructuredEventMessage(m.local_sid, [event]),
          m.local_sid,
        );
        return;
      }
      if (body.t === "new-machine" || body.t === "update-machine") {
        // Roster visibility self-heal (2026-11-10 review P2): a row hidden by
        // the has_dek===false gate must come back the moment the relay pushes
        // a DEK for it. The local /api/node-list path has no periodic
        // RefreshMachines_ (only OnConnect_ + the portal's awaitable wrapper),
        // so without this a real machine that registered before any recipient
        // existed would stay invisible for the life of a stable connection.
        // Both frames carry machineId + optional dataEncryptionKey (string
        // only when re-sealed; absent on metadata-only updates). Tombstones
        // win — a late machine update must not resurrect a retired id.
        //
        // Spec 2026-11-24 §4.5: an id that is NOT in the fold is no longer
        // "left to the next roster refresh" — a just-logged-in node pushes
        // new-machine and the roster would otherwise stay stale for up to a
        // poll interval. Schedule ONE throttled refresh instead.
        const mid = typeof body.machineId === "string" ? body.machineId : "";
        if (!mid || tombstones_.has(mid)) return;
        if (body.t === "new-machine" && read_policy_.offline(mid)) {
          read_policy_.wake(mid);
          void NodeApiRequest(mid,{method:"GET",path:"/api/health", recovery:true, read_kind:"recovery" });
        }
        if (folded_.has(mid)) {
          if (typeof body.dataEncryptionKey === "string" && body.dataEncryptionKey.length > 0) {
            folded_.get(mid).has_dek = true;
          }
          return;
        }
        MaybeRefreshForUnknownMachine_();
        return;
      }
      if (body.t === "delete-machine") {
        // Invalidate in-flight roster proofs before closing the retired view.
        if (typeof body.machineId === "string" && body.machineId.length > 0) {
          roster_epoch_++;
          RemoveMachine_(body.machineId, { broadcast: true });
        } else {
          console.warn(
            "[node-view-consumer] malformed delete-machine update (missing machineId)",
          );
        }
        return;
      }
      // other body.t → ignore
    } catch (e) {
      net_warn_.Warn_("on_update", `[node-view-consumer] OnUpdate_ error: ${FormatNetError_(e)}`);
    }
  }

  // Relay "ephemeral" event. Machine presence is consumed — track online
  // state per machine. Other ephemeral types are ignored.
  //
  // The relay actually emits presence as `machine-activity`
  // ({id, active, activeAt}; eventRouter.buildMachineActivityEphemeral fires on
  // machine socket connect/disconnect, on every machine-alive heartbeat, and
  // from the 10-minute presence timeout). `machine-status`
  // ({machineId, online, timestamp}) is the older shape — still accepted so an
  // older relay keeps driving the fold. Consuming only `machine-status` was
  // the production bug: that event is never emitted, so online/offline could
  // only ever come from the roster fill and a node stayed "离线" until the
  // fold was rebuilt.
  function OnEphemeral_(body) {
    try {
      if (!body || typeof body !== "object") return;
      let machine_id = null;
      let online = false;
      let at = 0;
      if (body.type === "machine-activity" && typeof body.id === "string") {
        machine_id = body.id;
        online = !!body.active;
        at = typeof body.activeAt === "number" ? body.activeAt : 0;
      } else if (body.type === "machine-status" && typeof body.machineId === "string") {
        machine_id = body.machineId;
        online = !!body.online;
        at = typeof body.timestamp === "number" ? body.timestamp : 0;
      } else if (body.type === "machine-state" && typeof body.id === "string") {
        // I6: the relay's readiness state, when it travels inside an
        // ephemeral frame rather than as its own event.
        ApplyMachineState_(body.id, body.state, body.at);
        return;
      } else {
        return;
      }
      // machine-retention §5.2.3: a retired machine's late status must not
      // FoldedEntry_ a fresh empty fold.
      if (tombstones_.has(machine_id)) return;
      const folded = FoldedEntry_(machine_id);
      if (online && read_policy_.offline(machine_id) && [...clients_].some(c=>c.machine_id===machine_id)) {
        if (!folded.online) read_policy_.wake(machine_id);
        void NodeApiRequest(machine_id,{method:"GET",path:"/api/health", recovery:true, read_kind:"recovery"});
      }
      if (folded.online !== online) ScheduleRosterChange_();
      folded.online = online;
      folded.online_at = Date.now();
      if (at) folded.last_seen = at;
      if (folded.state == null) SendLinkState_(machine_id);
    } catch {}
  }

  // attach-overhaul §6.1 A 侧闸值透传:把 engine "handshake" 监听挂到当前
  // engine 上(首连 + 每次重连后各调一次)。fire-and-forget:任何异常只
  // warn,绝不连累连接主路径(缺省 = 头不下发 = 浏览器走保守默认)。
  // armed_engine_ 跟踪当前挂监听的 engine:重连重建 engine 时摘除旧 engine
  // 的监听(旧 engine 的迟到握手不得回写新值——新 engine 是唯一权威)。
  let armed_engine_ = null;
  function ArmRelayHandshake_() {
    try {
      const engine = socket_?.io?.engine;
      if (engine == null || typeof engine.on !== "function") return;
      if (armed_engine_ === engine) return; // 已挂(重复 connect/reconnect 幂等)
      if (armed_engine_ != null) {
        try { armed_engine_.removeAllListeners?.("handshake"); } catch { /* best-effort */ }
      }
      armed_engine_ = engine;
      engine.on("handshake", (data) => {
        try {
          if (data && typeof data.maxPayload === "number" && data.maxPayload > 0) {
            relay_max_payload_ = data.maxPayload;
          }
        } catch { /* never throw into the engine path */ }
      });
    } catch (e) {
      net_warn_.Warn_("handshake_arm", `[node-view-consumer] relay handshake arm failed: ${FormatNetError_(e)}`);
    }
  }

  /**
   * attach-overhaul §6.1(V2 定论):relay 权威 maxPayload(engine.io open
   * 包)换算成的跨节点上传安全二进制上限。换算 = floor(maxPayload / 2.09):
   * b64 ×4/3 × 加密信封 ×4/3 ≈ ×1.78,再留 ~15% 余量。未握手 → null
   * (调用方头缺省)。导出给 node-api.mjs 代理出口(node-api.mjs ok 分支
   * 以 x-relay-max-envelope-bytes 头下发浏览器)。
   */
  function GetRelayMaxEnvelopeBytes_() {
    if (typeof relay_max_payload_ !== "number") return null;
    return Math.floor(relay_max_payload_ / 2.09);
  }

  // Spec 2026-11-24 §4.4: retryable Start() entry point for the login nudge.
  // Start() returns false (and arms nothing) when no credential exists yet, so
  // a server that booted before `sessionDae login` stayed disconnected for
  // the life of the process. EnsureStarted re-invokes Start on demand.
  //
  // A socket handle means the link already exists — connected, handshaking, or
  // being retried by the node supervisor (or Socket.IO on Portal).
  // Rebuilding it here would churn a healthy link, and before Start's teardown
  // fix it orphaned the old handle (duplicate event delivery + a socket Stop()
  // could not reach — review rg-1 RED). Only the never-started state (Start
  // bailed on no token, so socket_ is still null) needs a rebuild.
  async function EnsureStarted() {
    if (socket_) return connected_;
    if (ensure_started_inflight_) return ensure_started_inflight_;
    const run = Start();
    ensure_started_inflight_ = run;
    try { return await run; } finally {
      if (ensure_started_inflight_ === run) ensure_started_inflight_ = null;
    }
  }

  // Spec 2026-11-24 §4.5: an unknown machine's roster event schedules ONE
  // throttled refresh so the new node enters the fold without waiting for a
  // poll. Fire-and-forget (iron law: the event path never awaits network).
  function MaybeRefreshForUnknownMachine_() {
    try {
      const now = Date.now();
      if (now - unknown_machine_refresh_at_ms_ < UNKNOWN_MACHINE_REFRESH_MIN_INTERVAL_MS) return;
      unknown_machine_refresh_at_ms_ = now;
      void RefreshMachines_().catch((e) =>
        net_warn_.Warn_("unknown_machine_refresh", `[node-view-consumer] unknown-machine refresh failed: ${FormatNetError_(e)}`));
    } catch {}
  }

  function RetryViewer_() {
    if (!link || stopped_ || credentialHeld || handoff_pending_ || !socket_ || socket_.connected) return;
    const owner = socket_;
    link.schedule(() => {
      if (socket_ !== owner || stopped_ || credentialHeld || owner.connected) return;
      // A Socket.IO Socket can retain buffered emits after its transport
      // expires. Never reconnect that object: replay only the application
      // snapshot, not user input or RPC packets from a prior generation.
      AttachViewer_();
    });
  }

  function HoldCredential(rejected) {
    if (!link || stopped_ || rejected !== token_ || credentialHeld) return;
    credentialHeld = true;
    roster_epoch_++;
    link.clear();
    socket_?.disconnect();
  }

  function ReplaceCredential(previous, fresh) {
    if (!link || stopped_ || !socket_ || token_ !== previous || !fresh) return;
    HoldCredential(previous);
    token_ = fresh;
    ResumeCredential(fresh);
  }

  function ResumeCredential(token) {
    if (!link || stopped_ || !credentialHeld || token_ !== token) return;
    credentialHeld = false;
    RetryViewer_();
  }

  async function Start() {
    const epoch = ++startEpoch;
    try {
      if (stopped_) stopped_ = false;
      const keypair = get_access_keypair({ home_dir });
      if (!keypair) {
        console.warn(
          "[node-view-consumer] no local access.key — cannot unseal remote DEK",
        );
        return false;
      }
      const token = await ensure_token({ home_dir, server_url: base_url_ });
      if (epoch !== startEpoch || stopped_) return false;
      if (!token) {
        console.warn(
          "[node-view-consumer] no relay device token — start aborted",
        );
        return false;
      }
      token_ = token;
      AttachViewer_();
      return true;
    } catch (e) {
      net_warn_.Warn_("start_error", `[node-view-consumer] Start error: ${FormatNetError_(e)}`);
      return false;
    }
  }

  function AttachViewer_() {
    let trace;
    const injected = deps.socket_factory?.(token_, server_url_, () => trace?.auth());
    const next = injected || DefaultSocketFactory_(token_, server_url_, () => trace?.auth());
    untrack_?.();
    socket_?.removeAllListeners?.();
    socket_?.disconnect?.();
    socket_ = next;
    relay_max_payload_ = undefined;
    untrack_ = TrackSocket(socket_,identity ? "portal-viewer" : "node-viewer");
    if (link) trace = link.bind(socket_);
    socket_.on("connect_error", err => {
      if (release_switch_ && !handoff_pending_) {
        release_switch_ = false;
        SendLinkStates_();
      }
      if (!link) return;
      if (/Invalid authentication token/i.test(String(err?.message))) {
        void ctx.machine_client?.RejectCredential?.(token_);
      }
      RetryViewer_();
    });
    socket_.on("connect", () =>
      OnConnect_().catch((e) =>
        net_warn_.Warn_("on_connect", `[node-view-consumer] OnConnect_ async error: ${FormatNetError_(e)}`),
      ),
    );
    socket_.on("machine-state", (payload) => { ApplyMachineState_(payload?.id, payload?.state, payload?.at); });
    // I6 (§4.3 C4): a relay release asks for a reconnect after delay_ms.
    socket_.on("relay-handoff", OnRelayHandoff_);
    socket_.on("relay-features", features => {
      bounded_lookup_ = features?.boundedLookup === true && process.env.PORTAL_SHORT_LOOKUP !== "0";
      relay_input_ack_ = features?.inputAck === true;
    });
    socket_.on("update", (p) => {
      // relay sends payload {id, seq, createdAt, body}; tolerate either
      // shape — if p has .body use that, else treat p as the body itself.
      const body = p?.body ?? p;
      OnUpdate_(body);
    });
    socket_.on("ephemeral", (p) => OnEphemeral_(p));
    socket_.on("disconnect", (r) => {
      connected_ = false;
      bounded_lookup_ = false;
      relay_input_ack_ = false;
      for (const mid of recovery_timers_.keys()) ClearRecovery_(mid);
      read_policy_.reset();
      lists_.reset();
      // No relay, no path to any node: the last round trips are void.
      for (const folded of folded_.values()) folded.rtt_ms = null;
      for (const c of clients_) SendToBrowser_(c.ws,{type:"node-link-state",offline:true});
      SendLinkStates_();
      connect_gen_ += 1; // aborts any in-flight replay pass for this link
      net_warn_.Warn_("disconnected", `[node-view-consumer] relay disconnected: ${r}`);
      // A relay-handoff owns the reconnect: its timer fires after delay_ms.
      if (!handoff_pending_) RetryViewer_();
    });
    // attach-overhaul §6.1:engine "handshake" 监听挂臂(try/catch 包裹——
    // fake socket / 旧版 socket.io-client 无 .io.engine 时零影响)。
    // 三个钩点全覆盖:Start 时(同步,engine 可能已存在)、socket "connect"
    // (首连 + 每次 socket.io 自动重连都触发,此时 engine 已就绪)、Manager
    // "reconnect"。幂等:新 engine 挂新监听,旧 engine 已废弃。每次重连
    // relay 重发 open 包 → maxPayload 重臂。
    socket_.on("connect", ArmRelayHandshake_);
    if (!link) socket_.io?.on?.("reconnect", ArmRelayHandshake_);
    else if (!injected) socket_.connect();
    ArmRelayHandshake_();
  }

  function Stop() {
    stopped_ = true;
    startEpoch++;
    ensure_started_inflight_ = null;
    credentialHeld = false;
    link?.stop();
    untrack_?.();
    untrack_ = null;
    for (const mid of recovery_timers_.keys()) ClearRecovery_(mid);
    bounded_lookup_ = false;
    relay_input_ack_ = false;
    read_policy_.reset();
    lists_.reset();
    try {
      socket_?.removeAllListeners?.();
      socket_?.disconnect?.();
    } catch {}
    try {
      socket_?.io?.removeAllListeners?.("reconnect");
      socket_?.io?.engine?.removeAllListeners?.("handshake");
    } catch { /* best-effort cleanup */ }
    // Release the handle: EnsureStarted treats a non-null socket_ as a live
    // link and refuses to rebuild, so a Stop() that left it set would turn the
    // next login nudge into a no-op on a dead consumer.
    socket_ = null;
    armed_engine_ = null;
    relay_max_payload_ = undefined;
    // D3: clear ALL per-machine reconcile timers BEFORE clients_.clear() —
    // prevents leak across consumer rebuild (spec §4.4.2). ClearAll... is
    // a no-op when no timers are armed (e.g. Stop before any attach).
    ClearAllReconcileTimers_();
    // Dropping a browser client MUST close its ws. Clearing clients_ alone
    // leaves the socket open — the server's ping/pong keeps it alive, but no
    // frame is ever delivered again, so the node view freezes until the user
    // reloads by hand. 1012 (service restart) makes the client reconnect and
    // re-attach (RegisterBrowserWs → SendSnapshot_) to a live consumer.
    for (const c of clients_) {
      try { c.ws?.close?.(1012, "node view consumer stopped"); } catch {}
    }
    clients_.clear();
    roster_clients_.clear();
    for (const timer of link_probe_timers_.values()) clearInterval(timer);
    link_probe_timers_.clear();
    roster_listeners_.clear();
    roster_notify_queued_ = false;
    if (handoff_timer_) {
      clearTimeout(handoff_timer_);
      handoff_timer_ = null;
    }
    handoff_pending_ = release_switch_ = false;
    // A full Stop (unlike a transport retry) can precede a login takeover.
    // Invalidate membership, keys and pending per-target work before reuse.
    if (link) {
      token_ = null;
      roster_epoch_++;
      for (const id of folded_.keys()) RemoveMachine_(id, { broadcast: false });
      local_to_server_sid_.clear();
      server_sid_to_local_.clear();
      machine_seq_.clear();
      // Decrypted archive rows do not outlive the login.
      archive_reader_ = null;
      archive_pages_?.Clear();
      archive_pages_ = null;
    }
    // P1: abort in-flight replays + drop buffered/live bookkeeping.
    connected_ = false;
    connect_gen_ += 1;
    replay_pending_.clear();
    replay_abort_.clear();
    replay_needs_refresh_.clear();
    replay_buffers_.clear();
    replay_inflight_.clear();
    prewarmed_.clear();
    prewarm_pending_log_ms_.clear();
    // Bootstrap fallback bookkeeping — stop retries / page passes with the
    // consumer.
    bootstrap_last_attempt_ms_.clear();
    bootstrap_inflight_.clear();
    // P1: persist the folded watermarks (best-effort, never throws).
    try { replay_state_.Stop(); } catch {}
  }

  function SendInput(machine_id, session_id, msg) {
    if (Blocked_(machine_id)) return false;
    try {
      socket_.emit("node-input", { machineId: machine_id, sessionId: session_id, msg });
    } catch { return false; }
  }

  // The relay holds a node-input acknowledgement for 5s (contract C3); webai
  // gives up a little later so the relay's own answer, not this timer, decides.
  const INPUT_ACK_TIMEOUT_MS = 7_000;
  // Failures a resend cannot cure (contract C3 codes plus the node's own
  // "not_written"). Every other code is worth retrying once the link recovers.
  const INPUT_FINAL_CODES = new Set(["invalid_params", "target_not_found", "not_written"]);
  const INPUT_OFFLINE_FRAME = { type: "node-link-state", offline: true };

  // I8 (§4.3 C3 / C7): forward one numbered user input and resolve to the
  // frames for the ORIGINATING browser ws — the routing layer sends them, as
  // it does for SendControl_ and HistoryRequest. Never throws, never sends:
  //   {type:"input-ack", session_id, seq, client_id, stage}   relay / node took it
  //   {type:"input-ack", ..., ok:false, code, final}          not taken
  //   + {type:"error", code:"SUBMIT_NOT_DELIVERED", ...}      a submit that can
  //                                                          never be delivered,
  //                                                          so the browser
  //                                                          restores the draft
  //   []    the relay did not answer: the browser's own timer resends
  async function SendUserInput(machine_id, session_id, msg) {
    if (Blocked_(machine_id)) return [INPUT_OFFLINE_FRAME];
    const ack_frame = {
      type: "input-ack",
      session_id: msg.session_id,
      seq: msg.seq,
      client_id: msg.client_id,
    };
    const data = { machineId: machine_id, sessionId: session_id, msg };
    if (!relay_input_ack_) {
      // A relay without the acknowledgement only receives the frame; that is
      // the same guarantee the browser had before input receipts existed.
      if (SendInput(machine_id, session_id, msg) === false) return [INPUT_OFFLINE_FRAME];
      return [{ ...ack_frame, stage: "relay" }];
    }
    let answer;
    try {
      answer = await socket_.timeout(INPUT_ACK_TIMEOUT_MS).emitWithAck("node-input", data);
    } catch {
      // A link that dropped while sending is offline; a relay that merely
      // did not answer in time is not, and the browser's own timer resends.
      return Blocked_(machine_id) ? [INPUT_OFFLINE_FRAME] : [];
    }
    if (!answer || typeof answer !== "object" || typeof answer.ok !== "boolean") return [];
    if (answer.ok === true) return [{ ...ack_frame, stage: answer.stage === "relay" ? "relay" : "node" }];
    const code = typeof answer.code === "string" && answer.code ? answer.code : "node_error";
    const final = INPUT_FINAL_CODES.has(code);
    const frames = [{ ...ack_frame, ok: false, code, final }];
    if (final && msg.type === "input-submit") {
      frames.push({
        type: "error",
        code: "SUBMIT_NOT_DELIVERED",
        session_id: msg.session_id,
        submission_id: msg.submission_id ?? null,
        text: typeof msg.text === "string" ? msg.text : "",
        reason: code,
        message: "输入未能送达 —— 内容已恢复为草稿，请重试",
      });
    }
    return frames;
  }

  // Machine-scope control-plane RPC (spec §4 R1/R3 + §5.2 #2/#4). Mirrors
  // NodeApiRequest end-to-end: resolve machine DEK → no-DEK → return
  // REMOTE_OP_UNREACHABLE frame (spec §5.2 #2 F5 — explicit error, never
  // silent); encrypt `{msg}` with `EncryptNodeApiParams_` (SAME envelope as
  // node-api-request); 30s-timeout `emitWithAck("rpc-call", {method:
  // `<machineId>:node-control-request`, params})`; emitWithAck itself throwing
  // (TimeoutError/transport) → REMOTE_OP_TIMEOUT frame; otherwise return
  // `MapControlAckError_(ack, dek)` (null on case ④ success). The consumer
  // RETURNS the frame — it does NOT send it (the routing layer in
  // node-handlers.mjs sends it on the originating browser ws).
  async function SendControl_(machine_id, msg) {
    const gen = connect_gen_;
    const offline = {type:"error",code:"REMOTE_OP_UNREACHABLE",message:"node unavailable"};
    if (Blocked_(machine_id)) return offline;
    let dek;
    try {
      dek = await EnsureDekForMachine_({
        machine_id,
        server_url: base_url_,
        token: token_,
        fetch_impl,
        home_dir,
        ...IdentitySeamArgs_(machine_id),
      });
    } catch (e) {
      return {
        type: "error",
        code: "REMOTE_OP_UNREACHABLE",
        message: `dek not ready: ${e?.message || e}`,
      };
    }
    if (!dek) {
      return {
        type: "error",
        code: "REMOTE_OP_UNREACHABLE",
        message: "dek not ready (machine not registered or unseal failed)",
      };
    }
    if (gen !== connect_gen_ || Blocked_(machine_id)) return offline;
    const params = EncryptNodeApiParams_({ msg }, dek);
    if (!params) {
      return {
        type: "error",
        code: "REMOTE_OP_FAILED",
        message: "encrypt failed",
      };
    }
    let ack;
    try {
      ack = await socket_
        .timeout(30000)
        .emitWithAck("rpc-call", {
          method: `${machine_id}:node-control-request`,
          params,
        });
    } catch (e) {
      // emitWithAck throwing (TimeoutError / transport) → REMOTE_OP_TIMEOUT frame.
      return {
        type: "error",
        code: "REMOTE_OP_TIMEOUT",
        message: `rpc call failed: ${e?.message || e}`,
      };
    }
    return MapControlAckError_(ack, dek);
  }

  // I7 (2026-12-19 refactor program §4.3 C5): whether `machine_id` answers a
  // history-request in the RPC return value. Decided ONLY by the node's own
  // declaration (`caps.history_rpc` in its decrypted roster metadata). A node
  // that declares nothing keeps the node-input path — never a version-number
  // guess. `deps.history_rpc_supported` is an injectable override for tests
  // and the integration bench until nodes ship the declaration.
  function SupportsHistoryRpc_(machine_id) {
    const caps = folded_.get(machine_id)?.caps;
    return caps?.history_rpc === true || deps.history_rpc_supported?.(machine_id) === true;
  }

  // I12: a node the relay reports a state for and has no connection to.
  // Nothing can reach it: not the history RPC — the relay holds it open with
  // nothing to answer — and not a node-input frame either, which the relay
  // would accept inside the grace window. A relay that reports no state
  // (older than I3) leaves both paths as they were.
  function NodeHasNoConnection_(machine_id) {
    const state = folded_.get(machine_id)?.state;
    return typeof state === "string" && state !== "online" && state !== "ready";
  }

  // One in-flight page per (machine, session, agent). Keyed per connection
  // generation too — a call issued before a relay reconnect must not swallow
  // the retry after it. Each entry is { page, call }: a request for the page
  // already in flight (another viewer of the same session) shares the call but
  // gets the answer stamped with ITS OWN request_id, so no browser drops a
  // page as stale; a request for a different page waits for the node's slot.
  const history_inflight_ = new Map();
  // I12: reads the session archives on the relay, and answers history
  // requests from what was read. Both hold decrypted session rows in memory
  // only, which is why a login change drops them.
  let archive_reader_ = null;
  let archive_pages_ = null;

  // History paging over the ack'd RPC (C5). Resolves to exactly one of:
  //   { reply, request_id }            the node answered in the RPC return value
  //   { dropped: true }                the node accepted and silently dropped it
  //   { replied_via_event: true }      receipt only — the answer comes on the
  //                                    node-event channel (the node's bridge
  //                                    was not asked to capture it)
  //   { legacy_sent: true }            sent on the node-input path (unsupported
  //                                    node, or a page above the RPC size cap)
  //   { offline: true } | { timeout: true } | { failed: true }
  // Never throws: the routing layer maps the outcome to frames.
  function HistoryRequest(machine_id, msg) {
    const key = `${connect_gen_}\u0000${machine_id}\u0000${msg?.session_id ?? ""}\u0000${msg?.agent_id ?? ""}`;
    const request_id =
      typeof msg?.request_id === "string" && msg.request_id.length > 0
        ? msg.request_id
        : randomUUID();
    const page = `${msg?.cursor ?? ""}\u0000${msg?.anchor_id ?? ""}\u0000${msg?.agent_ev_floor ?? ""}`;
    const current = history_inflight_.get(key);
    if (current?.page === page) {
      return current.call.then((outcome) =>
        outcome?.reply ? { ...outcome, request_id } : outcome,
      );
    }
    const run = () => _HistoryRequest_(machine_id, { ...msg, request_id });
    const call = (current ? current.call.then(run) : run()).finally(() => {
      if (history_inflight_.get(key)?.call === call) history_inflight_.delete(key);
    });
    history_inflight_.set(key, { page, call });
    return call;
  }

  // The node-input path answers on the session-wide node-event channel, and
  // every browser viewing the session receives every such reply. A reply
  // carrying ANOTHER viewer's request_id would be dropped by that viewer as
  // stale (ws-store IsStaleHistoryReply_), so the legacy frame carries no
  // request_id — its reply is applied by all viewers, as before I7.
  function LegacyHistorySend_(machine_id, msg) {
    const { request_id: _omitted, ...legacy } = msg ?? {};
    return SendInput(machine_id, msg?.session_id ?? null, legacy) === false
      ? { offline: true }
      : { legacy_sent: true };
  }

  // I12 (§5): the node first. When it cannot be asked — it is away, or the
  // relay has no connection to it — the same request is answered from the
  // session's archive on the relay. That answer always carries a reply: the
  // page, or the reason that says the rest needs the node.
  async function _HistoryRequest_(machine_id, msg) {
    const outcome = await NodeHistoryRequest_(machine_id, msg);
    if (!outcome?.offline) return outcome;
    return ArchiveHistoryRequest_(machine_id, msg);
  }

  async function ArchiveHistoryRequest_(machine_id, msg) {
    const needed = () => ({ reply: NodeRequiredReply_(msg), request_id: msg.request_id });
    const relay_sid = GetServerSessionId(msg?.session_id);
    if (!relay_sid) return needed();
    let dek = null;
    try {
      dek = await EnsureDekForMachine_({
        machine_id,
        server_url: base_url_,
        token: token_,
        fetch_impl,
        home_dir,
        ...IdentitySeamArgs_(machine_id),
      });
    } catch {
      dek = null;
    }
    if (!dek) return needed();
    archive_reader_ ??= NewArchiveHistoryReader({ server_url: base_url_, get_token: async () => token_, fetch_impl });
    archive_pages_ ??= NewArchiveHistoryPages();
    const started = performance.now();
    const outcome = await archive_pages_.Answer({
      relay_sid,
      msg,
      scope: machine_id,
      read: (sid, before, options) => archive_reader_.Read(sid, before, ARCHIVE_READ_BATCH, { dek, scope: machine_id, ...options }),
    });
    if (outcome.timeout) {
      // Still reading: silent, like a slow node. The browser's own timeout
      // brings the request back, and what was read is already loaded.
      LinkMetric("history.archive.slow", performance.now() - started);
      return { timeout: true };
    }
    if (outcome.dropped) return { dropped: true };
    if (outcome.code) net_warn_.Warn_(`archive_${outcome.code}`, `[node-view-consumer] history from the archive needs the node (${outcome.code}): ${relay_sid}`);
    LinkMetric(outcome.source === "archive" ? "history.archive.page" : "history.archive.node_required", performance.now() - started);
    // `may_be_stale` (an agent's latest page from the archive) is for the
    // routing layer, which tells the browser where the page came from.
    return outcome.may_be_stale === true
      ? { reply: outcome.reply, request_id: msg.request_id, may_be_stale: true }
      : { reply: outcome.reply, request_id: msg.request_id };
  }

  async function NodeHistoryRequest_(machine_id, msg) {
    // Neither path can reach such a node: the relay would hold the RPC open
    // with nothing to answer it.
    if (NodeHasNoConnection_(machine_id)) return { offline: true };
    if (!SupportsHistoryRpc_(machine_id)) return LegacyHistorySend_(machine_id, msg);
    if (Blocked_(machine_id)) return { offline: true };
    let dek;
    try {
      dek = await EnsureDekForMachine_({
        machine_id,
        server_url: base_url_,
        token: token_,
        fetch_impl,
        home_dir,
        ...IdentitySeamArgs_(machine_id),
      });
    } catch {
      dek = null;
    }
    // No usable DEK: the RPC path cannot seal its params, so this request
    // takes the node-input path — the same path an unsupported node uses.
    if (!dek) return LegacyHistorySend_(machine_id, msg);
    const request_id = msg.request_id;
    const params = EncryptNodeApiParams_({ type: "history-request", request_id, msg }, dek);
    if (!params) return { failed: true };
    let ack;
    try {
      // Strictly under the browser's 10s reply timeout (session-history-store
      // HISTORY_TIMEOUT_MS): the browser's retry comes after its 5s cooldown,
      // by which time this slot is free and the retry is a fresh call. (Relay's
      // own 30s RPC timeout never gets to decide.)
      ack = await socket_
        .timeout(HISTORY_RPC_TIMEOUT_MS)
        .emitWithAck("rpc-call", {
          method: `${machine_id}:node-control-request`,
          params,
        });
    } catch (e) {
      return { timeout: e?.name === "TimeoutError" };
    }
    if (!ack || typeof ack !== "object") return { failed: true };
    if (ack.ok === false) {
      // The node's bridge refuses a request as a bare {ok:false, error:reason}
      // envelope (no `code`): a busy chain is a wait, not an offline node.
      if (ack.error === "history_in_flight") return { timeout: true };
      if (ack.code === "not_available" || (!ack.code && !ack.error)) return { offline: true };
      if (ack.code === "timeout" || ack.code === "target_disconnected") return { timeout: true };
      return { failed: true };
    }
    if (ack.ok !== true) return { failed: true };
    // A bare receipt means the node dispatched the request WITHOUT capturing
    // the answer for the RPC return value: its bridge publishes the reply as a
    // node-event, exactly like the node-input path. Resending here would
    // deliver the page twice.
    if (!("result" in ack)) return { replied_via_event: true };
    const decoded = DecryptNodeEventContent_(ack.result, dek);
    if (!decoded || typeof decoded !== "object") return { failed: true };
    if (decoded.ok !== true) {
      if (decoded.error === "PAYLOAD_TOO_LARGE") return LegacyHistorySend_(machine_id, msg);
      if (decoded.error === "TIMEOUT" || decoded.error === "history_in_flight") return { timeout: true };
      return { failed: true };
    }
    if (!("result" in decoded)) return { replied_via_event: true };
    if (decoded.result === null || decoded.result === undefined) return { dropped: true };
    if (typeof decoded.result !== "object") return { failed: true };
    return { reply: decoded.result, request_id };
  }

  // recovery: the read is the one that decides whether a node behind the
  // back-off is back; it uses the unified liveness budget (issue #116).
  // read_kind: what the read is for, told to the relay as `readKind` (relay
  // issue #5): "user" (the default), "auto" (the consumer's own background
  // follow-up reads), "health" (the link probe) or "recovery" (a read that
  // decides whether a node behind the back-off is back).
  function NodeApiRequest(machine_id, { method, path, body, deadline, signal, recovery = false, read_kind = "user", headers = null }) {
    const budget = bounded_lookup_ && body == null && ReadBudget(method,path);
    const gen = connect_gen_;
    const socket = socket_;
    const current = () => gen === connect_gen_ && !stopped_ && !tombstones_.has(machine_id) &&
      socket && socket_ === socket && socket.connected !== false;
    if (!current()) return Promise.resolve({ok:false,code:"lookup_unavailable",error:"relay_unavailable"});
    if (!budget) {
      // During rollback an old Relay still needs a real target ACK to lift
      // the reconnect barrier. Use its original discovery and ACK budgets.
      if (!bounded_lookup_ && read_policy_.offline(machine_id) && method === "GET" && path === "/api/health" && body == null) {
        return read_policy_.read(machine_id, path, (valid, mark_sent) =>
          DispatchApi_(machine_id, method, path, body, () => current() && valid(), performance.now() + 30000, read_kind, headers, mark_sent),
          performance.now() + 30000, signal);
      }
      if (read_policy_.offline(machine_id)) return Promise.resolve({ok:false,code:"not_available",error:"node_unavailable"});
      return DispatchApi_(machine_id, method, path, body, () => current() && !read_policy_.offline(machine_id), undefined, read_kind, headers);
    }
    const until = Math.min(deadline ?? Infinity, performance.now() + (recovery ? RecoveryMs_() : budget));
    const start = performance.now();
    const group = ReadGroup(method, path);
    return read_policy_.read(machine_id,path,(valid, mark_sent) =>
      DispatchApi_(machine_id,method,path,body,() => current() && valid(),until,read_kind,headers,mark_sent),until,signal).then(result => {
        if (result.code === "timeout" && !signal?.aborted) {
          const ms = performance.now() - start;
          LinkMetric(`read.${group}.deadline`, ms);
          // The kind is its own dimension (user vs auto vs recovery); a health
          // probe's kind equals its group, so the same name is not counted twice.
          if (`read.${read_kind}.deadline` !== `read.${group}.deadline`) LinkMetric(`read.${read_kind}.deadline`, ms);
        }
        return result;
      });
  }

  // headers: the forwardable ones only (node-api-headers.mjs), when the proxy was asked to forward any — none for
  // every other caller, so their envelope stays byte-identical.
  async function DispatchApi_(machine_id, method, path, body, current, deadline, read_kind = "user", headers = null, mark_sent) {
    const group = deadline && ReadGroup(method, path);
    const start = performance.now();
    let sent;
    try {
      const dek = await EnsureDekForMachine_({
        machine_id,
        server_url: base_url_,
        token: token_,
        fetch_impl,
        home_dir,
        ...IdentitySeamArgs_(machine_id),
      });
      if (group) LinkMetric(`read.${group}.dek`, performance.now() - start);
      if (!current()) return {ok:false,error:"relay_unavailable",code:"lookup_unavailable"};
      if (!dek) return { ok: false, error: "no_dek" };
      // issue #36: normalize an absent body (null/undefined) to a MISSING body
      // key before encryption. B's node-api-request handler JSON.stringify's
      // any present body — a literal null crossed the wire as the string
      // "null", turned every proxied GET into a GET-with-body, and undici
      // rejects that (fetch_failed: agents/providers/browse-dir were 100% dead
      // through the portal read path). Single choke point — every caller is
      // covered here (routes/node-api.mjs GET branch passes null; boot-time
      // GET callers omit body entirely).
      const req_params = (body == null) ? { method, path } : { method, path, body };
      if (group) req_params.measure = true;
      // The forwardable headers only (node-api-headers.mjs) — none for every existing caller, so their
      // envelope stays byte-identical; the target node filters with the same rule.
      const fwd = PickForwardedHeaders(path, headers);
      if (Object.keys(fwd).length > 0) req_params.headers = fwd;
      const transfer = deadline && bounded_lookup_ && body == null && IsListRead(method, path);
      if (transfer) req_params.list_transfer = 1;
      // Session and agent snapshots dominate uplink bytes. Keep smaller
      // metadata reads independent, including the model catalog.
      const bulk = transfer && (path === "/api/sessions" || path === "/api/agents");
      function requestPart(request) {
        return bulk ? lists_.run(machine_id, deadline, () => sendPart(request)) : sendPart(request);
      }
      async function sendPart(request) {
        if (!current()) return { ok: false, code: "lookup_unavailable", error: "relay_unavailable" };
        const params = EncryptNodeApiParams_(request, dek);
        if (!params) return { ok: false, error: "encrypt_failed" };
        const remaining = deadline ? Math.floor(deadline - performance.now()) : 30000;
        if (remaining < 150) return {ok:false,error:"timeout",code:"timeout",not_sent:true};
        const transport = socket_.timeout(remaining);
        sent ??= performance.now();
        const pending_ack = transport.emitWithAck("rpc-call", {
          method: `${machine_id}:node-api-request`,
          params,
          ...(deadline ? { lookupBudgetMs: Math.min(750,remaining-50) } : {}),
          // relay issue #5: how much longer this caller waits, counted from
          // now, less the answer's way back. Only with bounded lookup, which
          // is when the relay reads these fields (relay MR !91); a relay
          // without it ignores them. It can only shorten the relay's wait.
          ...(deadline && bounded_lookup_ ? { waitBudgetMs: Math.max(100, remaining - 100), readKind: read_kind } : {}),
        });
        mark_sent?.();
        const ack = await pending_ack;
        if (!current()) return {ok:false,error:"relay_unavailable",code:"lookup_unavailable"};
        if (!ack?.ok) return { ok: false, error: ack?.error || "rpc_failed", ...(ack?.code ? {code:ack.code} : {}) };
        return DecryptNodeEventContent_(ack.result, dek);
      }
      const first = await requestPart(req_params);
      const decoded = transfer && first?.list_part
        ? await ReceiveList(first, cursor => requestPart({ list_next: { path, ...cursor } }))
        : first;
      if (transfer && !current()) return { ok: false, code: "lookup_unavailable", error: "relay_unavailable" };
      if (group && decoded && typeof decoded === "object") {
        const elapsed = decoded.bridge_ms;
        if (Number.isSafeInteger(elapsed) && elapsed >= 0 && elapsed <= 30000) {
          LinkMetric(`read.${group}.target`, elapsed);
          read_target_hists_[group]?.Observe_(elapsed);
        }
        delete decoded.bridge_ms;
      }
      return decoded ?? { ok: false, error: "decrypt_failed" };
    } catch (e) {
      // Only a read that ran out of its time says so: the read policy takes
      // a liveness read's timeout as the node not answering, and an error
      // from elsewhere must not be counted as that. socket.io-client's ack
      // timeout is an ordinary Error with this message, not a TimeoutError.
      const timed_out = e?.name === "TimeoutError" || e?.message === "operation has timed out";
      return {
        ok: false,
        error: timed_out ? "timeout" : "node_api_failed",
        ...(deadline ? {code: timed_out ? "timeout" : "node_api_failed"} : {}),
      };
    } finally {
      if (group && sent !== undefined) LinkMetric(`read.${group}.ack_wait`, performance.now() - sent);
    }
  }

  // Prewarm (2026-11-11-webai-ux-perf §4.1): fold replay + authoritative
  // refresh for machines the user is likely to open next, WITHOUT a browser
  // attach. The portal pool calls this after a roster fetch; the payoff is a
  // first snapshot that already carries the full session list when the user
  // actually clicks, instead of "attach, then replay from zero".
  //
  // Bounded by the caller (top-N) and by prewarmed_ here. Fire-and-forget:
  // never throws, never affects the roster response. Pre-connect calls park in
  // replay_pending_ (EnsureMachineReplay_ is connect-gated) and are consumed by
  // OnConnect_; the refresh attempt fails silently and the later attach's
  // SendSnapshot_ re-triggers it (TTL-gated).
  // One completion log line per prewarmed machine (spec §4.1 step 6). Never
  // throws — logging must not be able to poison the fire-and-forget path.
  function LogPrewarmDone_(machine_id, result, t0) {
    try {
      console.log(
        `[node-view-consumer] prewarm done machine=${machine_id} ` +
          `applied=${result?.applied ?? 0} ms=${Date.now() - t0}`,
      );
    } catch {}
  }

  function PrewarmMachines(machine_ids) {
    try {
      if (!Array.isArray(machine_ids)) return;
      for (const machine_id of machine_ids) {
        try {
          if (typeof machine_id !== "string" || machine_id.length === 0) continue;
          if (tombstones_.has(machine_id) || prewarmed_.has(machine_id)) continue;
          prewarmed_.add(machine_id);
          const t0 = Date.now();
          // An undefined result means EnsureMachineReplay_ returned its
          // connect-gated no-op (machine parked in replay_pending_); log from
          // OnConnect_ when the parked replay actually runs instead of
          // reporting a premature applied=0.
          EnsureMachineReplay_(machine_id)
            .then((r) => {
              if (r === undefined) prewarm_pending_log_ms_.set(machine_id, t0);
              else LogPrewarmDone_(machine_id, r, t0);
            })
            .catch(() => {});
          AuthoritativeRefresh_(machine_id).catch(() => {});
        } catch {}
      }
    } catch {}
  }

  function RegisterBrowserWs(ws, machine_id) {
    try {
      clients_.add({ ws, machine_id });
      // D3: arm the per-machine reconcile timer on first attach. Idempotent —
      // skip if already armed. The timer is the last-resort fallback for
      // "missed one event, stuck forever" (B restart / relay drop / A-side WS
      // segment drop). Tick = AuthoritativeRefresh_ (TTL-gated). Per spec
      // §4.4.2. Before SendSnapshot_ so even a snapshot failure still arms the
      // reconcile fallback.
      EnsureReconcileTimer_(machine_id);
      try {
        ws?.on?.("close", () => UnregisterBrowserWs(ws));
      } catch {}
      SendSnapshot_(ws, machine_id);
      // A browser that was reconnecting missed whatever the relay pushed
      // meanwhile; refresh the roster now rather than on the next poll. A
      // retired machine is the exception: attaching to one must ask the
      // relay nothing (machine-retention §5.2.3).
      if (!tombstones_.has(machine_id)) {
        try { void RefreshMachines_().catch(() => {}); } catch {}
      }
      SendLinkState_(machine_id);
      EnsureLinkProbe_(machine_id);
      if (Blocked_(machine_id)) {
        SendToBrowser_(ws,{type:"node-link-state",offline:true});
        ScheduleProbe_(machine_id);
      }
      // P1: first browser for this machine triggers the machine-scoped,
      // fold-only replay (connect-gated: attach-before-connect pends until
      // OnConnect_). Snapshot above is the immediate first paint; the replay
      // completion emits a follow-up list.
      EnsureMachineReplay_(machine_id).catch(() => {});
    } catch (e) {
      console.warn("[node-view-consumer] RegisterBrowserWs error:", e?.message || e);
    }
  }

  function UnregisterBrowserWs(ws) {
    try {
      // Capture affected machine_ids BEFORE/while deleting — one ws may attach
      // to one machine per clients_ entry. Per spec §4.4.2: only clear the
      // timer when the LAST browser for that machine detaches (keeps the
      // timer alive across rapid reconnect / tab swap).
      const affected = new Set();
      for (const c of clients_) {
        if (c.ws === ws) {
          affected.add(c.machine_id);
          clients_.delete(c);
        }
      }
      roster_clients_.delete(ws);
      for (const mid of affected) MaybeClearReconcileTimer_(mid);
      for (const mid of affected) {
        if (!HasViewer_(mid)) {
          StopLinkProbe_(mid);
          BumpViewGen_(mid);
        }
      }
    } catch {}
  }

  function GetServerSessionId(local_sid) {
    return local_to_server_sid_.get(local_sid);
  }

  // Only for the in-process roster rollup. This also covers pre-telemetry
  // daemons. Never derive authorization from a self-reported version.
  function VersionGroup(id) {
    const row = folded_.get(id);
    const version = row?.server_version;
    if (!row?.metadata_seen || row.dek_pending || !/^1\.0\.\d{1,5}$/.test(version)) return "unknown";
    const patch = Number(version.slice(4));
    return patch < 139 ? "older" : patch <= 140 ? "recovery" : "newer";
  }

  function GetMachineStatus() {
    const out = {};
    for (const [mid, folded] of folded_) {
      // Roster visibility gate (2026-11-10 phantom-node fix): a machine row
      // that has NEVER published a DEK can never be decrypted by any viewer
      // — rendering it as a node only produces a dead-end "node <uuid>" entry
      // stuck on 「等待解密」 forever (portal viewer identity rows are
      // registered metadata-only). `has_dek === false` is set only by a
      // successful roster refresh, so unknown (ephemeral-only) entries are
      // unaffected; rows whose envelope exists but is not yet unsealable
      // (dek_pending, rewrap in flight) stay visible and heal on their own.
      // Single choke point for BOTH the local /api/node-list roster and the
      // portal GetMachineList roster (portal-consumer-pool reads this map).
      if (folded.has_dek === false) continue;
      out[mid] = {
        online: folded.online,
        last_seen: folded.last_seen,
        display_name: folded.display_name,
        state: folded.state ?? null,
        rtt_ms: folded.rtt_ms ?? null,
      };
    }
    return out;
  }

  // MR-2 portal v2: portal consumer pool idle-reap gate. Returns the count of
  // browser ws currently attached (across all machines). Zero = no viewer =
  // safe to reap. Mirrors clients_.size directly — no bookkeeping state.
  function CountBrowsers() {
    return clients_.size + roster_clients_.size;
  }

  // The same three segments a `link-state` frame carries, for callers that
  // ask rather than listen (a node list or a diagnostics route).
  function GetLinkState(machine_id) {
    return folded_.has(machine_id) ? LinkStateOf_(machine_id) : null;
  }

  // Issue #116: what a diagnostics route reads from this consumer. Per
  // consumer (one identity), never across identities.
  function GetLinkDiagnostics() {
    const machines = {};
    for (const mid of folded_.keys()) {
      const f = folded_.get(mid);
      machines[mid] = {
        link: LinkStateOf_(mid),
        rtt_ms: f.rtt_ms ?? null,
        offline_causes: { ...(offline_causes_.get(mid) ?? { not_available: 0, health_timeout: 0, other: 0 }) },
      };
    }
    const read_targets = {};
    for (const [group, hist] of Object.entries(read_target_hists_)) read_targets[group] = hist.Snapshot_();
    return { machines, read_targets };
  }

  function _TestState() {
    return {
      last_node_seq_,
      // P1: per-machine folded cursors (read-only view).
      machine_seq: Object.fromEntries(
        [...machine_seq_].map(([mid, st]) => [mid, { ...st }]),
      ),
      connected: connected_,
      replay_inflight: [...replay_inflight_.keys()],
      replay_pending: [...replay_pending_],
      machine_ids: [...folded_.keys()],
      server_map_size: server_sid_to_local_.size,
      clients: clients_.size,
      // machine-retention §8.2 read-only seam: prove per-machine caches and
      // tombstone state after a delete-machine without poking internals.
      tombstones: [...tombstones_],
      session_list_cache_keys: [...session_list_cache_.keys()],
      provider_list_cache_keys: [...provider_list_cache_.keys()],
      // 2026-11-10 live-loss observability: cumulative silent-drop totals for
      // the new-message path (missing sid map / missing DEK / decrypt fail).
      drop_counts: { ...drop_counts_ },
      // Prewarm bookkeeping (read-only view): machines warmed ahead of attach.
      prewarmed: [...prewarmed_],
    };
  }

  return {
    Start,
    Stop,
    SendInput,
    SendUserInput,
    SendControl_,
    HistoryRequest,
    SupportsHistoryRpc: SupportsHistoryRpc_,
    NodeApiRequest,
    HasShortLookup: () => bounded_lookup_,
    RegisterBrowserWs,
    UnregisterBrowserWs,
    RegisterRosterBrowserWs,
    SendToBrowsers,
    OnRosterChange,
    GetLinkState,
    GetLinkDiagnostics,
    PrewarmMachines,
    GetServerSessionId,
    GetMachineStatus,
    VersionGroup,
    CountBrowsers,
    // attach-overhaul §6.1: relay 握手 maxPayload → 安全信封上限(见
    // GetRelayMaxEnvelopeBytes_ 注释)。
    GetRelayMaxEnvelopeBytes_,
    // MR-2 portal v2: public awaitable — portal /api/node-list awaits one
    // roster refresh so the list is immediately readable on request.
    RefreshMachines: RefreshMachines_,
    IsRosterCurrent: proof => !stopped_ && proof?.gen === connect_gen_ && proof?.epoch === roster_epoch_,
    // Spec 2026-11-24-login-immediate-node-visible §4.4: retryable start for
    // the loopback login nudge (Start is a one-shot that fails without a token).
    EnsureStarted,
    HoldCredential,
    ReplaceCredential,
    ResumeCredential,
    _TestState,
  };
}
