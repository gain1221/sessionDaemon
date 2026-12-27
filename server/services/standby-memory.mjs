// web/server/services/standby-memory.mjs
//
// The owner's long-term memory (spec §4.10, plan m3-t5): the closed entry model, the index the system
// prompt carries, the topic files, the version store, the proposed/quarantine ledgers, and the owner's
// edits with version rollback.
//
// The TRUTH of the memory is the event log, exactly like every other standby state: entries land as
// memory_entry_added (m3-t6's extraction, or a lesson approval), edits/expiry/deletes as
// memory_entry_changed, and the projection (standby-state.mjs) folds them into p.memory.entries. This
// module is PURE over that projection — it renders indexes, topics and snapshots from entries, and it
// BUILDS the events the owner's API and the rollback append. It never appends the log or applies events
// itself; callers commit through their own Commit_ (the API's, the consolidation's).
//
// What lives where (§4.10):
//   * index.md + topics/ + versions/ are RENDERED files, derived from the projection and (re)written
//     when a version is cut (memory_version_created). Rollback never rewrites history: it appends
//     forward-repair events (restores and deletes) plus the memory_rollback marker — the log only ever
//     grows, so every version before the rollback stays exactly reconstructible. The live READ TOOLS
//     build from the projection, never from these files, so a rollback is visible on the next wake even
//     before the next version cut refreshes the files.
//   * proposed.jsonl is the extraction inbox (m3-t6 writes candidates OUTSIDE every lock; the service
//     vets them); quarantine.jsonl holds machine-written candidates the owner must accept before they
//     enter. One JSON record per line, append-only.
//
// The entry shape (schema in standby-events.mjs; fold-time fields marked):
//   { entry_id, type, speaker, content_hash, source, confirmed } + added_at / last_used / flags
// Types are closed (decision / correction / preference / project_lesson). decision and correction are
// the OWNER's verbatim words only; preference may be model-summarized but only from the speaker's own
// words; project_lesson comes from the form-one ledger and is effective only once confirmed. Content
// lives in a blob (content_hash) — the event is metadata, the text is data.
//
// Visibility (§4.10 索引集 vs 搜索集):
//   Index set  = !rejected && !deleted && !expired && (confirmed || type !== "project_lesson")
//   Search set = !rejected && !deleted   (expired stays searchable: 退出索引不删除)
// Expired = the owner expired it (memory_entry_changed "expire"), or a preference that went
// MEMORY_PREFERENCE_UNUSED_MS untouched — last_used if ever used, else added_at. Touching one re-clocks
// it (m3-t7's memory_used accounting); decisions and corrections never auto-expire, 只由主人处理.
//
// Fences by provenance (§4.6/§4.10): index lines ride their fence — the owner's verbatim words
// (decision / correction / confirmed project lesson) as owner-verbatim, model-summarized preferences as
// model-note. A CLEAN wake's index drops every model-note line (§4.7 干净唤醒里不放模型摘录的行); the
// search/read views are tool answers, not prompt text, so they carry the fence NAME as a field instead.

import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { MEMORY_TYPES } from "./standby-events.mjs";
import { CleanFenceText, FENCES } from "./standby-context.mjs";
import { IsValidMemoryEntryId } from "./standby-paths.mjs";

export class StandbyMemoryError extends Error {}

// The index caps (§4.10, the same limits as sessionDae's auto memory — §3): lines and BYTES both, so a
// wall of long lines cannot crowd out every other entry while still being "200 lines".
export const MEMORY_INDEX_MAX_LINES = 200;
export const MEMORY_INDEX_MAX_BYTES = 25_000;
// A preference drops out of the index after this long untouched (last_used, else added_at — §4.10 衰减).
export const MEMORY_PREFERENCE_UNUSED_MS = 90 * 24 * 3_600_000;
// Owner edits (API PATCH) and extraction content share this byte bound — large enough for any real
// decision, small enough that an index line or a topic page stays readable.
export const MEMORY_MAX_ENTRY_BYTES = 64 * 1024;
// One index line's display cap — the full text lives in the topic files, not the index.
const INDEX_LINE_CAP = 160;
// Search answers at most this many matches; the rest are counted, never silently dropped.
export const MEMORY_SEARCH_MAX = 10;
export const MEMORY_RELEVANT_MAX = 4;

