// web/server/services/team-task-store.mjs
//
// Per-team task list + audit log, persisted to:
//   <team_dir>/tasks.json   — current task array (atomic write)
//   <team_dir>/events.log   — append-only JSONL audit (CreateTask, ClaimTask, ...)
//
// All writes go through `WithLock(team_dir, fn)`, which serializes same-
// process callers on a per-team FIFO mutex and additionally holds a
// `proper-lockfile` advisory lock on tasks.json as the cross-process guard.
// stale: 10s lets a dead-PID lock be auto-reclaimed (mandatory per spec §4
// "硬依赖").  Issue #53: the file lock alone starved concurrent claims
// (bounded retries), so it is no longer the primary serialization.
//
// Status enum (spec §3 RED-R1 — "claimed" intermediate state was deleted):
//   "pending" | "in_progress" | "completed" | "failed" | "stale"
//
// Size cap (spec §3): tasks.json must not exceed 1 MiB; CreateTask throws
// rather than write a too-big file.  events.log is unbounded — operator
// rotation concern only.
//
// Corrupt-JSON recovery: ReadTasks renames a malformed file to
// `tasks.json.corrupt-<ts>`, appends a `tasks_corrupt` audit event, and
// returns an empty task list so the team keeps functioning.
import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  appendFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Mutex } from "async-mutex";
import lockfile from "proper-lockfile";

const MAX_TASKS_BYTES = 1024 * 1024;

const TASKS_PATH = (team_dir) => join(team_dir, "tasks.json");
const EVENTS_PATH = (team_dir) => join(team_dir, "events.log");

// In-process FIFO mutex per team directory.
//
// proper-lockfile alone is a bounded-retry lottery: a lock attempt gets
// only `retries + 1` tries before throwing ELOCKED, so a burst of N
// concurrent claims where N >> retries starves almost every caller
// (issue #53: 8 claimants × 32 tasks → 237/256 claims threw "Lock file is
// already being held", and under load whole tasks ended with 0 winners).
// Same-process callers now queue here; the file lock stays as the cross-
// process guard (the CLI never writes tasks.json directly — claims go
// through the HTTP API — but a second server process could).
const _dir_mutexes = new Map();

function GetDirMutex(team_dir) {
  let mu = _dir_mutexes.get(team_dir);
  if (!mu) {
    mu = new Mutex();
    _dir_mutexes.set(team_dir, mu);
  }
  return mu;
}

async function WithLock(team_dir, fn) {
  return GetDirMutex(team_dir).runExclusive(async () => {
    // proper-lockfile requires the target file to exist.
    if (!existsSync(TASKS_PATH(team_dir))) {
      AtomicWriteTasks_Unlocked(team_dir, { version: 1, tasks: [] });
    }
    // Cross-process guard only — same-process contention is already
    // serialized above, so a small retry budget suffices.
    const release = await lockfile.lock(TASKS_PATH(team_dir), {
      retries: { retries: 10, minTimeout: 20, maxTimeout: 200, randomize: true },
      stale: 10_000,
    });
    try {
      return await fn();
    } finally {
      await release();
    }
  });
}

function ReadTasks(team_dir) {
  const p = TASKS_PATH(team_dir);
  if (!existsSync(p)) return { version: 1, tasks: [] };
  const raw = readFileSync(p, "utf8");
  try {
    return JSON.parse(raw);
  } catch (e) {
    const backup = p + `.corrupt-${Date.now()}`;
    try {
      renameSync(p, backup);
    } catch { /* best-effort */ }
    AppendEvent(team_dir, { type: "tasks_corrupt", backup, error: e.message });
    return { version: 1, tasks: [] };
  }
}

function AtomicWriteTasks_Unlocked(team_dir, data) {
  const json = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(json) > MAX_TASKS_BYTES) {
    throw new Error(`tasks.json exceeds ${MAX_TASKS_BYTES} bytes`);
  }
  const tmp = TASKS_PATH(team_dir) + ".tmp";
  writeFileSync(tmp, json, "utf8");
  renameSync(tmp, TASKS_PATH(team_dir));
}

export function AppendEvent(team_dir, event) {
  try {
    appendFileSync(
      EVENTS_PATH(team_dir),
      JSON.stringify({ ts: Date.now(), ...event }) + "\n",
      "utf8",
    );
  } catch (e) {
    // events.log is best-effort — never let logging failure abort the write.
    console.warn(`[team-task-store] events.log append failed: ${e.message}`);
  }
}

