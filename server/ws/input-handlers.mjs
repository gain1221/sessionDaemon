// web/server/ws/input-handlers.mjs
import { MSG, MakeDialogStateMessage, MakeSessionRespawnedMessage } from "../protocol.mjs";
import { Broadcast, ThrottledBroadcastStatus, WsSend } from "../utils/broadcast.mjs";
import { HandlePtyData, HandlePtyExit, CleanupSessionResources_ } from "../services/pty-lifecycle.mjs";
import { LazyRespawn } from "../services/session-utils.mjs";
import { GetProvider } from "../services/provider.mjs";
import { ApplySessionContextLimit } from "../services/session-context-limit.mjs";
import { GetSupportedEfforts_, FALLBACK_EFFORTS } from "../services/model-capabilities.mjs";
import { ResolveSessionEffort_ } from "../services/model-default-effort.mjs";
import { SubmitToSession_ } from "../services/pty-submit.mjs";
import { IsLiveSessionStatus_ } from "../services/session-status.mjs";
import { HandleInterrupt } from "../services/run-control.mjs";
import { ExpandRefs } from "../services/attachment-registry.mjs";
import { GetDialogState_, AllocateSemanticRespondSeq_ } from "../services/structured-tap.mjs";
import {
  TranslateDialogResponse_,
  MakeSubmitTextEmitter_,
  ResolveSemanticRespondAction_,
  BuildSemanticRespondFrame_,
} from "../services/dialog-response.mjs";
import { IsWin32_ } from "../services/win32-gate.mjs";
import { ClearWslLeftoverAsync } from "../services/session-isolation.mjs";

export const INPUT_HANDLERS = {
  [MSG.INPUT]:          (ctx, ws, msg) => HandleInput(ctx, ws, msg),
  [MSG.INPUT_SUBMIT]:   (ctx, ws, msg, opts) => HandleInputSubmit(ctx, ws, msg, opts),
  [MSG.SESSION_AUTO_SUBMIT]: (ctx, ws, msg) => HandleSessionAutoSubmit(ctx, ws, msg),
  [MSG.INPUT_FOCUS]:    (ctx, ws, msg) => HandleInputFocus(ctx, ws, msg),
  [MSG.RESIZE]:         (ctx, ws, msg) => HandleResize(ctx, ws, msg),
  [MSG.FEATURE]:        (ctx, ws, msg) => HandleFeature(ctx, ws, msg),
  [MSG.DIALOG_RESPOND]: (ctx, ws, msg, opts) => HandleDialogRespond(ctx, ws, msg, opts),
  [MSG.INTERRUPT]:      (ctx, ws, msg, opts) => HandleInterrupt(ctx, ws, msg, opts),
};

/**
 * Notify the auto-update installer that the user is interacting. This
 * cancels an active idle countdown — the user is at the keyboard, so we
 * shouldn't yank the floor out from under them. No-op when auto-update
 * is disabled (ctx.auto_updater is null).
 */
function BumpAutoUpdate_(ctx) {
  const inst = ctx.auto_updater?.installer;
  if (inst) {
    try { inst.BumpUserInput(); } catch { /* ignore */ }
  }
}

function HandleInput(ctx, ws, msg) {
  const { session_store, pty_manager, pty_parser } = ctx;

  // Prefer explicit session_id from message, fall back to ws active session.
  const sid = msg.session_id || ws._active_session_id;
  if (!sid || typeof msg.data !== "string") return;

  // PTY dead → drop input (user must explicitly activate).
  if (!pty_manager.IsAlive(sid)) return;

  BumpAutoUpdate_(ctx);

  const expanded = ExpandRefs(ctx, sid, msg.data);
  pty_manager.Write(sid, expanded);

  // Immediately set status to "running" when user submits input (contains \r or \n),
  // so the LED updates without waiting for PTY spinner output.
  // Also sync parser state so it can properly detect the next idle transition.
  if (/[\r\n]/.test(msg.data)) {
    // W2 anchor (2026-10-05 spec §6.3): every Enter re-arms the swallowed-
    // input probe — OUTSIDE the idle→running guard below (a second submit
    // while already running must still re-arm). Optional chain: watchdog is
    // absent in unit ctx mocks and under structured_render=off. Empty/
    // whitespace submits never arm (review F4.1): the CLI never echoes a
    // user_message for them, so arming would guarantee a false "swallowed"
    // notice 15s later.
    if (expanded.trim().length > 0) ctx.session_watchdog?.RecordInputSubmit(sid);
    const session = session_store.Get(sid);
    if (session && session.status === "idle") {
      session_store.Update(sid, { status: "running" });
      pty_parser.SetStatus(sid, "running");
      ThrottledBroadcastStatus(ctx, sid, "running", {});
    }
  }
}

/**
 * Report a submit that provably never reached the CLI, carrying the ORIGINAL
 * text so the client restores the user's draft instead of losing the message
 * (spec 2026-12-11-input-delivery-guarantee §4.3 / §4.7). Broadcast, not
 * unicast: the submit can come from a wake flush or a relay node with no
 * originating socket, and a reconnecting browser must still see it.
 */