const Str = (v) => typeof v === "string" && v.trim() !== "";
const Obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const Fail_ = (msg) => {
  throw new StandbyMemoryError(msg);
};

// ---- the entry model (closed types, validated on the way in) -----------------------------------------------

/**
 * The memory_entry_added payload's shape, checked here AND by the event schema — this is the producer's
 * gate (m3-t6's extraction, an API write), the schema is the log's backstop. Returns the normalized
 * {entry_id, type, speaker, content_hash, source, confirmed}. The RECORD speaks `type`; the EVENT maps
 * it to `kind` (standby-events.mjs — `type` is the envelope's discriminator, see the schema there).
 */
export function ValidateMemoryEntry(v, where = "entry") {
  if (!Obj(v)) Fail_(`${where} must be an object`);
  if (!IsValidMemoryEntryId(v.entry_id)) Fail_(`${where}.entry_id must be a memory entry id (me-...)`);
  if (!MEMORY_TYPES.has(v.type)) Fail_(`${where}.type must be one of ${[...MEMORY_TYPES].join(", ")}`);
  if (!(Str(v.speaker) || (typeof v.speaker === "number" && Number.isInteger(v.speaker) && v.speaker >= 1))) {
    Fail_(`${where}.speaker must be an email or an external user number`);
  }
  if (typeof v.content_hash !== "string" || !/^[0-9a-f]{64}$/.test(v.content_hash)) Fail_(`${where}.content_hash must be a blob hash`);
  if (!Obj(v.source)) Fail_(`${where}.source must be an object (message + range, or ledger)`);
  if (typeof v.confirmed !== "boolean") Fail_(`${where}.confirmed must be true or false`);
  return {
    entry_id: v.entry_id,
    type: v.type,
    speaker: v.speaker,
    content_hash: v.content_hash,
    source: v.source,
    confirmed: v.confirmed,
  };
}

// The fence a memory piece rides by PROVENANCE (§4.10 按来历装围栏): the owner's verbatim words (all three
// owner-owned kinds) vs a model summary of a person's own words. `entry` is the fold's record.
export function MemoryEntryFence(entry) {
  return entry?.type === "preference" ? FENCES.model_note : FENCES.owner_verbatim;
}

// When a preference's clock runs out (ms since epoch), or null when the entry never auto-expires.
export function PreferenceExpiresAt(entry) {
  if (entry?.type !== "preference") return null;
  const anchor = typeof entry.last_used === "string" ? entry.last_used : entry.added_at;
  if (typeof anchor !== "string") return null;
  const t = Date.parse(anchor);
  if (Number.isNaN(t)) return null;
  return t + MEMORY_PREFERENCE_UNUSED_MS;
}

const Expired_ = (e, now_ms) => e.expire === true || (PreferenceExpiresAt(e) != null && PreferenceExpiresAt(e) <= now_ms);

// The index set: live entries, newest touch first (§4.10: each entry one line; unconfirmed lessons wait
// for the owner's confirmation before they matter to a wake).
export function IndexEntries(entries, now_ms) {
  return Object.values(entries ?? {})
    .filter((e) => e != null && !e.rejected && !e.deleted && !Expired_(e, now_ms) && (e.confirmed === true || e.type !== "project_lesson"))
    .sort((a, b) => (Touch_(b) ?? 0) - (Touch_(a) ?? 0));
}

// The search set: everything not deleted or rejected — expired entries stay searchable (§4.10 退出索引仍可检索，不删除).
export function SearchEntries(entries) {
  return Object.values(entries ?? {}).filter((e) => e != null && !e.rejected && !e.deleted);
}

const Touch_ = (e) => Date.parse(typeof e.last_used === "string" ? e.last_used : e.added_at) || 0;

// ---- the index (the system prompt's stable memory section) ---------------------------------------------------

// One line's display text: cleaned like every fenced piece, folded to one line, capped — the index is a
// directory, not the content (§4.10 每条一行; the full text is memory_read/memory_search's).
function OneLiner_(text) {
  const s = CleanFenceText(text ?? "").replace(/[\r\n]+/g, " ").trim();
  if (s === "") return null;
  return s.length > INDEX_LINE_CAP ? `${s.slice(0, INDEX_LINE_CAP)}…` : s;
}

