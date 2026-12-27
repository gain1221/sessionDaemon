// web/server/services/long-task-gate-exec.mjs
//
// The gate calls (spec §4.7): decide, record-fix and human — plus the gate's route and precheck commands — each a
// subprocess of the server's own review-gate-cli.mjs, run while the driver holds the task lock. The ledger is the
// task's ledger.jsonl; only the gate writes it.
//   - Inputs: every file a call reads is written into the call's action directory first (long-task-artifacts.mjs),
//     named by what the call judges; a call redone after a crash reuses them byte for byte, and the gate then returns
//     the decision it recorded (it does so only for identical inputs, §3).
//   - Exit codes: 0 → the JSON answer; 4 (input error: the round already decided, the stage already ended) → the
//     ledger decides, through replay: the round's recorded gate decision if there is one, else gate_error; 3 (ledger
//     corrupt) and anything else → gate_error, a driver-level escalation (no repair is attempted).
//   - A human ruling the gate refuses (a usage or input error, such as a waiver date already past) comes back as
//     { rejected }: the driver records it as a failed ruling and the human rules again.
//   - The gate's precheck runs git in the clone, which steps can change: the driver's copy of the clone's config goes
//     back first, and git runs without fsmonitor, hooks or global config (long-task-workspace.mjs CloneGitEnv).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { ReadEnv_ } from "../utils/env-path.mjs";
import { fileURLToPath } from "node:url";
import { ReadEvents } from "./long-task-events.mjs";
import { RunCommand } from "./long-task-step-runner.mjs";
import { ReadTask, TaskProfile } from "./long-task-taskfile.mjs";
import { GateConfig, StageUsage } from "./long-task-budget.mjs";
import { ActionDir, StepFile, LastReview, ReviewOfRound, LastFix, HeadAtGate, LastCommit, CurrentDraftFile } from "./long-task-artifacts.mjs";
import { DiffBetween, RestoreCloneConfig, CloneGitEnv } from "./long-task-workspace.mjs";
import { PlanPrecheck, ContractPrecheck, IsBlockingPrecheck } from "./long-task-docs.mjs";

export const GATE_CLI = resolve(dirname(fileURLToPath(import.meta.url)), "..", "review-gate-cli.mjs");
const GATE_WALL_MS = 10 * 60e3;
const INFRA_FAILURE = '{"status":"infra_failure","findings":[]}\n';

export class GateError extends Error {}

// Written once, whole: a redo reads what the first call wrote. Written beside and moved in, so a call killed while it
// wrote leaves no cut-off file for the redo to take as archived.
function Archive_(dir, name, content) {
  const file = join(dir, name);
  if (!existsSync(file)) {
    const tmp = `${file}.${randomBytes(3).toString("hex")}.tmp`;
    writeFileSync(tmp, content);
    renameSync(tmp, file);
  }
  return file;
}

function Copy_(dir, name, from) {
  return Archive_(dir, name, readFileSync(from));
}

// The gate's process env: the server's PATH, no secrets. Windows 的键名是 "Path"，
// 直接 base_env.PATH 会拿到空串 → 门控子进程没有系统工具。
export function GateProcessEnv_({ base_env = process.env } = {}) {
  const path_value = ReadEnv_(base_env, "PATH") ?? "";
  const system_root = ReadEnv_(base_env, "SystemRoot");
  return { PATH: path_value, ...(system_root ? { SystemRoot: system_root } : {}) };
}

