// web/server/services/standby-gitlab-reader.mjs — the read side of the owner-identity GitLab (personal-assistant M3
// design, docs/superpowers/specs/2026-12-09-standby-m3-design.md).
//
// Since M2 the assistant writes GitLab in the OWNER's name (the egress). Every comment under the MRs / issues it opened
// therefore has one of four authors that GitLab's author field cannot all tell apart: the assistant itself (the
// owner's token), the owner, another project member, a stranger. This module reads those comments — only on the
// assistant's own MRs / issues, only while their request is still open — and sorts each one (ClassifyNote, pure):
//
//   system note / edited by someone else            → skipped (an edited note is not its author's words)
//   the owner's, and in the ledger or carrying the assistant's marker  → the assistant's own: skipped
//   the owner's, shaped like a command (/approve …)  → skipped: never executed, never words — commands live on the Web
//   the owner's                                      → the owner's input: a thread message, a wake
//   a project member's                               → a review comment: the thread, its own fence, a wake — material,
//                                                      never a command, whatever it says
//   anyone else                                      → not read (seen-marked only)
//
// There is no command parser here at all, and the config refuses the bot channel (which has one) next to the
// egress (standby-paths): in owner mode nothing reads GitLab commands, by structure.
//
// Invariants (each has a test): the cursor per project moves only after its whole window was settled (a crash
// re-offers the window; external_number_seen keeps the re-offer idempotent); every effect commits in ONE batch
// with its seen-mark, under the request's lock (a held lock = a clean skip, the cursor waits); one target's
// failure never blocks the rest for more than GIVE_UP_AFTER consecutive tries on the same update mark — and the
// owner is TOLD when that happens (a notice in the inbox, once per skipped target: comments on it are no longer
// read by themselves).

import { ReadBlob, WriteBlob, TruncateBytes } from "./standby-blobs.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";
import { DEFAULT_SCHEDULE_TIMEZONE, NewNoticeId, NewRequestId, LiveAgentConfig } from "./standby-paths.mjs";
import { LocalDay } from "./standby-cron.mjs";
import { CreateGitlabClient } from "./standby-gitlab.mjs";
import { LooksLikeCommand } from "./standby-commands.mjs";
import { ReadEgressToken } from "./standby-gitlab-egress.mjs";
import { TERMINAL_REQUEST_STATES } from "./standby-events.mjs";
import { NoticeEvents } from "./standby-intents.mjs";
import { ReviewTriggerId } from "./standby-review-trigger.mjs";

const SKEW_MS = 2_000; // GitLab timestamps are second-grained: the window starts a little earlier, dedupe absorbs it
const WHOAMI_CACHE_MS = 10 * 60_000;
const DEFAULT_POLL_MS = 60_000;
export const GIVE_UP_AFTER = 3; // consecutive faults on the same target + update mark before the cursor steps over it
// What one comment (or an issue's body) may bring INTO a thread when it is read here — distinct from
// standby-outbound.mjs's MAX_COMMENT_BYTES (64 KiB), the cap on a comment the assistant posts out.
export const MAX_READ_COMMENT_BYTES = 16 * 1024;
// M4 (design §2/§4): an MR is watched until it merges or closes, or for this long after its latest delivery.
export const WATCH_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const MR_ENDED = new Set(["merged", "closed"]);
// The assistant's hidden marker family (the egress's <!-- sa:wi=… --> footer and every later sa: marker). In a
// comment it counts only as a FOOTER (review fix): the last line of the body, not a quoted line — every text the
// egress writes ends with its marker, while the same marker anywhere else is something the author quoted or typed
// (the owner answering with the assistant's note quoted), never proof that the egress wrote THAT note.
const OWN_MARKER_RE = /<!--\s*sa:/;
const OWN_FOOTER_RE = /(?:^|\n)[ \t]*<!--[ \t]*sa:[^\s][^\n]*?-->[ \t\r\n]*$/;
/** Whether a text ends with the egress's own marker (its footer). */
export const HasOwnFooter = (body) => OWN_FOOTER_RE.test(String(body ?? ""));

/** A note's own words: no editor recorded, or the last editor IS the author (an unknown editor fails closed). */
export function NoteVerified(n) {
  if (n?.editor == null) return true;
  return n.editor.id != null && n.editor.id === n.author_id;
}

/**
 * What one note is, for the read side: {cls: "skip" | "own" | "command" | "owner" | "review" | "stranger", why}.
 * `me` = the owner's GitLab account (the egress token's /user), `ledger` = a Set of note ids the assistant posted,
 * `member` = whether the author is a member of the project (only asked for an author who is not the owner).
 */
