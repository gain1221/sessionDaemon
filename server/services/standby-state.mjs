// web/server/services/standby-state.mjs
//
// The projection (spec §4.3): requests, approvals (a set beside the request state, §4.4), intents, trigger queue,
// due-handled ledger, external numbers, counters (dispatches, followups, failures, aborts) and the deterministic
// part of working memory (§4.11). The server holds it in memory and updates it incrementally on append; it is a
// PURE FUNCTION OF THE EVENTS (本仓断线重连铁律) — a rebuild from scratch and a replay must give the same result,
// which is what the snapshot + later-segments path relies on, and what every consumer reads.
//
// Structure mirrors review-ledger's EmptyProjection/ApplyEvent/Project so the fold discipline stays familiar:
//   EmptyStandbyState()      the zero state
//   ApplyStandbyEvent(p, ev) one event onto the state (mutates p, returns p)
//   ProjectStandby(events)   fold a list from scratch
// Unknown event types throw StandbyFoldError: in a re-fold that is a fault (§4.3), never a skip.
//
// The fold is split by domain. The request's own life cycle — its thread, wakes, intents, dispatch, cancel
// and delivery rounds, approvals, the outbox, the service's fault/driver state — is ApplyStandbyEvent's
// switch below. The domains that grew beside it are handler tables of their own, each `{ [eventType]: (p, ev)
// => void }` with the same discipline, looked up before the switch: work items and the GitLab egress ledgers
// (standby-fold-workitems.mjs), long-term memory (standby-fold-memory.mjs), scheduled tasks and suggestions
// (standby-fold-schedules.mjs). What they all share is standby-fold-helpers.mjs.

import { APPROVAL_KINDS } from "./standby-events.mjs";
import { ParseFormOneRequestNumber } from "./standby-paths.mjs";
import { StandbyFoldError, TERMINAL, RollUsageDay_, Request_, Approval_, GreaterPosition } from "./standby-fold-helpers.mjs";
import { FOLD_WORK_ITEMS } from "./standby-fold-workitems.mjs";
import { FOLD_MEMORY } from "./standby-fold-memory.mjs";
import { FOLD_SCHEDULES } from "./standby-fold-schedules.mjs";

export { StandbyFoldError, GreaterPosition }; // the fold's public error type and position order — same home as before

export const STANDBY_FOLD_VERSION = 14; // bump when the fold logic changes; snapshots then re-fold (v2: M1 review fixes; v3: driver_failing_cleared keeps the recovery arc in driver_history; v4: promises settle/stamp by due, not by head position; v5: request_reopened clears the withdrawn flag and retires the old cancel round to the history — a reopened request withdraws again, and its old form-one number stays reserved; v6: the transient-abort streak and its wall-clock anchor per request — §4.6 临时错误退避后重跑, 2026-12-07 trial finding #4; v7: the in-flight wake keeps the trigger ids it carried, and a transient abort records the request's carried ones — the human trigger that lifts the backoff is one the aborted wake never saw, M1 review P2-3; v8: the solo-abort streak per request — 5A, personal-assistant §5.3: three consecutive solo aborts of a request-telling class triage; v9: plans and work items — personal-assistant M2 §3; v10: a work item's workspace, session, observed round and report — M2 §5; v11: a dialog observation no longer consumes the round — M2.5 finding; v12: the M3 read side — review comments in the thread, the reader's cursors and fault tally; v13: M4 — an MR's live state, the note ledger, follow-up counters, the observation window; v14: M6 — scheduled tasks' state and the daily count, suggestions)

/**
 * The next request-number sequence standby may stamp on what it sends form one (sbr-<agent>-<seq>, §4.13).
 * Pure over the projection: every number already stamped lives in a cancel, delivery or approval-executing
 * record. Recorders mint with NewFormOneRequestNumber(agent, NextFormOneRequestSeq(p)) — never a reused
 * number, form one's inbox dedupe is built on it.
 */
export function NextFormOneRequestSeq(p) {
  let seq = 0;
  const see = (n) => {
    const parsed = typeof n === "string" ? ParseFormOneRequestNumber(n) : null;
    if (parsed != null) seq = Math.max(seq, parsed.seq);
  };
  for (const r of Object.values(p.requests)) {
    see(r.cancel?.request_number);
    // A reopened request retires its old cancel rounds here (request_reopened): the numbers stay
    // reserved even though the current-life field moved on — form one's inbox dedupe never re-mints.
    if (Array.isArray(r.cancel_history)) for (const c of r.cancel_history) see(c?.request_number);
    see(r.delivery?.request_number);
  }
  for (const a of Object.values(p.approvals)) see(a.request_number);
  for (const o of p.orphans ?? []) see(o.request_number);
  return seq + 1;
}

export function EmptyStandbyState() {
  return {
    last_position: { segment: 0, seq: 0 }, // the highest applied position
    requests: {},                          // request_id -> request record
    approvals: {},                         // approval_id -> approval record (open ones and recently decided)
    intents: {},                           // intent_id -> intent record
    outbox: {},                            // notice_id -> notice record
    memory: { entries: {}, version: 0 },    // long-term memory projection (§4.10)
    notes: {},                             // request_id -> coordinator working-note hash + wake
    agent_notes: null,                     // today's memo (hash)
    triggers: [],                          // unhandled trigger ids, in order
    handled_triggers: new Set(),
    external_numbers: new Set(),           // dedupe of inbound external ids (§4.9)
    usage: { day: null, wakes: 0, dispatches: 0, cost_usd: 0 }, // today's counters (§4.16)
    dispatch_seq: 0,                      // the per-agent dispatch key counter (NewDispatchKey's seq)
    current_wake: null,                    // the in-flight wake (§4.5 单循环): {wake_id, requests, clean, started}
    wake_ledger: [],                       // the last few recorded wakes — the 同期 lookback (below)
    channel: { gitlab: { healthy: true, cursors: {} } },
    inbound_faults: new Map(),             // (project,iid,mark) -> {attempts,error}: the give-up tally (§4.13)
    fault: null,
    config_hash: null,
    seen_types: new Set(),                  // for fold debugging / downgrades
    plans: {},                             // M2: plan_id -> {plan_id, request_id, summary, plan_hash, items, at}
    work_items: {},                        // M2: work_item_id -> work item record (design §3.1)
    gitlab_writes: [],                     // M2.3: the egress ledger (design §6.4), oldest first
    gitlab_notes: [],                      // M4: the notes the egress posted in the owner's name — the M3 reader's ledger
    egress: { token: null },               // M2.4: {state, fingerprint, reason, expires_at, at} — the token's last verdict
    // M3: the owner-identity read side — per-project cursors, and per (project, target) the consecutive faults
    // on the target's SAME updated_at mark (a new comment starts a fresh budget).
    gitlab_read: { cursors: {}, faults: new Map() },
    // M6: per scheduled task {armed_at, paused, last_slot, last_request_id, skipped_slot}; today's fires (UTC day).
    schedules: {},
    schedule_day: { day: null, count: 0 },
    // M6: suggestions (issues assigned to the owner) and their per-project cursors + today's count (UTC day).
    suggestions: {},
    suggest: { cursors: {}, day: { day: null, count: 0 } },
  };
}

