// web/server/services/pty-submit.mjs
//
// Single source for how one completed input line reaches a PTY-backed CLI
// session (spec docs/superpowers/specs/2026-12-11-input-delivery-guarantee-
// design.md §4.3).
//
// Four transports, chosen by `ChooseSubmitTransport_` — never by an ad-hoc
// length / platform heuristic at the call site:
//
//   atomic    CLI advertises `atomic_submit` → ONE write of the self-
//             delimiting frame (services/submit-frame.mjs). No `\r`, no 150ms
//             guess, idempotent on (seq, submission_id), payload verbatim.
//   semantic  CLI advertises `semantic_submit` and the platform is not win32
//             → the pre-existing OSC 9996 semantic submit, unchanged. This is
//             the TRANSITION GUARD: a new server must never demote an old CLI
//             from atomic-semantic submit to the keystroke path.
//   legacy    neither cap, and the text carries no bracketed-paste markers →
//             bracketed-paste frame + drain + 150ms `\r`, on EVERY platform
//             (not just win32): the old CLI's IN_PASTE state accumulates
//             across ConPTY / PTY chunk boundaries, which is what closes the
//             lost-head shape of issue #76.
//   reject    neither cap AND the text contains paste markers → the old CLI
//             cannot carry it safely (parse-keypress clears its pasteBuffer on
//             an embedded opener / ends the paste early on an embedded
//             closer) → explicit failure, never silent corruption.
//
// `SubmitText_` keeps its historical name and behaviour for the dispatch
// callers that still route through it (routes/dispatch-api.mjs,
// services/dispatch-registry.mjs); `SubmitToSession_` is the entry every
// whole-line submit path uses (ws/input-handlers.mjs, relay-machine-client).

import { randomUUID } from "node:crypto";
import { IsWin32_ } from "./win32-gate.mjs";
import {
  FRAME_START,
  FRAME_END,
  BuildAtomicSubmitFrame_,
  ContainsPasteMarkers_,
  NormalizeSubmitText_,
  IsSafeSubmissionId_,
  BuildAtomicSubmitFrameOfVersion_,
} from "./submit-frame.mjs";
import { TrySemanticSubmit_ } from "./run-control.mjs";

export const PASTE_THRESHOLD = 800;

/** How long the legacy path waits after the text landed before sending Enter. */
export const ENTER_AFTER_PASTE_WINDOW_MS = 150;

/**
 * How long after the CLI's FIRST PTY output a submit must wait before its
 * bytes may be written. Bytes written while the CLI is still starting up get
 * mangled: measured on macOS (arm64, 1.0.132), a bracketed-paste frame written
 * in the same tick as the first output corrupted 4/6 submits (marker tails
 * leaked into the message) and dropped 1/6; from 300ms on it was 30/30 clean.
 * The window is a startup race, not a write-shape problem — writing the
 * markers as their own writes corrupted just as often.
 */
export const STARTUP_GUARD_MS = 400;

/** Ceiling on the startup wait — a CLI that never produces output must not hang the submit. */
export const STARTUP_GUARD_MAX_WAIT_MS = 2_000;

/**
 * Bounded wait for the `atomic_submit` capability, granted ONCE per CLI
 * process and only while the registry has never seen a frame from it. A new
 * CLI advertises the cap as soon as its REPL registers the run-control
 * target; waiting for it turns the session's first submit from the legacy
 * path into an atomic frame. An old CLI never advertises it — the wait is
 * paid once, then the flag on the session record stops it.
 */
export const CAPS_WAIT_MS = 1_200;

const GATE_POLL_MS = 25;

export const TRANSPORT_ATOMIC = "atomic";
export const TRANSPORT_SEMANTIC = "semantic";
export const TRANSPORT_LEGACY = "legacy";
export const TRANSPORT_REJECT = "reject";

/**
 * Submit one completed input line to a session's PTY stdin.
 *
 * Historical writer, kept for the dispatch callers. win32 long-text arm
 * (issue #47 / DEBT-1): a single raw write >800 chars is split by ConPTY into
 * multiple input events (issue #23 实测 682+268), so the text is wrapped in
 * bracketed-paste markers and the `\r` follows 150ms later.
 *
 * Returns a promise that ALWAYS resolves (never rejects) with `{ok, reason?}`:
 * `ok:false` means the text itself never landed, so NO Enter is sent — an
 * Enter on an empty input row would submit an empty line.
 *
 * @param {(session_id: string, data: string) => unknown} write_fn
 * @param {string} session_id
 * @param {string} text — the line to submit, in its FINAL (ref-expanded) form.
 * @param {(fn: () => void, delay: number) => unknown} [setTimeout_]
 */