function ReportSubmitFailure_(ctx, sid, res) {
  // An empty submit is a no-op, not a failure — no toast, no draft restore
  // (there is nothing to restore), exactly as before this path reported.
  if (res.reason === "empty") return;
  try {
    Broadcast(ctx, {
      type: MSG.ERROR,
      code: "SUBMIT_NOT_DELIVERED",
      session_id: sid,
      submission_id: res.submission_id ?? null,
      text: res.text ?? "",
      reason: res.reason ?? null,
      message: res.reason === "paste_markers"
        ? "当前 CLI 版本无法安全提交含终端粘贴标记的文本 —— 内容已恢复为草稿，请删掉相关片段或升级客户端后重试"
        : "输入未能送达 CLI —— 内容已恢复为草稿，请重试",
    });
  } catch {
    /* observability must never break the input path */
  }
}

/**
 * Deliver one input-submit to a live PTY. Shared by the direct input path and
 * the send-to-wake flush (services/wake-submit.mjs) so the write semantics can
 * never drift (spec 2026-11-12-suspended-send-wake §3 D3).
 *
 * Ref expansion runs BEFORE the transport decision (2026-09-23 spec §4.5):
 * the decision and the frame must both see the EXPANDED product. Expansion is
 * deterministic and idempotent, so expanding once upfront is safe; miss-tokens
 * pass through unchanged.
 *
 * The transport itself is `SubmitToSession_`'s single decision (atomic frame /
 * semantic / legacy-hardened / reject) — this function owns only the WS-layer
 * consequences: the immediate-failure ERROR frame and the idle→running flip.
 *
 * @param {object} [opts] — timer injection for tests: `{ setTimeout_ }`.
 */
export function DeliverInputSubmit_(ctx, sid, text, submission_id, opts = {}) {
  const { session_store, pty_parser } = ctx;
  const { setTimeout_ = setTimeout } = opts;

  ctx.goals?.input(sid, text, submission_id);
  const final_text = ExpandRefs(ctx, sid, text);

  // The outcome lands asynchronously (the per-session chain awaits the PTY
  // drain), and it must never reject into the WS dispatch path.
  Promise.resolve(SubmitToSession_(ctx, sid, final_text, submission_id, { setTimeout_ })).then(
    (res) => { if (res && res.ok === false) ReportSubmitFailure_(ctx, sid, res); },
    () => {},
  );

  // W2 (session-watchdog) is deliberately NOT armed here any more: W2 and
  // submit_verification both answer "was this input delivered", and
  // submit_verification now owns EVERY whole-line submit (exact per-submission
  // receipts + one bounded retry + draft restore). Arming both would
  // double-notice the same loss with conflicting advice ("再按一次 Enter"
  // after the draft was already restored). The keystroke path (HandleInput)
  // still arms W2 — it has no per-submission identity to verify against.

  // A whole-line submit always implies Enter — same immediate idle→running
  // flip as HandleInput's /[\r\n]/ branch, and the same parser sync so the
  // next idle transition is detected properly.
  const session = session_store.Get(sid);
  if (session && session.status === "idle") {
    session_store.Update(sid, { status: "running" });
    pty_parser.SetStatus(sid, "running");
    ThrottledBroadcastStatus(ctx, sid, "running", {});
  }
}

/**
 * Handle input-submit — whole-line submit from the structured-mode input box
 * (spec §4.6). Routes by PTY state:
 *   1. wake in flight          → keep queueing (the PTY may be spawned but the
 *                                CLI is not consuming input yet),
 *   2. PTY alive               → DeliverInputSubmit_ immediately (legacy path),
 *   3. dead + suspended        → send-to-wake: cold respawn + queued delivery
 *                                (spec 2026-11-12-suspended-send-wake §3 D3),
 *   4. dead + anything else    → silent drop (stopped/read-only rows have no
 *                                composer; this preserves the old behavior).
 * Cap / respawn failures return coded ERROR frames carrying the original text
 * so the client can restore the draft instead of losing the message.
 */
function HandleInputSubmit(ctx, ws, msg, opts = {}) {
  const { pty_manager } = ctx;

  // Prefer explicit session_id from message, fall back to ws active session.
  const sid = msg.session_id || ws._active_session_id;
  if (!sid || typeof msg.text !== "string") return;

  const wake = ctx.wake_submits;
  const item = { text: msg.text, submission_id: msg.submission_id, ws };

  // Mid-wake: the store may already say idle (LazyRespawn flips it
  // synchronously) while the CLI is still booting. Keep every submit queued
  // so nothing is written before the first live frame.
  if (wake?.HasPending_?.(sid)) {
    const queued = wake.QueueSubmit_(sid, item);
    if (queued?.ok) {
      BumpAutoUpdate_(ctx); // queueing counts as user activity
      return;
    }
    // Queue vanished between the check and the enqueue — fall through.
  }

  // Hot path: PTY already alive — unchanged legacy delivery.
  if (pty_manager.IsAlive(sid)) {
    BumpAutoUpdate_(ctx);
    DeliverInputSubmit_(ctx, sid, msg.text, msg.submission_id, opts);
    return;
  }

  if (!wake) return; // old/bare ctx: preserve the silent drop
  const result = wake.QueueSubmit_(sid, item);
  if (result?.ok) {
    BumpAutoUpdate_(ctx);
    return;
  }
  if (result?.code === "MAX_ACTIVE_SESSIONS") {
    WsSend(ws, {
      type: MSG.ERROR,
      code: "MAX_ACTIVE_SESSIONS",
      limit: result.limit,
      session_id: sid,
      submission_id: msg.submission_id,
      text: msg.text,
      message: `Maximum ${result.limit} active sessions reached. Stop a session first.`,
    });
    return;
  }
  if (result?.code === "WAKE_RESPAWN_FAILED") {
    WsSend(ws, {
      type: MSG.ERROR,
      code: "WAKE_SUBMIT_FAILED",
      session_id: sid,
      submission_id: msg.submission_id,
      text: msg.text,
      message: `会话唤醒失败，消息未发送${result.message ? `：${result.message}` : ""}`,
    });
  }
  // NOT_WAKEABLE → silent drop (same as the pre-wake behavior).
}