// The recent-wake ledger cap (§4.5 同期): the isolation rule asks whether OTHER wakes committed "around the
// same time" as a solo abort — a bounded lookback (16 covers the hourly cap of 12 plus margin), never a full
// history; an older wake cannot attest to the service's current health.
const WAKE_LEDGER_CAP = 16;

// The domains folded outside the switch (see the header): one table, keyed by event type.
const FOLD_DOMAINS = Object.freeze({ ...FOLD_WORK_ITEMS, ...FOLD_MEMORY, ...FOLD_SCHEDULES });

// A read-side cursor (the bot poll's, the owner-identity reader's) — one rule for both (review fix, MR !810
// #57: the two cases were the same three lines twice): monotonic by string compare, both sides the same ISO
// shape, so an out-of-order replay (segment rollover, manual re-fold) never moves a cursor backwards.
const AdvanceCursor_ = (cursors, project, after) => {
  if (after > (cursors[project] ?? "")) cursors[project] = after;
};

// Bounded fault memory, the same bound for every read-side fault map: an entry only lives while its window is
// re-offering (a settle deletes it), and a log that is never pruned would otherwise keep one row per ever-failed
// target. Keep the newest FAULT_MAP_CAP rows (insertion order = oldest first).
const FAULT_MAP_CAP = 500;
const TrimFaults_ = (faults) => {
  if (faults.size <= FAULT_MAP_CAP) return;
  for (const k of [...faults.keys()].slice(0, faults.size - FAULT_MAP_CAP)) faults.delete(k);
};

// Apply one event. `position` is the event's global position when the caller knows it (segment + seq from the
// log); a fold from a raw event list passes {segment: 0, seq: n}.
export function ApplyStandbyEvent(p, ev, position = null) {
  if (typeof ev?.type !== "string") throw new StandbyFoldError(`event without a type: ${JSON.stringify(ev)?.slice(0, 80)}`);
  const pos = position ?? { segment: 0, seq: ev.seq ?? 0 };
  // hasOwn: an event type names an entry of the tables, never an inherited property ("constructor" is no event).
  const fold = Object.hasOwn(FOLD_DOMAINS, ev.type) ? FOLD_DOMAINS[ev.type] : null;
  if (fold != null) fold(p, ev);
  else ApplyCoreEvent_(p, ev, pos);
  p.seen_types.add(ev.type);
  // Position monotonicity is the caller's log discipline; here it only records the high water.
  if (GreaterPosition(pos, p.last_position)) p.last_position = pos;
  return p;
}

