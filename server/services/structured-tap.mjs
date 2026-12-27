// web/server/services/structured-tap.mjs
//
// D2 structured tap (spec §4.2): parses OSC 9997 structured events off the
// LIVE PTY byte stream and broadcasts them to websocket clients as batched
// `structured-event` messages — alongside (never instead of) the raw `data`
// path. Dual-mode rendering: structured-mode clients build the transcript
// from these events; xterm-fallback clients ignore them.
//
// Events are broadcast verbatim with their CLI-native ids (no re-stamping,
// no re-encoding): the client dedups live events against snapshot events by
// event.id, so any id rewriting would break that dedup.
//
// Invariants:
//   - is_replay bytes are NEVER parsed/broadcast and never set the seen flag
//     (replayed historical frames would double-render and fake a structured
//     session). Replay bytes still flow through the untouched raw `data`
//     path — the tap is purely additive.
//   - TAP_BATCH_MS batching mirrors BatchedBroadcastData's 16ms window (WS
//     frame-storm guard): one structured-event message per window per
//     session.
//   - structured_render=false (operator kill-switch) makes the tap a complete
//     no-op — no ctx.structured_tap entry is ever created.
//   - dialog_ tracking (bubble UI spec §5.1 末): tui_dialog events also
//     maintain a per-session { request_id, kind } state (open sets / closed
//     clears) for dialog-response validation (§5.3). Read-only over the SAME
//     event objects the batch broadcasts — the tap stays type-blind to every
//     other event type and the broadcast batch is untouched.
//   - Submission-receipt index (2026-10-27 W2 F3): user_message input_id /
//     queue_state ids / run_control submit results maintain a bounded
//     submission_id → ts map per session (see GetSubmissionReceiptAt_). Same
//     read-only-over-the-batch rule; it exists so the watchdog can accept
//     AUTHORITATIVE "the CLI saw this input" evidence instead of inferring
//     from a missing echo.
//   - CleanupStructuredTap_ flushes the pending batch BEFORE disposing the
//     parser, so a session's last events are not dropped at teardown.
//   - structured.log retention (2026-09-17 spec §5.3 / H2): every flushed
//     batch is ALSO appended to ctx.structured_storage — broadcast first
//     and byte-unchanged, retention best-effort (a failure warns and is
//     absorbed). The storage_gen stamp is the ONLY retention gate (the log
//     is the snapshot's source of truth and cannot be switched off;
//     unstamped compat sessions stop writing) — bubble_history narrows to
//     the reply/hint switch (§5.5). Lazy Append-side creation covers every
//     path that reaches the tap (R1-Y1).
//   - MR-B 写路径折叠 (2026-09-18 spec §7 / D1): the retention pass routes
//     through a per-session CreateFoldAccumulator — the BROADCAST stays
//     raw-verbatim per event; only the DISK rows fold (non-foldable rows
//     pass through same-reference; foldable streaming events are absorbed
//     until threshold/terminal rows, t-b3/t-b4).
//   - MR-B drain (t-b5, §7 正常重启段): FlushAllStructuredTaps_ (shutdown
//     chain, before structured_storage.CloseAllFds) and CleanupStructuredTap_
//     (session stop) additionally drain each entry's accumulator — every
//     ACTIVE message gets ONE trailing increment row (no terminal: the
//     message is unfinished; read-side folds it as streaming, same as
//     today's interrupted-message rendering). Consuming by design — the
//     shutdown drain followed by the KillAll teardown drain must not
//     double-append (a double append = read-side double concat). A drain is
//     NOT a teardown: the entry survives FlushAllStructuredTaps_. SIGKILL/
//     power-loss loses ≤10s/32KB of in-flight tail (D1 accepted).
//   - FlushStructuredTap_ / FlushAllStructuredTaps_ (spec §5.4 Y1 / §5.7):
//     on-demand drains through the same FlushBatch_ path (snapshot
//     pre-read + shutdown), pending timer cancelled first; a drain is NOT
//     a teardown — the per-session entry survives.
//   - GetStructuredHotEvents_ (t-b6, spec §7): the snapshot hot segment's
//     raw-event source switches to the tap side — increment rows carry
//     minted ids + aggregated content (the client's id gate needs ORIGINAL
//     fragment ids), and pending segments have no disk rows at all. null
//     (no live entry) = the caller's disk-hot_rows fallback.
//
// ParseRawTailStructured_ is the snapshot-time one-shot reparser (spec §4.3):
// it re-parses the ORIGINAL raw tail bytes (not any derived/filtered buffer)
// so shard groups split across the tail boundary reassemble, and it disposes
// the parser (Y1) so an incomplete group at the tail end leaves no dangling
// 2s timer.
//
// Wiring into ctx / HandlePtyData / CleanupSessionResources_ is task s-5;
// this module owns the per-session state machine only. Scheduler injection
// (opts param) follows the OscStructuredStreamParser constructor convention
// for testability; schedulers are captured into the per-session state at
// creation because CleanupStructuredTap_ takes no opts and must cancel the
// batch timer with the same scheduler that armed it.

