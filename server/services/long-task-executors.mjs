// web/server/services/long-task-executors.mjs
//
// The executors the driver calls (long-task-driver.mjs), one per action type: recovering from a crash and resetting an
// interrupted step's work (here), steps (long-task-step-exec.mjs), the gate's calls (long-task-gate-exec.mjs),
// preparing, checks, commits, freezing and the run acceptance (long-task-actions.mjs), delivery and the handoff
// (long-task-delivery.mjs) — and the registry that lets a cancel stop a task's processes and shutdown stop them all.
// Their contract:
//   - every process an executor starts is registered here (Track) for as long as it runs; Track throws once shutdown
//     began, and the runner then stops what it just started;
//   - a call gets the Tick's signal: once it aborts (a stop, a cancel), the call ends as soon as it can and leaves no
//     result in its attempt directory — the driver settles it as interrupted (long-task-driver.mjs).

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { AttemptDir } from "./long-task-paths.mjs";
import { StopCall } from "./long-task-procs.mjs";
import { ReadAttemptResult, RecoverWorkspace } from "./long-task-recovery.mjs";
import { CreateStepExecutor } from "./long-task-step-exec.mjs";
import { CreateGateExecutors } from "./long-task-gate-exec.mjs";
import { CreateActionExecutors } from "./long-task-actions.mjs";
import { CreateDeliveryExecutors } from "./long-task-delivery.mjs";

export class StoppingError extends Error {}

// The processes the executors have running right now — each with its task and its call — so a cancel can stop one
// task's and shutdown all of them (spec §4.11). Stopping resolves to what survived.
export function CreateProcessRegistry({ stop_call = StopCall } = {}) {
  const procs = new Map();
  let closed = false;
  let next = 0;
  const Stop_ = async (entries, grace_ms) => {
    const ok = await Promise.all(entries.map((e) => stop_call({ proc: e.proc, call: e.call, grace_ms }).then(() => true, () => false)));
    return entries.filter((_, i) => !ok[i]);
  };
  return {
    Track({ task_id, proc, call = null }) {
      if (closed) throw new StoppingError("long tasks are stopping");
      const key = ++next;
      procs.set(key, { task_id, proc, call });
      return () => procs.delete(key);
    },
    Running() {
      return [...procs.values()];
    },
    StopTask(task_id, { grace_ms } = {}) {
      return Stop_([...procs.values()].filter((e) => e.task_id === task_id), grace_ms);
    },
    // From here on nothing new may start.
    StopAll({ grace_ms } = {}) {
      closed = true;
      return Stop_([...procs.values()], grace_ms);
    },
  };
}

// Settling a call a crash left open: stop what it left running; a step that finished and left its result in its
// attempt directory gets that result recorded, any other is interrupted.
async function Recover_({ type, step, attempt, kind, proc, call, paths }) {
  await StopCall({ proc, call });
  if (type === "run_step" && Number.isInteger(step) && Number.isInteger(attempt) && kind) {
    const res = ReadAttemptResult(AttemptDir(paths, step, kind, attempt));
    if (res) return { outcome: { ...res.outcome, ...(typeof res.cost_usd === "number" ? { cost_usd: res.cost_usd } : {}) } };
  }
  return { cause: "driver_restart" };
}

// An interrupted step's work is kept aside — a patch in its attempt directory, a backup ref for commits nobody
// recorded — and the clone goes back to the last commit the driver recorded (or the base).
async function ResetWorkspace_({ step, attempt, kind, state, paths }) {
  if (!existsSync(join(paths.clone, ".git"))) return null;
  const recorded = state.commits.at(-1) ?? state.base_sha;
  const dir = AttemptDir(paths, step, kind, attempt);
  mkdirSync(dir, { recursive: true });
  return RecoverWorkspace(paths, { task_id: paths.task_id, recorded, label: `step-${step}-${attempt}`, patch_file: join(dir, "interrupted.patch") });
}

// `cli_path`: the sessionDae CLI steps run; `provider_env()` and `plugin_dirs()`: read at each step, so a changed model
// endpoint or a newly installed plugin applies to the next step (as for headless runs).
export function CreateExecutors({ registry = CreateProcessRegistry(), cli_path = null, cli_prefix = [], provider_env = () => ({}), plugin_dirs = () => [], base_env = process.env } = {}) {
  const deps = { registry, cli_path, cli_prefix, provider_env, plugin_dirs, base_env };
  return {
    recover: Recover_,
    reset_workspace: ResetWorkspace_,
    run_step: CreateStepExecutor(deps),
    ...CreateGateExecutors({ base_env }),
    ...CreateActionExecutors(deps),
    ...CreateDeliveryExecutors({ base_env }),
    StopTask: (task_id, opts) => registry.StopTask(task_id, opts),
    StopAll: (opts) => registry.StopAll(opts),
    registry,
  };
}
