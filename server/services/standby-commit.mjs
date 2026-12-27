// web/server/services/standby-commit.mjs
//
// The wake commit (spec §4.6/§4.7, plan m1-t9): a finished report's actions become ledger events, one
// all-or-nothing group per request — never 「宣布派发的回复记下了、派发本身被丢掉」, and never one request's
// illegal action blocking another's group (per-request batches, each under its own lock). The write gate
// (直接执行 / 必须批准 / 不允许, §4.7) is a pure classification over the re-read request state, the agent
// config, and the wake's clean/taint accounting; every decision lands as events the fold replays, so a
// crash mid-commit loses at most one group, never half of one.
//
// Execution discipline (the executor's three phases, §4.13):
//   * prepare OUTSIDE every lock — the baseline resolve (m1-t12's mirror + ls-remote) may do real I/O; a
//     request lock must never wait on the network. Blobs are pre-written here too (content-addressed, so
//     a dropped action's orphan blob is inert).
//   * record INSIDE the request lock, re-reading the projection — the gate's conditions are evaluated on
//     the state as it is NOW, not as the wake planned it: 撤回/已了结 or since-delisted repos drop (不计
//     失败), the third dispatch goes to 分诊, a re-dispatch or an untrusted author or an unclean wake goes
//     to approval, and the rest record as intents the executor serves while the day's quota and the open
//     slots allow (超额转 queued — the deferral lives in DueIntents' one rule; the events are identical,
//     so there is no second bookkeeping to drift).
//   * the group carries the trigger retirements and acks WITH the actions (处理过看动作, atomically): the
//     triggers retire exactly when the actions they prompted record, and a deferred group retires nothing
//     — the triggers requeue and the next wake tries again. A deferral is never silent (§4.13): the first
//     one anchors the wall clock (dispatch_deferred), the wake cadence is the backoff, and the hour
//     (fallbacks.dispatch_prep_stuck_ms) hands the request to the owner as a dispatch_failed approval —
//     the whole group drops with it, the same 要么都不记, terminal this time. An assembly over form one's
//     requirement cap hands over immediately (超上限不截断) — no retry can shrink it.
//
// The seams are injected so this module owns no I/O of its own: `agent_config` is the parsed, validated
// agent.json (the service reads it once at boot, m1-t13); `resolve_baseline(repo_cfg)` is m1-t12's
// mirror/ls-remote; `build_task_spec({...})` is m1-t12's fence assembly — local reads only, called UNDER
// the lock so the thread high-water pin and the assembled requirement are atomic.

import { CI_FIX_CAP, FOLLOW_UP_FAILURE_CAP } from "./standby-events.mjs";
import { ApprovalOptions, FollowUpDecision, FollowUpInFlight, ReadsTaintWake, RetiredByWake, ReviewCarried } from "./standby-machine.mjs";
import { AuthorIsTrustedPerson_, NewApprovalId, NewDispatchKey, NewIntentId, NewPlanId, NewWorkItemId, LiveAgentConfig } from "./standby-paths.mjs";
import { Sha256, WriteBlob } from "./standby-blobs.mjs";
import { RedactText } from "./standby-redact.mjs";
import { UsableDispatchNumber } from "./standby-tools.mjs";
import { ArmedIntentEvents, TERMINAL } from "./standby-fold-helpers.mjs";
import { GlDeliverIntentId, WiFollowUpIntentId, WiInputIntentId } from "./standby-ids.mjs";

const Reason_ = (s) => RedactText(typeof s === "string" && s.length > 0 ? s.slice(0, 500) : String(s ?? "unspecified"));
const IsoText_ = (v) => (typeof v === "string" && v.length >= 10 && !Number.isNaN(Date.parse(v)) ? v : null);
const BLOB_RE = /^[0-9a-f]{64}$/;

// The ONE text a single-text action carries, by tool — the blob pre-writes (phase 1) read this table instead
// of a per-tool ternary chain (review fix, MR !810 #14), so the phase that DECIDES what to pre-write is one
// lookup per action; the write gate below (phase 2) still accounts each tool in its own case and reads the
// hash back by index. The actions whose texts are not one field — a follow-up's message, a plan's summary +
// briefs — are pre-written beside the table, below.
const ACTION_TEXT = Object.freeze({
  reply: (a) => a.text,
  ask: (a) => a.question,
  dispatch: (a) => a.brief,
  notes: (a) => a.text,
  propose: (a) => a.note,
});

// The approvals that stand in for a dispatch decision (§4.4): while one is open, another dispatch-shaped
// approval for the same request is noise — the owner already has the decision in front of them.
const DISPATCH_APPROVAL_KINDS = new Set(["dispatch", "redispatch"]);

// 作者核对 (§4.7): the request came from the owner or a trusted requester. API-origin rows carry the
// login email, gitlab-origin rows the immutable user id — the shared predicate accepts both (m3-t9).
const TrustedAuthor_ = (r, agent_config) => AuthorIsTrustedPerson_(r.author, agent_config);

