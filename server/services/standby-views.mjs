// web/server/services/standby-views.mjs
//
// The standby page's READ MODELS (spec §4.4 看板: 读是 projection; personal-assistant M2–M6) and the pure
// rules the config / schedule writes consult — split out of routes/standby-api.mjs, so the HTTP layer only
// admits, parses and answers. Everything here is a function of the projection, the agent's config and the
// clock: no request, no response, no log write. The blob reads resolve the texts the projection holds by
// hash (the agent's own files — the reader gate is the route's job, not the view's): asynchronous and
// once per request, through CreateBlobReader.

import { LocalDay } from "./standby-cron.mjs";
import { ScheduleFingerprint } from "./standby-schedules.mjs";
import { DEFAULT_SCHEDULE_TIMEZONE } from "./standby-paths.mjs";
import { ReadBlobAsync } from "./standby-blobs.mjs";
import { BackoffHoldsUntil, WakeGate } from "./standby-machine.mjs";
import { WorkItemSpendCapped } from "./standby-intents.mjs";
import { TERMINAL } from "./standby-fold-helpers.mjs";
import { NodeSandboxMode } from "./session-isolation.mjs";
import { TOKEN_EXPIRY_WARN_MS } from "./standby-gitlab-egress.mjs";

// ---------- config rules ---------------------------------------------------------------------------------------

// The owner is email + the channel's user number (§4.9: 主人 = email + 不可变渠道用户编号). Both are immutable
// over HTTP; "absent" and null are the same unbound state, so a config written before the number was known
// compares equal to one that omits it rather than failing the pin.
export function OwnerExternalId_(owner) {
  const v = owner?.external_id;
  return v == null ? null : String(v);
}

// What agent.json should read for `config` — byte-exact, so a retry can tell "already current" from "stale".
export function AgentJsonText_(config) {
  return JSON.stringify(config, null, 2);
}

// The fields some BOOT-TIME closure still holds: the channel sender and the inbound poller (channel), the
// inbound person gates (approvers / trusted_requesters) and the coordinator's system prompt, which lists the
// repos (repos). The model runners are NOT among them any more (personal-assistant M1): the coordinator,
// digest, extract and consolidate runners resolve the model from the live config per call
// (ResolveRunnerModel), and `effort` only ever reached the dispatched task — so a model/effort change
// takes effect on the next call and never asks for a restart. A PUT records the new config and updates rt.config, but those consumers keep the
// boot values until the agent is rebuilt — so the response says needs_restart instead of letting a change
// look applied while the old value still rules somewhere. The LIVE core (dispatch, the commit, the repo
// lookup, the tool surface — review M6 on the merged MR-A) reads rt.config at use time: a field only it
// reads (task_budget — the dispatched task's profile) takes effect at once and is NOT listed, or the answer
// would ask for a restart that changes nothing.
export const RUNTIME_BOUND_FIELDS = ["channel", "approvers", "trusted_requesters", "repos"];
export function RuntimeBoundChanged_(boot, next) {
  if (boot == null || next == null) return false;
  const pick = (c) => JSON.stringify(RUNTIME_BOUND_FIELDS.map((k) => (c[k] === undefined ? null : c[k])));
  return pick(boot) !== pick(next);
}

// The fields the dedicated-bot gate (§4.9) judges a config by: WHO the token is may not be one of the
// people the config names — the owner, an approver, a trusted requester — and the token itself is the
// channel's. A partial edit that leaves all four as they were in its base changes nothing the gate looks at.
export const BOT_IDENTITY_FIELDS = ["channel", "owner", "approvers", "trusted_requesters"];
export function BotIdentityChanged_(base, next) {
  if (base == null || next == null) return true;
  const pick = (c) => JSON.stringify(BOT_IDENTITY_FIELDS.map((k) => (c[k] === undefined ? null : c[k])));
  return pick(base) !== pick(next);
}