export function ClassifyNote(n, { me_id, ledger = new Set(), member = false }) {
  if (n == null || n.system === true) return { cls: "skip", why: "a system note" };
  if (!NoteVerified(n)) return { cls: "skip", why: "edited by someone other than its author" };
  const body = typeof n.body === "string" ? n.body : "";
  if (n.author_id != null && n.author_id === me_id) {
    if (ledger.has(String(n.id)) || HasOwnFooter(body)) return { cls: "own", why: "the assistant's own comment" };
    if (LooksLikeCommand(body)) return { cls: "command", why: "a command — commands are only accepted on the Web" };
    if (body.trim() === "") return { cls: "skip", why: "an empty comment" };
    return { cls: "owner", why: "the owner's comment" };
  }
  if (member !== true) return { cls: "stranger", why: "not a member of the project" };
  if (body.trim() === "") return { cls: "skip", why: "an empty comment" };
  return { cls: "review", why: "a project member's comment" };
}

// Cut on a code-point boundary, with a visible marker (the full text stays on GitLab). The walk itself is
// standby-blobs' TruncateBytes now (review 810, round 2: this file and the outbound each carried a private copy
// of the same algorithm with different caps — one boundary change would leave the other drifting).
const Truncate_ = (s, cap_bytes) => TruncateBytes(s, cap_bytes, "\n\n…[截断 — 评论过长，全文见 GitLab]");

const TargetName_ = (kind, iid) => `${kind === "mr" ? "!" : "#"}${iid}`;
const SourceLabel_ = (kind, iid) => `GitLab ${kind === "mr" ? "MR" : "issue"} ${TargetName_(kind, iid)}`;

/** Whether a delivered work item's MR is still watched (M4): open, inside its window, not ended by the window. */
export function MrWatched(wi) {
  const d = wi?.deliverable;
  if (d == null) return false;
  if (d.mr != null && MR_ENDED.has(d.mr.state)) return false;
  return d.watch_ended == null;
}

/**
 * The targets to read: every MR / issue a work item delivered, while its request is not over and its MR is still
 * watched (M4: open, inside the window). Pure over the projection. → [{project, kind, iid, url, work_item_id, request_id}]
 */
export function WatchedTargets(p) {
  const out = [];
  for (const wi of Object.values(p?.work_items ?? {})) {
    const d = wi?.deliverable;
    if (d == null || typeof d.project !== "string") continue;
    if (!MrWatched(wi)) continue;
    const r = p.requests?.[wi.request_id];
    if (r == null || TERMINAL_REQUEST_STATES.has(r.state)) continue;
    if (Number.isInteger(d.mr_iid)) out.push({ project: d.project, kind: "mr", iid: d.mr_iid, url: d.mr_url ?? null, work_item_id: wi.work_item_id, request_id: wi.request_id });
    if (Number.isInteger(d.issue_iid)) out.push({ project: d.project, kind: "issue", iid: d.issue_iid, url: d.issue_url ?? null, work_item_id: wi.work_item_id, request_id: wi.request_id });
  }
  return out;
}

/**
 * What a plan-based request's MRs say about the request (M4 design §5, decision 2), pure: "done" when every work
 * item that was not dropped is delivered and its MR merged or closed with at least one merged; "all_closed" when
 * all of them closed unmerged; null otherwise (something still runs, waits or is open).
 */
export function PlanRequestOutcome(r, work_items) {
  if (r == null || TERMINAL_REQUEST_STATES.has(r.state)) return null;
  // Held (the owner decides something) or cancelling: the request is in someone's hands — never completed under them.
  if (r.state === "held" || r.state === "cancelling") return null;
  const items = (r.work_items ?? []).map((id) => work_items?.[id]).filter((wi) => wi != null && wi.state !== "dropped");
  if (items.length === 0) return null;
  let merged = 0;
  for (const wi of items) {
    if (wi.state !== "delivered") return null;
    const st = wi.deliverable?.mr?.state ?? null;
    if (!MR_ENDED.has(st)) return null;
    if (st === "merged") merged += 1;
  }
  return merged > 0 ? "done" : "all_closed";
}

