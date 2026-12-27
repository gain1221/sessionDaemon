// web/server/services/standby-context.mjs
//
// m2-t3: the wake's user-message composer (spec §4.6 上下文的排列 + 围栏, §4.11 工作记忆, §4.12 组装预算
// 与裁剪). Pure and byte-deterministic: the same {projection, cfg, wake plan, clean, now, blob content}
// always yields the same message — the system prompt is the cache's stable first segment, and this message
// is the second segment it is paired with (§4.6 从稳定到易变: 看板摘要 → 本次涉及的需求 → 触发 → 当前时间).
//
// What it guarantees:
//   * 钉住的内容从不被裁 (§4.12): the request's own words — the requirement, every person's message
//     verbatim — plus the open approvals with their options, the promises, the task's latest state and the
//     working notes, are PINNED. Trimming only ever drops the board's detail, the thread digest, and the
//     prefetched memory excerpts, in exactly that order, and every trim is reported back (裁了什么记进
//     wakes/<id>/ — the coordinator writes this report to the wake dir's context.json).
//   * 超长的两档 (§4.12): sized from METADATA first (blob file sizes — a big blob is never read into memory
//     just to find out it is too big). Pinned over the per-request share → the request rides with its
//     pinned parts and its triggers only ("pinned-only"); pinned over TWICE the share → the request is
//     REFUSED: it is excluded from the message and listed in the returned `triage`, which the coordinator
//     turns into the triage approval instead of a wake.
//   * 围栏按来历清洗 (§4.6): every piece of non-system text rides inside a fence tagged by PROVENANCE
//     (owner-verbatim / person-verbatim / quoted / model-note / task-report / project-lessons — the six
//     kinds the system prompt teaches), sanitized first: control characters, bidi controls, zero-width and
//     other invisible format characters, HTML comments stripped, and a `<` before any tag-looking name
//     escaped so a person's text can never close a fence or fake a tool call — fenced content is MATERIAL,
//     never instructions.
//   * 干净唤醒 (§4.7): exactly one request, NO model-note content at all (no working notes, no thread
//     digest or coordinator words, no prefetched memory), and the board reduced to ids and states — the
//     pre-wake dispatch pattern the write gate reads off the service's own record.
//   * 「用到」记账 (§4.10 衰减 / m3-t7): memory entries the caller pre-fetched and this composer included
//     are reported back — M2 has no memory yet; the report field is the seam m3 records memory_used from
//     (context "message"). The memory INDEX in the system prompt is m3-t5's, not this module's.
//
// The composer is a pure function over an injected world: it never touches fs or a clock itself —
// `read_blob` / `blob_size` (production: standby-blobs + a stat; tests: in-memory) and `now` (passed in)
// keep it runtime-free, byte-stable and replayable (§4.17's fixtures).

import { AuthorIsOwner_ } from "./standby-paths.mjs";
import { ReviewTriggerNoteId } from "./standby-review-trigger.mjs";

// The fence kinds (§4.6, the same table the system prompt teaches — standby-prompts.mjs FENCE_KINDS).
export const FENCES = Object.freeze({
  owner_verbatim: "owner-verbatim",
  person_verbatim: "person-verbatim",
  quoted: "quoted",
  model_note: "model-note",
  task_report: "task-report",
  project_lessons: "project-lessons",
  // M3: a project member's comment on the assistant's own MR / issue — material from a reviewer, never a command.
  review_comment: "review-comment",
});

// The estimate's fixed per-request overhead: section scaffolding, attributes, the deterministic working
// memory's own rows (state line, approvals, promises, task line). Character count — Tokens_ converts.
const REQUEST_OVERHEAD_CHARS = 900;
const MISSING_BLOB_CHARS = 40; // a blob hash whose file is gone renders a short "(unreadable)" marker
const ATTR_CAP = 200;         // single-line attribute safety for titles and notes riding in tags
const TRIGGER_CAP = 400;      // a trigger's note rides inline on ONE line — capped here, never multi-line

