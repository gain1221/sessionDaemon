// web/server/services/standby-lessons.mjs
//
// Project experience (§4.10 项目经验, plan m3-t8): the candidates the server builds from form one's
// review ledger, the proposal runner the sweep schedules, the confirm_memory decision's events, and the
// effective lessons a dispatch attaches. The pure builders feed three production consumers: the sweep's
// lessons hook runs CreateStandbyLessonsProposer (ledger → candidate → unconfirmed entry + approval, one
// batch per watermark), the approval service answers confirm/discard (LessonDecisionEvents), and the
// loader attaches the effective entries to a dispatch (EffectiveLessonEntries).
//
// What a candidate is (§4.10): per REPO (the agent-config repo NAME — the proposal runner maps a form-one
// task's mirror path back to it) and per problem category:
//   * the number of times problems of that category were REJECTED or DEFERRED (every ruling in the
//     ledger counts, so a reopened-then-rejected-again finding counts twice), and the number of times a
//     problem of that category was CONFIRMED REAL (`verified` rulings);
//   * the OWNER's verbatim reasons, from the rulings they wrote in the ledger (finding_status history
//     entries by a human with their reason); other humans' rulings count toward the numbers but their
//     words are NOT quoted;
//   * NOTHING the reviewers or models wrote: a finding's title, summary and evidence are reviewer text
//     and never enter a candidate's content or shape.
// A category below min_count (cfg.memory.lessons_min_count, default 2) on every axis produces no
// candidate. Each candidate becomes one unconfirmed project_lesson entry plus one confirm_memory
// approval (30 days) — the route's confirm folds `memory_entry_confirmed`, the route's discard and the
// sweep's timeout both delete the entry (§4.10 候选经主人确认才生效).
//
// The candidate's `seq` is the ledger's last sequence at aggregation time: the proposal runner's identity
// dedupe and the memory entry's source watermark (账本编号) ride it. Across the several form-one tasks a
// repo has accumulated, the runner sums the tasks' last sequences — every append to ANY of the repo's
// ledgers raises the sum, so a new sum is a new candidate identity and the batch key froze the old one.

import { Project } from "../utils/review-ledger.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";
import { LESSONS_MIN_COUNT, LiveAgentConfig } from "./standby-paths.mjs";

export class StandbyLessonsError extends Error {}

// The plan's floor (LESSONS_MIN_COUNT: a category must hit it on either axis — rejected + deferred, or verified —
// to become a candidate) is a config default and lives in standby-paths.mjs, next to LiveAgentConfig, which this
// proposer reads the live config through (review 810 #44: the constant used to live HERE, standby-paths imported
// it, and this module had to copy LiveAgentConfig to stay out of the cycle). One source still — StandbyConfig's
// memory.lessons_min_count reads the same constant: import it, never re-declare.

/**
 * §4.10's floor over ONE (repo, category) bucket: rejected + deferred on one axis, verified on the other.
 * The floor judges the REPO's aggregate, not each task's ledger slice — a category rejected once in three
 * different tasks is exactly the repeated problem a lesson is about, so the proposal runner aggregates
 * first (per ledger with this floor's permissive form, then sums) and applies this predicate to the sum.
 */
export function CandidateMeetsFloor(bucket, min_count = LESSONS_MIN_COUNT) {
  return bucket.rejected + bucket.deferred >= min_count || bucket.verified >= min_count;
}

// ---- candidates from the ledger -----------------------------------------------------------------------------

/**
 * The per-(repo, category) candidates in ONE repo's review ledger. `events` are the ledger's raw events
 * (ReadLedger's output); `owner` (optional email) restricts the quoted ruling reasons to one person —
 * null quotes every human's reasons. Counts ignore who ruled. Deterministic: candidates sorted by
 * category, reasons in ledger order, deduped verbatim. Pure.
 */