// The request's own life cycle and machinery (see the header); everything else is a domain table above.
function ApplyCoreEvent_(p, ev, pos) {
  switch (ev.type) {
    case "agent_created":
      p.config_hash = ev.config_hash;
      break;
    case "config_changed":
    case "agent_config_hash_changed":
      p.config_hash = ev.config_hash;
      break;
    case "request_opened": {
      if (p.requests[ev.request_id]) throw new StandbyFoldError(`request opened twice: ${ev.request_id}`);
      p.requests[ev.request_id] = {
        request_id: ev.request_id,
        state: "received",
        title: ev.title,
        author: ev.author,
        source: ev.source,
        origin: ev.origin ?? null, // where the request came from (an api caller, a gitlab issue) — links ride here
        ...(ev.relayed === true ? { relayed: true } : {}), // the owner submitted on the author's behalf (转述)
        opened_at: ev.ts,
        requirement: ev.requirement,
        thread: [],            // [{position, kind, author, blob/…}]
        dispatch_count: 0,
        followup_count: 0,
        failure_count: 0,
        wake_failures: 0,
        wake_aborts: 0,
        // The transient-abort retry backoff (§4.6 临时错误退避后重跑): the streak of consecutive TRANSIENT
        // aborts and the wall-clock moment of the last one (TransientAbortRetryAt reads both). Absent on a
        // projection folded before the field existed — read as 0 / null, no backoff.
        transient_aborts: 0,
        last_transient_abort_at: null,
        // The trigger ids of THIS request the last transient-aborted wake carried (v7): a human trigger not
        // among them arrived after that wake was planned — the wake never saw it — so it lifts the backoff.
        transient_abort_seen: null,
        // 5A (§5.3): consecutive SOLO aborts of a request-telling class (transient, env); any non-aborted
        // outcome resets it, an abort of another class (stop, quota, unclassified) leaves it as it was.
        solo_abort_streak: 0,
        run_solo: null,       // isolation mark (§4.5 下次单独跑): {wake, reason, at} — the next wake holds it alone
        next_followup_at: null,
        promises: [],          // open promises
        current_task: null,    // {task_id, client_key, brief_hash, base_sha, repo, …}
        task_history: [],
        cancel_history: [],    // the retired cancel rounds of lives a reopen ended (their numbers stay reserved)
        approvals_open: [],
        work_items: [],                    // M2: this request's work item ids, in proposal order
        high_water: pos,       // the thread's last position
        reopened_count: 0,
        last_state_at: ev.ts,
      };
      break;
    }
    case "request_state": {
      const r = Request_(p, ev.request_id);
      if (TERMINAL(r.state) && !TERMINAL(ev.to)) {
        // A terminal request only leaves the terminal set by reopening (request_reopened), never by a bare state
        // event — the machine (m1-t4) routes reopenings through their own kind.
        throw new StandbyFoldError(`request ${ev.request_id} is terminal (${r.state}); bare move to ${ev.to}`);
      }
      r.state = ev.to;
      r.last_state_at = ev.ts;
      if (TERMINAL(ev.to)) EndRequest_(p, r);
      break;
    }
    case "request_reopened": {
      const r = Request_(p, ev.request_id);
      if (!TERMINAL(r.state)) throw new StandbyFoldError(`request ${ev.request_id} reopened while ${r.state}`);
      r.reopened_count += 1;
      r.withdrawn = false; // the withdrawal is undone, not a lingering mark — a later withdraw must re-take effect
      // The old life's cancel round retires: it is not a lingering block (a new task's withdrawal must
      // record its own round), and its form-one request number stays reserved in the history.
      if (r.cancel != null) {
        r.cancel_history.push(r.cancel);
        r.cancel = null;
      }
      r.state = "received";
      r.last_state_at = ev.ts;
      break;
    }
    case "request_declined": {
      const r = Request_(p, ev.request_id);
      r.state = "declined";
      r.last_state_at = ev.ts;
      EndRequest_(p, r);
      break;
    }
    case "request_withdrawn": {
      const r = Request_(p, ev.request_id);
      r.withdrawn = true;
      r.state = "cancelled";
      r.last_state_at = ev.ts;
      EndRequest_(p, r);
      break;
    }
    case "person_message":
    case "review_comment_recorded":
    case "coordinator_reply":
    case "clarification_asked": {
      const r = Request_(p, ev.request_id);
      // A review comment (M3) is its own thread kind — material from a project member, never the requester's words.
      const kind = ev.type === "review_comment_recorded" ? "review_comment" : ev.type;
      r.thread.push({ position: pos, author: ev.author ?? "coordinator", ts: ev.ts, ...ev, kind });
      r.high_water = pos;
      if (ev.type === "clarification_asked" && r.state === "received") r.state = "clarifying";
      if (ev.type === "person_message" && r.state === "clarifying") r.state = "received";
      break;
    }
    case "thread_digest_recorded": {
      const r = Request_(p, ev.request_id);
      r.digest = { hash: ev.digest, version: ev.version, covers_position: ev.covers_position };
      // The digest's cost lands in the SAME day envelope as the coordinator (§4.16 含线程摘要): the budget
      // gate reads one counter, so a digester that could spend without recording it would not exist.
      RollUsageDay_(p, ev.ts);
      if (typeof ev.cost_usd === "number") p.usage.cost_usd += ev.cost_usd;
      break;
    }
    case "followup_scheduled": {
      const r = Request_(p, ev.request_id);
      r.followup_count = ev.nth;
      r.next_followup_at = ev.after;
      // When this followup was scheduled — the sweep's due check reads it: 到时线程里已经有了新进展，
      // 这次跟进作废 (§4.5), progress being any thread entry stamped after this moment.
      r.followup_scheduled_at = ev.ts;
      break;
    }
    case "followup_due_handled": {
      const r = Request_(p, ev.request_id);
      if (r.next_followup_at != null) r.next_followup_at = null;
      break;
    }
    case "promise_recorded": {
      const r = Request_(p, ev.request_id);
      r.promises.push({ what: ev.what, due: ev.due, wake: ev.wake_id, at: ev.ts });
      break;
    }
    case "promise_fulfilled": {
      const r = Request_(p, ev.request_id);
      // The fulfilled promise leaves the open set, keyed by its due — a request can hold several promises
      // and creation order is not due order (the FIFO defect: the head promise used to block a later-
      // recorded, earlier-due promise from ever firing). Today's events carry `due`; an event folded before
      // that keying settles the old way (head out), which is also the legacy data's own semantics.
      if (ev.due != null) {
        const i = r.promises.findIndex((x) => x.due === ev.due);
        if (i >= 0) r.promises.splice(i, 1);
      } else if (r.promises.length > 0) {
        r.promises.shift();
      }
      break;
    }
    case "promise_overdue": {
      const r = Request_(p, ev.request_id);
      const pm = ev.due != null ? r.promises.find((x) => x.due === ev.due) : r.promises[0];
      if (pm != null) pm.overdue_notified_at = ev.at;
      break;
    }
    case "promise_due_handled": {
      const r = Request_(p, ev.request_id);
      const pm = r.promises.find((x) => x.due === ev.due);
      if (pm != null) pm.due_triggered_at = ev.at;
      break;
    }
    case "trigger_fired": {
      if (p.handled_triggers.has(ev.trigger_id)) break; // dedupe: a redelivered trigger fires once
      p.triggers.push({ id: ev.trigger_id, request_id: ev.request_id ?? null, kind: ev.kind, note: ev.note ?? null, at: ev.at, external_ref: ev.external_ref ?? null });
      break;
    }
    case "trigger_acknowledged": {
      p.triggers = p.triggers.filter((t) => t.id !== ev.trigger_id);
      p.handled_triggers.add(ev.trigger_id);
      break;
    }
    // The trigger queue's ack side also accepts a closed wake to retire the triggers it consumed (§4.5's
    // committed rule: every trigger is referenced by an action or acked).
    case "actions_retired_triggers": {
      for (const id of ev.trigger_ids) {
        p.triggers = p.triggers.filter((t) => t.id !== id);
        p.handled_triggers.add(id);
      }
      break;
    }
    case "wake_started":
      p.current_wake = { wake_id: ev.wake_id, requests: ev.requests, clean: ev.clean, started: ev.ts, triggers: Array.isArray(ev.triggers) ? [...ev.triggers] : [] };
      break;
    // Wake attribution (§4.5): per-request outcome counters, the isolation mark's lifecycle, and a short
    // ledger of recent wakes. A failure counts only on the request's ISOLATION run (`solo` — 成批失败拆开
    // 单独重跑，单独失败才计); an abort advances the streak that isolates the request (连续 2 次), and any
    // non-aborted outcome breaks the streak — that content did not kill the wake. A committed outcome clears
    // both counters and the isolation mark: the request is healthy again.
    case "wake_finished":
    case "wake_failed": {
      RollUsageDay_(p, ev.ts);
      if (ev.notes_hash != null) p.agent_notes = ev.notes_hash; // 今日备忘 (§4.11 同样经小结更新), whole-replace
      // The ending wake's carried triggers (read BEFORE it is cleared): the backoff's "seen" set below.
      const ending = p.current_wake?.wake_id === ev.wake_id ? p.current_wake : null;
      if (p.current_wake?.wake_id === ev.wake_id) p.current_wake = null;
      const outcomes = {};
      for (const [request_id, out] of Object.entries(ev.per_request ?? {})) {
        const r = p.requests[request_id];
        if (!r) continue;
        outcomes[request_id] = out.outcome;
        if (out.outcome === "failed" && out.solo !== false) r.wake_failures += 1;
        if (out.outcome === "aborted") r.wake_aborts += 1;
        else r.wake_aborts = 0;
        // The retry backoff (§4.6): a transient abort extends the streak and re-anchors the clock; any
        // non-aborted outcome ends it; an abort of another class (stop, quota, env — the pause has its own
        // clock) leaves it as it was.
        if (out.outcome === "aborted" && out.class === "transient") {
          r.transient_aborts = (r.transient_aborts ?? 0) + 1;
          r.last_transient_abort_at = ev.ts;
          // Still-pending triggers of this request that the wake carried (an abort retires nothing). null when
          // the wake's start is unknown here (a wake_started from before v7 folded elsewhere): the timestamp
          // rule then decides, as before.
          r.transient_abort_seen = ending != null && Array.isArray(ending.triggers)
            ? ending.triggers.filter((id) => p.triggers.some((t) => t.id === id && t.request_id === request_id))
            : null;
        } else if (out.outcome !== "aborted") {
          r.transient_aborts = 0;
          r.last_transient_abort_at = null;
          r.transient_abort_seen = null;
        }
        if (out.outcome === "aborted" && out.solo === true && (out.class === "transient" || out.class === "env")) {
          r.solo_abort_streak = (r.solo_abort_streak ?? 0) + 1;
        } else if (out.outcome !== "aborted") {
          r.solo_abort_streak = 0;
        }
        if (out.outcome === "committed") {
          r.wake_failures = 0;
          r.run_solo = null;
        }
      }
      p.wake_ledger.push({ wake_id: ev.wake_id, outcomes, at: ev.ts });
      if (p.wake_ledger.length > WAKE_LEDGER_CAP) p.wake_ledger.shift();
      // Every started wake — finished or failed — consumed one of the day's wake slots (§4.16; the day
      // boundary rolls the counters above, in the fold).
      p.usage.wakes += 1;
      if (typeof ev.cost_usd === "number") p.usage.cost_usd += ev.cost_usd;
      break;
    }
    case "wake_paused":
      p.wake_paused = { reason: ev.reason, at: ev.at };
      break;
    case "wake_resumed":
      p.wake_paused = null;
      break;
    case "run_solo_marked": {
      const r = Request_(p, ev.request_id);
      r.run_solo = { wake: ev.wake_id ?? null, reason: ev.reason, at: ev.ts };
      break;
    }
    case "coordinator_notes_recorded": {
      for (const [request_id, hash] of Object.entries(ev.per_request ?? {})) {
        const r = p.requests[request_id];
        if (r) r.notes_hash = hash;
      }
      break;
    }
    case "actions_committed": {
      const r = Request_(p, ev.request_id);
      r.last_committed_wake = ev.wake_id;
      break;
    }
    case "action_dropped":
      break;
    case "intent_recorded": {
      // A re-record under an EXISTING id is the log gate's sanctioned re-arm of a TERMINAL incarnation (the
      // reconcile's fresh cancel/deliver round after a settled-but-unlanded answer, §4.4 MAJOR-4). The
      // attempt counter is per intent id and must stay monotonic ACROSS incarnations: the executor derives
      // its phase batch keys from it (exec:<n>/outcome:<n>), so a counter reset to 1 replays the dead
      // incarnation's burned keys — every append skipped, the fresh round pending forever while every sweep
      // resubmits it to form one (round-2 review P1: the round never settles). The stuck wall and the
      // backoff anchors belong to THEIR incarnation instead: none carried, so the fresh round is neither
      // born "stuck" (an old first_attempt_at) nor inherits a stale demotion's backoff.
      const prior = p.intents[ev.intent_id];
      p.intents[ev.intent_id] = {
        ...(prior != null ? { attempts: prior.attempts ?? 0 } : {}),
        intent_id: ev.intent_id,
        kind: ev.kind,
        request_id: ev.request_id ?? null,
        params: ev.params,
        batch_key: ev.batch_key,
        state: "pending",
        at: ev.ts,
      };
      break;
    }
    case "intent_state": {
      const it = p.intents[ev.intent_id];
      if (!it) throw new StandbyFoldError(`intent ${ev.intent_id} state change before it was recorded`);
      // The attempt count ticks at EVERY `to: executing` — including the resume of a crash's executing
      // marker (executing→executing): the resumed attempt is as real an attempt as any other, and its
      // batch keys (exec:<n>, outcome:<n>) must never collide with the crashed round's. Skipping the
      // executing→executing case once meant the resumed round re-derived the crashed round's n: its keys
      // replayed as no-ops, the outcome never landed, and RunDue re-due'd the intent in an unbroken
      // microtask chain — a wedged event loop (the standalone review's P0). Attempt numbers stay monotonic
      // per intent, and a re-opened done intent (the sweep's resend cancel, §4.5) still re-runs with a
      // fresh n — a replayed key appends nothing, which would strand the intent in executing forever.
      // The demotion executing→pending anchors the wall clock for the backoff (§4.13 失败退避 — the due-set
      // reads nothing else; it must stay a pure function of the projection).
      if (ev.to === "executing") {
        // The hour-long wall (§4.8's 503 row) anchors at the FIRST attempt of THIS incarnation, never at the
        // intent's creation — a patiently-backing-off young intent is not stuck, and a re-recorded incarnation
        // (whose counter carried, above) starts its own wall instead of inheriting the dead round's age.
        // Wall-clock, like every other fallback clock.
        if (it.first_attempt_at == null) it.first_attempt_at = ev.ts;
        it.attempts = (it.attempts ?? 0) + 1;
      }
      if (it.state === "executing" && ev.to === "pending") it.last_attempt_at = ev.ts;
      it.state = ev.to;
      // The cancel intent's settled ANSWER rides the intent as fact (the redispatch gate reads it — a
      // round form one refused or rejected never landed, and must not veto the round that would stop
      // the still-running task). Optional: old events carry none, producers other than cancel emit none.
      if (ev.answer != null) it.answer = ev.answer;
      break;
    }
    case "dispatch_recorded": {
      const r = Request_(p, ev.request_id);
      r.dispatch_count += 1;
      // The dispatch landed: whatever deferral stretch preceded it is over (a later failure starts a fresh wall).
      r.dispatch_deferred = null;
      // The dispatch key counter (standby-paths NewDispatchKey): every recorded dispatch consumes one seq,
      // so the next mint (the commit, m1-t9) reads `dispatch_seq + 1` and keys never collide.
      p.dispatch_seq = (p.dispatch_seq ?? 0) + 1;
      // A live record is never silently dropped: a dispatch record landing on a request whose task is
      // still running (an approval answered past its world) files the displaced task into history first,
      // so the mapping and the orphan scan keep knowing it (MAJOR-2 孤儿化).
      if (r.current_task?.task_id != null) r.task_history.push({ ...r.current_task });
      r.current_task = {
        task_id: null,
        client_key: ev.task_client_key,
        brief_hash: ev.brief_hash,
        thread_high_water: ev.thread_high_water,
        base_sha: ev.base_sha,
        repo: ev.repo,
      };
      break;
    }
    case "dispatch_deferred": {
      // The dispatch prep failed again (§4.13 退避重试): the FIRST failure anchors the wall clock — the
      // hour the commit measures before handing the request to the owner as a dispatch failure measures
      // the whole failing stretch, never the latest lap. The reason rides the LATEST defer (the current
      // failure is the informative one); the since never moves once set.
      const r = Request_(p, ev.request_id);
      r.dispatch_deferred = r.dispatch_deferred == null
        ? { since: ev.ts, reason: ev.reason ?? null, wake_id: ev.wake_id ?? null }
        : { since: r.dispatch_deferred.since, reason: ev.reason ?? r.dispatch_deferred.reason, wake_id: ev.wake_id ?? r.dispatch_deferred.wake_id };
      break;
    }
    case "task_dispatched": {
      const r = Request_(p, ev.request_id);
      if (!r.current_task) throw new StandbyFoldError(`task dispatched with no dispatch record: ${ev.task_id}`);
      if (r.current_task.task_id != null && r.current_task.task_id !== ev.task_id) {
        throw new StandbyFoldError(`request ${ev.request_id} has two tasks: ${r.current_task.task_id} and ${ev.task_id}`);
      }
      r.current_task.task_id = ev.task_id;
      // The terminal invariant holds for late task landings too (review: this case bypassed it): a request
      // that ended while its Create was in flight records the task — the cancel round needs to reach it —
      // but never moves back to dispatched.
      if (!TERMINAL(r.state)) {
        r.state = "dispatched";
        r.last_state_at = ev.ts;
      }
      // Per-task keying (§4.13 review P0#5): a round armed BEFORE this dispatch (task_id null) targeted
      // whatever task the dispatch produced — the adoption lets the round's intent resolve THIS task by
      // id, exactly like a round armed after it. A round that names a DIFFERENT task keeps its own id:
      // it still owns stopping that task (a redispatch does not wait for the old task's stop), and the
      // re-arm gates compare ids — a dead task's round never vetoes THIS task's fresh round, but it is
      // never silently forgotten either: task_finished_reconciled retires it when its subject ends.
      if (r.cancel != null && r.cancel.task_id == null) r.cancel.task_id = ev.task_id;
      // The day's dispatch quota spends at EXECUTION (§4.16): the roll is here, not in the commit, so a
      // crash between a queued intent and the task going out charges nothing.
      RollUsageDay_(p, ev.ts);
      p.usage.dispatches += 1;
      break;
    }
    case "task_finished_reconciled": {
      const r = Request_(p, ev.request_id);
      // Identity-guarded (review P0: the old fold filed WHATEVER current_task held, so a redispatch's
      // fresh record died to the old task's late observation — and the later task_dispatched fold threw
      // on the corpse): a finish folds only for the task it names.
      if (r.current_task != null && r.current_task.task_id === ev.task_id) {
        r.task_history.push({ ...r.current_task, finished: ev.form_one_status, report_hash: ev.report_hash ?? null });
        r.current_task = null;
        // Ended-task anchor clearing: the round whose subject just ended fulfilled itself — retire it
        // here, never at the NEXT task's dispatch (that would be why a still-live predecessor's stop
        // machinery got stranded). An untargeted (task_id null) round on record this late is the
        // pre-dispatch round this very dispatch adopted — the fold above gives it its id, so no
        // untargeted round survives to this point in a folded stream. A HELD round is the exception's
        // exception: its subject is the request's HOLD, not the task's stop — the finish that caused it
        // (a foreign change this service never ordered) must not erase the owner's evidence, so it
        // stands until the request moves past the hold.
        if (r.cancel != null && r.cancel.task_id === ev.task_id && r.cancel.direction !== "held") r.cancel = null;
      } else if (r.cancel?.task_id === ev.task_id && r.cancel.direction !== "held") {
        // The task whose cancel round is still on record ended after the request's current world moved
        // on (a redispatch did not wait for it): the round is fulfilled, its trace retires, and the
        // current task's record is untouched. The minimal history entry keeps the ended task known to
        // the orphan scan.
        r.cancel = null;
        r.task_history.push({ task_id: ev.task_id, finished: ev.form_one_status, report_hash: ev.report_hash ?? null });
      }
      // Any other task id: a stale observation of a task this request no longer tracks — nothing to record.
      break;
    }
    case "reconciled": {
      const r = p.requests[ev.request_id];
      if (r) r.last_reconcile = { at: ev.at, status: ev.form_one_status, position: ev.form_one_position ?? null, task_id: ev.task_id ?? null, stale: ev.stale === true };
      break;
    }
    case "foreign_change_detected": {
      const r = Request_(p, ev.request_id);
      r.foreign_change = { task_id: ev.task_id, evidence: ev.evidence, at: ev.ts };
      break;
    }
    case "orphan_reserved":
      // A number the scan holds across its lockless submit — counted here so the seq scan (below) never
      // re-issues it, even before orphan_cancelled lands. A pre-upgrade residue with no number yet (an
      // old REFUSED row the scan is re-attempting) ADOPTS the number instead of spawning a second row
      // for the same task — the landing then merges back into this one row.
      p.orphans = p.orphans ?? [];
      {
        const existing = p.orphans.find((o) => o.task_id === ev.task_id && (o.request_number == null || o.request_number === ev.request_number));
        if (existing != null) {
          if (existing.request_number == null) existing.request_number = ev.request_number;
        } else {
          p.orphans.push({ task_id: ev.task_id, client_key: null, request_number: ev.request_number, at: ev.ts });
        }
      }
      break;
    case "orphan_cancelled":
      p.orphans = p.orphans ?? [];
      // The number the scan cancelled under: later mints must never reuse it (the seq scan below sees it).
      // The reason rides the row: the landed-set (the scan) re-admits rows whose prefixed reason says the
      // cancel NEVER settled — pre-upgrade rows recorded for refused cancels carry their client_key and
      // would otherwise read as landed forever (upgrade trap, review finding).
      {
        // A pre-upgrade refused row (request_number null) merges with the re-sent cancel and ADOPTS its
        // number — the residue must not survive as a second row for the same task.
        const existing = p.orphans.find((o) => o.task_id === ev.task_id && (o.request_number == null || o.request_number === ev.request_number));
        if (existing != null) {
          existing.client_key = ev.client_key;
          existing.reason = ev.reason ?? null;
          if (existing.request_number == null) existing.request_number = ev.request_number;
        } else {
          p.orphans.push({ task_id: ev.task_id, client_key: ev.client_key, reason: ev.reason ?? null, ...(ev.request_number != null ? { request_number: ev.request_number } : {}), at: ev.ts });
        }
      }
      break;
    case "cancel_recorded": {
      const r = Request_(p, ev.request_id);
      r.cancel = { direction: ev.direction, intent_id: ev.intent_id, request_number: ev.request_number, task_id: ev.task_id ?? null, at: ev.ts };
      // A cancel round stops the TASK; a request already ended (a withdrawal whose task still runs, §4.4
      // 已结束需求 + 活任务) keeps its terminal state — 从不因任务状态把已结束的需求改回去.
      if (r.state !== "held" && !TERMINAL(r.state)) r.state = "cancelling";
      r.last_state_at = ev.ts;
      break;
    }
    case "deliver_recorded": {
      const r = Request_(p, ev.request_id);
      r.delivery = {
        intent_id: ev.intent_id, // the round that delivers it — the sweep re-arms that very intent on a recheck
        request_number: ev.request_number,
        task_id: ev.task_id,
        commit_sha: ev.commit_sha,
        repo: ev.repo,
        push_remote_hash: ev.push_remote_hash, // the pinned push address's blob hash — the executor's target
        at: ev.ts,
      };
      break;
    }
    case "delivered": {
      const r = Request_(p, ev.request_id);
      r.delivery = r.delivery ? { ...r.delivery, mr_url: ev.mr_url ?? null, done: true } : { done: true, mr_url: ev.mr_url ?? null, task_id: ev.task_id };
      // Same terminal invariant as task_dispatched: a delivery landing after the request ended is a fact
      // to record, never a resurrection to done.
      if (!TERMINAL(r.state)) {
        r.state = "done";
        r.last_state_at = ev.ts;
        EndRequest_(p, r);
      }
      break;
    }
    case "delivery_failed": {
      const r = Request_(p, ev.request_id);
      if (r.delivery) r.delivery.error = ev.error;
      break;
    }
    case "approval_opened": {
      if (p.approvals[ev.approval_id]) throw new StandbyFoldError(`approval opened twice: ${ev.approval_id}`);
      p.approvals[ev.approval_id] = {
        approval_id: ev.approval_id,
        kind: ev.kind,
        request_id: ev.request_id ?? null,
        binding: ev.binding,
        options: ev.options,
        status: "open",
        opened_at: ev.ts,
      };
      if (ev.request_id) {
        const r = Request_(p, ev.request_id);
        if (!TERMINAL(r.state)) r.approvals_open.push(ev.approval_id);
        // The failure handoff (§4.13's 1-hour wall): the deferral stretch that produced it is over — a
        // later baseline failure anchors afresh, never rides this one's clock.
        if (ev.kind === "dispatch_failed") r.dispatch_deferred = null;
      }
      break;
    }
    case "approval_proposed": {
      const a = Approval_(p, ev.approval_id);
      a.proposal = { note: ev.note ?? null, recommendation: ev.recommendation ?? null, wake: ev.wake_id ?? null };
      break;
    }
    case "approval_decided": {
      const a = Approval_(p, ev.approval_id);
      if (a.status !== "open" && a.status !== "stale") {
        throw new StandbyFoldError(`approval ${ev.approval_id} decided while ${a.status}`);
      }
      a.status = "decided";
      a.decision = { choice: ev.choice, params: ev.params ?? null, by: ev.by, at: ev.at };
      // Decided is no longer pending: it leaves the request's open set (a later re-open of the same approval id
      // cannot happen — ids are unique — so the set only shrinks).
      RetireFromOpen_(p, a);
      break;
    }
    case "approval_executing": {
      const a = Approval_(p, ev.approval_id);
      if (a.status !== "decided") throw new StandbyFoldError(`approval ${ev.approval_id} executing while ${a.status}`);
      a.status = "executing";
      a.request_number = ev.request_number;
      a.request_body = ev.request_body;
      break;
    }
    case "approval_executed": {
      const a = Approval_(p, ev.approval_id);
      a.status = "executed";
      a.result = ev.result;
      if (ev.detail != null) a.detail = ev.detail; // ev, not the record — the first detail must land
      break;
    }
    case "approval_stale": {
      const a = Approval_(p, ev.approval_id);
      // A stale answer arriving for an approval the request-end already voided records nothing: an ended
      // request never moves (§4.4). The Decide path refuses voided approvals outright — this is the
      // fold-side convergence for streams a producer wrote across the end (no throw: the event is
      // factual, the request's end is the authority that outranks it).
      if (a.status === "voided") break;
      a.status = "stale";
      a.stale_reason = ev.reason;
      // Stale is an ANSWERED-then-failed approval (§4.8 变了就通知人): the answer arrived, the failure
      // notice explains why it did not run — so it leaves the request's pending set exactly like a decided
      // one. A stale approval that stayed in approvals_open would keep blocking every one-of-a-kind
      // placeholder (the kind check counts it as "already open") while the enum skips it (only open approves
      // there): the P0 permanent-pending dead end. The timeout still owns its wall clock (the sweep accepts
      // stale, and approval_decided folds from stale).
      RetireFromOpen_(p, a);
      break;
    }
    case "approval_timeout_fired": {
      const a = Approval_(p, ev.approval_id);
      a.timeout_fired = true;
      a.disposition = ev.disposition;
      break;
    }
    case "approval_answer_unsupported": {
      // A human answered with a supported choice the service cannot execute yet (m1-t11 review P0): the
      // answer is durable on the log (a crash between the answer and the settle cannot erase it) while
      // the approval stays OPEN — its pending weight and wall clock are untouched. The void guard is the
      // same end-authority rule as approval_stale's.
      const a = Approval_(p, ev.approval_id);
      if (a.status === "voided") break;
      a.answer_trace = a.answer_trace ?? [];
      a.answer_trace.push({ choice: ev.choice, reason: ev.reason ?? null, at: ev.ts ?? null });
      break;
    }
    case "approval_voided": {
      const a = Approval_(p, ev.approval_id);
      a.status = "voided";
      a.voided_reason = ev.reason;
      const r = a.request_id ? p.requests[a.request_id] : null;
      if (r) r.approvals_open = r.approvals_open.filter((id) => id !== ev.approval_id);
      break;
    }
    case "outbox_scheduled": {
      p.outbox[ev.notice_id] = {
        notice_id: ev.notice_id,
        request_id: ev.request_id ?? null,
        kind: ev.kind,
        body_hash: ev.body_hash,
        urgency: ev.urgency,
        dedupe_key: ev.dedupe_key ?? null,
        scheduled_at: ev.at,
        delivered: false,
        attempts: 0,
      };
      break;
    }
    case "outbox_delivered": {
      const n = Notice_(p, ev.notice_id);
      n.delivered = true;
      n.delivered_at = ev.at;
      n.external_ref = ev.external_ref ?? null;
      // What the sender POSTED, byte for byte (§4.9's 正文哈希与发件箱一致 for command verification —
      // m3-t4 records it; absent = unverifiable, the fold keeps null for older events).
      n.text_hash = ev.text_hash ?? null;
      break;
    }
    case "outbox_failed": {
      const n = Notice_(p, ev.notice_id);
      n.attempts = ev.attempt;
      n.last_error = ev.error;
      break;
    }
    case "channel_state":
      // Spread-merge, never overwrite: the gitlab row ALSO carries the inbound's cursors map (§4.9), and
      // a plain assignment here erased them — a health event right after a poll advance silently dropped
      // the cursor (found in m3-t4; the fold must keep every field it did not touch).
      p.channel[ev.channel] = { ...(p.channel[ev.channel] ?? {}), healthy: ev.healthy, detail: ev.detail ?? null };
      break;
    case "usage_recorded": {
      p.usage.day = ev.day;
      p.usage.wakes = ev.wakes;
      p.usage.dispatches = ev.dispatches;
      p.usage.cost_usd = ev.cost_usd;
      break;
    }
    case "model_spend_recorded":
      // A call's spend on a path with no success event (failed/aborted extract, consolidate or digest):
      // one counter, one gate — the same roll the success events do (§4.16), so same-day retries cannot
      // spend outside the budget.
      RollUsageDay_(p, ev.ts);
      p.usage.cost_usd += ev.cost_usd;
      break;
    case "fault_entered":
      p.fault = { reason: ev.reason, at: ev.at };
      break;
    case "fault_cleared":
      p.fault = null;
      break;
    case "driver_failing_seen": {
      p.driver_failing = p.driver_failing ?? {};
      p.driver_failing[ev.task_id] = { first_seen: ev.first ? ev.at : (p.driver_failing[ev.task_id]?.first_seen ?? ev.at), last_seen: ev.at };
      break;
    }
    case "driver_failing_cleared": {
      // The recovery is a RECORD, not an erasure (§4.5 audit trail; E1 s03a — the coordinator must be
      // able to say "failed, then recovered", so the arc survives clearing): the entry leaves the
      // current-failing map (the only map the sweep / reconcile / fallbacks read) and its arc moves to
      // the history map. A cleared event with no failing entry (the reconcile's steady-state clear)
      // writes no history.
      if (p.driver_failing?.[ev.task_id] != null) {
        const entry = p.driver_failing[ev.task_id];
        p.driver_history = p.driver_history ?? {};
        p.driver_history[ev.task_id] = { first_seen: entry.first_seen, last_seen: entry.last_seen, cleared_at: ev.at };
      }
      if (p.driver_failing) delete p.driver_failing[ev.task_id];
      break;
    }
    case "due_handled": {
      p.due_handled = p.due_handled ?? {};
      p.due_handled[`${ev.object}:${ev.item}`] = ev.at;
      break;
    }
    case "external_number_seen":
      p.external_numbers.add(ev.number);
      break;
    case "inbound_cursor":
      // Monotonic by string compare: both sides are the same ISO shape, and an out-of-order replay
      // (segment rollover, manual re-fold) must never move a cursor backwards.
      AdvanceCursor_(p.channel.gitlab.cursors, ev.project, ev.after);
      break;
    case "gitlab_read_cursor":
      // The owner-identity reader's cursor (M3): the same monotonic rule, its own map.
      AdvanceCursor_(p.gitlab_read.cursors, ev.project, ev.after);
      break;
    case "gitlab_read_fault": {
      const key = `${ev.project}\u0000${ev.target}`;
      const prev = p.gitlab_read.faults.get(key);
      p.gitlab_read.faults.set(key, { project: ev.project, target: ev.target, at: ev.at, error: ev.error, count: prev != null && prev.at === ev.at ? prev.count + 1 : 1 });
      TrimFaults_(p.gitlab_read.faults);
      break;
    }
    case "inbound_issue_fault": {
      // The consecutive-failure tally per (project, iid, updated_at mark). Keying on the issue's OWN mark is
      // what makes the give-up per-WINDOW: a new edit of the issue starts a fresh budget, so an issue that
      // was stepped over comes back the moment somebody touches it.
      const key = `${ev.project}\u0000${ev.iid}\u0000${ev.at}`;
      p.inbound_faults.set(key, { project: ev.project, iid: ev.iid, at: ev.at, attempts: ev.attempts, error: ev.error });
      // Bounded memory: an entry only lives while its window is re-offering (a settle deletes it below); a
      // log that is never pruned would otherwise keep one row per ever-poisoned issue. Keep the newest.
      TrimFaults_(p.inbound_faults);
      break;
    }
    case "owner_changed":
    case "owner_token_reset":
    case "cli_delivery_applied":
    case "command_processed": // m3-t9 §4.9: pure audit, nothing to fold
      break;
    default:
      throw new StandbyFoldError(`unknown event type: ${JSON.stringify(ev.type)}`);
  }
}

