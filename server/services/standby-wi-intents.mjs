// web/server/services/standby-wi-intents.mjs
//
// The intent executor's work-item plans (standby-intents.mjs's §4.13 discipline, applied to the work-item
// intents): wi_prepare / wi_spawn / wi_input / wi_follow_up (personal-assistant M2 §5, M4 §3.2) and
// gl_deliver (M2.3, design §6.5). They were the executor's own closures; they are a factory now so the
// executor's file carries only the request's intents — the three-phase rule is unchanged, and the executor's
// PLANS table still names them.
//
// What a plan needs from its executor — the projection, the log commit, the demotion, the error text, the
// notice builder, the id mints, the clock, the timeouts — comes in as one object: nothing here imports the
// executor, so the two modules cannot cycle.

import { TERMINAL } from "./standby-fold-helpers.mjs";
import { ApprovalOptions } from "./standby-machine.mjs";
import { ReadBlob } from "./standby-blobs.mjs";
import { FollowUpPrompt } from "./standby-workitems.mjs";
import { WorkItemTriggerId, WiSpawnIntentId } from "./standby-ids.mjs";

// A work item's prepare/spawn that keeps failing for this long fails the item (design §5.1: 1 小时仍失败) — wall
// clock from the intent's first attempt, like every other fallback clock.
export const WORK_ITEM_PREP_WALL_MS = 60 * 60 * 1000;
// ... and only after this many attempts (review fix: time spent held — by the spend cap, a token hold — is not failing).
const WALL_MIN_ATTEMPTS = 3;

/**
 * The five work-item plans, bound to one executor. The object is the executor's own parts:
 *   projection          the running projection (re-read under the lock in every phase)
 *   paths               the agent's paths (blobs)
 *   now                 the clock
 *   timeouts            the executor's resolved timeout table (T)
 *   mint_approval / mint_notice   the id mints
 *   work_items          the work-item service (standby-workitems.mjs) — null: wi_* intents drop, visibly
 *   egress              the GitLab egress (standby-gitlab-egress.mjs) — null: gl_deliver goes to the owner, visibly
 *   classify_egress_error  the egress's one error map
 *   prep_wall_ms        the prepare/delivery wall
 *   commit              the executor's Commit_ (append + apply)
 *   demote              the executor's Demote_ (a retryable failure: back to pending; its 4th argument is an
 *                       ARRAY of companion events for the same batch — possibly omitted, never a bare event)
 *   err_text            the executor's Err_ (a throwable or an answer, as redacted text)
 *   notice_events       the executor's NoticeEvents (an outbox row + its notify intent)
 * Returns { wi_prepare, wi_spawn, wi_input, wi_follow_up, gl_deliver } for the executor's PLANS table.
 */