/**
 * `locks`/`log`/`projection` are the shared runtime (t5/t3); `cfg` the standby config section; `paths`
 * the agent's data layout (blobs land under it). `agent_config`/`resolve_baseline`/`build_task_spec` are
 * the seams above; `new_intent_id`/`new_approval_id` mint ids deterministically in tests.
 */
export function CreateStandbyCommit({
  locks,
  log,
  projection,
  cfg,
  paths,
  agent_config,
  resolve_baseline,
  build_task_spec,
  now = () => new Date().toISOString(),
  new_intent_id = null,
  new_approval_id = null,
  new_plan_id = null,
  new_work_item_id = null,
}) {
  const mint_intent = new_intent_id ?? (() => NewIntentId(new Date(now())));
  const mint_approval = new_approval_id ?? (() => NewApprovalId(new Date(now())));
  const mint_plan = new_plan_id ?? (() => NewPlanId(new Date(now())));
  const mint_work_item = new_work_item_id ?? (() => NewWorkItemId(new Date(now())));
  // Live view (review M6): a PUT /config must reach the next commit's model/repos/owner decisions.
  const Cfg_ = () => LiveAgentConfig(agent_config);

  // Append + apply, same contract as the sweep's, the executor's and the wakes': what was written is what
  // the projection folds, and a replayed batch key appends nothing and applies nothing.
  function Commit_(batch, events) {
    const r = log.Append(batch, events);
    if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
    return r;
  }

  /**
   * Commit one finished wake's report. Only requests whose report entry declares `committed` carry
   * actions — a failed entry's work is void (§4.6), its actions are not the coordinator's to spend.
   * Returns {per_request: {[rq]: {recorded, deferred?, failed?}}} for the wakes module's outcome step: a
   * recorded group makes the report's committed outcome true; a deferred group (baseline unreachable,
   * spec assembly failure) records nothing but its own deferral anchor — its outcome becomes a transient
   * abort and its triggers requeue untouched; a `failed` group handed the request to the owner as a
   * dispatch_failed approval (recorded — the approval IS the outcome).
   * `should_stop` is the service's Stop fence (§4.14) as the commit sees it: checked under each request's
   * lock, right before the group writes, so a wake that settles past Stop commits nothing — the abort the
   * stopper recorded is its one outcome, and no per-request batch lands through a released agent lock.
   */
  async function RunWakeCommit({ wake_id, plan, report, clean_at_start, should_stop = null }) {
    const groups = plan.requests.filter((g) => report.per_request?.[g.request_id]?.outcome === "committed");
    const tainted = ReadsTaintWake(report?.reads, plan.requests.map((g) => g.request_id));
    const clean = clean_at_start === true && !tainted;

    // The permanent handoff (§4.13), shared by both shapes — a prep wall that expired, an assembly over
    // form one's cap: the owner gets the dispatch_failed approval and EVERY action in the group drops
    // with it. The reply that announced the dispatch cannot land beside a dispatch that will never go
    // out (要么都不记, the deferral's discipline, terminal this time); the triggers DO retire — the wake's
    // outcome is the approval, and the unretired-trigger retry loop is for retries, not handoffs.
    const handoff_events = (request_id, reason, actions, referenced, acks) => [
      ...actions.map((a) => ({
        type: "action_dropped",
        wake_id,
        request_id,
        action: a,
        reason: (a?.tool === "dispatch" ? reason : `the group's dispatch failed permanently: ${reason}`).slice(0, 500),
      })),
      {
        type: "approval_opened",
        approval_id: mint_approval(),
        kind: "dispatch_failed",
        request_id,
        binding: { request_id, error: Reason_(reason) },
        options: ApprovalOptions("dispatch_failed").map((c) => ({ choice: c })),
      },
      ...(referenced.length > 0 ? [{ type: "actions_retired_triggers", wake_id, request_id, trigger_ids: referenced }] : []),
      ...acks.map((ack) => ({ type: "trigger_acknowledged", trigger_id: ack.trigger_id, wake_id, ...(ack.reason != null ? { reason: ack.reason } : {}) })),
    ];

    // The prep wall (§4.13): how long the CURRENT deferral stretch has run, off the fold's anchor — the
    // first failure's timestamp, never a status a reset could clear. Negative means no anchor yet.
    const wall_ms = (r) => (r?.dispatch_deferred?.since == null
      ? -1
      : Math.max(0, Date.parse(now()) - Date.parse(r.dispatch_deferred.since)));

    // The handoff's open window (§4.13): while the owner holds a dispatch_failed approval, the failing
    // stretch that produced it is settled. A crash-window replay of the very wake that handed over, or a
    // person message that re-plans the request mid-window, must not start a fresh wall (a phantom anchor
    // on a request nobody is retrying) nor mint a second approval of the family (§4.4's one-at-a-time
    // rule — the sweep's own check). Returns the open approval's own error text, or null when none is open.
    const handed_over = (fresh, r) => {
      for (const id of r?.approvals_open ?? []) {
        const a = fresh.approvals[id];
        if (a?.kind === "dispatch_failed") return a.binding?.error ?? "dispatch failed permanently";
      }
      return null;
    };

    // Phase 1 — prepare outside every lock: the baseline resolve (I/O) and the blob pre-writes.
    const p0 = projection.Get();
    const preps = new Map();
    for (const g of groups) {
      const rep = report.per_request[g.request_id];
      const actions = Array.isArray(rep.actions) ? rep.actions.filter((a) => a != null && typeof a === "object") : [];
      const prep = { deferred: null, blobs: new Map(), repo_cfg: null, base_sha: null };
      const r0 = p0.requests[g.request_id] ?? null;
      const dead = r0 == null || TERMINAL(r0.state) || r0.state === "cancelling" || r0.state === "held";
      // Only a dispatch that could plausibly record needs a baseline: a dead request or a delisted repo
      // drops under the lock, and resolving for them would be I/O spent on a certain drop.
      if (!dead) {
        const first = actions.find((a) => a?.tool === "dispatch" && typeof a.repo === "string");
        const ac = Cfg_();
        const repo_cfg = Array.isArray(ac?.repos) ? ac.repos.find((x) => x?.repo === first?.repo) ?? null : null;
        if (repo_cfg != null) {
          try {
            const out = await resolve_baseline(repo_cfg);
            if (typeof out?.base_sha !== "string" || out.base_sha.length === 0) throw new Error("resolver returned no base_sha");
            prep.repo_cfg = repo_cfg;
            prep.base_sha = out.base_sha;
          } catch (e) {
            prep.deferred = `baseline unresolved: ${Reason_(e?.message ?? e)}`;
          }
        }
      }
      // Blob pre-writes for every text-bearing action (reply/ask/brief/notes/propose-note) — the content
      // is known here; the lock phase then only references hashes.
      for (const [i, a] of actions.entries()) {
        const text = ACTION_TEXT[a?.tool]?.(a) ?? null;
        if (typeof text === "string" && text.length > 0) prep.blobs.set(i, WriteBlob(paths, text));
        // M4: a follow-up's message is bound as a blob (what the owner approves, or what the session receives).
        if (a?.tool === "follow_up_work_item" && typeof a.message === "string" && a.message.length > 0) prep.blobs.set(i, WriteBlob(paths, a.message));
        // M2: a plan carries several texts — the summary, each brief, and the whole plan as the binding's
        // content hash (what the owner approves is exactly what was recorded). Only whole item objects are a
        // plan's (the stage validates them so; a damaged staged line is not the gate's to trip on — the
        // write gate drops a plan left with no such item, and the other requests' groups still commit).
        if (a?.tool === "plan" && typeof a.summary === "string" && Array.isArray(a.items)) {
          const items = a.items.filter((it) => it != null && typeof it === "object");
          prep.plan_blobs ??= new Map();
          prep.plan_blobs.set(i, {
            items,
            summary: WriteBlob(paths, a.summary),
            briefs: items.map((it) => WriteBlob(paths, String(it?.brief ?? ""))),
            plan_hash: WriteBlob(paths, JSON.stringify({ summary: a.summary, items: a.items })),
          });
        }
      }
      preps.set(g.request_id, prep);
    }

    // Phase 2 — one group per request under its lock, re-reading the projection. The batch key is
    // deterministic per wake + request, so a crash replay re-derives the same group and skips it.
    const per_request = {};
    for (const g of groups) {
      const result = { recorded: false };
      per_request[g.request_id] = result;
      const prep = preps.get(g.request_id);
      const rep = report.per_request[g.request_id];
      const actions = Array.isArray(rep.actions) ? rep.actions.filter((a) => a != null && typeof a === "object") : [];
      // Citations are clamped to THIS request's wake triggers — the same rule as the outcome step
      // (处理过看动作, per request; a cross-reference retires nothing).
      const carried = new Set(g.triggers);
      const referenced = (Array.isArray(rep.referenced) ? rep.referenced : []).filter((id) => carried.has(id));
      const acks = (Array.isArray(rep.acks) ? rep.acks : []).filter((a) => a != null && carried.has(a.trigger_id));
      const batch = `commit:${wake_id}:request:${g.request_id}`;
      // One handoff routine for every dispatch-prep failure shape (§4.13): the deferred branch (baseline
      // unreachable, before the lock) and the dispatch case's assembly failures share it, so the anchor,
      // the wall and the family rule can never drift apart. While the owner holds a dispatch_failed
      // approval the group records nothing and reports the outcome the log already holds; `immediate` is
      // the deterministic over-cap shape (超上限不截断) — no wall, no retry can shrink it.
      const handoff_ = (fresh, r, reason, { immediate = false } = {}) => {
        const handed = handed_over(fresh, r);
        if (handed != null) {
          result.recorded = true;
          result.failed = { kind: "dispatch_failed", reason: handed };
          return true;
        }
        if (immediate || wall_ms(r) >= cfg.fallbacks.dispatch_prep_stuck_ms) {
          Commit_(batch, handoff_events(g.request_id, reason, actions, referenced, acks));
          result.recorded = true;
          result.failed = { kind: "dispatch_failed", reason };
        } else {
          Commit_(`${batch}:deferred`, [
            { type: "dispatch_deferred", request_id: g.request_id, wake_id, reason },
          ]);
          result.deferred = reason;
        }
        return true; // the group records nothing else — the actions and the retirement wait together
      };
      if (prep?.deferred != null) {
        // The prep failed (baseline unreachable, §4.13): the deferral anchors the wall clock under the
        // lock, and the expired wall hands the request over — either way the group records nothing but
        // its anchor or its handoff, never a half-group (§4.6).
        const ran = await locks.TryWithRequest(g.request_id, () => {
          if (should_stop?.()) {
            result.deferred = "stopped";
            return true;
          }
          const fresh = projection.Get();
          const r = fresh.requests[g.request_id];
          if (r == null) {
            result.deferred = prep.deferred;
            return true;
          }
          return handoff_(fresh, r, prep.deferred);
        });
        if (ran !== true) result.deferred = prep.deferred; // the lock was held — the next wake re-derives the group
        continue;
      }

      // The callback returns true on every path it ran — TryWithRequest returns undefined both when it
      // skipped the lock and when the callback returns nothing, so `true` is the only honest "it ran".
      const ran = await locks.TryWithRequest(g.request_id, () => {
        if (should_stop?.()) {
          result.deferred = "stopped";
          return true;
        }
        const fresh = projection.Get();
        const r = fresh.requests[g.request_id];
        if (r == null) {
          result.deferred = "request vanished before the commit";
          return true;
        }
        const group = [];
        const committed_actions = [];
        const family_open = (kinds) => r.approvals_open.some((id) => kinds.has(fresh.approvals[id]?.kind));
        const drop = (a, reason) => group.push({ type: "action_dropped", wake_id, request_id: g.request_id, action: a, reason: reason.slice(0, 500) });
        const follow_up_in_group = new Set();
        // One decision per work item (review fix): deliver_work_item and answer_work_item contradict each
        // other — a delivery says "this branch is the finished work", an answer says "the session gets more
        // input". Committed together (they used to be, whatever their order) the item went to delivering
        // with BOTH intents pending: the push went out on a branch the session was about to change, and the
        // input intent then dropped at the executor ("work item is delivering") — the follow-up never reached
        // the session and no later wake judged it. Whichever of the two is staged FIRST in the group records;
        // the other is dropped here with a reason the coordinator reads, and its turn comes in a later wake.
        const item_decided = new Map(); // work_item_id → the tool that already decided this item in this group
        const ITEM_DECISION = { deliver_work_item: "delivered", answer_work_item: "sent more input" };
        // Records `a` as the item's one decision and answers {ok: true}, or answers {ok: false, reason} — the
        // reason is the answer's own (review fix, MR !810 #50: it used to travel through an outer variable the
        // caller had to read right after the call).
        const item_decides_ = (a) => {
          const first = item_decided.get(a.work_item_id);
          if (first === a.tool) return { ok: true }; // the SAME tool twice is not this conflict — the rules above judged it
          if (first == null) {
            item_decided.set(a.work_item_id, a.tool);
            return { ok: true };
          }
          return {
            ok: false,
            reason: `${first} for this work item is already in this wake's actions — the item is being ${ITEM_DECISION[first]} and cannot be ${ITEM_DECISION[a.tool]} in the same wake; do this in a later wake`,
          };
        };
        // The gate's else-if shape over that answer: true (and the action dropped, with the reason) when the
        // item is refused, false when it is this action's to record. ONE decision call per action.
        const item_refused_ = (a) => {
          const d = item_decides_(a);
          if (d.ok) return false;
          drop(a, d.reason);
          return true;
        };
        const open_approval = (kind, binding, a) => {
          group.push({
            type: "approval_opened",
            approval_id: mint_approval(),
            kind,
            request_id: g.request_id,
            binding,
            options: ApprovalOptions(kind).map((c) => ({ choice: c })),
          });
          committed_actions.push(a);
        };
        // The narrow dead for person-facing words: a reply on a terminal request is dead noise — except the
        // promise-due moment (§4.11): a promise the coordinator made to the person outlives the request's
        // delivery, its due wake is the fulfillment, and the 兑现判定 (standby-wakes) reads that reply/ask as
        // the settling action — so it rides when this group covers the open promise's due trigger. The
        // cancelling/held legs stay fully dead on purpose (a held request is in the owner's hands, and the
        // overdue escalation reaches the owner either way), and every non-speaking action keeps the plain
        // `dead` — the promise moment never opens dispatch, decline or propose.
        const dead = TERMINAL(r.state) || r.state === "cancelling" || r.state === "held";
        // Any open promise's due trigger among the carried ones, keyed by due — the head lookup here used
        // to miss a covered earlier-due promise that sat behind a later-due head (the same FIFO defect),
        // and then words_dead ate the person-facing answer on a delivered request.
        const promise_due_covered = (r.promises ?? []).some((pm) => carried.has(`promise:${g.request_id}:${pm.due}`));
        const words_dead = dead && !(TERMINAL(r.state) && promise_due_covered);
        let classified_dispatch = false; // one dispatch decision per group (§4.7): a second is noise
        let plan_in_group = false; // M2: one plan per group, like the open-approval rule

        for (const [i, a] of actions.entries()) {
          if (a.request_id != null && a.request_id !== g.request_id) {
            drop(a, "action named another request");
            continue;
          }
          switch (a.tool) {
            case "reply": {
              const blob = prep?.blobs.get(i) ?? null;
              const what = typeof a.promise?.what === "string" && a.promise.what.length > 0 ? a.promise.what : null;
              const due = IsoText_(a.promise?.due);
              if (words_dead) drop(a, `request ${r.state}`);
              else if (blob == null) drop(a, "reply without text");
              else if (a.promise != null && (what == null || due == null)) drop(a, "reply with an invalid promise");
              else {
                group.push({ type: "coordinator_reply", request_id: g.request_id, text: blob, wake_id });
                if (a.promise != null) group.push({ type: "promise_recorded", request_id: g.request_id, wake_id, what, due });
                committed_actions.push(a);
              }
              break;
            }
            case "ask": {
              const blob = prep?.blobs.get(i) ?? null;
              const what = typeof a.promise?.what === "string" && a.promise.what.length > 0 ? a.promise.what : null;
              const due = IsoText_(a.promise?.due);
              if (words_dead) drop(a, `request ${r.state}`);
              else if (blob == null) drop(a, "ask without a question");
              else if (a.promise != null && (what == null || due == null)) drop(a, "ask with an invalid promise");
              else {
                group.push({
                  type: "clarification_asked",
                  request_id: g.request_id,
                  question: blob,
                  wake_id,
                  ...(a.promise != null ? { promise: a.promise } : {}),
                });
                committed_actions.push(a);
              }
              break;
            }
            case "decline": {
              const reason = typeof a.reason === "string" && a.reason.length > 0 ? a.reason.slice(0, 4_000) : "declined by the coordinator";
              if (r.state !== "received" && r.state !== "clarifying") drop(a, `request ${r.state} — decline only from received or clarifying`);
              else {
                group.push({ type: "request_declined", request_id: g.request_id, reason, by: "coordinator" });
                committed_actions.push(a);
              }
              break;
            }
            case "followup": {
              const nth = r.followup_count + 1;
              const after = IsoText_(a.after);
              if (dead) drop(a, `request ${r.state}`);
              else if (nth > cfg.thread.followups_per_request) drop(a, `followups are capped at ${cfg.thread.followups_per_request}`);
              else if (after == null) drop(a, "followup without a valid time");
              else {
                // The server enforces the backoff (§4.16: 30 分钟 → 1 小时 → 2 小时): the coordinator may
                // propose any time, the nth followup never lands earlier than its floor.
                const floor = Date.parse(now()) + cfg.thread.followup_after_ms[Math.min(nth, cfg.thread.followup_after_ms.length) - 1];
                group.push({
                  type: "followup_scheduled",
                  request_id: g.request_id,
                  wake_id,
                  after: new Date(Math.max(Date.parse(after), floor)).toISOString(),
                  ...(typeof a.reason === "string" && a.reason.length > 0 ? { reason: a.reason.slice(0, 500) } : {}),
                  nth,
                });
                committed_actions.push(a);
              }
              break;
            }
            case "deliver_work_item": {
              // M2.3 (design §6.5): the item moves to delivering and the egress intent rides this batch.
              const wi = fresh.work_items?.[a.work_item_id];
              if (dead) drop(a, `request ${r.state}`);
              else if (wi == null || wi.request_id !== g.request_id) drop(a, "work item unknown");
              else if (wi.state !== "finished") drop(a, `work item is ${wi.state}`);
              else if (item_refused_(a)) {
                // dropped with the conflict's reason — the gate's else-if shape, one decision call
              }
              else {
                const intent_id = GlDeliverIntentId(a.work_item_id, wake_id);
                group.push(
                  { type: "work_item_state", work_item_id: a.work_item_id, to: "delivering", reason: "delivering through the GitLab egress" },
                  ...ArmedIntentEvents({ intent_id, kind: "gl_deliver", request_id: g.request_id, params: { work_item_id: a.work_item_id }, batch_key: batch }),
                );
                committed_actions.push(a);
              }
              break;
            }
            case "follow_up_work_item": {
              // M4 (design §3.1, decision 1): who asked decides. The source is the trigger the wake CARRIED and the
              // coordinator cites — never the model's say-so: a person's message goes ahead; a failed pipeline of
              // THIS item's MR goes ahead within its cap; anything else (a reviewer's opinion, a citation that is
              // not carried or not this request's) waits for the owner's approval.
              const wi = fresh.work_items?.[a.work_item_id];
              const blob = prep?.blobs.get(i) ?? null;
              const mr_state = wi?.deliverable?.mr?.state ?? null;
              if (dead) drop(a, `request ${r.state}`);
              else if (wi == null || wi.request_id !== g.request_id || wi.session_id == null) drop(a, "work item unknown or without a session");
              else if (wi.state !== "delivered") drop(a, `work item is ${wi.state} — only a delivered item is followed up`);
              else if (mr_state === "merged" || mr_state === "closed") drop(a, `its MR is ${mr_state}`);
              else if (blob == null) drop(a, "follow-up without its message");
              else if (family_open(new Set(["follow_up"])) || follow_up_in_group.has(a.work_item_id)) drop(a, "a follow-up of this item already waits for the owner");
              // One follow-up at a time (review fix): a second one before the first started would overwrite its message.
              else if (FollowUpInFlight(fresh, a.work_item_id)) drop(a, "a follow-up of this item is already on its way");
              else {
                follow_up_in_group.add(a.work_item_id);
                const t = (fresh.triggers ?? []).find((x) => x.id === a.because) ?? null;
                const d = FollowUpDecision({ wi, because: a.because, trigger: t, carried, ci_cap: CI_FIX_CAP, failure_cap: FOLLOW_UP_FAILURE_CAP, review_carried: ReviewCarried(fresh, g.request_id, carried) });
                const is_ci = d.ci;
                if (d.direct) {
                  const intent_id = WiFollowUpIntentId(a.work_item_id, wake_id, i);
                  group.push(
                    { type: "work_item_follow_up", work_item_id: a.work_item_id, source: is_ci ? "ci" : "person", because: a.because, message: blob, ...(is_ci ? { ci: true } : {}) },
                    ...ArmedIntentEvents({ intent_id, kind: "wi_follow_up", request_id: g.request_id, params: { work_item_id: a.work_item_id }, batch_key: batch }),
                  );
                  committed_actions.push(a);
                } else {
                  open_approval("follow_up", { request_id: g.request_id, work_item_id: a.work_item_id, message: blob, because: a.because, ...(is_ci ? { ci: true } : {}) }, a);
                }
              }
              break;
            }
            case "answer_work_item": {
              // M2.2 (design §5.6): the input rides an intent (the executor writes into the session after this
              // batch lands); the stage already checked the item, the executor re-checks the live dialog.
              const wi = fresh.work_items?.[a.work_item_id];
              if (dead) drop(a, `request ${r.state}`);
              else if (wi == null || wi.request_id !== g.request_id || wi.session_id == null) drop(a, "work item unknown or without a session");
              else if (item_refused_(a)) {
                // dropped with the conflict's reason — the gate's else-if shape, one decision call
              }
              else {
                const intent_id = WiInputIntentId(wake_id, a.work_item_id, i);
                group.push(
                  ...ArmedIntentEvents({ intent_id, kind: "wi_input", request_id: g.request_id, params: { work_item_id: a.work_item_id, input: a.input }, batch_key: batch }),
                );
                committed_actions.push(a);
              }
              break;
            }
            case "plan": {
              // M2 (design §3.3): the plan goes to the owner; nothing starts before the approval. One open
              // plan per request — a second while one waits is dropped (the coordinator revises through
              // the owner's "revise", which closes the first).
              const pb = prep?.plan_blobs?.get(i) ?? null;
              if (words_dead) drop(a, `request ${r.state}`);
              else if (pb == null || pb.items.length === 0) drop(a, "plan without its texts");
              // One plan per request at a time — including a second plan staged in this same wake (the projection
              // this group reads does not see the first one yet; review fix: two approvals, clashing seq/branches).
              else if (family_open(new Set(["plan"])) || plan_in_group) drop(a, "already awaiting a plan approval");
              else {
                plan_in_group = true;
                const plan_id = mint_plan();
                const items = pb.items.map((it, k) => ({
                  work_item_id: mint_work_item(),
                  seq: (r.work_items?.length ?? 0) + k + 1,
                  kind: "session",
                  repo: it.repo,
                  title: String(it.title).slice(0, 500),
                  brief: pb.briefs[k],
                  ...(typeof it.mr_title === "string" ? { mr_title: it.mr_title.slice(0, 500) } : {}),
                  ...(it.create_issue === true ? { create_issue: true } : {}),
                }));
                group.push({ type: "plan_proposed", plan_id, request_id: g.request_id, wake_id, summary: pb.summary, plan_hash: pb.plan_hash, items });
                open_approval("plan", { request_id: g.request_id, plan_id, plan_hash: pb.plan_hash }, a);
              }
              break;
            }
            case "notes": {
              const blob = prep?.blobs.get(i) ?? null;
              if (blob == null) drop(a, "notes without text");
              else {
                // Working memory rides the group (one event per request, §4.7): the note survives even a
                // dropped-action batch, and a deferred group keeps no half-memory.
                group.push({ type: "coordinator_notes_recorded", wake_id, per_request: { [g.request_id]: blob } });
                committed_actions.push(a);
              }
              break;
            }
            case "dispatch": {
              if (classified_dispatch) {
                drop(a, "one dispatch per group");
                break;
              }
              classified_dispatch = true;
              const brief_hash = prep?.blobs.get(i) ?? null;
              const repo_cfg = prep?.repo_cfg ?? null;
              if (dead) {
                drop(a, `request ${r.state}`); // 已了结 — 不计失败
                break;
              }
              if (brief_hash == null) {
                drop(a, "dispatch without a brief");
                break;
              }
              if (repo_cfg == null) {
                drop(a, `repo not in the agent's repos: ${String(a.repo)}`); // 期间变得不合法 — 不计失败
                break;
              }
              // The spec assembles UNDER the lock (local reads only): the thread pin, the requirement
              // hash and the assembled fences are one atomic view of the request. Every way it cannot
              // produce a spec — a blob that will not read, a seam that returns nothing hash-shaped — is
              // one class, the same handoff routine the deferred branch uses: the group defers behind the
              // anchor and the hour hands the request over (§4.13).
              let spec = null;
              try {
                spec = build_task_spec({
                  repo_cfg,
                  // The pre-issued number the tool staged (§4.7 派发用派发编号作幂等键), when it is exactly
                  // the next seq — otherwise (a stale or forged number, or an M1-era report with none) the
                  // freshly minted next key. The verification lives in standby-tools (UsableDispatchNumber),
                  // the one place that knows the pre-issue grammar. The config is the live view (review M6).
                  client_key: UsableDispatchNumber(a, (fresh.dispatch_seq ?? 0) + 1) ?? NewDispatchKey(Cfg_().name, Cfg_().instance, (fresh.dispatch_seq ?? 0) + 1),
                  brief_hash,
                  base_sha: prep.base_sha,
                  request: r,
                  action: a,
                });
              } catch (e) {
                return handoff_(fresh, r, `spec assembly failed: ${Reason_(e?.message ?? e)}`);
              }
              if (spec?.too_long != null) {
                // 超上限不截断 (§4.13): deterministic — no retry can shrink it, so the handoff is now. The
                // owner sees the real size and the real cap in the approval's own words.
                const why = `the assembled requirement is ${spec.too_long} characters, over form one's cap of ${spec.cap}`;
                return handoff_(fresh, r, why, { immediate: true });
              }
              if (spec == null || typeof spec !== "object" || !BLOB_RE.test(String(spec.requirement))) {
                return handoff_(fresh, r, "spec assembly returned no requirement hash");
              }
              const binding = {
                request_id: g.request_id,
                thread_high_water: r.high_water,
                requirement_hash: spec.requirement,
                repo_config_hash: Sha256(JSON.stringify(repo_cfg)),
                base_sha: prep.base_sha,
                // The pinned brief (m1-t12): the approvals' re-assembly rebuilds the requirement from the
                // thread up to the pinned water AND this brief — both must reproduce (§4.8's re-verify).
                brief_hash,
              };
              // The write gate (§4.7), precedence from most-final to most-routine:
              if (r.dispatch_count >= cfg.tasks.max_dispatches_per_request) {
                // 终身上限 → 分诊: the third dispatch is not the coordinator's to make. Out of the queue
                // and into the owner's hands — the same move the bad-request triage (m1-t8) makes.
                if (family_open(new Set(["triage"]))) drop(a, "already awaiting triage");
                else {
                  open_approval("triage", { request_id: g.request_id }, a);
                  group.push({ type: "request_state", request_id: g.request_id, to: "held", reason: `dispatch lifetime cap of ${cfg.tasks.max_dispatches_per_request} reached` });
                }
              } else if (r.dispatch_count >= 1) {
                // 重派 → 审批: every later dispatch shows the owner the thread it re-sends.
                binding.previous_task_id = r.current_task?.task_id ?? r.task_history.at(-1)?.task_id ?? null;
                if (family_open(DISPATCH_APPROVAL_KINDS)) drop(a, "already awaiting a dispatch approval");
                else open_approval("redispatch", binding, a);
              } else if (!TrustedAuthor_(r, Cfg_()) || !clean) {
                // 作者不在名单 / 唤醒不干净 → 审批 (§4.7's first three conditions failed).
                if (family_open(DISPATCH_APPROVAL_KINDS)) drop(a, "already awaiting a dispatch approval");
                else open_approval("dispatch", binding, a);
              } else {
                // 直接派发 (§4.7's five conditions hold): the intent, the dispatch record with the thread
                // high water + brief hash + baseline pin (§4.7 派发意图记下…), and queued. The executor
                // serves it while the day's quota and the open slots allow — 超额转 queued, same events.
                const intent_id = mint_intent();
                group.push({ type: "intent_recorded", intent_id, kind: "dispatch", request_id: g.request_id, params: { wake_id, spec }, batch_key: batch });
                group.push({
                  type: "dispatch_recorded",
                  intent_id,
                  request_id: g.request_id,
                  task_client_key: spec.client_key,
                  brief_hash,
                  thread_high_water: r.high_water,
                  base_sha: prep.base_sha,
                  repo: repo_cfg.repo,
                  config_hash: binding.repo_config_hash,
                });
                if (r.state === "received" || r.state === "clarifying") {
                  group.push({ type: "request_state", request_id: g.request_id, to: "queued", from: r.state, reason: "dispatch recorded" });
                }
                committed_actions.push(a);
              }
              break;
            }
            case "propose": {
              if (typeof a.approval_id === "string" && a.approval_id.length > 0) {
                // 补说明 on an open approval (§4.8): direct-execute — it is a note, not a decision.
                const ap = fresh.approvals[a.approval_id];
                if (ap == null || ap.status !== "open") drop(a, `no open approval ${a.approval_id}`);
                else if (ap.request_id != null && ap.request_id !== g.request_id) drop(a, "approval belongs to another request");
                else {
                  const note = prep?.blobs.get(i) ?? null;
                  group.push({
                    type: "approval_proposed",
                    approval_id: a.approval_id,
                    wake_id,
                    ...(note != null ? { note } : {}),
                    ...(typeof a.recommendation === "string" && a.recommendation.length > 0 ? { recommendation: a.recommendation.slice(0, 500) } : {}),
                  });
                  committed_actions.push(a);
                }
              } else if (a.ask === "quota" && !dead) {
                // 请人追加额度 (§4.7): the server opens the approval — the coordinator never grants itself.
                if (!(Number.isInteger(a.quota) && a.quota > 0)) drop(a, "quota propose without an amount");
                else if (family_open(new Set(["quota"]))) drop(a, "already awaiting a quota approval");
                else open_approval("quota", { request_id: g.request_id, quota: a.quota }, a);
              } else if (a.ask === "cancel_task" && !dead) {
                // 请人决定取消任务 (§4.7): same shape — an approval, never a unilateral stop.
                if (r.current_task?.task_id == null) drop(a, "no task to cancel");
                else if (family_open(new Set(["cancel_task"]))) drop(a, "already awaiting a cancel approval");
                else open_approval("cancel_task", { request_id: g.request_id, task_id: r.current_task.task_id }, a);
              } else if (a.ask === "redispatch") {
                drop(a, "a re-dispatch is a dispatch action — the write gate routes it to approval");
              } else {
                drop(a, "propose needs an open approval or an ask");
              }
              break;
            }
            default:
              // 不允许 (§4.7's third row): merge, push to other branches, close issues, memory/config
              // writes, or any tool outside the standby set — rejected here, and the real tool surface
              // (M2) refuses them at call time so they never reach a report.
              drop(a, `not a standby tool: ${String(a.tool)}`);
          }
        }

        // The retirement rides the same batch as the actions (处理过看动作, §4.6): cited triggers retire
        // exactly when the actions they prompted record; acks land beside them. 4A (personal-assistant §5.2):
        // when an ANSWERING action recorded for this request, every trigger the wake carried for it retires —
        // an uncited one would requeue and the next wake would answer the same words again.
        const { retired } = RetiredByWake({ carried: g.triggers, referenced, acks, actions: committed_actions });
        if (retired.length > 0) group.push({ type: "actions_retired_triggers", wake_id, request_id: g.request_id, trigger_ids: retired });
        for (const ack of acks) {
          group.push({ type: "trigger_acknowledged", trigger_id: ack.trigger_id, wake_id, ...(ack.reason != null ? { reason: ack.reason } : {}) });
        }
        if (committed_actions.length > 0) {
          group.push({ type: "actions_committed", wake_id, request_id: g.request_id, actions: committed_actions, batch_key: batch });
        }
        if (group.length > 0) Commit_(batch, group);
        // What the batch ACTUALLY carried — the wake's promise judgment reads this, never the report's
        // own claim: a dropped action (empty text, an invalid promise, another request's target, a dead
        // terminal state) is an action_dropped, and must never settle a promise.
        result.committed_actions = committed_actions;
        result.recorded = true; // the group landed — drops and all, they are the outcome (不计失败)
        return true;
      });
      if (ran !== true) {
        // The lock was held — the group is unrecorded, not failed: the next wake re-derives it from the
        // unretired triggers (self-healing, same discipline as the outcome step's groups).
        result.recorded = false;
      }
    }

    return { per_request };
  }

  return { RunWakeCommit };
}