export function SubmitText_(write_fn, session_id, text, setTimeout_ = setTimeout) {
  if (typeof text !== "string" || text.length === 0) return Promise.resolve({ ok: true });
  // PtyManager.Write 返回「该块已完全写进 PTY」的 drain Promise(线程池异步写,
  // 2026-11-08 整服卡死事故修复),resolve 值是 `{ok, reason?}`。长文本的 \r
  // 必须在文本**真正排空**之后再发 —— 否则 paste 窗口(100ms)内到达的回车会被
  // CLI 当换行吸进 pasteBuffer,不触发 submit。测试桩 / 无 Promise 的写入保持
  // 原 150ms 定时。
  const send_enter_after_paste_window = (landed) => {
    const fire = () => setTimeout_(() => write_fn(session_id, "\r"), ENTER_AFTER_PASTE_WINDOW_MS);
    if (!landed || typeof landed.then !== "function") {
      fire();
      return Promise.resolve({ ok: true });
    }
    return Promise.resolve(landed).then(
      (res) => {
        if (res && res.ok === false) return { ok: false, reason: res.reason };
        fire();
        return { ok: true };
      },
      // Rejected drain = the text never landed → no Enter (see DrainResult_).
      () => ({ ok: false, reason: "write_rejected" }),
    );
  };
  if (text.length <= PASTE_THRESHOLD) {
    // Short text — text + \r as a single write (byte-identical on all platforms).
    return Promise.resolve(write_fn(session_id, text + "\r")).then(
      (res) => (res && res.ok === false ? { ok: false, reason: res.reason } : { ok: true }),
      () => ({ ok: true }),
    );
  }
  if (IsWin32_()) {
    // win32 long text — bracketed paste wrap, single write, then \r after 150ms.
    return send_enter_after_paste_window(
      write_fn(session_id, FRAME_START + text + FRAME_END),
    );
  }
  // Non-win32 long text — split: write text, then \r after the text landed +
  // 150ms (byte order unchanged; only the "landed" gate is new).
  return send_enter_after_paste_window(write_fn(session_id, text));
}

/**
 * Which transport can carry this submission (spec §4.3 table).
 * Pure decision — it reads capability state, it never writes.
 */
export function ChooseSubmitTransport_(ctx, sid, text) {
  let caps = {};
  try {
    caps = ctx?.run_registry?.Caps?.(sid) ?? {};
  } catch {
    caps = {};
  }
  const version = AtomicFrameVersionForCaps_(caps);
  // v2 needs no terminal envelope, so it is sent on every platform. v1 opens
  // with a bracketed-paste marker that Windows ConPTY strips from PTY input —
  // there the CLI would receive the header as typed text — so a CLI that only
  // parses v1 is not sent a frame on win32.
  if (version === ATOMIC_FRAME_V2 || (version === ATOMIC_FRAME_V1 && !IsWin32_())) {
    return TRANSPORT_ATOMIC;
  }
  // win32 ConPTY drops ALL input-direction OSC, so the semantic frame can
  // never reach the CLI there (TrySemanticSubmit_ has the same gate).
  if (caps.semantic_submit === true && !IsWin32_()) return TRANSPORT_SEMANTIC;
  if (!ContainsPasteMarkers_(text)) return TRANSPORT_LEGACY;
  return TRANSPORT_REJECT;
}

/** Frame version numbers as advertised in the `atomic_submit` capability. */
export const ATOMIC_FRAME_V1 = 1;
export const ATOMIC_FRAME_V2 = 2;

/**
 * Which atomic frame format to send for a caps record; 0 when atomic submit
 * must not be used at all (no cap, or the cap was revoked).
 *
 * A cap without `atomic_frame_version` is treated as version 1: an older
 * registry cannot vouch for a format it does not know, and the older format
 * is the conservative reading.
 */
export function AtomicFrameVersionForCaps_(caps) {
  if (caps?.atomic_submit !== true) return 0;
  return caps.atomic_frame_version === ATOMIC_FRAME_V2 ? ATOMIC_FRAME_V2 : ATOMIC_FRAME_V1;
}

/**
 * Per-session submit chain: one submission's bytes (including a delayed `\r`)
 * must fully land before the next submission starts, so two quick submits can
 * never interleave into `A frame → B frame → A's \r → B's \r` (L3).
 */