// A single attribute value: the composer's Attr_ recipe, local so this module does not reach into
// standby-context's privates.
function Attr_(v, cap = 120) {
  const s = CleanFenceText(String(v ?? "")).replace(/[\r\n]+/g, " ").trim();
  return s.length > cap ? `${s.slice(0, cap)}…` : s;
}

function IndexLine_(e, one, now_ms) {
  const attrs = [
    `fence="${MemoryEntryFence(e)}"`,
    `id="${Attr_(e.entry_id)}"`,
    `type="${Attr_(e.type)}"`,
    `speaker="${Attr_(e.speaker)}"`,
    `at="${Attr_(e.added_at)}"`,
    `src="${Attr_(JSON.stringify(e.source))}"`,
    ...(e.confirmed === true ? [] : [`confirmed="false"`]),
    ...(Expired_(e, now_ms) ? [`expired="true"`] : []),
  ].join(" ");
  return `<words ${attrs}>${one}</words>`;
}

// 200 lines AND 25 KB, both hard (§4.10): a line wall and a byte wall cut independently, and the count the
// caller reports into the wake's context.json is how many entries the consolidation still has to retire.
// The byte wall counts UTF-8 BYTES (Buffer.byteLength + the newline), not string code units — a wall of
// CJK lines counts three bytes per character, so the promised 25 KB bound means 25 KB on the wire.
function CapLines_(lines) {
  let kept = lines.slice(0, MEMORY_INDEX_MAX_LINES);
  let trimmed = lines.length - kept.length;
  let bytes = kept.reduce((acc, l) => acc + Buffer.byteLength(l, "utf8") + 1, 0);
  while (bytes > MEMORY_INDEX_MAX_BYTES && kept.length > 0) {
    const dropped = kept.pop();
    bytes -= Buffer.byteLength(dropped, "utf8") + 1;
    trimmed += 1;
  }
  return { lines: kept, trimmed, bytes };
}

/**
 * The memory index, as the system prompt's section renders it (§4.10 读路径第一层). Pure over the
 * projection: `entries` are p.memory.entries' values; `resolve_text(hash)` returns a blob's text or
 * null; `clean` drops every model-note (preference) line — a clean wake's dispatch gate must never read
 * a model's summary. Returns {lines, text, trimmed}; an unreadable blob renders "(unreadable)" like
 * every other consumer, never an error.
 */
export function BuildMemoryIndex({ entries, resolve_text = null, now_ms, clean = false }) {
  const items = IndexEntries(entries, now_ms);
  const lines = [];
  for (const e of items) {
    if (clean && MemoryEntryFence(e) === FENCES.model_note) continue;
    const text = typeof resolve_text === "function" ? resolve_text(e.content_hash) : null;
    if (text != null && typeof text !== "string") Fail_("resolve_text must return a string or null");
    lines.push(IndexLine_(e, OneLiner_(text) ?? "(unreadable)", now_ms));
  }
  const capped = CapLines_(lines);
  return { lines: capped.lines, text: capped.lines.join("\n"), trimmed: capped.trimmed, total: items.length };
}

// ---- the topic files (memory_read's source, one file per closed type) ------------------------------------------

/**
 * One markdown file per memory type over the INDEX set (§4.10 主题文件): full text, newest first. The
 * live memory_read serves the same content built fresh from the projection; these files are the version
 * store's stable artifact. Returns {topics: [{topic, text}]} — topic names are the closed type set, so a
 * topic name is always a safe file name.
 */
export function BuildMemoryTopics({ entries, resolve_text = null, now_ms }) {
  return [...MEMORY_TYPES].map((topic) => {
    const rows = IndexEntries(entries, now_ms).filter((e) => e.type === topic);
    const lines = [`# ${topic}`, ``];
    if (rows.length === 0) lines.push(`(no ${topic} entries)`);
    for (const e of rows) {
      const text = typeof resolve_text === "function" ? resolve_text(e.content_hash) : null;
      const confirmed = e.confirmed === true ? "" : " (unconfirmed)";
      const expires = PreferenceExpiresAt(e);
      lines.push(
        `## ${e.entry_id} — ${Attr_(e.speaker)} — ${e.added_at ?? "no date"}${confirmed}${expires != null ? ` — expires ${new Date(expires).toISOString()}` : ""}`,
        ``,
        text ?? "(unreadable)",
        ``,
      );
    }
    return { topic, text: lines.join("\n") };
  });
}