import { ObserveWorkspaceTool_ } from "./workspace-files.mjs";
import { OnRunStateAdvanced_ } from "./run-control.mjs";
import { OnKillTaskResult_ } from "./shell-kill.mjs";
import { MaybeRequestRename_ } from "./session-title.mjs";
import { OscStructuredStreamParser } from "./osc-structured-stream-parser.mjs";
import { MakeStatusMessage, MakeStructuredEventMessage, MSG } from "../protocol.mjs";
import { Broadcast, BroadcastSession } from "../utils/broadcast.mjs";
import { IsStructuredGen_ } from "./storage-gen.mjs";
import { CreateFoldAccumulator } from "./structured-fold.mjs";
import { LOOP_MARK_MIN_BYTES, LoopMark_, LoopMarkExit_, LoopTraceAll_ } from "./loop-stall.mjs";

// One structured-event broadcast per 16ms window per session (mirrors
// DATA_BATCH_MS in utils/broadcast.mjs — the raw path batches at the same
// cadence, keeping structured and xterm rendering in lockstep).
const TAP_BATCH_MS = 16;

// Submission-receipt index bound (2026-10-27 W2 F3). 256 matches the CLI's
// own seen-submissions bound and the registry's MAX_SUBMITTED order of
// magnitude; receipts only need to outlive one W2 window (15s). An id still
// in the CLI's queue projection is re-stamped on every queue_state emit, so
// only ids that LEFT the projection ≥MAX events ago can be evicted while
// their probe is pending — beyond the bound the probe simply sees no
// evidence (an accepted, bounded loss: the notice may fire for an input the
// CLI received), because the ID-FUL path deliberately does not consult the
// generic echo.
const MAX_SUBMISSION_RECEIPTS = 256;

// The wire keys that can carry a submission id inside a queue_state event
// (CLI: src/utils/queueStateStructuredEmit.ts — items + drained/popped/
// removed are {id,mode}/{id,text,mode} lists, consumed is a uuid string
// list). Exported so the cross-repo drift pin in the test suite can compare
// this list against the CLI emitter instead of both sides hardcoding it.
export const QUEUE_STATE_RECEIPT_KEYS = Object.freeze(["items", "drained", "popped", "removed", "consumed"]);

/**
 * Record "the CLI demonstrably saw submission <id>" at wall-clock now.
 * Insertion order = recency (re-inserting moves the id to the tail), so the
 * cap drops the oldest receipt.
 */
function RecordSubmissionReceipt_(entry, submission_id) {
  if (typeof submission_id !== "string" || submission_id.length === 0) return;
  // Entries are created with the Map, but be total anyway: this runs on the
  // PTY data path where a throw would abort the rest of the chunk (status
  // transitions / run observations), not just the tap.
  if (!(entry.receipts_ instanceof Map)) entry.receipts_ = new Map();
  entry.receipts_.delete(submission_id);
  entry.receipts_.set(submission_id, Date.now());
  while (entry.receipts_.size > MAX_SUBMISSION_RECEIPTS) {
    entry.receipts_.delete(entry.receipts_.keys().next().value);
  }
}

/**
 * Record the echoed TEXT a user_message carried for one submission id
 * (2026-12-11 input-delivery-guarantee §4.7). Same bounded FIFO as the
 * receipts map. Never throws — a non-string text simply records nothing.
 */
function RecordSubmissionEchoText_(entry, submission_id, text) {
  if (typeof submission_id !== "string" || submission_id.length === 0) return;
  if (typeof text !== "string") return;
  if (!(entry.echo_text_ instanceof Map)) entry.echo_text_ = new Map();
  entry.echo_text_.delete(submission_id);
  entry.echo_text_.set(submission_id, text);
  while (entry.echo_text_.size > MAX_SUBMISSION_RECEIPTS) {
    entry.echo_text_.delete(entry.echo_text_.keys().next().value);
  }
}

/**
 * queue_state receipts (2026-10-27 W2 F3): every id the CLI's queue
 * projection admits to — `items` (post-change projection: it is IN the
 * queue) and the drained/popped/removed/consumed extras (it LEFT the queue,
 * which likewise proves the CLI had it). Web submissions carry the client
 * submission_id as the QueuedCommand uuid (REPL semantic-submit handler →
 * onSubmit options.uuid), so these ids match what RecordInputSubmit stored.
 */
function RecordQueueStateReceipts_(entry, content) {
  if (!content || typeof content !== "object") return;
  // Array.isArray, not `?? []`: wire data is untrusted (pi emitters and
  // future CLI schema drift both land here) and a non-iterable field must
  // degrade to "no receipt", never throw into the PTY data path.
  // Driven by QUEUE_STATE_RECEIPT_KEYS so the cross-repo drift pin covers
  // the list this loop actually reads — not a parallel copy.
  for (const key of QUEUE_STATE_RECEIPT_KEYS) {
    const list = content[key];
    if (!Array.isArray(list)) continue; // untrusted wire: non-arrays degrade
    for (const item of list) RecordSubmissionReceipt_(entry, typeof item === "string" ? item : item?.id);
  }
}

/**
 * Is this OSC frame from the CLI process the run registry currently has
 * bound (2026-10-27 F3, review)? Mirrors run-registry.OnRunControl's nonce
 * gate: a frame bearing a different nonce came from a process that has
 * already been replaced, so its evidence must not count for the current
 * submission. Unknowable cases fail OPEN (accept the evidence): no registry /
 * no bound nonce yet (fresh CLI before ObserveCli binds), or an older CLI
 * whose run-control frames carry no nonce — absence of proof is not proof.
 */