export function LessonCandidatesFrom({ repo, events, owner = null, min_count = LESSONS_MIN_COUNT }) {
  if (typeof repo !== "string" || repo.trim() === "") throw new StandbyLessonsError("repo must be a non-empty string");
  if (!Array.isArray(events)) throw new StandbyLessonsError("events must be an array");
  if (!Number.isInteger(min_count) || min_count < 1) throw new StandbyLessonsError("min_count must be a positive integer");

  const p = Project(events);
  const buckets = new Map();
  for (const f of Object.values(p.findings ?? {})) {
    const category = typeof f.category === "string" && f.category.trim() !== "" ? f.category : null;
    if (category == null) continue; // 按类别生成候选: no category, nothing to state a lesson about
    let b = buckets.get(category);
    if (b == null) buckets.set(category, (b = { rejected: 0, deferred: 0, verified: 0, reasons: [] }));
    for (const h of f.history ?? []) {
      if (h.to === "rejected") b.rejected += 1;
      if (h.to === "deferred") b.deferred += 1;
      if (h.to === "verified") b.verified += 1;
      // The owner's ruling words, verbatim — a human's finding_status carries their reason; the trials'
      // reasons are gate text and never quoted.
      if ((h.to === "rejected" || h.to === "deferred") && h.by === "human" && typeof h.reason === "string" && h.reason.trim() !== "") {
        if (owner == null || h.actor === owner) {
          if (!b.reasons.includes(h.reason)) b.reasons.push(h.reason);
        }
      }
    }
  }
  const keep = (b) => CandidateMeetsFloor(b, min_count);
  return [...buckets.entries()]
    .filter(([, b]) => keep(b))
    .sort(([a], [c]) => (a < c ? -1 : 1))
    .map(([category, b]) => ({ repo, category, ...b, seq: p.last_seq }));
}

/**
 * The candidate's entry text — the project_lesson's CONTENT (the blob). Fixed Chinese format, counts and
 * the owner's verbatim reasons only; reviewer-derived words cannot reach the text because the candidate
 * never carries them. The caller caps this at MEMORY_MAX_ENTRY_BYTES the way every memory writer does.
 */
export function LessonCandidateText(candidate) {
  if (candidate == null || typeof candidate.repo !== "string" || typeof candidate.category !== "string") {
    throw new StandbyLessonsError("candidate must carry repo and category");
  }
  const lines = [
    `仓库 ${candidate.repo}: 类别「${candidate.category}」被驳回 ${candidate.rejected} 次、延期 ${candidate.deferred} 次、被确认为真问题 ${candidate.verified} 次。`,
  ];
  if (Array.isArray(candidate.reasons) && candidate.reasons.length > 0) {
    lines.push("主人在裁决里写的理由:");
    for (const r of candidate.reasons) lines.push(`- ${r}`);
  }
  return lines.join("\n");
}

// ---- the proposal batch ----------------------------------------------------------------------------------------

/**
 * The propose batch (§4.10 写路径: entry then approval, one batch): an UNCONFIRMED project_lesson entry
 * whose source is the ledger watermark, then the confirm_memory approval bound to that entry — no
 * request_id (取值 5: a memory entry, never a request). `speaker` is the agent's owner; `version` the
 * memory version at proposal time (the binding the approval table pins). Returns the events; the caller
 * appends them as ONE commit so a crash leaves either both or neither.
 */
export function LessonProposeEvents({ entry_id, approval_id, candidate, speaker, content_hash, version }) {
  if (candidate == null || typeof candidate.repo !== "string" || candidate.seq == null) throw new StandbyLessonsError("candidate must carry repo and seq");
  if (typeof content_hash !== "string" || !/^[0-9a-f]{64}$/.test(content_hash)) throw new StandbyLessonsError("content_hash must be a blob hash");
  if (!Number.isInteger(version) || version < 0) throw new StandbyLessonsError("version must be a non-negative integer");
  return [
    {
      type: "memory_entry_added",
      entry_id,
      kind: "project_lesson",
      speaker,
      content_hash,
      source: { repo: candidate.repo, category: candidate.category, seq: candidate.seq },
      confirmed: false,
    },
    {
      type: "approval_opened",
      approval_id,
      kind: "confirm_memory",
      binding: { entry_id, version },
      options: [{ choice: "confirm" }, { choice: "discard" }],
    },
  ];
}

// ---- the decision's events -------------------------------------------------------------------------------------

