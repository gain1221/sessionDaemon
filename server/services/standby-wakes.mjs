// web/server/services/standby-wakes.mjs
//
// The wake scheduler (spec §4.5, plan m1-t8): the single loop that turns pending triggers into one
// coordinator call at a time. Planning is PURE — standby-machine's PlanWake packs by trigger priority with
// a metadata-only context estimate, at most 5 requests, and never mixes a solo-marked request in. This
// module owns the loop's disciplines:
//
//   * 先记再跑 — wake_started lands BEFORE the coordinator runs, so a crash mid-wake is a started wake with
//     no outcome, and the next process records it as an abort (§4.5's abort list: 开机时发现上次的唤醒没有
//     结局 — never a failure for any request).
//   * 结局按需求 — every request leaves the wake as committed / aborted / failed on the wake event's
//     per_request map. A batched failure never counts (拆开单独重跑 — the request is marked solo); only a
//     solo run's failure does (单独失败才计), and the third of those moves the request out of the queue and
//     opens the triage approval (§4.5 坏需求 — the approval is server-built, 兜底不靠模型).
//   * 中止也要能归到需求 — an abort advances each rider's streak; the second consecutive one isolates the
//     request. A solo wake that aborts while OTHER wakes have been committing (the ledger's bounded
//     lookback — 同期别的唤醒正常) counts as that request's failure: its own content is what kills the wake,
//     and it can neither loop forever nor pause everyone else forever.
//   * pause & caps — a quota/env abort pauses all wakes (the sweep and deterministic notices keep running);
//     an env pause retries after cfg.wake.env_retry_ms (the error may be one request's content — the retry
//     loop plus isolation sorts it out), a quota pause only the owner lifts. The rate caps (rolling hour,
//     day, coordinator budget) defer with a countdown bounded by cfg.wake.defer_max_ms (每轮最多 5 分钟).
//
// The coordinator is injected (M1: a fake; M2 replaces it with the real CLI process, §4.6). Contract:
//   coordinator({wake_id, requests: [{request_id, triggers}], budget, clean}) →
//     {status: "finished", per_request: {[rq]: {outcome: "committed"|"failed", reason?,
//        referenced?: [trigger ids its actions cite], acks?: [{trigger_id, reason}]}},
//      cost_usd?, rounds?}
//   | {status: "aborted", class: "stop"|"transient"|"quota"|"env", reason}
//   | {status: "failed", reason}            // ended with no structured result — 按失败处理 (§4.6)
// A thrown error maps to a transient abort: a wake that started always gets its outcome.

import { TERMINAL_REQUEST_STATES, ABORT_CLASSES } from "./standby-events.mjs";
import { PlanWake, ApprovalOptions, WakeStartsClean, WakeGate, RetiredByWake, REQUEST_ABORT_CLASSES, SOLO_ABORT_TRIAGE_AT } from "./standby-machine.mjs";
import { NewWakeId, NewApprovalId } from "./standby-paths.mjs";
import { RedactText } from "./standby-redact.mjs";
import { WriteBlob } from "./standby-blobs.mjs";
import { WakeMemoryUses } from "./standby-consolidate.mjs";
import { NOTES_MAX_CHARS } from "./standby-prompts.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";

const TERMINAL = (s) => TERMINAL_REQUEST_STATES.has(s);
const Reason_ = (s) => RedactText(typeof s === "string" && s.length > 0 ? s.slice(0, 500) : "unspecified");

/**
 * A wake the process left without an outcome: every request aborted, never a failure (§4.5's abort list).
 * The ONE shape every producer of an unsettled-wake settlement uses — the loop's own restart case, the
 * service's boot check (which runs even when no coordinator is wired, M1), and the service's bounded Stop
 * (有上限地等当前唤醒结束，没等到就停进程、记中止, §4.14). Same batch key a normal finish would use: one
 * idempotence slot per wake, so two producers racing (the service's force record and the loop's own late
 * settlement) cannot double-record — the later one replays the key and skips. Returns the settled wake id,
 * or null when no wake was unsettled.
 */