/**
 * Snapshot read (no lock). Safe for read-only queries from HTTP handlers;
 * not safe inside a read-modify-write cycle.
 * @returns {{ version: number, tasks: object[] }}
 */
export function ListTasks(team_dir) {
  return ReadTasks(team_dir);
}

/**
 * Create a new pending task.  `created_by` is the lead's agent_id
 * (server-side role check enforces lead-only in the route, spec §5.4).
 *
 * @param {string} team_dir
 * @param {string} agent_id          caller (must be lead — enforced upstream)
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.description
 * @param {string|null} [opts.assigned_to]   pre-assign to a teammate
 * @param {string[]} [opts.dependencies]     task ids this one waits on
 * @returns {Promise<{ ok: true, task_id: string } | { ok: false, reason: string }>}
 */
export async function CreateTask(team_dir, agent_id, opts) {
  return WithLock(team_dir, async () => {
    const cur = ReadTasks(team_dir);
    const task = {
      id: randomUUID(),
      title: opts.title,
      description: opts.description,
      status: "pending",
      assigned_to: opts.assigned_to ?? null,
      created_by: agent_id,
      created_at: Date.now(),
      claimed_at: null,
      completed_at: null,
      last_heartbeat: null,
      dependencies: Array.isArray(opts.dependencies) ? opts.dependencies : [],
      artifact_paths: [],
      result_summary: null,
    };
    cur.tasks.push(task);
    try {
      AtomicWriteTasks_Unlocked(team_dir, cur);
    } catch (e) {
      // Roll back the in-memory mutation and surface the cap error to caller.
      cur.tasks.pop();
      return { ok: false, reason: e.message };
    }
    AppendEvent(team_dir, { type: "task_created", task_id: task.id, by: agent_id });
    return { ok: true, task_id: task.id };
  });
}

/**
 * Claim a pending task. Direct pending → in_progress transition (spec §3
 * RED-R1: no "claimed" intermediate state).  Dependencies must all be
 * "completed".  Returns the full updated task on success.
 */
export async function ClaimTask(team_dir, task_id, agent_id) {
  return WithLock(team_dir, async () => {
    const cur = ReadTasks(team_dir);
    const t = cur.tasks.find((x) => x.id === task_id);
    if (!t) return { ok: false, reason: "task_not_found" };
    if (t.status !== "pending") return { ok: false, reason: `task_status_${t.status}` };

    const deps_ok = t.dependencies.every((dep) => {
      const d = cur.tasks.find((x) => x.id === dep);
      return d && d.status === "completed";
    });
    if (!deps_ok) return { ok: false, reason: "dependencies_not_met" };

    t.status = "in_progress";
    t.assigned_to = agent_id;
    t.claimed_at = Date.now();
    t.last_heartbeat = Date.now();
    AtomicWriteTasks_Unlocked(team_dir, cur);
    AppendEvent(team_dir, { type: "task_claimed", task_id, by: agent_id });
    return { ok: true, task: t };
  });
}

/**
 * Submit a task result.  `opts.status` is "completed" or "failed".
 * `opts.artifact_paths` are validated against `..` and absolute-path escapes.
 */
export async function SubmitTask(team_dir, task_id, agent_id, opts) {
  if (opts.status !== "completed" && opts.status !== "failed") {
    return { ok: false, reason: "invalid_status" };
  }
  const paths = Array.isArray(opts.artifact_paths) ? opts.artifact_paths : [];
  for (const p of paths) {
    if (typeof p !== "string" || p.length === 0) return { ok: false, reason: "artifact_path_invalid" };
    if (p.includes("..") || p.startsWith("/") || p.includes("\0")) {
      return { ok: false, reason: "artifact_path_escape" };
    }
  }

  return WithLock(team_dir, async () => {
    const cur = ReadTasks(team_dir);
    const t = cur.tasks.find((x) => x.id === task_id);
    if (!t) return { ok: false, reason: "task_not_found" };
    // Status check first — `assigned_to` is null on pending tasks, so
    // reporting `not_assignee` for a pending task is misleading.
    if (t.status !== "in_progress") return { ok: false, reason: `task_status_${t.status}` };
    if (t.assigned_to !== agent_id) return { ok: false, reason: "not_assignee" };

    t.status = opts.status;
    t.result_summary = opts.result_summary ?? null;
    t.artifact_paths = paths;
    t.completed_at = Date.now();
    AtomicWriteTasks_Unlocked(team_dir, cur);
    AppendEvent(team_dir, { type: "task_submitted", task_id, status: opts.status, by: agent_id });
    return { ok: true };
  });
}