/**
 * The confirm_memory decision's events (§4.8: decided → effect → executed, ONE batch). confirm folds
 * `memory_entry_confirmed` only when the entry still stands (not deleted/rejected/expired — the caller
 * answers stale instead when it does not); discard deletes the entry (`memory_entry_changed` "delete") —
 * unconfirmed lessons have no business outliving their approval, and the fold's "changed before it
 * existed" guard never fires because a missing entry simply deletes nothing. `entry` is the fold's
 * record (or null). The caller owns the guards (open/stale status, offered choices, the entry lookup);
 * this builds the batch for a valid decision.
 */
export function LessonDecisionEvents({ approval, entry, choice, by, at }) {
  if (approval?.kind !== "confirm_memory" || typeof approval.approval_id !== "string") {
    throw new StandbyLessonsError("a confirm_memory approval is required");
  }
  if (choice !== "confirm" && choice !== "discard") throw new StandbyLessonsError("confirm_memory offers only confirm/discard");
  if (entry != null && entry.entry_id !== approval.binding?.entry_id) {
    throw new StandbyLessonsError("the entry does not match the approval's binding");
  }
  const events = [{ type: "approval_decided", approval_id: approval.approval_id, choice, by, at }];
  if (choice === "confirm") {
    if (entry != null && entry.deleted !== true && entry.rejected !== true && entry.expire !== true) {
      events.push({ type: "memory_entry_confirmed", entry_id: entry.entry_id, by });
    }
  } else if (entry != null && entry.deleted !== true) {
    events.push({ type: "memory_entry_changed", entry_id: entry.entry_id, by, change: "delete" });
  }
  events.push({ type: "approval_executed", approval_id: approval.approval_id, result: "accepted", detail: { by } });
  return events;
}

// ---- the effective lessons --------------------------------------------------------------------------------------

/**
 * The effective project lessons (§4.10 生效的派发时放进需求的「项目经验」围栏): confirmed, standing
 * (not deleted / rejected / owner-expired) project_lesson entries, optionally filtered to one repo (the
 * dispatch passes its own repo — 按仓库). Deterministic: added_at then entry_id. Pure over the fold's
 * records; the caller resolves each content_hash to text (a dispatch refuses unreadable blobs, like every
 * other requirement section).
 */
export function EffectiveLessonEntries({ entries, repo = null }) {
  const out = [];
  for (const e of Object.values(entries ?? {})) {
    if (e?.type !== "project_lesson") continue;
    if (e.confirmed !== true) continue;
    if (e.deleted === true || e.rejected === true || e.expire === true) continue;
    if (repo != null && e.source?.repo !== repo) continue;
    out.push(e);
  }
  out.sort((a, b) => (a.added_at ?? "") < (b.added_at ?? "") ? -1 : (a.added_at ?? "") > (b.added_at ?? "") ? 1 : (a.entry_id < b.entry_id ? -1 : a.entry_id > b.entry_id ? 1 : 0));
  return out;
}

// ---- the proposal runner (the sweep's lessons hook) ------------------------------------------------------------

/**
 * How often the runner re-reads form one's ledgers. The sweep ticks every 30 s; a lesson candidate is a
 * 30-day decision, not a due item, so the scan is paced here — one in-memory wall-clock stamp, re-armed on
 * restart (the first pass after boot always scans).
 */
export const LESSONS_SCAN_EVERY_MS = 10 * 60_000;

/**
 * The sweep's lessons hook (§4.10 写路径): read every form-one ledger this agent dispatched, aggregate the
 * per-(repo, category) candidates across the repo's tasks, and propose the ones not proposed yet — one
 * unconfirmed project_lesson entry plus one confirm_memory approval per candidate, ONE batch keyed by the
 * repo's ledger watermark (`lessons:<repo>:<category>:<seq>`), so a crash replay appends nothing.
 *
 * Dedupe has two layers, deliberately:
 *   * an entry already STANDING for (repo, category) — unconfirmed or confirmed, not deleted / rejected /
 *     expired — blocks a new proposal at any watermark (one lesson per category at a time);
 *   * the entry's source watermark blocks a re-proposal at the SAME watermark after a discard — the owner
 *     said no to THAT evidence; a later append to any of the repo's ledgers raises the watermark and the
 *     next scan may ask again. The frozen batch key is the same guard for the crash window between the
 *     append and the in-memory fold.
 *
 * Aggregation is per ledger, then summed: finding ids collide across tasks (every task numbers its own
 * findings and stages the same ways), so merging raw events would conflate them — each task's ledger is
 * folded on its own and the buckets are added. The summed last-sequence is the candidate's `seq`.
 *
 * Deterministic file reads, no model call, no request lock: the only writes are the blob (pre-written, an
 * orphan is inert) and the batch. A ledger that will not read skips THAT task; the repo's other tasks
 * still aggregate (兜底不靠单个坏账本).
 *
 * The heavy pieces are injected by the loader (the extractor's `read_blob` precedent): `ledger(task_id)` is form
 * one's read-only ledger seam, `write_blob(text)` stores a content blob and answers its hash, the two id
 * minters, and `cap_bytes` = MEMORY_MAX_ENTRY_BYTES.
 */
