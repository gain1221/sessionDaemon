// web/server/services/standby-fold-workitems.mjs
//
// The fold's work-item domain (personal-assistant M2/M4; design §3.1, §6.4): plans and work items, what was
// observed of an item's MR, its follow-up counters, and the GitLab egress's two ledgers (the writes, the
// notes) with the token's verdict. One handler table keyed by event type — ApplyStandbyEvent
// (standby-state.mjs) looks the type up here before its own switch.
//
// Each handler is the case body it replaces: `(p, ev)` over the projection, mutating it, and throwing
// StandbyFoldError where the stream is impossible (§4.3: a fault in a re-fold, never a skip). Like the rest
// of the fold it is a PURE FUNCTION OF THE EVENTS — no clock, no disk.
//
// The items that end with their request fold in standby-state's EndRequest_ instead: it runs on every
// terminal path of the request, which lives there.

import { StandbyFoldError, Request_, RollUsageDay_ } from "./standby-fold-helpers.mjs";

// work_item_bound / work_item_session / work_item_observed / work_item_report_recorded: what one look at
// the item's session or branch established.
function WorkItemRecord_(p, ev) {
  const wi = p.work_items[ev.work_item_id];
  if (!wi) throw new StandbyFoldError(`${ev.type} for an unknown work item: ${ev.work_item_id}`);
  if (ev.type === "work_item_bound") Object.assign(wi, { workdir: ev.workdir, branch: ev.branch, base_sha: ev.base_sha });
  else if (ev.type === "work_item_session") wi.session_id = ev.session_id;
  else if (ev.type === "work_item_observed") {
    // Only a round's END is its judgment (a report / no report / the session ended). A dialog seen mid-round
    // must not consume the round: the CLI stays "running" through its permission prompts, so the round that
    // shows a dialog is the same round that later ends idle — consumed here, its end was never judged and the
    // item sat in waiting_input forever (M2.5 real test, 2026-12-09). v11; a replay re-derives it.
    if (ev.outcome !== "dialog") wi.last_round = Math.max(wi.last_round ?? 0, ev.round);
    // M2.4: what the session spent since the last look counts toward today's work-item spend (UTC day).
    if (typeof ev.cost_usd === "number") {
      // A cumulative cost below the last one means the session's counter restarted (a resume): all of it is new.
      const seen = wi.cost_seen ?? 0;
      const delta = ev.cost_usd >= seen ? ev.cost_usd - seen : ev.cost_usd;
      RollUsageDay_(p, ev.ts);
      p.usage.work_items_cost_usd = (p.usage.work_items_cost_usd ?? 0) + delta;
      wi.cost_seen = ev.cost_usd;
    }
  }
  else wi.report = ev.report;
}