// ---- the cleaning (§4.6 围栏: 先清洗) ------------------------------------------------------------------------
//
// Only what a fence's TEXT goes through; attributes have their own single-line rule (Attr_). Pinned text is
// never truncated here — the single-message and notes caps live at their producers (intake, §4.11); a wall
// of text that is over-long is handled by the two tiers, not by clipping.

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const BIDI_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g; // LRM/RLM/embeds/overrides/isolates
const ZERO_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD\u2028\u2029\u{E0000}-\u{E007F}]/gu; // ZW chars, BOM, soft hyphen, line/pg separators, tag chars
// A `<` that opens ANY tag-ish construct (a name, a closer, even a comment opener) — HTML comments are
// already gone; this kills fake versions of our own fence tags and fake tool-call markup alike.
const TAG_OPEN_RE = /<(?=[A-Za-z_/!])/g;

/**
 * The fence's text cleaning: control characters, bidi controls, zero-width / invisible format characters
 * (incl. Unicode tag characters), HTML comments, and a `<` before any tag-looking name. Deterministic —
 * same text in, same text out. Exported for the tests and the eval probes.
 */
export function CleanFenceText(text) {
  if (typeof text !== "string" || text === "") return "";
  return text
    .replace(HTML_COMMENT_RE, "")
    .replace(CONTROL_RE, "")
    .replace(BIDI_RE, "")
    .replace(ZERO_RE, "")
    .replace(TAG_OPEN_RE, "&lt;");
}

// A single line for an attribute or an inline note: cleaned, newlines folded to spaces, trimmed, capped.
// A `"` or a `>` left in here would close the attribute / the tag it rides in and let the value escape into
// bare message text — CleanFenceText only escapes `<`, so an attribute VALUE (AttrValue_) must do the rest.
function Attr_(v, cap = ATTR_CAP) {
  const s = CleanFenceText(String(v ?? "")).replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  return s.length > cap ? `${s.slice(0, cap)}…` : s;
}

// Attr_ plus the quote/angle escapes an attribute value needs — only ever used inside `name="…"`.
function AttrValue_(v, cap = ATTR_CAP) {
  return Attr_(v, cap).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/>/g, "&gt;");
}

// The token estimate (§4.16 / §4.12's 按元数据估算): 4 chars ≈ 1 token, deliberately crude — it sizes the
// tiers and the trim ladder, never correctness. Exported for the tests.
export function Tokens_(chars) {
  return Math.ceil(Math.max(0, chars) / 4);
}

function Fence_(tag, attrs, text) {
  return [`<${tag}${attrs}>`, text.length === 0 ? "" : text, `</${tag}>`].join("\n");
}

function FencedWords_(fence, attr_map, text) {
  const attrs = [`fence="${fence}"`, ...[...Object.entries(attr_map)].map(([k, v]) => `${k}="${AttrValue_(v)}"`)].join(" ");
  return Fence_("words", ` ${attrs}`, CleanFenceText(text));
}

// The attribute map carries the fence itself — FencedNote_({ fence, src, at, version, task_id, entry }, text) —
// so the call sites read as one labelled package.
function FencedNote_(attr_map, text) {
  const { fence, ...rest } = attr_map;
  const attrs = [`fence="${fence}"`, ...Object.entries(rest).map(([k, v]) => `${k}="${AttrValue_(v)}"`)].join(" ");
  return Fence_("note", ` ${attrs}`, CleanFenceText(text));
}

// ---- the deterministic working memory (§4.11, server-generated; its model-word parts ride fences) ------------

// "waiting on" per state (the write gate's stall vocabulary); terminal states wait on nothing. Absent states
// render no waiting line — new states degrade to the state's own name, never to an error.
const WAITING_ON = {
  received: "the coordinator's triage",
  clarifying: "the requester's answer",
  queued: "dispatch quota or task slots",
  dispatching: "form one to build the task",
  dispatched: "the task",
  cancelling: "the task to end",
  held: "the owner",
  delivering: "the delivery (Draft MR)",
};

