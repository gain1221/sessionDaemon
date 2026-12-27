// web/server/services/standby-sweep.mjs
//
// The periodic sweep (spec §4.5, plan m1-t7). Everything the standby coordinator does on TIME — not on a
// person's say-so, not on a model's — is one sweep's due set: 到期集合 = f(投影, 当前时间).
//
// Due classes, each pure over the projection + the wall clock:
//   * request fallbacks — §4.4's state table (notify/remind, stalled, stuck approvals, cancel resends);
//   * followups and promises (§4.5: a followup dies if the thread moved; a promise nags after its grace);
//   * approval reminds, the verbatim notice, and the wall-clock timeout dispositions (§4.4/§4.8);
//   * intent retries — delegated to the executor's own due set (DueIntents, m1-t6) — plus the hour-long
//     wall: an intent failing since its first attempt for over an hour opens the state's fallback approval
//     beside the still-retrying intent (§4.8's 503 row);
//   * reconcile / digest / consolidation — injected hooks; the sweep only schedules them (m1-t10, M2/M3).
//
// The discipline that makes a sweep crash-safe:
//   * 每件先记「已到期处理」再执行 — the marker and the effect's own events are ONE atomic append, so a
//     crash in between cannot double-fire (the replay skips the whole batch). Items whose effect already
//     records its own marker (followup_due_handled, promise_overdue, approval_timeout_fired) carry no
//     due_handled at all — the effect IS the marker.
//   * 拿不到需求锁就跳过 — TryWithRequest: a held request belongs to whoever holds it; the item stays
//     unmarked and the next sweep sees it again.
//   * 同一时刻只有一次扫描 — RunOnce coalesces onto the running sweep; the timer skips while one runs.
//   * 停机检测 — a gap since the last sweep (in-memory; a reboot has none, so a boot is a gap) means the
//     service was down or asleep: run the inbound hook first, then hold every HUMAN-facing timeout 15 min
//     from the resume, so a decision that lands inside the grace wins (§4.5 休眠跨过审批超时).
//   * 时钟往回跳时时长按 0 起算 — every elapsed clamps at 0, and a first-seen anchor in the future is
//     re-anchored to now (a new first sighting under the corrected clock).

import {
  DueRequestFallbacks,
  ApprovalTimeout,
  ApprovalRemindTimes,
  ApprovalOptions,
  APPROVAL_TABLE,
  PlanWorkLive,
} from "./standby-machine.mjs";
import { TERMINAL } from "./standby-fold-helpers.mjs";
import { NewApprovalId, NewNoticeId, NewFormOneRequestNumber } from "./standby-paths.mjs";
import { NextFormOneRequestSeq } from "./standby-state.mjs";
import { WriteBlob } from "./standby-blobs.mjs";
import { WiGiveUpEvents } from "./standby-approvals.mjs";
import { AdmittedToReconcile } from "./standby-reconcile.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";

// Which fallback acts address the HUMAN on a clock — §4.5's grace list (提醒、审批超时、stalled). Opening an
// approval or resending a cancel is standby's own machine fallback; those run even inside the grace, and so
// do the coordinator-facing triggers (a followup/promise wake is not a human timeout) and the approval
// notice itself (sending it can only help a decision arrive).
const HUMAN_FACING = new Set(["notify_owner", "remind_requester", "state:stalled"]);

// The request's own state's fallback approval (§4.8's 503 row → §4.4's per-state rows): what opens when an
// intent has failed for over an hour. The intent KEEPS retrying — this only hands the owner a way out.
// Module-level so the due set and the handler agree on which states have a row at all (a state without one
// never queues the item, so nothing can re-fire forever).
const STUCK_APPROVAL = Object.freeze({
  received: "dispatch_failed",
  queued: "dispatch_failed",
  dispatching: "dispatch_failed",
  dispatched: "task_stuck",
  delivering: "deliver_failed",
  cancelling: "cancel_failed",
  held: "cancel_failed",
});

// 时钟往回跳时时长按 0 起算 (§4.5): an anchor in the future reads as "no time has passed", never negative.
const Elapsed_ = (now_ms, anchor_ms) =>
  anchor_ms == null || Number.isNaN(anchor_ms) ? null : Math.max(0, now_ms - anchor_ms);

// The idle clock's anchor: the last thing that happened on the thread, else the request's opening (§4.4).
const IdleAnchor_ = (r) => r.thread.at(-1)?.ts ?? r.opened_at;

// One approval's timeout disposition as the person would read it in the log (approval_timeout_fired's
// disposition is a ShortText; the structured form lives in the machine's table).
const DispositionText_ = (d) =>
  [
    d.cancel_task === true ? "task cancelled" : null,
    d.choice != null ? `choice ${d.choice}` : null,
    d.request_state != null ? `request ${d.request_state}` : null,
  ]
    .filter((x) => x != null)
    .join("; ");

/**
 * The due set: everything the next sweep must handle, a pure function of (projection, wall clock, config).
 * `grace_until_ms` suppresses the human-facing timeout items until then (§4.5's stall grace). Each item is
 * {kind, request_id?, approval_id?, object, item, anchor_ts, human} — `object`/`item` are the due-handled
 * ledger's key (absent when the effect's own event is the marker), `anchor_ts` is the clock the item was
 * computed against (the handler re-verifies it under the lock), `human` flags grace suppression.
 */
