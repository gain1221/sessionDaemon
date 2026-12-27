// web/server/ws/node-input-bridge.mjs
//
// B-side reverse-input bridge (cross-node-access m2-t6c). Remote browser
// input arriving on B's relay-machine-client as socket event "node-input"
// is dispatched here via RMC.DispatchInput(machineId, sessionId, msg) →
// NewVirtualConnectionManager_().DispatchInput(...). The manager turns each
// remote (sessionId) into a VirtualConnection_ (web/server/services/
// virtual-connection.mjs, m2-t4) and feeds the msg into B's EXISTING WS
// handlers — the same code path local browser input takes (zero new
// business logic). Handler replies flow back through the virtual ws.send()
// → on_send → _RouteReply_ → ctx.machine_client.PublishNodeEvent, which
// forwards them as opaque node-events to the remote viewer (A's consumer,
// m2-t6b, re-emits whatever it decrypts).
//
// Why the registry is assembled locally instead of imported from
// connection.mjs: WS_HANDLERS in connection.mjs is a module-local const,
// not exported. Replicating the assembly here keeps the handler surface
// identical to local browser input without forcing a refactor of
// connection.mjs (which has its own contract test pins).
//
// Reply routing note: reply types (session-snapshot / history-reply /
// dialog-state / error / team-list-snapshot / etc.) are intentionally NOT
// in NODE_EVENT_TYPES. The whitelist lives in node-mirror.mjs, which this
// file MUST NOT import (it would re-apply the same filter we're bypassing).
// The bridge intentionally calls PublishNodeEvent directly: only virtual-
// connection replies ever take this path, so local WsSend unicast (still
// subject to the whitelist) never pollutes the relay DB.
//
// Session-less control messages (③-1 + spec §4 R3): a remote browser's
// machine-scope control message (the 7-type MACHINE_SCOPE_CONTROL_TYPES
// superset in protocol.mjs — session-create / session-restore / team-create /
// team-task-create / update-status / update-install-now / update-defer)
// carries NO session_id. DispatchInput pools those under a per-origin-machine
// key ("machine:<machine_id>") — session-scoped entries keep their session_id
// keys — and feeds them into the SAME handler surface, so remote new-session
// lands in the same HandleSessionCreate → SpawnSession pipeline as a local
// one. Replies route back with session_id null; _RouteReply_ resolves the
// id from the reply payload where present. The `session_id == null &&`
// condition is preserved so a machine-scope type arriving WITH a non-null
// session_id still pools under session_id (byte-identical to v1).
//
// The 7-type superset is the B-side RPC control-plane trust boundary
// (spec §4 R2). SESSIONLESS_CLIENT_TYPES remains a strict subset — it is
// still the trust boundary for the RMC node-input listener guard (which
// never expands its own session-less surface); only the B-side RPC control
// plane routes the superset's extra types (session-restore / team-task-create
// / update-install-now / update-defer) session-less through this bridge.
//
// Return contract (spec §4 R2): DispatchInput returns a typed outcome —
//   {accepted: true}                     — dispatched through the handler surface
//   {accepted: false, reason: "invalid_shape"}        — bad machine_id / msg shape
//   {accepted: false, reason: "session_required"}     — G1 type with no session_id
//   {accepted: false, reason: "unknown_control_type"} — well-formed type, no handler
// The existing RMC node-input listener path (relay-machine-client.mjs:1659)
// ignores the return value (bare expression statement). The B-side RPC control
// plane (_HandleRpcRequest case "node-control-request" in relay-machine-client.mjs)
// returns the outcome to A as {ok:true} (accepted) or {ok:false, error: reason}
// (rejected) — the same envelope shape node-api-request uses.
//
// identity_email (portal v2 MR-2 §5.3 — node-input-bridge keyed by user
// identity): an OPTIONAL 4th positional parameter on DispatchInput. When a
// portal runs multiple authenticated viewers through a SINGLE shared
// VirtualConnectionManager (a future wiring path), every pool key is
// prefixed with "<identity_email>::" so per-user entries never collide
// (and a sibling's virtual ws is never reused across users). Defaults to
// null — null AND undefined both collapse to the v1 key, byte-identical, so
// today's only caller (relay-machine-client.mjs:1644, which passes 3 args) is
// a no-op on wiring day-zero. The seam is reserved for portal wiring that
// threads the authenticated viewer email through to the bridge; non-portal /
// single-user paths keep the v1 behavior verbatim. identity_email is a POOL
// KEY dimension only — it never enters _RouteReply_ or PublishNodeEvent,
// which keep routing by (machine_id, session_id) exactly as before.
//
// opts (I7 §4.3 C5): an OPTIONAL 5th positional parameter `{ history_result:
// true }`. Only the B-side RPC control plane passes it (relay-machine-client.mjs
// case "node-control-request"), for a history-request whose answer must come
// back in the RPC return value. Without it a history-request takes the legacy
// route: handler reply → PublishNodeEvent, bare {accepted:true} outcome.
//
// input receipts (I8 §4.3 C3 / C7): `DispatchInputWithAck(machine_id,
// session_id, msg, { ack })` is the entry the machine client uses for a
// `node-input` that the relay is waiting for an answer to. A numbered user
// input (`input` / `input-submit` carrying `client_id` + `seq`) is answered
// once its terminal write is known: `{ok:true}` after the bytes are in the
// PTY, `{ok:false, code}` when they were not. The handler surface is
// unchanged and returns nothing about the write, so the bridge hands the
// handler a ctx whose `pty_manager.Write` and `wake_submits.QueueSubmit_`
// record what happened for this session and otherwise delegate untouched.
// A resend of a (client_id, session_id, seq) is never written twice: a
// completed receipt replays its answer, a running one shares it.