function IsCurrentProcessNonce_(ctx, session_id, process_nonce) {
  try {
    const bound = ctx.run_registry?.BoundNonce?.(session_id) ?? null;
    if (bound === null) return true;
    if (typeof process_nonce !== "string" || process_nonce.length === 0) return true;
    return process_nonce === bound;
  } catch {
    return true;
  }
}

/**
 * Tap LIVE PTY bytes for OSC 9997 structured events. Called from the PTY
 * data path (HandlePtyData, task s-5) with the same chunk the raw path sees;
 * must never affect the raw `data` broadcast or persistence.
 *
 * @param {object}  ctx
 * @param {string}  session_id
 * @param {Buffer|string} data   raw PTY bytes
 * @param {boolean} [is_replay]  true for historical/replayed bytes — skip
 *                               entirely (no parse, no broadcast, no seen)
 * @param {object}  [opts]       scheduler injection ({ setTimeout_,
 *                               clearTimeout_ }); captured into the
 *                               per-session state on first call
 */

/** Fold a CLI param_change into the session row + broadcast (see the call
 *  site). Only the fields the CLI actually announced are patched; an
 *  unchanged value is a no-op (the web-driven feature path already updated
 *  the row optimistically before writing `/model <id>` into the PTY). */
function ApplyParamChange_(ctx, session_id, params) {
  // Effort announced by the CLI (e.g. /effort) follows the CLI. Model is
  // deliberately NOT folded: the top-bar dropdown is the primary control
  // (one-way: dropdown → session, applied by respawning the PTY). A CLI-side
  // `/model` must not overwrite the dropdown's value.
  if (params === null || typeof params !== "object") return;
  if (typeof params.thinking_effort !== "string" || params.thinking_effort.length === 0) return;
  const session = ctx.session_store?.Get?.(session_id);
  if (!session || session.features?.effort === params.thinking_effort) return;
  const updated = ctx.session_store.Update(session_id, {
    features: { effort: params.thinking_effort },
  });
  if (updated) {
    Broadcast(ctx, { type: MSG.SESSION_UPDATED, session_id, session: updated });
  }
}