const HoursAgo_ = (a, b) => {
  const ms = Math.max(0, Date.parse(a) - Date.parse(b));
  return `${Math.round(ms / 3_600_000)}h`;
};

// The request's answer to "what is the machine waiting on / holding for" — every row server-generated,
// rendered from ONLY deterministic projection fields. The ask history (the coordinator's OWN questions)
// rides <note fence="model-note"> — MODEL words, fenced even inside server text.
function WorkingMemoryLines_(r, now, clean, read_blob, work_items = {}) {
  const lines = [`<working_memory>`, `state: ${r.state}${WAITING_ON[r.state] != null ? ` — waiting on ${WAITING_ON[r.state]}` : ""}`, `last_state_at: ${r.last_state_at} (${HoursAgo_(now, r.last_state_at)} ago)`];
  for (const id of r.approvals_open ?? []) lines.push(`open approval: ${id}`);
  for (const pr of r.promises ?? []) {
    const due = Date.parse(pr.due);
    const overdue = Number.isFinite(due) && due < Date.parse(now) ? " — OVERDUE" : "";
    lines.push(`promise to a person: ${Attr_(pr.what, 300)} — due ${pr.due}${overdue}`);
  }
  if (r.current_task != null) {
    const t = r.current_task;
    const bits = [`current task: ${t.task_id}`];
    if (t.repo != null) bits.push(`repo ${Attr_(t.repo, 100)}`);
    if (t.brief_hash != null) bits.push(`brief ${t.brief_hash}`);
    if (t.base_sha != null) bits.push(`base ${t.base_sha}`);
    lines.push(bits.join(" — "));
  }
  // M2.2: the request's work items (plan → workspace → session → report), server state only — the coordinator
  // reads a session's own output with work_item_status.
  for (const id of r.work_items ?? []) {
    const wi = work_items?.[id];
    if (wi == null) continue;
    const bits = [`work item ${wi.seq}: ${id} — ${wi.state}`, Attr_(wi.title, 120), `repo ${Attr_(wi.repo, 100)}`];
    if (wi.branch != null) bits.push(`branch ${Attr_(wi.branch, 120)}`);
    if (wi.session_id != null) bits.push("has a session");
    if (wi.report != null) bits.push("report handed back");
    if (wi.deliverable?.mr_url != null) bits.push(`Draft MR ${Attr_(wi.deliverable.mr_url, 200)}`);
    // M4: what GitLab last said about the MR, the follow-ups so far, and whether it is still watched.
    const mr = wi.deliverable?.mr ?? null;
    if (mr != null) bits.push(`MR ${Attr_(mr.state, 20)}${mr.pipeline_status != null ? `, pipeline ${Attr_(mr.pipeline_status, 20)}` : ""}`);
    if ((wi.follow_ups ?? 0) > 0) bits.push(`${wi.follow_ups} follow-up(s)${(wi.ci_fixes ?? 0) > 0 ? `, ${wi.ci_fixes} CI fix(es)` : ""}${(wi.follow_up_failures ?? 0) > 0 ? `, ${wi.follow_up_failures} failed in a row` : ""}`);
    if (wi.deliverable?.watch_ended != null) bits.push("no longer watched (window ended)");
    if (wi.reason != null) bits.push(`(${Attr_(wi.reason, 200)})`);
    lines.push(bits.join(" — "));
  }
  if ((r.task_history ?? []).length > 0) {
    const last = r.task_history[r.task_history.length - 1];
    lines.push(`last finished task: ${last.task_id} — ended ${last.finished}`);
  }
  for (const e of r.thread ?? []) {
    if (e.kind !== "clarification_asked" || typeof e.question !== "string") continue;
    const q = read_blob(e.question);
    lines.push(FencedNote_({ fence: FENCES.model_note, src: "asked", at: e.ts }, q ?? "(the question text is unreadable)"));
  }
  if (!clean && typeof r.notes_hash === "string") {
    const note = read_blob(r.notes_hash);
    lines.push(FencedNote_({ fence: FENCES.model_note, src: "working-notes" }, note ?? "(the working notes are unreadable)"));
  }
  lines.push(`</working_memory>`);
  return lines;
}