/**
 * Refresh the heartbeat on an in-progress task assigned to this agent.
 * Silent no-op if status/assignee don't match — heartbeats are not worth
 * blowing up a worker over.
 */
export async function UpdateHeartbeat(team_dir, task_id, agent_id) {
  return WithLock(team_dir, async () => {
    const cur = ReadTasks(team_dir);
    const t = cur.tasks.find((x) => x.id === task_id);
    if (!t || t.assigned_to !== agent_id || t.status !== "in_progress") {
      return { ok: false };
    }
    t.last_heartbeat = Date.now();
    AtomicWriteTasks_Unlocked(team_dir, cur);
    return { ok: true };
  });
}

/**
 * Roll a stale in-progress task back to pending so another teammate can
 * pick it up.  Called by team-stale-scanner and the /leave handler.
 * Records `task_stale_reclaimed` in events.log for audit.
 *
 * @param {string} team_dir
 * @param {string} task_id
 * @param {object} [opts]
 * @param {number} [opts.min_heartbeat_age_ms]
 *        If set, abort the rollback when the task's last_heartbeat is
 *        younger than this threshold.  The stale-scanner reads heartbeat
 *        outside the flock to decide candidacy; this re-check inside the
 *        flock plugs the race where the worker bumps heartbeat between
 *        the read and the rollback (spec §5.6 / I4).
 *        Returns `{ ok: false, reason: "heartbeat_fresh" }` on skip.
 * @param {string} [opts.expected_assignee]
 *        If set, abort the rollback when the task is currently held by a
 *        different agent.  The /leave handler passes the caller_id here so
 *        a teammate who claims they're "leaving with task X" can only
 *        release a task X that is actually still theirs — preventing one
 *        teammate from clobbering another's claim (spec §5.6 / I5).
 *        Returns `{ ok: false, reason: "not_assignee" }` on skip.
 * @returns {Promise<{ ok: true } | { ok: false, reason?: string }>}
 */
export async function RollbackStale(team_dir, task_id, opts = {}) {
  return WithLock(team_dir, async () => {
    const cur = ReadTasks(team_dir);
    const t = cur.tasks.find((x) => x.id === task_id);
    if (!t || t.status !== "in_progress") return { ok: false };

    // I5: assignee-binding check.  When the caller asserts "I'm leaving
    // and I hold task X", we must verify task X is in fact still theirs
    // — otherwise a misbehaving / stale CLI could roll back a different
    // worker's claim.
    if (
      typeof opts.expected_assignee === "string" &&
      t.assigned_to !== opts.expected_assignee
    ) {
      return { ok: false, reason: "not_assignee" };
    }

    // I4: under-lock heartbeat re-check.  Caller (stale-scanner) decided
    // this task was stale based on a snapshot read; the worker may have
    // updated heartbeat between then and now.  Skip rollback if so.
    if (
      typeof opts.min_heartbeat_age_ms === "number" &&
      t.last_heartbeat &&
      (Date.now() - t.last_heartbeat) < opts.min_heartbeat_age_ms
    ) {
      return { ok: false, reason: "heartbeat_fresh" };
    }

    const prev_assignee = t.assigned_to;
    t.status = "pending";
    t.assigned_to = null;
    t.claimed_at = null;
    t.last_heartbeat = null;
    AtomicWriteTasks_Unlocked(team_dir, cur);
    AppendEvent(team_dir, {
      type: "task_stale_reclaimed",
      task_id,
      prev_assignee,
    });
    return { ok: true };
  });
}

/**
 * 更新任务字段（lead 专用；路由层已做角色校验）。只接受 title / description /
 * assigned_to / dependencies；状态变更走 claim/submit。在锁内完成校验与原子写，
 * 任何校验失败都保持 tasks.json 不变。
 *
 * @param {string} team_dir
 * @param {string} task_id
 * @param {{title?:string, description?:string, assigned_to?:string|null, dependencies?:string[]}} patch
 * @returns {Promise<{ok:true, task:object, changed:string[]} | {ok:false, reason:string}>}
 */