// An approval leaving the pending set (decided at the latest) — one removal, one place.
function RetireFromOpen_(p, a) {
  if (a.request_id == null) return;
  const r = p.requests[a.request_id];
  if (!r) return;
  r.approvals_open = r.approvals_open.filter((id) => id !== a.approval_id);
}

// 需求一结束,名下未决的审批全部作废 (§4.4) — one rule, every terminal path. Settled approvals keep their
// outcome; only what is still pending dies with the request.
function EndRequest_(p, r) {
  // M2: work items that never started end with their request (a plan nobody approved, a queue that will never
  // run). Pure fold — no event of its own, so a replay derives the same; running ones are the executor's.
  for (const id of r.work_items ?? []) {
    const wi = p.work_items?.[id];
    // preparing without a session yet (M2.2) ends too: its intents drop on the ended request, nothing else would
    // ever move it. One with a session is the person's to stop (only people stop sessions) — the observer keeps it.
    // delivering too (review fix): nothing is published for a request that ended — its delivery intent drops, and an
    // open wi_deliver_failed approval is voided with the request, so nothing else would ever move it.
    if (wi != null && (wi.state === "proposed" || wi.state === "queued" || wi.state === "delivering" || (wi.state === "preparing" && wi.session_id == null))) {
      wi.state = "dropped";
      wi.reason = `the request ended (${r.state})`;
    }
  }
  for (const ap_id of r.approvals_open) {
    p.approvals[ap_id].status = "voided";
  }
  // A stale approval answered for a world that ended: it is NOT in the open set (the stale fold retired
  // it) but its timeout clock is still armed — the end's authority voids it too, so no verdict or
  // execution can fire post-mortem (review P0: the sweep used to decide-and-execute ended requests'
  // stale approvals).
  for (const a of Object.values(p.approvals)) {
    if (a.request_id === r.request_id && a.status === "stale") a.status = "voided";
  }
  r.approvals_open = [];
  // A deferral stretch cannot outlive its request: a reopened request anchors afresh, never inherits the
  // clock of the life that ended (the wall would fire immediately on the first new failure).
  r.dispatch_deferred = null;
}