// The schedule state a write starts (M6 review fix): a new or resumed schedule is armed NOW, a paused one paused now,
// an edited rule re-armed now — so nothing between two ticks is missed or caught up wrongly.
export function ScheduleStateEvents_(base_list, next_list, tz, at) {
  const out = [];
  for (const n of next_list) {
    const b = base_list.find((x) => x.id === n.id) ?? null;
    const fp = ScheduleFingerprint(n, tz);
    if (n.paused) {
      if (b != null && !b.paused) out.push({ type: "schedule_paused", schedule_id: n.id, at });
    } else if (b == null || b.paused || ScheduleFingerprint(b, tz) !== fp) {
      out.push({ type: "schedule_armed", schedule_id: n.id, at, fingerprint: fp });
    }
  }
  return out;
}

// The schedule fields a page write may set (M6): only those the body names move.
export function ScheduleFields_(payload) {
  return {
    ...(payload.cron !== undefined ? { cron: payload.cron } : {}),
    ...(payload.text !== undefined ? { text: payload.text } : {}),
    ...(payload.repo !== undefined ? { repo: payload.repo === null || payload.repo === "" ? undefined : payload.repo } : {}),
    ...(payload.paused !== undefined ? { paused: payload.paused } : {}),
  };
}

// ---------- rendering (reads are the projection, §4.4 看板) ---------------------------------------------------

export { TERMINAL };

/**
 * One REQUEST's blob reader — the only way the views below read a blob (review fix, MR !810 #30). The reads are
 * asynchronous (fs/promises: the event loop stays free while a long thread or many work items render — the
 * synchronous reads froze every session's PTY output and every other request meanwhile), and each distinct
 * (hash, cap) is read ONCE per request however many views ask for it: the request detail renders a work item up
 * to three times (its row, its plan, an open approval), and each used to be its own read. `read(hash, opts)`
 * resolves {text, truncated} or null for an absent blob / a bad hash — the answer every view expects. A
 * rejected read (a real I/O error) rejects every awaiter of that hash, and the route answers 500, as before.
 */
export function CreateBlobReader(rt, { read_blob = ReadBlobAsync } = {}) {
  const memo = new Map(); // `${max_bytes}:${hash}` → the shared read
  const read = (hash, { max_bytes = 64 * 1024 } = {}) => {
    if (typeof hash !== "string" || !BLOB_HASH_RE.test(hash)) return Promise.resolve(null);
    const key = `${max_bytes}:${hash}`;
    let pending = memo.get(key);
    if (pending == null) {
      // The wire shape every view always had: {text, truncated} — the reader's own bookkeeping stays off it.
      pending = read_blob(rt.paths, hash, { max_bytes }).then((r) => (r == null ? null : { text: r.text, truncated: r.truncated === true }));
      memo.set(key, pending);
    }
    return pending;
  };
  return { read };
}
const BLOB_HASH_RE = /^[0-9a-f]{64}$/;

// M2 (personal-assistant M2 design §3, §7): a work item and a plan as the page shows them — the texts
// resolved (briefs capped), the states as folded. `read` is a CreateBlobReader's read (one per request).
export async function WorkItemView_(read, wi) {
  if (wi == null) return null;
  const [brief, report] = await Promise.all([read(wi.brief, { max_bytes: 16 * 1024 }), WorkItemReport_(read, wi.report)]);
  return {
    work_item_id: wi.work_item_id,
    plan_id: wi.plan_id,
    seq: wi.seq,
    kind: wi.kind,
    repo: wi.repo,
    title: wi.title,
    brief,
    mr_title: wi.mr_title ?? null,
    create_issue: wi.create_issue === true,
    state: wi.state,
    state_at: wi.state_at,
    reason: wi.reason ?? null,
    // M2.2: where it works, the session doing it (the page's "open session"), and what it handed back.
    branch: wi.branch ?? null,
    session_id: wi.session_id ?? null,
    report,
    // M2.3: what the delivery produced.
    deliverable: wi.deliverable == null ? null : { mr_url: wi.deliverable.mr_url, mr_iid: wi.deliverable.mr_iid, issue_url: wi.deliverable.issue_url ?? null, issue_iid: wi.deliverable.issue_iid ?? null, head_sha: wi.deliverable.head_sha },
  };
}