export const FOLD_WORK_ITEMS = {
  plan_proposed(p, ev) {
    if (p.plans[ev.plan_id]) throw new StandbyFoldError(`plan proposed twice: ${ev.plan_id}`);
    const r = Request_(p, ev.request_id);
    p.plans[ev.plan_id] = {
      plan_id: ev.plan_id,
      request_id: ev.request_id,
      wake_id: ev.wake_id ?? null,
      summary: ev.summary,
      plan_hash: ev.plan_hash,
      items: ev.items.map((it) => it.work_item_id),
      at: ev.ts,
    };
    for (const it of ev.items) {
      if (p.work_items[it.work_item_id]) throw new StandbyFoldError(`work item proposed twice: ${it.work_item_id}`);
      p.work_items[it.work_item_id] = {
        work_item_id: it.work_item_id,
        request_id: ev.request_id,
        plan_id: ev.plan_id,
        seq: it.seq,
        kind: it.kind,
        repo: it.repo,
        title: it.title,
        brief: it.brief,
        mr_title: it.mr_title ?? null,
        create_issue: it.create_issue === true,
        state: "proposed",
        state_at: ev.ts,
        reason: null,
        wait: null,
        workdir: null,
        branch: null,
        base_sha: null,
        session_id: null,
        last_round: 0,
        report: null,
        deliverable: null,
        cost_seen: 0,
      };
      (r.work_items ??= []).push(it.work_item_id);
    }
  },
  work_item_state(p, ev) {
    const wi = p.work_items[ev.work_item_id];
    if (!wi) throw new StandbyFoldError(`work_item_state for an unknown work item: ${ev.work_item_id}`);
    wi.state = ev.to;
    wi.state_at = ev.ts;
    wi.reason = ev.reason ?? null;
    // Why, as a field (review 810 #14/#15) — replaced with every state event, as the reason is: a state that
    // is not a wait or a failure carries none.
    wi.wait = ev.wait ?? null;
  },
  work_item_bound: WorkItemRecord_,
  work_item_session: WorkItemRecord_,
  work_item_observed: WorkItemRecord_,
  work_item_report_recorded: WorkItemRecord_,
  work_item_delivered(p, ev) {
    const wi = p.work_items[ev.work_item_id];
    if (!wi) throw new StandbyFoldError(`work_item_delivered for an unknown work item: ${ev.work_item_id}`);
    // A re-delivery (M4 follow-up) keeps what was observed of the MR; the consecutive follow-up failures reset.
    const prev = wi.deliverable;
    wi.deliverable = { project: ev.project, branch: ev.branch, head_sha: ev.head_sha, mr_iid: ev.mr_iid, mr_url: ev.mr_url, issue_iid: ev.issue_iid ?? null, issue_url: ev.issue_url ?? null, at: ev.ts, mr: prev?.mr ?? null, watch_ended: null };
    wi.follow_up_failures = 0;
  },
  mr_status_observed(p, ev) {
    const wi = p.work_items[ev.work_item_id];
    if (!wi) throw new StandbyFoldError(`mr_status_observed for an unknown work item: ${ev.work_item_id}`);
    if (wi.deliverable != null) wi.deliverable.mr = { state: ev.state, head_sha: ev.head_sha ?? null, pipeline_id: ev.pipeline_id ?? null, pipeline_status: ev.pipeline_status ?? null, at: ev.at };
  },
  mr_watch_ended(p, ev) {
    const wi = p.work_items[ev.work_item_id];
    if (wi?.deliverable != null) wi.deliverable.watch_ended = { reason: ev.reason, at: ev.at };
  },
  gitlab_note_recorded(p, ev) {
    p.gitlab_notes.push({ work_item_id: ev.work_item_id ?? null, project: ev.project, kind: ev.kind, iid: ev.iid, note_id: ev.note_id, at: ev.at });
  },
  work_item_follow_up(p, ev) {
    const wi = p.work_items[ev.work_item_id];
    if (!wi) throw new StandbyFoldError(`work_item_follow_up for an unknown work item: ${ev.work_item_id}`);
    wi.follow_ups = (wi.follow_ups ?? 0) + 1;
    if (ev.ci === true) wi.ci_fixes = (wi.ci_fixes ?? 0) + 1;
    // allow_head (review fix): the one GitLab head with commits not by the assistant that the owner approved taking in.
    wi.follow_up = { source: ev.source, because: ev.because, message: ev.message, at: ev.ts, allow_head: ev.allow_head ?? null };
  },
  work_item_follow_up_failed(p, ev) {
    const wi = p.work_items[ev.work_item_id];
    if (wi) wi.follow_up_failures = (wi.follow_up_failures ?? 0) + 1;
  },
  egress_token_state(p, ev) {
    p.egress = { ...(p.egress ?? {}), token: { state: ev.state, fingerprint: ev.fingerprint, reason: ev.reason ?? null, expires_at: ev.expires_at ?? null, at: ev.ts } };
  },
  gitlab_write_recorded(p, ev) {
    (p.gitlab_writes ??= []).push({ work_item_id: ev.work_item_id ?? null, kind: ev.kind, project: ev.project, ref: ev.ref ?? null, sha: ev.sha ?? null, iid: ev.iid ?? null, url: ev.url ?? null, at: ev.at });
  },
};