function Notice_(p, id) {
  const n = p.outbox[id];
  if (!n) throw new StandbyFoldError(`event refers to an unknown notice: ${id}`);
  return n;
}

export function ProjectStandby(events, positionOf = (e) => ({ segment: e.segment ?? 0, seq: e.seq ?? 0 })) {
  const p = EmptyStandbyState();
  for (const e of events) ApplyStandbyEvent(p, e, positionOf(e));
  return p;
}

// ---- snapshots (§4.3) -------------------------------------------------------------------------------------
//
// A snapshot is written when a segment closes: it carries the segment's hash, the fold version and the batch keys
// that may still be replayed (unfinished intents and executions, reconciliation batches past their cursors).
// Reading: hash or version mismatch → re-fold from the segments. The retained keys ARE the dedupe seed
// (standby-log's known_keys), so what a snapshot keeps and what the log dedupes on are the same set.

export const STANDBY_SNAPSHOT_FORMAT = "standby-snapshot/v1";

export function ExportStandbySnapshot(p, { segment, segment_sha256 }) {
  if (p.fault != null) throw new StandbyFoldError("cannot snapshot a faulted state");
  const retained = RetainedBatchKeys(p);
  return {
    format: STANDBY_SNAPSHOT_FORMAT,
    fold_version: STANDBY_FOLD_VERSION,
    segment,
    segment_sha256,
    last_position: p.last_position,
    retained_keys: retained,
  };
}

