// web/server/services/standby-reconcile.mjs
//
// The board's reconciliation with form one (spec §4.4, plan m1-t10). For every request the sweep hands over
// with a live task, read form one's status summary and event log (read-only, outside the request lock),
// check the task's changes against the requests this service sent, map the observation onto the request by
// the §4.4 table, and record the effects — one atomic batch keyed by the form-one position, so a skipped
// scan is caught by the next (断线重连铁律: 错过一条事件不会永久卡住). Also scans form one for tasks under
// this agent's key prefix that no request of this service knows, and cancels them as orphans (§4.13).
//
// 确定性代码,不调模型: file reads, pure mapping, appends. The only writes to form one are the orphan cancels
// — requestless, so no request lock is ever held around them.

import {
  MapFormOneObservation,
  CheckForeignChange,
  ApprovalOptions,
  RULING_REQUEST_EFFECT,
} from "./standby-machine.mjs";
import { CANCEL_REASON, CancelRoundEvents, DeliverRoundEvents, NoticeEvents } from "./standby-intents.mjs";
import { EnrichEscalationOptions, PriorResult, EscalationStage } from "./standby-approvals.mjs";
import { NewApprovalId, NewFormOneRequestNumber, NewNoticeId, ParseDispatchKey } from "./standby-paths.mjs";
import { NextFormOneRequestSeq } from "./standby-state.mjs";
import { TERMINAL_REQUEST_STATES } from "./standby-events.mjs";
import { WriteBlob } from "./standby-blobs.mjs";

// The request states whose tasks the sweep reconciles (§4.4) — re-derived under the lock, never trusted
// from the outside list.
const LIVE = new Set(["dispatching", "dispatched", "delivering", "cancelling"]);
const TERMINAL = (s) => TERMINAL_REQUEST_STATES.has(s);
// A form-one task that ended, whatever its request does next.
const TASK_ENDED = new Set(["done", "done_with_deferrals", "cancelled"]);
const TASK_TERMINAL = (s) => TASK_ENDED.has(s);
// A request belongs in the reconcile set when its task needs the board's eyes — a live request always
// (§4.4), and a TERMINAL request whose task may still be running: the terminal-landing paths (the failure
// approvals' timeout, give_up) and the race window (任务恰好在需求结束之后才建成的) both stop the task with a
// cancel round of their own, but the §4.4 fallback (重发取消，同一个请求编号) is what owns the ones a crash or
// a refused submit can strand. The task ending — task_finished_reconciled — is what heals the request out of
// the set; a round on record (r.cancel != null) still reconciles so its landing gets recorded.
// Exported because the sweep builds its handoff list from the SAME predicate — the list builder and the
// in-lock guards are one source of truth, never two sets that drift (the failure this closes was exactly
// that drift: guards that excluded what §4.4 needed to reach).
export const AdmittedToReconcile = (r) =>
  r != null && (LIVE.has(r.state) || (TERMINAL(r.state) && r.current_task != null));
const Admitted_ = AdmittedToReconcile;
// A marker event's round discriminator: the standby log's own position, which every append (a clear, a
// decision, anything) advances — so a seen→cleared→seen cycle never reuses a batch key, while a crash
// between observing and appending replays the same key and lands nothing twice.
const Round_ = (p) => `${p.last_position.segment}:${p.last_position.seq}`;

/**
 * `form_one` is the in-process seam over the real service (wired in m1-t15):
 *   Status(task_id) → summary ({status, escalation, driver_failing?…}) | null      — read
 *   Events(task_id) → envelope events ([{seq, batch, ts, …}]) | null/throws        — read
 *   Ledger(task_id) → the parsed review ledger ({events, …}) | null/throws         — read (m1-t11)
 *   FindByKey(client_key) → {task_id, status} | null                              — read
 *   TasksByKeyPrefix(prefix) → [{task_id, client_key, status}]                    — read
 *   Submit(task_id, req) → answer                                                 — write, orphans only
 * `delivery_pref(p, r)` answers the request's delivery preference (§4.4 取值 3) — the repo's own
 * `delivery.mode` when `repo_cfg_of` is wired (the loader passes the agent's config), falling back to the
 * mr path: a repo delisted between dispatch and done still goes to delivering with an empty pinned
 * address, and the executor hands the owner the deliver-failed approval (§4.7) — the result is never
 * silently dropped. An explicit `delivery_pref` (the unit tests) overrides the whole lookup.
 */