export function HandleStructuredTapData(
  ctx,
  session_id,
  data,
  is_replay = false,
  opts = {},
) {
  if (ctx.config?.structured_render === false) return;
  if (is_replay) return;
  if (!ctx.structured_tap) return;

  let entry = ctx.structured_tap.get(session_id);
  if (entry === undefined) {
    const {
      setTimeout_ = setTimeout,
      clearTimeout_ = clearTimeout,
      now_,
      make_id_,
    } = opts;
    entry = {
      parser: new OscStructuredStreamParser({ setTimeout_, clearTimeout_, now: now_ }),
      batch: [],
      timer: null,
      seen_any_: false,
      dialog_: undefined,
      // Submission receipts (2026-10-27 W2 F3): submission_id → wall-clock ts
      // of the live event that proved the CLI saw it (user_message input_id
      // echo / queue_state id / run_control submit result). Read by the
      // watchdog's W2 swallow detector — see GetSubmissionReceiptAt_.
      receipts_: new Map(),
      // Echo TEXT per submission id (2026-12-11 input-delivery-guarantee
      // §4.7): the user_message that names this submission carries the text
      // the CLI actually took. The end-to-end verifier compares it with what
      // the server submitted — a receipt alone only proves "something
      // arrived", not "the same bytes arrived" (L10). Separate from
      // receipts_ so GetSubmissionReceiptAt_'s number contract is untouched.
      echo_text_: new Map(),
      // MR-B 写路径折叠(§7):per-session fold 累积器 —— 吸收只发生在
      // FlushBatch_ 的门控落盘通道(见下),parse 时不触碰;now_/make_id_
      // 随调度注入一并捕获(测试假钟/定 id)。
      accumulator: CreateFoldAccumulator({ now_, make_id_ }),
      // Turn-start early rename (spec 2026-11-25 §5.1): user_message arms,
      // the first MAIN-THREAD assistant_message/tool_call of that turn fires
      // one MaybeRequestRename_(trigger:"turn_start") — for DEFAULT-named
      // sessions only (spec 2026-11-25-session-intent §5.4; ai-named refresh
      // is judged after the turn settles). undefined = 未 arm
      // (server restart mid-turn → 下次 user_message 才恢复)。
      rename_turn_: undefined,
      setTimeout_,
      clearTimeout_,
    };
    ctx.structured_tap.set(session_id, entry);
  }

  const events = entry.parser.Parse(data);
  if (events.length === 0) return;

  entry.seen_any_ = true;
  // Watchdog anchor (2026-10-05 spec §6.3): wall-clock stamp refreshed by
  // every parsed live batch — W1's "no structured events" side. Date.now()
  // directly (no injection): tests assert ≈-now tolerance, the watchdog
  // injects its own clock for the "now" side of the comparison.
  entry.last_event_at_ = Date.now();
  entry.batch.push(...events);
  // dialog_ tracking (bubble UI spec §5.1 末): iterate the SAME events the
  // batch just absorbed. The structured batch is never altered (verbatim
  // red line); tui_dialog transitions ADDITIONALLY mirror into the session
  // row + a global status-extra broadcast (2026-11-09 design A) so the
  // sidebar can show "waiting for answer" for sessions the browser is not
  // subscribed to. Later tui_dialog events in one chunk override earlier
  // ones (last wins). The retained `payload` is the open event's FULL content
  // object (options table / form schema / detail) — plan s-12:
  // HandleDialogRespond translates the answer against exactly this wire
  // shape (a same-rid re-open with changed content keeps the LATEST payload,
  // R1).
  for (const ev of events) {
    if (ev.type === "tool_call" || ev.type === "tool_result") {
      try { ObserveWorkspaceTool_(ctx, session_id, entry, ev); }
      catch { /* An invalid or unavailable output must never interrupt PTY delivery. */ }
    }
    // Run-control results (2026-10-14 interrupt §6.2 step 5): only LIVE
    // events reach this loop (replay never taps), so a snapshot can never
    // re-drive a control action. The event itself still flows to the batch
    // and structured.log unchanged.
    const rc = ev.type === "system" ? ev.metadata?.run_control : undefined;
    // run_control submit result = the CLI ANSWERED about this exact
    // submission (accepted-without-turn / rejected / no_turn) — receipt
    // regardless of the result: it proves the frame reached the CLI, which
    // is precisely what W2's "尚未被 CLI 接收" notice would deny. Nonce-gated
    // like every other run-control consumer (run-registry.OnRunControl): a
    // late frame from a RETIRED process (respawn / rebind) must not vouch
    // for the current one.
    if (rc && rc.op === "submit" && IsCurrentProcessNonce_(ctx, session_id, rc.process_nonce)) {
      RecordSubmissionReceipt_(entry, rc.submission_id);
    }
    if (rc && rc.op === "kill_task") {
      // bubble-shells §5.3: shell kill acks never enter the interrupt
      // intent table — their own waiter table settles them.
      try {
        OnKillTaskResult_(ctx, session_id, rc);
      } catch (err) {
        console.warn(`[shell-kill] ${session_id}: kill_task result handling failed: ${err.message}`);
      }
    } else if (rc && ctx.run_registry) {
      try {
        OnRunStateAdvanced_(ctx, session_id, ctx.run_registry.OnRunControl(session_id, rc));
      } catch (err) {
        console.warn(`[run-control] ${session_id}: run_control handling failed: ${err.message}`);
      }
    }
    if (ev.type === "param_change") {
      // CLI-side /model or /effort switched the live model. The session row
      // is the header/sidebar's display authority (features.model / effort)
      // — without this fold, a CLI-initiated switch leaves the web chrome
      // showing the spawn-time model (reported as "top-left disagrees with
      // the /model result"). Update + broadcast the authoritative row.
      ApplyParamChange_(ctx, session_id, ev.content?.params);
    }
    if (ev.type === "user_message") {
      // Watchdog anchor (spec §6.3 W2): the CLI echoes user_message
      // immediately at submit — its stamp is the "input was received"
      // signal the swallow detector compares against the submit ts.
      entry.last_user_message_at_ = Date.now();
      // Id-less form of the same echo (2026-12-11 §4.7 legacy verification):
      // an old CLI mints its own queue uuid, so the text of the LAST echo is
      // the only content evidence a legacy submit has.
      entry.last_user_message_text_ = typeof ev.content?.text === "string" ? ev.content.text : null;
      entry.last_user_message_truncated_ = ev.metadata?.truncated === true;
      // Per-submission form of the same echo (2026-10-27 W2 F3): the echo
      // names which input it echoes (content.input_id = queue uuid =
      // submission_id), so a stale echo can no longer vouch for a NEWER
      // submit than the one it came from.
      RecordSubmissionReceipt_(entry, ev.content?.input_id);
      if (ev.content?.input_id && !ev.agent_id) {
        try {
          ctx.goals?.receipt(session_id, ev.content.input_id, "consumed");
          ctx.goals?.receipt(session_id, ev.content.input_id, "running");
        } catch { /* status projection cannot break input processing */ }
      }
      // Same echo, text form: what the CLI actually took for that id.
      RecordSubmissionEchoText_(entry, ev.content?.input_id, ev.content?.text);
      // Turn-start early rename (spec 2026-11-25 §5.1): arm on every user
      // input, so several queued inputs consumed by one turn still produce
      // exactly one fire (all arm before the first output event).
      //
      // A user_message that arrives MID-turn (after this turn already fired)
      // re-arms and can fire again: it is the "another queued input joined
      // the conversation" case, and the second attempt is a useful retry for
      // a still-default-named session. Do not "fix" this into a per-turn
      // latch without re-reading §5.1.
      entry.rename_turn_ = "armed";
    } else if (ev.type === "queue_state") {
      RecordQueueStateReceipts_(entry, ev.content);
    } else if (
      (ev.type === "assistant_message" || ev.type === "tool_call") &&
      !ev.agent_id &&
      entry.rename_turn_ === "armed"
    ) {
      // First MAIN-THREAD output event of this turn = "AI started working on
      // the intent". Subagent-attributed events carry agent_id and must not
      // fire (nor consume the arm — the main thread may still speak).
      entry.rename_turn_ = "fired";
      MaybeEarlyRename_(ctx, session_id);
    }
    if (ev.type !== "tui_dialog") continue;
    if (ev.content?.status === "closed") {
      const was_tracked = entry.dialog_ !== undefined
        && entry.dialog_?.request_id === ev.content?.request_id;
      if (was_tracked) entry.dialog_ = undefined;
      // Only a MATCHING close clears the cross-session indicator — a stale
      // closed(A) after open(B) must not blank B (same identity rule as the
      // client store).
      if (was_tracked) PublishPendingDialog_(ctx, session_id, null);
      // dispatch-orchestration hook (spec 2026-11-07 §4.3): dialog 关闭 →
      // 通知 registry(auq_resolved / deadline 清零)。fire-and-forget:
      // 派发监控失败永不连累 tap 主路径;registry 侧判 parent_session_id,
      // 非子会话零事件。
      try {
        ctx.dispatch_registry?.OnDialogClosed?.(session_id, ev.content?.request_id);
      } catch { /* never break the tap */ }
    } else {
      const prev_request_id = entry.dialog_?.request_id;
      entry.dialog_ = { request_id: ev.content?.request_id, kind: ev.content?.kind, payload: ev.content };
      // design A: publish on a NEW dialog identity only. Multi-select emits
      // one open frame per toggle with the SAME request_id — presence and
      // opened_at must not churn on those payload mirrors (dispatch registry
      // below still sees every frame; that arm's contract is different).
      if (prev_request_id !== entry.dialog_.request_id) {
        PublishPendingDialog_(ctx, session_id, {
          request_id: entry.dialog_.request_id ?? null,
          kind: entry.dialog_.kind ?? null,
          opened_at: Date.now(),
        });
      }
      // dispatch-orchestration hook(同上):dialog 开(含同 rid re-open,
      // registry 侧取最新 payload)→ auq_pending。
      try {
        ctx.dispatch_registry?.OnDialogOpened?.(session_id, entry.dialog_);
      } catch { /* never break the tap */ }
    }
  }
  if (!entry.timer) {
    entry.timer = entry.setTimeout_(
      () => FlushBatch_(ctx, session_id, entry),
      TAP_BATCH_MS,
    );
  }
}