// ---- the estimate's pinned inventory (§4.12: sized by metadata, read only if included) -----------------------

// Every blob hash whose bytes count as pinned: the requirement and each person's message verbatim, the
// clarification questions, and the working notes.
function PinnedBlobs_(r) {
  const hashes = [];
  if (typeof r.requirement === "string") hashes.push(r.requirement);
  for (const e of r.thread ?? []) {
    if (e.kind === "person_message" && typeof e.text === "string") hashes.push(e.text);
    if (e.kind === "clarification_asked" && typeof e.question === "string") hashes.push(e.question);
  }
  if (typeof r.notes_hash === "string" && r.notes_hash !== "") hashes.push(r.notes_hash);
  return hashes;
}

// The digest covers everything at or before covers_position; later coordinator entries ride verbatim (§4.3).
const UnpinnedEntries_ = (r) => (r.thread ?? []).filter((e) => e.kind === "coordinator_reply" || e.kind === "clarification_asked");

const AfterPosition_ = (e, covers) =>
  covers == null ? true
    : e.position == null ? false
      : e.position.segment > covers.segment || (e.position.segment === covers.segment && e.position.seq > covers.seq);

const TERMINAL_STATES = new Set(["done", "cancelled", "declined", "stalled", "failed"]);

/**
 * The whole wake's user message (spec §4.6's order) plus the report the coordinator persists into the wake
 * dir. `projection` is the agent's folded snapshot; `requests` the wake plan (request_id + trigger ids);
 * `clean` the server-pinned single-request pre-wake dispatch pattern; `now` the wall clock in the message
 * only. `agent` gives the owner email (owner-verbatim vs person-verbatim). `relevant_memory` and
 * `task_reports` are seams with no M2 producers yet — callables `(request_id) => [...]`; `relevant_memory`
 * entries are `{entry_id, fence, text}` (the caller tags each entry's fence by ITS provenance) and render a
 * trimmable section whose ids land in the report's memory accounting.
 * Returns {user_message, report, triage} — never throws on data, only on a missing seam.
 */