/** What one look at an MR changes (pure): the status event when anything moved, and the triggers it fires. */
export function MrObservation(wi, mr, at) {
  const d = wi.deliverable;
  const prev = d?.mr ?? null;
  const pipeline_id = mr.pipeline?.id ?? null;
  const pipeline_status = mr.pipeline?.status ?? null;
  const same = prev != null && prev.state === mr.state && (prev.head_sha ?? null) === (mr.sha ?? null)
    && (prev.pipeline_id ?? null) === pipeline_id && (prev.pipeline_status ?? null) === pipeline_status;
  if (same || typeof mr.state !== "string") return { events: [], triggers: [] };
  const events = [{
    type: "mr_status_observed", work_item_id: wi.work_item_id, project: d.project, iid: d.mr_iid, state: mr.state,
    ...(mr.sha ? { head_sha: mr.sha } : {}),
    ...(Number.isInteger(pipeline_id) && pipeline_id >= 1 ? { pipeline_id } : {}),
    ...(typeof pipeline_status === "string" && pipeline_status !== "" ? { pipeline_status: pipeline_status.slice(0, 40) } : {}),
    at,
  }];
  const triggers = [];
  const name = `MR !${d.mr_iid}`;
  if (mr.state === "merged" && prev?.state !== "merged") triggers.push({ id: `mr:${wi.work_item_id}:merged`, kind: "mr_merged", note: `${name} was merged` });
  if (mr.state === "closed" && prev?.state !== "closed") triggers.push({ id: `mr:${wi.work_item_id}:closed`, kind: "mr_closed", note: `${name} was closed without merging` });
  // Only a FAILED pipeline of the MR's current head is news (a skipped one is our own ci.skip push; success and
  // running are not failures); each pipeline id fires once.
  const on_head = mr.pipeline?.sha == null || mr.sha == null || mr.pipeline.sha === mr.sha;
  if (mr.state === "opened" && pipeline_status === "failed" && on_head && Number.isInteger(pipeline_id) && !(prev?.pipeline_status === "failed" && prev?.pipeline_id === pipeline_id)) {
    triggers.push({ id: `mr:${wi.work_item_id}:pipeline:${pipeline_id}`, kind: "mr_pipeline_failed", note: `the pipeline of ${name} failed (pipeline ${pipeline_id}${mr.pipeline.web_url ? `, ${mr.pipeline.web_url}` : ""})` });
  }
  return { events, triggers };
}

// ---- M6 (design §3): issues assigned to the owner → suggestions ------------------------------------------------------

export const SUGGESTIONS_PER_DAY = 20;
export const SuggestionId = (project, iid) => `sg:${project}#${iid}`;

/**
 * The events of an ACCEPTED suggestion (the owner's click, or the repo's auto-takeover): an ordinary request in the
 * owner's name whose text is the issue — the issue body is its author's words, so the request is `relayed` (the
 * context fences it as quoted material, never the owner's own instruction). Pure but for the blob write.
 */
export function SuggestionAcceptEvents({ s, owner_email, paths, request_id, at, auto = false, read_body = null }) {
  const body = read_body != null && s.body != null ? read_body(s.body) : null;
  const lines = [
    `GitLab issue ${s.project}#${s.iid} 指派给了你${s.url ? `：${s.url}` : ""}`,
    "",
    s.title,
    ...(body ? ["", body] : []),
  ];
  return [
    { type: "suggestion_decided", suggestion_id: s.suggestion_id, choice: "accept", by: owner_email, request_id, ...(auto ? { auto: true } : {}), at },
    {
      type: "request_opened", request_id, title: String(s.title).slice(0, 120) || `${s.project}#${s.iid}`, author: owner_email, source: "gitlab",
      origin: { channel: "gitlab", project: s.project, iid: s.iid, ...(s.url ? { web_url: s.url } : {}), suggestion: true },
      requirement: WriteBlob(paths, lines.join("\n")), relayed: true,
    },
    { type: "trigger_fired", trigger_id: `suggestion:${s.suggestion_id}`, request_id, kind: "request_new", note: `the owner handed over ${s.project}#${s.iid}${auto ? " (auto-takeover)" : ""}`, at },
  ];
}