export function CreateSubmitSerial_() {
  /** @type {Map<string, Promise<void>>} */
  const chains_ = new Map();
  function Enqueue_(sid, fn) {
    const prev = chains_.get(sid);
    // fn's outcome is the return value; a throw becomes a failed outcome so
    // neither the caller nor the chain can ever see a rejection.
    let run;
    if (prev === undefined) {
      // Idle session → start synchronously: the first submit's bytes still go
      // out in the same tick as the WS message (no added latency, no change
      // for callers that assert the write right after dispatching).
      try {
        run = Promise.resolve(fn());
      } catch (error) {
        run = Promise.resolve({ ok: false, reason: "exception", error });
      }
    } else {
      run = prev.then(() => fn());
    }
    // A throwing PTY write rejects the transport promise — fold it into a
    // failed outcome so the caller still reports the lost input.
    run = run.catch((error) => ({ ok: false, reason: "exception", error }));
    const tail = run.then(() => {});
    chains_.set(sid, tail);
    // Drop the chain once idle — no unbounded Map growth.
    tail.then(() => { if (chains_.get(sid) === tail) chains_.delete(sid); });
    return run;
  }
  return { Enqueue_ };
}

function DrainResult_(landed) {
  if (!landed || typeof landed.then !== "function") return Promise.resolve({ ok: true });
  return Promise.resolve(landed).then(
    (res) => (res && res.ok === false ? { ok: false, reason: res.reason } : { ok: true }),
    // A REJECTED drain means the bytes never landed. Reporting ok:true here
    // would let the legacy arm send an Enter onto an empty input row — a
    // spurious empty submit. Fail loudly instead.
    () => ({ ok: false, reason: "write_rejected" }),
  );
}

function Delay_(setTimeout_, ms) {
  return new Promise((resolve) => setTimeout_(resolve, ms));
}

function PtySessionRecord_(ctx, sid) {
  try {
    return ctx?.pty_manager?.GetSession?.(sid) ?? null;
  } catch {
    return null;
  }
}

/**
 * True while this session's CLI is still inside its startup window — no PTY
 * output yet, or the first output is younger than STARTUP_GUARD_MS. A session
 * the pty manager does not know (unit ctx mocks) has no window: the gate is a
 * no-op there, so existing tests keep their synchronous write behaviour.
 */
function StartupGatePending_(ctx, sid, now_) {
  const session = PtySessionRecord_(ctx, sid);
  if (!session) return false;
  const first = session.first_output_ts;
  if (typeof first !== "number") return true;
  return now_() - first < STARTUP_GUARD_MS;
}

/**
 * Poll until the startup window closes. Bounded by BOTH the wall clock and a
 * poll count, so an injected clock that never advances cannot spin forever.
 */
async function WaitForStartupGate_(ctx, sid, setTimeout_, now_) {
  const max_polls = Math.ceil(STARTUP_GUARD_MAX_WAIT_MS / GATE_POLL_MS);
  for (let i = 0; i < max_polls && StartupGatePending_(ctx, sid, now_); i += 1) {
    await Delay_(setTimeout_, GATE_POLL_MS);
  }
}

/**
 * True while a bounded wait for `atomic_submit` is still owed. Granted once
 * per CLI process (flag on the session record) and only while the registry has
 * never bound a process nonce — i.e. we have no capability frame from this
 * CLI yet. Once a frame has been seen, its caps are final: an old CLI waits
 * for nothing.
 */
function CapsWaitPending_(ctx, sid) {
  const session = PtySessionRecord_(ctx, sid);
  if (!session) return false;
  if (session.submit_caps_waited_ === true) return false;
  const registry = ctx?.run_registry;
  if (!registry?.Caps) return false;
  let bound = false;
  try {
    bound = registry.HasBoundProcess?.(sid) === true;
  } catch {
    bound = false;
  }
  if (bound) return false;
  try {
    return registry.Caps(sid)?.atomic_submit !== true;
  } catch {
    return false;
  }
}

async function WaitForAtomicCaps_(ctx, sid, setTimeout_) {
  const session = PtySessionRecord_(ctx, sid);
  if (session) session.submit_caps_waited_ = true;
  const max_polls = Math.ceil(CAPS_WAIT_MS / GATE_POLL_MS);
  for (let i = 0; i < max_polls; i += 1) {
    let ready = false;
    try {
      ready = ctx?.run_registry?.Caps?.(sid)?.atomic_submit === true;
    } catch {
      ready = false;
    }
    if (ready) return;
    await Delay_(setTimeout_, GATE_POLL_MS);
  }
}