export function SweepDueItems(p, now_ms, cfg, { grace_until_ms = 0 } = {}) {
  const items = [];
  const grace = now_ms < grace_until_ms;

  // ---- requests: fallbacks, followups ----------------------------------------------------------------
  for (const r of Object.values(p.requests)) {
    if (TERMINAL(r.state)) continue;
    // M4 (design §5): a plan-based request sits in `received` while its work items run and its MRs wait for review —
    // that is not a request nobody handles: its received-state reminders (idle notify, triage) do not apply.
    const plan_live = r.state === "received" && PlanWorkLive(r, p.work_items);

    // The resend anchor: the last time THIS cancel round's resend was handled, else the round's own start.
    const resend_item = r.cancel != null ? `resend_cancel@${r.cancel.at}` : null;
    const resend_anchor = resend_item != null ? (p.due_handled?.[`${r.request_id}:${resend_item}`] ?? r.cancel.at) : null;
    for (const fb of DueRequestFallbacks({
      state: r.state,
      clocks: {
        in_state_ms: Elapsed_(now_ms, Date.parse(r.last_state_at)),
        idle_ms: Elapsed_(now_ms, Date.parse(IdleAnchor_(r))),
        since_cancel_ms: resend_anchor != null ? Elapsed_(now_ms, Date.parse(resend_anchor)) : null,
      },
      // form-one's stale bit rides the last reconciliation of THIS task: a redispatched request keeps the
      // old task's observation until the next one lands, so scope it to the current task id. The
      // driver-failing flag is evented already (driver_failing_seen / cleared, §4.5).
      stale: r.current_task?.task_id != null && r.last_reconcile?.task_id === r.current_task.task_id && r.last_reconcile?.stale === true,
      driver_failing: r.current_task?.task_id != null && p.driver_failing?.[r.current_task.task_id] != null,
      cfg,
    })) {
      if (grace && HUMAN_FACING.has(fb.act)) continue;
      if (plan_live) continue;
      const anchor_ts = fb.clock === "since_cancel" ? resend_anchor : fb.clock === "in_state" ? r.last_state_at : IdleAnchor_(r);
      const item = fb.recurring === true ? resend_item : `${fb.act}@${anchor_ts}`;
      // A one-shot's due_handled marker retires it from the due set itself — the set is a pure function of
      // the projection (到期集合 = f(投影, 当前时间)), and the marker is projection state; the approvals
      // loop below filters its one-shot remind markers the same way. The handler still re-verifies under
      // the lock (state may move between the set and the lock). A recurring item never filters: its marker
      // only advances the anchor for the next round.
      if (fb.recurring !== true && p.due_handled?.[`${r.request_id}:${item}`] != null) continue;
      items.push({
        kind: "fallback",
        act: fb.act,
        recurring: fb.recurring === true,
        request_id: r.request_id,
        object: r.request_id,
        // A recurring item's ledger key is its ROUND (the cancel's at), never the elapsed anchor: one key
        // per round whose due-handled at ADVANCES — that at is the next round's anchor. A one-shot's key
        // embeds its anchor instead, so a re-entry (a fresh state entry) gets a fresh key and re-fires.
        item,
        anchor_ts,
        human: HUMAN_FACING.has(fb.act),
      });
    }

    // A followup is due when its time came (a straight comparison — the clamped elapsed would read a
    // FUTURE followup as due). 见进展才作废: any thread entry stamped after the moment it was scheduled
    // means this round is moot (§4.5). followup_due_handled is the marker, no due-handled needed.
    if (r.next_followup_at != null && now_ms >= Date.parse(r.next_followup_at)) {
      items.push({ kind: "followup", request_id: r.request_id, nth: r.followup_count, human: false });
    }
  }

  // ---- promises: EVERY request, terminal included (§4.11 对人的承诺, 交付后仍要兑现) --------------------
  //
  // A promise outlives its request's delivery: the task can deliver well before the promise's due time,
  // and the person was promised an answer at the due moment. The fallback and followup legs above stay
  // terminal-skipped (their state machinery no longer applies once the request ends); the promise legs
  // live here so a delivered request's open promise still wakes and can still escalate (§4.11).
  for (const r of Object.values(p.requests)) {
    // Each open promise is its own time leg — a request can hold several, and creation order is not due
    // order (the FIFO defect: promises[0] used to be the only one the legs ever saw, so a later-recorded
    // promise with an EARLIER due could never fire while an earlier-recorded one sat at the head). Every
    // promise here gets its own due item; the trigger id and promise_due_handled marker both name its due,
    // so one request can carry several legs independently.
    for (const pm of r.promises ?? []) {
      // A promise's time arriving wakes the coordinator (§4.5: 对人承诺的时间到了 — the wake can fulfill it
      // or hand out a new one); promise_due_handled is the one-shot marker. Its grace leg below escalates
      // to the OWNER when the promise is still open an hour past due (§4.11: 过期 1 小时没兑现就通知主人) —
      // two separate legs, the trigger never rides the overdue one.
      // A zero threshold is a straight time comparison (the clamped-elapsed lie §4.5 — a minute early would
      // clamp to 0 and read as due); the grace leg below keeps the clamp, its threshold is positive.
      const due_ms = pm.due != null ? Date.parse(pm.due) : NaN;
      if (pm.due_triggered_at == null && (Number.isNaN(due_ms) ? -1 : now_ms - due_ms) >= 0) {
        items.push({ kind: "promise_due", request_id: r.request_id, due: pm.due, human: false });
      }
      if (
        pm.overdue_notified_at == null &&
        (Elapsed_(now_ms, Date.parse(pm.due)) ?? -1) >= cfg.notify.promise_overdue_grace_ms
      ) {
        items.push({ kind: "promise", request_id: r.request_id, due: pm.due, human: false });
      }
    }
  }

  // ---- approvals: reminds, the verbatim notice, the timeout ------------------------------------------------
  // Open OR stale: an answered-then-failed approval (stale) still carries the request's pending weight — its
  // enumeration, placeholder checks and the timeout must never die with its answer (§4.4 取值 4 holds the
  // wall clock for it). Only the open one reminds and gets the verbatim notice: the stale notice already
  // told the owner why their answer did not run.
  for (const a of Object.values(p.approvals)) {
    if (a.status !== "open" && a.status !== "stale") continue;
    const waited_ms = Elapsed_(now_ms, Date.parse(a.opened_at));
    if (waited_ms == null) continue;

    if (a.status === "open") {
      // Reminders (§4.4: only the escalation approval reminds, at each of its times, once each). A reminder
      // addresses the human on a clock — held inside the stall grace with the other human-facing timeouts.
      ApprovalRemindTimes(a.kind, cfg.approvals).forEach((rm, i) => {
        if (waited_ms < rm) return;
        if (p.due_handled?.[`${a.approval_id}:remind:${i}`] != null) return;
        if (grace) return;
        items.push({
          kind: "approval_remind",
          approval_id: a.approval_id,
          request_id: a.request_id ?? null,
          object: a.approval_id,
          item: `remind:${i}`,
          anchor_ts: a.opened_at,
          human: true,
        });
      });

      // The notice: every open approval is heard exactly once — the coordinator's proposal, or this verbatim
      // fallback once the coordinator's grace has passed (§4.8). The outbox row (dedupe_key) is the marker.
      // A REQUESTLESS approval (confirm_memory) is skipped: a channel notice is addressed through the
      // request's origin thread, and no thread exists — its intent would retry forever on "no postable
      // target". That approval's surface is the standing board (GET /api/standby/:agent/approvals), and
      // its clock still runs: the timeout below is requestless by construction.
      const noticed = Object.values(p.outbox).some((n) => n.dedupe_key === `approval:${a.approval_id}`);
      if (a.request_id != null && !noticed && waited_ms >= cfg.notify.coordinator_grace_ms) {
        items.push({ kind: "approval_notice", approval_id: a.approval_id, request_id: a.request_id ?? null, human: false });
      }
    }

    // The timeout: what the wall clock does when nobody answered (§4.4, 取值 4). approval_timeout_fired is
    // the marker. Suppressed inside the grace — a decision that lands first wins (§4.5 休眠跨过审批超时).
    // A stale approval's answer already came and failed once; the timeout is still its backstop, never the
    // stale marker's victim.
    if (a.timeout_fired !== true && !grace) {
      const disposition = ApprovalTimeout(a.kind, waited_ms, cfg.approvals);
      if (disposition != null) {
        items.push({ kind: "approval_timeout", approval_id: a.approval_id, request_id: a.request_id ?? null, disposition, human: true });
      }
    }
  }

  // ---- intents: the hour-long wall (§4.8's 503 row) ---------------------------------------------------------
  // An intent that has kept failing since its FIRST attempt for over intent_stuck_ms keeps retrying — and
  // the owner gains a way out beside the backoff: the request's own state's fallback approval (§4.4). The
  // approval opens BESIDE the still-retrying intent, never instead of it. One-shot per intent (the marker),
  // re-verified under the lock; the hour anchors at the first attempt, never at creation.
  for (const it of Object.values(p.intents ?? {})) {
    if (it.state !== "pending" && it.state !== "executing") continue;
    if ((it.attempts ?? 0) === 0 || it.first_attempt_at == null) continue;
    const stuck_ms = Elapsed_(now_ms, Date.parse(it.first_attempt_at));
    if (stuck_ms == null || stuck_ms < cfg.fallbacks.intent_stuck_ms) continue;
    if (grace) continue; // human-facing: it opens an approval
    const item = `stuck@${it.first_attempt_at}`;
    if (p.due_handled?.[`${it.intent_id}:${item}`] != null) continue;
    if (it.request_id == null || p.requests[it.request_id] == null || TERMINAL(p.requests[it.request_id].state)) continue;
    if (STUCK_APPROVAL[p.requests[it.request_id].state] == null) continue;
    items.push({ kind: "intent_stuck", intent_id: it.intent_id, request_id: it.request_id, object: it.intent_id, item, human: true });
  }

  return items;
}

