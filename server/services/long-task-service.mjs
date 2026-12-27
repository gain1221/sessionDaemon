// web/server/services/long-task-service.mjs
//
// ctx.long_tasks (spec §4.1; plan m2-t8): runs the drivers of the tasks this instance holds — one Tick loop per task
// that has something to do. A loop goes on while the driver makes progress and stops where the task does: at a
// terminal state, waiting for a human (a ruling or a cancel brings it back), paused (a timer brings it back when the
// pause ends). A Tick that failed is tried again later, less often each time; a task another instance holds is left
// to it.
// New work — a step, a check, the gate — needs one of max_concurrent_tasks slots: a loop that reaches some without one
// waits for it, in turn, and keeps it until the loop ends. Everything else — requests, bookkeeping, settling a call a
// crash left open — runs at once, so a cancel or a ruling never waits for another task to finish.
// Requests are answered as soon as the driver decides them; a cancel also cuts short the call its task has running.
// Stopping cuts every Tick short, stops the processes of the calls in flight and waits for the loops, within a bound:
// the next start settles whatever is left half done.
// Created only when the instance enabled long tasks (long-task-loader.mjs): without it, nothing here even loads.

import { existsSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { Tick, CreateTask, TaskFileText, RequestProblem } from "./long-task-driver.mjs";
import { IsValidTaskId, TaskPaths, NewTaskId } from "./long-task-paths.mjs";
import { LockIdentity } from "./long-task-lock.mjs";
import { FindTasksToResume } from "./long-task-recovery.mjs";
import { CreateExecutors } from "./long-task-executors.mjs";
import { ReadEvents, AppendEvents } from "./long-task-events.mjs";
import { Fold, TERMINAL_STATUSES, ActiveMs, IsStale, IsStalled } from "./long-task-state.mjs";
import { ReadTask, TaskLimits, TaskProfile, ValidateTaskSpec, TaskSpecError } from "./long-task-taskfile.mjs";
import { SupplementDeliver, ValidateDeliveryRequest, DeliveryRequestError } from "./long-task-delivery.mjs";
import { BundleBranch, GitError } from "./long-task-workspace.mjs";

export const RETRY_MS = 30e3;
export const MAX_RETRY_MS = 10 * 60e3;
// A timer set further out than 2^31 - 1 ms fires at once: a long pause is waited out in pieces, each Tick saying how
// much of it is left.
export const MAX_TIMER_MS = 3600e3;
export const STOP_GRACE_MS = 2000;
export const STOP_WAIT_MS = 5000;

const STOPPING = "long tasks are stopping";
// A task waiting for a human this long is stalled (convergence spec §4.7).
const STALLED_MS = 24 * 3600e3;

// The standby service owns its tasks under `standby:<agent>` (§4.15). ONE predicate for every door that
// must recognize that ownership — the refuse/allow checks must never drift into their own copies of the
// literal.
export const STANDBY_OWNER_PREFIX = "standby:";
export const IsStandbyOwnerName = (owner) => typeof owner === "string" && owner.startsWith(STANDBY_OWNER_PREFIX);

// What the API answers when a request cannot be served: an HTTP status and why.
export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// The full id of commit `sha` in git repository `repo` — read-only, as the user's own git — or null when there is no
// such commit. A short id is resolved here, once: the clone fetches the base by its full id (long-task-workspace.mjs).
export function ResolveCommit(repo, sha, base_env = process.env) {
  return new Promise((resolve) => {
    const child = spawn("git", ["-C", repo, "rev-parse", "-q", "--verify", `${sha}^{commit}`], { env: { ...base_env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      out += s;
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 && /^[0-9a-f]{40,64}$/.test(out.trim()) ? out.trim() : null));
  });
}

export function CreateLongTaskService({
  cfg,
  executors = CreateExecutors(),
  identity = LockIdentity(`long-tasks-${process.pid}`),
  now = () => new Date().toISOString(),
  limits = null,
  retry_ms = RETRY_MS,
  tick = Tick,
  find = FindTasksToResume,
  log = console,
  new_id = () => NewTaskId(new Date(now())),
  resolve_commit = ResolveCommit,
}) {
  // task_id → { ac: the running Tick's AbortController, waiting, wake, promise }
  const loops = new Map();
  const inboxes = new Map();
  const answers = new Map();
  const timers = new Map();
  const failures = new Map();
  // task_id → { error, at }: why its driver's last Tick failed, while it keeps failing (the status API shows it).
  const last_errors = new Map();
  const holders = new Set();
  const waiting = [];
  let stopped = false;

  const Key = (task_id, id) => `${task_id}\n${id}`;
  const Inbox = (task_id) => {
    if (!inboxes.has(task_id)) inboxes.set(task_id, []);
    return inboxes.get(task_id);
  };
  const Answer = (task_id, res) => {
    const done = answers.get(Key(task_id, res?.id));
    if (!done) return;
    answers.delete(Key(task_id, res.id));
    done(res);
  };
  // The requests still queued for a task, answered with one refusal and dropped: none of them was recorded.
  const Refuse = (task_id, status, error) => {
    for (const req of (inboxes.get(task_id) ?? []).splice(0)) Answer(task_id, { id: req?.id ?? null, accepted: false, status, error });
  };
  const Exists = (task_id) => IsValidTaskId(task_id) && existsSync(TaskPaths(cfg, task_id).task);
  // A new task id, reserved by making its state dir: an id already taken (two creates in one instant, or one left by a
  // create that failed halfway) is never handed out again.
  const Reserve_ = () => {
    mkdirSync(cfg.state_root, { recursive: true });
    for (let i = 0; i < 16; i++) {
      const task_id = new_id();
      try {
        mkdirSync(TaskPaths(cfg, task_id).state);
        return task_id;
      } catch (e) {
        if (e?.code !== "EEXIST") throw e;
      }
    }
    throw new RequestError(503, "no free task id; try again");
  };
  // What the log says now, read without the lock; the driver decides again under it.
  const Status = (task_id) => {
    try {
      return Fold(ReadEvents(TaskPaths(cfg, task_id).events)).status;
    } catch {
      return null;
    }
  };

  // ---- form two's marks (spec of form two, §4.15) -----------------------------------------------------------------
  //
  // A task a standby service owns carries its owner in task.json: every write over HTTP — a ruling, a cancel, a
  // delivery, deleting the workspace — is refused whatever the standby service's own state; only a call from this
  // process (which is that service) may write. Reads stay open.

  const Owner = (task_id) => {
    try {
      return ReadTask(TaskPaths(cfg, task_id)).owner ?? null;
    } catch {
      return null;
    }
  };
  const StandbyOwned = (task_id) => {
    const owner = Owner(task_id);
    return IsStandbyOwnerName(owner);
  };
  const RefuseForeignWrites = (task_id, in_process) => {
    if (!in_process && StandbyOwned(task_id)) {
      throw new RequestError(403, "the task belongs to a standby service; write it through that service, in-process");
    }
  };

  // The task holding a caller's idempotency key, or null. A task whose task.json does not read cannot be matched:
  // it stays where it is (listed, for a human to look at) rather than blocking the key forever.
  const ByKey = (client_key) => {
    if (typeof client_key !== "string" || client_key === "") return null;
    if (!existsSync(cfg.state_root)) return null;
    for (const id of readdirSync(cfg.state_root).sort()) {
      if (!IsValidTaskId(id)) continue;
      const paths = TaskPaths(cfg, id);
      if (!existsSync(paths.task)) continue;
      try {
        if (ReadTask(paths).client_key === client_key) return id;
      } catch {
        // unreadable: not matchable
      }
    }
    return null;
  };

  // Slots: a loop takes one the first time it needs one, in turn, and keeps it until it ends.
  const SlotFree = () => holders.size < cfg.max_concurrent_tasks;
  const TrySlot = (c) => {
    if (holders.has(c)) return true;
    if (SlotFree() && (waiting.length === 0 || waiting[0] === c)) {
      const i = waiting.indexOf(c);
      if (i >= 0) waiting.splice(i, 1);
      holders.add(c);
      return true;
    }
    if (!waiting.includes(c)) waiting.push(c);
    return false;
  };
  const ReleaseSlot = (c) => {
    const i = waiting.indexOf(c);
    if (i >= 0) waiting.splice(i, 1);
    holders.delete(c);
    if (SlotFree()) waiting[0]?.wake?.();
  };
  // Until the loop should try again: its turn came, a request arrived for its task, or the service is stopping.
  const WaitSlot = (c) => new Promise((res) => {
    c.waiting = true;
    c.wake = () => {
      c.waiting = false;
      c.wake = null;
      res();
    };
    if (stopped || (SlotFree() && waiting[0] === c)) c.wake();
  });

  const Later = (task_id, ms) => {
    if (stopped) return;
    clearTimeout(timers.get(task_id));
    const t = setTimeout(() => {
      timers.delete(task_id);
      Schedule(task_id);
    }, Math.min(Math.max(0, ms), MAX_TIMER_MS));
    t.unref?.();
    timers.set(task_id, t);
  };
  const Backoff = (task_id) => {
    const n = (failures.get(task_id) ?? 0) + 1;
    failures.set(task_id, n);
    return Math.min(retry_ms * 2 ** (n - 1), MAX_RETRY_MS);
  };
  const Failed = (task_id, e) => {
    const msg = e?.message ?? String(e);
    log.warn?.(`[long-task] ${task_id}: ${msg}`);
    last_errors.set(task_id, { error: msg.slice(0, 500), at: now() });
    // Whatever is still queued was not recorded: answered now, not left hanging on a driver that may keep failing.
    Refuse(task_id, 503, `the task's driver failed: ${msg}`);
    Later(task_id, Backoff(task_id));
  };

  // A task's limits follow from its own profile and budget (task.json); `limits` overrides them all (tests).
  const LimitsOf = (paths) => {
    if (limits) return limits;
    try {
      return TaskLimits(ReadTask(paths));
    } catch {
      return undefined;
    }
  };

  async function Loop(task_id, c) {
    const paths = TaskPaths(cfg, task_id);
    const task_limits = LimitsOf(paths);
    for (;;) {
      if (stopped) return;
      c.ac = new AbortController();
      const r = await tick(paths, {
        now,
        executors,
        identity,
        inbox: Inbox(task_id),
        signal: c.ac.signal,
        may_work: () => TrySlot(c),
        answer: (res) => Answer(task_id, res),
        ...(task_limits ? { limits: task_limits } : {}),
      });
      c.ac = null;
      for (const res of r.inbox_results ?? []) Answer(task_id, res);
      if (r.result !== "error") {
        failures.delete(task_id);
        last_errors.delete(task_id);
      }
      // A request still queued is never left behind: the next Tick decides it, whatever this one ended with.
      const queued = Inbox(task_id).length > 0;
      switch (r.result) {
        case "max_actions":
        case "interrupted":
          continue;
        case "needs_slot":
          if (!queued) await WaitSlot(c);
          continue;
        case "wait":
          if (queued) continue;
          Later(task_id, Date.parse(r.until) - Date.parse(now()));
          return;
        case "error":
          Failed(task_id, r.error);
          return;
        case "locked":
          Refuse(task_id, 503, "another instance drives this task");
          Later(task_id, retry_ms);
          return;
        case "busy":
          // This process's own lock, left by a release that failed: taken back once it is stale.
          Later(task_id, retry_ms);
          return;
        default:
          // terminal, waiting_human, not_created
          if (queued) continue;
          return;
      }
    }
  }

  function Schedule(task_id) {
    if (stopped || loops.has(task_id)) return;
    clearTimeout(timers.get(task_id));
    timers.delete(task_id);
    if (!Exists(task_id)) {
      Refuse(task_id, 404, `no task ${task_id}`);
      return;
    }
    const c = { ac: null, waiting: false, wake: null, promise: null };
    loops.set(task_id, c);
    c.promise = Loop(task_id, c)
      .catch((e) => Failed(task_id, e))
      .finally(() => {
        loops.delete(task_id);
        ReleaseSlot(c);
      });
  }

  // A cancel stops what its task runs right now; the driver records the cancel on the Tick that follows.
  const Interrupt = (task_id, c) => {
    c.ac?.abort("cancel");
    Promise.resolve()
      .then(() => executors.StopTask?.(task_id))
      .catch((e) => log.warn?.(`[long-task] ${task_id}: stopping for a cancel: ${e?.message ?? e}`));
  };

  // What the status API shows (spec §4.13): where the task is, its last gate, its escalation, its budget use, and
  // whether it is stale — derived from the log and the clock, never stored.
  const Summary = (task_id) => {
    const paths = TaskPaths(cfg, task_id);
    const s = Fold(ReadEvents(paths.events));
    let profile = null;
    try {
      profile = TaskProfile(ReadTask(paths));
    } catch {
      // a task.json that does not read is reported as such below
    }
    const now_ms = Date.parse(now());
    const stale_ms = (profile?.step?.wall_min ?? 60) * 1.5 * 60e3;
    return {
      task_id,
      status: s.status,
      requirement: s.requirement?.slice(0, 200) ?? null,
      created_at: s.created_at,
      stage: s.stage,
      phase: s.phase,
      round: s.round,
      stages: s.stages,
      step: s.step ? { n: s.step.n, kind: s.step.kind, attempt: s.step.attempt, unit: s.step.unit, open: s.step.open, outcome: s.step.outcome } : null,
      last_gate: s.last_gate,
      escalation: s.escalation,
      // What a ruling may say now (spec §4.13): the escalation's level decides; a defer or reject leaves the stage
      // escalated, so continue or pass is still to come.
      rulings: s.status !== "waiting_human" ? [] : s.escalation?.source === "gate"
        ? ["continue", "pass", "defer", "reject", "cancel"]
        : ["retry", ...(s.escalation?.reason === "task_budget_exhausted" ? ["grant"] : []), "cancel"],
      paused: s.paused,
      cancel_requested: s.cancel,
      delivered: s.delivered,
      usage: {
        active_ms: ActiveMs(s, now_ms),
        cost_usd: Math.round(s.cost_usd * 1e4) / 1e4,
        ...(profile ? { task_wall_min: profile.task.wall_min, task_cost_usd: profile.task.cost_usd } : {}),
        grants: s.grants,
      },
      stale: IsStale(s, now_ms, stale_ms),
      stalled: IsStalled(s, now_ms, STALLED_MS),
      running: loops.has(task_id),
      // A driver whose Ticks keep failing — what nothing in the log can say, since it records nothing (the disk, a
      // process that survives KILL, an unreadable file): retried with backoff, and shown here.
      ...(last_errors.has(task_id) ? { driver_failing: { ticks: failures.get(task_id) ?? 1, ...last_errors.get(task_id) } } : {}),
      ...(s.report_error ? { report_error: s.report_error } : {}),
      ...(profile ? {} : { task_unreadable: true }),
    };
  };

  return {
    Start() {
      for (const id of find(cfg)) Schedule(id);
    },
    Schedule,
    // A new task (spec §4.13 POST): its spec validated, its base commit resolved to its full id in its repository,
    // then created under an id of its own and scheduled. Throws RequestError.
    // With the standby service's key (form two, §4.15): the same key is one task — the same spec returns it, a
    // different spec is refused, and a task left `new` by a crash is rebuilt and scheduled. The `sb-` prefix is
    // that service's; it never comes in over HTTP.
    async Create(spec, { in_process = false } = {}) {
      if (stopped) throw new RequestError(503, STOPPING);
      if (!in_process && typeof spec?.client_key === "string" && spec.client_key.startsWith("sb-")) {
        throw new RequestError(400, "client keys with the sb- prefix belong to the standby service; it calls in-process");
      }
      // The symmetrical door on the OWNER name (§4.15): a standby service owns its tasks under
      // `standby:<agent>` — an HTTP create claiming that prefix would self-claim an agent it does not hold.
      if (!in_process && IsStandbyOwnerName(spec?.owner)) {
        throw new RequestError(400, "owner names with the standby: prefix belong to the standby service; it calls in-process");
      }
      let task;
      try {
        task = ValidateTaskSpec(spec);
      } catch (e) {
        if (e instanceof TaskSpecError) throw new RequestError(400, e.message);
        throw e;
      }
      const base_sha = await resolve_commit(task.repo, task.base_sha);
      if (!base_sha) throw new RequestError(400, `${task.repo} is not a git repository with commit ${task.base_sha}`);
      if (stopped) throw new RequestError(503, STOPPING);
      if (task.client_key != null) {
        const hit = ByKey(task.client_key);
        if (hit != null) {
          const paths = TaskPaths(cfg, hit);
          let stored = null;
          try {
            stored = readFileSync(paths.task, "utf8");
          } catch {
            // matched moments ago; if it is gone now, the task is gone too — create anew below
          }
          if (stored != null && stored !== TaskFileText({ ...task, base_sha })) {
            throw new RequestError(400, `client key ${task.client_key} is taken by a task with a different spec`);
          }
          if (stored != null) {
            // `new` is the crash window between task.json and the create event (form two, §4.13): CreateTask is
            // itself idempotent, so it is run again, and the event lands this time.
            if (Status(hit) === "new") {
              CreateTask(paths, { ...task, base_sha }, now);
              Schedule(hit);
            }
            return { task_id: hit };
          }
        }
      }
      const task_id = Reserve_();
      CreateTask(TaskPaths(cfg, task_id), { ...task, base_sha }, now);
      Schedule(task_id);
      return { task_id };
    },
    List() {
      if (!existsSync(cfg.state_root)) return [];
      return readdirSync(cfg.state_root).filter((id) => Exists(id)).sort().map((id) => {
        try {
          const s = Summary(id);
          return { task_id: id, status: s.status, stage: s.stage, requirement: s.requirement, created_at: s.created_at, escalation: s.escalation?.reason ?? null, stale: s.stale, running: s.running };
        } catch (e) {
          // One task whose log does not read is listed as such; it does not hide the others.
          return { task_id: id, status: null, error: `the task does not read: ${e?.message ?? e}`.slice(0, 300), running: loops.has(id) };
        }
      });
    },
    Status(task_id) {
      return Exists(task_id) ? Summary(task_id) : null;
    },
    Report(task_id) {
      if (!Exists(task_id)) return null;
      const file = TaskPaths(cfg, task_id).report;
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
    // The standby service's lookups (form two, §4.15), in-process only — no route serves them. Neither touches
    // anything: a task is found by its key, or by the prefix of one, exactly as task.json records it.
    async FindByKey(client_key) {
      const hit = ByKey(client_key);
      return hit != null ? { task_id: hit, status: Status(hit) } : null;
    },
    TasksByKeyPrefix(prefix) {
      if (typeof prefix !== "string" || prefix === "") return [];
      if (!existsSync(cfg.state_root)) return [];
      const out = [];
      for (const id of readdirSync(cfg.state_root).sort()) {
        if (!IsValidTaskId(id)) continue;
        const paths = TaskPaths(cfg, id);
        if (!existsSync(paths.task)) continue;
        let key = null;
        try {
          key = ReadTask(paths).client_key ?? null;
        } catch {
          // unreadable: not matchable
        }
        if (key != null && key.startsWith(prefix)) out.push({ task_id: id, client_key: key, status: Status(id) });
      }
      return out;
    },
    // Supplement delivery of a task that ended (form two, §4.15): push its branch to an explicit address, with a
    // Draft merge request when asked. Idempotent by request number — the recorded result answers a repeated one,
    // and nothing is pushed twice. Throws RequestError for what is wrong with the call; a push that fails answers
    // { pushed: false, reason } for the caller to retry or hand to a human.
    async Deliver(task_id, payload, { in_process = false, network_only = false } = {}) {
      if (!Exists(task_id)) throw new RequestError(404, `no task ${task_id}`);
      RefuseForeignWrites(task_id, in_process);
      let want;
      try {
        want = ValidateDeliveryRequest(payload, { network_only });
      } catch (e) {
        if (e instanceof DeliveryRequestError) throw new RequestError(400, e.message);
        throw e;
      }
      const paths = TaskPaths(cfg, task_id);
      const done = ReadEvents(paths.events).filter((e) => e.type === "delivered" && e.request === want.request_number).at(-1);
      if (done) {
        return { pushed: true, mode: done.mode, ref: done.ref ?? null, ...(done.mr_url ? { mr_url: done.mr_url } : {}) };
      }
      const status = Status(task_id);
      if (!TERMINAL_STATUSES.has(status)) throw new RequestError(409, `task is ${status ?? "unreadable"}; only a task that ended is delivered`);
      if (loops.has(task_id)) throw new RequestError(409, "the task's driver is still running");
      if (stopped) throw new RequestError(503, STOPPING);
      const task = ReadTask(paths);
      const out = await SupplementDeliver({
        paths,
        task,
        payload: want,
        hardened: IsStandbyOwnerName(task.owner ?? null),
        network_only,
      });
      if (out.error) return { pushed: false, reason: out.error };
      // Recorded before the answer: a caller that crashes on the answer reads the event back on its retry.
      AppendEvents(paths.events, `deliver:${want.request_number}`, [{
        type: "delivered",
        mode: out.mode,
        ...(out.ref ? { ref: out.ref } : {}),
        ...(out.mr_url ? { mr_url: out.mr_url } : {}),
        request: want.request_number,
      }], now);
      return { pushed: true, mode: out.mode, ...(out.ref ? { ref: out.ref } : {}), ...(out.mr_url ? { mr_url: out.mr_url } : {}) };
    },
    // Deletes the workspace of a task that ended, after saving its branch and backup refs as task.bundle (spec
    // §4.14). The state dir — events, ledger, report — stays. A branch that cannot be bundled keeps the workspace: it
    // may hold the only copy of the result.
    async DeleteWorkspace(task_id, { in_process = false } = {}) {
      if (!Exists(task_id)) throw new RequestError(404, `no task ${task_id}`);
      RefuseForeignWrites(task_id, in_process);
      const status = Status(task_id);
      if (!TERMINAL_STATUSES.has(status)) throw new RequestError(409, `task is ${status}; only a task that ended can lose its workspace`);
      if (loops.has(task_id)) throw new RequestError(409, "the task's driver is still running");
      const paths = TaskPaths(cfg, task_id);
      if (existsSync(paths.clone)) {
        try {
          await BundleBranch(paths, task_id, paths.bundle);
        } catch (e) {
          if (e instanceof GitError) throw new RequestError(409, `the task's branch cannot be bundled, so its workspace is kept: ${e.message}`);
          throw e;
        }
      }
      // Asynchronous: a clone with its dependencies is tens of thousands of files, and the user's sessions share this
      // event loop.
      await rm(paths.workspace, { recursive: true, force: true, maxRetries: 3 });
      return { task_id, bundle: existsSync(paths.bundle) ? paths.bundle : null };
    },
    // A request for a task (a ruling, a cancel). Resolves with the driver's answer ({ id, accepted, status?, error? });
    // what the service can tell at once — stopping, a malformed request, no such task, the same request still pending,
    // a ruling for a task that is not waiting for one — it answers itself. A cancel cuts short what its task runs: only
    // a well-formed one, so a bad request never interrupts anything.
    Submit(task_id, req, { in_process = false } = {}) {
      const Done = (status, error) => Promise.resolve({ id: req?.id ?? null, accepted: false, status, error });
      if (stopped) return Done(503, STOPPING);
      const bad = RequestProblem(req);
      if (bad) return Done(400, bad);
      if (!Exists(task_id)) return Done(404, `no task ${task_id}`);
      // A standby-owned task takes requests from this process only (form two, §4.15) — refused before the inbox,
      // so nothing of it interrupts anything.
      if (!in_process && StandbyOwned(task_id)) return Done(403, "the task belongs to a standby service; write it through that service, in-process");
      if (answers.has(Key(task_id, req.id))) return Done(409, `request ${req.id} is still pending`);
      const status = Status(task_id);
      if (TERMINAL_STATUSES.has(status)) return Done(409, `task is ${status}`);
      // A step may run for an hour: a ruling for a task that is not waiting for one is refused now, not then.
      if (req.type === "ruling" && status && status !== "waiting_human") return Done(409, `task is ${status}, not waiting_human`);
      const answered = new Promise((res) => answers.set(Key(task_id, req.id), res));
      Inbox(task_id).push(req);
      const c = loops.get(task_id);
      if (!c) Schedule(task_id);
      else if (c.waiting) c.wake();
      else if (req.type === "cancel") Interrupt(task_id, c);
      return answered;
    },
    // A task is busy while its loop runs: a step, a check or the gate may be running, or about to. A paused task or
    // one waiting for a human runs nothing, and a restart picks it up again.
    HasRunningTasks() {
      return loops.size > 0;
    },
    Running() {
      return [...loops.keys()];
    },
    // Bounded as a whole: shutdown must not wait on a task. What is left half done, the next start settles.
    async Stop({ grace_ms = STOP_GRACE_MS, wait_ms = STOP_WAIT_MS } = {}) {
      stopped = true;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      for (const c of loops.values()) {
        c.ac?.abort("stop");
        c.wake?.();
      }
      for (const task_id of inboxes.keys()) Refuse(task_id, 503, STOPPING);
      for (const [key, done] of answers) done({ id: key.slice(key.indexOf("\n") + 1), accepted: false, status: 503, error: STOPPING });
      answers.clear();
      const Drain = async () => {
        try {
          await executors.StopAll?.({ grace_ms });
        } catch (e) {
          log.warn?.(`[long-task] stopping processes: ${e?.message ?? e}`);
        }
        await Promise.allSettled([...loops.values()].map((c) => c.promise));
      };
      let timer = null;
      await Promise.race([
        Drain(),
        // Not unref'd: this bound must fire even when nothing else keeps the process up.
        new Promise((res) => {
          timer = setTimeout(res, wait_ms);
        }),
      ]);
      clearTimeout(timer);
    },
  };
}
