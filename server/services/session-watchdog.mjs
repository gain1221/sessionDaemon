// web/server/services/session-watchdog.mjs
//
// Notice-only dual stall detector (2026-10-05 spec §6.3) — the class-level
// visibility backstop behind the gate-seed fix. Rides the session-state
// scanner's existing 2s loop (one cadence, no extra timer; wired in
// session-state-scanner.mjs ScanOnce_ via ctx.session_watchdog?.ScanOnce_()
// — spec §5, plan decision P2).
//
// W1 turn stall: status "running" + no PTY bytes for 30s AND no structured
//   events for 30s (events never seen = pre-REPL = infinitely stale) → one
//   notice per stall EPISODE; the episode flag resets on recovery (spec
//   §6.3 "PTY 输出恢复 → 重置"), while the 300s wall-clock 跨回合 cooldown
//   spaces fires ACROSS episodes — the cooldown survives the reset, so a
//   flapping session never re-notices every cycle (rule 6: wall-clock
//   timestamps only).
// W2 swallowed input: every NON-EMPTY input submit stamps a wall-clock ts
//   AND (when the client sent one) the submission_id
//   (RecordInputSubmit(sid, submission_id) — wired in ws/input-handlers.mjs
//   OUTSIDE the idle→running guard so every submit re-arms; empty/whitespace
//   submits never arm — the CLI never echoes those). The evidence set depends
//   on whether the probe carries a submission_id:
//   ① ID-LESS probe (raw-key HandleInput, old clients, and every fallback
//      where the semantic frame is not sent — win32 ConPTY, no run registry,
//      no caps.semantic_submit): the CLI mints its OWN queue uuid on those
//      paths, so the only evidence that can exist is the generic user_message
//      echo at/after the stamp (legacy/compat path).
//   ② ID-FUL probe (the OSC 9996 semantic frame actually carried the id,
//      wired in ws/input-handlers.mjs): the generic echo is IGNORED on
//      purpose — an echo belongs to whatever input it names, and an earlier
//      queued submission draining after this stamp must not vouch for it.
//      Quiet only on per-submission evidence at/after the stamp:
//        a. a tap receipt (2026-10-27 F3): the CLI echoed a user_message
//           NAMING that input_id, admitted the id to its queue projection
//           (queue_state items/drained/popped/removed/consumed), or answered
//           the submission via run_control (settle: accepted-without-turn /
//           rejected / no_turn),
//        b. a run-registry CLAIM: a CLI run tuple already listed the id, i.e.
//           a turn materialized it (ResolveTarget pending:<id> → turn).
//   Only when the applicable evidence is absent AND the session is not
//   actively emitting (busy-turn guard, review F4.1 — a streaming turn queues
//   input rather than swallowing it) does the notice fire, probe consumed.
//   Why per-id evidence exists: the old echo-only check false-fired on every
//   input the CLI legitimately received without echoing within 15s — queued
//   input behind a long silent tool call, and no-turn slash commands (which
//   settle via run_control and never echo a user_message). The notice text is
//   a factual claim ("输入尚未被 CLI 接收"), so only negative evidence may
//   back it. A pre-submit echo/receipt does NOT count.
//
// Both are NOTICE-ONLY (D3): never flip status, never write structured.log
// (point-in-time guidance, not history — reconnects don't re-serve it).
// Notices ride MakeServerNoticeMessage (system event → client default case
// → SystemRow, zero client changes). structured_render === false → the
// whole watchdog is a no-op: the notice channel IS the structured channel
// and the tap anchors don't exist for compat/xterm sessions.
//
// The scanner hook wraps every call in try/catch (spec §6.3): a watchdog
// throw must never break the state scan. opts.now_ injects the clock for
// tests (production passes nothing → Date.now).

import { Broadcast } from "../utils/broadcast.mjs";
import { MakeServerNoticeMessage } from "../protocol.mjs";
import { GetLastStructuredEventAt_, GetLastUserMessageAt_, GetSubmissionReceiptAt_ } from "./structured-tap.mjs";

const W1_STALL_MS = 30_000;    // spec D5 initial values — tune from manual_e2e
const W2_SWALLOW_MS = 15_000;
const COOLDOWN_MS = 300_000;
/**
 * Per-session bound on un-settled W2 probes (spec 2026-11-19 §4.6). A probe
 * normally settles or fires within one window; a pile-up means the evidence
 * channel is broken, and a fixed bound is easier to reason about than a
 * scaled one.
 */
