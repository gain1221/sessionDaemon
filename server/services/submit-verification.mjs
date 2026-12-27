// web/server/services/submit-verification.mjs
//
// End-to-end delivery verification + classified recovery for every whole-line
// submit (spec docs/superpowers/specs/2026-12-11-input-delivery-guarantee-
// design.md §4.7). Replaces services/submit-recovery.mjs, which only covered
// win32 + >800 chars and defined "delivered" as "some user_message echoed
// after the stamp" — a truncated or crossed submission still echoes, so it
// reported success (L10).
//
// One pending record per submission, armed by services/pty-submit.mjs once
// its bytes have landed. On the state scanner's 2s tick:
//
//   exact receipt + echo text matches  → settle (delivered, intact)
//   exact receipt + echo text differs  → CONTENT MISMATCH: never auto-submit;
//                                        restore the user's draft + warn
//   id-less echo (old CLI) + text matches → settle (delivered, intact)
//   id-less echo (old CLI) + text differs → CONTENT MISMATCH, same handling
//   no receipt yet, CLI busy           → hold (the input is queued behind a
//                                        live turn, not lost)
//   no receipt, window elapsed         → ONE retry (atomic: the byte-identical
//                                        frame; legacy: ONE bare Enter — the
//                                        text is already in the input row)
//   retried and still nothing          → NOT DELIVERED: restore the draft + warn
//
// Evidence sources (structured-tap): a per-submission receipt (user_message
// input_id / queue_state id / run_control result), the echoed text for that
// id, and — for old CLIs that mint their own queue uuid — the generic
// user_message stamp at/after the record's own stamp plus that echo's text.
// The legacy arm compares text too (normalized the way the CLI's paste
// handler rewrites it): "some echo arrived" is exactly the L10 shape, and the
// measured corruption — paste-marker tails leaked into the message — echoes
// happily.

import { Broadcast } from "../utils/broadcast.mjs";
import { MSG, MakeServerNoticeMessage } from "../protocol.mjs";
import {
  GetLastStructuredEventAt_,
  GetLastUserMessageAt_,
  GetLastUserMessageText_,
  GetSubmissionReceiptAt_,
  GetSubmissionEchoText_,
} from "./structured-tap.mjs";
import { StripAnsi_ } from "./gen0-journal-synth.mjs";
import { ResendSubmit_, TRANSPORT_ATOMIC } from "./pty-submit.mjs";

/** How long each round waits for evidence before acting. */
export const VERIFY_WINDOW_MS = 1_500;

/**
 * Hard bound on a record's life. The busy guard can hold a record while the
 * CLI keeps talking; without a ceiling a permanently chatty session would
 * keep the record forever (the "missed event never settles" shape).
 */
export const VERIFY_MAX_AGE_MS = 60_000;

/** A session still emitting structured events this recently is mid-turn. */
export const VERIFY_BUSY_MS = 15_000;

/** Per-session bound — a fixed cap is easier to diagnose than a scaled one. */
export const VERIFY_MAX_PENDING = 16;

const NOT_DELIVERED_NOTICE =
  "输入已重试提交但仍未被 CLI 接收 —— 内容已恢复为草稿，请重试或新建会话";

const CONTENT_MISMATCH_NOTICE =
  "CLI 回显的输入与提交内容不一致（可能被截断或串扰）—— 原文已恢复为草稿，请核对后重试";

/**
 * The CLI reformats command-mode input before echoing it (`/name args`,
 * `! cmd` breadcrumb reduction), so a text difference there is not evidence
 * of corruption. Skip the comparison for those instead of false-firing.
 * Leading whitespace counts: `"  /help"` is still a command, and comparing it
 * would report a mismatch for a faithful delivery.
 */
function IsCommandForm_(text) {
  if (typeof text !== "string") return false;
  const head = text.trimStart();
  return head.startsWith("/") || head.startsWith("!");
}

/**
 * The legacy arm travels through the CLI's paste handler, which rewrites the
 * text before the CLI submits it (PromptInput onTextPaste: strip ANSI, `\r` →
 * `\n`, tab → four spaces). Mirror that transform so a faithful delivery
 * compares equal and only REAL corruption — truncation, cross-talk, leaked
 * paste markers — trips the mismatch.
 */