/**
 * Decide what a snapshot is worth at load: usable as-is (keys + position), or worthless (re-fold). The pure
 * decision; the service (m1-t15) does the re-fold in the background.
 */
export function AcceptStandbySnapshot(snapshot, { segment, segment_sha256 }) {
  if (snapshot?.format !== STANDBY_SNAPSHOT_FORMAT) return { usable: false, reason: "format" };
  if (snapshot.fold_version !== STANDBY_FOLD_VERSION) return { usable: false, reason: "fold-version" };
  if (snapshot.segment !== segment) return { usable: false, reason: "segment" };
  if (snapshot.segment_sha256 !== segment_sha256) return { usable: false, reason: "hash" };
  return { usable: true, retained_keys: snapshot.retained_keys ?? [], last_position: snapshot.last_position };
}

// The keys still eligible for replay: pending/executing intents (their batch keys), and reconciliation batches
// that a cursor has not passed. Everything else is settled — the sweep's due-handling and inbound dedupe do not
// rely on batch keys at all (they live in the projection), so pruning old keys never re-runs anything (§4.3).
export function RetainedBatchKeys(p) {
  const keys = new Set();
  for (const it of Object.values(p.intents)) {
    if (it.state === "pending" || it.state === "executing") keys.add(it.batch_key);
  }
  return [...keys];
}

// ---- the incremental holder -------------------------------------------------------------------------------

/**
 * The running projection: applies events as they are appended and can be re-folded in the background. Owns
 * nothing else — the caller (standby-service, m1-t15) wires it to the log and the locks.
 */
export function CreateStandbyProjection() {
  let state = EmptyStandbyState();

  return {
    Apply(events, positionOf = (e) => ({ segment: e.segment ?? 0, seq: e.seq ?? 0 })) {
      for (const e of events) ApplyStandbyEvent(state, e, positionOf(e));
      return state;
    },
    Get() {
      return state;
    },
    Reset() {
      state = EmptyStandbyState();
    },
  };
}