/**
 * Handle session-auto-submit — the post-import handoff draft
 * (spec 2026-12-11 §4.3). Enqueue-only: activation owns the spawn, this owns
 * readiness-gated delivery. Failures reuse WAKE_SUBMIT_FAILED so the client's
 * existing DRAFT_RESTORE_ERROR_CODES puts the text back in the composer.
 */
function HandleSessionAutoSubmit(ctx, ws, msg) {
  const sid = msg.session_id || ws._active_session_id;
  if (!sid || typeof msg.text !== "string" || !msg.text.trim()) return;
  const wake = ctx.wake_submits;
  if (!wake?.QueueReady_) return; // old/bare ctx: silent drop, same as input-submit
  const result = wake.QueueReady_(sid, { text: msg.text, submission_id: msg.submission_id, ws });
  if (result?.ok) return;
  WsSend(ws, {
    type: MSG.ERROR,
    code: "WAKE_SUBMIT_FAILED",
    session_id: sid,
    submission_id: msg.submission_id,
    text: msg.text,
    message: `交接草稿自动发送失败${result?.message ? `：${result.message}` : ""}`,
  });
}

/**
 * Handle input-focus — switch the active session for input routing only.
 * Unlike session-switch, this does NOT trigger scrollback replay.
 */
function HandleInputFocus(ctx, ws, msg) {
  const { session_id } = msg;
  if (!session_id) return;
  ws._active_session_id = session_id;
  BumpAutoUpdate_(ctx);
}

// Follow-up drain delay for the paste-split dialog text segment. The
// translator's emitter appends the deferred '\r' op to the ops array after
// the 150ms paste-timeout window (EmitSubmitText_, dialog-response.mjs);
// 200ms comfortably clears it (the CLI's paste timeout is 100ms — the Enter
// must not ride in the same PTY write as >800 text). Idempotent: a re-drain
// with no appended ops is a no-op (cursor already at the array end).
const DIALOG_DRAIN_FOLLOWUP_MS = 200;

// Gap between two consecutive dialog op writes. Stateful keystroke rows (focus
// → Tab → text → Enter, multi-select toggles + down-walk, elicitation field
// walk) only mean what the table says if the CLI re-renders between keys;
// Ink's frame is ~16ms, so 40ms clears one frame with margin while keeping a
// dialog answer well under human-perceptible latency (a 4-op row = 120ms).
const DIALOG_OP_INTERVAL_MS = 40;

// Pre-expand a dialog response's TEXT segment (#filename → @"<abs path>")
// BEFORE translation — the dialog-side port of HandleInputSubmit's
// expansion-before-threshold composition (2026-09-23 spec §4.5). The submit
// emitter thresholds on the text it is given (EmitSubmitText_,
// dialog-response.mjs): a raw ≤800 input whose expansion pushes past
// PASTE_THRESHOLD must split text→150ms→'\r', and a threshold computed on
// the raw text would leave the drain writing text and '\r' back-to-back
// inside the CLI's paste window (absorbed → no submit). Only the select
// row's `input` rides the submit:true emitter path; every other response
// field is structured (index / form action+values / abort) and must pass
// through verbatim. Shallow clone — the incoming msg is never mutated.
function ExpandDialogResponseText_(ctx, sid, response) {
  if (response === null || typeof response !== "object") return response;
  if (response.kind !== "select" || typeof response.input !== "string") return response;
  return { ...response, input: ExpandRefs(ctx, sid, response.input) };
}