import { Buffer } from "node:buffer";
import { MSG, MACHINE_SCOPE_CONTROL_TYPES } from "../protocol.mjs";
import {
  HandleSessionCreate, HandleSessionStop, HandleSessionDelete,
  HandleSessionSwitch, HandleSessionActivate, HandleSessionRestore,
  HandleSessionRename, HandleHistoryRequest,
} from "./session-handlers.mjs";
// D3(spec 2026-09-23 §4)agent-reconcile-request handler。独立 import 语句:
// 既有 import 块被 ws-history-registration.test.mjs 精确钉(协同不翻转),
// 同 module 双 import 是合法 ESM,保持既有钉零改。
import { HandleAgentReconcile } from "./session-handlers.mjs";
import { INPUT_HANDLERS } from "./input-handlers.mjs";
import { TEAM_HANDLERS } from "./team-handlers.mjs";
import { AUTO_UPDATE_HANDLERS } from "./auto-update-handlers.mjs";
import { UI_PREFS_HANDLERS } from "./ui-prefs-handlers.mjs";
import { WHEEL_DEBUG_HANDLERS } from "./wheel-debug-handlers.mjs";
import { SHELL_HANDLERS } from "./shell-handlers.mjs";
import { NewVirtualConnection_ } from "../services/virtual-connection.mjs";

const CLEANUP_DELAY_DEFAULT_MS = 5_000;
const IDLE_SWEEP_INTERVAL_MS = 10 * 60 * 1000; // 10 min
const IDLE_TTL_MS = 30 * 60 * 1000; // 30 min

// I7 (2026-12-19 refactor program §4.3 C5): a history-request that arrives on
// the ack'd RPC `<machineId>:node-control-request` is answered in the RPC's
// return value (`history_result` on the accepted outcome) instead of the
// deduped node-event channel. The reply is one history-reply frame whose
// serialized size must stay well inside relay's 16MB single-frame limit (the
// frame is encrypted and base64'd on the way back, ~1.4x). A page above this
// cap answers PAYLOAD_TOO_LARGE and the caller resends it on the node-input
// path, so the paging contract (≤50 messages per page) is never trimmed.
export const HISTORY_RPC_RESULT_MAX_BYTES = 4 * 1024 * 1024;

// A capture whose handler neither sends a history-reply nor settles releases
// its slot on this timer, so a stuck read can never pin the session's slot.
// Longer than the caller's own RPC budget (8s, node-view-consumer.mjs) — the
// caller is the one that gives up first; this only reclaims the node's slot.
export const HISTORY_CAPTURE_TIMEOUT_MS = 12_000;