// ---- search & the prefetch selector (读路径第三层与第二层) ----------------------------------------------------

// All query tokens must appear (AND), case-insensitive, over the full text plus the speaker and the type.
const Tokens_ = (q) => String(q ?? "").toLowerCase().split(/[\s,;、，。]+/).filter((t) => t !== "");

/**
 * memory_search's answer over the SEARCH set (expired included, deleted/rejected never): full texts of
 * the matching entries, newest first, capped at MEMORY_SEARCH_MAX with `truncated` and `total` so a
 * capped answer never reads as "that was everything".
 */
export function SearchMemory({ entries, resolve_text = null, query, now_ms, max = MEMORY_SEARCH_MAX }) {
  const tokens = Tokens_(query);
  if (tokens.length === 0) return { matches: [], total: 0, truncated: false };
  const found = [];
  for (const e of SearchEntries(entries).sort((a, b) => (Touch_(b) ?? 0) - (Touch_(a) ?? 0))) {
    const text = typeof resolve_text === "function" ? resolve_text(e.content_hash) : null;
    const hay = `${e.type} ${String(e.speaker ?? "")} ${text ?? ""}`.toLowerCase();
    if (tokens.every((t) => hay.includes(t))) {
      found.push({
        entry_id: e.entry_id,
        type: e.type,
        speaker: e.speaker,
        fence: MemoryEntryFence(e),
        source: e.source,
        text: text ?? null,
      });
    }
  }
  return { matches: found.slice(0, max), total: found.length, truncated: found.length > max };
}

/**
 * The prefetch selector (§4.10 与本次唤醒涉及的人和仓库相关的条目预先放进用户消息): live entries whose
 * speaker is the request's author or the owner, capped — the m2-t3 composer's relevant_memory seam takes
 * exactly these {entry_id, fence, text} records. Pure; the composer passes its read_blob as resolve_text.
 *
 * Owner-verbatim rows rank BEFORE model-note summaries (newest first within each tier): the design pins
 * the owner's decisions and corrections as never-trimmed material for a related wake (§4.10 钉住), while
 * preference summaries are the trim ladder's last rung — so under the cap a crowd of preferences must
 * never crowd a ruling out (m4-t1's E2-E2: 4 prefs + 1 decision + 1 correction → the decision fell off).
 */
export function RelevantMemoryFor({ entries, resolve_text = null, author, owner_email, owner_external_id = null, now_ms, max = MEMORY_RELEVANT_MAX }) {
  // The owner arrives under §4.9's two representations — the email on API-origin rows, the immutable numeric
  // user id on channel-origin rows — and so do their memory entries' speakers. Both must be wanted, or a
  // GitLab-channel owner's own rulings never prefetch (and vice versa). Compare in string form: a replayed row
  // may carry the id as a string where the live one stored a number.
  const wanted = new Set([author, owner_email, owner_external_id].filter((x) => x != null).map(String));
  if (wanted.size === 0) return [];
  const verbatim = [];
  const notes = [];
  for (const e of IndexEntries(entries, now_ms)) {
    if (!wanted.has(String(e.speaker))) continue;
    const text = typeof resolve_text === "function" ? resolve_text(e.content_hash) : null;
    const row = { entry_id: e.entry_id, fence: MemoryEntryFence(e), text };
    (MemoryEntryFence(e) === FENCES.model_note ? notes : verbatim).push(row);
  }
  return [...verbatim, ...notes].slice(0, max);
}

// ---- the version store (§4.10 查看与回滚) ---------------------------------------------------------------------

/**
 * Cut a version: writes versions/<n>/{snapshot.json, index.md, topics/<type>.md} at once and refreshes
 * the live memory/index.md + memory/topics/ to the same render. `entries` is what the CALLER decided the
 * version holds (the consolidation passes the search set — everything not deleted or rejected); the
 * snapshot is metadata only, content stays in blobs. One call, consistent artifacts — a torn version cut
 * can never disagree with itself on disk.
 */
