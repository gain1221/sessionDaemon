// web/server/services/standby-approvals.mjs
//
// The approval execution path (spec §4.8, plan m1-t11). Approvals are BUILT by reconciliation and commit
// (§4.4, m1-t10 / m1-t9); this module is what happens once a human answers one — the six crash-safe steps:
//   1. approval_decided (choice + params) — one batch with everything below it;
//   2. re-verify the binding's object has not moved (the escalation is still the same one; the task's last
//      commit is still the one the delivery was refused on) — moved → approval_stale + a notice, and a NEW
//      approval only ever comes from reconciliation or commit, never from here;
//   3. approval_executing with the request number and the body verbatim — the ruling carries the expect pin
//      {source, reason, at}, so form one refuses a stale execution itself (§4.15), not just on our say-so;
//   4. the exec_approval intent submits it (§4.13's three phases, m1-t6) and maps form one's answer through
//      the one table (standby-intents);
//   5. a reboot reconciles what a crash left behind: decided-without-executing starts over at step 2,
//      executing-without-outcome settles by content against form one's own log (matched → 补记, absent →
//      the intent re-arms and re-sends the same number and body, mismatched or doubled → foreign change);
//   6. whatever form one does next (ruling_applied with ignored ids, ruling_failed) is a NEW escalation —
//      reconciliation builds the next approval carrying the prior result (the `prior` field on the binding).
//
// The server-generated option parameters also live here (§4.8): the defer/reject findings are read from the
// task's own ledger, the grant suggestion from its budget profile. The coordinator never picks ids or
// amounts — it may only propose explanations.
//
// 确定性代码,不调模型: file reads, pure construction, appends. The only external writes are the ones the
// intent executor already owns.

import { TraceRequest } from "./standby-machine.mjs";
import { NoticeEvents, CancelRoundEvents } from "./standby-intents.mjs";
import { NewApprovalId, NewNoticeId, NewFormOneRequestNumber, NewWakeId } from "./standby-paths.mjs";
import { NextFormOneRequestSeq } from "./standby-state.mjs";
import { RedactText } from "./standby-redact.mjs";
import { Project, StageFindings } from "../utils/review-ledger.mjs";
import { LessonDecisionEvents } from "./standby-lessons.mjs";
// The M2–M4 work-item approval kinds (the table, their verify/params/execute and WiGiveUpEvents) live in their
// own module since the factory here passed 1000 lines (MR !810 review #6, round 2) — the same split the fold
// took. WiGiveUpEvents stays reachable under this module's name: the sweep imports it from here.
import { CreateWorkItemApprovalKinds, WiGiveUpEvents } from "./standby-approvals-work.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";
export { WiGiveUpEvents };

// What a ruling choice looks like to form one (§4.13): the level is form one's own derivation (the
// escalation's source decides it), never sent. Everything else rides verbatim from the stored body.
const RULING_ACTIONS = new Set(["continue", "pass", "defer", "reject", "cancel", "retry", "grant"]);
// Request-level choices, not form-one rulings: they act through a cancel round (m1-t10's own machinery) and
// a request state the fold lands directly. end_request / cancel_and_end stop the task and end the request;
// the revise/redispatch pair stops the task and hands the request back for the revised re-dispatch.
const END_CHOICES = new Set(["end_request", "cancel_and_end"]);
const REDISPATCH_CHOICES = new Set(["cancel_and_revise", "redispatch", "cancel_and_redispatch"]);
// Passive choices: recorded, executed, nothing else moves. give_up additionally fails the request (§4.4:
// a failure approval's own way out).
const PASSIVE_CHOICES = new Set(["wait", "give_up"]);
// Which approval kinds a retry re-arms an intent for (§4.8 交付失败「改后重试」— and dispatch_failed's own
// retry choice, one mechanism): the latest intent of the failed kind is re-armed with its stored params.
const RETRY_KINDS = { deliver_failed: "deliver", dispatch_failed: "dispatch" };

/**
 * The escalation approval's options with server-generated parameters (§4.8): defer/reject carry the
 * blocking findings of the escalated stage — id, severity, title, read from the task's own ledger — and a
 * grant carries the suggested budget, half the task's profile, which the human may change. The choice SET
 * is the machine's (form one's own rulings at that escalation); only the parameters are added here. A
 * ledger that will not read yields an empty findings list — form one still validates any ids the human
 * sends and records the unknown ones as ignored, so the choice stays usable.
 */
export function EnrichEscalationOptions(choices, { ledger = null, stage = null, usage = null } = {}) {
  const findings = LedgerFindings(ledger, stage);
  const suggested = usage?.task_wall_min != null || usage?.task_cost_usd != null
    ? {
      ...(usage?.task_wall_min != null ? { task_ms: Math.round(usage.task_wall_min * 60_000 / 2) } : {}),
      ...(usage?.task_cost_usd != null ? { cost_usd: Math.round(usage.task_cost_usd / 2 * 1e4) / 1e4 } : {}),
    }
    : null;
  return (choices ?? []).map((choice) => {
    if (choice === "defer" || choice === "reject") return { choice, findings };
    if (choice === "grant" && suggested != null) return { choice, suggested };
    return { choice };
  });
}

/**
 * The blocking findings of an escalated stage, from the task's ledger: the stage's last ESCALATE decision
 * names them (blocking_ids); a ledger without one offers the stage's open findings instead. Briefs only —
 * id, severity, title — the human rules from the brief, the full evidence stays in the ledger.
 */