const ACKED_INPUT_TYPES = new Set([MSG.INPUT, MSG.INPUT_SUBMIT]);
// One receipt per (client_id, session_id, seq). A browser resends an input
// until it is answered, so a receipt must outlive any plausible resend: the
// store is bounded by dropping the oldest, and the idle sweep drops those
// older than the TTL.
export const INPUT_RECEIPTS_MAX = 4096;
export const INPUT_RECEIPTS_TTL_MS = 30 * 60 * 1000;

function IsNumberedInput_(msg) {
  return ACKED_INPUT_TYPES.has(msg.type) &&
    typeof msg.client_id === "string" && msg.client_id.length > 0 &&
    typeof msg.seq === "number" && Number.isInteger(msg.seq);
}

function InputReceiptKey_(msg, session_id) {
  return `${msg.client_id}\u0000${session_id}\u0000${msg.seq}`;
}

// What one pty_manager.Write means for the receipt. The real manager resolves
// {ok} once the block is fully in the terminal and returns undefined when
// there is no terminal (a fake term without an fd also returns undefined, so
// liveness decides that case).
function _WriteOutcome_(ret, pty_manager, session_id) {
  if (ret && typeof ret.then === "function") {
    return Promise.resolve(ret).then(
      (res) => (res && res.ok === false ? "failed" : "written"),
      () => "failed",
    );
  }
  return ret === undefined && pty_manager.IsAlive(session_id) === false ? "failed" : "written";
}

// A submit's delivery outcome ({ok, reason}) reduced to what the receipt
// needs. An empty submit is a no-op the node accepted, not a lost input.
function _SubmitOutcome_(ret) {
  return Promise.resolve(ret).then(
    (res) => (res && res.ok === false && res.reason !== "empty" ? res : "ok"),
    (error) => ({ ok: false, reason: "exception", error }),
  );
}

function _TracedCtx_(ctx, session_id, trace) {
  const pty_manager = ctx?.pty_manager;
  const wake = ctx?.wake_submits;
  const serial = ctx?.submit_serial;
  if (!pty_manager && !wake && !serial) return ctx;
  const traced = { ...ctx };
  if (typeof pty_manager?.Write === "function") {
    // Prototype delegation keeps every other method on the real manager and
    // leaves the stored ctx untouched.
    const traced_pty = Object.create(pty_manager);
    traced_pty.Write = (id, data) => {
      const ret = pty_manager.Write(id, data);
      if (id === session_id) trace.writes.push(_WriteOutcome_(ret, pty_manager, session_id));
      return ret;
    };
    traced.pty_manager = traced_pty;
  }
  if (typeof wake?.QueueSubmit_ === "function") {
    traced.wake_submits = {
      ...wake,
      QueueSubmit_: (sid, item) => {
        const ret = wake.QueueSubmit_(sid, item);
        if (sid === session_id && ret?.ok === true) trace.queued = true;
        return ret;
      },
    };
  }
  if (typeof serial?.Enqueue_ === "function") {
    // The input-submit handler only starts the delivery: its bytes go out
    // when the session's submit chain and startup waits allow, possibly
    // after the handler has returned. The chain's promise carries the
    // delivery's own outcome.
    traced.submit_serial = {
      ...serial,
      Enqueue_: (sid, fn) => {
        const ret = serial.Enqueue_(sid, fn);
        if (sid === session_id) trace.submits.push(_SubmitOutcome_(ret));
        return ret;
      },
    };
  }
  return traced;
}

// The receipt's answer. A delivery the submit chain reported decides first:
// it knows about waits and failures the terminal write cannot show. Otherwise
// bytes in the terminal come next: once they are there a resend must not
// write them again, whatever the handler did afterwards. An input the wake
// queue accepted is the node's to deliver or report (its failure frames
// already carry the text back to the browser).
function _InputAnswer_(trace) {
  if (trace.submits.length > 0) {
    return trace.submits.every((outcome) => outcome === "ok")
      ? { ok: true }
      : { ok: false, code: "not_written" };
  }
  if (trace.writes.length > 0) {
    return trace.writes.every((outcome) => outcome === "written")
      ? { ok: true }
      : { ok: false, code: "not_written" };
  }
  if (trace.error) return { ok: false, code: "node_error" };
  return trace.queued ? { ok: true } : { ok: false, code: "not_written" };
}