export function SnapshotMemoryVersion(paths, { version, at, entries, resolve_text = null, clean = false }) {
  if (!Number.isInteger(version) || version < 1) Fail_("version must be a positive integer");
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) Fail_("at must be a date");
  // The durable shape of a snapshot's entries is a KEYED object (ReadMemorySnapshot's contract — the
  // rollback looks entries up by id). The renderers take whatever the caller holds; the write normalizes
  // an array of records to the same map, so the API's Object.values(...) input and the consolidation's
  // records cut identically and the version can always be re-read.
  const entries_map = Array.isArray(entries) ? Object.fromEntries(entries.map((e) => [e.entry_id, e])) : entries;
  const index = BuildMemoryIndex({ entries: entries_map, resolve_text, now_ms: Date.parse(at), clean });
  const topics = BuildMemoryTopics({ entries: entries_map, resolve_text, now_ms: Date.parse(at) });

  const dir = paths.memory_version(version);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, "topics"), { recursive: true });
  mkdirSync(paths.memory_topics, { recursive: true });
  writeFileSync(join(dir, "snapshot.json"), `${JSON.stringify({ version, at, entries: entries_map }, null, 2)}\n`);
  writeFileSync(join(dir, "index.md"), index.text.length > 0 ? `${index.text}\n` : "");
  // The version's own topics and the live renders (memory/index.md + topics/) refresh to exactly what
  // this version holds — they are artifacts for humans; the next cut overwrites them whole, and a
  // rollback does not touch them (§4.10 整理时以主人的修改为准,事件为准绳).
  for (const t of topics) {
    writeFileSync(join(dir, "topics", `${t.topic}.md`), `${t.text}\n`);
    writeFileSync(paths.memory_topic(t.topic), `${t.text}\n`);
  }
  writeFileSync(paths.memory_index, index.text.length > 0 ? `${index.text}\n` : "");
  return index.trimmed;
}

