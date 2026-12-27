// web/server/services/transcript-mirror.mjs
//
// D1 — independent, web-owned transcript snapshot mirror. Decoupled from the
// CLI and from CleanupCliConversations_: snapshots live under the per-session
// storage dir and are only removed when the WEB session is deleted.
//
// Capture trigger is NOT a file watcher: pty-lifecycle calls SnapshotIfValid_
// at the PTY idle-edge (a completed, flushed turn) + on PTY exit, and
// shutdown.mjs forces a final snapshot before killing PTYs. See spec
// docs/superpowers/specs/2026-06-07-session-never-lose-design.md §4.2.

import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync,
  statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, basename, dirname } from "node:path";
import { createHash } from "node:crypto";
import { CountMessageRecords_, IsResumableTranscript_ } from "./transcript-validator.mjs";

export const N_SNAPSHOTS = 5; // keep last N valid snapshots per session

export class TranscriptMirror {
  /** @param {object} ctx AppContext — only ctx.config.data_dir is read. */
  constructor(ctx) {
    this.data_dir_ = ctx.config.data_dir;
    // Monotonic counter making each .corrupt-<ts> evidence name unique even
    // when two restores land in the same millisecond (crash-loop double-respawn).
    this.restore_seq_ = 0;
  }

  TranscriptDir_(session_id) {
    return join(this.data_dir_, "sessions", session_id, "transcript");
  }
  SnapshotsDir_(session_id) {
    return join(this.TranscriptDir_(session_id), "snapshots");
  }
  MetaPath_(session_id) {
    return join(this.TranscriptDir_(session_id), "meta.json");
  }

  ReadMeta_(session_id) {
    const p = this.MetaPath_(session_id);
    if (!existsSync(p)) return { cli_uuid: null, latest_hash: null, snapshots: [] };
    try {
      const m = JSON.parse(readFileSync(p, "utf8"));
      if (m && Array.isArray(m.snapshots)) return m;
    } catch { /* corrupt meta — rebuilt below by callers */ }
    return { cli_uuid: null, latest_hash: null, snapshots: [] };
  }

  WriteMeta_(session_id, meta) {
    const p = this.MetaPath_(session_id);
    const tmp = p + ".tmp";
    writeFileSync(tmp, JSON.stringify(meta));
    renameSync(tmp, p);
  }

  /**
   * Snapshot src_jsonl_path IFF it is a resumable transcript and differs from
   * the latest snapshot. Returns true when a new snapshot was written.
   * Never throws on a missing/unreadable/stub source — returns false.
   */
  SnapshotIfValid_(session_id, src_jsonl_path) {
    let text;
    try {
      text = readFileSync(src_jsonl_path, "utf8");
    } catch {
      return false; // missing / unreadable
    }
    const msg_count = CountMessageRecords_(text);
    if (msg_count < 1) return false; // stub / invalid — never mirror

    const hash = createHash("sha1").update(text).digest("hex");
    const meta = this.ReadMeta_(session_id);
    // Dedup is load-bearing: the idle-edge trigger and the PTY-exit trigger can
    // both fire for the same final turn. Identical bytes → identical hash → we
    // skip the duplicate snapshot rather than writing it twice.
    if (meta.latest_hash === hash) return false; // unchanged

    const dir = this.SnapshotsDir_(session_id);
    mkdirSync(dir, { recursive: true });
    const stem = basename(src_jsonl_path).replace(/\.jsonl$/, ""); // cli_uuid
    const ts = Date.now();
    const name = `${stem}.${ts}.${hash.slice(0, 8)}.jsonl`;
    const snap_path = join(dir, name);
    const tmp = snap_path + ".tmp";
    writeFileSync(tmp, text);
    renameSync(tmp, snap_path);

    meta.cli_uuid = stem;
    meta.latest_hash = hash;
    meta.snapshots = [
      ...meta.snapshots,
      { name, ts, size: Buffer.byteLength(text), msg_count, hash },
    ];
    this.PruneSnapshots_(session_id, meta);
    this.WriteMeta_(session_id, meta);
    return true;
  }