export async function WorkItemReport_(read, hash) {
  if (hash == null) return null;
  const blob = await read(hash, { max_bytes: 16 * 1024 });
  if (blob == null) return null;
  // (review fix) A report OVER the cap is not "no report": the page reads a distinguishable mark instead of
  // the null it renders a never-reported work item with.
  if (blob.truncated) {
    return { status: "too_large", summary: "the report is over the 16 KB cap and cannot be summarized here", needs_owner: [] };
  }
  try {
    const r = JSON.parse(blob.text);
    return { status: r.status ?? "done", summary: String(r.summary ?? ""), needs_owner: Array.isArray(r.needs_owner) ? r.needs_owner.map(String) : [] };
  } catch {
    return null;
  }
}

// M4 (design §3.1): a follow-up approval as the page shows it — what would change, on which item and MR.
export async function FollowUpView_(read, p, a) {
  const wi = p.work_items?.[a.binding?.work_item_id];
  const message = await read(a.binding?.message);
  return {
    work_item_id: a.binding?.work_item_id ?? null,
    seq: wi?.seq ?? null,
    title: wi?.title ?? null,
    mr_url: wi?.deliverable?.mr_url ?? null,
    message,
    ci: a.binding?.ci === true,
    // Review fix: commits on the branch the assistant did not deliver — what approving takes into the session.
    foreign_commits: Array.isArray(a.binding?.foreign_commits) ? a.binding.foreign_commits.slice(0, 20) : [],
  };
}

export async function PlanView_(read, p, plan_id) {
  const plan = p.plans?.[plan_id];
  if (plan == null) return null;
  const [summary, items] = await Promise.all([
    read(plan.summary, { max_bytes: 16 * 1024 }),
    Promise.all(plan.items.map((id) => WorkItemView_(read, p.work_items?.[id]))),
  ]);
  return {
    plan_id: plan.plan_id,
    request_id: plan.request_id,
    summary,
    at: plan.at,
    items: items.filter((x) => x != null),
  };
}

export async function ThreadEntry_(read, entry) {
  const out = {
    position: entry.position,
    kind: entry.kind,
    author: entry.author ?? null,
    ts: entry.ts,
  };
  for (const key of ["text", "question"]) {
    if (typeof entry[key] === "string") {
      const blob = await read(entry[key]);
      if (blob != null) out[key] = blob;
    }
  }
  if (entry.wake_id != null) out.wake_id = entry.wake_id;
  // M3: a review comment names who wrote it and where (the client labels its bubble with them).
  if (entry.kind === "review_comment") {
    if (typeof entry.author_name === "string") out.author_name = entry.author_name;
    if (entry.source != null && typeof entry.source === "object") {
      out.source = { project: entry.source.project, kind: entry.source.kind, iid: entry.source.iid, ...(typeof entry.source.url === "string" ? { url: entry.source.url } : {}) };
    }
  }
  return out;
}

// The board row also carries the request's live state that a reader cannot derive from `state` alone:
//   retry_after   (finding #4) held by its transient-abort backoff — ISO of the earliest re-wake, else null (a
//                 person's action since the abort lifts the hold at once — decision B)
//   task_stopping (finding #8) the request has ended (withdrawn, failed…) but a form-one task may still run:
//                 a task WITH an id is not yet archived (the cancel round — or the reconcile's resend — is
//                 stopping it, §4.4 已结束需求 + 活任务), or a cancel round is still in flight for a task that
//                 had no id yet (withdrawn while queued/dispatching: the round looks it up by client key).
//                 A queued request withdrawn before any task existed keeps a `current_task` with a null id
//                 forever (nothing archives it) — once its vacuous cancel settles, nothing is stopping.
//                 `cancelled` alone would read as "nothing runs any more".
export function CancelInFlight_(p, r) {
  const id = r.cancel?.intent_id;
  const it = id != null ? p.intents[id] : null;
  return it != null && (it.state === "pending" || it.state === "executing");
}