export function CreateGateExecutors({ node = process.execPath, gate_cli = GATE_CLI, run = RunCommand, base_env = process.env, now = () => new Date().toISOString() } = {}) {
  // The gate's own process: the server's code, so the server's PATH; no secrets are needed.
  const Gate = async (args, { cwd, env = null, signal = null, on_process = null } = {}) => {
    const r = await run({
      command: node,
      args: [gate_cli, ...args],
      env: env ?? GateProcessEnv_({ base_env }),
      cwd: cwd ?? dirname(gate_cli),
      wall_ms: GATE_WALL_MS,
      signal,
      on_process,
    });
    let json = null;
    try {
      json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
    } catch {
      // not JSON: judged by the exit code
    }
    return { code: r.killed_by_driver ? -1 : r.exit_code, json, stderr: (r.stderr_tail ?? "").trim() };
  };
  const GateFailed = (what, g) => ({ error: `${what} exited ${g.code}: ${g.stderr.slice(0, 300) || "(no message)"}` });

  // An exit 4 means the call does not fit the ledger any more — usually because a crash came after the gate wrote
  // and before the driver recorded. The ledger then has this round's decision, one the driver has not recorded yet;
  // a decision the log already has (an earlier attempt's RETRY, say) is not this call's.
  async function Reconcile_(ledger, gate_stage, round, events, opts) {
    const g = await Gate(["replay", "--ledger", ledger, "--stage", gate_stage], opts);
    if (g.code !== 0 || !g.json) return null;
    const known = new Set(events.filter((e) => e.type === "gate_decision" && e.decision_id).map((e) => e.decision_id));
    const d = (g.json.stages?.[gate_stage]?.decisions ?? []).filter((x) => x.by !== "human").at(-1);
    return d && d.round === round && !known.has(d.decision_id) ? { decision: d.decision, reason: d.reason, decision_id: d.decision_id } : null;
  }

  async function gate_decide(a, { on_process } = {}) {
    const { paths, state, signal = null } = a;
    const events = ReadEvents(paths.events);
    const profile = TaskProfile(ReadTask(paths));
    const review = LastReview(events, a.stage, a.round);
    const failed = a.infra_failure || !review || review.outcome?.class !== "ok";
    const dir = ActionDir(paths, `gate-${a.gate_stage}-r${a.round}-${review ? `s${review.n}a${review.attempt}` : "none"}`);
    mkdirSync(dir, { recursive: true });
    const args = ["decide", "--ledger", paths.ledger, "--stage", a.gate_stage, "--round", String(a.round)];
    if (failed) {
      args.push("--review", Archive_(dir, "review.json", INFRA_FAILURE), "--format", "normalized");
    } else {
      args.push("--review", Copy_(dir, "review.json", StepFile(paths, review, "review")), "--format", a.gate_stage === "code" ? "ce-findings" : "plan-review");
    }
    args.push("--review-id", review ? `${paths.task_id}/${review.n}/${review.attempt}` : `${paths.task_id}/gate/${a.round}`);
    args.push("--config", Archive_(dir, "config.json", `${JSON.stringify(GateConfig(profile, state.route), null, 2)}\n`));
    const usage = StageUsage(events, a.stage, Date.parse(now()));
    args.push("--elapsed-min", String(usage.elapsed_min), "--cost-usd", String(usage.cost_usd));
    if (a.gate_stage === "code") {
      // Between commits the driver recorded: what the gate sees does not depend on where HEAD happens to be.
      const head = LastCommit(events, state.base_sha);
      args.push("--mr-diff", Archive_(dir, "mr.diff", await DiffBetween(paths, state.base_sha, head)));
      if (a.round >= 2) {
        const prev = HeadAtGate(events, a.stage, a.round - 1, state.base_sha);
        args.push("--round-diff", Archive_(dir, "round.diff", prev && prev !== head ? await DiffBetween(paths, prev, head) : ""));
      }
      if (state.acceptance?.round === a.round) {
        args.push("--acceptance", Archive_(dir, "acceptance.json", `${JSON.stringify({ version: 1, results: state.acceptance.results })}\n`));
      }
    } else if (!failed) {
      if (a.round >= 2) {
        const prev = ReviewOfRound(events, a.stage, a.round - 1);
        if (prev && existsSync(StepFile(paths, prev, "reviewed"))) {
          args.push("--old-doc", Copy_(dir, "old.md", StepFile(paths, prev, "reviewed")), "--new-doc", Copy_(dir, "new.md", StepFile(paths, review, "reviewed")));
        }
      }
      if (a.gate_stage === "plan") {
        args.push("--require-trace");
        const extra = await PlanPrecheck_(paths, StepFile(paths, review, "reviewed"), { signal, on_process });
        if (extra.error) return extra;
        args.push("--extra-review", Archive_(dir, "precheck.json", `${JSON.stringify(extra.json)}\n`));
      }
    }
    const g = await Gate(args, { signal, on_process });
    if (g.code === 0 && g.json?.decision) return { decision: g.json.decision, reason: g.json.reason, decision_id: g.json.decision_id };
    if (g.code === 4) {
      const recorded = await Reconcile_(paths.ledger, a.gate_stage, a.round, events, { signal, on_process });
      if (recorded) return recorded;
    }
    return GateFailed("review-gate-cli decide", g);
  }

  async function gate_record_fix(a, { on_process } = {}) {
    const { paths, state, signal = null } = a;
    const events = ReadEvents(paths.events);
    const fix = LastFix(events, a.stage, a.round);
    if (!fix) return { error: `no fix step of round ${a.round} to record` };
    const dir = ActionDir(paths, `fix-${a.gate_stage}-r${a.round}-s${fix.n}a${fix.attempt}`);
    mkdirSync(dir, { recursive: true });
    const args = ["record-fix", "--ledger", paths.ledger, "--stage", a.gate_stage, "--round", String(a.round), "--fix", Copy_(dir, "fix.json", StepFile(paths, fix, "fix"))];
    if (a.gate_stage === "code") {
      const before = HeadAtGate(events, a.stage, a.round, state.base_sha);
      const after = LastCommit(events, state.base_sha);
      if (before && before !== after) args.push("--round-diff", Archive_(dir, "round.diff", await DiffBetween(paths, before, after)));
    }
    const g = await Gate(args, { signal, on_process });
    return g.code === 0 ? {} : GateFailed("review-gate-cli record-fix", g);
  }

  // A gate-level ruling (spec §4.13), applied with the gate's own human command.
  async function apply_ruling(a, { on_process } = {}) {
    const { paths, signal = null } = a;
    const r = a.ruling;
    const x = r.extra ?? {};
    const args = ["human", "--ledger", paths.ledger, "--stage", a.gate_stage, "--action", r.action, "--by", r.by, "--reason", r.reason];
    if (Array.isArray(x.ids) && x.ids.length) args.push("--ids", x.ids.join(","));
    if (typeof x.until === "string") args.push("--until", x.until);
    if (x.extra_rounds != null) args.push("--extra-rounds", String(x.extra_rounds));
    if (x.extra_min != null) args.push("--extra-min", String(x.extra_min));
    if (x.extra_cost_usd != null) args.push("--extra-cost-usd", String(x.extra_cost_usd));
    const g = await Gate(args, { signal, on_process });
    if (g.code === 0 && g.json) {
      if (g.json.decision) return { decision: g.json.decision, reason: g.json.reason, decision_id: g.json.decision_id };
      return { changed: g.json.changed ?? [], ignored: g.json.ignored ?? [] };
    }
    if (g.code === 2 || g.code === 4) return { rejected: g.stderr || `the gate refused ${r.action}` };
    return GateFailed("review-gate-cli human", g);
  }

  // The plan's checks before review (spec §4.4): the gate's precheck (what the plan names exists in the repo) and the
  // plan's own (units, their ACs against the frozen contract). Normalized findings; blocking ones fail the precheck.
  async function PlanPrecheck_(paths, plan_file, opts) {
    await RestoreCloneConfig(paths);
    const g = await Gate(["precheck", "--plan", plan_file, "--stage", "plan", "--repo", paths.clone], { ...opts, cwd: paths.clone, env: CloneGitEnv(paths, base_env) });
    if (g.code !== 0 || !g.json) return GateFailed("review-gate-cli precheck", g);
    const own = PlanPrecheck(readFileSync(plan_file, "utf8"), existsSync(paths.contract) ? readFileSync(paths.contract, "utf8") : "");
    return { json: { ...g.json, findings: [...(g.json.findings ?? []), ...own] } };
  }

  async function precheck(a, { on_process } = {}) {
    const { paths, signal = null } = a;
    const events = ReadEvents(paths.events);
    const draft = CurrentDraftFile(paths, events, a.stage);
    if (!draft) return { error: `no ${a.stage} draft to check` };
    let findings;
    if (a.stage === "contract") {
      findings = ContractPrecheck(readFileSync(draft, "utf8"));
    } else {
      const r = await PlanPrecheck_(paths, draft, { signal, on_process });
      if (r.error) return r;
      findings = r.json.findings;
    }
    const blocking = findings.filter(IsBlockingPrecheck);
    return { passed: blocking.length === 0, problems: blocking.map((f) => `${f.title}${f.evidence?.[0] ? `（${f.evidence[0]}）` : ""}`) };
  }

  // Routing (spec §4.4): the plan once it is written; the diff before review and acceptance, never quicker than the plan.
  async function route(a, { on_process } = {}) {
    const { paths, state, signal = null } = a;
    const events = ReadEvents(paths.events);
    const dir = ActionDir(paths, `route-${a.basis}-${events.length}`);
    mkdirSync(dir, { recursive: true });
    let file;
    if (a.basis === "plan") {
      const draft = CurrentDraftFile(paths, events, "plan");
      if (!draft) return { error: "no plan draft to route" };
      file = Copy_(dir, "plan.md", draft);
    } else {
      file = Archive_(dir, "mr.diff", await DiffBetween(paths, state.base_sha, LastCommit(events, state.base_sha)));
    }
    const g = await Gate(["route", a.basis === "plan" ? "--plan" : "--diff", file], { signal, on_process });
    if (g.code !== 0 || (g.json?.route !== "quick" && g.json?.route !== "full")) return GateFailed("review-gate-cli route", g);
    const route = a.basis === "diff" && state.route.plan === "full" ? "full" : g.json.route;
    return { route };
  }

  return { gate_decide, gate_record_fix, apply_ruling, precheck, route };
}