/**
 * Handle dialog-respond — a native bubble dialog's answer (bubble UI spec
 * §5.3 / plan s-12). Validation chain, in order:
 *   1. session + IsAlive (dead PTY → silent drop, zero writes)
 *   2. request_id must match the tap's open-dialog state — a stale answer
 *      (post-closed double-click) is dropped with one log line so its
 *      translated keystrokes can never leak into a live prompt
 *   2b. select-multi must land on a multi-select view (R3, spec 2026-09-24
 *      §6) — a view-desynced respond is stale-dropped with the SAME log +
 *      authoritative pushback shape as the rid mismatch
 *      (2b/3/4 below are the FROZEN fallback chain, spec 2026-10-04 §5.1 —
 *      they apply ONLY to unstamped dialogs; a `semantic_respond: true`
 *      payload forks off at 2c and never reaches them)
 *   2c. semantic_respond arm (spec 2026-10-04 §5.1/§3.2, plan b-3): the tap
 *      payload stamped `semantic_respond: true` (CLI capability handshake)
 *      is answered with ONE OSC 9996 frame (rid/qi/values/action/seq, plus
 *      text when the escape-hatch carried one — spec 2026-10-08 §5.5,
 *      决策点③) via BuildSemanticRespondFrame_ — qi authoritative from the
 *      tap (R3-b mismatch → the same stale-drop + pushback as the rid
 *      mismatch), input text validated ONLY on answer kinds (string, trim
 *      ≤2000; violation → same stale-drop + pushback; abort never validates
 *      or frames input, §7.1), seq per-PTY-session monotonic
 *      (AllocateSemanticRespondSeq_), no drain followup. Unknown kinds drop
 *      silently — a semantic session NEVER falls through to the keystroke
 *      table.
 *   3. BumpAutoUpdate_ (the user is at the keyboard — symmetric with
 *      HandleInput/HandleInputSubmit)
 *   4. pre-expand the response's text segment (ExpandDialogResponseText_,
 *      spec §4.5) so the submit emitter thresholds on the EXPANDED product,
 *      then translate against the OPEN event's wire payload (options table /
 *      form schema retained by the tap, s-12) and write the ops
 *
 * Op consumption (EmitSubmitText_ contract): the ops array is the COMPLETE
 * write plan and carries FINAL bytes (submit text pre-expanded before
 * translation). `submit:true` marks the paste-threshold-sensitive TEXT
 * segment (no '\r' rides along) — the trailing '\r' is a separate
 * op, immediate for short text, appended 150ms later for >800 text by the
 * emitter's timer closure. Ops are therefore written verbatim in order, PACED
 * one per write (DIALOG_OP_INTERVAL_MS) so stateful keystroke rows survive the
 * CLI's render frame, then re-drained once after DIALOG_DRAIN_FOLLOWUP_MS for
 * the deferred '\r'; SubmitText_ itself is NOT called per text op — it owns its
 * own trailing Enter, so routing through it AND writing the array's '\r' ops
 * would double every Enter.
 *
 * Architectural note: this handler lives HERE (ws layer, mirroring
 * HandleInputSubmit), not in services/dialog-response.mjs as the plan sketch
 * drew it — BumpAutoUpdate_ is module-local to this file and the dependency
 * direction rule (ws → services, never reversed) forbids the service layer
 * from importing it. dialog-response.mjs stays a pure translation layer.
 *
 * @param {object} [opts] — scheduler/emitter injection for tests:
 *   `{ setTimeout_ = setTimeout, submit_text_fn }` (same spirit as
 *   HandleStructuredTapData's opts); production dispatch passes nothing.
 */