  /** Keep the most recent N_SNAPSHOTS by ts; unlink the older snapshot files. */
  PruneSnapshots_(session_id, meta) {
    const dir = this.SnapshotsDir_(session_id);
    const sorted = [...meta.snapshots].sort((a, b) => b.ts - a.ts);
    const keep = sorted.slice(0, N_SNAPSHOTS);
    const drop = sorted.slice(N_SNAPSHOTS);
    for (const s of drop) {
      try { unlinkSync(join(dir, s.name)); } catch { /* already gone */ }
    }
    meta.snapshots = keep;
  }

  /**
   * Path of the newest snapshot that is STILL a resumable transcript, or null.
   * Prefers meta order; falls back to scanning the dir if meta is missing/corrupt.
   */
  LatestValidSnapshotPath_(session_id) {
    const dir = this.SnapshotsDir_(session_id);
    if (!existsSync(dir)) return null;
    const meta = this.ReadMeta_(session_id);
    let names;
    if (meta.snapshots.length > 0) {
      names = [...meta.snapshots].sort((a, b) => b.ts - a.ts).map((s) => s.name);
    } else {
      // meta corrupt/missing — scan dir, newest mtime first.
      names = readdirSync(dir)
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m)
        .map((x) => x.f);
    }
    for (const name of names) {
      const p = join(dir, name);
      if (IsResumableTranscript_(p)) return p;
    }
    return null;
  }

  /**
   * Restore the live transcript from the latest valid snapshot.
   *   - If live exists, rename it to <live>.corrupt-<ts> (Q4 evidence).
   *   - Atomically copy the snapshot into the live path.
   * Returns false (no-op) when there is no valid snapshot to restore from.
   */
  RestoreFromMirror_(session_id, live_jsonl_path) {
    const snap = this.LatestValidSnapshotPath_(session_id);
    if (!snap) return false;
    // IRON RULE — read the snapshot BEFORE touching the live file. If the
    // snapshot was pruned between LatestValidSnapshotPath_ and here, or is
    // unreadable, bail without destroying the existing transcript. A session
    // must never be left with NO on-disk copy.
    let text;
    try { text = readFileSync(snap, "utf8"); }
    catch { return false; }
    // IRON RULE — do the space-consuming write FIRST, into a temp sibling,
    // BEFORE the live file is disturbed. Disk-full (ENOSPC) is exactly when
    // never-lose matters most: if the write fails here the live transcript is
    // still untouched, so we clean the partial temp and bail rather than leave
    // the session with no on-disk copy. Only once the good bytes are safely on
    // disk do we move the corrupt live aside and atomically swap — both of
    // those are directory-entry renames that need no extra space.
    mkdirSync(dirname(live_jsonl_path), { recursive: true });
    const tmp = `${live_jsonl_path}.restore-tmp`;
    try {
      writeFileSync(tmp, text);
    } catch (err) {
      try { unlinkSync(tmp); } catch { /* nothing (or partial) to remove */ }
      console.warn(`[recovery] session ${session_id}: snapshot write failed (${err.message}); live transcript left intact`);
      return false;
    }
    if (existsSync(live_jsonl_path)) {
      // Preserve the corrupt live as .corrupt evidence (Q4). Best-effort: if
      // the rename fails we deliberately do NOT delete the live file — the
      // atomic rename below replaces it regardless on POSIX, so a failed
      // evidence-copy never loses data. The monotonic seq keeps the evidence
      // name unique across same-millisecond restores.
      const corrupt = `${live_jsonl_path}.corrupt-${Date.now()}.${this.restore_seq_++}`;
      try { renameSync(live_jsonl_path, corrupt); } catch { /* keep live; rename below replaces it */ }
    }
    renameSync(tmp, live_jsonl_path);
    console.log(`[recovery] session ${session_id}: live transcript invalid/missing, restored from mirror ${basename(snap)} (${CountMessageRecords_(text)} msgs)`);
    return true;
  }
}