export async function UpdateTask(team_dir, task_id, patch = {}) {
  return WithLock(team_dir, async () => {
    const cur = ReadTasks(team_dir);
    const t = cur.tasks.find((x) => x.id === task_id);
    if (!t) return { ok: false, reason: "task_not_found" };
    const changed = [];
    let next_title = t.title;
    let next_description = t.description;
    let next_assigned_to = t.assigned_to;
    let next_dependencies = t.dependencies || [];

    if (patch.title !== undefined) {
      if (typeof patch.title !== "string" || patch.title.trim().length === 0) {
        return { ok: false, reason: "title_required" };
      }
      const trimmed = patch.title.trim();
      if (trimmed !== t.title) { next_title = trimmed; changed.push("title"); }
    }
    if (patch.description !== undefined) {
      if (typeof patch.description !== "string") return { ok: false, reason: "invalid_description" };
      if (patch.description !== t.description) { next_description = patch.description; changed.push("description"); }
    }
    if (patch.assigned_to !== undefined) {
      if (patch.assigned_to !== null && typeof patch.assigned_to !== "string") {
        return { ok: false, reason: "invalid_assigned_to" };
      }
      const normalized = patch.assigned_to === null || patch.assigned_to === "" ? null : patch.assigned_to;
      if (normalized !== t.assigned_to) { next_assigned_to = normalized; changed.push("assigned_to"); }
    }
    if (patch.dependencies !== undefined) {
      if (!Array.isArray(patch.dependencies) || patch.dependencies.some((d) => typeof d !== "string")) {
        return { ok: false, reason: "invalid_dependencies" };
      }
      const deps = Array.from(new Set(patch.dependencies));
      if (deps.includes(task_id)) return { ok: false, reason: "dep_self" };
      const by_id = new Map(cur.tasks.map((x) => [x.id, x]));
      for (const d of deps) {
        if (!by_id.has(d)) return { ok: false, reason: "dependency_not_found" };
      }
      // 成环检测：从每个新依赖出发沿 dependencies 前进，若可达本任务则说明成环
      const stack = deps.slice();
      const seen = new Set();
      while (stack.length > 0) {
        const id = stack.pop();
        if (id === task_id) return { ok: false, reason: "dependency_cycle" };
        if (seen.has(id)) continue;
        seen.add(id);
        const dep_task = by_id.get(id);
        if (dep_task && Array.isArray(dep_task.dependencies)) {
          for (const dd of dep_task.dependencies) stack.push(dd);
        }
      }
      const same = deps.length === (t.dependencies || []).length && deps.every((d) => (t.dependencies || []).includes(d));
      if (!same) { next_dependencies = deps; changed.push("dependencies"); }
    }

    if (changed.length === 0) return { ok: true, task: t, changed };

    t.title = next_title;
    t.description = next_description;
    t.assigned_to = next_assigned_to;
    t.dependencies = next_dependencies;
    try {
      AtomicWriteTasks_Unlocked(team_dir, cur);
    } catch (err) {
      return { ok: false, reason: err?.message || "write_failed" };
    }
    AppendEvent(team_dir, { type: "task_updated", task_id, fields: changed });
    return { ok: true, task: t, changed };
  });
}

/**
 * 删除任务（lead 专用）。若存在其他任务的 dependencies 引用该任务则拒绝（has_dependents）。
 * @returns {Promise<{ok:true} | {ok:false, reason:string, dependents?:string[]}>}
 */
export async function DeleteTask(team_dir, task_id) {
  return WithLock(team_dir, async () => {
    const cur = ReadTasks(team_dir);
    const idx = cur.tasks.findIndex((x) => x.id === task_id);
    if (idx < 0) return { ok: false, reason: "task_not_found" };
    const dependents = cur.tasks
      .filter((x) => Array.isArray(x.dependencies) && x.dependencies.includes(task_id))
      .map((x) => x.id);
    if (dependents.length > 0) return { ok: false, reason: "has_dependents", dependents };
    cur.tasks.splice(idx, 1);
    try {
      AtomicWriteTasks_Unlocked(team_dir, cur);
    } catch (err) {
      return { ok: false, reason: err?.message || "write_failed" };
    }
    AppendEvent(team_dir, { type: "task_deleted", task_id });
    return { ok: true };
  });
}

// Exported for tests.
export const _internals = {
  MAX_TASKS_BYTES,
  TASKS_PATH,
  EVENTS_PATH,
  ReadTasks,
  AppendEvent,
};