export function BoardRow_(r, cfg, now_ms, p, rt = null) {
  const retry_at = BackoffHoldsUntil(p, r, cfg, now_ms); // the planner's own rule: a human action since the abort lifts it
  return {
    // M2.4 (design §7): the request's work items that want the owner — read-time derivation (a live session's
    // output time for "stuck"); a request that ended claims nothing.
    work_items_attention: TERMINAL(r.state) ? [] : (r.work_items ?? []).flatMap((id) => {
      const wi = p.work_items?.[id];
      let a = null;
      try { a = rt?.work_items?.Attention?.(wi, { now_ms, stuck_ms: cfg.work_items?.stuck_after_ms }) ?? null; } catch { a = null; }
      return a == null ? [] : [{ work_item_id: id, seq: wi.seq, title: wi.title, session_id: wi.session_id ?? null, kind: a.kind, detail: a.detail, at: wi.state_at }];
    }),
    request_id: r.request_id,
    state: r.state,
    title: r.title,
    author: r.author,
    source: r.source,
    opened_at: r.opened_at,
    last_state_at: r.last_state_at,
    dispatch_count: r.dispatch_count,
    current_task: r.current_task == null ? null : { task_id: r.current_task.task_id },
    approvals_open: r.approvals_open,
    withdrawn: r.withdrawn === true,
    task_stopping: TERMINAL(r.state) && r.current_task != null && (r.current_task.task_id != null || CancelInFlight_(p, r)),
    retry_after: retry_at != null ? new Date(retry_at).toISOString() : null,
  };
}

// Why no wake runs now and until when (finding #6 — a capped or paused agent must not look idle): the wake
// loop's own gate (WakeGate), so the page shows exactly what holds the loop. null = wakes may run. An env
// pause past its retry reads as lifted (the loop records wake_resumed on its next tick).
export function WakeGateView_(p, cfg, now_ms) {
  const g = WakeGate(p, cfg, now_ms);
  if (g == null || g.reason == null) return null;
  return {
    reason: g.reason,
    ...(g.pause != null ? { pause: g.pause } : {}),
    until: g.until_ms != null ? new Date(g.until_ms).toISOString() : null,
  };
}