function HandleDialogRespond(ctx, ws, msg, opts = {}) {
  const { pty_manager } = ctx;
  const { setTimeout_ = setTimeout, submit_text_fn } = opts;

  // Prefer explicit session_id from message, fall back to ws active session.
  const sid = msg.session_id || ws._active_session_id;
  if (!sid || !pty_manager?.IsAlive(sid)) return;
  if (typeof msg.request_id !== "string") return;

  const d = GetDialogState_(ctx, sid);
  if (!d || d.request_id !== msg.request_id) {
    console.log(
      `[server] dialog-respond dropped for session ${sid}: no open dialog matching request_id=${msg.request_id}`,
    );
    // D3: push the authoritative dialog-state frame back to this ws so a
    // client stuck on a ghost modal (dialog already closed server-side)
    // self-heals — :184/:185/:186 early returns stay silent, they are not
    // stale-dialog scenes.
    WsSend(ws, MakeDialogStateMessage(sid, d ? d.request_id : null));
    return;
  }

  // Semantic respond arm (spec 2026-10-04 §5.1/§3.2, plan b-3): a dialog
  // opened by a CLI that stamps the capability handshake answers via ONE
  // OSC 9996 frame, not translated keystrokes. rid/action come from the
  // respond envelope (matched request_id + response kind), never from
  // payload data fields; qi is authoritative from the tap (R3-b: a
  // client-reported question_index that disagrees with the tap's means the
  // view moved — mid-question swap / late duplicate Submit — → the SAME
  // stale-drop + authoritative pushback as the rid mismatch above); seq is
  // per-PTY-session monotonic (AllocateSemanticRespondSeq_, survives
  // browser WS reconnects — the counter lives on the tap entry, Y2).
  // Unknown kinds drop silently — a semantic session NEVER falls through
  // to the frozen fallback chain below.
  // win32 门禁(spec §3.3): 9996 semantic-respond 帧同样被 ConPTY 输入层
  // 丢弃 —— win32 一律走下方冻结的按键翻译回退链(翻译表按键/文本/\r 均为
  // 单写操作,ConPTY 可靠;abort 的单 ESC 尽力而为)。
  if (d.payload?.semantic_respond === true && !IsWin32_()) {
    const action = ResolveSemanticRespondAction_(msg.response?.kind);
    if (action !== null) {
      const qi = msg.response?.question_index;
      if (action === "answer" && qi !== undefined
          && d.payload.question_index !== undefined && qi !== d.payload.question_index) {
        WsSend(ws, MakeDialogStateMessage(sid, d.request_id)); // R3-b: drop + push the authoritative state back
        return;
      }
      // Escape-hatch input validation (spec 2026-10-08 §5.5, 决策点③): only
      // an ANSWER respond may carry input text; abort ignores input entirely
      // (never validated, never framed). Violations (non-string, trim length
      // over 2000) take the SAME stale-drop + authoritative pushback as the
      // rid/qi gates above. Trim semantics: validated and framed value are
      // BOTH the trimmed string; whitespace-only == absent (no text field).
      let text;
      if (action === "answer" && msg.response?.input !== undefined) {
        const raw_input = msg.response.input;
        if (typeof raw_input !== "string" || raw_input.trim().length > 2000) {
          console.log(
            `[server] dialog-respond input dropped for session ${sid}: non-string or over-length input (request_id=${msg.request_id})`,
          );
          WsSend(ws, MakeDialogStateMessage(sid, d.request_id));
          return;
        }
        const trimmed_input = raw_input.trim();
        if (trimmed_input.length > 0) text = trimmed_input;
      }
      BumpAutoUpdate_(ctx);
      pty_manager.Write(sid, BuildSemanticRespondFrame_({
        rid: d.request_id,                  // Y-B: envelope request_id (tap-matched)
        qi: d.payload.question_index ?? qi, // tap side is authoritative (§3.1)
        values: action === "abort" ? [] : (msg.response?.values ?? []),
        action,
        seq: AllocateSemanticRespondSeq_(ctx, sid),
        ...(text !== undefined ? { text } : {}),
      }));
    }
    return; // unknown kind: silent drop — semantic sessions never reach the fallback chain
  }

  // ↓ R3/If-Match/翻译链 = FROZEN fallback (spec 2026-10-04 §5.1 R2):
  // unstamped (old-CLI) dialogs only — zero logic change below.

  // R3 (spec 2026-09-24 §6): select-multi is only valid against a
  // multi-select view — a view-desynced respond would otherwise drive digit
  // keys onto the submit view (digit '1' = "Submit answers" — the worst-case
  // form this seals). Fail → the SAME stale-drop + authoritative pushback
  // path as the rid mismatch above (validation chain lives HERE; dialog-
  // response.mjs stays a pure translation layer).
  // Relay 裁决附注(OQ-1, 2026-09-24): a late digit while Submit is focused
  // still toggles (use-multi-select-state.ts :384-395 has no guard) — sealed
  // by the OQ-2 If-Match snapshot (b-8) + R4 last-wins, not here.
  if (msg.response?.kind === "select-multi" && d.payload?.multi_select !== true) {
    console.log(
      `[server] dialog-respond select-multi dropped for session ${sid}: current view is not multi_select (request_id=${msg.request_id})`,
    );
    WsSend(ws, MakeDialogStateMessage(sid, d.request_id));
    return;
  }

  // OQ-2 裁决 (2026-09-24, spec §12/§3.2): If-Match snapshot — the respond
  // carries the wire selected_values it was computed against; a mismatch
  // (incl. snapshot absent) means the view moved (mid-question swap / late
  // duplicate Confirm) → the SAME stale-drop + authoritative pushback path
  // as the rid mismatch above. Set-semantics comparison (sorted-equal) to
  // match the diff translation's Set semantics — a pure reorder from
  // toggle+untoggle+retoggle cycles is the same selection state, not a view
  // change. Seals the mid multiSelect→multiSelect swap hole; the terminal
  // submit-view form is sealed by R3 (submit view carries no multi_select).
  if (msg.response?.kind === "select-multi") {
    const snap = msg.response.selected_values;
    const cur = Array.isArray(d.payload?.selected_values) ? d.payload.selected_values : [];
    const norm = (a) => [...a].sort().join("\u0000");
    if (!Array.isArray(snap) || norm(snap) !== norm(cur)) {
      console.log(
        `[server] dialog-respond select-multi dropped for session ${sid}: selected_values snapshot mismatch (request_id=${msg.request_id})`,
      );
      WsSend(ws, MakeDialogStateMessage(sid, d.request_id));
      return;
    }
  }

  BumpAutoUpdate_(ctx);

  // Pre-expanded text (ExpandDialogResponseText_): the emitter thresholds on
  // the EXPANDED product and the ops array carries final bytes.
  const response = ExpandDialogResponseText_(ctx, sid, msg.response);
  const ops = TranslateDialogResponse_(
    d.kind,
    d.payload ?? {},
    response,
    submit_text_fn ?? MakeSubmitTextEmitter_(setTimeout_),
  );
  // Verbatim op writes — every op already holds its final bytes (submit text
  // pre-expanded above; keystroke segments are synthesized keys).
  //
  // Ops are PACED, one per write, never flushed in a single synchronous burst.
  // Several rows emit keystrokes whose meaning depends on the CLI having
  // re-rendered since the previous key: focus (digit / arrow) → Tab into input
  // mode → text → Enter; the multi-select digit toggles and down-walk; the
  // elicitation per-field walk. Written back-to-back they reach Ink as one
  // input batch and are all dispatched against ONE stale `state.focusedValue`
  // closure — the focus never lands, Tab toggles the wrong option, and the text
  // is swallowed or typed into the wrong field. A gap above the CLI's ~16ms
  // render frame is what makes the sequence mean what the table says.
  //
  // `initial_length` pins the paced prefix: ops appended later by the emitter's
  // 150ms paste-split closure (the deferred '\r') must NOT be pulled into the
  // paced run — that '\r' needs its own 150ms gap from the text write or the
  // CLI's 100ms paste window absorbs it. The follow-up drain picks it up, and
  // is scheduled only once the paced prefix has finished so it can never
  // short-circuit a long sequence back into a burst.
  const initial_length = ops.length;
  let cursor = 0;
  const write_op = () => {
    if (cursor >= ops.length) return;
    pty_manager.Write(sid, ops[cursor].data);
    cursor += 1;
  };
  const drain_remaining = () => {
    for (; cursor < ops.length; cursor += 1) {
      pty_manager.Write(sid, ops[cursor].data);
    }
  };
  const drain_paced = () => {
    while (cursor < initial_length) {
      write_op();
      if (cursor < initial_length) {
        setTimeout_(drain_paced, DIALOG_OP_INTERVAL_MS);
        return;
      }
    }
    setTimeout_(drain_remaining, DIALOG_DRAIN_FOLLOWUP_MS);
  };
  drain_paced();
}