/**
 * Deliver one whole-line submission through the chosen transport.
 *
 * @param {object} ctx AppContext (pty_manager / run_registry / submit_serial
 *   / submit_verification are all optional — unit ctx mocks may omit them).
 * @param {string} sid
 * @param {string} text — already ref-expanded by the caller.
 * @param {string} [submission_id] — client id; minted when absent/unsafe.
 * @param {object} [opts] `{ setTimeout_, now_, write_fn }` injection.
 * @returns {Promise<{ok: boolean, transport: string|null, submission_id?: string,
 *   seq?: number, text?: string, reason?: string, duplicate?: boolean}>}
 *   ALWAYS resolves. `ok:false` means nothing reached the CLI — the caller
 *   restores the user's draft.
 */
export function SubmitToSession_(ctx, sid, text, submission_id, opts = {}) {
  const { setTimeout_ = setTimeout, now_ = Date.now } = opts;
  const write_fn = opts.write_fn ?? ((id, data) => ctx?.pty_manager?.Write?.(id, data));

  if (typeof text !== "string" || text.length === 0) {
    return Promise.resolve({ ok: false, reason: "empty", transport: null });
  }
  const normalized = NormalizeSubmitText_(text);
  if (normalized.length === 0) {
    return Promise.resolve({ ok: false, reason: "empty", transport: null });
  }
  const id = IsSafeSubmissionId_(submission_id) ? submission_id : randomUUID();

  const run = async () => {
    // Startup gate + one bounded caps wait. Both are CONDITIONAL awaits: when
    // neither is owed the body still reaches the write in this tick, so the
    // idle-session behaviour (bytes out in the same tick as the WS message)
    // is unchanged.
    if (StartupGatePending_(ctx, sid, now_)) await WaitForStartupGate_(ctx, sid, setTimeout_, now_);
    if (CapsWaitPending_(ctx, sid)) await WaitForAtomicCaps_(ctx, sid, setTimeout_);
    // Decided HERE, after the waits: a capability that arrived while we
    // waited must win over the legacy fallback.
    const transport = ChooseSubmitTransport_(ctx, sid, normalized);
    if (transport === TRANSPORT_REJECT) {
      return { ok: false, reason: "paste_markers", transport, submission_id: id, text: normalized };
    }
    // The stamp must precede the write: the CLI's echo can be parsed in a
    // later macrotask, and an echo that lands BEFORE the probe's stamp would
    // otherwise never count as this submission's evidence.
    const at = now_();
    try {
      if (transport === TRANSPORT_ATOMIC) return await DeliverAtomic_(ctx, sid, id, normalized, at, write_fn);
      if (transport === TRANSPORT_SEMANTIC) return await DeliverSemantic_(ctx, sid, id, normalized, at);
      return await DeliverLegacy_(ctx, sid, id, normalized, at, write_fn, setTimeout_);
    } catch (error) {
      // A throwing PTY write (session tearing down) must still produce a
      // REPORTABLE outcome — the user's text is the payload of the draft
      // restore, so it can never be dropped from the failure shape.
      return { ok: false, reason: "exception", error, transport, submission_id: id, text: normalized };
    }
  };

  const serial = ctx?.submit_serial;
  if (serial?.Enqueue_) return serial.Enqueue_(sid, run);
  // No chain installed (bare ctx): start synchronously, but still never
  // reject into the caller.
  let started;
  try {
    started = Promise.resolve(run());
  } catch (error) {
    started = Promise.resolve({ ok: false, reason: "exception", error });
  }
  return started.catch((error) => ({ ok: false, reason: "exception", error }));
}

function Arm_(ctx, sid, record) {
  try {
    ctx?.submit_verification?.Arm?.(sid, record);
  } catch {
    /* observability must never break the submit */
  }
}