/** The snapshot's entries as cut, or null when the version was never cut. */
export function ReadMemorySnapshot(paths, version) {
  try {
    const parsed = JSON.parse(readFileSync(join(paths.memory_version(version), "snapshot.json"), "utf8"));
    if (!Obj(parsed) || parsed.version !== version || !Obj(parsed.entries)) return null;
    return { version: parsed.version, at: parsed.at ?? null, entries: parsed.entries };
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

/** The cut versions, oldest first — an empty list before the first consolidation. */
export function ListMemorySnapshots(paths) {
  try {
    return readdirSync(paths.memory_versions)
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n >= 1)
      .sort((a, b) => a - b);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}

/** The entry-level difference between two snapshots, for the next consolidation's summary (§4.10 差异进摘要).
 *  A `changed` row carries `before`/`after` (content or confirmation moved) and/or `flags` (the entry was
 *  expired/merged — the consolidation's own ops, which a content hash alone could never show). */
export function DiffMemorySnapshots(prev, next) {
  const before = prev?.entries ?? {};
  const after = next?.entries ?? {};
  const added = [];
  const removed = [];
  const changed = [];
  for (const id of Object.keys(after)) if (before[id] == null) added.push(id);
  for (const id of Object.keys(before)) if (after[id] == null) removed.push(id);
  for (const id of Object.keys(after)) {
    const a = before[id];
    const b = after[id];
    if (a == null) continue;
    const content_moved = a.content_hash !== b.content_hash || a.confirmed !== b.confirmed;
    const flags_moved = (a.expire === true) !== (b.expire === true)
      || String(a.merged_into ?? null) !== String(b.merged_into ?? null);
    if (!content_moved && !flags_moved) continue;
    const row = { entry_id: id };
    if (content_moved) {
      row.before = { content_hash: a.content_hash, confirmed: a.confirmed === true };
      row.after = { content_hash: b.content_hash, confirmed: b.confirmed === true };
    }
    if (flags_moved) {
      row.flags = {
        before: { expire: a.expire === true, merged_into: a.merged_into ?? null },
        after: { expire: b.expire === true, merged_into: b.merged_into ?? null },
      };
    }
    changed.push(row);
  }
  return { added, removed, changed };
}

// ---- the proposed / quarantine ledgers (JSONL, §4.10) ---------------------------------------------------------

/** Append one record per line to the proposed or quarantine ledger — the m3-t6 extraction's inbox shape. */
export function AppendMemoryLedger(paths, which, records) {
  if (which !== "proposed" && which !== "quarantine") Fail_("ledger must be proposed or quarantine");
  if (!Array.isArray(records)) Fail_("records must be an array");
  const file = which === "proposed" ? paths.memory_proposed : paths.memory_quarantine;
  mkdirSync(paths.memory, { recursive: true });
  for (const rec of records) appendFileSync(file, `${JSON.stringify(rec)}\n`);
}

/** Read a ledger back, oldest first; an unparseable line is SKIPPED — the line stays for a human, the read never dies. */
export function ReadMemoryLedger(paths, which) {
  if (which !== "proposed" && which !== "quarantine") Fail_("ledger must be proposed or quarantine");
  const file = which === "proposed" ? paths.memory_proposed : paths.memory_quarantine;
  try {
    const raw = readFileSync(file, "utf8");
    const out = [];
    for (const line of raw.split("\n")) {
      if (line.trim() === "") continue;
      try {
        out.push(JSON.parse(line));
      } catch { /* skipped, not deleted — the service's fault path keeps unparseable lines visible */ }
    }
    return out;
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}

// ---- the owner's edits and the rollback's forward-repair events ------------------------------------------------

/**
 * The owner's PATCH/DELETE events (§4.10 主人经 API 修改、删除…都记成事件): one memory_entry_changed per
 * act. `edit` carries the new blob hash; `expire`/`delete` mark only. The event schema's cross-check
 * enforces the same pairing — the pair of gates mirrors every other producer's shape layer.
 */
export function OwnerMemoryChangeEvents({ entry_id, by, change, content_hash = null }) {
  if (change !== "edit" && change !== "expire" && change !== "delete") Fail_(`change must be edit, expire or delete (got ${JSON.stringify(change)})`);
  const needs = change === "edit";
  if (needs && (typeof content_hash !== "string" || !/^[0-9a-f]{64}$/.test(content_hash))) Fail_("edit must carry the new content_hash");
  if (!needs && content_hash != null) Fail_("expire/delete must not carry content_hash");
  return [{ type: "memory_entry_changed", entry_id, by, change, ...(content_hash != null ? { content_hash } : {}) }];
}

/**
 * The rollback's events (§4.10 任何版本可退回, forward-repair, never a rewrite): against the TARGET
 * snapshot, every entry the current state lost or changed gets a `restore` back to the target's content,
 * every entry added after the target gets a `delete`, and the last event is the memory_rollback marker
 * (its from/to cross-check lives in the schema). Returns the events in fold order; the caller appends
 * them as ONE batch so a crash leaves either the old version or the new one, never half a repair.
 */
export function RollbackMemoryEvents({ current_entries, snapshot_entries, from_version, to_version, by }) {
  if (!Number.isInteger(to_version) || to_version < 1) Fail_("to_version must be a positive integer");
  if (!Number.isInteger(from_version) || from_version <= to_version) Fail_("from_version must be greater than to_version");
  const events = [];
  for (const [id, snap] of Object.entries(snapshot_entries ?? {})) {
    const cur = current_entries?.[id];
    const lost = cur == null || cur.deleted === true || cur.expire === true || cur.content_hash !== snap.content_hash;
    if (!lost) continue;
    events.push({ type: "memory_entry_changed", entry_id: id, by, change: "restore", content_hash: snap.content_hash });
  }
  for (const id of Object.keys(current_entries ?? {})) {
    if (snapshot_entries?.[id] == null) events.push({ type: "memory_entry_changed", entry_id: id, by, change: "delete" });
  }
  events.push({ type: "memory_rollback", from_version, to_version, by });
  return { events, restored: events.filter((e) => e.type === "memory_entry_changed" && e.change === "restore").length, deleted: events.filter((e) => e.type === "memory_entry_changed" && e.change === "delete").length };
}

// ---- the API's view state (GET /memory renders what the owner sees) --------------------------------------------

/**
 * One entry's view state for the owner's GET — the words the API answers with, derived from the same
 * flags the index and search sets use, so the three surfaces can never disagree about an entry.
 */
export function MemoryViewState(e, now_ms) {
  if (e?.deleted === true) return "deleted";
  if (e?.rejected === true) return "rejected";
  if (e?.expire === true || Expired_(e, now_ms)) return "expired";
  if (e?.confirmed !== true && e?.type === "project_lesson") return "unconfirmed";
  return "active";
}