function NormalizeLegacyText_(text) {
  return StripAnsi_(text).replace(/\r/g, "\n").replaceAll("\t", "    ");
}

/**
 * @param {object} ctx AppContext
 * @param {{ now_?: () => number }} [opts] clock injection (tests)
 */
export function CreateSubmitVerification(ctx, opts = {}) {
  const { now_ = Date.now } = opts;

  /** @type {Map<string, Array<object>>} */
  const pending_ = new Map();

  function StateOff_() {
    return ctx.config?.structured_render === false;
  }

  function ListFor_(sid) {
    let list = pending_.get(sid);
    if (list === undefined) {
      list = [];
      pending_.set(sid, list);
    }
    return list;
  }

  /**
   * Arm one pending record. Called by pty-submit AFTER the bytes landed, with
   * the stamp taken BEFORE the write — an echo parsed before the stamp would
   * otherwise never count as this submission's evidence.
   */
  function Arm(sid, record) {
    if (StateOff_()) return;
    if (typeof sid !== "string" || sid === "") return;
    if (!record || typeof record !== "object") return;
    const entry = {
      submission_id: record.submission_id ?? null,
      text: typeof record.text === "string" ? record.text : "",
      transport: record.transport ?? null,
      seq: record.seq ?? null,
      at: typeof record.at === "number" ? record.at : now_(),
      first_at: typeof record.at === "number" ? record.at : now_(),
      retried: false,
    };
    const list = ListFor_(sid);
    list.push(entry);
    while (list.length > VERIFY_MAX_PENDING) {
      list.shift();
      console.warn(`[submit-verification] ${sid}: dropped the oldest pending record (cap ${VERIFY_MAX_PENDING})`);
    }
  }

  function GetPendingCount_(sid) {
    return pending_.get(sid)?.length ?? 0;
  }

  function Notify_(sid, text) {
    try {
      Broadcast(ctx, MakeServerNoticeMessage(sid, text, "watchdog"));
    } catch {
      /* observability must never break the scan */
    }
  }

  /** Restore the user's draft + toast (the client keys on the code). */
  function ReportFailure_(sid, record, code, message, reason) {
    try {
      Broadcast(ctx, {
        type: MSG.ERROR,
        code,
        session_id: sid,
        submission_id: record.submission_id,
        text: record.text,
        reason,
        message,
      });
    } catch {
      /* observability must never break the scan */
    }
  }

  function IsBusy_(sid, now) {
    const last_event = GetLastStructuredEventAt_(ctx, sid);
    return last_event !== null && now - last_event <= VERIFY_BUSY_MS;
  }

  /**
   * Exact per-submission evidence, or null. A run-registry claim counts too:
   * the CLI derived the turn's submission ids from its own queued commands.
   */
  function ExactEvidence_(sid, record) {
    if (typeof record.submission_id !== "string" || record.submission_id === "") return null;
    const receipt = GetSubmissionReceiptAt_(ctx, sid, record.submission_id);
    if (receipt !== null) return { kind: "receipt", at: receipt };
    try {
      const target = ctx.run_registry?.PeekTarget?.(sid, `pending:${record.submission_id}`);
      if (target?.kind === "turn") return { kind: "claim", at: null };
    } catch {
      /* a throwing registry is not evidence either way */
    }
    return null;
  }

  /** Old CLI that mints its own queue uuid: the generic echo is all we have. */
  function GenericEcho_(sid, record) {
    const echo = GetLastUserMessageAt_(ctx, sid);
    return echo !== null && echo >= record.at ? echo : null;
  }

  /**
   * Does the CLI's echo carry exactly what we submitted? Only answerable when
   * the echo NAMES this submission (atomic / semantic carry our id as the
   * queue uuid). Command-form input is skipped: the CLI reformats those
   * echoes by design.
   */
  function ContentMatches_(sid, record) {
    if (record.transport !== TRANSPORT_ATOMIC && record.transport !== "semantic") return true;
    if (IsCommandForm_(record.text)) return true;
    const echoed = GetSubmissionEchoText_(ctx, sid, record.submission_id);
    if (echoed === null) return true; // queued / settled without a turn — nothing to compare
    return echoed === record.text;
  }

  /**
   * Legacy arm: an old CLI mints its own queue uuid, so the id-less echo is
   * the only content evidence. "Some echo arrived" is NOT proof of intact
   * delivery — a truncated, crossed or marker-polluted submission still
   * echoes (the L10 shape this module exists to close), so compare the text.
   *
   * Answers true when there is nothing comparable: command-form input, an
   * echo the CLI itself truncated, or another pending record for the same
   * session whose echo could be the one being read.
   */
  function LegacyContentMatches_(sid, record) {
    if (IsCommandForm_(record.text)) return true;
    if (GetPendingCount_(sid) !== 1) return true;
    const echo = GetLastUserMessageText_(ctx, sid);
    if (echo === null || echo.truncated) return true;
    return NormalizeLegacyText_(echo.text) === NormalizeLegacyText_(record.text);
  }

  /**
   * The capability is the CLI's claim; a frame that went unacknowledged
   * twice disproves it for this CLI process. The registry then stops
   * offering atomic submit until a new process binds. Observability only —
   * it must never interfere with reporting the failure.
   */
  function RevokeAtomic_(sid) {
    try {
      ctx?.run_registry?.RevokeAtomic_?.(sid, "no_receipt");
    } catch {
      /* the report above already reached the user */
    }
  }

  function RetryOnce_(sid, record) {
    record.retried = true;
    record.at = now_();
    try {
      const res = ResendSubmit_(ctx, sid, record);
      if (res && typeof res.then === "function") {
        res.catch(() => { /* the next scan decides */ });
      }
    } catch {
      /* a throwing retry leaves the record to time out — the user still gets
         the notice on the next round */
    }
  }

  function ScanOnce_() {
    if (StateOff_()) return;
    const now = now_();
    for (const [sid, list] of pending_) {
      if (list.length === 0) {
        pending_.delete(sid);
        continue;
      }
      // Dead session — the records can never settle. (pty_manager may be
      // absent in unit mocks.)
      let alive = true;
      try {
        alive = ctx.pty_manager?.IsAlive?.(sid) !== false;
      } catch {
        alive = true;
      }
      if (!alive) {
        pending_.delete(sid);
        continue;
      }

      const keep = [];
      for (const record of list) {
        const exact = ExactEvidence_(sid, record);
        if (exact !== null) {
          if (ContentMatches_(sid, record)) continue;      // delivered, intact
          // Content corruption: NEVER auto-submit (a second write would send
          // a second, different prompt). Give the text back instead.
          ReportFailure_(sid, record, "SUBMIT_CONTENT_MISMATCH", CONTENT_MISMATCH_NOTICE, "content_mismatch");
          Notify_(sid, CONTENT_MISMATCH_NOTICE);
          continue;
        }
        if (GenericEcho_(sid, record) !== null) {
          if (LegacyContentMatches_(sid, record)) continue;  // old CLI: delivered, intact
          // Same rule as the exact-receipt arm: a second write would send a
          // second, different prompt. Hand the text back instead.
          ReportFailure_(sid, record, "SUBMIT_CONTENT_MISMATCH", CONTENT_MISMATCH_NOTICE, "content_mismatch");
          Notify_(sid, CONTENT_MISMATCH_NOTICE);
          continue;
        }

        const age = now - record.at;
        const expired = now - record.first_at > VERIFY_MAX_AGE_MS;
        if (!expired && age <= VERIFY_WINDOW_MS) {
          keep.push(record);                                // still inside the window
          continue;
        }
        if (!expired && IsBusy_(sid, now)) {
          keep.push(record);                                // queued behind a live turn
          continue;
        }
        if (!record.retried) {
          RetryOnce_(sid, record);
          keep.push(record);                                // second round
          continue;
        }
        ReportFailure_(sid, record, "SUBMIT_NOT_DELIVERED", NOT_DELIVERED_NOTICE, "no_receipt");
        Notify_(sid, NOT_DELIVERED_NOTICE);
        if (record.transport === TRANSPORT_ATOMIC) RevokeAtomic_(sid);
      }
      if (keep.length === 0) pending_.delete(sid);
      else pending_.set(sid, keep);
    }
  }

  return { Arm, ScanOnce_, GetPendingCount_ };
}