async function DeliverAtomic_(ctx, sid, id, text, at, write_fn) {
  const registry = ctx?.run_registry;
  let seq = 0;
  try {
    const reg = registry?.RegisterSubmission?.(sid, id, text);
    if (reg === "duplicate") {
      // Same id + same text already written — the frame is idempotent, so a
      // re-delivery writes nothing and reports success.
      return { ok: true, transport: TRANSPORT_ATOMIC, submission_id: id, duplicate: true, text };
    }
    if (reg === "conflict") {
      console.warn(`[pty-submit] ${sid}: submission ${id} reused with different text — dropped`);
      return { ok: false, reason: "conflict", transport: TRANSPORT_ATOMIC, submission_id: id, text };
    }
    seq = registry?.NextSeq?.(sid) ?? 0;
  } catch {
    seq = 0;
  }
  // The frame version is decided once and travels on the armed record, so a
  // retry re-sends the SAME format even if the caps change in between.
  const version = AtomicFrameVersionForCaps_(registry?.Caps?.(sid));
  let frame;
  try {
    frame = BuildAtomicSubmitFrameOfVersion_(version, { seq, submission_id: id, text });
  } catch (error) {
    return {
      ok: false, reason: "frame_error", transport: TRANSPORT_ATOMIC,
      submission_id: id, text, error,
    };
  }
  if (frame === null) {
    return { ok: false, reason: "empty", transport: TRANSPORT_ATOMIC, submission_id: id };
  }
  const res = await DrainResult_(write_fn(sid, frame));
  if (!res.ok) {
    return { ok: false, reason: res.reason, transport: TRANSPORT_ATOMIC, submission_id: id, text };
  }
  Arm_(ctx, sid, { submission_id: id, text, transport: TRANSPORT_ATOMIC, seq, at, atomic_frame_version: version });
  return { ok: true, transport: TRANSPORT_ATOMIC, submission_id: id, seq, text };
}

async function DeliverSemantic_(ctx, sid, id, text, at) {
  const result = TrySemanticSubmit_(ctx, sid, id, text);
  if (result === "sent") {
    Arm_(ctx, sid, { submission_id: id, text, transport: TRANSPORT_SEMANTIC, seq: null, at });
    return { ok: true, transport: TRANSPORT_SEMANTIC, submission_id: id, text };
  }
  if (result === "duplicate") {
    return { ok: true, transport: TRANSPORT_SEMANTIC, submission_id: id, duplicate: true, text };
  }
  return {
    ok: false,
    reason: result === "conflict" ? "conflict" : "semantic_unavailable",
    transport: TRANSPORT_SEMANTIC,
    submission_id: id,
    text,
  };
}

async function DeliverLegacy_(ctx, sid, id, text, at, write_fn, setTimeout_) {
  const landed = await DrainResult_(write_fn(sid, FRAME_START + text + FRAME_END));
  if (!landed.ok) {
    // The text never reached the CLI — an Enter here would submit an EMPTY
    // line, so the whole submission fails loudly instead.
    return { ok: false, reason: landed.reason, transport: TRANSPORT_LEGACY, submission_id: id, text };
  }
  await Delay_(setTimeout_, ENTER_AFTER_PASTE_WINDOW_MS);
  const entered = await DrainResult_(write_fn(sid, "\r"));
  if (!entered.ok) {
    return { ok: false, reason: entered.reason, transport: TRANSPORT_LEGACY, submission_id: id, text };
  }
  Arm_(ctx, sid, { submission_id: id, text, transport: TRANSPORT_LEGACY, seq: null, at });
  return { ok: true, transport: TRANSPORT_LEGACY, submission_id: id, text };
}

/**
 * Re-deliver a submission whose first delivery produced no receipt
 * (spec §4.7). Atomic frames are byte-identical to the first attempt (same
 * seq + submission_id → the CLI's frame-level and submission-level dedup make
 * the retry a no-op if the first one did land). The legacy path re-sends ONE
 * bare Enter and NEVER the text — the text is already in the CLI's input row.
 *
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export function ResendSubmit_(ctx, sid, record) {
  const write_fn = (id, data) => ctx?.pty_manager?.Write?.(id, data);
  const run = () => {
    if (record?.transport === TRANSPORT_ATOMIC) {
      let frame;
      try {
        // Same format as the first delivery. A record armed before frame
        // versions existed carries none: that was a v1 frame.
        const version = record.atomic_frame_version ?? ATOMIC_FRAME_V1;
        frame = BuildAtomicSubmitFrameOfVersion_(version === ATOMIC_FRAME_V2 ? version : ATOMIC_FRAME_V1, {
          seq: record.seq,
          submission_id: record.submission_id,
          text: record.text,
        });
      } catch (error) {
        return Promise.resolve({ ok: false, reason: "frame_error", error });
      }
      if (frame === null) return Promise.resolve({ ok: false, reason: "empty" });
      return DrainResult_(write_fn(sid, frame));
    }
    return DrainResult_(write_fn(sid, "\r"));
  };
  // Through the SAME per-session chain as a fresh submit: a retry that lands
  // while another submission is mid-flight would otherwise interleave its
  // bytes with that submission's frame / deferred Enter.
  const serial = ctx?.submit_serial;
  if (serial?.Enqueue_) return serial.Enqueue_(sid, run);
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.resolve({ ok: false, reason: "exception", error });
  }
}