function HistoryChainKey_(agent_id) {
  return typeof agent_id === "string" ? agent_id : "";
}

function EncodeHistoryResult_(reply) {
  if (!reply || typeof reply !== "object" || !reply.type) return { ok: true, result: null };
  if (Buffer.byteLength(JSON.stringify(reply), "utf8") > HISTORY_RPC_RESULT_MAX_BYTES) {
    return { ok: false, error: "PAYLOAD_TOO_LARGE" };
  }
  return { ok: true, result: reply };
}

// Run one handler against a pool entry and hand the caller the history-reply
// frame it sends. While the capture is armed, a history-reply for the SAME
// chain (main / one agent) resolves it instead of being routed to
// PublishNodeEvent; every other frame the handler — or any other handler
// sharing this pool entry — sends keeps its normal route. A handler that
// sends nothing (gate-dropped request) or throws resolves to result null;
// a handler that outlives HISTORY_CAPTURE_TIMEOUT_MS resolves to an error.
// Never a rejected promise: the RPC envelope has exactly one outcome shape.
function _CaptureReply_(ctx, entry, handler, msg, chain_key, timeout_ms, request_id) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (entry.captures_.get(chain_key)?.finish === finish) entry.captures_.delete(chain_key);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "TIMEOUT" }), timeout_ms);
    timer.unref?.();
    entry.captures_.set(chain_key, { request_id: request_id, finish });
    Promise.resolve()
      .then(() => handler(ctx, entry.ws, msg))
      .then(
        () => finish({ ok: true, result: null }),
        (e) => {
          console.warn("[node-input-bridge] history handler error:", e?.message || e);
          finish({ ok: true, result: null });
        },
      );
  });
}

// HandleClientInterests is inlined from connection.mjs (not exported there)
// to keep the remote handler surface at parity with local browser input.
// On a virtual ws this is essentially a no-op — the virtual ws is never in
// ctx.wss.clients, so Broadcast never iterates it — but matching local
// behavior avoids spurious "unknown remote msg type" warnings and keeps
// _interest_sessions consistent if any handler inspects it.
function HandleClientInterests(_ctx, ws, msg) {
  const sessions = msg.sessions;
  if (!Array.isArray(sessions)) return;
  if (sessions.length > 64) return;
  const next = new Set();
  for (const sid of sessions) {
    if (typeof sid === "string" && sid.length > 0) next.add(sid);
  }
  ws._interest_sessions = next;
}

// Lazily-built default handler registry, mirroring connection.mjs's
// WS_HANDLERS assembly. Resolved on first DispatchInput call so that
// injected-handler tests never trigger the real handler imports' deps.
function _DefaultHandlers_() {
  return {
    [MSG.SESSION_CREATE]:   HandleSessionCreate,
    [MSG.SESSION_STOP]:     HandleSessionStop,
    [MSG.SESSION_DELETE]:   HandleSessionDelete,
    [MSG.SESSION_SWITCH]:   HandleSessionSwitch,
    [MSG.SESSION_ACTIVATE]: HandleSessionActivate,
    [MSG.SESSION_RESTORE]:  HandleSessionRestore,
    [MSG.SESSION_RENAME]:   HandleSessionRename,
    [MSG.HISTORY_REQUEST]: HandleHistoryRequest,
    [MSG.AGENT_RECONCILE_REQUEST]: HandleAgentReconcile,
    [MSG.CLIENT_INTERESTS]: HandleClientInterests,
    ...INPUT_HANDLERS,
    ...TEAM_HANDLERS,
    ...AUTO_UPDATE_HANDLERS,
    ...UI_PREFS_HANDLERS,
    ...WHEEL_DEBUG_HANDLERS,
    ...SHELL_HANDLERS,
  };
}