/**
 * Turn-start early rename driver (spec 2026-11-25 §5.1/§5.2, narrowed by
 * spec 2026-11-25-session-intent §5.4).
 *
 * Fired once per turn on the first main-thread assistant/tool event, for
 * DEFAULT-named sessions only — first naming must be fast. AI-named refresh
 * is decided after the turn settles by the quiet-window intent judge
 * (session-intent.mjs), so this hook must not pre-empt it.
 *
 * Everything is wrapped: this runs on the PTY data path, where a throw would
 * abort the rest of the chunk (status transitions, run observations), not
 * just the rename. Same contract as the dispatch_registry hooks above.
 *
 * Internal; not exported. Test seam: ctx._request_rename_override.
 */
function MaybeEarlyRename_(ctx, session_id) {
  try {
    // Default-named sessions only (spec 2026-11-25-session-intent §5.4).
    // AI-named refresh is decided AFTER the turn settles by the quiet-window
    // intent judge; firing here would pre-empt it with a blind summary.
    // A missing store means we cannot prove "default" → stay conservative.
    const session = ctx.session_store?.Get?.(session_id);
    if (!session || session.name_source !== "default") return;
    const request = ctx._request_rename_override || MaybeRequestRename_;
    request(ctx, session_id, { trigger: "turn_start" });
  } catch { /* never harm the PTY path */ }
}

function FlushBatch_(ctx, session_id, entry) {
  entry.timer = null;
  if (entry.batch.length === 0) return;
  const events = entry.batch;
  entry.batch = [];
  const serialized = BroadcastSession(ctx, session_id, MakeStructuredEventMessage(session_id, events), "structured-event");
  // structured.log retention (2026-09-17 spec §5.3 / H2): the storage_gen
  // stamp is now the ONLY retention gate — the log is the snapshot's source
  // of truth and cannot be switched off; bubble_history narrows to the
  // reply/hint switch (§5.5). Unstamped (compat) sessions stop writing.
  // structured_render=0 already no-ops the whole tap upstream (:80).
  //
  // MR-B 写路径折叠(spec 2026-09-18 §7 / D1): 广播面完全不动 —— 上方 RAW 批
  // verbatim 照旧(方案甲红线);落盘面改走累积器:非 foldable 逐条同引用
  // verbatim 直通(D1 路径不动),foldable streaming 吸收(阈值/终态时以增量
  // 行/终态行出,t-b3/t-b4)。吸收在此门控落盘通道单点发生 —— 未盖章会话
  // 累积器零状态。
  if (IsStructuredGen_(ctx, session_id) && ctx.structured_storage) {
    // 事件循环停顿取证(2026-11-08 卡死事故):大 batch 的同步落盘/DB 转发
    // (param_change 可达 71KB × 22 分片重装配) 是候选停顿点。只对大 batch
    // 打 mark,常规 1-3 条小事件零开销。
    // 2026-12-16: the old gate `events.length > 1` matched essentially every
    // 16ms flush (batches are typically 2-5 events) → two sync console.log
    // lines per 16ms, ~66MB/h of loop-mark noise and a 3s event-loop stall on
    // the Mac node. Gate on the serialized payload size (same 16KB threshold
    // as the pty marks) instead, plus the explicit param_change / trace-all
    // escape hatches.
    const trace_append = (LoopTraceAll_() || events[0]?.type === "param_change"
      || (typeof serialized === "string" && serialized.length >= LOOP_MARK_MIN_BYTES))
      ? LoopMark_("tap.append", `${session_id} n=${events.length} ${events[0]?.type ?? ""}`)
      : 0;
    try {
      ctx.structured_storage.Append(session_id, entry.accumulator.Append(events));
    } catch (err) {
      console.warn(`[structured-storage] Append ${session_id} failed: ${err?.message}`);
    } finally {
      LoopMarkExit_("tap.append", trace_append, session_id);
    }
  }
}