export function CreateReconciler({
  locks,
  log,
  projection,
  form_one,
  paths,
  now = () => new Date().toISOString(),
  new_approval_id = null,
  new_notice_id = null,
  delivery_pref = null,
  repo_cfg_of = null,
}) {
  const mint_approval = new_approval_id ?? (() => NewApprovalId(new Date(now())));
  const mint_notice = new_notice_id ?? (() => NewNoticeId(new Date(now())));
  const pref_of = delivery_pref ?? ((p, r) => (repo_cfg_of != null ? (repo_cfg_of(RepoOf_(r))?.delivery?.mode ?? "mr") : "mr"));

  // Append + apply, same contract as the sweep's and the executor's: what was written is what the projection
  // folds; a replayed batch key appends nothing and applies nothing.
  function Commit_(batch, events) {
    const r = log.Append(batch, events);
    if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
    return r;
  }

  // The request bodies this service sent form one for ONE request: the cancel round's (a deterministic body
  // per direction — the same pair the intent re-sends) and every approval execution's saved body (m1-t11).
  // Without the id: the number is the map's key, and the foreign-change check compares item-by-item.
  function SentFor_(p, r) {
    const sent = {};
    if (r.cancel != null) {
      sent[r.cancel.request_number] = { type: "cancel", by: "coordinator", reason: CANCEL_REASON[r.cancel.direction] ?? "the request is being cancelled" };
    }
    for (const a of Object.values(p.approvals)) {
      if (a.request_id === r.request_id && a.request_number != null) sent[a.request_number] = a.request_body ?? {};
    }
    return sent;
  }

  // Every escalation this request's task already carries an approval for — open or settled (§4.4 已知的),
  // compared as the identity triple 来源 + 原因 + at, never the summary's riding detail. Every escalation a
  // task waits on was stamped by its own event, and every re-escalation stamps a NEW at (§3), so the same
  // identity never comes back — a settled approval's escalation cannot be the one a later pass maps, and no
  // status filter is needed (or possible) here.
  function KnownEscalations_(p, r) {
    const out = [];
    for (const a of Object.values(p.approvals)) {
      if (a.request_id === r.request_id && a.kind === "escalation" && a.binding?.source != null) {
        out.push({ source: a.binding.source, reason: a.binding.reason, at: a.binding.at });
      }
    }
    return out;
  }

  // Whose cancel covers this task, and where the request goes when it lands (§4.4): a round of ours (the
  // direction the intent recorded), else a ruling this service sent through an approval execution — a
  // gate-level cancel sent that way must not read as a foreign change. The last one sent wins.
  function CancelDirection_(p, r) {
    if (r.cancel != null) return r.cancel.direction;
    let from_ruling = null;
    for (const a of Object.values(p.approvals)) {
      if (a.request_id !== r.request_id || a.request_number == null) continue;
      const effect = a.request_body?.type === "ruling" ? (RULING_REQUEST_EFFECT[a.request_body.action] ?? "none") : "none";
      if (effect === "end") from_ruling = "cancelled";
      if (effect === "redispatch") from_ruling = "redispatch";
    }
    return from_ruling;
  }

  // The cancel round's events — the shared builder (standby-intents): the intent carries the retrying, the
  // record carries the (number, direction) the executor re-sends verbatim. The sweep's timeout path and an
  // approval's end/revise choice (m1-t11) build the very same three events from there.
  const CancelRoundEvents_ = (p, r, task_id, direction, key) => CancelRoundEvents({ p, r, task_id, direction, key, paths });

  // The task this request's reconciliation observes, from the projection alone (the async key lookup runs
  // outside): the current task's own id, the cancel record's, else — a request delivering on a task the fold
  // already moved to its history — the last history task's.
  const TaskOf_ = (r) => r.current_task?.task_id ?? r.cancel?.task_id
    ?? ((r.current_task == null && r.cancel == null && r.task_history.length > 0)
      ? (r.task_history[r.task_history.length - 1].task_id ?? null)
      : null);

  // Per-task keying (review P0#5): a round blocks a fresh one only when it covers THIS task — an
  // unadopted round (task_id null) belongs to the pending dispatch, which IS this task's world, and a
  // round for a task the request moved past never vetoes the next task's round. The settled-but-unlanded
  // exception (MAJOR-4): a round whose intent finished with form one REFUSING the cancel (rejected /
  // refused — the task still runs, the round never landed) must not veto the fresh round — stopping that
  // very task is exactly what the fresh round is re-sent for, and a bare `r.cancel != null` would fence
  // it out forever. The intent's answer is fact (intent_state.answer), never a reason string.
  const CANCEL_UNLANDED_ANSWERS = new Set(["rejected", "refused"]);
  const CancelBlocksTask_ = (p, r, task_id) => {
    if (r.cancel == null) return false;
    if (r.cancel.task_id != null && r.cancel.task_id !== task_id) return false;
    const it = p.intents?.[r.cancel.intent_id];
    if (it != null && it.state === "done" && CANCEL_UNLANDED_ANSWERS.has(it.answer)) return false;
    return true;
  };

  // The task facts a deliver round needs, from the same places TaskOf_ looks: the current task, else the
  // history entry a delivering request already filed. Both keep the dispatch's repo and base sha.
  const TaskFacts_ = (r) => r.current_task ?? (r.task_history.length > 0 ? r.task_history[r.task_history.length - 1] : null);
  const RepoOf_ = (r) => TaskFacts_(r)?.repo ?? null;

  // The commit the gate judged (§4.7): form one's own last commit_recorded, the same head its delivery
  // pins a branch at. Without events to read (an unreadable log), the dispatch's base sha is the only
  // candidate — form one's own push will refuse what does not match, and the fallback approval follows.
  const JudgedCommit_ = (events, r) => {
    for (let i = (events?.length ?? 0) - 1; i >= 0; i--) {
      if (events[i].type === "commit_recorded") return events[i].sha;
    }
    return TaskFacts_(r)?.base_sha ?? null;
  };

  // ---- one request ---------------------------------------------------------------------------------------------

  async function ReconcileRequest_(request_id) {
    // Observe outside the lock (§4.13: a request lock holds reads and appends, nothing outside); record under
    // it, re-derived from the fresh projection — the same discipline as the sweep's handlers.
    const p0 = projection.Get();
    const r0 = p0.requests[request_id];
    if (!Admitted_(r0)) return "gone";
    let task_id = TaskOf_(r0);
    if (task_id == null && r0.current_task?.client_key != null) {
      try {
        task_id = (await form_one.FindByKey(r0.current_task.client_key))?.task_id ?? null;
      } catch {
        task_id = null; // a lookup that fails reads as "not found this round"; the next sweep tries again
      }
    }
    if (task_id == null) {
      // Nothing to observe: the dispatch (or the cancel) is still working — its own retries own this case.
      return locks.TryWithRequest(request_id, async () => {
        const r = projection.Get().requests[request_id];
        if (!Admitted_(r) || TaskOf_(r) != null) return "superseded";
        Commit_(`reconcile:${request_id}:no-task`, [{ type: "reconciled", request_id, form_one_status: "not_created", at: now(), note: "no task yet" }]);
        return "no task";
      }) ?? "locked";
    }
    let summary = null;
    try {
      summary = await form_one.Status(task_id);
    } catch {
      summary = null;
    }
    let events = null;
    try {
      events = await form_one.Events(task_id);
    } catch {
      events = null;
    }
    // The escalation approval's server-generated parameters (m1-t11 §4.8): the defer/reject findings come
    // from the task's own ledger — read outside the lock like every other form-one read. A gate escalation
    // is the only kind that needs it.
    let gate_ledger = null;
    if (summary?.status === "waiting_human" && summary?.escalation?.source === "gate") {
      try {
        gate_ledger = typeof form_one.Ledger === "function" ? form_one.Ledger(task_id) : null;
      } catch {
        gate_ledger = null; // an unreadable ledger is an empty findings offer, never a broken approval
      }
    }
    // The task's handoff report (§4.7), read outside the lock like every other form-one read — the
    // task-end digest (§4.9) carries it by hash; an unreadable report stays an unreadable report, the
    // digest goes out without it.
    let report_text = null;
    if (typeof form_one.Report === "function") {
      try {
        const rep = form_one.Report(task_id);
        if (typeof rep === "string" && rep.trim() !== "") report_text = rep;
      } catch {
        report_text = null;
      }
    }

    const out = await locks.TryWithRequest(request_id, async () => {
      const p = projection.Get();
      const r = p.requests[request_id];
      if (!Admitted_(r)) return "gone";
      // The observation is of one task; a dispatch that moved the request to another task in between makes
      // it stale — the next sweep observes the new one. A task resolved by key cannot be re-checked here
      // (the lookup is async, outside the lock): a swap changes the key, and the next observation converges.
      const direct = TaskOf_(r);
      if (direct != null && direct !== task_id) return "superseded";
      const at = now();
      // A summary that will not read is an observation of its own (§4.4 状态读不出); an escalation rides as
      // the identity triple only — its detail never enters the known-check.
      const observation = summary == null
        ? { status: "unreadable", reason: "form one returned no status for this task" }
        : {
          status: summary.status,
          stale: summary.stale === true,
          ...(summary.escalation != null ? { escalation: { source: summary.escalation.source, reason: summary.escalation.reason, at: summary.escalation.at } } : {}),
        };
      const foreign = events != null ? CheckForeignChange({ events, sent: SentFor_(p, r) }) : null;
      const m = MapFormOneObservation({
        request_id,
        request_state: r.state,
        task_id,
        form_one: observation,
        delivery_pref: pref_of(p, r),
        cancel_direction: CancelDirection_(p, r),
        known_escalations: KnownEscalations_(p, r),
        open_approvals: r.approvals_open.map((id) => p.approvals[id]).filter(Boolean),
        foreign,
      });

      // One batch for the whole mapping, keyed by the form-one position: a skipped scan lands the newest
      // observation on the next, and a replayed key means form one has not moved — nothing to record. The
      // form-one log is one segment in the standby's coordinates (its envelope seqs are 1-based and gapless).
      const position = events != null && events.length > 0 ? { segment: 1, seq: events[events.length - 1].seq ?? 1 } : null;
      const effects = [];
      // A mapped state the request already carries records nothing: the fold refuses a request_state that
      // goes nowhere (a no-op), and a second record would say what the first already did.
      const Move_ = (to, reason) => {
        if (to != null && to !== r.state) effects.push({ type: "request_state", request_id, to, reason, from: r.state });
      };
      // Terminal requests never move — not even for a foreign change (§4.4: 已结束的需求不因任务状态改回去).
      // They take the else branch, where the mapping's own terminal branch (branch 1) owns them: the cancel
      // fallback if the task is alive, nothing otherwise. Letting one in here would Move_("held") onto a
      // terminal request, which the fold refuses — after the append lands.
      if (foreign?.foreign && !TERMINAL(r.state)) {
        // Freeze the request, hand the owner the evidence, and stop the task through the same cancel
        // machinery every other stop uses — the intent retries on its own backoff, outside every lock. A
        // request already held on this evidence records neither the move nor a second approval: the
        // detection rides with them (one atomic batch), so a quiet round records only the marker.
        Move_("held", "foreign change");
        const newly_foreign = m.request_state != null || m.open_approval != null;
        if (m.open_approval != null) {
          effects.push({ type: "approval_opened", approval_id: mint_approval(), kind: "foreign_change", request_id, binding: m.open_approval.binding, options: ApprovalOptions("foreign_change").map((c) => ({ choice: c })) });
        }
        if (newly_foreign) {
          effects.push({ type: "foreign_change_detected", request_id, task_id, evidence: { findings: foreign.findings } });
        }
        if (!CancelBlocksTask_(p, r, task_id)) effects.push(...CancelRoundEvents_(p, r, task_id, "held", `reconcile:${task_id}`));
      } else {
        Move_(m.request_state, m.note);
        if (m.open_approval != null) {
          // An escalation approval is born with everything the human needs to rule (§4.8): the server-built
          // option parameters (findings from the ledger, the grant suggestion from the budget profile), and
          // — when this escalation follows a ruling of ours — the prior result and its ignored ids (step 6).
          // The binding's identity stays the {task_id, source, reason, at} the known-check compares.
          const is_escalation = m.open_approval.kind === "escalation";
          const prior = is_escalation ? PriorResult(events, m.open_approval.binding?.at) : null;
          const base_options = m.options ?? ApprovalOptions(m.open_approval.kind, { escalation: observation.escalation ?? null });
          const options = is_escalation
            ? EnrichEscalationOptions(base_options, { ledger: gate_ledger, stage: EscalationStage(events), usage: summary?.usage ?? null })
            : base_options.map((c) => ({ choice: c }));
          effects.push({
            type: "approval_opened",
            approval_id: mint_approval(),
            kind: m.open_approval.kind,
            request_id,
            binding: prior != null ? { ...m.open_approval.binding, prior } : m.open_approval.binding,
            options,
          });
        }
        for (const id of m.supersede ?? []) effects.push({ type: "approval_voided", approval_id: id, reason: "superseded by a newer escalation on this task" });
        // A mapping that says the task must stop, with no round of ours that already says so (§4.4: 已结束
        // 需求 + 活任务 keeps its terminal state, the round stops the task on its own).
        if (m.resend_cancel && !CancelBlocksTask_(p, r, task_id)) {
          effects.push(...CancelRoundEvents_(p, r, task_id, r.state === "held" ? "held" : "cancelled", `reconcile:${task_id}`));
        }
        // The deliver round (§4.7): a done task on the mr path gets its intent here, in the same atomic
        // batch as the delivering move — the round is what the crash recovery replays, so recording it with
        // the move is what keeps a crash between them from stranding a delivering request with no intent
        // (the very gap this closes: before it, only the 1-hour fallback ever reached the owner). The
        // `r.delivery == null` guard keeps a later observation at a moved form-one position from recording
        // a second round; without a judged commit to pin, the request rides the delivering fallback.
        if (m.request_state === "delivering" && r.delivery == null) {
          const commit_sha = JudgedCommit_(events, r);
          if (commit_sha != null) {
            const repo = RepoOf_(r);
            effects.push(...DeliverRoundEvents({ p, r, task_id, commit_sha, repo, repo_cfg: repo_cfg_of != null ? repo_cfg_of(repo) : null, key: `reconcile:${task_id}`, paths }));
          }
        }
      }
// The finish folds against identity (review P0): only the CURRENT task's finish files it (and
      // retires its round), or the still-on-record round's task's (a redispatch moved the current world
      // on; the old task's trace is its round) — any other task is a stale observation, nothing to
      // record. The old unconditional shape filed WHATEVER current_task held, so the old task's late
      // terminal observation could null the fresh dispatch record mid-flight and poison the following
      // task_dispatched fold.
      if (TASK_TERMINAL(observation.status) && (r.current_task?.task_id === task_id || r.cancel?.task_id === task_id)) {
        // The task-end digest (§4.9): the handoff report rides as a blob hash — minted in the SAME
        // atomic batch as the fold's filing, deduped per task. `task_finished_reconciled` moving the task
        // to history is the once-marker: the next observation has no current task to finish.
        const report_hash = report_text != null ? WriteBlob(paths, report_text) : null;
        effects.push({
          type: "task_finished_reconciled",
          request_id,
          task_id,
          form_one_status: observation.status,
          ...(report_hash != null ? { report_hash } : {}),
        });
        effects.push(...NoticeEvents({
          new_notice_id: mint_notice,
          paths,
          now,
          request_id,
          kind: "task_finished",
          urgency: "digest",
          dedupe_key: `task-end:${task_id}`,
          body: {
            act: "task_finished",
            request_id,
            task_id,
            status: observation.status,
            ...(report_hash != null ? { report_hash } : {}),
          },
        }));
      }
      effects.push({
        type: "reconciled",
        request_id,
        task_id,
        stale: observation.stale === true,
        form_one_status: observation.status,
        at,
        ...(position != null ? { form_one_position: position } : {}),
        note: m.note,
      });
      Commit_(`reconcile:${request_id}:${task_id}:${position != null ? `${position.segment}:${position.seq}` : "no-log"}`, effects);

      // 任务健康 (§4.5): the driver failing is in-memory in form one — first sight recorded, cleared only on
      // seen progress. Its own batch, keyed by the standby round: the log can move while form one's does not.
      const failing = summary?.driver_failing != null;
      const known_fail = p.driver_failing?.[task_id] != null;
      if (failing !== known_fail) {
        Commit_(`driver_failing:${task_id}:${failing ? "seen" : "cleared"}@${Round_(p)}`, [
          failing
            ? { type: "driver_failing_seen", task_id, at, first: true }
            : { type: "driver_failing_cleared", task_id, at },
        ]);
      }
      return m.note;
    });
    return out ?? "locked";
  }

  // ---- the orphan scan (§4.13) ---------------------------------------------------------------------------------

  // A task under this agent's key prefix that no request of this service knows — built and never adopted,
  // or its request ended first. Cancelled, and marked so the scan never touches it again. Only a LANDED
  // cancellation (an orphan row with its client_key and a settled reason) takes it out: the client_key-less
  // rows are the reservations a crashed round left behind, and a task whose cancel never landed must be
  // cancelled again (a pre-upgrade row recorded for a REFUSED cancel carries its client_key — its reason
  // says so, and it is re-admitted, review finding).
  // A stranding row (its cancel never settles) is re-offered at most once per window, never every sweep
  // tick for the rest of time: the reservation carries the attempt marker in the due-handled ledger.
  const ORPHAN_RETRY_MS = 10 * 60_000;
  const LandedReason_ = (reason) => typeof reason === "string"
    && (reason.startsWith("cancel accepted") || reason.startsWith("task never created") || reason.startsWith("task already ended"));

  let orphan_scan_running = false; // single-flight across the sweep's own abandonment (below)

  async function ScanOrphans_() {
    if (typeof form_one.TasksByKeyPrefix !== "function") return "no prefix scan";
    // Single-flight (review finding): the sweep can HARD-TIME its hook away while this LOCK-LESS scan
    // still runs unwedged — a second concurrent scan would re-read a stale projection snapshot and mint
    // a SECOND reservation number for the same row, double-queuing the task's inbox. The flag drops only
    // when THIS body returns; a wedged tick's scan still holds it, and the next tick returns "busy"
    // instead of piling a second scan on.
    if (orphan_scan_running) return "scan busy";
    orphan_scan_running = true;
    try {
      return await ScanOrphansBody_();
    } finally {
      orphan_scan_running = false;
    }
  }

  async function ScanOrphansBody_() {
    const p = projection.Get();
    // Known by task id (adopted, cancelling, or in history) AND by dispatch key: a request still dispatching
    // knows its task by the key it is adopting under — the id lands only with task_dispatched (m1-t6), and a
    // task built-but-not-yet-adopted is exactly the dispatch's own business, never an orphan.
    const known = new Set();
    const known_keys = new Set();
    for (const r of Object.values(p.requests)) {
      if (r.current_task?.task_id != null) known.add(r.current_task.task_id);
      if (r.current_task?.client_key != null) known_keys.add(r.current_task.client_key);
      if (r.cancel?.task_id != null) known.add(r.cancel.task_id);
      for (const t of r.task_history) if (t.task_id != null) known.add(t.task_id);
    }
    const landed = new Set();
    for (const o of p.orphans ?? []) if (o.client_key != null && LandedReason_(o.reason)) landed.add(o.task_id);
    const prefix = `sb-${paths.agent}-`;
    let cancelled = 0;
    let stranded = 0;
    for (const row of form_one.TasksByKeyPrefix(prefix)) {
      if (known.has(row.task_id) || known_keys.has(row.client_key) || landed.has(row.task_id)) continue;
      const parsed = ParseDispatchKey(row.client_key);
      if (parsed == null || parsed.agent !== paths.agent) continue; // another agent's prefix boundary
      // The number is RESERVED on the log BEFORE the submit (mint → commit is one synchronous block, the
      // same discipline as every other producer): the submit below awaits outside any lock, and a number
      // minted only in memory could be minted AGAIN by a concurrent Decide/ruling in that window — the
      // reservation event is what NextFormOneRequestSeq reads, so the window cannot re-issue. A round that
      // crashed after its reserve leaves the row (client_key null): the SAME reserved number is re-sent, so
      // no row piles up and the task's inbox never double-queues the same request.
      const existing = (p.orphans ?? []).find((o) => o.task_id === row.task_id && o.client_key == null);
      const number = existing?.request_number ?? NewFormOneRequestNumber(paths.agent, NextFormOneRequestSeq(projection.Get()));
      // The attempt throttle: a stranding row re-offers once per window, and the summary says so — an
      // operator sees the strand instead of a silent "none" (review finding: unbounded re-submits).
      const last_try = p.due_handled?.[`orphan:${row.task_id}`] ?? null;
      if (existing != null && last_try != null && Date.parse(now()) - Date.parse(last_try) < ORPHAN_RETRY_MS) {
        stranded += 1;
        continue;
      }
      if (existing == null) {
        Commit_(`orphan:${row.task_id}:reserve`, [
          { type: "orphan_reserved", task_id: row.task_id, request_number: number, at: now() },
          { type: "due_handled", object: "orphan", item: row.task_id, at: now() },
        ]);
      } else {
        // The attempt marker BEFORE the submit: a crash between the two waits one window, never re-sends
        // without bound. The batch key is the marker it replaces — retries with the same anchor replay
        // into a no-op, a fresh anchor gets a fresh key.
        Commit_(`orphan:${row.task_id}:retry@${last_try ?? "first"}`, [
          { type: "due_handled", object: "orphan", item: row.task_id, at: now() },
        ]);
      }
      let answer;
      try {
        answer = await form_one.Submit(row.task_id, { id: number, type: "cancel", by: "coordinator", reason: "no request of this service knows this task" });
      } catch (e) {
        answer = { accepted: false, error: String(e?.message ?? e) };
      }
      // Record ONLY when the cancel settled for good: accepted, the task was never created (404), or the
      // task's own status says it already ended. A refusal that is not final (the service is stopping, the
      // submit bounced) records nothing — the next window re-sends the same reserved number. A 409 "still
      // pending" means that very number sits in the task's inbox already (its cancel is in flight from a
      // crashed round): the task's own status settles it — ended → record, still live → wait, it lands.
      let settled = answer?.accepted === true ? "cancel accepted" : null;
      if (settled == null && answer?.status === 404) settled = "task never created (404)";
      if (settled == null) {
        let s = null;
        try {
          s = await form_one.Status(row.task_id);
        } catch {
          // the task vanished under us — the next prefix scan stops offering it
        }
        if (s != null && TASK_TERMINAL(s.status)) settled = `task already ended (${s.status})`;
      }
      if (settled == null) {
        stranded += 1;
        continue;
      }
      Commit_(`orphan:${row.task_id}`, [{
        type: "orphan_cancelled",
        task_id: row.task_id,
        client_key: row.client_key,
        reason: `${settled}: a task under this service's key prefix that no request knows`,
        request_number: number,
      }]);
      cancelled += 1;
    }
    const parts = [];
    if (cancelled > 0) parts.push(`${cancelled} cancelled`);
    if (stranded > 0) parts.push(`${stranded} stranding (the cancel has not settled)`);
    return parts.length > 0 ? parts.join(", ") : "none";
  }

  /**
   * The sweep's hook (§4.5): reconcile every live request the sweep named, then scan for orphans. One
   * request's failure or one lock held never breaks the round — the next sweep re-offers the same request.
   */
  async function Reconcile(live_ids) {
    const out = [];
    for (const request_id of Array.isArray(live_ids) ? live_ids : []) {
      try {
        out.push({ request_id, result: await ReconcileRequest_(request_id) });
      } catch (e) {
        out.push({ request_id, result: `error: ${String(e?.message ?? e).slice(0, 120)}` });
      }
    }
    try {
      out.push({ orphans: await ScanOrphans_() });
    } catch (e) {
      out.push({ orphans: `error: ${String(e?.message ?? e).slice(0, 120)}` });
    }
    return out;
  }

  return { Reconcile };
}