export function CreateStandbyLessonsProposer({
  log,
  projection,
  cfg,
  agent_config,
  ledger,
  write_blob,
  make_entry_id,
  make_approval_id,
  cap_bytes,
  now = () => new Date().toISOString(),
  scan_every_ms = LESSONS_SCAN_EVERY_MS,
}) {
  // Wiring bugs fail FAST at build time — a proposer that silently never ran would only surface as an
  // empty lessons fence (§4.13 的系统级排障).
  if (log == null || log.Append == null) throw new Error("standby lessons: log is required");
  if (projection == null || projection.Get == null) throw new Error("standby lessons: projection is required");
  // The agent config is the LIVE view (review M6, like every other service the loader wires — MR !810 review
  // #23): `agent_config` is the loader's getter (config_now) or a plain config, resolved at USE time, so the
  // repos a scan attributes ledgers by and the owner it quotes are the CURRENT ones — a repo PUT /config adds is
  // scanned on the next pass, no restart — through the one LiveAgentConfig every other service uses.
  const Cfg_ = () => LiveAgentConfig(agent_config);
  if (Cfg_()?.owner?.email == null) throw new Error("standby lessons: agent_config.owner.email is required");
  if (typeof ledger !== "function") throw new Error("standby lessons: ledger(task_id) is required");
  if (typeof write_blob !== "function") throw new Error("standby lessons: write_blob(text) is required");
  if (typeof make_entry_id !== "function" || typeof make_approval_id !== "function") throw new Error("standby lessons: the id minters are required");
  if (!Number.isInteger(cap_bytes) || cap_bytes < 1) throw new Error("standby lessons: cap_bytes (MEMORY_MAX_ENTRY_BYTES) is required");

  const min_count = Number.isInteger(cfg?.memory?.lessons_min_count) ? cfg.memory.lessons_min_count : LESSONS_MIN_COUNT;
  let last_scan_ms = null;

  // The repo → tasks map the projection already holds: dispatch_recorded stamps the config repo name on
  // the request's current task and task_history carries it through every finish. The minimal history
  // entries a redispatch leaves behind (cancelled after the request moved on) name no repo — their ledger
  // cannot be attributed, so they are skipped rather than guessed at. `repos` is the LIVE config's list.
  function TasksByRepo_(p, repos) {
    const out = new Map();
    const add = (t) => {
      if (t == null || t.task_id == null || typeof t.repo !== "string" || !repos.has(t.repo)) return;
      let s = out.get(t.repo);
      if (s == null) out.set(t.repo, (s = new Set()));
      s.add(String(t.task_id));
    };
    for (const r of Object.values(p.requests ?? {})) {
      add(r.current_task);
      for (const t of r.task_history ?? []) add(t);
    }
    return out;
  }

  const IsLesson_ = (e, repo, category) => e != null && e.type === "project_lesson"
    && e.source?.repo === repo && e.source?.category === category;

  // Standing: the category already has a lesson in force or in flight — never a second one.
  function HasStanding_(entries, repo, category) {
    return Object.values(entries ?? {}).some((e) => IsLesson_(e, repo, category)
      && e.deleted !== true && e.rejected !== true && e.expire !== true);
  }

  // Already asked at this watermark: the entry survives its approval (deleted entries stay records), so
  // its source watermark is the durable identity — no re-proposal until a ledger append moves the sum.
  function AlreadyProposed_(entries, repo, category, seq) {
    return Object.values(entries ?? {}).some((e) => IsLesson_(e, repo, category) && e.source?.seq === seq);
  }

  // The content under the entry cap: the counts line always fits; the owner's quoted reasons are cut from
  // the tail (the newest in ledger order) until the UTF-8 bytes fit — whole lines, never a split
  // character. Null only when the counts line alone is over the cap.
  function FitText_(candidate) {
    let reasons = [...candidate.reasons];
    for (;;) {
      const text = LessonCandidateText({ ...candidate, reasons });
      if (Buffer.byteLength(text, "utf8") <= cap_bytes) return text;
      if (reasons.length === 0) return null;
      reasons = reasons.slice(0, -1);
    }
  }

  function RunOne() {
    const now_iso = now();
    const now_ms = Date.parse(now_iso);
    if (last_scan_ms != null && Number.isFinite(now_ms) && now_ms - last_scan_ms < scan_every_ms) return { deferred: "recent" };
    last_scan_ms = Number.isFinite(now_ms) ? now_ms : null;

    const ac = Cfg_();
    const owner = ac.owner.email;
    const by_repo = TasksByRepo_(projection.Get(), new Set((ac.repos ?? []).map((r) => r.repo)));
    let proposed = 0;
    let skipped = 0;
    let failed = 0;
    const rows = [];

    for (const repo of [...by_repo.keys()].sort()) {
      const buckets = new Map();
      let watermark = 0;
      for (const task_id of [...by_repo.get(repo)].sort()) {
        let led = null;
        try { led = ledger(task_id); } catch { continue; }
        if (led == null || !Array.isArray(led.events) || led.events.length === 0) continue;
        // The sum, not the max: ANY append to ANY of the repo's ledgers must move the watermark, or a
        // task whose sequence sits below the liveliest ledger's could advance unobserved.
        watermark += Number.isInteger(led.last_seq) ? led.last_seq : 0;
        // Per-ledger in the permissive form (min_count 1: any ruling at all is carried up); the floor is
        // judged on the REPO's aggregate below — one rejection in each of two tasks is one repeated
        // problem, and applying the floor per ledger would silently drop both halves.
        let candidates;
        try { candidates = LessonCandidatesFrom({ repo, events: led.events, owner, min_count: 1 }); } catch { continue; }
        for (const c of candidates) {
          let b = buckets.get(c.category);
          if (b == null) buckets.set(c.category, (b = { repo, category: c.category, rejected: 0, deferred: 0, verified: 0, reasons: [] }));
          b.rejected += c.rejected;
          b.deferred += c.deferred;
          b.verified += c.verified;
          for (const r of c.reasons) if (!b.reasons.includes(r)) b.reasons.push(r);
        }
      }
      if (buckets.size === 0) continue;

      for (const category of [...buckets.keys()].sort()) {
        if (!CandidateMeetsFloor(buckets.get(category), min_count)) continue;
        const fresh = projection.Get();
        const entries = fresh.memory?.entries;
        if (HasStanding_(entries, repo, category) || AlreadyProposed_(entries, repo, category, watermark)) {
          skipped += 1;
          continue;
        }
        const candidate = { ...buckets.get(category), seq: watermark };
        const text = FitText_(candidate);
        if (text == null) {
          skipped += 1;
          continue;
        }
        try {
          const content_hash = write_blob(text);
          const entry_id = make_entry_id();
          const events = LessonProposeEvents({
            entry_id,
            approval_id: make_approval_id(),
            candidate,
            speaker: owner,
            content_hash,
            version: fresh.memory?.version ?? 0,
          });
          const r = CommitBatch(log, projection, `lessons:${repo}:${category}:${watermark}`, events);
          if (r.appended > 0) {
            proposed += 1;
            rows.push({ repo, category, entry_id, seq: watermark });
          }
        } catch {
          // One candidate whose blob or append fails must not strand the others; nothing was appended, so
          // the watermark identity is still free and the next scan retries it.
          failed += 1;
        }
      }
    }

    if (proposed === 0 && skipped === 0 && failed === 0) return { deferred: "nothing-due" };
    return { status: "scanned", proposed, skipped, ...(failed > 0 ? { failed } : {}), candidates: rows };
  }

  return { RunOne };
}