export function LedgerFindings(ledger, stage) {
  if (ledger == null || stage == null) return [];
  let p;
  try {
    p = Project(ledger.events ?? []);
  } catch {
    return []; // a corrupt ledger is an empty offer, never a broken approval
  }
  const stage_findings = StageFindings(p, stage).filter((f) => !["verified", "rejected", "deferred"].includes(f.status ?? "open"));
  if (stage_findings.length === 0) return [];
  const escalate = (p.decisions ?? []).filter((d) => d.stage === stage && d.decision === "ESCALATE").at(-1);
  if (escalate == null || (escalate.blocking_ids ?? []).length === 0) {
    return stage_findings.map(Brief_);
  }
  const by_id = new Map(stage_findings.map((f) => [f.id, f]));
  const out = [];
  for (const id of escalate.blocking_ids) {
    const f = by_id.get(id);
    if (f != null) out.push(Brief_(f));
  }
  return out;
}

const Brief_ = (f) => ({ id: f.id, severity: f.severity ?? null, title: f.title ?? null });

/**
 * The prior result a NEW escalation approval carries (§4.8 step 6): the last ruling_applied (with the ids
 * the gate changed and the ids it ignored — the human's checked list may name findings that no longer
 * exist) or ruling_failed (with the gate's refusal) at or before the escalation's own time. Null when this
 * escalation is the first one.
 */
export function PriorResult(events, escalation_at) {
  if (events == null || escalation_at == null) return null;
  const at_ms = Date.parse(escalation_at);
  let out = null;
  for (const ev of events) {
    if (ev.type !== "ruling_applied" && ev.type !== "ruling_failed") continue;
    const ts = Date.parse(ev.ts ?? "");
    if (Number.isNaN(ts) || ts > at_ms) continue;
    out = ev.type === "ruling_applied"
      ? { result: "applied", action: ev.action, changed: ev.changed ?? [], ignored: ev.ignored ?? [] }
      : { result: "failed", action: ev.action, error: ev.error ?? null };
  }
  return out;
}

/** The stage a gate escalation belongs to: the last ESCALATE gate decision in the task's own log. */
export function EscalationStage(events) {
  if (events == null) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === "gate_decision" && events[i].decision === "ESCALATE") return events[i].stage ?? null;
  }
  return null;
}

/** A work item's delivery given up (the owner's answer, or the approval's timeout): the item fails and the
 *  coordinator is woken to tell whoever asked. One shape for both producers. (In standby-approvals-work.mjs
 *  since the split; re-exported above for the sweep's import.) */

/**
 * The approval service. `form_one` is the same in-process seam the reconciler uses (m1-t10): Status,
 * Events, and — for the findings — Ledger(task_id), the parsed review ledger (read-only). `dispatch` is
 * the dispatch service's seam (m1-t12: find_repo_cfg / build_task_spec / mint_client_key) — the
 * dispatch/redispatch approvals re-assemble their pinned requirement through it; null leaves those
 * approvals' choices unexecutable (the stale path says so). All writes go through the log in one batch
 * per step; nothing here calls form one directly — the intent executor owns every external call (§4.13).
 */