// Minimum interval between SIGWINCH signals delivered to a session's PTY.
// The sessionDae CLI's Ink resize handler (ink.tsx needsEraseBeforePaint) writes
// \x1b[2J (clear screen) + full repaint on EVERY SIGWINCH. xterm.js doesn't
// support BSU/ESU (DEC mode 2026), so the clear + repaint is not atomic —
// between them the screen is blank. If SIGWINCHs arrive faster than the
// repaint completes, the screen stays blank (issue #351).
// 200ms bounds the clear-to-repaint window well above the ~16ms render frame
// while still being responsive enough for legitimate resizes (window drag stop
// arrives at most once per user interaction).
const RESIZE_SIGWINCH_MIN_INTERVAL_MS = 200;

/**
 * Deliver one SIGWINCH to the PTY (via a dimension change) and stamp the
 * `:last-sigwinch` timestamp so the rate-limiter can pace subsequent signals.
 * The single choke-point for "resize the PTY now" — both the rate-limited
 * normal path (ApplyResize_) and the force-repaint path route their actual
 * sends through here so `:last-sigwinch` stays authoritative.
 */
function SendSigwinch_(ctx, sid, cols, rows, pty_manager) {
  ctx.resize_timers.set(sid + ":last-sigwinch", Date.now());
  if (pty_manager.IsAlive(sid)) {
    pty_manager.Resize(sid, cols, rows);
  }
}

/**
 * Rate-limited PTY resize. Ensures at most 1 SIGWINCH per
 * RESIZE_SIGWINCH_MIN_INTERVAL_MS reaches the CLI, regardless of how many
 * client resize messages arrive. The last dimensions win (coalescing):
 * if multiple resizes are requested within the interval, only the final
 * cols/rows are applied when the interval expires.
 *
 * @param {object} ctx — AppContext
 * @param {string} sid — session id
 * @param {number} cols
 * @param {number} rows
 * @param {object} pty_manager — from ctx
 */
function ApplyResize_(ctx, sid, cols, rows, pty_manager) {
  const now = Date.now();
  const last = ctx.resize_timers.get(sid + ":last-sigwinch") || 0;
  const elapsed = now - last;

  if (elapsed >= RESIZE_SIGWINCH_MIN_INTERVAL_MS) {
    // Rate-limit allows — send SIGWINCH immediately.
    SendSigwinch_(ctx, sid, cols, rows, pty_manager);
    return;
  }

  // Rate-limited — coalesce: cancel any pending deferred resize and
  // schedule a new one with the latest dimensions. The last resize wins.
  const pending = ctx.resize_timers.get(sid + ":rate-limited");
  if (pending) clearTimeout(pending);
  const wait = RESIZE_SIGWINCH_MIN_INTERVAL_MS - elapsed;
  const timer = setTimeout(() => {
    ctx.resize_timers.delete(sid + ":rate-limited");
    SendSigwinch_(ctx, sid, cols, rows, pty_manager);
  }, wait);
  ctx.resize_timers.set(sid + ":rate-limited", timer);
}