export function RecordUnfinishedWake({ log, projection, reason }) {
  const cw = projection.Get().current_wake;
  if (cw == null) return null;
  const r = log.Append(`wake:${cw.wake_id}:finished`, [
    {
      type: "wake_failed",
      wake_id: cw.wake_id,
      outcome: "aborted",
      reason: Reason_(reason),
      per_request: Object.fromEntries(cw.requests.map((id) => [id, { outcome: "aborted" }])),
    },
  ]);
  if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
  return cw.wake_id;
}

/**
 * `locks`/`log`/`projection` are the shared runtime (t5/t3); `cfg` the standby config section; `coordinator`
 * the injected call above. `commit` (m1-t9's standby-commit) is optional: without it a finished report's
 * declared outcomes stand and the retirements ride the outcome step's own groups (the m1-t8 tests' shape);
 * with it the commit records each committed request's actions first and this module folds its verdict in.
 * `new_wake_id`/`new_approval_id` mint ids deterministically in tests.
 */
export function CreateStandbyWakes({
  locks,
  log,
  projection,
  cfg,
  coordinator,
  commit = null,
  paths,
  now = () => new Date().toISOString(),
  new_wake_id = null,
  new_approval_id = null,
  // The loop's own failures (a commit/record throw) must never surface as an unhandled rejection when the
  // caller is a fire-and-forget nudge (Kick/Start below): the service's own wrapper logs its path already.
  // The message is redacted like every other derived log line (review: a git error carries the token URL).
  on_error = (e) => console.error(`[standby] wake loop failed: ${RedactText(String(e?.message ?? e))}`),
}) {
  const mint_wake = new_wake_id ?? (() => NewWakeId(new Date(now())));
  const mint_approval = new_approval_id ?? (() => NewApprovalId(new Date(now())));

  let in_flight = null; // the running wake promise — 同一个 agent 同一时刻只有一次唤醒在跑 (§4.5 单循环)
  let fenced = false; // set by the service's Stop: past it the loop records nothing (the lock is going away)
  let timer = null;

  // Append + apply (review 811 #9): the ONE bridge is standby-commit-batch.mjs's CommitBatch — this
  // closure only binds this writer's log/projection. A replayed batch key appends nothing, applies nothing.
  const Commit_ = (batch, events) => CommitBatch(log, projection, batch, events);

  // 同期别的唤醒正常 (§4.5): some OTHER request committed inside the ledger's bounded window — the
  // service's current health, never its history. The current wake is not in the ledger yet.
  const OthersCommittedRecently_ = (p, request_id) =>
    p.wake_ledger.some((w) => Object.entries(w.outcomes).some(([rq, o]) => rq !== request_id && o === "committed"));

  // The isolation mark's reason (§4.5): why THIS request's next wake runs alone.
  const SoloReason_ = (report, out) =>
    report.status === "aborted" ? "aborted twice in a row"
      : out?.outcome === "failed" ? `wake failed: ${Reason_(report.reason)}`
        : "triggers left unhandled";

  /**
   * The pre-flight gates: the pause (§4.6) and the rate caps (§4.16). Returns {reason, next_check_ms} when
   * the wake must wait, null when it may run. next_check_ms is the earliest re-check, always bounded by
   * defer_max_ms (每轮最多 5 分钟) — the countdown never sleeps past it. An env pause that has aged past its
   * retry lifts itself here (honestly, as a wake_resumed event) and lets the wake through.
   */
  function Gate_(p, now_ms) {
    // The rules are WakeGate's (pure, shared with GET /api/standby); this loop only acts on them: an env
    // pause past its retry is recorded as lifted, and every countdown re-checks within defer_max_ms.
    const g = WakeGate(p, cfg, now_ms);
    if (g == null) return null;
    if (g.resume_due) Commit_(`wake:resume:${p.wake_paused.at}`, [{ type: "wake_resumed", at: now() }]);
    if (g.reason == null) return null;
    if (g.reason === "paused") return { reason: "paused", next_check_ms: g.until_ms }; // quota: null — only the owner lifts it
    return { reason: g.reason, next_check_ms: Math.min(g.until_ms, now_ms + cfg.wake.defer_max_ms) };
  }

  /**
   * One wake. Coalesces while one runs. Returns what happened for the tests and the service:
   *   {deferred: "in-flight"|"paused"|"hourly-cap"|"daily-cap"|"budget"|"nothing-due", next_check_ms?, stale_recorded?}
   *   {wake_id, status, per_request, solo_marked, triaged, paused?, stale_recorded?}
   */
  function RunOne() {
    if (in_flight != null) return in_flight;
    in_flight = (async () => {
      const now_ms = Date.parse(now());
      // A wake the previous process left without an outcome (§4.5 abort list): aborted, never a failure.
      // Same shape and batch key as every other producer (RecordUnfinishedWake above) — one idempotence
      // slot per wake, so a crash between the stale recording and its commit cannot double-record.
      const stale = RecordUnfinishedWake({ log, projection, reason: "unfinished at restart" });

      const p = projection.Get();
      const gate = Gate_(p, now_ms);
      if (gate != null) return { ...(stale != null ? { stale_recorded: stale } : {}), deferred: gate.reason, ...(gate.next_check_ms != null ? { next_check_ms: gate.next_check_ms } : {}) };

      const plan = PlanWake(p, cfg, now_ms);
      if (plan == null) return { ...(stale != null ? { stale_recorded: stale } : {}), deferred: "nothing-due" };

      // 先记再跑 (§4.5): the plan is on the log before the process exists. `clean` is the pre-wake dispatch
      // pattern (§4.7 干净唤醒): a wake assembled for exactly one request — the write gate (m1-t9) reads it
      // off the wake_started event, so it is pinned here, before the coordinator can taint anything.
      const clean_at_start = WakeStartsClean(plan);
      const wake_id = mint_wake();
      Commit_(`wake:${wake_id}:started`, [
        {
          type: "wake_started",
          wake_id,
          requests: plan.requests.map((g) => g.request_id),
          clean: clean_at_start,
          triggers: plan.requests.flatMap((g) => g.triggers),
        },
      ]);

      // The coordinator call — outside every lock (the executor's three-phase discipline): it runs for
      // minutes, and the sweep and the executor must keep serving the requests it will read about.
      // `clean` rides the call (m2-t2/m2-t3): the pre-wake dispatch pattern pinned on wake_started —
      // the composer shrinks a clean wake's context to the one request (§4.7 干净唤醒).
      let report;
      try {
        report = await coordinator({
          wake_id,
          requests: plan.requests.map((g) => ({ request_id: g.request_id, triggers: [...g.triggers] })),
          budget: cfg.wake,
          clean: clean_at_start,
        });
      } catch (e) {
        report = { status: "aborted", class: "transient", reason: String(e?.message ?? e).slice(0, 120) };
      }
      if (report == null || typeof report !== "object") report = { status: "failed", reason: "coordinator returned nothing" };

      // The Stop fence (§4.14): the service releases the agent lock at Stop, so a wake that settles past
      // that moment must not commit through it — the abort record the stopper wrote is the wake's outcome,
      // and its late settlement would otherwise replay as a second, conflicting one.
      if (fenced) return { ...(stale != null ? { stale_recorded: stale } : {}), wake_id, deferred: "stopped" };

      // The commit runs BEFORE the outcome step (m1-t9): its per-request groups carry the actions AND the
      // retirements atomically, and its verdict — recorded or deferred — is what makes the report's
      // declared committed outcome true or defers it. A deferred group (baseline unreachable, assembly
      // failure) records nothing; the outcome step then marks that request aborted (transient, 不计失败)
      // and its triggers requeue untouched.
      let commit_results = null;
      if (commit != null && report.status === "finished") {
        commit_results = await commit.RunWakeCommit({ wake_id, plan, report, clean_at_start, should_stop: () => fenced });
      }

      const recorded = await RecordOutcome_(wake_id, plan, report, commit_results);
      return {
        ...(stale != null ? { stale_recorded: stale } : {}),
        wake_id,
        status: report.status,
        per_request: recorded.per_request,
        solo_marked: recorded.solo_marked,
        triaged: recorded.triaged,
        ...(recorded.paused != null ? { paused: recorded.paused } : {}),
      };
    })().finally(() => {
      in_flight = null;
    });
    return in_flight;
  }

  /**
   * The outcome, in two steps (§4.5 结局按需求):
   *   1. the agent-level batch — wake_finished/wake_failed, the pause, the day rollover. Lockless: it only
   *      advances counters and the ledger, and the single loop means no other wake can interleave.
   *   2. one group per request under its lock — the trigger retirements (处理过看动作), the isolation mark,
   *      and at the third solo failure the triage approval + `held` (移出队列). The group re-reads the
   *      projection under the lock like every handler; a skipped lock leaves the group unrecorded, and the
   *      next wake re-derives it — unretired triggers requeue, the ≥3 triage guard re-fires on the next
   *      solo failure. Self-healing, never blocking.
   */
  async function RecordOutcome_(wake_id, plan, report, commit_results = null) {
    const p = projection.Get();
    const solo_run = plan.solo === true;
    const per_request = {};
    const retirements = new Map();
    const solo_marks = [];
    let paused = null;
    // One request's retirement record, in the one shape every write site uses (the map's values used to carry the
    // coordinator's citations under `referenced` on two write sites and the RETIRED set under the same name on a
    // third, so the reader could not tell which it held without a fallback):
    //   retired — the trigger ids this wake retires for the request (RetiredByWake's verdict, or nothing);
    //   cited  — the coordinator's EXPLICIT citations, kept beside them (only these settle a promise — below);
    //   acks   — the acknowledged triggers, which retire nothing and keep their own record.
    const NoRetirements_ = () => ({ retired: [], cited: [], acks: [] });

    for (const g of plan.requests) {
      retirements.set(g.request_id, NoRetirements_());
      // m2-t3 §4.12: a request the composer triaged this wake (pinned over TWICE the share, sized from
      // metadata) is refused without a model run — failed-with-triage, no retirements, no solo mark;
      // step 2 opens the triage approval immediately (坏需求兜底不靠模型).
      const triage_now = report.triaged?.[g.request_id];
      if (triage_now != null) {
        per_request[g.request_id] = { outcome: "failed", solo: solo_run, triage: true, triage_reason: (triage_now?.reason ?? "over twice the per-request share").slice(0, 200) };
        continue;
      }
      if (report.status === "finished") {
        const rep = report.per_request?.[g.request_id] ?? {}; // no result for it = failed (§4.6)
        // The report is our own call's output, but a malformed one must still land as a per-request
        // failure rather than fault the service (§4.5: 异常都接住, 按该需求失败处理) — anything the report
        // did not clearly commit is a failure.
        const committed = rep?.outcome === "committed";
        // Citations are clamped to THIS request's plan triggers — a reference retires only what the wake
        // carried for that request (处理过看动作, per request; a cross-reference retires nothing).
        const carried = new Set(g.triggers);
        const referenced = (Array.isArray(rep?.referenced) ? rep.referenced : []).filter((id) => carried.has(id));
        const acks = (Array.isArray(rep?.acks) ? rep.acks : []).filter((a) => a != null && carried.has(a.trigger_id));
        // 4A (personal-assistant §5.2): the SAME set the commit retired — an answering action that recorded
        // retires every carried trigger. The evidence is what the commit's batch actually carried; an unwired
        // commit (hand-built runtimes) has only the report's actions (the promise rule below reads the same).
        const cr_actions = commit_results?.per_request?.[g.request_id]?.committed_actions;
        const evidence = Array.isArray(cr_actions) ? cr_actions : (commit_results == null && Array.isArray(rep?.actions) ? rep.actions : []);
        const { retired } = RetiredByWake({ carried: g.triggers, referenced, acks, actions: evidence });
        // `cited` stays the coordinator's EXPLICIT citations: a promise settles only on those (below) —
        // retiring a promise_due trigger by 4A never claims the promise was kept (the overdue rule still runs).
        retirements.set(g.request_id, { retired, cited: referenced, acks });
        if (committed) {
          // The commit's verdict (m1-t9): a group that did not land defers the whole request — nothing
          // retired (the triggers requeue), the outcome is a transient abort, 不计失败 (§4.5/§4.7 — the
          // baseline or the assembly was unreachable, not the request's content). It carries NO abort class
          // on purpose: this path has its own clock — the wake cadence is its retry, and the hour
          // (dispatch_prep_stuck_ms, standby-commit) hands the request over. Arming the coordinator backoff
          // here would push that hand-off from ~60 to ~81 minutes.
          const cr = commit_results?.per_request?.[g.request_id];
          if (cr != null && cr.recorded !== true) {
            retirements.set(g.request_id, NoRetirements_()); // nothing recorded — nothing retires
            per_request[g.request_id] = { outcome: "aborted", solo: solo_run };
            continue;
          }
          const left = g.triggers.filter((id) => !retired.includes(id) && !acks.some((a) => a.trigger_id === id));
          if (left.length === 0) {
            per_request[g.request_id] = { outcome: "committed", solo: solo_run };
          } else if (solo_run) {
            // 没被引用的触发，且这次就是单独跑的 → 记一次失败 (§4.5); the leftovers requeue untouched.
            per_request[g.request_id] = { outcome: "failed", solo: true };
          } else {
            // 重新排队 (they were never retired) — 下次单独跑.
            per_request[g.request_id] = { outcome: "committed", solo: false };
            solo_marks.push(g.request_id);
          }
        } else {
          per_request[g.request_id] = { outcome: "failed", solo: solo_run };
          if (!solo_run) solo_marks.push(g.request_id); // 成批失败拆开单独重跑
        }
        continue;
      }

      // No structured result at all (§4.6 按失败处理), or an abort (§4.5 不计失败).
      if (
        report.status === "aborted" && solo_run &&
        report.class !== "quota" && report.class !== "transient" &&
        OthersCommittedRecently_(p, g.request_id)
      ) {
        // 单独跑时中止、而同期别的唤醒正常: this request's own content killed the wake — a failure.
        // But quota/transient aborts can never carry that reading — by contract they name resources or
        // the environment (retry later), not content; reading them as a failure arms an innocent triage
        // (a solo wake in an outage segment with any recently committed peer would otherwise count). env
        // stays inside the inference: it is the ambiguous class (a content-caused 403 is named env too),
        // and the solo+others-committed heuristic is exactly how the system tells the two apart.
        per_request[g.request_id] = { outcome: "failed", solo: true };
        continue;
      }
      per_request[g.request_id] = {
        outcome: report.status === "aborted" ? "aborted" : "failed",
        solo: solo_run,
        // The abort's class rides the outcome (finding #4, §4.6 临时错误退避后重跑): the fold arms the
        // request's retry backoff on a transient one only — a stop (service stop, auto-update) re-wakes at once.
        ...(report.status === "aborted" && ABORT_CLASSES.has(report.class) ? { class: report.class } : {}),
      };
      if (report.status === "aborted") {
        // The streak the fold advances with this very event: the second consecutive abort isolates.
        const r = p.requests[g.request_id];
        if (r != null && r.wake_aborts + 1 >= 2) solo_marks.push(g.request_id);
      } else if (!solo_run) {
        solo_marks.push(g.request_id); // a batched no-result failure splits too
      }
    }

    // Step 1 — the agent-level batch. (The day rollover is the fold's own: whatever event first crosses
    // midnight resets the daily counters — §4.16, see standby-state.)
    const events = [];
    if (report.status === "finished") {
      events.push({
        type: "wake_finished",
        wake_id,
        per_request,
        ...(typeof report.cost_usd === "number" && Number.isFinite(report.cost_usd) && report.cost_usd >= 0 ? { cost_usd: report.cost_usd } : {}),
        ...(Number.isInteger(report.rounds) && report.rounds >= 0 ? { rounds: report.rounds } : {}),
        ...(Number.isInteger(report.actions_dropped) && report.actions_dropped > 0 ? { actions_dropped: report.actions_dropped } : {}),
        // 今日备忘 (§4.11): the coordinator already blobbed it (report.memo_hash) — the event names the
        // hash, the fold replaces p.agent_notes whole.
        ...(typeof report.memo_hash === "string" && report.memo_hash !== "" ? { notes_hash: report.memo_hash } : {}),
      });
    } else {
      events.push({ type: "wake_failed", wake_id, outcome: report.status === "aborted" ? "aborted" : "failed", reason: Reason_(report.reason), per_request });
      if (report.status === "aborted" && (report.class === "quota" || report.class === "env")) {
        paused = report.class; // §4.6 额度与环境错误暂停唤醒 — the sweep and notices keep running
        events.push({ type: "wake_paused", reason: report.class, at: now() });
      }
    }
    if (fenced) return { per_request: {}, solo_marked: [], triaged: [], paused: null };
    // §4.10 用到记账 (m3-t7): a finished wake's usage records land beside its outcome — the compose's
    // message uses and the staged ledger's read hits re-clock last_used via the envelope's clock. Only a
    // finished wake counts: an aborted one never consumed its message. Malformed records drop (a
    // malformed report fails the wake, it must never fault the outcome recording).
    if (report.status === "finished") {
      const uses = WakeMemoryUses(report);
      if (uses.length > 0) events.push(...uses);
    }
    Commit_(`wake:${wake_id}:finished`, events);

    // Step 2 — per-request groups under the lock, re-reading the projection (the counters the wake event
    // just advanced are already folded — the triage guard reads the post-wake count). When the commit ran,
    // the retirements and acks already landed in ITS groups, atomically with the actions — this step then
    // only carries the marks and the triage, and never re-records them. Every group promise is AWAITED:
    // a dropped one turns any fs fault or fold error into an unhandledRejection, which kills the whole
    // web server (发射侧永不连累主路径 — the fire in fire-and-forget must still be caught).
    const triaged = [];
    const replay_retirement = commit_results == null;
    for (const g of plan.requests) {
      const retirement = retirements.get(g.request_id) ?? NoRetirements_();
      const marked = solo_marks.includes(g.request_id);
      const out = per_request[g.request_id];
      const rep = report.per_request?.[g.request_id] ?? {};
      const commit_ok = commit_results == null || commit_results.per_request?.[g.request_id]?.recorded === true;
      // 小结里的工作笔记 (§4.11): blobbed BEFORE the lock (锁里只读投影、只写事件, §4.6) — the commit's own
      // staged-notes path may have recorded one already; this one lands last and replaces it (小结 is the
      // final word). An fs fault drops the notes, never the wake (发射侧永不连累主路径).
      const notes_text = typeof rep.notes === "string" && rep.notes.trim() !== "" ? rep.notes.trim() : null;
      let notes_hash = null;
      if (out?.outcome === "committed" && commit_ok && notes_text != null && paths != null) {
        try { notes_hash = WriteBlob(paths, notes_text.slice(0, NOTES_MAX_CHARS)); } catch { notes_hash = null; }
      }
      await locks.TryWithRequest(g.request_id, () => {
        const fresh = projection.Get();
        const r = fresh.requests[g.request_id];
        if (r == null) return; // vanished between the plan and now — nothing to record
        const group = [];
        if (replay_retirement && retirement.retired.length > 0) group.push({ type: "actions_retired_triggers", wake_id, request_id: g.request_id, trigger_ids: retirement.retired });
        if (replay_retirement) for (const a of retirement.acks) group.push({ type: "trigger_acknowledged", trigger_id: a.trigger_id, wake_id, ...(a.reason != null ? { reason: a.reason } : {}) });
        if (out?.outcome === "committed" && commit_ok && notes_hash != null) group.push({ type: "coordinator_notes_recorded", wake_id, per_request: { [g.request_id]: notes_hash } });
        // 兑现判定 (§4.11, 处理过看动作不看自述): the commit named the promise_due trigger among this
        // request's covered triggers AND the batch carried a reply/ask to the person — the due-time reply
        // settles the open promise. A reply that hands out a NEW promise pushes promise_recorded in the
        // commit's own batch first; the fold removes by the settled promise's due (below), so the new one
        // stays open no matter the batch order.
        if (out?.outcome === "committed" && commit_ok) {
          // The evidence is what the commit's batch ACTUALLY carried, never the report's own claim: a
          // dropped reply (empty text, an invalid promise, another request's target) pushed
          // action_dropped, not coordinator_reply — settling on it would silence the overdue escalation
          // for a promise that was never spoken. An unwired commit (hand-built runtimes) has no verdict
          // to read; the report's actions are all there is — the same rule commit_ok applies above.
          const cr_actions = commit_results?.per_request?.[g.request_id]?.committed_actions;
          const settling = Array.isArray(cr_actions)
            ? cr_actions
            : (commit_results == null && Array.isArray(rep.actions) ? rep.actions : []);
          if (settling.some((a) => a?.tool === "reply" || a?.tool === "ask")) {
            // Each promise settles by the due trigger that named it — the wake can carry several promise_due
            // triggers for one request (each promise is its own time leg), and the head lookup here used to
            // leave the silently-answered earlier-due promise open (the same FIFO defect as the sweep).
            for (const pm of r.promises ?? []) {
              if (!retirement.cited.includes(`promise:${g.request_id}:${pm.due}`)) continue;
              group.push({ type: "promise_fulfilled", request_id: g.request_id, by: wake_id, due: pm.due });
            }
          }
        }
        if (marked) group.push({ type: "run_solo_marked", request_id: g.request_id, wake_id, reason: SoloReason_(report, out) });
        // The third solo failure (§4.5 坏需求) — or a same-wake triage from the composer (§4.12 兜底不靠模型):
        // out of the queue and into the owner's hands. The guards re-read under the lock — one triage
        // approval while one is open, never a state move on a request that already ended or is already
        // held.
        // 5A (personal-assistant §5.3): the third CONSECUTIVE solo abort of a request-telling class (transient,
        // env) triages too — whether or not other wakes are healthy. The fold already advanced the streak with
        // this very wake's event (step 1), so the guard reads the post-wake count.
        const abort_triage = out?.outcome === "aborted" && out.solo === true && REQUEST_ABORT_CLASSES.has(out.class)
          && (r.solo_abort_streak ?? 0) >= SOLO_ABORT_TRIAGE_AT;
        if ((out?.triage === true || abort_triage || (out?.outcome === "failed" && out.solo === true && r.wake_failures >= 3)) && !TERMINAL(r.state) && r.state !== "held"
          && !r.approvals_open.some((id) => fresh.approvals[id]?.kind === "triage")) {
          const triage_reason = out?.triage === true
            ? ((out?.triage_reason ?? "the request's pinned content is over twice the per-request share").slice(0, 300))
            : abort_triage
              ? `the coordinator aborted ${r.solo_abort_streak} times in a row on this request alone (${out.class})`
              : `coordinator failed ${r.wake_failures} times`;
          group.push({
            type: "approval_opened",
            approval_id: mint_approval(),
            kind: "triage",
            request_id: g.request_id,
            binding: { request_id: g.request_id },
            options: ApprovalOptions("triage").map((c) => ({ choice: c })),
          });
          group.push({ type: "request_state", request_id: g.request_id, to: "held", reason: triage_reason });
          triaged.push(g.request_id);
        }
        if (group.length > 0 && !fenced) Commit_(`wake:${wake_id}:request:${g.request_id}`, group);
      });
    }

    return { per_request, solo_marked: [...solo_marks], triaged, paused };
  }

  return {
    RunOne,
    /** Stop fence (§4.14): after this the loop records nothing — one way only, set by the service's Stop. */
    Fence() {
      fenced = true;
    },
    /** Nudge the loop (an inbound trigger just landed): runs only when idle. */
    Kick() {
      if (in_flight == null) RunOne().catch(on_error);
    },
    /**
     * The cadence (§4.5 单循环 + 周期扫描代替计时器): a short tick that re-checks every deferral — every
     * gate is a cheap pure read — which keeps any countdown well inside defer_max_ms (每轮最多 5 分钟).
     */
    Start(interval_ms = cfg.sweep_interval_ms) {
      if (timer != null) return;
      timer = setInterval(() => {
        if (in_flight == null) RunOne().catch(on_error);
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
  };
}
