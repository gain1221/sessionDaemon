// web/server/services/team-watcher.mjs
//
// Per-team file watcher that broadcasts WS updates when tasks.json or
// meta.json changes on disk.  External writers (the CLI tools issuing
// loopback HTTP calls to this server) trigger the change; this watcher
// converts disk changes back into WS events the UI subscribes to.
//
// Why chokidar (spec §Y3 / R1):
//   - macOS FSEvents collapses tmp+rename into either "change" OR "add",
//     depending on whether the inode survives.  We listen on both events.
//   - `awaitWriteFinish` debounces partial writes so we never read a
//     half-written tasks.json (proper-lockfile + rename is already atomic,
//     but FSEvents can fire before the rename completes).
//
// Throttling (spec §6 / 200ms):
//   - During a burst of writes (e.g. lead creating 5 tasks in a loop) we
//     emit at most one TEAM_TASK_UPDATED per task per 200ms window — the
//     latest task value wins.
import { WatchWithFallback } from "./resilient-watch.mjs";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  MakeTeamTaskUpdatedMessage,
  MakeTeamTaskRemovedMessage,
  MakeTeamMetaChangedMessage,
} from "../protocol.mjs";

const TASK_THROTTLE_MS = 200;

export class TeamWatcher {
  /**
   * @param {object} ctx  AppContext — used for ctx.wss to broadcast.
   */
  constructor(ctx) {
    this.ctx = ctx;
    /** @type {Map<string, import("chokidar").FSWatcher>} team_id → watcher */
    this.watchers = new Map();
    /** @type {Map<string, Map<string, object>>} team_id → (task_id → last task snapshot) */
    this.snapshots = new Map();
    /** @type {Map<string, string>} team_id → JSON-stringified last meta */
    this.meta_snapshots = new Map();
    /** @type {Map<string, { task: object, timer: NodeJS.Timeout }>} `${team_id}:${task_id}` → pending broadcast */
    this.pending = new Map();
  }

  /**
   * Begin watching a team's directory.  Idempotent.
   * @param {string} team_id
   * @param {string} team_dir  Absolute path to <teams_root>/<team_id>/.
   */
  Start(team_id, team_dir) {
    if (this.watchers.has(team_id)) return;
    const w = WatchWithFallback(team_dir, {
      // Ignore dotfiles + lockfile artifacts (proper-lockfile creates
      // tasks.json.lock dirs that would otherwise churn).  Matched against
      // the BASENAME only — a regex like /(^|[/\\])\../ would refuse to
      // scan the canonical .claude/teams/<id>/ storage because the parent
      // path contains a dot-prefixed segment.
      ignored: (p) => {
        const name = basename(p);
        if (!name || name === "." || name === "..") return false;
        if (name.startsWith(".")) return true;
        if (name.endsWith(".tmp")) return true;
        if (name.endsWith(".lock") || name.includes(".lock/") || name.includes(".lock\\")) return true;
        // M-3: corrupt backups are written as `tasks.json.corrupt-<ts>` by
        // team-task-store ReadTasks (see line 60).  The old startsWith
        // check never matched — basenames start with `tasks`, not `.`.
        if (/\.corrupt-\d+$/.test(name)) return true;
        return false;
      },
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 10 },
    });
    const handler = (path) => this.OnChange_(team_id, path);
    w.on("change", handler);
    w.on("add", handler);
    w.on("error", (err) => {
      console.warn(`[team-watcher] team=${team_id} error: ${err.message}`);
    });
    this.watchers.set(team_id, w);
    this.snapshots.set(team_id, new Map());
  }

  /**
   * Stop watching a team and clear its snapshot + pending broadcasts.
   * Returns a Promise that resolves once chokidar has released its handles.
   */
  async Stop(team_id) {
    const w = this.watchers.get(team_id);
    if (!w) return;
    this.watchers.delete(team_id);
    this.snapshots.delete(team_id);
    this.meta_snapshots.delete(team_id);
    // Cancel pending broadcasts for this team.
    for (const [key, entry] of this.pending) {
      if (key.startsWith(`${team_id}:`)) {
        clearTimeout(entry.timer);
        this.pending.delete(key);
      }
    }
    await w.close();
  }

  /**
   * Stop every watcher (graceful shutdown).
   */
  async StopAll() {
    const ids = [...this.watchers.keys()];
    await Promise.all(ids.map((id) => this.Stop(id)));
  }

  OnChange_(team_id, path) {
    const name = basename(path);
    if (name === "tasks.json") this.HandleTasksChange_(team_id, path);
    else if (name === "meta.json") this.HandleMetaChange_(team_id, path);
  }

  HandleTasksChange_(team_id, path) {
    let cur;
    try {
      cur = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // Half-written / corrupt — ignore this event; the next stable write
      // will trigger another change.
      return;
    }
    if (!cur || !Array.isArray(cur.tasks)) return;
    const snap = this.snapshots.get(team_id) || new Map();
    const next_snap = new Map();
    const changed = [];
    const seen_ids = new Set();
    for (const t of cur.tasks) {
      seen_ids.add(t.id);
      next_snap.set(t.id, t);
      const old = snap.get(t.id);
      if (!old || !JsonEq_(old, t)) changed.push(t);
    }
    // Tasks that disappeared (e.g. fully purged) — broadcast removal.
    for (const [tid] of snap) {
      if (!seen_ids.has(tid)) {
        this.BroadcastNow_(MakeTeamTaskRemovedMessage(team_id, tid));
      }
    }
    this.snapshots.set(team_id, next_snap);
    for (const t of changed) this.ScheduleTaskBroadcast_(team_id, t);
  }

  HandleMetaChange_(team_id, path) {
    let raw;
    try {
      raw = readFileSync(path, "utf8");
    } catch { return; }
    let meta;
    try { meta = JSON.parse(raw); } catch { return; }
    // chokidar can fire both `add` and `change` for the same file on macOS
    // (FSEvents semantics around stat/rename).  Dedupe on JSON content so the
    // UI never sees an identical TEAM_META_CHANGED twice in a row.
    const prev = this.meta_snapshots.get(team_id);
    const fresh = JSON.stringify(meta);
    if (prev === fresh) return;
    this.meta_snapshots.set(team_id, fresh);
    this.BroadcastNow_(MakeTeamMetaChangedMessage(team_id, meta));
  }

  /**
   * Coalesce TEAM_TASK_UPDATED events per task: only the latest task value
   * within a 200ms window is sent.
   */
  ScheduleTaskBroadcast_(team_id, task) {
    const key = `${team_id}:${task.id}`;
    const existing = this.pending.get(key);
    if (existing) {
      existing.task = task; // overwrite — latest value wins
      return;
    }
    const entry = {
      task,
      timer: setTimeout(() => {
        const final = this.pending.get(key);
        this.pending.delete(key);
        if (!final) return;
        this.BroadcastNow_(MakeTeamTaskUpdatedMessage(team_id, final.task));
      }, TASK_THROTTLE_MS),
    };
    this.pending.set(key, entry);
  }

  BroadcastNow_(msg) {
    if (!this.ctx || !this.ctx.wss) return;
    const payload = JSON.stringify(msg);
    for (const client of this.ctx.wss.clients) {
      if (client.readyState === client.OPEN) client.send(payload);
    }
    try { this.ctx?.node_mirror_publish?.(msg, msg?.session_id ?? null); } catch {}
  }
}

// Stringify compare is fine for the small task objects (sub-1KB each).
function JsonEq_(a, b) {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}