/**
 * The sweep runner. `executor` is the intent executor (m1-t6) — its RunDue IS this sweep's intent-retry
 * class. `hooks` are the classes whose real implementations land later: {inbound, reconcile, digest,
 * consolidate}; every hook is optional and a hook failure never breaks the sweep (调度不连累执行).
 */
export function CreateStandbySweep({
  locks,
  log,
  projection,
  executor,
  cfg,
  paths,
  form_one = null,
  now = () => new Date().toISOString(),
  new_approval_id = null,
  new_notice_id = null,
  hooks = {},
}) {
  const mint_approval = new_approval_id ?? (() => NewApprovalId(new Date(now())));
  const mint_notice = new_notice_id ?? (() => NewNoticeId(new Date(now())));

  let running = null; // the in-flight sweep promise — 同一时刻只有一次扫描
  let last_run_ms = null; // in-memory; a boot starts null, which IS the stall case (§4.5)
  let grace_until_ms = 0;
  let timer = null;

  // Append + apply (review 811 #9): the ONE bridge is standby-commit-batch.mjs's CommitBatch — this
  // closure only binds this writer's log/projection. A replayed batch key appends nothing, applies nothing.
  const Commit_ = (batch, events) => CommitBatch(log, projection, batch, events);

  // A handler runs under the REQUEST's lock when the item has one (§4.13 按需求加锁); a requestless item
  // (a confirm_memory approval) has nothing to serialize against and just runs.
  const UnderLock_ = (request_id, fn) => (request_id != null ? locks.TryWithRequest(request_id, fn) : fn());

  // A notice's outbox row + its notify intent, in the caller's batch — the executor delivers it, and a
  // wiring gap retries on the backoff, never drops (§4.12).
  function NoticeEvents_({ request_id, kind, urgency, dedupe_key, body }) {
    const notice_id = mint_notice();
    const body_hash = WriteBlob(paths, JSON.stringify(body));
    return [
      {
        type: "outbox_scheduled",
        notice_id,
        ...(request_id != null ? { request_id } : {}),
        kind,
        body_hash,
        urgency,
        ...(dedupe_key != null ? { dedupe_key } : {}),
        at: now(),
      },
      {
        type: "intent_recorded",
        intent_id: `notify:${notice_id}`,
        kind: "notify",
        ...(request_id != null ? { request_id } : {}),
        params: { notice_id },
        batch_key: `notice:${notice_id}`,
      },
      { type: "intent_state", intent_id: `notify:${notice_id}`, to: "pending" },
    ];
  }

  // A seam read bounded like every other (§4.13 no I/O without a deadline): the sweep's own wall.
  function TimedSeam_(label, ms, run) {
    let timer = null;
    return Promise.race([
      Promise.resolve().then(run),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} exceeded ${ms}ms`)), ms); }),
    ]).finally(() => clearTimeout(timer));
  }

  // One round of a sweep HOOK at a time (inbound, reconcile), bounded by the sweep's wall — and single-flight
  // past that wall (review fix, 不重复处理 / 不丢数据). The bound cuts the SWEEP loose, never the hook: a poll
  // that outlived hook_timeout_ms keeps running with the cursor still in its hands, so a second poll started
  // beside it would read the same unread window and offer the same input twice (a person's message, a review
  // comment — processed by two rounds), and a slow GitLab would stack one orphan per sweep. So the round that
  // outlived its bound is kept as this slot's in-flight round: the next sweeps start no other in that slot,
  // they report it and go on with the rest of their work; the round finishes on its own and whatever it
  // committed is what the following sweep reads. Nothing is lost either way — an unread part keeps its cursor
  // (the hook's own rule) and is re-offered by the NEXT round, of which there is exactly one at a time.
  // The orphan's late answer is logged when it settles, so its end is on the record.
  const hook_flight = {}; // slot → the round still running (its promise); absent = none
  function RunHook_(slot, label, run, timeout_ms) {
    if (hook_flight[slot] != null) {
      return Promise.resolve({ ok: false, skipped: true, error: new Error(`${label} is still running from an earlier sweep`) });
    }
    let timer = null;
    let cut = false; // true once the bound fired: the round outlived the sweep that started it
    // Never rejects: the outcome is a discriminated result.
    const work = Promise.resolve().then(run).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
    hook_flight[slot] = work;
    work.then((out) => {
      if (hook_flight[slot] === work) delete hook_flight[slot];
      if (cut) {
        const how = out.ok ? "finished" : `failed: ${String(out.error?.message ?? out.error).slice(0, 120)}`;
        console.warn(`[standby] ${label} ${how} after the sweep that started it stopped waiting`);
      }
    });
    return Promise.race([
      work,
      // Not unref'd: an unref'd bound never fires in a quiet process; cleared on settle, so a healthy hook leaks nothing.
      new Promise((res) => { timer = setTimeout(() => { cut = true; res({ ok: false, timed_out: true, error: new Error(`${label} exceeded ${timeout_ms}ms`) }); }, timeout_ms); }),
    ]).finally(() => clearTimeout(timer));
  }

  // The delivering fallback's own recheck (§4.4): a delivery REFUSED is the owner's to decide, but a delivery
  // that form one already recorded — the ack lost on a slow/retried round — needs no failure approval. Only
  // an unreadable or absent record lets the approval open (the decide-time recheck stays the second gate).
  async function DeliverLandedInFormOne_(r) {
    const d = r?.delivery ?? null;
    if (form_one == null || d == null || d.request_number == null || d.task_id == null) return false;
    let events = null;
    try {
      events = await TimedSeam_(`delivery recheck ${d.task_id}`, cfg.verify_timeout_ms ?? 10_000, () => form_one.Events(d.task_id));
    } catch {
      return false; // unreadable reads as "not confirmed" — the owner's approval is the fallback
    }
    return Array.isArray(events) && events.some((e) => e?.type === "delivered" && e.request === d.request_number);
  }

  // A confirmed record re-arms the delivery intent (form one's own Deliver is idempotent by request number,
  // so the retry answers with the recorded push) — the executor then settles the delivery with its notice.
  // Nothing is marked: the next sweep re-reads (cheap, local) until the executor settles; "busy" means a
  // round is mid-flight and owns the settlement itself.
  function RearmDeliver_(p, r, item, reason) {
    const it = p.intents[r?.delivery?.intent_id ?? ""] ?? null;
    if (it == null) return false;
    if (it.state === "executing") return "busy";
    if (it.state !== "pending") {
      Commit_(`sweep:${item.object}:${item.item}`, [
        { type: "due_handled", object: item.object, item: item.item, at: now() },
        { type: "intent_state", intent_id: it.intent_id, to: "pending", reason },
      ]);
    }
    return true;
  }

  // ---- item handlers: record under the request lock, re-reading the projection --------------------------------
  //
  // Each handler returns a short result string for the sweep summary; "handled"/"gone"/"busy" mean the item
  // vanished, was already handled, or is being worked on between the due set and the lock — not an error,
  // and never a recorded marker, so the next sweep decides again from the fresh projection.

  // The delivering round the fallback's pre-read confirmed, or null. The read runs OUTSIDE the request lock
  // (§4.13, like every form-one read); the handler re-checks the round under the lock before acting on it.
  async function DeliverLandedPre_(item) {
    const r = projection.Get().requests[item.request_id];
    if (r == null) return null;
    if (!(await DeliverLandedInFormOne_(r))) return null;
    return r.delivery?.request_number ?? null; // the round the recorded delivery answers
  }

  function HandleFallback_(item) {
    const pre = item.act === "open_approval:deliver_failed" ? DeliverLandedPre_(item) : Promise.resolve(null);
    return pre.then((landed) => UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const r = p.requests[item.request_id];
      if (r == null || TERMINAL(r.state)) return "gone";
      if (!item.recurring && p.due_handled?.[`${item.object}:${item.item}`] != null) return "handled";

      if (item.act === "resend_cancel") {
        // Recurring (§4.4 每 10 分钟重发): this item belongs to ONE cancel round (the round's at is in its
        // key); a newer round owns the request now. Re-verify the period against the anchor inside the
        // lock, then the marker; the intent re-opens if its round already settled — the fold's attempt
        // count gives the re-run a fresh n, never a reused batch key. The sweep's own executor.RunDue()
        // right after the items picks it up when due.
        if (r.cancel == null || item.item !== `resend_cancel@${r.cancel.at}`) return "handled";
        const anchor_ts = p.due_handled?.[`${item.object}:${item.item}`] ?? r.cancel.at;
        if ((Elapsed_(Date.parse(now()), Date.parse(anchor_ts)) ?? -1) < cfg.fallbacks.cancelling_retry_ms) return "handled";
        const it = p.intents[r.cancel.intent_id];
        if (it == null) return "gone";
        if (it.state === "executing") return "busy"; // the executor is mid-flight on it — leave it alone
        // The batch key is the log's idempotence unit (a repeated key is skipped wholesale, §3.4), so a
        // recurring round can never reuse an earlier round's key: embed the pre-commit anchor — the
        // previous round's marker at, or the cancel's own at for the first round. Retrying the SAME round
        // after a crash re-derives the same key → no-op guard; a new round gets a fresh key and its append
        // is what advances the marker at (the next round's anchor).
        Commit_(`sweep:${item.object}:${item.item}@${anchor_ts}`, [
          { type: "due_handled", object: item.object, item: item.item, at: now() },
          ...(it.state !== "pending"
            ? [{ type: "intent_state", intent_id: it.intent_id, to: "pending", reason: "cancel resend (§4.4)" }]
            : []),
        ]);
        return "resend";
      }

      if (item.act === "notify_owner" || item.act === "remind_requester") {
        // Re-verify the anchor under the lock: if the thread or the state moved since the due set was
        // computed, THIS item is moot — the next sweep computes a fresh one from the new anchor.
        const anchor_ts = item.act === "notify_owner" && r.state === "received" ? IdleAnchor_(r) : r.last_state_at;
        if (anchor_ts !== item.anchor_ts) return "handled";
        const elapsed = Elapsed_(Date.parse(now()), Date.parse(anchor_ts));
        const body = { act: item.act, request_id: r.request_id, title: r.title, state: r.state, waited_ms: elapsed };
        Commit_(`sweep:${item.object}:${item.item}`, [
          { type: "due_handled", object: item.object, item: item.item, at: now() },
          ...NoticeEvents_({ request_id: r.request_id, kind: item.act, urgency: "digest", body }),
        ]);
        return "notified";
      }

      if (item.act === "state:stalled") {
        if (r.last_state_at !== item.anchor_ts) return "handled";
        Commit_(`sweep:${item.object}:${item.item}`, [
          { type: "due_handled", object: item.object, item: item.item, at: now() },
          { type: "request_state", request_id: r.request_id, to: "stalled", reason: `no answer while ${r.state}` },
        ]);
        return "stalled";
      }

      if (item.act.startsWith("open_approval:")) {
        const kind = item.act.slice("open_approval:".length);
        const row = APPROVAL_TABLE[kind];
        if (row == null) return "gone";
        if (r.last_state_at !== item.anchor_ts) return "handled";
        if (r.approvals_open.some((id) => p.approvals[id]?.kind === kind)) return "handled"; // one of a kind while one is open (§4.4)
        // The delivering fallback rechecks form one's own record before it asks the owner to decide a failure
        // (§4.4): a push that landed but whose ack was lost re-arms its intent instead of opening a failure.
        if (kind === "deliver_failed" && landed != null && r.delivery?.request_number === landed) {
          const rearmed = RearmDeliver_(p, r, item, "delivery already recorded in form one (§4.4)");
          if (rearmed === "busy") return "busy";
          if (rearmed === true) return "rearmed";
        }
        const approval_id = mint_approval();
        // The binding names come from the machine's table — what the execution step (m1-t11) re-verifies.
        const values = {
          request_id: r.request_id,
          error: `request ${r.state} for ${Elapsed_(Date.parse(now()), Date.parse(r.last_state_at)) ?? 0}ms`,
          task_id: r.current_task?.task_id ?? null,
        };
        const binding = Object.fromEntries(row.binding.filter((k) => values[k] != null).map((k) => [k, values[k]]));
        Commit_(`sweep:${item.object}:${item.item}`, [
          { type: "due_handled", object: item.object, item: item.item, at: now() },
          {
            type: "approval_opened",
            approval_id,
            kind,
            request_id: r.request_id,
            binding,
            options: ApprovalOptions(kind).map((c) => ({ choice: c })),
          },
        ]);
        return `approval:${approval_id}`;
      }

      return "gone"; // an act the sweep does not own — never invented work
    }));
  }

  function HandleFollowup_(item) {
    return UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const r = p.requests[item.request_id];
      if (r == null || TERMINAL(r.state)) return "gone";
      if (r.next_followup_at == null) return "handled"; // another path already handled this round
      if (r.followup_count !== item.nth) return "handled"; // a newer followup round replaced this one
      // 见进展才作废, re-derived under the lock: any thread entry stamped after the scheduling moment.
      const scheduled_after = r.followup_scheduled_at ?? r.next_followup_at;
      const result = r.thread.some((t) => t.ts > scheduled_after) ? "skipped" : "queued";
      const events = [{ type: "followup_due_handled", request_id: r.request_id, nth: item.nth, at: now(), result }];
      if (result === "queued") {
        events.push({
          type: "trigger_fired",
          trigger_id: `followup:${r.request_id}:${item.nth}`,
          request_id: r.request_id,
          kind: "followup_due",
          at: now(),
        });
      }
      Commit_(`sweep:followup:${r.request_id}:${item.nth}`, events);
      return result;
    });
  }

  function HandlePromiseDue_(item) {
    return UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const r = p.requests[item.request_id];
      if (r == null) return "gone"; // terminal requests still owe their promise (§4.11) — only absence ends the due leg
      // The item names its promise by due — never the head, which used to starve earlier-due promises.
      const pd = r.promises.find((x) => x.due === item.due);
      if (pd == null || pd.due_triggered_at != null) return "handled";
      Commit_(`sweep:promise-due:${r.request_id}:${item.due}`, [
        { type: "promise_due_handled", request_id: r.request_id, due: item.due, at: now() },
        { type: "trigger_fired", trigger_id: `promise:${r.request_id}:${item.due}`, request_id: r.request_id, kind: "promise_due", at: now() },
      ]);
      return "triggered";
    });
  }

  function HandlePromise_(item) {
    return UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const r = p.requests[item.request_id];
      if (r == null) return "gone"; // the overdue escalation reaches the owner on a delivered request too (§4.11)
      const pm = r.promises.find((x) => x.due === item.due);
      if (pm == null || pm.overdue_notified_at != null) return "handled";
      // 过期 1 小时没兑现 → 通知主人 (§4.11): the marker AND the owner's outbox notice, atomically — the
      // owner is the escalation, not the coordinator (its wake already ran at due, §4.5). The record of
      // the failed promise stays on the board either way. `due` in the event names the exact promise the
      // fold must stamp.
      Commit_(`sweep:promise:${r.request_id}:${item.due}`, [
        { type: "promise_overdue", request_id: r.request_id, due: item.due, at: now() },
        ...NoticeEvents_({
          request_id: r.request_id,
          kind: "promise_overdue",
          urgency: "immediate",
          body: { act: "promise_overdue", request_id: r.request_id, what: pm.what, due: pm.due },
        }),
      ]);
      return "notified";
    });
  }

  function HandleApprovalRemind_(item) {
    return UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const a = p.approvals[item.approval_id];
      if (a == null || a.status !== "open") return "gone";
      if (p.due_handled?.[`${item.object}:${item.item}`] != null) return "handled";
      const waited_ms = Elapsed_(Date.parse(now()), Date.parse(a.opened_at));
      Commit_(`sweep:${item.object}:${item.item}`, [
        { type: "due_handled", object: item.object, item: item.item, at: now() },
        ...NoticeEvents_({
          request_id: a.request_id,
          kind: "approval_remind",
          urgency: "digest",
          body: { act: "approval_remind", approval_id: a.approval_id, kind: a.kind, waited_ms },
        }),
      ]);
      return "reminded";
    });
  }

  function HandleApprovalNotice_(item) {
    return UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const a = p.approvals[item.approval_id];
      if (a == null || a.status !== "open") return "gone";
      if (Object.values(p.outbox).some((n) => n.dedupe_key === `approval:${a.approval_id}`)) return "handled";
      // The outbox row IS the marker (dedupe_key = approval:<id>): no due-handled, one notice per approval.
      Commit_(`sweep:approval:${a.approval_id}:notice`, [
        ...NoticeEvents_({
          request_id: a.request_id,
          kind: "approval",
          urgency: "immediate",
          dedupe_key: `approval:${a.approval_id}`,
          body: {
            act: "approval",
            approval_id: a.approval_id,
            kind: a.kind,
            request_id: a.request_id,
            binding: a.binding,
            options: a.options,
            proposal: a.proposal ?? null,
          },
        }),
      ]);
      return "noticed";
    });
  }

  function HandleApprovalTimeout_(item) {
    return UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const a = p.approvals[item.approval_id];
      // Stale answers too: its answer came and failed to run — the timeout's own disposition (decided via
      // approval_decided, which the fold accepts from stale) is exactly what settles the request now.
      // A VOIDED one is the request-end's own verdict (§4.4): gone, no post-mortem dispositions.
      if (a == null || a.status === "voided" || (a.status !== "open" && a.status !== "stale") || a.timeout_fired === true) return "gone";
      const d = item.disposition;
      const r = a.request_id != null ? p.requests[a.request_id] : null;
      // A stale approval answered for a request that ENDED after the answer: the end's authority voided
      // it (EndRequest_), and this belt settles any survivor of the race — never decide, never execute.
      if (a.status === "stale" && (r == null || TERMINAL(r.state))) {
        Commit_(`sweep:${a.approval_id}:timeout`, [
          { type: "approval_timeout_fired", approval_id: a.approval_id, disposition: DispositionText_(d) },
          { type: "approval_voided", approval_id: a.approval_id, reason: `timed out after the request ${r == null ? "vanished" : "ended"}` },
        ]);
        return "voided (request ended)";
      }
      const events = [{ type: "approval_timeout_fired", approval_id: a.approval_id, disposition: DispositionText_(d) }];

      // A choice the timeout itself executes (§4.8: keep / discard / decline are standby-internal): decided,
      // executed, settled — nothing left for the approval executor (m1-t11) to run.
      if (d.choice != null) {
        events.push({ type: "approval_decided", approval_id: a.approval_id, choice: d.choice, by: "timeout", at: now() });
        // The project-experience candidate's disposal (§4.10 30 天 → 丢弃): a discard that left the
        // unconfirmed entry standing would keep the candidate alive without its approval. Delete it in
        // the same batch; an entry already gone (rollback deleted it) deletes nothing — the fold's
        // "changed before it existed" guard is why the check happens HERE, against the projection.
        // M2.3: a work item's failed delivery that nobody answered is given up — the item fails (same events as
        // the owner's give_up), so it never sits in delivering forever.
        if (a.kind === "wi_deliver_failed" && d.choice === "give_up") {
          const wi = p.work_items?.[a.binding?.work_item_id];
          if (wi != null && wi.state === "delivering") events.push(...WiGiveUpEvents(wi, a.approval_id, now));
        }
        if (a.kind === "confirm_memory" && d.choice === "discard") {
          const entry_id = a.binding?.entry_id ?? null;
          const me = entry_id != null ? p.memory.entries[entry_id] : null;
          if (me != null && me.deleted !== true) {
            events.push({ type: "memory_entry_changed", entry_id, by: "timeout", change: "delete" });
          }
        }
        events.push({ type: "approval_executed", approval_id: a.approval_id, result: "accepted", detail: { by: "timeout" } });
      }

      // The request's own way out, when the disposition names one and the request is still live. A cancel
      // goes FIRST (the fold's terminal→non-terminal guard would throw the other way): the request sits in
      // its terminal state while the task winds down, and the mapping's "request ended, task alive" branch
      // keeps the cancel trying until form one says the task ended.
      if (a.request_id != null && r != null && !TERMINAL(r.state)) {
        // A STALE answer may owe its old world: the zombie check also guards this block's request_state
        // claim (no rollback — the request's present state is the truth). Default true: a binding with no
        // task can never have "moved past" — the disposition's own claim stands.
        let owns_bound = true;
        if (d.cancel_task === true && d.request_state != null) {
          const intent_id = `cancel:${a.approval_id}`;
          // An escalation binds to the task itself — its round goes even when the request's current task is
          // gone (a foreign change filed it away). The failure approvals act on the request's own task: a
          // request with no task of its own (deliver_failed already filed it into history) or one already
          // carrying a round for THAT task (cancel_failed) builds none — the same self-exclusion the
          // withdraw route uses, keyed per task (review P0#5): a round for a moved-on task never blocks
          // this task's stop.
          const bound_task = a.binding?.task_id ?? r.current_task?.task_id ?? null;
          owns_bound = bound_task == null
            ? true
            : (r.current_task?.task_id === bound_task || r.cancel?.task_id === bound_task);
          const blocks = r.cancel != null && (r.cancel.task_id == null || r.cancel.task_id === bound_task);
          // A STALE escalation's timeout owes its answer's world (§4.8 变了就通知人): when that world moved
          // (a redispatch replaced the bound task), arming on the corpse would stop nothing or roll the
          // owner's recovery back. Void the zombie — its seat must not keep vetoing the current world's
          // approval, and no request_state is claimed. The SAME guard holds for an OPEN escalation: a
          // timeout is not evidence its subject still belongs to this request, and its disposition's
          // request_state claim would otherwise roll the CURRENT task's request to stalled.
          if (!owns_bound) {
            events.push({ type: "approval_voided", approval_id: a.approval_id, reason: "timed out on a binding the request moved past" });
          } else if (a.kind === "escalation" || (r.current_task != null && !blocks)) {
            const direction = d.cancel_direction ?? d.request_state;
            const number = NewFormOneRequestNumber(paths.agent, NextFormOneRequestSeq(p));
            events.push({ type: "intent_recorded", intent_id, kind: "cancel", request_id: a.request_id, params: { direction, ...(bound_task != null ? { task_id: bound_task } : {}), ...(r.current_task?.client_key != null ? { client_key: r.current_task.client_key } : {}), request_number: number }, batch_key: `cancel:${a.approval_id}` });
            events.push({
              type: "cancel_recorded",
              request_id: a.request_id,
              intent_id,
              direction,
              ...(bound_task != null ? { task_id: bound_task } : {}),
              request_number: number,
            });
            events.push({ type: "intent_state", intent_id, to: "pending" });
          }
        }
        // The disposition's own landing state — every kind's, cancel or not (dispatch/quota/triage stall
        // without a round) — unless the binding no longer belongs to this request's world (either status).
        if (d.request_state != null && owns_bound) {
          events.push({ type: "request_state", request_id: a.request_id, to: d.request_state, reason: `approval ${a.approval_id} timed out` });
        }
      }
      Commit_(`sweep:${a.approval_id}:timeout`, events);
      return "timed out";
    });
  }

  async function HandleIntentStuck_(item) {
    // The same outside-the-lock seam read as the delivering fallback (§4.13): only a delivering state has
    // the record to recheck, and the handler re-checks the round under the lock before acting on it.
    let landed = null;
    const r0 = projection.Get().requests[item.request_id];
    if (r0 != null && STUCK_APPROVAL[r0.state] === "deliver_failed" && await DeliverLandedInFormOne_(r0)) {
      landed = r0.delivery?.request_number ?? null;
    }
    return UnderLock_(item.request_id, async () => {
      const p = projection.Get();
      const it = p.intents[item.intent_id];
      const r = it?.request_id != null ? p.requests[it.request_id] : null;
      if (it == null || r == null || TERMINAL(r.state)) return "gone";
      if (it.state !== "pending" && it.state !== "executing") return "gone"; // it settled after the due set
      if (p.due_handled?.[`${item.object}:${item.item}`] != null) return "handled";
      const kind = STUCK_APPROVAL[r.state] ?? null;
      if (kind == null) return "gone"; // a state with no fallback row of its own
      // The same recheck the delivering fallback runs (§4.4): a delivery form one already recorded needs no
      // failure approval, however long its intent has been backing off — re-arm the intent to settle it.
      if (kind === "deliver_failed" && landed != null && r.delivery?.request_number === landed) {
        const rearmed = RearmDeliver_(p, r, item, "delivery already recorded in form one (§4.4)");
        if (rearmed === "busy") return "busy";
        if (rearmed === true) return "rearmed";
      }
      // At most one open approval of a kind per request (§4.4): an already-open one IS this item's outcome.
      const already = r.approvals_open.some((id) => p.approvals[id]?.kind === kind && p.approvals[id]?.status === "open");
      const events = [{ type: "due_handled", object: item.object, item: item.item, at: now() }];
      if (!already) {
        const approval_id = mint_approval();
        events.push({
          type: "approval_opened",
          approval_id,
          kind,
          request_id: r.request_id,
          binding: {
            request_id: r.request_id,
            error: `intent ${it.intent_id} (${it.kind}) has not gone through since ${it.first_attempt_at} (${it.attempts ?? 0} attempts)`,
          },
          options: ApprovalOptions(kind).map((c) => ({ choice: c })),
        });
      }
      Commit_(`sweep:${item.object}:${item.item}`, events);
      return already ? "already had one" : "stuck";
    });
  }

  const HANDLERS = {
    fallback: HandleFallback_,
    followup: HandleFollowup_,
    promise_due: HandlePromiseDue_,
    promise: HandlePromise_,
    approval_remind: HandleApprovalRemind_,
    approval_notice: HandleApprovalNotice_,
    approval_timeout: HandleApprovalTimeout_,
    intent_stuck: HandleIntentStuck_,
  };

  // A future first-seen anchor means the clock moved back past it: re-anchor with a NEW first sighting
  // (§4.5 时钟往回跳 — the failing duration starts at 0 from the corrected now, never negative from the future).
  function ReanchorFutureFirstSeen_(p, now_ms) {
    for (const [task_id, seen] of Object.entries(p.driver_failing ?? {})) {
      const first_ms = Date.parse(seen?.first_seen);
      if (Number.isNaN(first_ms) || first_ms <= now_ms) continue;
      Commit_(`sweep:driver_failing:${task_id}:reanchor`, [
        { type: "driver_failing_seen", task_id, at: now(), first: true },
      ]);
    }
  }

  /**
   * One sweep. Coalesces while one runs (同一时刻只有一次扫描). Returns a summary the tests and the service
   * can assert on: {stalled, grace_until, inbound, items, intents}.
   */
  function RunOnce() {
    if (running != null) return running;
    running = (async () => {
      const now_ms = Date.parse(now());

      // 停机检测: no previous sweep in this process, or a gap longer than the threshold — the service was
      // down or asleep. The human-facing grace starts from the resume.
      const stalled = last_run_ms == null || now_ms - last_run_ms > cfg.sweep_stall_after_ms;
      let inbound = "none";
      const handled = []; // one line per handled item, the inbound poll's timeout included
      if (stalled) {
        grace_until_ms = now_ms + cfg.sweep_stall_grace_ms;
      }
      // Inbound (§4.9, m3-t2): every sweep — the adapter self-paces to its own cadence (a minute for
      // gitlab). The client's per-call timeouts bound ONE call; the poll as a whole is hard-timed here like the
      // reconcile hook below (review fix): a poll over many targets must not hold the single-flight window —
      // every later tick would coalesce onto it. Past the bound the sweep moves on; whatever the poll had not
      // finished committed nothing, so its cursor holds. The poll itself is NOT cancelled — it keeps running as
      // this slot's one in-flight round (RunHook_), and no other poll starts until it ends: the unread window is
      // re-offered by that NEXT round, never by a second one running beside the first. A failure or a timeout is
      // a skipped round, never a broken sweep.
      if (typeof hooks.inbound === "function") {
        const inbound_timeout_ms = cfg.hook_timeout_ms ?? 30_000;
        const timed = await RunHook_("inbound", "inbound hook", () => hooks.inbound(), inbound_timeout_ms);
        if (timed.ok) inbound = "ok";
        else if (timed.skipped === true) {
          inbound = "skipped: the previous poll is still running";
          handled.push({ kind: "inbound", act: "hook", result: `skipped: ${String(timed.error?.message ?? timed.error).slice(0, 120)}` });
        } else {
          inbound = `failed: ${String(timed.error?.message ?? timed.error).slice(0, 120)}`;
          if (timed.timed_out === true) {
            handled.push({ kind: "inbound", act: "hook", result: `error: ${inbound}` });
            console.warn(`[standby] ${inbound} — the poll keeps running and no other poll starts until it ends; whatever it leaves unread keeps its cursor and the next poll re-offers it`);
          }
        }
      }
      last_run_ms = now_ms;

      ReanchorFutureFirstSeen_(projection.Get(), now_ms);

      // Every due item, in the due set's order: record under the request lock (or skip when held — the item
      // stays unmarked), effects that call outside stay outside — the executor's RunDue below runs intents.
      const items = SweepDueItems(projection.Get(), Date.parse(now()), cfg, { grace_until_ms });
      for (const item of items) {
        const handler = HANDLERS[item.kind];
        if (handler == null) continue;
        try {
          const result = await handler(item);
          handled.push({ kind: item.kind, act: item.act ?? item.approval_id ?? item.request_id, result: result ?? "locked" });
        } catch (e) {
          // One item's failure never breaks the sweep (调度不连累执行): the marker never landed, so the
          // next sweep sees the item again.
          handled.push({ kind: item.kind, act: item.act ?? item.approval_id ?? item.request_id, result: `error: ${String(e?.message ?? e).slice(0, 120)}` });
        }
      }

      // Intent retries — the executor's own due set, its own single-flight.
      let intents = [];
      if (executor != null) {
        try {
          intents = await executor.RunDue();
        } catch (e) {
          handled.push({ kind: "intents", act: "RunDue", result: `error: ${String(e?.message ?? e).slice(0, 120)}` });
        }
      }

      // Reconcile (m1-t10): every request whose task needs the board's eyes — the reconciler's own admission
      // predicate (a live request, or a terminal one whose task may still be running: the §4.4 cancel
      // fallback owns it), never a second list that drifts — and form one scanned for orphans; the orphan
      // scan runs even with no live request (a task can outlive its request, §4.13). The hook owns its own
      // locking; a failure is a skipped round, the next sweep re-offers the same requests. HARD-TIMED like
      // every external call: the hook awaits form one (Status/Events/Submit) and an unbounded await inside
      // the single-flight window wedges RunOnce forever — every later tick coalesces onto the dead promise
      // and OTHER agents' sweeps starve with it (the executor's Timed_ discipline, applied to the hook).
      // Single-flight past the bound too (RunHook_): the orphaned round keeps the slot until it ends.
      if (typeof hooks.reconcile === "function") {
        const live = Object.values(projection.Get().requests)
          .filter(AdmittedToReconcile)
          .map((r) => r.request_id);
        const timed = await RunHook_("reconcile", "reconcile hook", () => hooks.reconcile(live), cfg.hook_timeout_ms ?? 30_000);
        if (!timed.ok) {
          handled.push({ kind: "reconcile", act: "hook", result: `${timed.skipped === true ? "skipped" : "error"}: ${String(timed.error?.message ?? timed.error).slice(0, 120)}` });
        }
      }

      // Approval settle (§4.8 step 5): decided/executing approvals left unsettled by a crash — the backstop
      // that heals them onto the executing marker. Idempotent by construction: every branch ends in a state
      // this pass skips, so wiring it here (not only the tests) is safe on every round.
      if (typeof hooks.settle_approvals === "function") {
        try {
          const settled = await hooks.settle_approvals();
          if (Array.isArray(settled) && settled.length > 0) handled.push({ kind: "settle_approvals", act: "hook", result: `${settled.length} settled` });
        } catch (e) {
          handled.push({ kind: "settle_approvals", act: "hook", result: `error: ${String(e?.message ?? e).slice(0, 120)}` });
        }
      }

      // Digest, consolidation, extraction and the lessons proposal (M2/M3): scheduled here, implemented
      // there. Each model runner's own idle gate keeps the agent to one call at a time (a wake in flight
      // defers the pass, §4.5 单循环; the sweep awaits an in-flight run, so the wake that follows waits for
      // it). The lessons proposer is deterministic file reads + an append, paced by its own scan interval.
      for (const [name, hook] of Object.entries({ digest: hooks.digest, consolidate: hooks.consolidate, extract: hooks.extract, lessons: hooks.lessons })) {
        if (typeof hook !== "function") continue;
        try {
          await hook(projection.Get(), now_ms);
        } catch (e) {
          handled.push({ kind: name, act: "hook", result: `error: ${String(e?.message ?? e).slice(0, 120)}` });
        }
      }

      return { stalled, grace_until: grace_until_ms, inbound, items: handled, intents };
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    RunOnce,
    /** The 30 s timer (§4.5): skips while a sweep runs (上一次没跑完就跳过). */
    Start(interval_ms = cfg.sweep_interval_ms) {
      if (timer != null) return;
      timer = setInterval(() => {
        if (running == null) RunOnce();
      }, interval_ms);
      if (typeof timer.unref === "function") timer.unref();
      return timer;
    },
    Stop() {
      if (timer != null) {
        clearInterval(timer);
        timer = null;
      }
    },
    /** Diagnostics: when the last sweep ran, and the human-facing grace's end. */
    LastRun() {
      return { last_run_ms, grace_until_ms };
    },
  };
}