/**
 * Idempotent per-session teardown (task s-5 wires this into
 * CleanupSessionResources_): cancel the batch timer, flush the pending batch,
 * drain the accumulator tail (t-b5 — session stop must not lose in-memory
 * increment segments), dispose the parser (Y1 — no dangling shard-group
 * timers), delete the entry.
 */
export function CleanupStructuredTap_(ctx, session_id) {
  if (!ctx.structured_tap) return;
  const entry = ctx.structured_tap.get(session_id);
  if (entry === undefined) return;

  if (entry.timer) {
    entry.clearTimeout_(entry.timer);
    entry.timer = null;
  }
  FlushBatch_(ctx, session_id, entry);
  DrainAccumulator_(ctx, session_id);
  entry.parser.Dispose_();
  // design A: teardown drops any open dialog with the PTY — clear the
  // cross-session indicator even on paths that never emit a closed frame.
  // (After Dispose_ so the t-b5 teardown chain pin Flush→Drain→Dispose
  // stays contiguous.)
  if (entry.dialog_ !== undefined) {
    entry.dialog_ = undefined;
    PublishPendingDialog_(ctx, session_id, null);
  }
  ctx.structured_tap.delete(session_id);
}

// t-b5 (spec 2026-09-18 §7 正常重启段): drain one session's accumulator
// tails to disk — every ACTIVE (non-terminated) message gets ONE trailing
// increment row (no terminal: the message is unfinished; read-side folds it
// as streaming, same as today's interrupted-message rendering). Consuming by
// design: the shutdown-chain drain (FlushAllStructuredTaps_) followed by the
// KillAll session-teardown drain (CleanupStructuredTap_) must not
// double-append — a double append = read-side double concat. Best-effort like
// the retention pass (a throw warns and is absorbed). Same storage_gen gate:
// unstamped (compat) sessions never fed their accumulator, so drain no-ops.
function DrainAccumulator_(ctx, session_id) {
  const entry = ctx.structured_tap?.get(session_id);
  if (entry === undefined) return;
  if (!IsStructuredGen_(ctx, session_id) || !ctx.structured_storage) return;
  try {
    const rows = entry.accumulator.Drain_();
    if (rows.length === 0) return;
    ctx.structured_storage.Append(session_id, rows);
  } catch (err) {
    console.warn(`[structured-storage] drain ${session_id} failed: ${err?.message}`);
  }
}

/**
 * Has this session ever produced a live (non-replay) structured event?
 * Snapshot threshold input (spec §4.3): a session that emitted events before
 * a server restart has no tap state but still has 9997 frames in its raw
 * tail — the snapshot path re-parses the tail and ORs both signals.
 */
export function HasSeenStructured_(ctx, session_id) {
  return !!ctx.structured_tap?.get(session_id)?.seen_any_;
}

/**
 * Cross-session "waiting for answer" publication (2026-11-09 design A).
 * Mirrors the tap's tracked dialog into the session row (authoritative
 * snapshot: session-list / reconnect) AND sends an immediate global status
 * broadcast (low-latency live path; status is not interest-filtered, so a
 * browser with no pane open on this session still learns). The structured
 * event batch itself stays verbatim/untouched.
 *
 * Fire-and-forget: a failed store write or broadcast must never break the
 * PTY data path. Unit-test taps without a session_store are inert (the tap's
 * existing broadcast-shape pins stay byte-identical).
 */
function PublishPendingDialog_(ctx, session_id, value) {
  if (!ctx.session_store) return;
  try {
    ctx.session_store.Update(session_id, { pending_dialog: value });
  } catch { /* row may be mid-delete — indicator is best-effort */ }
  try {
    const row = ctx.session_store.Get(session_id);
    if (row) {
      // Plain Broadcast (not throttled): open/close transitions are rare and
      // every one of them must land — a throttled drop would leave the
      // indicator stale until the next unrelated status broadcast. Broadcast
      // the ROW value (not the argument) so a failed Update can never make
      // the live view disagree with the snapshot.
      Broadcast(ctx, MakeStatusMessage(session_id, row.status, {
        pending_dialog: row.pending_dialog ?? null,
      }));
    }
  } catch { /* never break the tap */ }
}

/**
 * Current open-dialog state for a session (bubble UI spec §5.1 末 / §5.3):
 * `{ request_id, kind, payload }` while a tui_dialog is open; undefined after
 * closed, cleanup, or never-opened. HandleDialogRespond matches the inbound
 * request_id against this to drop stale answers (post-closed double-clicks)
 * before any translated keystroke reaches the PTY, and reads `payload` (the
 * open event's content) to translate the answer (options table / form
 * schema, plan s-12).
 */