export function NewVirtualConnectionManager_({
  ctx,
  handlers = null,
  cleanup_delay_ms = CLEANUP_DELAY_DEFAULT_MS,
  history_capture_timeout_ms = HISTORY_CAPTURE_TIMEOUT_MS,
} = {}) {
  // pool key → { ws, machine_id, last_used_ms, captures_ }. Keys are session_ids for
  // session-scoped input, or "machine:<machine_id>" for session-less control
  // messages (③-1) — the two key spaces never collide. With identity_email
  // (portal v2 MR-2 §5.3), keys are namespaced as "<email>::<v1 key>" so
  // multiple portal users sharing one vcm get isolated pool entries.
  const pool = new Map();
  // receipt key → { answer: object | null, acks: function[], at: number }.
  // Insertion order is recency (a touched receipt moves to the end).
  const input_receipts = new Map();
  let resolved_handlers = null;

  function _TouchReceipt_(key, receipt) {
    input_receipts.delete(key);
    receipt.at = Date.now();
    input_receipts.set(key, receipt);
    if (input_receipts.size > INPUT_RECEIPTS_MAX) {
      input_receipts.delete(input_receipts.keys().next().value);
    }
  }

  function _SettleReceipt_(key, receipt, answer) {
    receipt.answer = answer;
    _TouchReceipt_(key, receipt);
    const waiting = receipt.acks;
    receipt.acks = [];
    for (const ack of waiting) {
      try { ack(answer); } catch { /* the caller's sink is the caller's */ }
    }
  }

  function DispatchInputWithAck(machine_id, session_id, msg, opts = null) {
    const ack = typeof opts?.ack === "function" ? opts.ack : null;
    // Anything that is not a numbered user input keeps the legacy dispatch;
    // "accepted" is the only answer the handler surface gives for it.
    if (!msg || !IsNumberedInput_(msg)) {
      const outcome = DispatchInput(machine_id, session_id, msg);
      if (outcome.accepted) ack?.({ ok: true });
      return outcome;
    }
    if (typeof machine_id !== "string" || typeof msg !== "object") {
      return { accepted: false, reason: "invalid_shape" };
    }
    if (typeof session_id !== "string") return { accepted: false, reason: "session_required" };
    const handler = _ResolveHandlers_()[msg.type];
    if (!handler) return { accepted: false, reason: "unknown_control_type" };

    const key = InputReceiptKey_(msg, session_id);
    const existing = input_receipts.get(key);
    if (existing) {
      if (existing.answer) ack?.(existing.answer);
      else if (ack) existing.acks.push(ack);
      _TouchReceipt_(key, existing);
      return { accepted: true, duplicate: true };
    }
    // The pool entry first: a receipt is stored only once its input can run.
    const entry = _GetOrCreateEntry_(machine_id, session_id, session_id);
    entry.last_used_ms = Date.now();
    const receipt = { answer: null, acks: ack ? [ack] : [], at: 0 };
    _TouchReceipt_(key, receipt);
    const trace = { writes: [], submits: [], queued: false, error: false };
    // Writes and deliveries the handler started are awaited where they were
    // recorded; anything the handler starts later belongs to a delivery the
    // chain reports.
    const settle = () => {
      const n_writes = trace.writes.length;
      return Promise.all([...trace.writes, ...trace.submits]).then((settled) =>
        _SettleReceipt_(key, receipt, _InputAnswer_({
          ...trace,
          writes: settled.slice(0, n_writes),
          submits: settled.slice(n_writes),
        })));
    };
    Promise.resolve()
      .then(() => handler(_TracedCtx_(ctx, session_id, trace), entry.ws, msg))
      .then(
        settle,
        (e) => {
          console.warn("[node-input-bridge] acked input handler error:", e?.message || e);
          trace.error = true;
          return settle();
        },
      );
    return { accepted: true };
  }

  function _ResolveHandlers_() {
    if (resolved_handlers) return resolved_handlers;
    resolved_handlers = handlers || _DefaultHandlers_();
    return resolved_handlers;
  }

  function _RouteReply_(machine_id, session_id, reply) {
    try {
      if (!reply || typeof reply !== "object" || !reply.type) return;
      const payload = { ...reply };
      delete payload.type;
      // Spec 2026-11-10 §4 D3: user-action error replies must surface on
      // EVERY attempt (repeat clicks at the active cap produce byte-identical
      // payloads). The node-event publish policy dedupes identical
      // (type, sessionId, content) for 60min by default — opt error frames
      // out so a retry is never silently swallowed.
      // Only error replies skip the dedupe window (a retry of the same error
      // is never swallowed); large session-snapshot repeats stay collapsed.
      const no_dedupe = reply.type === MSG.ERROR;
      ctx?.machine_client?.PublishNodeEvent?.(
        reply.type,
        session_id ?? payload.session_id ?? null,
        payload,
        no_dedupe ? { dedupe: false } : undefined,
      );
    } catch {
      // Best-effort reply routing; never throw into the virtual ws send path.
    }
  }

  // Evict one pool entry: emit close FIRST so any `ws.on("close", ...)` listeners
  // release their callbacks before the entry disappears.
  function _Evict_(key) {
    const entry = pool.get(key);
    if (!entry) return;
    try { entry.ws._emitClose?.(); } catch {}
    pool.delete(key);
  }

  function _GetOrCreateEntry_(machine_id, key, session_id) {
    let entry = pool.get(key);
    if (!entry) {
      const ws = NewVirtualConnection_({
        session_id,
        on_send: (reply) => {
          // The handler echoes the request's request_id on its reply, so a
          // legacy request's reply (no id) is never taken by an RPC capture
          // armed for the same chain a moment later.
          const capture =
            reply?.type === MSG.HISTORY_REPLY
              ? entry?.captures_?.get(HistoryChainKey_(reply.agent_id))
              : null;
          if (capture && (capture.request_id == null || reply.request_id === capture.request_id)) {
            capture.finish(EncodeHistoryResult_(reply));
            return;
          }
          _RouteReply_(machine_id, session_id, reply);
        },
      });
      ws.on("close", () => pool.delete(key));
      entry = { ws, machine_id, last_used_ms: Date.now(), captures_: new Map() };
      pool.set(key, entry);
    } else {
      entry.machine_id = machine_id;
      entry.last_used_ms = Date.now();
    }
    return entry;
  }

  function DispatchInput(machine_id, session_id, msg, identity_email = null, opts = null) {
    try {
      if (typeof machine_id !== "string" ||
          !msg || typeof msg !== "object" || typeof msg.type !== "string") {
        return { accepted: false, reason: "invalid_shape" };
      }
      // Machine-scope control plane (spec §4 R3 — supersedes the
      // SESSIONLESS_CLIENT_TYPES-only whitelist): a machine-scope control
      // message (the 7-type MACHINE_SCOPE_CONTROL_TYPES set) may be
      // dispatched session-less, pooled under a per-origin-machine key. The
      // `session_id == null &&` condition is preserved byte-identical so
      // any machine-scope type arriving WITH a non-null session_id still
      // pools under session_id exactly as today (no behavior change for
      // already-sessioned remote input). SESSIONLESS_CLIENT_TYPES stays a
      // strict subset — it remains the trust boundary for the RMC node-input
      // listener guard (which never dispatches the superset's extra types
      // session-less through its own path; only the B-side RPC control plane
      // expands the session-less surface).
      const sessionless = session_id == null &&
        MACHINE_SCOPE_CONTROL_TYPES.has(msg.type);
      if (!sessionless && typeof session_id !== "string") {
        return { accepted: false, reason: "session_required" };
      }
      // v1 pool key — byte-identical to the pre-portal path. identity_email
      // (portal v2 MR-2 §5.3) namespaces this key for multi-user portal
      // mode; null/undefined (the default and today's only call shape)
      // collapse to v1 exactly.
      const key_v1 = sessionless ? "machine:" + machine_id : session_id;
      const key = identity_email !== null && identity_email !== undefined
        ? `${identity_email}::${key_v1}`
        : key_v1;
      const entry = _GetOrCreateEntry_(machine_id, key, session_id);
      entry.last_used_ms = Date.now();
      const h = _ResolveHandlers_();
      const handler = h[msg.type];
      if (!handler) {
        console.warn(
          `[node-input-bridge] unknown remote msg type: ${msg.type} (session=${session_id})`,
        );
        return { accepted: false, reason: "unknown_control_type" };
      }
      // I7 (§4.3 C5): history is a request/answer pair, so a request that
      // arrives on the ack'd RPC (opts.history_result === true) carries the
      // answer in the accepted outcome instead of only a receipt. The legacy
      // node-input listener passes no opt and keeps the event-channel route
      // — its caller ignores the return value, so capturing there would lose
      // the page. One capture per (pool entry, chain): a second in-flight
      // request for the same chain is refused rather than stealing the
      // first's reply; main-chain and agent-chain captures do not collide.
      if (msg.type === MSG.HISTORY_REQUEST && opts?.history_result === true) {
        const chain_key = HistoryChainKey_(msg.agent_id);
        if (entry.captures_.has(chain_key)) {
          return { accepted: false, reason: "history_in_flight" };
        }
        return {
          accepted: true,
          history_result: _CaptureReply_(
            ctx,
            entry,
            handler,
            msg,
            chain_key,
            history_capture_timeout_ms,
            typeof msg.request_id === "string" ? msg.request_id : null,
          ),
        };
      }
      // Synchronous-kickoff: start the handler promise, catch rejections
      // locally, return immediately. RMC's node-input listener must not
      // block on B-side processing — a faulty remote msg never crashes the
      // pool. Many handlers are async; awaiting here would serialize
      // remote input across sessions on the same RMC listener.
      Promise.resolve()
        .then(() => handler(ctx, entry.ws, msg))
        .catch((e) => {
          console.warn("[node-input-bridge] handler error:", e?.message || e);
        });
      // Schedule cleanup after terminal session events so the handler's
      // final replies still have time to flush through on_send → PublishNodeEvent
      // before the pool entry (and its virtual ws) is evicted.
      if (msg.type === MSG.SESSION_STOP || msg.type === MSG.SESSION_DELETE) {
        const t = setTimeout(() => _Evict_(key), cleanup_delay_ms);
        t.unref?.();
      }
      // Accepted receipt (spec §4 R2). The handler kickoff is fire-and-forget —
      // the receipt means "B accepted the message into its handler pipeline",
      // NOT "the handler completed". The B-side RPC control plane
      // (_HandleRpcRequest case "node-control-request") returns this to the
      // A-side relay as {ok:true} (the same envelope node-api-request uses).
      // Existing RMC node-input listener path ignores the return value.
      return { accepted: true };
    } catch (e) {
      console.warn("[node-input-bridge] dispatch error:", e?.message || e);
      // Any unexpected throw inside the dispatch (e.g. _GetOrCreateEntry_
      // throwing on a corrupt pool state) is reported as invalid_shape — the
      // caller cannot distinguish "B's pool is corrupt" from "the remote msg
      // was malformed", and either way the dispatch did not land in a handler.
      // This is a defense-in-depth branch; the inner guards above already
      // catch every well-formed failure mode with a more specific reason.
      return { accepted: false, reason: "invalid_shape" };
    }
  }

  // Idle sweep: best-effort eviction of pool entries that haven't been
  // touched in IDLE_TTL_MS. unref'd so it never keeps the event loop alive.
  // Shared by the timer and _TestSweep — keep it covered by tests.
  function _Sweep_(now) {
    for (const [sid, entry] of pool) {
      if (now - entry.last_used_ms > IDLE_TTL_MS) _Evict_(sid);
    }
    for (const [key, receipt] of input_receipts) {
      if (now - receipt.at > INPUT_RECEIPTS_TTL_MS) input_receipts.delete(key);
    }
  }
  const idle_sweep = setInterval(() => _Sweep_(Date.now()), IDLE_SWEEP_INTERVAL_MS);
  idle_sweep.unref?.();

  function Stop() {
    try { clearInterval(idle_sweep); } catch {}
    try { pool.clear(); } catch {}
    input_receipts.clear();
  }

  function _TestState() {
    return {
      pool_size: pool.size,
      session_ids: Array.from(pool.keys()),
    };
  }

  // `capabilities` is read by the machine client when it builds the machine
  // metadata (history_rpc, contract C5); input receipts are detected by the
  // presence of DispatchInputWithAck itself.
  return {
    DispatchInput,
    DispatchInputWithAck,
    capabilities: { history_rpc: true },
    Stop,
    _TestState,
    _TestSweep: _Sweep_,
  };
}
