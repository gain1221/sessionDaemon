// web/server/services/long-task-recovery.mjs
//
// After a crash (spec §4.11): what the interrupted call left running is stopped first (StopCall, long-task-procs.mjs),
// then this decides what became of its step.
//   - A step that finished and left its result in its attempt directory gets that result recorded. Anything else of
//     the step is saved — a patch of the work tree, a backup ref for commits nobody recorded — and the clone goes back
//     to the last recorded commit, for a new attempt.
// Every part can be redone: a recovery interrupted halfway ends the same way when it runs again.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CheckHead, BackupRef, SavePatch, ResetTo } from "./long-task-workspace.mjs";
import { ReadEvents } from "./long-task-events.mjs";
import { Fold } from "./long-task-state.mjs";
import { ReadGuard } from "./long-task-integrity.mjs";
import { IsValidTaskId, TaskPaths } from "./long-task-paths.mjs";

// The result a step's executor leaves in its attempt directory once its process is done, before the driver records
// it: { outcome, cost_usd? }. Missing or malformed, it is no result.
export function ReadAttemptResult(attempt_dir) {
  const file = join(attempt_dir, "result.json");
  if (!existsSync(file)) return null;
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    return r && typeof r === "object" && r.outcome && typeof r.outcome.class === "string" ? r : null;
  } catch {
    return null;
  }
}

// The interrupted step's work: kept (a backup ref when HEAD is not where the driver left it and has a commit, a patch
// of the work tree), then the clone goes back to the last recorded commit.
export async function RecoverWorkspace(paths, { task_id, recorded, label, patch_file }) {
  const head = await CheckHead(paths, task_id, recorded);
  const ref = head.state === "clean" || !head.head ? null : await BackupRef(paths, label, head.head);
  const patch = await SavePatch(paths, patch_file);
  await ResetTo(paths, task_id, recorded);
  return { head: head.head, ref, patch: patch.file };
}

// The tasks a starting server has to pick up: running or paused, or with a call left unsettled.
export function FindTasksToResume(cfg) {
  if (!existsSync(cfg.state_root)) return [];
  const out = [];
  for (const id of readdirSync(cfg.state_root)) {
    if (!IsValidTaskId(id)) continue;
    const paths = TaskPaths(cfg, id);
    let status;
    try {
      status = Fold(ReadEvents(paths.events)).status;
    } catch {
      // A log the driver cannot read is the driver's to report, on its first Tick.
      out.push(id);
      continue;
    }
    if (status === "running" || status === "paused" || ReadGuard(paths.guard)?.open) out.push(id);
  }
  return out;
}