export function GetDialogState_(ctx, session_id) {
  return ctx.structured_tap?.get(session_id)?.dialog_;
}

/**
 * Allocate the next OSC 9996 semantic-respond `seq` for a session (AUQ
 * multiselect semantic-respond spec 2026-10-04 §3.2 / Y2): a per-PTY-session
 * monotonic counter living ON the tap entry — the entry is created once per
 * PTY session and deleted only by CleanupStructuredTap_, so a browser WS
 * reconnect can never zero it (Y2: a reconnect-zeroed counter makes every
 * re-sent frame's seq ≤ lastSeq; the CLI seq guard would swallow them all
 * and the pending dialog would never clear). No entry (dialog never opened /
 * already cleaned) is not an error: the frame still needs a starting seq —
 * returns 1 WITHOUT side-creating an entry.
 */
export function AllocateSemanticRespondSeq_(ctx, session_id) {
  const entry = ctx.structured_tap?.get(session_id);
  if (entry === undefined) return 1;
  entry.semantic_seq_ = (entry.semantic_seq_ ?? 0) + 1;
  return entry.semantic_seq_;
}

/**
 * Hot-segment raw events for a session snapshot (t-b6, spec 2026-09-18 §7):
 * the margin window's ORIGINAL events off the tap-side fold accumulator's raw
 * ring. B's disk tail lags ≤10s/32KB for in-progress messages and its
 * increment rows carry minted ids + aggregated content — NOT the fragment
 * ids the client's id gate dedups on — and a pending segment has no disk
 * rows at all (the ring is its only snapshot path), so the snapshot's hot
 * segment must source from the tap side. The cut predicate is whole-increment-
 * line (mirroring the disk cold-side row-time predicate exactly: no fragment
 * is ever served cold+hot twice).
 *
 * Returns null when the session has no live tap entry (the caller falls back
 * to disk hot_rows — the pre-B shape); an existing entry is authoritative:
 * an empty array is an actually-empty hot window, never a fallback trigger.
 *
 * budget (drift Y1 fix, passed through to HotEvents_): { max_events,
 * max_bytes } — whole-ring-unit shed from the oldest end when the hot segment
 * ALONE would exceed the snapshot full-window caps (N concurrent pending
 * flood segments); null = unbudgeted (pre-fix shape for callers that don't
 * inject one).
 *
 * suppress (MR③ t-c4, spec v2 §7.3 S3 — passed through to HotEvents_):
 * Set<message_id> = the DB messages-table group-key全集 (t-c5 caller's
 * SELECT message_id FROM messages). Units of a suppressed message whose
 * covering row is already in the DB are suppressed hot-side (zero
 * double-serve against the DB cold window); pending units stay hot WHILE
 * STREAMING — a pending unit silent past the accumulator's pending staleness
 * bound is dropped from the hot segment (2026-11-19 ghost-message incident:
 * a lost completion frame otherwise replays an hours-old reply tail as the
 * newest hot content on every snapshot); non-foldable raw events are
 * untouched (immutable events-seam time predicate). null = unsuppressed
 * (pre-MR③ shape for callers that don't inject one).
 */
export function GetStructuredHotEvents_(ctx, session_id, cut, budget = null, suppress = null) {
  const entry = ctx.structured_tap?.get(session_id);
  if (entry === undefined) return null;
  return entry.accumulator.HotEvents_(cut, budget, suppress);
}

/**
 * One-shot reparse of the ORIGINAL raw tail for session snapshots (spec §4.3).
 * A fresh parser is used (no cross-session state reuse); shard groups split
 * across the tail reassemble here. Dispose_ (Y1) guarantees no residual timer
 * for a group left incomplete at the tail end.
 *
 * @param {Buffer|string} raw_tail
 * @param {object} [opts]  scheduler injection ({ setTimeout_, clearTimeout_ })
 * @returns {object[]}     parsed StructuredEvents (CLI-native, verbatim)
 */
export function ParseRawTailStructured_(raw_tail, opts = {}) {
  const {
    setTimeout_ = setTimeout,
    clearTimeout_ = clearTimeout,
  } = opts;
  const parser = new OscStructuredStreamParser({ setTimeout_, clearTimeout_ });
  const events = parser.Parse(raw_tail);
  parser.Dispose_();
  return events;
}

/**
 * Flush one session's pending tap batch NOW through the normal
 * FlushBatch_ persistence path (snapshot pre-read drain, spec §5.4 Y1;
 * shutdown per-session drain). Cancels the pending 16ms timer first so
 * the batch cannot double-flush. Best-effort: callers wrap in try/catch.
 */
export function FlushStructuredTap_(ctx, session_id) {
  const entry = ctx.structured_tap?.get(session_id);
  if (entry === undefined) return;
  if (entry.timer) {
    entry.clearTimeout_(entry.timer);
    entry.timer = null;
  }
  FlushBatch_(ctx, session_id, entry);
}

