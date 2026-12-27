// web/server/services/standby-fold-memory.mjs
//
// The fold's long-term memory domain (§4.10): the entries and their version/flag changes, the quarantine
// list, the consolidation anchors, and the per-speaker extraction watermark. One handler table keyed by
// event type — ApplyStandbyEvent (standby-state.mjs) looks the type up here before its own switch.
//
// Each handler is the case body it replaces: `(p, ev)` over the projection, mutating it, and throwing
// StandbyFoldError where the stream is impossible (§4.3: a fault in a re-fold, never a skip). Like the rest
// of the fold it is a PURE FUNCTION OF THE EVENTS — no clock, no disk.

import { StandbyFoldError, Request_, RollUsageDay_, GreaterPosition } from "./standby-fold-helpers.mjs";

// memory_entry_confirmed / memory_entry_rejected / memory_entry_changed: a decision on, or a later change
// to, an entry that already exists.
function MemoryEntryChanged_(p, ev) {
  const e = p.memory.entries[ev.entry_id];
  if (!e) throw new StandbyFoldError(`memory entry ${ev.entry_id} changed before it existed`);
  if (ev.type === "memory_entry_confirmed") e.confirmed = true;
  if (ev.type === "memory_entry_rejected") e.rejected = true;
  if (ev.type === "memory_entry_changed") {
    if (ev.change === "restore") {
      // Forward-repair (§4.10 任何版本可退回): a rollback never rewrites history — the restore
      // clears the deletion/expiry flags the post-target events set and puts the target's content
      // back. A rejection stays: it is a decision, not a change a version returns.
      e.deleted = false;
      e.expire = false;
      e.content_hash = ev.content_hash;
    } else {
      // The record's flag names are the consumers' contract (IndexEntries/SearchEntries/
      // MemoryViewState read `deleted`/`expire`), so each change word maps to its flag EXPLICITLY —
      // the event's word and the record's name differ for "delete", an edit sets no flag at all,
      // and a merge retires the original the same way an expire does (out of the index, still
      // retrievable, pointing at the entry that carries it on — §4.10 合并后的偏好仍能追溯到本人).
      if (ev.change === "expire") e.expire = true;
      if (ev.change === "delete") e.deleted = true;
      if (ev.change === "edit") e.content_hash = ev.content_hash;
      if (ev.change === "merge") {
        e.merged_into = ev.merged_into ?? null;
        e.expire = true;
      }
    }
  }
}

export const FOLD_MEMORY = {
  memory_entry_added(p, ev) {
    p.memory.entries[ev.entry_id] = {
      entry_id: ev.entry_id,
      // The event carries the entry's closed type as `kind` (the envelope's `type` is the
      // discriminator); the record stores it under the field the memory model speaks: `type`.
      type: ev.kind,
      speaker: ev.speaker,
      content_hash: ev.content_hash,
      source: ev.source,
      confirmed: ev.confirmed,
      // The envelope's clock: the index's recency order and the preference decay's fallback anchor
      // when the entry was never used (§4.10 衰减).
      added_at: ev.ts,
    };
  },
  memory_entry_confirmed: MemoryEntryChanged_,
  memory_entry_rejected: MemoryEntryChanged_,
  memory_entry_changed: MemoryEntryChanged_,
  memory_version_created(p, ev) {
    p.memory.version = ev.version;
  },
  memory_rollback(p, ev) {
    p.memory.version = ev.to_version;
  },
  memory_quarantined(p, ev) {
    p.memory.quarantined = p.memory.quarantined ?? [];
    p.memory.quarantined.push(ev.entry_id);
  },
  memory_consolidation(p, ev) {
    p.memory.version = ev.version;
    // The due scan's anchors (§4.10 每天一次,或候选攒够时): the envelope clock of the last run and
    // the standing-preference count AFTER its ops folded — candidate growth measures from there.
    p.memory.consolidated_at = ev.ts ?? null;
    p.memory.consolidated_standing = Number.isInteger(ev.standing) ? ev.standing : null;
    // The consolidation call rolls into the shared day envelope like the extraction's (§4.16) —
    // the roll lives HERE, in the fold, whatever event happens to cross midnight first.
    RollUsageDay_(p, ev.ts);
    if (typeof ev.cost_usd === "number") p.usage.cost_usd += ev.cost_usd;
  },
  memory_used(p, ev) {
    const e = p.memory.entries[ev.entry_id];
    // An index line is not a use (§4.10 衰减): only full text into the wake's user message
    // ("message") or a memory_read hit ("read") re-clocks the preference's decay timer.
    if (e && ev.context !== "index") e.last_used = ev.ts ?? null;
  },
  memory_extraction_run(p, ev) {
    const r = Request_(p, ev.request_id);
    r.memory_extracted = r.memory_extracted ?? {};
    const key = String(ev.speaker);
    // Advance-only, like every cursor: a replayed or raced run can only move the speaker's watermark
    // forward — the increment behind it was already offered to a call, and a rerun re-works the same
    // words (the batch key keeps the writes idempotent either way).
    const prev = r.memory_extracted[key];
    if (prev == null || GreaterPosition(ev.through_position, prev)) r.memory_extracted[key] = ev.through_position;
    // The extraction's spend rides the shared day envelope (§4.16 协调者每天 30 美元含记忆的抽取——
    // the same roll as the digest's, one counter, one gate).
    RollUsageDay_(p, ev.ts);
    if (typeof ev.cost_usd === "number") p.usage.cost_usd += ev.cost_usd;
  },
};
