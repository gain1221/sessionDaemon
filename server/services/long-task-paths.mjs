// web/server/services/long-task-paths.mjs
//
// Long-task (form one) layout: a driver-only state dir per task, plus a separate workspace holding the task's own
// clone and the isolated HOME its processes run with (spec 2026-10-27-long-task-session-form-design.md §4.2, §4.3).

import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

const TASK_ID_RE = /^lt-\d{8}-[0-9a-f]{6}$/;
const STEP_KIND_RE = /^[a-z][a-z_]{0,31}$/;

// Off unless SESSIONDAE_LONG_TASKS=1 (plan resolved detail 2): an instance that has not opted in never adopts a task,
// so a dev server sharing HOME with the installed one leaves its tasks alone.
export function LongTaskConfig(env, data_dir) {
  return {
    enabled: env.SESSIONDAE_LONG_TASKS === "1",
    state_root: resolve(data_dir, "long-tasks"),
    workspace_root: resolve(data_dir, "long-task-workspaces"),
    max_concurrent_tasks: 1,
  };
}

export function IsValidTaskId(id) {
  return typeof id === "string" && TASK_ID_RE.test(id);
}

export function NewTaskId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  const id = `lt-${now.toISOString().slice(0, 10).replaceAll("-", "")}-${rand()}`;
  if (!IsValidTaskId(id)) throw new Error(`generated an invalid task id: ${id}`);
  return id;
}

// Every path is derived from a validated id, so a request can never point the driver outside its roots.
export function TaskPaths(cfg, task_id) {
  if (!IsValidTaskId(task_id)) throw new Error(`invalid task id: ${JSON.stringify(task_id)}`);
  const state = join(cfg.state_root, task_id);
  const workspace = join(cfg.workspace_root, task_id);
  return {
    task_id,
    state,
    task: join(state, "task.json"),
    contract: join(state, "contract.md"),
    // What the checks gave on the base commit (long-task-checks.mjs): written once, by prepare.
    baseline: join(state, "baseline.json"),
    plan: join(state, "plan.md"),
    events: join(state, "events.jsonl"),
    ledger: join(state, "ledger.jsonl"),
    progress: join(state, "progress.md"),
    steps: join(state, "steps"),
    metrics: join(state, "metrics.json"),
    report: join(state, "report.md"),
    bundle: join(state, "task.bundle"),
    lock: join(state, "lock"),
    // The guard of the executor call in progress: copies of the owned files and what the driver announced writing
    // (long-task-integrity.mjs). Open after a crash means the call still has to be settled.
    guard: join(state, "guard"),
    // When the driver last let go of a running task: the time until the next driver picks it up is not execution time.
    released: join(state, "released.json"),
    workspace,
    clone: join(workspace, "repo"),
    home: join(workspace, "home"),
  };
}

// One directory per attempt: a late write from a killed attempt can never land among its successor's results.
export function AttemptDir(paths, seq, kind, attempt) {
  if (!Number.isInteger(seq) || seq < 1) throw new Error(`invalid step seq: ${seq}`);
  if (!STEP_KIND_RE.test(kind)) throw new Error(`invalid step kind: ${kind}`);
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error(`invalid attempt: ${attempt}`);
  return join(paths.steps, `${String(seq).padStart(4, "0")}-${kind}`, `a${attempt}`);
}