/**
 * Shutdown drain (spec §5.7): flush every session's pending tap batch —
 * symmetric to FlushAllDataBatches (raw batches). Single-source sessions
 * lose their tail permanently without this, so it is a mandatory drain,
 * not carried debt. Best-effort per session. t-b5 (§7 正常重启段): each
 * session's batch flush is followed by its accumulator drain, so in-memory
 * increment segments land as trailing increment rows BEFORE the shutdown
 * sequence reaches structured_storage.CloseAllFds (PreExitDrain order).
 */
export function FlushAllStructuredTaps_(ctx) {
  if (!ctx.structured_tap) return;
  for (const session_id of ctx.structured_tap.keys()) {
    try { FlushStructuredTap_(ctx, session_id); }
    catch (err) { console.warn(`[structured-tap] flush ${session_id} failed: ${err?.message}`); }
    DrainAccumulator_(ctx, session_id);
  }
}

/**
 * Wall-clock ts of the last LIVE structured event parsed for this session
 * (watchdog W1 anchor, 2026-10-05 spec §6.3), or null when the tap never
 * saw one. Null means "no events ever" — the pre-REPL shape — which W1
 * treats as infinitely stale (a session that has never emitted a single
 * structured event is definitionally pre-REPL).
 */
export function GetLastStructuredEventAt_(ctx, session_id) {
  return ctx.structured_tap?.get(session_id)?.last_event_at_ ?? null;
}

/**
 * Wall-clock ts of the last `user_message` event (CLI echo of a user input)
 * for this session, or null. Watchdog W2's swallow detector: a submit whose
 * echo does not land within W2_SWALLOW_MS was eaten by an invisible gate.
 */
export function GetLastUserMessageAt_(ctx, session_id) {
  return ctx.structured_tap?.get(session_id)?.last_user_message_at_ ?? null;
}

/**
 * Text of the last `user_message` echo for this session, or null when no
 * echo carried text (2026-12-11 §4.7 legacy verification). An old CLI mints
 * its own queue uuid, so the id-less echo is the only content evidence a
 * legacy submit has — the verifier compares it against the submitted text
 * instead of accepting "some echo arrived" as proof of delivery.
 * `truncated` marks an echo the CLI itself cut short: nothing to compare.
 */
export function GetLastUserMessageText_(ctx, session_id) {
  const entry = ctx.structured_tap?.get(session_id);
  if (!entry) return null;
  const text = entry.last_user_message_text_;
  if (typeof text !== "string") return null;
  return { text, truncated: entry.last_user_message_truncated_ === true };
}

/**
 * Wall-clock ts of the last LIVE event proving the CLI saw submission
 * `submission_id` (2026-10-27 W2 F3), or null when no such evidence exists.
 *
 * Three producer shapes feed it — all of them are CLI-side statements about
 * ONE submission id (the client's submission_id travels as the QueuedCommand
 * uuid on the semantic-submit path):
 *   - user_message echo carrying content.input_id,
 *   - queue_state items / drained / popped / removed / consumed ids
 *     (queued or drained by the CLI's own queue),
 *   - system metadata.run_control { op:"submit", submission_id } — the CLI's
 *     answer to the submission (accepted-without-turn / rejected / no_turn).
 *
 * W2 uses this to stop treating "no user_message echo" as "input not
 * received": queued input and no-turn commands are received without ever
 * producing an echo, and a 15s window is shorter than one long tool call.
 * Replay never reaches here (HandleStructuredTapData returns early), so a
 * snapshot re-read can never fabricate a receipt.
 */
export function GetSubmissionReceiptAt_(ctx, session_id, submission_id) {
  if (typeof submission_id !== "string" || submission_id.length === 0) return null;
  return ctx.structured_tap?.get(session_id)?.receipts_?.get(submission_id) ?? null;
}

/**
 * The text the CLI echoed for `submission_id` (2026-12-11 §4.7), or null when
 * no user_message naming that id has been seen. A receipt WITHOUT this means
 * "the CLI has it" (queued / settled without a turn); a receipt WITH it lets
 * the verifier prove the bytes arrived intact.
 */
export function GetSubmissionEchoText_(ctx, session_id, submission_id) {
  if (typeof submission_id !== "string" || submission_id.length === 0) return null;
  return ctx.structured_tap?.get(session_id)?.echo_text_?.get(submission_id) ?? null;
}

/**
 * Aggregate OscStructuredStreamParser stats across live tap sessions (issue
 * #84 observability). Sums the per-session counters so ops can see whether
 * shards are timing out / reviving without scraping the log. Returns null when
 * no tap session has a parser (no structured sessions live). Pure read — never
 * throws (health route callsite must not be able to fail health).
 */
export function GetStructuredTapStats_(ctx) {
  try {
    if (!ctx?.structured_tap || ctx.structured_tap.size === 0) return null;
    let any = false;
    const total = {
      groups_completed: 0,
      shard_timeouts: 0,
      shards_received: 0,
      revived_groups: 0,
      expired_evicted: 0,
      expired_lifetime_dropped: 0,
      pending_groups: 0,
      expired_groups: 0,
    };
    for (const entry of ctx.structured_tap.values()) {
      const stats = entry?.parser?.GetStats_?.();
      if (!stats) continue;
      any = true;
      for (const key of Object.keys(total)) total[key] += stats[key] ?? 0;
    }
    return any ? total : null;
  } catch {
    return null;
  }
}

export { TAP_BATCH_MS };