export function CreateApprovalService({
  locks,
  log,
  projection,
  form_one,
  paths,
  dispatch = null,
  cfg = {},
  now = () => new Date().toISOString(),
  new_approval_id = null,
  new_notice_id = null,
}) {
  const mint_approval = new_approval_id ?? (() => NewApprovalId(new Date(now())));
  const mint_notice = new_notice_id ?? (() => NewNoticeId(new Date(now())));

  // Append + apply (review 811 #9): the ONE bridge is standby-commit-batch.mjs's CommitBatch — this
  // closure only binds this writer's log/projection. A replayed batch key appends nothing, applies nothing.
  const Commit_ = (batch, events) => CommitBatch(log, projection, batch, events);

  const notice_ = ({ request_id, dedupe_key, body }) => NoticeEvents({
    new_notice_id: mint_notice,
    paths,
    now,
    request_id,
    kind: "approval",
    urgency: "immediate",
    dedupe_key,
    body,
  });

  // ---- the M2–M4 approval kinds: ONE entry per kind (review 810 #6) ------------------------------------------------
  // Each entry says what its kind binds (verify), what its choices take (checkParams) and what its decision
  // records (execute — null when the choice is not one of its own). A new kind adds ONE entry here: before, the
  // three doors each held their own if-chain, and a kind missing from one of them was accepted and did nothing.
  // The table itself lives in standby-approvals-work.mjs (the factory here passed 1000 lines, MR !810 review #6,
  // round 2) — bound to this service's own projection and clock.
  const TYPED_KINDS_ = CreateWorkItemApprovalKinds({ projection, now });

  // ---- step 2: the binding re-verify -----------------------------------------------------------------------
  //
  // The seam reads run OUTSIDE the request lock (§4.13 no I/O under it; review M1's second half — the
  // reconciler's own discipline). Verify and decision still land together: the decision re-reads the
  // projection under the lock and refuses to act on a verdict from a world that moved while it ran
  // (SameBindWorld_ below — the caller sees `busy` and retries, nothing recorded). Form one's own expect pin
  // (§4.15) remains the backstop for whatever moves in between. Every read is HARD-TIMED (the executor's
  // Timed_ discipline, 10 s — a local read that cannot finish in it is wedged): an unbounded external await
  // may never hold even the deciding thread hostage. A timeout reads as changed — the approval goes stale
  // and the owner re-answers; conservative, never a hijack.

  function Timed_(label, ms, run) {
    let timer = null;
    return Promise.race([
      Promise.resolve().then(run).then(
        (value) => { clearTimeout(timer); return { ok: true, value }; },
        (error) => { clearTimeout(timer); return { ok: false, error }; },
      ),
      new Promise((res) => { timer = setTimeout(() => res({ ok: false, error: new Error(`${label} exceeded ${ms}ms`) }), ms); }),
    ]).finally(() => clearTimeout(timer));
  }

  async function VerifyBinding_(a, r) {
    if (a.kind === "escalation") {
      const task_id = a.binding?.task_id ?? null;
      let s = null;
      let unread = false;
      if (task_id != null) {
        const t = await Timed_(`verify status ${task_id}`, cfg.verify_timeout_ms ?? 10_000, () => form_one.Status(task_id));
        if (t.ok) s = t.value;
        else unread = true; // a seam fault reads as unreadable, never as a silent pass
      }
      if (s == null) {
        return { changed: true, reason: unread
          ? `the task ${task_id}'s status could not be read within ${cfg.verify_timeout_ms ?? 10_000}ms (the seam timed out or faulted)`
          : `form one has no status for task ${task_id ?? "none"}` };
      }
      if (s.status !== "waiting_human") return { changed: true, reason: `the task is ${s.status}, not waiting_human` };
      const cur = s.escalation;
      // A timestamp that does not parse reads as moved (changed), never as a thrown RangeError from inside
      // the request lock: an unreadable `at` is a change, not a crash (the binding pin's own comparison,
      // NaN-safe).
      const iso = (x) => {
        if (x?.at == null) return null;
        const t = Date.parse(x.at);
        return Number.isNaN(t) ? null : new Date(t).toISOString();
      };
      if (
        cur == null || cur.source !== a.binding.source || cur.reason !== a.binding.reason || iso(cur) !== iso(a.binding)
      ) {
        return {
          changed: true,
          reason: `the escalation moved on: the task now waits on ${cur ? `${cur.source}: ${cur.reason} at ${cur.at}` : "nothing"}`,
        };
      }
      return { changed: false };
    }
    if (a.kind === "deliver_failed") {
      // The bound object is the task's last commit at refusal time: a task that committed again since is a
      // different thing to deliver — the approval is void and reconciliation will build the next one.
      const d = r?.delivery ?? null;
      if (d == null || d.commit_sha == null) return { changed: true, reason: "the request has no delivery record to retry" };
      const task_id = d.task_id ?? r?.current_task?.task_id ?? null;
      if (task_id == null) return { changed: true, reason: "no task to deliver" };
      let events = null;
      const t = await Timed_(`verify events ${task_id}`, cfg.verify_timeout_ms ?? 10_000, () => form_one.Events(task_id));
      if (t.ok) events = t.value;
      const last = events == null ? null : events.filter((e) => e.type === "commit_recorded").at(-1);
      if (last == null || last.sha !== d.commit_sha) {
        return { changed: true, reason: !t.ok
          ? `the task's commit history could not be read within ${cfg.verify_timeout_ms ?? 10_000}ms (the seam timed out or faulted)`
          : `the task's last commit moved since the delivery was refused (${last?.sha ?? "unreadable"} ≠ ${d.commit_sha})` };
      }
      return { changed: false };
    }
    // The M2–M4 kinds ask the table (TYPED_KINDS_, above): one entry per kind says what it binds.
    const typed = TYPED_KINDS_[a.kind];
    if (typed != null) return typed.verify(a, r);
    if (a.kind === "foreign_change") {
      // The choice acts on a request frozen on this evidence; a request that left held makes the approval moot.
      if (r != null && r.state !== "held") return { changed: true, reason: `the request left held (${r.state})` };
      return { changed: false };
    }
    if (a.kind === "dispatch" || a.kind === "redispatch") {
      // The bound object is the requirement AS ASSEMBLED (m1-t12): the thread up to the pinned water, the
      // pinned brief, the pinned repo config. Re-assemble and compare the hash — the same purity the
      // commit's pin relies on, so the owner always approves what would actually be sent. A person
      // message arriving PAST the pin changes nothing (the pin filters it); a changed repo config or a
      // changed lessons set voids the approval.
      if (dispatch == null) return { changed: true, reason: "the dispatch assembly is not wired" };
      const repo_cfg = dispatch.find_repo_cfg(a.binding?.repo_config_hash ?? null);
      if (repo_cfg == null) return { changed: true, reason: "the repository's configuration changed since the approval was minted" };
      let spec = null;
      try {
        spec = dispatch.build_task_spec({
          repo_cfg,
          client_key: "verify",
          brief_hash: a.binding?.brief_hash ?? null,
          base_sha: a.binding?.base_sha ?? null,
          request: r,
          thread_high_water: a.binding?.thread_high_water ?? null,
        });
      } catch (e) {
        // A reason that lands in the durable log goes through the one redactor, like every other derived
        // reason (review: a git/remote failure could carry the token URL).
        return { changed: true, reason: `the requirement cannot be re-assembled: ${RedactText(String(e?.message ?? e)).slice(0, 300)}` };
      }
      if (spec?.too_long != null) {
        return { changed: true, reason: `the assembled requirement is ${spec.too_long} characters, over form one's cap` };
      }
      if (typeof spec?.requirement !== "string" || spec.requirement !== a.binding?.requirement_hash) {
        return { changed: true, reason: "the thread or the effective lessons moved since the approval was minted" };
      }
      return { changed: false };
    }
    // The failure approvals bind an immutable event (the refusal itself); the quota/triage table is the
    // commit path's own business (m1-t9) — nothing external to re-verify here.
    return { changed: false };
  }

  // ---- the params a choice may carry ------------------------------------------------------------------------

  function CheckParams_(a, { choice, params }) {
    const bad = (error) => ({ error });
    // The M2–M4 kinds: one table entry each says what its choices take (TYPED_KINDS_, above).
    const typed = TYPED_KINDS_[a.kind];
    if (typed != null) {
      const error = typed.checkParams({ choice, params });
      return error == null ? null : bad(error);
    }
    if (choice === "defer" || choice === "reject") {
      const ids = params?.ids;
      if (!Array.isArray(ids) || ids.length === 0 || !ids.every((x) => typeof x === "string" && x !== "")) {
        return bad(`${choice} needs params.ids, the findings it applies to (offered: ${(a.options.find((o) => o.choice === choice)?.findings ?? []).map((f) => f.id).join(", ") || "none"})`);
      }
      return null;
    }
    if (choice === "grant") {
      const { task_ms, cost_usd } = params ?? {};
      const given = [task_ms, cost_usd].filter((v) => v !== undefined);
      if (given.length === 0 || !given.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0)) {
        return bad("grant needs params.task_ms (milliseconds) or params.cost_usd (dollars), each a positive number");
      }
      return null;
    }
    if (params != null) return bad(`${choice} takes no params`);
    return null;
  }

  // ---- step 3: what each choice records ---------------------------------------------------------------------

  // `record_decision` is false only on the reboot path (§4.8 step 5): the decision is already in the log,
  // and the fold refuses a second approval_decided — the batch picks up at the executing marker.
  function ExecuteChoice_(p, r, a, { choice, params, by }, { record_decision = true } = {}) {
    const approval_id = a.approval_id;
    const decided = record_decision
      ? [{ type: "approval_decided", approval_id, choice, by, at: now(), ...(params != null ? { params } : {}) }]
      : [];

    // A ruling: minted number, verbatim body, expect pin, one exec_approval intent — one atomic batch.
    // The kind gate is load-bearing: the choice namespaces of the two approval families overlap ("retry" is
    // the driver ruling for an escalation approval but the 改后重试 re-arm answer for a failure approval),
    // so the choice alone must never pick the ruling path — a deliver_failed "retry" here would fabricate a
    // ruling for a task that already ended.
    if (a.kind === "escalation" && RULING_ACTIONS.has(choice)) {
      const number = NewFormOneRequestNumber(paths.agent, NextFormOneRequestSeq(p));
      const body = {
        type: "ruling",
        action: choice,
        by: String(by),
        reason: `approval ${approval_id}: the owner chose ${choice}`,
        ...((choice === "defer" || choice === "reject") ? { extra: { ids: params.ids } } : {}),
        ...(choice === "grant" ? { extra: { ...params } } : {}),
        expect: { source: a.binding.source, reason: a.binding.reason, at: a.binding.at },
      };
      return [
        ...decided,
        { type: "approval_executing", approval_id, request_number: number, request_body: body },
        {
          type: "intent_recorded",
          intent_id: `exec:${approval_id}`,
          kind: "exec_approval",
          request_id: r.request_id,
          params: { approval_id, task_id: a.binding.task_id },
          batch_key: `exec:${approval_id}`,
        },
        { type: "intent_state", intent_id: `exec:${approval_id}`, to: "pending" },
      ];
    }

    // The dispatch approvals' own choices (m1-t12): approve re-assembles the pinned requirement (the
    // verify above proved the hash reproduces), mints a FRESH key, and records exactly the commit's
    // direct-dispatch shape (m1-t9) minus the gate — intent + dispatch record + queued, one batch. The
    // owner's approval is the strongest authority there is: the lifetime cap routes AUTOMATIC dispatches
    // to triage, it never vetoes an owner answering an approval. decline ends the request — the owner
    // refused the dispatch, the request is declined (§4.4's exit), no task to stop.
    if ((a.kind === "dispatch" || a.kind === "redispatch") && choice === "approve") {
      // The dispatch record this batch writes REPLACES the request's current record (the fold keeps what
      // is live). Only a pre-dispatch world may be replaced this way: from an already-dispensed state
      // (dispatched/delivering/holding its outcome) the approve would silently orphan the live task the
      // record names — its task_id wiped before the mapping can file it. Honest refusal (the answer is
      // kept as evidence, §4.8): the approval stays open, its clock runs, and a world that moves back
      // into the receiving states makes the very same answer executable.
      if (r.state !== "received" && r.state !== "clarifying" && r.state !== "queued" && r.state !== "dispatching") return null;
      if (dispatch == null) return null; // not executable without the assembly — the stale path says so
      const repo_cfg = dispatch.find_repo_cfg(a.binding?.repo_config_hash ?? null);
      if (repo_cfg == null) return null; // raced past the verify — stale, never guessed at
      let spec = null;
      try {
        spec = dispatch.build_task_spec({
          repo_cfg,
          client_key: dispatch.mint_client_key(p),
          brief_hash: a.binding?.brief_hash ?? null,
          base_sha: a.binding?.base_sha ?? null,
          request: r,
          thread_high_water: a.binding?.thread_high_water ?? null,
        });
      } catch {
        return null; // unreadable since the verify — stale
      }
      if (spec?.too_long != null || spec?.requirement !== a.binding?.requirement_hash) return null; // raced — stale
      const intent_id = `dispatch:${approval_id}`;
      return [
        ...decided,
        { type: "approval_executed", approval_id, result: "accepted", detail: { note: `the owner approved the ${a.kind}` } },
        // The cause id (§4.13): task_dispatched names the wake that prompted it — an approval-prompted
        // dispatch has none, so a fresh id is minted here; the causal chain rides this same batch anyway.
        {
          type: "intent_recorded",
          intent_id,
          kind: "dispatch",
          request_id: r.request_id,
          params: { wake_id: NewWakeId(new Date(now())), spec },
          batch_key: intent_id,
        },
        {
          type: "dispatch_recorded",
          intent_id,
          request_id: r.request_id,
          task_client_key: spec.client_key,
          brief_hash: a.binding.brief_hash,
          thread_high_water: a.binding.thread_high_water,
          base_sha: a.binding.base_sha,
          repo: repo_cfg.repo,
          config_hash: a.binding.repo_config_hash,
        },
        ...((r.state === "received" || r.state === "clarifying")
          ? [{ type: "request_state", request_id: r.request_id, from: r.state, to: "queued", reason: `approval ${approval_id}: the owner approved the dispatch` }]
          : []),
      ];
    }
    if (a.kind === "dispatch" && choice === "decline") {
      return [
        ...decided,
        { type: "approval_executed", approval_id, result: "accepted", detail: { note: "the owner declined the dispatch" } },
        // `by` is the role, not the address: a decline through an approval is the owner's own hand (the
        // decider's identity rides approval_decided.by), the coordinator's own declines say "coordinator".
        { type: "request_declined", request_id: r.request_id, reason: `approval ${approval_id}: the owner declined the dispatch`, by: "owner" },
      ];
    }

    // M2 — the plan's answers (design §3.3). end_request falls through to the shared end path below: the
    // request cancels and the fold drops its never-started work items with it.
    // M4 (design §3.1) — a follow-up the owner allows (it starts like a direct one, its source "approved") or not
    // (the coordinator hears it). Either way the coordinator is told by an approval_result.
    // M2.3 — a work item's failed delivery: retry re-arms it (every step idempotent), give up fails the item and
    // tells the coordinator.
    // One table entry each (TYPED_KINDS_, above) records them.
    {
      const typed = TYPED_KINDS_[a.kind];
      if (typed != null) {
        const events = typed.execute({ a, choice, params, r, p, decided, approval_id });
        if (events != null) return events;
      }
    }
    // The triage approval's two answers (设计 §4.4 分诊行: 交还协调者 / 婉拒). The return un-freezes a held
    // request and wakes the coordinator afresh — an approval_result trigger, so the owner's "给一次机会"
    // takes effect on the next wake even with no triggers left over (a held request's triggers were never
    // retired, but they may have been). A request the fallback triaged while still live (the received-timeout
    // case opens the approval without holding) just closes the approval — the request's own flow continues.
    // The owner's note rides the propose action (m1-t9), not the decision.
    if (a.kind === "triage" && choice === "return_to_coordinator") {
      const events = [
        ...decided,
        { type: "approval_executed", approval_id, result: "accepted", detail: { note: "the owner returned the request to the coordinator" } },
      ];
      if (r.state === "held") {
        events.push(
          { type: "request_state", request_id: r.request_id, to: "received", reason: `approval ${approval_id}: the owner chose return_to_coordinator` },
          { type: "trigger_fired", trigger_id: `return:${approval_id}`, request_id: r.request_id, kind: "approval_result", note: `the owner returned the request after ${approval_id}`, at: now() },
        );
      } else {
        // The received-timeout triage (§4.4's fallback) opens WITHOUT a hold — or the owner dismissed one
        // after the request had moved on. A return on a live request must restart the state's in-state
        // clock or the sweep's fallback (received_triage_ms still elapsed) re-opens the approval the owner
        // just answered, round-tripping forever. A same-state event re-records last_state_at; the
        // validator only rejects an explicit from === to pair, so omit `from`.
        events.push({ type: "request_state", request_id: r.request_id, to: r.state, reason: `approval ${approval_id}: the owner returned the request to the coordinator` });
      }
      return events;
    }
    if (a.kind === "triage" && choice === "decline_request") {
      // 婉拒 = decline. The cancel-first shape of the end choices (§4.4 已结束需求 + 活任务): a held request
      // may still carry a live task (the dispatch-cap triage files nothing), so its round goes in the same
      // batch before the request ends — per-task keyed like every round (review P0#5).
      const events = [
        ...decided,
        { type: "approval_executed", approval_id, result: "accepted", detail: { note: "the owner declined the request at triage" } },
      ];
      const target = a.binding?.task_id ?? r.current_task?.task_id ?? null;
      const blocks = r.cancel != null && (r.cancel.task_id == null || r.cancel.task_id === target);
      if (r.current_task != null && !blocks) {
        events.push(...CancelRoundEvents({
          p,
          r,
          task_id: target,
          direction: "cancelled",
          key: approval_id,
          paths,
        }));
      }
      events.push({ type: "request_declined", request_id: r.request_id, reason: `approval ${approval_id}: the owner declined at triage`, by: "owner" });
      return events;
    }

    // The request-level choices: a cancel round FIRST (the fold's terminal guard runs one way), then the
    // request state itself — the request sits in its landing while the round stops the task on its own
    // backoff, exactly the sweep's timeout shape (§4.4 已结束需求 + 活任务).
    if (END_CHOICES.has(choice) || REDISPATCH_CHOICES.has(choice)) {
      const direction = END_CHOICES.has(choice) ? "cancelled" : "redispatch";
      const events = [
        ...decided,
        { type: "approval_executed", approval_id, result: "accepted", detail: { note: `the owner chose ${choice}` } },
      ];
      // Keyed per task (review P0#5): a round for THIS target blocks a second one; a round for a task the
      // request moved past (an escalation answered on old task A after a redispatch to B) does NOT veto
      // B's fresh round — each task keeps its own stop machinery.
      const target = a.binding?.task_id ?? r.current_task?.task_id ?? null;
      const blocks = r.cancel != null && (r.cancel.task_id == null || r.cancel.task_id === target);
      if (!blocks) {
        events.push(...CancelRoundEvents({
          p,
          r,
          task_id: target,
          direction,
          key: approval_id,
          paths,
        }));
      }
      events.push({
        type: "request_state",
        request_id: r.request_id,
        to: END_CHOICES.has(choice) ? "cancelled" : "received",
        reason: `approval ${approval_id}: the owner chose ${choice}`,
      });
      return events;
    }

    if (choice === "wait") {
      return [
        ...decided,
        { type: "approval_executed", approval_id, result: "accepted", detail: { note: "the owner chose to wait" } },
      ];
    }

    if (choice === "give_up") {
      // The same cancel-first shape as the end choices (§4.4 已结束需求 + 活任务): a request whose task may
      // still be alive gets its round in the same batch — task_stuck and dispatch_failed's tasks, and a
      // dispatching request whose task is still being built (the round resolves it by client key). A request
      // with no task of its own (deliver_failed filed it into history) or already carrying a round FOR THIS
      // task (the per-task keying, review P0#5) records none.
      const events = [
        ...decided,
        { type: "approval_executed", approval_id, result: "accepted", detail: { note: "the owner gave up" } },
      ];
      {
        const target = a.binding?.task_id ?? r.current_task?.task_id ?? null;
        const blocks = r.cancel != null && (r.cancel.task_id == null || r.cancel.task_id === target);
        if (r.current_task != null && !blocks) {
          events.push(...CancelRoundEvents({
            p,
            r,
            task_id: target,
            direction: "cancelled",
            key: approval_id,
            paths,
          }));
        }
      }
      events.push({ type: "request_state", request_id: r.request_id, to: "failed", reason: `approval ${approval_id}: the owner gave up` });
      return events;
    }

    if (choice === "retry") {
      // 「改后重试」(§4.8): the binding re-verify already proved the object unchanged; the failed intent of
      // this approval's kind is re-armed with its stored params — the delivery record (or the dispatch key)
      // is what the executor re-sends verbatim.
      const kind = RETRY_KINDS[a.kind] ?? null;
      const old = kind == null ? null : LatestIntentOfKind_(p, r.request_id, kind);
      if (old != null) {
        const intent_id = `${a.kind}-retry:${approval_id}`;
        return [
          ...decided,
          { type: "approval_executed", approval_id, result: "accepted", detail: { note: "the owner chose retry; the intent is re-armed" } },
          {
            type: "intent_recorded",
            intent_id,
            kind,
            request_id: r.request_id,
            params: old.params ?? {},
            batch_key: intent_id,
          },
          { type: "intent_state", intent_id, to: "pending" },
        ];
      }
      // The handoff's dispatch_failed (m1-t12) recorded no intent — the prep failed before one existed, so
      // there is nothing to re-arm. The owner's 改后重试（再批）is a re-PLAN: an approval_result trigger
      // (§4.5's top priority) puts the request back in front of the coordinator, whose next attempt walks
      // the whole gate table again — 再批 means the dispatch approval may well re-open on its own
      // conditions. Only a plannable request can re-plan; any other missing-intent retry stays the honest
      // stale it was (never a guess).
      if (a.kind === "dispatch_failed" && (r.state === "received" || r.state === "clarifying")) {
        return [
          ...decided,
          { type: "approval_executed", approval_id, result: "accepted", detail: { note: "the owner chose retry; the request is re-planned" } },
          {
            type: "trigger_fired",
            trigger_id: `retry:${approval_id}`,
            request_id: r.request_id,
            kind: "approval_result",
            note: `the owner retried the dispatch after ${approval_id}`,
            at: now(),
          },
        ];
      }
      return null; // the caller refuses as unsupported; the approval stays open with its clock
    }

    return null; // unsupported (quota/cancel_task arrive with their own paths): never guessed at
  }

  function LatestIntentOfKind_(p, request_id, kind) {
    let out = null;
    for (const it of Object.values(p.intents ?? {})) {
      if (it.request_id === request_id && it.kind === kind) out = it;
    }
    return out;
  }

  // ---- the decision entry point (steps 1–3) -----------------------------------------------------------------

  // The world a verify verdict was produced in, captured as SCALARS: the projection is a mutable object graph,