export function AgentState_(rt, cfg, now_ms) {
  const p = rt.projection.Get();
  return {
    // `started` (the wake_started stamp) lets the page bound its "thinking" mark by the wall clock (§6.3 M1).
    current_wake: p.current_wake == null ? null : { wake_id: p.current_wake.wake_id, requests: p.current_wake.requests, started: p.current_wake.started ?? null },
    pending_triggers: p.triggers.length,
    usage: p.usage,
    paused: p.wake_paused ?? null,
    wake_gate: WakeGateView_(p, cfg, now_ms),
    fault: p.fault,
    // A channel the agent does not have reads null (finding #2): the projection keeps a default gitlab slot
    // for the inbound adapter, but "healthy" on an API-only agent would claim a channel that does not exist.
    channel: { gitlab: rt.config.channel?.gitlab != null ? p.channel.gitlab : null },
    outbox_pending: Object.values(p.outbox).filter((n) => !n.delivered).length, // §4.9 发件箱积压可查
    requests_open: Object.values(p.requests).filter((r) => !TERMINAL(r.state)).length,
    approvals_open: Object.values(p.approvals).filter((a) => a.status === "open").length,
    // M2.4: the egress token's last verdict (never the token) and today's work-item spend against its cap.
    // warn_ms (review 811 #3): the server is the single source of the "expiring" threshold — the client
    // reads this instead of keeping its own 7-day literal, so the two ends cannot drift apart.
    egress: rt.config.egress?.gitlab == null ? null : { token: p.egress?.token == null ? null : { state: p.egress.token.state, reason: p.egress.token.reason ?? null, expires_at: p.egress.token.expires_at ?? null, at: p.egress.token.at ?? null }, warn_ms: TOKEN_EXPIRY_WARN_MS },
    work_items: {
      // "Today" here is the UTC day (§4.16's envelope: the fold's usage.day is UTC) — while the
      // `schedule_skips` below uses the AGENT's schedule-timezone day (M6). One response, two "today"s,
      // each per its own spec: the pages must not put the two rows side by side as one day (review 810
      // round 2 pins the difference here; unifying them is a product decision, not this read model's).
      spend_today_usd: p.usage?.day === new Date(now_ms).toISOString().slice(0, 10) ? (p.usage.work_items_cost_usd ?? 0) : 0,
      cap_usd: cfg.work_items?.cost_usd_per_day ?? null,
      capped: WorkItemSpendCapped(p, cfg, now_ms),
    },
    // M5 (design §6.8): the memory's version and the newest entry the assistant wrote by itself — the page shows a
    // low-priority "需要你" hint once per new entry (the viewer's seen mark is per browser) without reading the list.
    memory: MemorySummary_(p),
    // M6 review fix: the schedules the daily cap skipped TODAY — the page shows them once in 「需要你」.
    // This "today" is the schedule-timezone day (the schedules' own clock), NOT the UTC day the
    // spend_today_usd above uses — see that row for the two-day note (review 810 round 2).
    schedule_skips: ScheduleSkipsToday_(rt, p, now_ms),
    // M6 (design §3): the open suggestions (issues assigned to the owner), newest last — the page's "需要你" rows.
    suggestions: Object.values(p.suggestions ?? {}).filter((x) => x.state === "open").slice(-50)
      .map((x) => ({ suggestion_id: x.suggestion_id, project: x.project, iid: x.iid, title: x.title, url: x.url, author_name: x.author_name, at: x.at })),
    // M8: how this node isolates a work-item session — "os" (Linux/macOS sandbox), "wsl" (Windows, opted in) or
    // "none" (Windows, native: no OS sandbox). The page says so when it is "none".
    sandbox: SandboxModeOf_(rt, p),
  };
}

// The page's sandbox line (M8 review fix): isolation is decided per session ROW, not by the node's current switch —
// on Windows, any live work-item session without its WSL target runs natively, and the page says "none" even after
// the owner opted in to WSL (rows created before keep running natively).
export function SandboxModeOf_(rt, p) {
  const node = NodeSandboxMode();
  if (node === "os") return "os";
  for (const wi of Object.values(p.work_items ?? {})) {
    if (wi.session_id == null || wi.state === "delivered" || wi.state === "dropped") continue;
    let iso = null;
    try { iso = rt.work_items?.SessionIsolation?.(wi.work_item_id) ?? null; } catch { iso = null; }
    if (iso != null && iso.exec?.kind !== "wsl") return "none";
  }
  return node;
}

// The schedules the daily cap skipped in the agent's OWN today (the day is the schedule timezone's, not the
// server's): newest slot per schedule, as the fold recorded it.
export function ScheduleSkipsToday_(rt, p, now_ms) {
  const tz = rt.config?.schedule_timezone ?? DEFAULT_SCHEDULE_TIMEZONE;
  const today = LocalDay(now_ms, tz);
  return Object.entries(p.schedules ?? {})
    .filter(([, st]) => typeof st?.skipped_slot === "string" && LocalDay(Date.parse(st.skipped_slot), tz) === today)
    .map(([id, st]) => ({ schedule_id: id, slot: st.skipped_slot }));
}

export function MemorySummary_(p) {
  let latest = null;
  let live = 0;
  for (const e of Object.values(p.memory?.entries ?? {})) {
    if (e?.deleted === true) continue;
    live += 1;
    if (typeof e.added_at === "string" && (latest == null || e.added_at > latest)) latest = e.added_at;
  }
  return { version: p.memory?.version ?? 0, entries: live, latest_added_at: latest };
}