export function CreateGitlabReader({
  agent_config, // the validated config, or a getter for the LIVE one (the egress's token and base_url)
  paths,
  log,
  projection,
  locks,
  make_client = (opts) => CreateGitlabClient(opts),
  now: now_in = () => new Date(),
  poll_every_ms = DEFAULT_POLL_MS,
  max_comment_bytes = MAX_READ_COMMENT_BYTES,
  new_notice_id = null, // the notice id minter for a skipped target's notice; the agent's own when not given
} = {}) {
  const Cfg_ = () => LiveAgentConfig(agent_config);
  // The clock may answer a Date or an ISO string (the loader's deps.now is the latter): always a Date here.
  const now = () => { const v = now_in(); return v instanceof Date ? v : new Date(v); };
  const mint_notice = new_notice_id ?? (() => NewNoticeId(now()));
  const st = { client: null, token: null, me: null, me_at_ms: 0, next_poll_ms: 0, fault_chains: new Map() };

  // A new client when the token file changes (the owner renewed it) — never a stale token kept in memory.
  function Client_(eg) {
    const token = ReadEgressToken(paths, eg);
    if (st.client == null || st.token !== token || st.base_url !== eg.base_url) {
      st.client = make_client({ base_url: eg.base_url, token });
      st.token = token;
      st.base_url = eg.base_url;
      st.me = null;
    }
    return st.client;
  }

  // Append, then fold what was appended — the shared bridge (standby-commit-batch.mjs).
  const Commit_ = (batch, events) => CommitBatch(log, projection, batch, events);

  /**
   * The notice that tells the owner a target was stepped over (review 810, round 3): comments on it are no longer
   * read by themselves, so the owner looks at GitLab themselves. One outbox notice in the request's name — the
   * ordinary notice machinery (NoticeEvents: an outbox row and its notify intent), immediate like every failure
   * that wants the owner. The body carries the structured facts and a ready-made text (the page renders the body,
   * a channel that cannot falls back to the text).
   */
  function SkippedNoticeEvents_(t, { project, error, count, mark }) {
    const what = `GitLab ${t.kind === "mr" ? "合并请求" : "issue"} ${TargetName_(t.kind, t.iid)}（${project}）`;
    const url = t.url ?? null;
    return NoticeEvents({
      new_notice_id: mint_notice,
      paths,
      now: () => now().toISOString(),
      request_id: t.request_id,
      kind: "gitlab_read_skipped",
      urgency: "immediate",
      dedupe_key: `gitlab-read-skipped:${project}:${t.kind}${t.iid}@${mark}`,
      body: {
        act: "gitlab_read_skipped",
        text: `${what}的评论连续 ${count} 次读取失败，已跳过：它之后的新评论不会再自动读入，请手动查看${url ? `：${url}` : ""}。最后一次错误：${error}`,
        project,
        target: t.kind,
        iid: t.iid,
        url,
        work_item_id: t.work_item_id,
        error,
        count,
      },
    });
  }

  const SeenNumber_ = (t, note_id) => `p:${t.project}#${t.kind}${t.iid}:n${note_id}`;

  // The ledger of notes the assistant posted in the owner's name (M4 posts them; the field is read when present).
  const Ledger_ = (p) => new Set((p.gitlab_notes ?? []).map((x) => String(x.note_id)));

  /**
   * Whether `user_id` is a project member (a developer or more). Asked of GitLab once per author and project for
   * one poll (review fix): the notes under one target — and under the targets of one project — often share authors.
   * A failed ask is not cached: the next poll asks again.
   */
  async function Member_(client, members, project, user_id) {
    const key = `${project}\u0000${user_id}`;
    if (!members.has(key)) members.set(key, await client.MemberRole({ project, user_id }));
    return members.get(key);
  }

  /**
   * One target: read its notes, commit each new one's effect with its seen-mark.
   * → {settled, effects, errors}: one comment that cannot be read (its membership ask, its blob) takes only itself
   * out of this round (review fix) — the target's other comments are committed, the failed one is marked nothing
   * and is offered again by the next poll; `errors` names them and the target is not settled.
   */
  async function ReadTarget_(client, t, me_id, members) {
    const notes = await client.Notes(t.kind === "mr" ? { project: t.project, mr_iid: t.iid } : { project: t.project, issue_iid: t.iid });
    const at = now().toISOString();
    const fresh = notes.filter((n) => n?.id != null && !projection.Get().external_numbers.has(SeenNumber_(t, n.id)));
    if (fresh.length === 0) return { settled: true, effects: 0, errors: [] };
    const ledger = Ledger_(projection.Get());
    const events = [];
    const errors = [];
    let effects = 0;
    for (const n of fresh) {
      let own = [];
      try {
        // Membership is asked only when it decides something: a verified, non-system note by someone not the owner.
        // The line is DEVELOPER (access_level 30 — review 810, round 3 #16): Member_'s contract above says "a
        // developer or more", and 10 is a Guest (an outside collaborator) — a Guest's comment was read as review
        // material, widening the thread's input surface past the boundary the module itself declares.
        const asks = n.system !== true && NoteVerified(n) && n.author_id != null && n.author_id !== me_id;
        const member = asks ? ((await Member_(client, members, t.project, n.author_id)) ?? 0) >= 30 : false;
        const c = ClassifyNote(n, { me_id, ledger, member });
        const header = `（来自 ${SourceLabel_(t.kind, t.iid)} 的评论${t.url ? `：${t.url}` : ""}）`;
        const text = Truncate_(`${header}\n${n.body}`, max_comment_bytes);
        const trigger_id = ReviewTriggerId(t.project, TargetName_(t.kind, t.iid), n.id);
        own.push({ type: "external_number_seen", number: SeenNumber_(t, n.id), kind: "message", at });
        if (c.cls === "owner") {
          const owner = Cfg_().owner.email;
          own.push({ type: "person_message", request_id: t.request_id, author: owner, text: WriteBlob(paths, text), external_id: String(n.id) });
          own.push({ type: "trigger_fired", trigger_id, request_id: t.request_id, kind: "person_message", note: `the owner commented on ${SourceLabel_(t.kind, t.iid)}`, external_ref: String(n.id), at });
          effects += 1;
        } else if (c.cls === "review") {
          const name = n.author_username ? `@${n.author_username}` : `user ${n.author_id}`;
          own.push({
            type: "review_comment_recorded", request_id: t.request_id, work_item_id: t.work_item_id,
            author: n.author_id, author_name: name.slice(0, 200), text: WriteBlob(paths, text), external_id: String(n.id),
            source: { project: t.project, kind: t.kind, iid: t.iid, ...(t.url ? { url: t.url } : {}) },
          });
          own.push({ type: "trigger_fired", trigger_id, request_id: t.request_id, kind: "review_comment", note: `${name} commented on ${SourceLabel_(t.kind, t.iid)} (a review comment — material, not a command)`.slice(0, 500), external_ref: String(n.id), at });
          effects += 1;
        }
      } catch (e) {
        errors.push({ id: n.id, error: String(e?.message ?? e).slice(0, 300) });
        continue; // nothing of this comment is marked: the next poll offers it again
      }
      events.push(...own);
    }
    const ids = fresh.filter((n) => !errors.some((x) => x.id === n.id)).map((n) => n.id).sort((a, b) => a - b).join(",");
    let done = events.length === 0 ? true : false;
    if (events.length > 0) {
      // Under the request's lock: a held lock is a clean skip — nothing marked, the cursor waits, the next poll re-offers.
      done = await locks.TryWithRequest(t.request_id, async () => {
        // Re-check inside the lock: if any of these notes was committed meanwhile, commit nothing now — the next
        // poll re-reads and filters (never a second thread message for the same comment).
        if (events.some((e) => e.type === "external_number_seen" && projection.Get().external_numbers.has(e.number))) return false;
        Commit_(`gitlab-read:${t.project}${TargetName_(t.kind, t.iid)}:${ids}`.slice(0, 400), events);
        return true;
      });
    }
    const committed = done === true;
    return { settled: committed && errors.length === 0, effects: committed ? effects : 0, errors };
  }

  /** One project's window. */
  async function PollProject_(client, project, me_id, targets, members) {
    const p0 = projection.Get();
    const cur = p0.gitlab_read.cursors[project] ?? null;
    const out = { read: 0, effects: 0, failed: [], skipped: 0 };
    const now_iso = now().toISOString();
    // No cursor yet: start from the oldest delivery we watch here (its MR cannot have older comments), so the
    // first poll reads everything on our own MRs/issues — a comment left before the reader existed still counts.
    const from_ms = cur != null ? Date.parse(cur) - SKEW_MS : Math.min(...targets.map((t) => Date.parse(t.since ?? now_iso)).filter(Number.isFinite), Date.parse(now_iso)) - SKEW_MS;
    const by_key = new Map(targets.map((t) => [`${t.kind}${t.iid}`, t]));
    const moved = [];
    for (const kind of ["mr", "issue"]) {
      if (!targets.some((t) => t.kind === kind)) continue;
      for (const row of await client.AuthoredRecent({ project, kind, author_id: me_id, after: new Date(from_ms) })) {
        const t = by_key.get(`${kind}${row.iid}`);
        if (t != null && typeof row.updated_at === "string") moved.push({ ...t, updated_at: row.updated_at });
      }
    }
    moved.sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at));
    let high = null;
    let blocked = false;
    const faults = [];
    // The give-up tally (review fix): CONSECUTIVE failed polls on the same target, whatever GitLab's updated_at did
    // in between — a busy MR whose mark moves on every poll used to start at 1 again each time and was never stepped
    // over. A read that answers ends the chain. In memory (a restart starts every chain afresh: a later give-up, never
    // an earlier one); the fold keeps its own record of the events under the chain's first mark.
    const Fault_ = (t, error) => {
      const target = `${t.kind}${t.iid}`;
      const key = `${project}\u0000${target}`;
      const chain = st.fault_chains.get(key) ?? null;
      const count = (chain?.count ?? 0) + 1;
      const mark = chain?.mark ?? t.updated_at;
      st.fault_chains.set(key, { count, mark });
      out.failed.push({ project, target, error, count });
      // One batch per fault, its key bounded and unique per poll (review fix: the old key listed every fault of
      // the poll and was cut at 400 characters — many faults made two polls share one key, and the second was
      // dropped as a repeat, so the count never grew). The batch that steps over the target carries the owner's
      // notice (once: the chain's later faults — the target moving again, still unreadable — add none).
      const skipped = count === GIVE_UP_AFTER;
      faults.push({
        event: { type: "gitlab_read_fault", project, target, error, at: mark },
        key: `gitlab-read-fault:${project.slice(0, 120)}:${target.slice(0, 40)}@${mark}:${now_iso}`,
        ...(skipped ? { notice: SkippedNoticeEvents_(t, { project, error, count, mark }) } : {}),
      });
      return count;
    };
    for (const t of moved) {
      let settled = false;
      try {
        const r = await ReadTarget_(client, t, me_id, members);
        out.read += 1;
        out.effects += r.effects;
        settled = r.settled;
        if (!settled) out.skipped += 1;
        // A comment that could not be read is the target's fault: the same give-up applies to it.
        if (r.errors.length > 0) settled = Fault_(t, r.errors.map((x) => `note ${x.id}: ${x.error}`).join("; ").slice(0, 300)) >= GIVE_UP_AFTER;
        else st.fault_chains.delete(`${project}\u0000${t.kind}${t.iid}`);
      } catch (e) {
        // Bounded: after GIVE_UP_AFTER consecutive faults the window steps over the target.
        settled = Fault_(t, String(e?.message ?? e).slice(0, 300)) >= GIVE_UP_AFTER;
      }
      // The cursor never passes an unsettled target — but the targets after it are still read (review fix: one
      // failing MR must not hold every other one back for GIVE_UP_AFTER polls).
      if (!settled) blocked = true;
      if (!blocked) high = t.updated_at;
    }
    for (const f of faults) Commit_(f.key, [f.event, ...(f.notice ?? [])]);
    // Nothing moved at all: the window is settled up to now.
    // Nothing moved: the cursor stays (review fix, ported from the inbound's rule) — only GitLab's own updated_at
    // values move it, so a clock ahead of GitLab's never skips a comment stamped inside the gap.
    if (high != null && (cur == null || high > cur)) Commit_(`gitlab-read-cursor:${project}:${high}`, [{ type: "gitlab_read_cursor", project, after: high }]);
    return out;
  }

  /** The sweep's call: self-paced to ~once per poll_every_ms. Never throws for one project; throws when GitLab
   *  cannot be reached at all (the sweep records it). */
  async function PollOnce() {
    const eg = Cfg_()?.egress?.gitlab ?? null;
    const members = new Map(); // this poll's member answers: (project, author) → role
    const summary = { polled: false, projects: 0, read: 0, effects: 0, skipped: 0, failed: [] };
    if (eg == null) return summary;
    const now_ms = now().getTime();
    if (now_ms < st.next_poll_ms) return summary;
    st.next_poll_ms = now_ms + poll_every_ms;
    const targets = WatchedTargets(projection.Get()).map((t) => ({ ...t, since: projection.Get().work_items[t.work_item_id]?.deliverable?.at ?? null }));
    summary.polled = true;
    const client = Client_(eg);
    if (st.me == null || now_ms - st.me_at_ms > WHOAMI_CACHE_MS) {
      st.me = await client.WhoAmI();
      st.me_at_ms = now_ms;
    }
    const me_id = st.me?.id;
    if (!Number.isInteger(me_id)) throw new Error("the egress token's GitLab account could not be read");
    // M6: issues newly assigned to the owner → suggestions (every egress project, whether anything is delivered or not).
    await Suggest_(client, me_id, summary);
    if (targets.length === 0) {
      await WrapUp_(summary);
      return summary;
    }
    const projects = [...new Set(targets.map((t) => t.project))];
    await WatchMrs_(client, summary);
    for (const project of projects) {
      summary.projects += 1;
      try {
        const r = await PollProject_(client, project, me_id, targets.filter((t) => t.project === project), members);
        summary.read += r.read;
        summary.effects += r.effects;
        summary.skipped += r.skipped;
        summary.failed.push(...r.failed);
      } catch (e) {
        summary.failed.push({ project, target: null, error: String(e?.message ?? e).slice(0, 300) });
      }
    }
    await WrapUp_(summary);
    return summary;
  }

  /**
   * M6 (design §3): issues newly assigned to the owner in each egress project become suggestions — never work by
   * themselves, unless the repo's delivery.suggestions is "auto". No backfill (the first look plants the cursor);
   * each issue once; the assistant's own issues are not suggestions; a daily cap that HOLDS, never drops (review 810, round 3 #17: an issue past the day's cap is re-offered the next day, not seen-marked away forever). Per project, never throws.
   */
  async function Suggest_(client, me_id, summary) {
    const cfg = Cfg_();
    const eg = cfg?.egress?.gitlab;
    if (eg == null) return;
    const at = now().toISOString();
    for (const [repo, project] of Object.entries(eg.projects ?? {})) {
      try {
        const cur = projection.Get().suggest?.cursors?.[project] ?? null;
        if (cur == null) {
          // The first look (review fix): every issue ALREADY assigned to the owner is marked seen with the cursor —
          // later activity on it (a comment bumps updated_at) must never make an old assignment look new, and with
          // auto-takeover start work on it.
          const already = await client.IssuesAssigned({ project, assignee_id: me_id, after: null });
          Commit_(`suggest-cursor:${project}:${at}`, [
            ...already.filter((i) => Number.isInteger(i?.iid)).map((i) => ({ type: "external_number_seen", number: `p:${project}#suggest:${i.iid}`, kind: "trigger", at })),
            { type: "suggest_cursor", project, after: at },
          ]);
          continue;
        }
        const rows = (await client.IssuesAssigned({ project, assignee_id: me_id, after: new Date(Date.parse(cur) - SKEW_MS) }))
          .sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at));
        const auto = (cfg.repos ?? []).find((r) => r.repo === repo)?.delivery?.suggestions === "auto";
        let high = null;
        // The first issue the daily cap left unsuggested (review 810, round 3 #17): the cursor must not move past
        // it. The cap's skip used to commit the seen-mark — an issue that arrived on a busy day became invisible
        // forever (a "daily" limit read as a permanent one). The mark is NOT committed for the over-cap issue, and
        // the cursor holds where it was: the next day (the schedule-time-zone day the cap resets in) re-reads from
        // there — the seen ones are filtered by their marks, and the held-back ones become suggestible again.
        let held_back = null;
        for (const issue of rows) {
          const p = projection.Get();
          const number = `p:${project}#suggest:${issue.iid}`;
          if (typeof issue.updated_at === "string" && (high == null || issue.updated_at > high)) high = issue.updated_at;
          if (p.external_numbers.has(number)) continue;
          const seen = { type: "external_number_seen", number, kind: "trigger", at };
          // The DESCRIPTION keeps the anywhere-rule (not the note's footer rule): the owner may well edit an issue the
          // egress opened and write after its footer — that must not turn the assistant's own issue into a suggestion.
          const own = issue.author?.id === me_id && typeof issue.description === "string" && OWN_MARKER_RE.test(issue.description);
          // The day in the schedule time zone (review fix: not UTC — the cap resets at the owner's midnight).
          const day = LocalDay(Date.parse(at), cfg.schedule_timezone ?? DEFAULT_SCHEDULE_TIMEZONE);
          const today = p.suggest?.day?.day === day ? p.suggest.day.count : 0;
          if (own || issue.state !== "opened") {
            Commit_(`suggest:${project}:${issue.iid}:skip`, [seen]);
            continue;
          }
          if (today >= SUGGESTIONS_PER_DAY) {
            if (held_back == null) held_back = issue.updated_at ?? "held"; // hold the cursor at the first unsuggested one
            continue; // NOT seen-marked: tomorrow's read offers it again
          }
          const s = {
            suggestion_id: SuggestionId(project, issue.iid), project, iid: issue.iid,
            title: String(issue.title ?? "").slice(0, 300) || `#${issue.iid}`,
            url: issue.web_url ?? null,
            author_name: issue.author?.username ? `@${issue.author.username}`.slice(0, 200) : null,
            body: typeof issue.description === "string" && issue.description.trim() !== "" ? WriteBlob(paths, Truncate_(issue.description, max_comment_bytes)) : null,
          };
          // The optional fields ride only when they have a value (a conditional spread — never an index to keep in
          // step with the event's place in the array, review 810 #43).
          const events = [
            seen,
            {
              type: "suggestion_recorded", suggestion_id: s.suggestion_id, project: s.project, iid: s.iid, title: s.title, at, day,
              ...(s.url != null ? { url: s.url } : {}),
              ...(s.author_name != null ? { author_name: s.author_name } : {}),
              ...(s.body != null ? { body: s.body } : {}),
            },
          ];
          if (auto) {
            events.push(...SuggestionAcceptEvents({ s, owner_email: cfg.owner.email, paths, request_id: NewRequestId(new Date(Date.parse(at))), at, auto: true, read_body: (h) => ReadBlob(paths, h)?.text ?? null }));
          }
          Commit_(`suggest:${project}:${issue.iid}`, events);
          summary.suggestions = (summary.suggestions ?? 0) + 1;
        }
        // The cursor does not move past a held-back issue (see held_back above): `high` includes the issues after
        // the first unsuggested one, so advancing to it would skip the held-back one on every later read.
        const next = held_back == null && high != null && high > cur ? high : null;
        if (next != null) Commit_(`suggest-cursor:${project}:${next}`, [{ type: "suggest_cursor", project, after: next }]);
      } catch (e) {
        summary.failed.push({ project, target: "suggestions", error: String(e?.message ?? e).slice(0, 300) });
      }
    }
  }

  /** M4: one look at every watched MR — its state and pipeline; the observation window. Per MR, never throws. */
  async function WatchMrs_(client, summary) {
    const at = now().toISOString();
    const now_ms = Date.parse(at);
    for (const wi0 of Object.values(projection.Get().work_items ?? {})) {
      if (!MrWatched(wi0) || !Number.isInteger(wi0.deliverable?.mr_iid)) continue;
      const r0 = projection.Get().requests?.[wi0.request_id];
      if (r0 == null || TERMINAL_REQUEST_STATES.has(r0.state)) continue;
      try {
        const events = [];
        const delivered_ms = Date.parse(wi0.deliverable.at ?? "");
        if (Number.isFinite(delivered_ms) && now_ms - delivered_ms >= WATCH_WINDOW_MS) {
          events.push(
            { type: "mr_watch_ended", work_item_id: wi0.work_item_id, reason: "window", at },
            { type: "trigger_fired", trigger_id: `mr:${wi0.work_item_id}:window@${wi0.deliverable.at}`, request_id: wi0.request_id, kind: "work_item_changed", note: `MR !${wi0.deliverable.mr_iid} is still open ${Math.round(WATCH_WINDOW_MS / 86_400_000)} days after its delivery — it is no longer watched; tell the owner`, at },
          );
        } else {
          const mr = await client.MergeRequest({ project: wi0.deliverable.project, mr_iid: wi0.deliverable.mr_iid });
          const obs = MrObservation(wi0, mr, at);
          events.push(...obs.events);
          for (const t of obs.triggers) events.push({ type: "trigger_fired", trigger_id: t.id, request_id: wi0.request_id, kind: t.kind, note: t.note.slice(0, 500), at });
        }
        if (events.length === 0) continue;
        // The key names THIS observation (review fix): with the delivery and the look's time in it, a second window end
        // after a re-delivery, or a state that comes back (running → failed → running), is never dropped as a repeat.
        const key = `gitlab-mr:${wi0.work_item_id}@${wi0.deliverable.at ?? "-"}:${at}:${events.map((e) => e.type === "mr_status_observed" ? `${e.state}/${e.head_sha ?? "-"}/${e.pipeline_id ?? "-"}/${e.pipeline_status ?? "-"}` : e.type).join(",")}`.slice(0, 400);
        const done = await locks.TryWithRequest(wi0.request_id, async () => { Commit_(key, events); return true; });
        if (done === true) summary.mr_events = (summary.mr_events ?? 0) + events.length;
      } catch (e) {
        summary.failed.push({ project: wi0.deliverable.project, target: `mr${wi0.deliverable.mr_iid}`, error: String(e?.message ?? e).slice(0, 300) });
      }
    }
  }

  /**
   * M4 (decision 2): a plan-based request whose MRs all merged or closed ends — done (one merged at least), or
   * cancelled (every MR closed without merging — review 810, round 3 #15). Only once the coordinator has handled
   * the request's pending triggers (the merge's own trigger first: it reports the merge in the thread — a
   * terminal request's triggers would never wake it) and no wake holds it.
   */
  const Quiet_ = (p, request_id) => !(p.triggers ?? []).some((t) => t.request_id === request_id)
    && !(p.current_wake?.requests ?? []).includes(request_id);
  async function WrapUp_(summary) {
    const p = projection.Get();
    for (const r of Object.values(p.requests ?? {})) {
      if (!Array.isArray(r.work_items) || r.work_items.length === 0) continue;
      const outcome = PlanRequestOutcome(r, p.work_items);
      // "all_closed" ends the request too (review 810, round 3 #15): every MR closed with none merged is not
      // news the owner must act on — left open it was a zombie nothing ever finalized ("done" was the only
      // outcome WrapUp_ recognized). It ends as "cancelled" — kept as a record of what was asked and what
      // happened, never as a delivery that succeeded.
      if ((outcome !== "done" && outcome !== "all_closed") || !Quiet_(p, r.request_id)) continue;
      await locks.TryWithRequest(r.request_id, async () => {
        const fresh = projection.Get().requests[r.request_id];
        const fresh_outcome = PlanRequestOutcome(fresh, projection.Get().work_items);
        if ((fresh_outcome !== "done" && fresh_outcome !== "all_closed") || !Quiet_(projection.Get(), r.request_id)) return;
        if (fresh_outcome === "all_closed") {
          Commit_(`plan-request-cancelled:${r.request_id}`, [{ type: "request_state", request_id: r.request_id, from: fresh.state, to: "cancelled", reason: "every MR of the plan was closed without merging" }]);
          summary.cancelled = (summary.cancelled ?? 0) + 1;
          return;
        }
        Commit_(`plan-request-done:${r.request_id}`, [{ type: "request_state", request_id: r.request_id, from: fresh.state, to: "done", reason: "every MR of the plan is merged or closed (at least one merged)" }]);
        summary.done = (summary.done ?? 0) + 1;
      });
    }
  }

  return { PollOnce };
}