const MAX_W2_PROBES = 8;

export function CreateSessionWatchdog(ctx, opts = {}) {
  const { now_ = Date.now } = opts;
  /**
   * W2 keeps a LIST of probes, not a single slot (spec 2026-11-19 §4.6).
   * A single slot meant every new submit overwrote the previous un-settled
   * probe: when the second submit's echo arrived it consumed the slot
   * silently, and a genuinely lost FIRST submit never produced a notice
   * (issue #66, 2026-11-19 Windows incident).
   *
   * @type {Map<string, {probes: Array<{at: number, id: string}>, w1_active: boolean, w1_fired_at: number, w2_fired_at: number}>}
   */
  const state_ = new Map();

  function StateFor_(sid) {
    let st = state_.get(sid);
    if (st === undefined) {
      st = { probes: [], w1_active: false, w1_fired_at: 0, w2_fired_at: 0 };
      state_.set(sid, st);
    }
    return st;
  }

  function Notify_(sid, text) {
    Broadcast(ctx, MakeServerNoticeMessage(sid, text, "watchdog"));
  }

  function CheckW1_(sid, session, now) {
    const st = StateFor_(sid);
    const last_output = ctx.pty_manager.GetLastOutputTs(sid);
    const last_event = GetLastStructuredEventAt_(ctx, sid);
    // "events never seen" (pre-REPL) counts as infinitely stale: a session
    // that has never emitted one structured event is definitionally stalled.
    const output_stale = typeof last_output === "number" && now - last_output > W1_STALL_MS;
    const event_stale = last_event === null || now - last_event > W1_STALL_MS;
    const stalled = session.status === "running" && output_stale && event_stale;

    if (!stalled) {
      // Recovery: episode over — the NEXT stall is a fresh episode (the
      // 跨回合 cooldown still spaces its fire, spec §6.3 重置 + 300s).
      st.w1_active = false;
      return;
    }
    if (st.w1_active) return; // one notice per episode
    if (st.w1_fired_at !== 0 && now - st.w1_fired_at <= COOLDOWN_MS) return;
    st.w1_active = true;
    st.w1_fired_at = now;
    Notify_(sid, `CLI 已 ${Math.floor((now - last_output) / 1000)} 秒无输出:可能在等待交互确认、长命令执行或网络重试;若持续无响应,可新建会话重试`);
  }

  /**
   * Is this submission already materialized by a CLI turn? The run registry
   * only records the id when an ACCEPTED CLI run tuple listed it (the CLI
   * derives those ids from its own queued-command uuids), so a `turn` kind is
   * proof the CLI took the input — independent of the tap (a claim arrives on
   * the OSC 9998 run-snapshot channel, not through structured events).
   * Defensive: a registry that is absent (unit ctx mocks) or throws must not
   * break the scan; absence of proof is not proof of absence, so the caller
   * falls through to its other evidence.
   */
  function ClaimedByRun_(sid, submission_id) {
    try {
      // PeekTarget, not ResolveTarget: the watchdog rides a 2s read-only scan
      // and ResolveTarget mutates (Ensure_ creates rows, PrunePending_ bumps
      // run_version without any run-state change) — a liveness probe must
      // not manufacture run-version churn for snapshot consumers.
      return ctx.run_registry?.PeekTarget?.(sid, `pending:${submission_id}`)?.kind === "turn";
    } catch {
      return false;
    }
  }

  function CheckW2_(sid, now) {
    const st = StateFor_(sid);
    if (st.probes.length === 0) return;

    // Busy-turn guard (review F4.1): while the session is ACTIVELY emitting
    // structured events, a pending submit is queued/being processed, not
    // swallowed — hold EVERY probe this round (no fire, no consume; the
    // per-probe evidence checks below still consume as soon as it lands).
    // Only when output settles AND the echo is still missing does the
    // swallow notice fire. Without this, any Enter during a >15s streaming
    // turn false-fires "再按一次 Enter" and stacks more queued input.
    //
    // Checked up-front (not per probe) because the guard is a session-level
    // property: if the CLI is mid-turn, NOTHING it holds is swallowed yet.
    const last_event = GetLastStructuredEventAt_(ctx, sid);
    const busy = last_event !== null && now - last_event <= W2_SWALLOW_MS;

    const keep = [];
    for (const probe of st.probes) {
      if (now - probe.at <= W2_SWALLOW_MS) {
        keep.push(probe);                                    // still inside the window
        continue;
      }
      if (probe.id === "") {
        // ID-LESS probe: the CLI generated its own queue uuid, so per-id
        // evidence can never exist — the generic echo is the best available
        // proof. It must be at/after the probe's own stamp (an echo from an
        // earlier submit does not count).
        const echo = GetLastUserMessageAt_(ctx, sid);
        if (echo !== null && echo >= probe.at) continue;      // delivered, quietly
      } else {
        // ID-FUL probe: only evidence NAMING this submission counts. The
        // generic echo is deliberately not consulted — it may belong to an
        // earlier queued submission draining now, and consuming this probe
        // on it would silently drop a genuinely lost input (review F3.1).
        const receipt = GetSubmissionReceiptAt_(ctx, sid, probe.id);
        if (receipt !== null && receipt >= probe.at) continue;
        if (ClaimedByRun_(sid, probe.id)) continue;
      }
      if (busy) {
        // Held, not settled and not consumed — the turn is still talking, so
        // this input is queued behind it. Survives to a later scan.
        keep.push(probe);
        continue;
      }
      // Out of evidence AND the session went quiet: this submit was lost.
      if (st.w2_fired_at !== 0 && now - st.w2_fired_at <= COOLDOWN_MS) {
        // Cooldown suppresses the NOTICE, not the probe: the user already
        // got one swallow warning; a second one this soon is noise. Keeping
        // the probe means it can still speak once the window reopens —
        // dropping it here is what let issue #66 stay invisible.
        keep.push(probe);
        continue;
      }
      st.w2_fired_at = now;
      Notify_(sid, "输入尚未被 CLI 接收 —— 可尝试再按一次 Enter;若多次无效,新建一个会话重试,并在终端直接运行一次 sessionDae 验证 CLI 可用");
      // fired → drop this probe (one notice per submit)
    }
    st.probes = keep;
  }

  function ScanOnce_() {
    if (ctx.config?.structured_render === false) return;
    const now = now_();
    const sessions = ctx.session_store.List();
    const live_ids = new Set(sessions.map((s) => s.id));
    for (const s of sessions) {
      const sid = s.id;
      if (!ctx.pty_manager.IsAlive(sid)) {
        state_.delete(sid); // dead session — drop state, no notice
        continue;
      }
      CheckW1_(sid, s, now);
      CheckW2_(sid, now);
    }
    // Deleted-session prune (review F4.2): delete flows remove the store row
    // without killing the watchdog entry — the loop above never visits them
    // again. Any state key with no store row is garbage; drop it.
    for (const sid of state_.keys()) {
      if (!live_ids.has(sid)) state_.delete(sid);
    }
  }

  /**
   * Wall-clock submit stamp. Called from BOTH input paths in
   * ws/input-handlers.mjs (HandleInput /[\r\n]/ branch + HandleInputSubmit),
   * OUTSIDE the idle→running guard: every submit re-arms the W2 probe even
   * when the session was already "running".
   *
   * `submission_id` must be passed ONLY when the OSC 9996 semantic frame
   * actually carried it (TrySemanticSubmit_ returned "sent") — on every
   * fallback path the CLI mints its own queue uuid, no per-id evidence can
   * ever match, and an id here would turn a received input into a false
   * swallow notice. It switches W2 from the generic-echo evidence to
   * per-submission receipts / run-registry claims; raw-key submits
   * (HandleInput) have no id and keep the echo evidence.
   * @param {string} session_id
   * @param {string} [submission_id]
   */
  function RecordInputSubmit(sid, submission_id = "") {
    if (ctx.config?.structured_render === false) return;
    const st = StateFor_(sid);
    const id = typeof submission_id === "string" ? submission_id : "";
    // Push, never overwrite (spec 2026-11-19 §4.6): two submits inside one
    // window each deserve their own verdict. Bounded so a permanently broken
    // evidence channel cannot grow the list without limit.
    st.probes.push({ at: now_(), id });
    while (st.probes.length > MAX_W2_PROBES) {
      st.probes.shift();
      console.warn(`[session-watchdog] W2 probe overflow ${sid}: dropped oldest (cap ${MAX_W2_PROBES})`);
    }
  }

  return { ScanOnce_, RecordInputSubmit };
}