export function CreateWiIntentPlans({
  projection,
  paths,
  now,
  timeouts: T,
  mint_approval,
  mint_notice,
  work_items,
  egress,
  classify_egress_error,
  prep_wall_ms = WORK_ITEM_PREP_WALL_MS,
  commit: Commit_,
  demote: Demote_,
  err_text: Err_,
  notice_events: NoticeEvents,
}) {
  // ---- work items (personal-assistant M2 §5) ----------------------------------------------------------------

  // Every work-item plan opens with the same two questions — is the work-item service wired on this
  // instance, does the item exist — and the plans that start work on the item ask a third: is its request
  // still live (an intent never runs for an ended or cancelling request, §4.13's undo rule). One function
  // each, so a new intent kind cannot forget one of them. WiGuard_ answers { wi } or { drop };
  // WiRequestDrop_ answers the drop, or null when the request is live.

  const WiGuard_ = (it) => {
    if (work_items == null) return { drop: "work items are not wired on this instance" };
    const wi = WiOf_(it);
    if (wi == null) return { drop: "work item missing" };
    return { wi };
  };

  const WiRequestDrop_ = (wi) => {
    const r = projection.Get().requests[wi.request_id];
    return r == null || TERMINAL(r.state) || r.state === "cancelling" ? { drop: `request ${r?.state ?? "missing"}` } : null;
  };

  const WiOf_ = (it) => projection.Get().work_items?.[it.params?.work_item_id] ?? null;
  const WiTrigger_ = (wi, key, note) => ({
    type: "trigger_fired",
    trigger_id: WorkItemTriggerId(wi.work_item_id, key),
    request_id: wi.request_id,
    kind: "work_item_changed",
    note: `work item ${wi.seq} (${wi.work_item_id}): ${note}`.slice(0, 500),
    at: now(),
  });

  // A prepare/spawn failure: retry on the backoff until the wall, then the item fails and the coordinator is
  // woken to tell the owner (design §5.1/§5.2). The wall reads the incarnation's first attempt (wall clock).
  function WiFailure_(it, n, wi, what, error) {
    const first = Date.parse(it.first_attempt_at ?? it.at);
    const reason = `${what} failed: ${Err_(error)}`;
    if (n >= WALL_MIN_ATTEMPTS && Number.isFinite(first) && Date.parse(now()) - first >= prep_wall_ms) {
      Commit_(`intent:${it.intent_id}:outcome:${n}`, [
        { type: "work_item_state", work_item_id: wi.work_item_id, to: "failed", reason: reason.slice(0, 500), wait: { kind: "prepare_failed" } },
        WiTrigger_(wi, `${it.kind}-failed`, `${reason} — gave up after an hour; tell the owner`),
        { type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(`gave up: ${reason}`) },
      ]);
      return { intent_id: it.intent_id, outcome: "failed", reason };
    }
    return Demote_(it, n, reason);
  }

  function PlanWiPrepare_(it, n) {
    const g = WiGuard_(it);
    if (g.drop != null) return g;
    const wi = g.wi;
    if (wi.state !== "queued" && wi.state !== "preparing") return { drop: `work item is ${wi.state}` };
    const ended = WiRequestDrop_(wi);
    if (ended != null) return ended;
    if (wi.workdir != null) return { settle: "already prepared" };
    Commit_(`intent:${it.intent_id}:exec:${n}`, [
      { type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "prepare the workspace" },
      ...(wi.state === "queued" ? [{ type: "work_item_state", work_item_id: wi.work_item_id, to: "preparing", reason: "preparing the workspace" }] : []),
    ]);
    return {
      label: "work item prepare",
      timeout_ms: T.wi_prepare,
      run: () => work_items.Prepare(WiOf_(it)),
      record: (res) => {
        const cur = WiOf_(it);
        if (cur == null || cur.state !== "preparing") {
          Commit_(`intent:${it.intent_id}:outcome:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(`work item is ${cur?.state ?? "missing"}`) }]);
          return { intent_id: it.intent_id, outcome: "done" };
        }
        if (!res.ok) return WiFailure_(it, n, cur, "prepare", res.error);
        const spawn_id = WiSpawnIntentId(cur.work_item_id);
        Commit_(`intent:${it.intent_id}:outcome:${n}`, [
          { type: "work_item_bound", work_item_id: cur.work_item_id, workdir: res.value.workdir, branch: res.value.branch, base_sha: res.value.base_sha },
          { type: "intent_recorded", intent_id: spawn_id, kind: "wi_spawn", request_id: cur.request_id, params: { work_item_id: cur.work_item_id }, batch_key: spawn_id },
          { type: "intent_state", intent_id: spawn_id, to: "pending" },
          { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "workspace prepared" },
        ]);
        return { intent_id: it.intent_id, outcome: "done" };
      },
    };
  }

  function PlanWiSpawn_(it, n) {
    const g = WiGuard_(it);
    if (g.drop != null) return g;
    const wi = g.wi;
    if (wi.session_id != null) return { settle: "already has its session" };
    if (wi.state !== "preparing" || wi.workdir == null) return { drop: `work item is ${wi.state}` };
    const ended = WiRequestDrop_(wi);
    if (ended != null) return ended;
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "start the session" }]);
    return {
      label: "work item spawn",
      timeout_ms: T.wi_spawn,
      // The node's WSL readiness is asked for first, where a wait is a wait (review 810 #18): the spawn itself
      // reads the cached answer only — its TTL may have passed since the prepare — and never blocks the event loop.
      run: async () => {
        if (typeof work_items.Prewarm === "function") await work_items.Prewarm();
        return work_items.Spawn(WiOf_(it));
      },
      record: (res) => {
        const cur = WiOf_(it);
        if (!res.ok) {
          if (cur == null || cur.state !== "preparing") {
            Commit_(`intent:${it.intent_id}:outcome:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(`work item is ${cur?.state ?? "missing"}`) }]);
            return { intent_id: it.intent_id, outcome: "done" };
          }
          return WiFailure_(it, n, cur, "session spawn", res.error);
        }
        // The session exists now whatever happened to the item meanwhile: record it (the owner must be able to
        // find it); only a still-preparing item moves to running.
        Commit_(`intent:${it.intent_id}:outcome:${n}`, [
          ...(cur != null && cur.session_id == null ? [{ type: "work_item_session", work_item_id: cur.work_item_id, session_id: res.value.session_id }] : []),
          ...(cur?.state === "preparing" ? [{ type: "work_item_state", work_item_id: cur.work_item_id, to: "running", reason: "the session is working" }] : []),
          { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "session started" },
        ]);
        return { intent_id: it.intent_id, outcome: "done", session_id: res.value.session_id };
      },
    };
  }

  // The coordinator's input (answer_work_item): delivered or not, the intent is done — a write into a live
  // session is not retried blind (the dialog moves on, the session answers itself). A failed delivery wakes the
  // coordinator so it never believes it answered.
  function PlanWiInput_(it, n) {
    const g = WiGuard_(it);
    if (g.drop != null) return g;
    const wi = g.wi;
    if (wi.session_id == null) return { drop: "work item has no session" };
    if (!["running", "waiting_input", "finished"].includes(wi.state)) return { drop: `work item is ${wi.state}` };
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "input into the session" }]);
    return {
      label: "work item input",
      timeout_ms: T.wi_input,
      run: () => work_items.Input(WiOf_(it), it.params.input),
      record: (res) => {
        const cur = WiOf_(it) ?? wi;
        const out = res.ok ? res.value : { ok: false, reason: Err_(res.error) };
        const delivered = out?.ok === true;
        Commit_(`intent:${it.intent_id}:outcome:${n}`, [
          // A follow-up into a finished (or blocked) item's session starts a new round: back to running, observed.
          ...(delivered && (cur.state === "finished" || cur.state === "waiting_input") && it.params.input?.message != null
            ? [{ type: "work_item_state", work_item_id: cur.work_item_id, to: "running", reason: "a follow-up was sent" }] : []),
          ...(!delivered ? [WiTrigger_(cur, `input-${it.intent_id}`, `your input was not delivered (${out?.reason ?? "unknown"}) — check work_item_status`)] : []),
          { type: "intent_state", intent_id: it.intent_id, to: "done", reason: delivered ? "delivered" : Err_(`not delivered: ${out?.reason ?? "unknown"}`) },
        ]);
        return { intent_id: it.intent_id, outcome: "done", delivered };
      },
    };
  }

  // M4 (design §3.2): more work on a delivered item, on its own branch. The branch first catches up with GitLab
  // (someone may have added commits there — a rewritten branch stops here for the owner), then the item reopens
  // (delivered → running) and its session gets the follow-up; from there it is M2's flow again: rounds observed,
  // a report, deliver_work_item pushes onto the same MR.
  function PlanWiFollowUp_(it, n) {
    const g = WiGuard_(it);
    if (g.drop != null) return g;
    const wi = g.wi;
    if (wi.state !== "delivered") return { drop: `work item is ${wi.state}` };
    if (wi.session_id == null) return { drop: "work item has no session" };
    if (wi.follow_up == null) return { drop: "no follow-up on record" };
    const ended = WiRequestDrop_(wi);
    if (ended != null) return ended;
    if (egress == null || typeof egress.SyncBranch !== "function") return { drop: "the GitLab egress is not wired on this instance" };
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "sync the branch, then message the session" }]);
    const message = ReadBlob(paths, wi.follow_up.message, { max_bytes: 64 * 1024 })?.text ?? null;
    return {
      label: "work item follow-up",
      timeout_ms: T.wi_follow_up,
      run: async () => {
        if (message == null) return { ok: false, permanent: true, reason: "the follow-up's message is unreadable" };
        const sync = await egress.SyncBranch(WiOf_(it), { allow_head: WiOf_(it)?.follow_up?.allow_head ?? null });
        if (sync?.needs_owner === true) return { ok: false, needs_owner: true, head: sync.head, commits: sync.commits ?? [], reason: sync.reason };
        if (sync?.ok !== true) return { ok: false, permanent: sync?.permanent === true, reason: sync?.reason ?? "the branch could not be synced" };
        // Review fix: a run that outlived its timeout was already recorded as failed — it must not message the session
        // now (the item stays delivered, unobserved; a retry would send the follow-up twice).
        if (projection.Get().intents?.[it.intent_id]?.state !== "executing") return { ok: false, permanent: false, reason: "the follow-up was abandoned (timed out) before the session got it" };
        const text = FollowUpPrompt(WiOf_(it), message, sync);
        const sent = await work_items.Input(WiOf_(it), { message: text });
        return sent?.ok === true ? { ok: true, sync } : { ok: false, permanent: false, reason: `the message did not reach the session (${sent?.reason ?? "unknown"})` };
      },
      record: (res) => {
        const cur = WiOf_(it) ?? wi;
        const out = res.ok ? res.value : { ok: false, permanent: false, reason: Err_(res.error) };
        if (out?.ok === true) {
          Commit_(`intent:${it.intent_id}:outcome:${n}`, [
            { type: "work_item_state", work_item_id: cur.work_item_id, to: "running", reason: `follow-up (${cur.follow_up?.source ?? "?"})${out.sync?.moved ? " — the branch caught up with GitLab first" : ""}` },
            { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "the session has the follow-up" },
          ]);
          return { intent_id: it.intent_id, outcome: "done" };
        }
        // Commits on the branch the assistant did not deliver (review fix, security): nothing moves — the owner sees
        // exactly those commits in a follow_up approval; approving lets the follow-up take in THAT head only.
        if (out?.needs_owner === true) {
          const approval_id = mint_approval();
          Commit_(`intent:${it.intent_id}:outcome:${n}`, [
            {
              type: "approval_opened",
              approval_id,
              kind: "follow_up",
              request_id: cur.request_id,
              binding: {
                request_id: cur.request_id, work_item_id: cur.work_item_id, message: cur.follow_up.message, because: cur.follow_up.because,
                foreign_head: out.head, foreign_commits: (out.commits ?? []).slice(0, 20),
                ...(cur.follow_up.source === "ci" ? { ci: true } : {}),
              },
              options: ApprovalOptions("follow_up").map((choice) => ({ choice })),
            },
            WiTrigger_(cur, `follow-up-foreign-${it.intent_id}`, `the follow-up waits for the owner: ${cur.branch ?? "the branch"} on GitLab has ${out.commits?.length ?? "some"} commit(s) the assistant did not deliver — the owner approves taking them in first`),
            { type: "intent_state", intent_id: it.intent_id, to: "done", reason: "handed to the owner: commits the assistant did not deliver" },
          ]);
          return { intent_id: it.intent_id, outcome: "approval", approval_id };
        }
        // Failed: a permanent failure counts (FOLLOW_UP_FAILURE_CAP consecutive → every later follow-up needs the
        // owner; review fix: a transient one — the network — does not); the coordinator is told; the item stays
        // delivered — nothing changed on GitLab.
        Commit_(`intent:${it.intent_id}:outcome:${n}`, [
          ...(out?.permanent === true ? [{ type: "work_item_follow_up_failed", work_item_id: cur.work_item_id, reason: String(out?.reason ?? "unknown").slice(0, 400) }] : []),
          WiTrigger_(cur, `follow-up-${it.intent_id}`, `the follow-up did not start: ${String(out?.reason ?? "unknown").slice(0, 300)}${out?.permanent ? " — tell the owner" : " — you may try again"}`),
          { type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(`not started: ${out?.reason ?? "unknown"}`) },
        ]);
        return { intent_id: it.intent_id, outcome: "done", started: false };
      },
    };
  }

  // M2.3 (design §6.5): the delivery. Every write the egress made — even before a later step failed — lands in
  // the ledger. A permanent failure, or an hour of transient ones, goes to the owner (wi_deliver_failed).
  function PlanGlDeliver_(it, n) {
    const wi = WiOf_(it);
    if (wi == null) return { drop: "work item missing" };
    if (wi.state !== "delivering") return { drop: `work item is ${wi.state}` };
    const r = projection.Get().requests[wi.request_id];
    if (r == null || TERMINAL(r.state) || r.state === "cancelling") {
      // Nothing is published for a request that ended: the item stops here, the branch stays local.
      Commit_(`intent:${it.intent_id}:ended:${n}`, [{ type: "work_item_state", work_item_id: wi.work_item_id, to: "dropped", reason: `the request ended (${r?.state ?? "missing"}) before the delivery` }]);
      return { drop: `request ${r?.state ?? "missing"}` };
    }
    Commit_(`intent:${it.intent_id}:exec:${n}`, [{ type: "intent_state", intent_id: it.intent_id, to: "executing", reason: "deliver through the GitLab egress" }]);
    // The token this delivery uses — a rejection is recorded against IT, never against a token replaced meanwhile.
    const fingerprint = (() => { try { return egress?.TokenFingerprint?.() ?? null; } catch { return null; } })();
    const read = (hash) => { try { return hash == null ? null : ReadBlob(paths, hash, { max_bytes: 64 * 1024 })?.text ?? null; } catch { return null; } };
    const report = (() => { try { return JSON.parse(read(wi.report) ?? "null"); } catch { return null; } })();
    return {
      label: "work item delivery",
      timeout_ms: T.gl_deliver,
      // The leftover-content scan (ExcludedTaskContent) is off the event loop now (review 810, round 2): the
      // delivery's `git status --ignored` walk no longer holds the live server for its whole bound.
      run: async () => {
        if (egress == null) throw Object.assign(new Error("the GitLab egress is not wired on this instance"), { egress_code: "config", permanent: true });
        // Asked before each write that leaves in the owner's name (review 810 #20): a request that ended while this
        // delivery was running — withdrawn, declined, finished — publishes nothing more. A projection that cannot be
        // read is no consent either.
        const still_wanted = () => {
          try {
            const p = projection.Get();
            const req = p?.requests?.[wi.request_id];
            const live = p?.work_items?.[wi.work_item_id];
            return live != null && live.state === "delivering" && req != null && !TERMINAL(req.state) && req.state !== "cancelling";
          } catch { return false; }
        };
        // Files the task put under a placeholder name never made its commits (review 810 #13: the clone's own
        // .git/info/exclude skips them for `git add -A`). Said in the delivery, in the assistant's own words under
        // the session's — never a report of done that quietly ships an MR without them.
        const left_out = typeof work_items?.ExcludedTaskContent === "function" ? await work_items.ExcludedTaskContent(wi.workdir) : [];
        const noted = left_out.length > 0
          ? { ...report, summary: `${String(report?.summary ?? "").slice(0, 7000)}\n\n注意（助手标注，不是会话的报告）：克隆里以下文件被沙箱占位符的忽略规则排除，没有进入任何提交：${left_out.join("、")}。需要它们时，让会话用 git add -f <路径> 加入提交后再交付。` }
          : report;
        return egress.Deliver({ wi, report: noted, brief: read(wi.brief) ?? "", request_title: r.title ?? wi.request_id, still_wanted });
      },
      record: (res) => RecordGlDeliver_(it, n, res, fingerprint),
    };
  }

  function RecordGlDeliver_(it, n, res, fingerprint) {
    const wi = WiOf_(it);
    const ledger = (writes) => (Array.isArray(writes) ? writes : []).map((w) => ({
      type: "gitlab_write_recorded",
      work_item_id: it.params.work_item_id,
      kind: w.kind,
      project: w.project,
      ...(w.ref != null ? { ref: w.ref } : {}),
      ...(w.sha != null ? { sha: w.sha } : {}),
      ...(w.iid != null ? { iid: w.iid } : {}),
      ...(w.url != null ? { url: w.url } : {}),
      at: now(),
    }));
    if (res.ok) {
      const d = res.value;
      const known = (projection.Get().gitlab_writes ?? []).filter((w) => w.work_item_id === it.params.work_item_id);
      const has = (kind, key, value) => known.some((w) => w.kind === kind && w[key] === value) || (d.writes ?? []).some((w) => w.kind === kind && w[key] === value);
      const recovered = [
        ...(!has("push", "sha", d.head_sha) ? [{ kind: "push", project: d.project, ref: d.branch, sha: d.head_sha }] : []),
        ...(d.issue != null && !has("issue", "iid", d.issue.iid) ? [{ kind: "issue", project: d.project, iid: d.issue.iid, url: d.issue.web_url }] : []),
        ...(d.mr != null && !has("mr", "iid", d.mr.iid) ? [{ kind: "mr", project: d.project, iid: d.mr.iid, url: d.mr.web_url }] : []),
      ];
      const events = [...ledger(d.writes), ...ledger(recovered)];
      // M4: the note a follow-up's re-delivery left on the MR — the M3 reader's ledger of the assistant's own words.
      if (d.note != null && Number.isInteger(d.note.note_id) && !(projection.Get().gitlab_notes ?? []).some((x) => x.note_id === d.note.note_id)) {
        events.push({ type: "gitlab_note_recorded", work_item_id: it.params.work_item_id, project: d.project, kind: "mr", iid: d.note.iid, note_id: d.note.note_id, at: now() });
      }
      if (wi != null) {
        events.push({ type: "work_item_delivered", work_item_id: wi.work_item_id, project: d.project, branch: d.branch, head_sha: d.head_sha, mr_iid: d.mr.iid, mr_url: d.mr.web_url, ...(d.issue != null ? { issue_iid: d.issue.iid, issue_url: d.issue.web_url } : {}) });
      }
      if (wi != null && wi.state === "delivering") {
        // A follow-up's re-delivery (M4) is news again: its trigger and notice are named by the new head (the first
        // delivery keeps its old names — a replayed log re-derives the same ids).
        const again = (wi.follow_ups ?? 0) > 0;
        // …and by the follow-up's count too (review fix): a follow-up that changed nothing re-delivers the same head.
        const tag = again ? `@${d.head_sha}#${wi.follow_ups}` : "";
        events.push(
          { type: "work_item_state", work_item_id: wi.work_item_id, to: "delivered", reason: `Draft MR !${d.mr.iid}` },
          ...NoticeEvents({ new_notice_id: mint_notice, paths, now, request_id: wi.request_id, kind: "delivered", urgency: "immediate", dedupe_key: `delivered:${wi.work_item_id}${tag}`, body: { act: "delivered", title: wi.title, mr_url: d.mr.web_url, work_item_id: wi.work_item_id } }),
          WiTrigger_(wi, `delivered${tag}`, again ? `the follow-up was delivered onto Draft MR ${d.mr.web_url}` : `delivered as a Draft MR: ${d.mr.web_url}`),
        );
      }
      events.push({ type: "intent_state", intent_id: it.intent_id, to: "done", reason: "delivered" });
      Commit_(`intent:${it.intent_id}:outcome:${n}`, events);
      return { intent_id: it.intent_id, outcome: "done", mr_url: d.mr.web_url };
    }
    const c = res.error?.egress_code != null
      ? { code: res.error.egress_code, permanent: res.error.permanent === true, message: Err_(res.error) }
      : typeof classify_egress_error === "function"
        ? classify_egress_error(res.error)
        : { code: "transient", permanent: false, message: Err_(res.error) };
    const writes = ledger(res.error?.writes);
    if (c.code === "cancelled") {
      // The request ended while the delivery was running (the egress's still_wanted said so): what had already left
      // is in the ledger, nothing more leaves, and nobody is asked to retry a delivery for a request that is over —
      // no wi_deliver_failed approval (review 810 #20).
      const events = [...writes];
      if (wi != null && wi.state === "delivering") events.push({ type: "work_item_state", work_item_id: wi.work_item_id, to: "dropped", reason: "the request ended while the delivery was running" });
      events.push({ type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(`the request ended during the delivery; published: ${(res.error?.writes ?? []).map((w) => w.kind).join(", ") || "nothing"}`) });
      Commit_(`intent:${it.intent_id}:outcome:${n}`, events);
      return { intent_id: it.intent_id, outcome: "done", code: c.code };
    }
    // M2.4 (design §6.1): a rejected token is ONE problem for the owner, not one per delivery — record it, and
    // this delivery (like every other) waits until the token file is replaced (DueIntents' hold).
    const token_state = projection.Get().egress?.token ?? null;
    const token_vouched = token_state?.state === "ok" && fingerprint != null && token_state.fingerprint === fingerprint;
    if (c.code === "auth" && token_vouched) {
      c.message = `GitLab accepts the token but refused this delivery — check its scopes (api, write_repository) and the owner's rights on the project (${c.message})`;
    } else if (c.code === "auth" && wi != null && wi.state === "delivering") {
      if (fingerprint != null) {
        return Demote_(it, n, `delivery auth: ${c.message}`, [
          ...writes,
          { type: "egress_token_state", state: "rejected", fingerprint, reason: Err_(c.message) },
        ]);
      }
    }
    const first = Date.parse(it.first_attempt_at ?? it.at);
    const walled = n >= WALL_MIN_ATTEMPTS && Number.isFinite(first) && Date.parse(now()) - first >= prep_wall_ms;
    if (wi == null || wi.state !== "delivering") {
      Commit_(`intent:${it.intent_id}:outcome:${n}`, [...writes, { type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(`work item is ${wi?.state ?? "missing"}`) }]);
      return { intent_id: it.intent_id, outcome: "done" };
    }
    if (!c.permanent && !walled) return Demote_(it, n, `delivery ${c.code}: ${c.message}`, writes);
    const approval_id = mint_approval();
    Commit_(`intent:${it.intent_id}:outcome:${n}`, [
      ...writes,
      {
        type: "approval_opened",
        approval_id,
        kind: "wi_deliver_failed",
        request_id: wi.request_id,
        binding: { request_id: wi.request_id, work_item_id: wi.work_item_id, error: Err_(`${c.code}: ${c.message}`) },
        options: ApprovalOptions("wi_deliver_failed").map((choice) => ({ choice })),
      },
      { type: "intent_state", intent_id: it.intent_id, to: "done", reason: Err_(`handed to the owner: ${c.code}`) },
    ]);
    return { intent_id: it.intent_id, outcome: "approval", approval_id, code: c.code };
  }

  return { wi_prepare: PlanWiPrepare_, wi_spawn: PlanWiSpawn_, wi_input: PlanWiInput_, wi_follow_up: PlanWiFollowUp_, gl_deliver: PlanGlDeliver_ };
}