function HandleResize(ctx, ws, msg) {
  const { pty_manager } = ctx;

  // Support per-session resize: if msg.session_id is provided, resize that session.
  // Otherwise fall back to ws._active_session_id for backward compatibility.
  const sid = msg.session_id || ws._active_session_id;
  if (!sid || typeof msg.cols !== "number" || typeof msg.rows !== "number") return;

  const cols = msg.cols;
  const rows = msg.rows;

  // force flag: used after scrollback replay to guarantee Ink re-renders even
  // when terminal dimensions haven't changed.  Without this, switching back to
  // a session at the same size produces no SIGWINCH, Ink never re-renders, and
  // the cursor stays at the stale position left by scrollback data.
  //
  // Strategy: resize to cols-1 first (triggers SIGWINCH), then immediately
  // resize to the real dimensions (triggers a second SIGWINCH + Ink re-render
  // at the correct size).  The intermediate cols-1 frame is overwritten by
  // the real resize within ~1ms so it's visually invisible.
  if (msg.force) {
    // Don't clear existing debounce timer — a concurrent normal resize
    // (e.g. user dragging window while switching session) should still
    // fire independently to avoid PTY/xterm dimension mismatch.
    //
    // A force resize is a deliberate 2-step repaint probe (cols-1 → 150ms →
    // cols). The cols-1 nudge's whole purpose is to guarantee a dimension
    // change so the sessionDae CLI's Ink handleResize actually repaints — it
    // no-ops on a same-dimension SIGWINCH (`if (cols === terminalColumns &&
    // rows === terminalRows) return`). On session switch the input box is
    // drawn OUTSIDE the replayed byte window, so this nudge is the only thing
    // that repaints it; drop it and the box stays blank — a black strip the
    // user can type into but can't see (the bug this path fixes).
    //
    // Both steps therefore go DIRECTLY to the PTY via SendSigwinch_, NOT
    // through ApplyResize_. Routing them through the #351 rate-limiter was
    // the bug: the mount resize on switch stamps :last-sigwinch, so the nudge
    // lands inside the 200ms window → the cols-1 step gets deferred onto the
    // shared :rate-limited timer → the later cols step's ApplyResize_ clears
    // that timer → only the final same-dimension SIGWINCH survives → Ink
    // no-ops → blank input box.
    //
    // #351's protection (no SIGWINCH storm from repeated force messages —
    // WS reconnection burst, replay loop) is preserved by coalescing repeated
    // FORCE MESSAGES rather than the two steps of a single probe: while a
    // nudge pair is in flight (:force timer set) a new force message only
    // updates the pending final dims (:force-dims, last write wins) and emits
    // no extra SIGWINCH until the in-flight pair completes.
    const inflight = ctx.resize_timers.get(sid + ":force");
    if (inflight) {
      ctx.resize_timers.set(sid + ":force-dims", { cols, rows });
      return;
    }
    // Fresh probe: emit the cols-1 nudge immediately (guaranteed dimension
    // change), then the real dimensions after Ink has had enough time to
    // complete its first render cycle (~150ms). Too short (e.g. 5ms) risks
    // the second SIGWINCH interrupting Ink mid-render, causing cursor-up
    // count miscalculation — the same class of bug we're fixing.
    SendSigwinch_(ctx, sid, Math.max(1, cols - 1), rows, pty_manager);
    ctx.resize_timers.set(sid + ":force-dims", { cols, rows });
    const nudge_timer = setTimeout(() => {
      ctx.resize_timers.delete(sid + ":force");
      const dims = ctx.resize_timers.get(sid + ":force-dims") || { cols, rows };
      ctx.resize_timers.delete(sid + ":force-dims");
      SendSigwinch_(ctx, sid, dims.cols, dims.rows, pty_manager);
    }, 150);
    // Store the timer so it can be cleaned up on session stop/delete.
    ctx.resize_timers.set(sid + ":force", nudge_timer);
    return;
  }

  // Debounce PTY resize to prevent rapid-fire SIGWINCH from confusing Ink's
  // viewport cursor positioning.  Each resize triggers Ink to re-render its
  // full viewport; if the terminal dimensions change again before the render
  // completes, the cursor-up count becomes wrong and output overlaps.
  // The debounce feeds into ApplyResize_ which additionally enforces the
  // RESIZE_SIGWINCH_MIN_INTERVAL_MS rate-limit (issue #351).
  const existing = ctx.resize_timers.get(sid);
  if (existing) clearTimeout(existing);
  ctx.resize_timers.set(sid, setTimeout(() => {
    ctx.resize_timers.delete(sid);
    ApplyResize_(ctx, sid, cols, rows, pty_manager);
  }, 80));
}

/**
 * Kill a session's PTY and respawn it (HandleFeature model / provider). An ordinary session is dead when Kill
 * returns and the respawn is synchronous, as ever. A Windows work-item / WSL session is stopped off the event loop
 * (PtyManager.Kill returns a promise): the respawn waits for it — the old CLI must be dead on every side first, or
 * the WSL pkill (by session id) kills the new one. The dispatcher does not await handlers, so the whole waited
 * chain carries its own catch (review 810, round 3 #5): a respawn that fails on the async path — pty.spawn
 * throwing on a missing binary or EPERM, a cleanup that throws — is a logged line here, never an
 * unhandledRejection taking the whole server down (the synchronous branch stays under the dispatcher's try/catch,
 * as it always was). A refused respawn tells the pages (round 3 #22): the model switch's FEATURE_UPDATE already
 * reached them, so a session that will not come back must be said, not left as a dead row the UI holds for a
 * session-respawned that never arrives.
 */
function KillAndRespawn_(ctx, sid) {
  const { session_store, pty_manager } = ctx;
  const respawn = (s) => {
    CleanupSessionResources_(ctx, sid);
    // CleanupSessionResources_ closed the SessionStorage append fd;
    // LazyRespawn re-opens it via EnsureSession before the fresh PTY
    // starts emitting bytes.
    ApplySessionContextLimit(ctx, sid, { reset_parser: true });
    LazyRespawn(ctx, sid, s, HandlePtyData, HandlePtyExit);
    Broadcast(ctx, MakeSessionRespawnedMessage(sid));
  };
  const dead = pty_manager.Kill(sid);
  if (typeof dead?.then !== "function") {
    respawn(session_store.Get(sid));
    return;
  }
  dead.then(async () => {
    // The row is read again: it changed or went away, or the session was respawned, while the old CLI was killed.
    // A stop or a suspend that landed in the meantime wins — the session is not brought back from the dead.
    const s = session_store.Get(sid);
    if (!(s && IsLiveSessionStatus_(s.status) && !pty_manager.IsAlive(sid))) return;
    // A WSL row's Linux leftovers are confirmed gone BEFORE the new CLI starts, off the event loop (review 810,
    // round 2: the spawn path's own clear used to hold it for its whole bound). Not confirmed — a respawn would
    // put two CLIs on one session — the respawn is refused here instead, visibly.
    if (!(await ClearWslLeftoverAsync(s))) {
      console.warn(`[server] respawn of session ${sid} refused: its Linux side could not be confirmed ended`);
      try {
        Broadcast(ctx, {
          type: MSG.ERROR,
          code: "RESPAWN_REFUSED",
          session_id: sid,
          message: `会话 ${sid} 的重启被拒绝：其 Linux 侧（WSL）无法确认已结束 —— 请先停止该会话再重试切换`,
        });
      } catch { /* a broadcast that fails must not add to the refusal */ }
      return;
    }
    respawn(s);
  }, (e) => console.warn(`[server] Stopping session ${sid}'s PTY failed: ${e?.message ?? e}`))
    // The waited branch's OWN failure (a spawn that throws, a cleanup that throws) — caught at the outermost
    // layer, where the synchronous branch's equivalent has always been caught by the dispatcher's try/catch.
    .catch((e) => console.warn(`[server] respawn of session ${sid} failed: ${e?.message ?? e}`));
}