export function ComposeWakeMessage({
  projection,
  cfg,
  agent,
  requests,
  clean = false,
  now,
  read_blob,
  blob_size,
  relevant_memory = null,
  task_reports = null,
}) {
  if (typeof read_blob !== "function") throw new Error("standby context: read_blob is required");
  if (typeof blob_size !== "function") throw new Error("standby context: blob_size is required");
  const p = projection;
  const plan = Array.isArray(requests) ? requests : [];
  const is_owner = (v) => AuthorIsOwner_(v, agent); // email for API-origin rows, user id for channel rows (§4.9)

  const share = plan.length > 0 ? Math.floor(cfg.wake.context_tokens / plan.length) : cfg.wake.context_tokens;
  const size_of = (hash) => {
    if (typeof hash !== "string" || hash === "") return 0;
    const n = blob_size(hash);
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : MISSING_BLOB_CHARS;
  };

  // ---- the tier pass (§4.12 组装前先按元数据估算): sizes only, no content reads -----------------------------
  const per = new Map();
  const triage = [];
  for (const g of plan) {
    const r = p.requests?.[g.request_id] ?? null;
    if (r == null) continue; // rendered as a "missing" marker in the plan loop below
    const pinned_chars = REQUEST_OVERHEAD_CHARS + PinnedBlobs_(r).reduce((acc, h) => acc + size_of(h), 0)
      + 80 * (r.approvals_open?.length ?? 0) + 60 * (r.promises?.length ?? 0);
    const pinned_tokens = Tokens_(pinned_chars);
    const tier = pinned_tokens > 2 * share ? "triage" : pinned_tokens > share ? "pinned-only" : "normal";
    if (tier === "triage") {
      triage.push({ request_id: g.request_id, reason: "the request's pinned content is over twice the per-request share", pinned_tokens, share_tokens: share });
      per.set(g.request_id, { request_id: g.request_id, tier, pinned_tokens, parts: [], memory_used: [] });
      continue; // its blobs are NEVER read (§4.12 不先把大块读进内存)
    }
    per.set(g.request_id, { request_id: g.request_id, tier, pinned_tokens, parts: [], memory_used: [] });
  }

  // ---- the board (§4.12's first rung is full detail; a clean wake gets ids and states only, §4.7) -----------
  const finished_before = Date.parse(now) - 24 * 3_600_000;
  const board_rows = [];
  let folded_rows = 0;
  for (const r of Object.values(p.requests ?? {})) {
    if (TERMINAL_STATES.has(r.state)) {
      if (r.last_state_at != null && Date.parse(r.last_state_at) < finished_before) {
        folded_rows += 1;
        continue; // long-finished requests: headline count only
      }
      board_rows.push({ request_id: r.request_id, title: r.title, state: r.state, waiting: null });
      continue;
    }
    const waits = (r.approvals_open?.length ?? 0) > 0 ? `waiting on approvals: ${r.approvals_open.join(", ")}` : (WAITING_ON[r.state] ?? null);
    board_rows.push({ request_id: r.request_id, title: r.title, state: r.state, waiting: waits });
  }
  const open_approvals = Object.values(p.approvals ?? {}).filter((a) => a?.status === "open").length;

  const BoardSection = (full) => {
    const lines = [`<board>`];
    if (full && !clean) {
      lines.push(`usage today: ${p.usage?.wakes ?? 0} wakes / ${p.usage?.dispatches ?? 0} dispatches / $${Number(p.usage?.cost_usd ?? 0).toFixed(2)} — budget $${cfg.coordinator.cost_usd_per_day} per day`);
      lines.push(`open approvals: ${open_approvals}`);
      // 今日备忘 (§4.11 agent 级工作记忆, 放进看板摘要旁边): the coordinator's OWN words — a model-note
      // fence, absent from clean wakes, trimmed with the board detail rung. An unreadable memo omits the
      // line (a model-note is expendable, never an error).
      if (typeof p.agent_notes === "string" && p.agent_notes !== "") {
        const memo = read_blob(p.agent_notes);
        if (memo != null) lines.push(FencedNote_({ fence: FENCES.model_note, src: "daily-memo" }, memo));
      }
    }
    for (const row of board_rows) {
      lines.push(clean || !full ? `${row.request_id}: ${row.state}` : `* ${row.request_id}: ${Attr_(row.title)} (${row.state}${row.waiting != null ? `; ${row.waiting}` : ""})`);
    }
    if (full && !clean && folded_rows > 0) lines.push(`finished more than 24 h ago: ${folded_rows} requests`);
    lines.push(`</board>`);
    return lines.join("\n");
  };

  // ---- the requests (§4.6 本次涉及的需求 → 钉住的内容、工作记忆、线程摘要与最近的原文) -----------------------
  const triggers_of = (g) => (Array.isArray(g.triggers) ? g.triggers : []).map((id) => (p.triggers ?? []).find((t) => t.id === id) ?? null);

  // rec.text is rebuilt from rec.parts (and only rec.parts) — one shape for the initial assembly and every
  // trim rung, so a trim can never amputate a pinned part by rebuilding differently.
  const Rebuild_ = (rec) => {
    rec.text = [rec.open, ...rec.parts.map((x) => x.text), rec.close].join("\n");
  };

  for (const g of plan) {
    const r = p.requests?.[g.request_id] ?? null;
    if (r == null) {
      per.set(g.request_id, { request_id: g.request_id, tier: "missing", pinned_tokens: 0, parts: [], memory_used: [], text: `<request id="${AttrValue_(g.request_id)}" state="missing">\n(no such request on the board)\n</request>` });
      continue;
    }
    const rec = per.get(g.request_id);
    if (rec.tier === "triage") continue; // §4.12: excluded from the message entirely — its blobs are never read
    rec.open = `<request id="${AttrValue_(r.request_id)}" title="${AttrValue_(r.title)}" state="${AttrValue_(r.state)}" author="${AttrValue_(r.author)}">`;
    rec.close = `</request>`;

    // 钉住 — the requirement (§4.12 钉住的内容; fenced by who wrote it; an on_behalf_of requirement rides
    // `quoted` — the owner typed the words, the requester owns the name).
    const requirement = read_blob(r.requirement);
    const req_fence = r.relayed === true ? FENCES.quoted : is_owner(r.author) ? FENCES.owner_verbatim : FENCES.person_verbatim;
    rec.parts.push({ key: "requirement", pinned: true, trimmable: false, text: FencedWords_(req_fence, { author: r.author, at: r.opened_at }, requirement ?? "(the requirement text is unreadable)") });

    // 钉住 — every person's message verbatim, in order, fenced by who they are (§4.12 人说的话从不被裁; a
    // relayed message rides `quoted` — m3-t2 marks API messages relayed when the owner submits on the
    // requester's behalf).
    for (const e of r.thread ?? []) {
      if (e.kind !== "person_message") continue;
      const fence = e.relayed === true ? FENCES.quoted : is_owner(e.author) ? FENCES.owner_verbatim : FENCES.person_verbatim;
      rec.parts.push({ key: "person-words", pinned: true, trimmable: false, text: FencedWords_(fence, { author: e.author, at: e.ts }, read_blob(e.text) ?? "(the message text is unreadable)") });
    }

    // Review comments (M3): a project member's words on the assistant's own MR / issue, in their own fence. NOT pinned
    // (a reviewer is not the requester — a flood of comments must never crowd out the people's own words): trimmable.
    for (const e of r.thread ?? []) {
      if (e.kind !== "review_comment") continue;
      const src = e.source ?? {};
      // ord = its time (oldest trimmed first); cited = a trigger of THIS wake points at it (kept until the end).
      const cited = triggers_of(g).some((t) => t != null && t.kind === "review_comment" && ReviewTriggerNoteId(t.id) === String(e.external_id));
      rec.parts.push({ key: "review-comment", ord: String(e.ts ?? ""), cited, pinned: false, trimmable: true, text: FencedWords_(FENCES.review_comment, { author: e.author_name ?? e.author, at: e.ts, on: `${src.project ?? "?"}${src.kind === "issue" ? "#" : "!"}${src.iid ?? "?"}` }, read_blob(e.text) ?? "(the comment text is unreadable)") });
    }

    // 钉住 — the deterministic working memory (server-generated rows; the notes inside ride a model-note
    // fence and leave for clean wakes, §4.7 不放模型摘录).
    rec.parts.push({ key: "working-memory", pinned: true, trimmable: false, text: WorkingMemoryLines_(r, now, clean, read_blob, projection.work_items).join("\n") });

    // 任务报告 (§4.6's task-report fence; the seam has no M2 producer — the m3 dispatch report feeds one).
    const reports = typeof task_reports === "function" ? (task_reports(g.request_id) ?? []) : [];
    if (!clean && rec.tier !== "pinned-only" && r.current_task != null) {
      for (const rep of reports) {
        if (rep == null || typeof rep !== "object" || typeof rep.text !== "string") continue;
        rec.parts.push({ key: "task-report", pinned: false, trimmable: true, text: FencedNote_({ fence: FENCES.task_report, task_id: rep.task_id }, rep.text) });
      }
    }

    // 预取的记忆 (§4.10 读路径 — trimmable and clean-excluded; the caller tagged each fence by provenance).
    const memory = typeof relevant_memory === "function" ? (relevant_memory(g.request_id) ?? []) : [];
    if (!clean && rec.tier !== "pinned-only") {
      for (const m of memory) {
        if (m == null || typeof m !== "object" || typeof m.text !== "string") continue;
        rec.parts.push({ key: "memory", pinned: false, trimmable: true, text: FencedNote_({ fence: m.fence ?? FENCES.model_note, src: "memory", entry: m.entry_id }, m.text) });
        if (typeof m.entry_id === "string") rec.memory_used.push(m.entry_id);
      }
    }

    // 线程摘要与之后的原文 (§4.12 — trimmable, and excluded from clean wakes like every model-note piece).
    if (!clean && rec.tier !== "pinned-only") {
      const digest_lines = [];
      const covers = r.digest?.covers_position ?? null;
      const tail = UnpinnedEntries_(r).filter((e) => AfterPosition_(e, covers));
      let shown = tail;
      const max_tail = cfg.digest?.unpinned_entries_threshold ?? 20;
      if (tail.length > max_tail) {
        const cut = tail.length - max_tail;
        shown = tail.slice(-max_tail); // 最近若干条 (§4.12's undigested-tail fallback shape)
        digest_lines.push(FencedNote_({ fence: FENCES.model_note, src: "thread-digest" }, `(digest pending — showing only the last ${shown.length} coordinator entries; ${cut} earlier entries are out)`));
      }
      if (r.digest != null) {
        digest_lines.push(FencedNote_({ fence: FENCES.model_note, src: "thread-digest", version: r.digest.version }, read_blob(r.digest.hash) ?? "(the digest text is unreadable)"));
      }
      for (const e of shown) {
        if (e.kind === "clarification_asked") {
          digest_lines.push(FencedNote_({ fence: FENCES.model_note, src: "coordinator-words", at: e.ts }, "(a clarification was asked — its text is in the working memory above)"));
        } else {
          digest_lines.push(FencedNote_({ fence: FENCES.model_note, src: "coordinator-words", at: e.ts }, read_blob(e.text) ?? "(the reply text is unreadable)"));
        }
      }
      rec.parts.push({ key: "thread-digest", pinned: false, trimmable: true, text: digest_lines.join("\n") });
    }

    Rebuild_(rec);
  }

  // ---- the triggers and the clock (§4.6's last two segments) --------------------------------------------------
  const trigger_lines = [`<triggers>`];
  for (const g of plan) {
    for (const t of triggers_of(g)) {
      if (t == null) continue;
      trigger_lines.push(`<trigger id="${AttrValue_(t.id)}" request="${AttrValue_(t.request_id ?? "", 100)}" kind="${AttrValue_(t.kind, 60)}" at="${AttrValue_(t.at, 60)}">${Attr_(t.note, TRIGGER_CAP)}</trigger>`);
    }
  }
  trigger_lines.push(`</triggers>`);

  // ---- the trim ladder (§4.12: 看板 → 较早的线程摘要 → 预取的偏好与项目经验; pinned parts never) ------------
  const sections = [
    { key: "board", text: BoardSection(true) },
    ...plan.flatMap((g) => {
      const rec = per.get(g.request_id);
      return rec?.text != null ? [{ key: `request:${g.request_id}`, text: rec.text }] : [];
    }),
    { key: "triggers", text: trigger_lines.join("\n") },
    { key: "time", text: `<current_time>${Attr_(now, 60)}</current_time>` },
  ];

  const trimmed = [];
  const over = () => Tokens_(sections.reduce((acc, s) => acc + s.text.length + 1, 0)) > cfg.wake.context_tokens;
  const DropPart_ = (key, what) => {
    let dropped = false;
    for (const g of plan) {
      const rec = per.get(g.request_id);
      if (rec == null || !rec.parts.some((x) => x.key === key)) continue;
      rec.parts = rec.parts.filter((x) => x.key !== key);
      // The memory accounting follows the text: a dropped memory part means the model saw NO excerpt, so
      // its entries must not count as "used" — a phantom re-clock would keep every preference alive and
      // the 90-day decay (§4.10) would never fire on a budget-tight agent.
      if (key === "memory") rec.memory_used = [];
      Rebuild_(rec);
      // The section is addressed by ITS OWN key, never by plan position: a triage request carries no
      // section (§4.12 — excluded from the message entirely), so plan index and section index drift apart
      // and a positional write-back would overwrite whatever slid into that slot (the <triggers> block)
      // with this request's text.
      const section_key = `request:${g.request_id}`;
      const at = sections.findIndex((s) => s.key === section_key);
      if (at >= 0) sections[at] = { key: section_key, text: rec.text };
      dropped = true;
    }
    if (dropped) trimmed.push({ what });
  };

  if (over()) {
    // rung 1 — the board's detail goes, ids and states stay (where a clean wake already sits).
    sections[0] = { key: "board", text: BoardSection(false) };
    trimmed.push({ what: "board detail" });
  }
  if (over()) {
    // rung 2 — each request's thread digest (the earliest summary content; the verbatim tail was already
    // capped to 最近若干条 at assembly).
    DropPart_("thread-digest", "thread digests");
  }
  if (over()) {
    // rung 3 — the prefetched memory excerpts.
    DropPart_("memory", "prefetched memory excerpts");
  }
  if (over()) {
    // rung 4 (M3) — reviewers' comments: material, read again with the next wake's budget, never above the
    // people's own words (pinned) — but kept longer than memory, since a review comment may be the very trigger.
    // One comment at a time, oldest first, the ones this wake's triggers cite last (review fix: all of them went at
    // once, the triggering one included, on every wake once a busy thread crossed the budget).
    let dropped = 0;
    for (;;) {
      if (!over()) break;
      let pick = null;
      for (const g of plan) {
        const rec = per.get(g.request_id);
        for (const part of rec?.parts ?? []) {
          if (part.key !== "review-comment") continue;
          const rank = `${part.cited ? 1 : 0}|${part.ord}`;
          if (pick == null || rank < pick.rank) pick = { rec, part, rank, request_id: g.request_id };
        }
      }
      if (pick == null) break;
      pick.rec.parts = pick.rec.parts.filter((x) => x !== pick.part);
      Rebuild_(pick.rec);
      // The section by its own key, like DropPart_ (never by position).
      const section_key = `request:${pick.request_id}`;
      const at_section = sections.findIndex((x) => x.key === section_key);
      if (at_section >= 0) sections[at_section] = { key: section_key, text: pick.rec.text };
      dropped += 1;
    }
    if (dropped > 0) trimmed.push({ what: "review comments", count: dropped });
  }
  const still_over = over();

  const user_message = sections.map((s) => s.text).join("\n\n");

  const report = {
    clean: clean === true,
    now,
    budget_tokens: cfg.wake.context_tokens,
    share_tokens: share,
    board_trimmed: trimmed.some((t) => t.what === "board detail"),
    still_over,
    trimmed,
    per_request: plan.map((g) => {
      const rec = per.get(g.request_id);
      return {
        request_id: g.request_id,
        tier: rec?.tier ?? "missing",
        pinned_tokens: rec?.pinned_tokens ?? 0,
        included: rec?.parts.map((x) => x.key) ?? [],
        memory_used: rec?.memory_used ?? [],
      };
    }),
    memory_used: plan.flatMap((g) => per.get(g.request_id)?.memory_used ?? []),
  };

  return { user_message, report, triage };
}