// so holding a reference would watch the world move under the verdict. The approval's status + binding and the
// request's anchor are the facts that make the verdict about THIS world; a moved one means the verdict judged
// something else — the caller is told `busy` and retries against the fresh projection (nothing is recorded),
// never an old answer applied to a new world.
  function BindWorldOf_(a, r) {
    return {
      status: a?.status ?? null,
      binding: JSON.stringify(a?.binding ?? null),
      state: r?.state ?? null,
      last_state_at: r?.last_state_at ?? null,
    };
  }

  function SameBindWorld_(w0, a, r) {
    const w = BindWorldOf_(a, r);
    return w.status === w0.status && w.binding === w0.binding && w.state === w0.state && w.last_state_at === w0.last_state_at;
  }

  /**
   * A human's answer to an approval. Returns {outcome} where outcome is decided | stale | missing | busy |
   * already-<status> | bad-choice | bad-params | unsupported — the API (m1-t13) maps these onto its
   * answers; nothing here throws for a wrong input. A stale verdict (the world verified changed after the
   * answer) records approval_stale and a notice in the same batch: the owner must hear why their answer did
   * not run (§4.8 变了就通知人) — and since it leaves the open set, the timeout keeps the clock (§4.4).
   * An unsupported verdict records the ANSWER as durable evidence with a verbatim notice (a crash cannot
   * erase that the owner answered), but leaves the approval open: a supported choice the service cannot
   * execute yet is never retold as "changed" and never loses its pending weight or wall clock.
   */
  async function Decide(approval_id, { choice, params = null, by }) {
    if (typeof choice !== "string" || choice === "") return { outcome: "bad-choice" };
    const snap = projection.Get();
    const a0 = snap.approvals[approval_id];
    if (a0 == null) return { outcome: "missing" };
    if (a0.request_id == null) return { outcome: "no-request" }; // confirm_memory answers elsewhere (§4.10)
    const r0 = snap.requests[a0.request_id] ?? null;
    if (r0 == null) return { outcome: "missing" };
    // Cheap fail-fast on the snapshot — never spend a seam read on an answer that cannot run. All of it is
    // re-checked under the lock; only the checks need no I/O.
    if (a0.status !== "open" && a0.status !== "stale") return { outcome: `already-${a0.status}` };
    if (!a0.options.some((o) => o.choice === choice)) return { outcome: "bad-choice", offered: a0.options.map((o) => o.choice) };
    const params_bad0 = CheckParams_(a0, { choice, params });
    if (params_bad0 != null) return { outcome: "bad-params", ...params_bad0 };

    // Step 2 OUTSIDE the request lock (§4.13): the seam reads are hard-timed, but they are still I/O. Both
    // sides are structural copies — the projection mutates in place, and the verdict must judge the world it
    // was captured from, not whatever the fold does to the live objects while the read is parked.
    const a_then = structuredClone(a0);
    const r_then = structuredClone(r0);
    const w0 = BindWorldOf_(a_then, r_then);
    const verify = await VerifyBinding_(a_then, r_then);

    const out = await locks.TryWithRequest(a0.request_id, async () => {
      const p = projection.Get();
      const a = p.approvals[approval_id];
      const r = a?.request_id != null ? p.requests[a.request_id] : null;
      if (a == null || r == null) return { outcome: "missing" };
      if (a.status !== "open" && a.status !== "stale") return { outcome: `already-${a.status}` };
      if (!a.options.some((o) => o.choice === choice)) return { outcome: "bad-choice", offered: a.options.map((o) => o.choice) };
      const params_bad = CheckParams_(a, { choice, params });
      if (params_bad != null) return { outcome: "bad-params", ...params_bad };
      // The verdict judged the snapshot; acting on it under a moved world would apply an old answer to a
      // new one. Refuse (busy, nothing recorded) and let the caller answer again.
      if (!SameBindWorld_(w0, a, r)) return { outcome: "busy" };

      if (verify.changed) {
        Commit_(`approval:${approval_id}:stale`, [
          { type: "approval_stale", approval_id, reason: verify.reason },
          ...notice_({ request_id: r.request_id, dedupe_key: `approval-stale:${approval_id}`, body: { act: "approval_stale", approval_id, reason: verify.reason, request_id: r.request_id } }),
        ]);
        return { outcome: "stale", reason: verify.reason };
      }

      const events = ExecuteChoice_(p, r, a, { choice, params, by });
      if (events == null) {
        // No executor for this (kind, choice) — an honest refusal, NOT a stale verdict: the choice stays
        // supported (§4.12 tape) and the approval stays OPEN, so its pending weight keeps holding the
        // request — reminds and the timeout (§4.4 取值 4) resolve it. Marking it stale here would lie
        // ("changed" — the answer never ran at all) and would empty the open set behind the
        // still-unsettled request (m1-t11's own guard: never guessed at). The ANSWER itself is still
        // durable: it lands on the log with a verbatim notice — a crash between the answer and the
        // settle cannot erase that the owner answered, and the owner hears why it did not run (§4.8).
        const reason = choice === "retry"
          ? `nothing to re-arm: the request has no ${RETRY_KINDS[a.kind] ?? "matching"} intent to retry`
          : `the ${choice} choice is not executable for a ${a.kind} approval yet`;
        Commit_(`approval:${approval_id}:answer:${choice}`, [
          { type: "approval_answer_unsupported", approval_id, choice, reason, at: now() },
          ...notice_({ request_id: r.request_id, dedupe_key: `approval-answer-unsupported:${approval_id}:${choice}`, body: { act: "approval_answer_unsupported", approval_id, choice, reason, request_id: r.request_id } }),
        ]);
        return { outcome: "unsupported", reason };
      }
      Commit_(`approval:${approval_id}:decide`, events);
      return { outcome: "decided", choice };
    });
    return out ?? { outcome: "busy" };
  }

  // ---- the project-lesson answer (confirm_memory, §4.10) --------------------------------------------------

  /**
   * The owner's answer to a confirm_memory approval. Requestless (取值 5: entry and version, never a
   * request) — no request lock, no binding re-verify: the entry's own standing in the projection IS the
   * re-verify (a rollback/delete/expiry makes confirm unconfirmable → stale). Synchronous like every
   * memory write: the projection read and the batch land in one turn, nothing awaits. Returns the same
   * outcome map the route already speaks: decided | missing | bad-choice | already-<status> | stale.
   */
  function DecideMemory(approval_id, { choice, by }) {
    if (typeof choice !== "string" || choice === "") return { outcome: "bad-choice" };
    const p = projection.Get();
    const a = p.approvals[approval_id];
    if (a == null || a.request_id != null || a.kind !== "confirm_memory") return { outcome: "missing" };
    if (a.status !== "open" && a.status !== "stale") return { outcome: `already-${a.status}` };
    if (!a.options.some((o) => o.choice === choice)) return { outcome: "bad-choice", offered: a.options.map((o) => o.choice) };
    const entry = a.binding?.entry_id != null ? p.memory.entries[a.binding.entry_id] ?? null : null;
    if (choice === "confirm" && (entry == null || entry.deleted === true || entry.rejected === true || entry.expire === true || entry.confirmed === true)) {
      const reason = entry == null ? "the candidate entry is gone" : "the candidate entry is no longer confirmable";
      Commit_(`approval:${approval_id}:stale`, [{ type: "approval_stale", approval_id, reason }]);
      return { outcome: "stale", reason };
    }
    const events = LessonDecisionEvents({ approval: a, entry, choice, by, at: now() });
    Commit_(`approval:${approval_id}:decide-memory`, events);
    return { outcome: "decided", choice };
  }

  // ---- step 5: the reboot reconciliation --------------------------------------------------------------------

  /**
   * What a crash left behind, settled from form one's own records (§4.8 step 5). A decided approval with
   * no executing marker starts over at the re-verify; an executing approval whose intent is no longer in
   * flight settles by content — matched in form one → 补记 executed; absent → the intent re-arms (the same
   * number, the same body; form one dedupes by batch key); mismatched or doubled → stale, and the
   * request-level foreign detection (m1-t10) flags the transition on the next sweep. An executing
   * approval whose intent is still pending or mid-flight is the executor's own business — untouched.
   * Idempotent: every branch ends in a state this pass skips.
   */
  async function ReconcileApprovals() {
    const results = [];
    for (const a0 of Object.values(projection.Get().approvals)) {
      if (a0.request_id == null) continue;
      if (a0.status !== "decided" && a0.status !== "executing") continue;
      // Read form one outside the lock (§4.13), settle under it.
      let events = null;
      let verify = null;
      const snap = projection.Get();
      const r0 = snap.requests[a0.request_id] ?? null;
      const task_id = a0.binding?.task_id ?? r0?.delivery?.task_id ?? null;
      if (a0.status === "executing" && task_id != null) {
        try {
          events = await form_one.Events(task_id);
        } catch {
          events = null;
        }
      }
      // The decided branch's re-verify also runs outside the lock (§4.13), on structural copies of the world it
      // judges; the settle below refuses a verdict whose world moved while it ran (SameBindWorld_).
      let w0 = null;
      if (a0.status === "decided" && r0 != null) {
        const a_then = structuredClone(a0);
        const r_then = structuredClone(r0);
        w0 = BindWorldOf_(a_then, r_then);
        verify = await VerifyBinding_(a_then, r_then);
      }
      const out = await locks.TryWithRequest(a0.request_id, async () => {
        const p = projection.Get();
        const a = p.approvals[a0.approval_id];
        const r = a?.request_id != null ? p.requests[a.request_id] : null;
        if (a == null || r == null) return "gone";

        if (a.status === "decided") {
          // From step 2 again: the binding may have moved while the decision sat unrecorded — both while
          // the verify ran and since that snapshot. A moved world is not settled from a stale verdict.

          if (verify == null || w0 == null || !SameBindWorld_(w0, a, r)) return "moved";
          if (verify.changed) {
            Commit_(`approval:${a.approval_id}:boot-stale`, [
              { type: "approval_stale", approval_id: a.approval_id, reason: verify.reason },
              ...notice_({ request_id: r.request_id, dedupe_key: `approval-stale:${a.approval_id}`, body: { act: "approval_stale", approval_id: a.approval_id, reason: verify.reason, request_id: r.request_id } }),
            ]);
            return "stale";
          }
          const events2 = ExecuteChoice_(p, r, a, a.decision ?? {}, { record_decision: false });
          if (events2 == null) return "unsupported";
          Commit_(`approval:${a.approval_id}:boot-decide`, events2);
          return "re-decided";
        }

        // executing: whose intent is it, and is it still in flight?
        const it = p.intents[`exec:${a.approval_id}`];
        if (it == null || it.state === "pending" || it.state === "executing") return "in-flight";
        const trace = events != null && a.request_number != null ? TraceRequest(events, a.request_number, a.request_body ?? {}) : null;
        if (trace?.matched === true) {
          // Form one recorded exactly our request: the ruling was taken, the ack was lost — 补记.
          Commit_(`approval:${a.approval_id}:boot-executed`, [
            { type: "approval_executed", approval_id: a.approval_id, result: "accepted", detail: { note: "already recorded in form one (reboot reconcile)" } },
            { type: "intent_state", intent_id: `exec:${a.approval_id}`, to: "done", reason: "approval accepted (补记)" },
          ]);
          return "补记";
        }
        if (trace != null && trace.found && !trace.matched) {
          // The number landed with someone else's content — foreign; the request-level detection rides the
          // next sweep. Nothing is re-sent under a number that is no longer ours alone.
          Commit_(`approval:${a.approval_id}:boot-stale`, [
            { type: "approval_stale", approval_id: a.approval_id, reason: "the request number's record in form one does not match what was sent" },
          ]);
          return "stale";
        }
        // Absent (or unreadable): re-arm — the same number, the same body; form one dedupes by batch key.
        Commit_(`approval:${a.approval_id}:boot-rearm`, [
          ...(it == null
            ? [{
              type: "intent_recorded",
              intent_id: `exec:${a.approval_id}`,
              kind: "exec_approval",
              request_id: r.request_id,
              params: { approval_id: a.approval_id, task_id },
              batch_key: `exec:${a.approval_id}`,
            }]
            : []),
          { type: "intent_state", intent_id: `exec:${a.approval_id}`, to: "pending", reason: "re-armed: form one has no record of this request" },
        ]);
        return "re-armed";
      });
      results.push({ approval_id: a0.approval_id, outcome: out ?? "locked" });
    }
    return results;
  }

  return { Decide, DecideMemory, ReconcileApprovals };
}