function HandleFeature(ctx, ws, msg) {
  const { session_store, pty_manager } = ctx;

  // Prefer explicit session_id from message, fall back to ws active session.
  const sid = msg.session_id || ws._active_session_id;
  if (!sid || !msg.feature) return;

  const session = session_store.Get(sid);
  if (!session) return;

  if (session.side_parent_id && session.status === "running" &&
      ["model", "effort", "side_readonly"].includes(msg.feature)) return;
  switch (msg.feature) {
    case "side_readonly": // Ignore retired permission toggles from older clients.
      return;
    case "bypass_permissions":
      if (session.side_parent_id) return;
      // Inject Shift+Tab to toggle permission mode in the CLI.
      // Do NOT flip session_store here — the actual state will be detected
      // from CLI output by PtyParser.DetectBypass() and synced back.
      // Blind flipping caused desync when the CLI ignored the keystroke
      // (e.g. during tool execution or when running).
      pty_manager.Write(sid, "\x1b[Z");
      break;
    case "model":
      if (typeof msg.value === "string") {
        // Top-bar dropdown is the PRIMARY model control (one-way: UI → session).
        // Apply by respawning the PTY with --model — never inject a `/model`
        // command into the CLI (that produced a visible command row and a
        // second model-truth path). A CLI-side /model does not sync back
        // (structured-tap folds effort only).
        const next_features = { model: msg.value };
        let effort_changed = false;
        if (session.cli_backend_id !== "pi") {
          // Same single source as session creation (spec 2026-12-10 §3.1): the
          // user's per-model default from settings.json `modelDefaultEffort`
          // when legal for the target model, else the canon chain
          // (default_effort / default → "medium" → top tier).
          const target_effort = ResolveSessionEffort_(ctx, msg.value);
          if (target_effort && target_effort !== session.features.effort) {
            next_features.effort = target_effort;
            effort_changed = true;
          }
        }
        if (session.features.model === msg.value && !effort_changed) break;
        session_store.Update(sid, { features: next_features });
        if (pty_manager.IsAlive(sid)) {
          console.log(`[server] Switching session ${sid} model to ${msg.value}, restarting PTY...`);
          KillAndRespawn_(ctx, sid);
        }
      }
      break;
    case "thinking":
      // Thinking mode can only be set at session creation (--thinking CLI flag).
      // Just update the stored feature for UI display.
      if (typeof msg.value === "string") {
        session_store.Update(sid, { features: { thinking: msg.value } });
      }
      break;
    case "compact":
      pty_manager.Write(sid, "/compact\r");
      break;
    case "effort":
      if (typeof msg.value === "string") {
        // D2/§4.3: light validation against canon supported_efforts (or
        // FALLBACK_EFFORTS 4-tier list on canon-miss). Invalid → don't inject,
        // warn, and fall through to the feature-update broadcast so the client
        // bounces back to the real (unchanged) effort.
        const supported_efforts = GetSupportedEfforts_(ctx, session.features?.model);
        const allowed = supported_efforts !== null ? supported_efforts : FALLBACK_EFFORTS;
        if (!allowed.includes(msg.value)) {
          console.warn(`[server] Rejected effort "${msg.value}" for session ${sid}: not in supported list ${JSON.stringify(allowed)}`);
          break;
        }
        pty_manager.Write(sid, `/effort ${msg.value}\r`);
        session_store.Update(sid, { features: { effort: msg.value } });
      }
      break;
    case "provider":
      if (typeof msg.value === "string") {
        const new_provider = GetProvider(ctx, msg.value);
        session_store.Update(sid, { features: { provider: new_provider.id } });
        // Provider change requires PTY restart with new env — kill and respawn.
        const s = session_store.Get(sid);
        if (s && pty_manager.IsAlive(sid)) {
          console.log(`[server] Switching session ${sid} to provider ${new_provider.name}, restarting PTY...`);
          KillAndRespawn_(ctx, sid);
        }
      }
      break;
  }

  // Broadcast updated features to all clients so UI reflects the change.
  const updated = session_store.Get(sid);
  if (updated) {
    Broadcast(ctx, { type: MSG.FEATURE_UPDATE, session_id: sid, features: updated.features });
  }
}
