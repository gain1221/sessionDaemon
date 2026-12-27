// web/server/services/long-task-actions.mjs
//
// The executors of the driver's other actions (spec §4.3, §4.4, §4.6): preparing the workspace, the deterministic
// checks, the driver's commit, freezing a document, and the run acceptance. Each runs inside the driver's guard; each
// process it starts runs the task's code, so it gets the step isolation (§4.2), is registered for stopping, and stops
// when the Tick is cut short.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { ReadEvents } from "./long-task-events.mjs";
import { ReadTask, TaskProfile, DEFAULT_IDENTITY } from "./long-task-taskfile.mjs";
import { StepLimits } from "./long-task-budget.mjs";
import { BuildStepEnv, PrepareScratchHome } from "./long-task-isolation.mjs";
import { RunCommand, RunStepProcess, BuildStepArgs } from "./long-task-step-runner.mjs";
import { RecordBaseline, RunChecks, SelectChecks, CheckError } from "./long-task-checks.mjs";
import { CreateClone, RunInit, Commit, ChangedFiles, DriverCommitAtHead, CheckHead, KeepChangesUncommitted, SettleHead, ResetTo, GitError } from "./long-task-workspace.mjs";
import { JudgedDraftFile, LastCommit, ActionDir } from "./long-task-artifacts.mjs";
import { ParseContract, ParsePlan, PlanUnits, ContractPrecheck, PlanPrecheck, IsBlockingPrecheck } from "./long-task-docs.mjs";
import { Sha256File } from "./long-task-integrity.mjs";
import { FreePort, FinalStatus } from "./long-task-step-exec.mjs";
import { ClassifyStepOutcome } from "./long-task-errors.mjs";

export const ACCEPTANCE_WALL_MS = 10 * 60e3;
const JUDGE_WALL_MS = 10 * 60e3;
const JUDGE_BUDGET_USD = 1;
const EVIDENCE_CHARS = 1500;
// How long an expectation's pattern may take to match an AC's output.
export const MATCH_MS = 5000;

function Tail_(s, n) {
  const t = String(s ?? "");
  return t.length > n ? `…${t.slice(t.length - n)}` : t;
}

const MATCH_SRC = `
const { workerData, parentPort } = require("node:worker_threads");
let out;
try {
  out = { matched: new RegExp(workerData.pattern, workerData.flags).test(workerData.text) };
} catch (e) {
  out = { invalid: String((e && e.message) || e) };
}
parentPort.postMessage(out);
`;

// An expectation's pattern comes from a contract a model wrote, the text from the task's code: matched in a thread of
// its own and stopped after `timeout_ms` — a pattern that backtracks without end must not stall the server's event
// loop, which every session on the instance runs on. → { matched } | { invalid } | { timed_out: true }.
export function MatchInWorker(pattern, flags, text, { timeout_ms = MATCH_MS } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const w = new Worker(MATCH_SRC, { eval: true, workerData: { pattern, flags, text } });
    const Finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
      w.terminate().catch(() => {});
    };
    const timer = setTimeout(() => Finish({ timed_out: true }), timeout_ms);
    w.once("message", Finish);
    w.once("error", (e) => Finish({ invalid: e?.message ?? String(e) }));
    w.once("exit", () => Finish({ invalid: "the matcher ended without an answer" }));
  });
}

// The flags a pattern is matched with: multiline always (an output's lines), and those the contract gave — but g and y,
// which would make one test depend on where the last one stopped.
function Flags_(given = "") {
  return [...new Set(`m${given}`)].filter((c) => "dimsuv".includes(c)).join("");
}

// How an AC's command line runs: /bin/sh where tasks run (Linux, macOS — spec §2); cmd on a Windows development box.
export const SHELL = process.platform === "win32" ? { command: process.env.ComSpec || "cmd.exe", args: (c) => ["/d", "/s", "/c", c] } : { command: "/bin/sh", args: (c) => ["-c", c] };

export function CreateActionExecutors({ registry = null, cli_path = null, cli_prefix = [], provider_env = () => ({}), base_env = process.env, shell = SHELL, run = RunCommand, run_step = RunStepProcess, free_port = FreePort, match = MatchInWorker, now_ms = () => Date.now() } = {}) {
  // How the task's own commands run: the step's isolated environment, a free port, registered, stopped on a cut.
  async function Runner_(a, on_process) {
    const { paths, call, signal = null } = a;
    PrepareScratchHome(paths.home);
    const env = { ...BuildStepEnv({ home: paths.home, base_env, task_id: paths.task_id, call }), LONG_TASK_PORT: String(await free_port()) };
    return (opts) => {
      const untrack = [];
      return run({
        ...opts,
        env: { ...env, ...(opts.env ?? {}) },
        signal,
        on_process: (p) => {
          if (registry) untrack.push(registry.Track({ task_id: paths.task_id, proc: p, call }));
          on_process?.(p);
        },
      }).finally(() => {
        for (const u of untrack) u();
      });
    };
  }

  // The clone at its base, its init, and what the checks give on that clean base (the baseline every later check is
  // judged against). A repository, a base commit, an init or a check that cannot be had is a human's to look at.
  async function prepare(a, { on_process } = {}) {
    const { paths } = a;
    const task = ReadTask(paths);
    try {
      const clone = await CreateClone(paths, { repo: task.repo, base_sha: task.base_sha, task_id: paths.task_id, base_env });
      await RunInit(paths, task.init ?? {});
      const baseline = await RecordBaseline(task.checks ?? [], { clone: paths.clone, env: {}, run: await Runner_(a, on_process) });
      writeFileSync(paths.baseline, `${JSON.stringify(baseline, null, 2)}\n`);
      return { base_sha: clone.base_sha, baseline_sha256: Sha256File(paths.baseline) };
    } catch (e) {
      if (e instanceof GitError || e instanceof CheckError || e?.code === "ENOENT") return { error: e.message };
      throw e;
    }
  }

  // The checks the change since the last commit calls for, judged against the baseline (spec §4.4). They run the
  // task's code, so HEAD goes back under the driver's rule afterwards: a check that committed has its changes kept,
  // one that moved HEAD elsewhere fails the run — its work kept aside, the clone back at the recorded commit.
  async function checks(a, { on_process } = {}) {
    const { paths, state, signal = null } = a;
    const task = ReadTask(paths);
    const baseline = JSON.parse(readFileSync(paths.baseline, "utf8"));
    const events = ReadEvents(paths.events);
    const recorded = LastCommit(events, state.base_sha);
    try {
      const changed = await ChangedFiles(paths, recorded);
      const selected = SelectChecks(task.checks ?? [], changed);
      const r = await RunChecks(selected, baseline, { clone: paths.clone, env: {}, run: await Runner_(a, on_process) });
      if (signal?.aborted) return { error: "cut short" };
      const failures = r.failures.map((f) => `${f.check}: ${f.what}`);
      const dir = ActionDir(paths, `checks-${events.length}`);
      mkdirSync(dir, { recursive: true });
      const head = await SettleHead(paths, paths.task_id, recorded, { label: `checks-${events.length}`, patch_file: join(dir, "moved.patch") });
      if (head.state === "moved") {
        const kept = [head.ref, head.patch].filter(Boolean).join(" and ") || "nothing to keep";
        return { passed: false, signature: "moved-head", changed: true, failures: [...failures, `the checks moved HEAD off lt/${paths.task_id}; the work is kept as ${kept}`] };
      }
      return { passed: r.passed, signature: r.signature, changed: changed.length > 0, failures };
    } catch (e) {
      if (e instanceof GitError) return { error: e.message };
      throw e;
    }
  }

  // The driver's commit of a unit or a fix, as the task's identity (spec §4.4). A commit a crash kept the driver from
  // recording is found at HEAD and recorded, not made twice. The checks put HEAD back under the driver's rule and nothing
  // of the task ran since: HEAD anywhere else is a workspace nobody can vouch for.
  async function commit(a) {
    const { paths, state } = a;
    const task = ReadTask(paths);
    const events = ReadEvents(paths.events);
    const recorded = LastCommit(events, state.base_sha);
    const step = state.step ?? { n: 0, attempt: 0 };
    try {
      const again = await DriverCommitAtHead(paths, { recorded, task_id: paths.task_id, step: step.n, attempt: step.attempt });
      if (again) return { sha: again };
      const head = await CheckHead(paths, paths.task_id, recorded);
      if (head.state === "committed") await KeepChangesUncommitted(paths, recorded);
      if (head.state === "moved") return { error: `HEAD is off lt/${paths.task_id} (${head.branch ?? "detached"} at ${head.head ?? "no commit"}): nothing to commit onto` };
      let subject;
      let body = "";
      if (a.unit) {
        const unit = existsSync(paths.plan) ? ParsePlan(readFileSync(paths.plan, "utf8")).units.find((u) => u.id === a.unit) : null;
        subject = `${a.unit}: ${unit?.title || "implementation unit"}`;
        if (unit?.acs.length) body = `Refs: ${unit.acs.join(", ")}`;
      } else {
        subject = `fix: review round ${state.round}`;
      }
      const sha = await Commit(paths, { subject, body, task_id: paths.task_id, step: step.n, attempt: step.attempt, identity: task.identity ?? DEFAULT_IDENTITY });
      return { sha };
    } catch (e) {
      if (e instanceof GitError) return { error: e.message };
      throw e;
    }
  }

  // The draft the gate judged becomes the frozen document in the state dir (spec §4.5): its version, its hash, the
  // plan's units. Only a draft that passes the precheck freezes — what freezes is what the acceptance runs and every
  // later stage reads.
  async function freeze(a) {
    const { paths, state } = a;
    const draft = JudgedDraftFile(paths, ReadEvents(paths.events), a.doc);
    if (!draft) return { error: `no judged ${a.doc} draft to freeze` };
    const text = readFileSync(draft, "utf8");
    const contract = a.doc === "plan" && existsSync(paths.contract) ? readFileSync(paths.contract, "utf8") : "";
    const blocking = (a.doc === "contract" ? ContractPrecheck(text) : PlanPrecheck(text, contract)).filter(IsBlockingPrecheck);
    if (blocking.length > 0) return { error: `the ${a.doc} to freeze fails its precheck: ${blocking.map((f) => f.fingerprint).join(", ")}`.slice(0, 280) };
    const file = a.doc === "contract" ? paths.contract : paths.plan;
    writeFileSync(file, text);
    return { version: (state[a.doc]?.version ?? 0) + 1, sha256: Sha256File(file), ...(a.doc === "plan" ? { units: PlanUnits(text) } : {}) };
  }

  // A model's verdict on an expectation said in words (spec §4.6): only the contract's AC, the command and its output,
  // in a context of its own; its answer must be { "status": "met" | "not_met", "reason": … }, and a malformed one is
  // asked for once more. A judge that fails any other way — the API, the quota, its clock — fails the acceptance with
  // that outcome ({ failed }), which the step table then retries, pauses or escalates (spec §4.10). It runs with the
  // step's settings (hooks off) and no plugin: their skills would only fill its context.
  async function Judge_(a, ac, command, r, on_process, dir) {
    const { paths, call, signal = null } = a;
    const task = ReadTask(paths);
    const prompt = [
      "## 你的任务",
      "判断下面这条验收标准是否被满足。只依据给出的命令与输出，不要运行任何命令，不要读写文件。",
      "## 验收标准",
      `${ac.id} ${ac.text}`,
      `验证: ${ac.verification.raw}`,
      "## 命令",
      command,
      "## 结果",
      `退出码: ${r.exit_code}${r.killed_by_driver ? "（超时被终止）" : ""}`,
      "输出（尾部）:",
      Tail_(r.stdout, 6000),
      "## 交付要求",
      '只回答一行 JSON: {"status":"met","reason":"<依据>"} 或 {"status":"not_met","reason":"<依据>"}。',
    ].join("\n\n");
    let cost = 0;
    let failed = null;
    for (let k = 1; k <= 2; k++) {
      const env = BuildStepEnv({ home: paths.home, provider_env: provider_env(), model: task.model ?? null, effort: task.effort ?? null, base_env, task_id: paths.task_id, call });
      const args = BuildStepArgs({ settings: PrepareScratchHome(paths.home).settings, max_turns: 3, max_budget_usd: JUDGE_BUDGET_USD, model: task.model ?? null });
      const untrack = [];
      const out = await run_step({
        command: cli_path,
        args_prefix: cli_prefix,
        args,
        env,
        cwd: paths.home,
        prompt,
        wall_ms: Math.min(JUDGE_WALL_MS, StepLimits(TaskProfile(task)).wall_ms),
        stream_file: join(dir, `judge-${ac.id}-${k}.jsonl`),
        signal,
        on_process: (p) => {
          if (registry) untrack.push(registry.Track({ task_id: paths.task_id, proc: p, call }));
          on_process?.(p);
        },
      }).finally(() => {
        for (const u of untrack) u();
      });
      cost += typeof out.cost_usd === "number" ? out.cost_usd : 0;
      if (out.aborted) return { aborted: true, cost };
      const v = FinalStatus(out.result?.result);
      const valid = Boolean(v && (v.status === "met" || v.status === "not_met") && typeof v.reason === "string" && v.reason.trim());
      const o = ClassifyStepOutcome({ ...out, usable: valid, now_ms: now_ms() });
      if (o.class === "ok") return { status: v.status, reason: v.reason.trim(), cost };
      failed = o;
      if (o.class !== "output") break;
    }
    return { failed, cost };
  }

  // An AC's own rules (spec §4.6): the exit code — the stated one, or 0 unless the expectation is said only in words
  // (then the judge, who sees it, weighs it) — the output containing a string, the output matching a pattern.
  async function Rules_(e, r) {
    if (r.spawn_error || r.killed_by_driver) return { met: false };
    const out = String(r.stdout ?? "");
    const exit_ok = e.exit != null ? r.exit_code === e.exit : e.describe ? true : r.exit_code === 0;
    if (!exit_ok) return { met: false };
    if (e.contains != null && !out.includes(e.contains)) return { met: false };
    if (e.matches != null) {
      const m = await match(e.matches, Flags_(e.flags), out);
      if (m.timed_out) return { met: false, note: `the pattern /${e.matches}/ did not finish matching within ${MATCH_MS / 1000} s` };
      if (m.invalid) return { met: false, note: `the pattern /${e.matches}/ is not valid: ${m.invalid}` };
      if (!m.matched) return { met: false };
    }
    return { met: true };
  }

  // The clone at the recorded commit, as the gate will judge it: whatever a check or a probe left there — files, a
  // commit, HEAD moved — is not the task's work. What moved is kept aside first.
  async function Pristine_(paths, recorded, label, dir) {
    await SettleHead(paths, paths.task_id, recorded, { label, patch_file: join(dir, `${label}.patch`) });
    await ResetTo(paths, paths.task_id, recorded);
  }

  // The run acceptance (spec §4.6): every AC's test or probe, in the task's isolation, on the recorded commit, judged by
  // the rules its expectation states — and by a model for what it says in words. A manual criterion is listed for the
  // handoff report; an automated one with nothing to run is not met, never a human's to check.
  async function acceptance(a, { on_process } = {}) {
    const { paths, state, signal = null } = a;
    const { acs } = ParseContract(readFileSync(paths.contract, "utf8"));
    const dir = ActionDir(paths, `acceptance-r${a.round}`);
    mkdirSync(dir, { recursive: true });
    const recorded = LastCommit(ReadEvents(paths.events), state.base_sha);
    try {
      await Pristine_(paths, recorded, `acceptance-r${a.round}-before`, dir);
      let out;
      try {
        out = await RunAcs_(a, acs, dir, on_process);
      } finally {
        if (!signal?.aborted) await Pristine_(paths, recorded, `acceptance-r${a.round}-after`, dir);
      }
      return out;
    } catch (e) {
      if (e instanceof GitError) return { error: e.message };
      throw e;
    }
  }

  async function RunAcs_(a, acs, dir, on_process) {
    const { paths, signal = null } = a;
    const Run = await Runner_(a, on_process);
    const results = [];
    let cost_usd = 0;
    for (const ac of acs) {
      const v = ac.verification;
      if (v?.type === "manual") {
        results.push({ ac: ac.id, status: "manual", evidence: v.raw });
        continue;
      }
      if (!v?.command) {
        results.push({ ac: ac.id, status: "not_met", evidence: v ? `${v.type}: no command to run (${v.raw})` : "no verification given" });
        continue;
      }
      const r = await Run({ command: shell.command, args: shell.args(v.command), cwd: paths.clone, wall_ms: ACCEPTANCE_WALL_MS });
      if (r.aborted || signal?.aborted) return { error: "cut short" };
      writeFileSync(join(dir, `${ac.id}.out`), r.stdout ?? "");
      const ran = r.spawn_error ? `${v.command} → could not start: ${r.spawn_error}` : `${v.command} → exit ${r.exit_code}${r.killed_by_driver ? " (wall-clock limit)" : ""}`;
      const evidence = `${ran}\n${Tail_(r.stdout, EVIDENCE_CHARS)}`.slice(0, 2000);
      const rule = await Rules_(v.expect, r);
      if (!rule.met || !v.expect.describe) {
        results.push({ ac: ac.id, status: rule.met ? "met" : "not_met", evidence: (rule.note ? `${evidence}\n${rule.note}` : evidence).slice(0, 2000) });
        continue;
      }
      const j = await Judge_(a, ac, v.command, r, on_process, dir);
      cost_usd += j.cost;
      if (j.aborted) return { error: "cut short" };
      if (j.failed) return { failed: j.failed, ...(cost_usd > 0 ? { cost_usd } : {}) };
      results.push({ ac: ac.id, status: j.status, evidence: `${evidence}\njudge: ${j.reason}`.slice(0, 2000) });
    }
    return { results, ...(cost_usd > 0 ? { cost_usd } : {}) };
  }

  return { prepare, checks, commit, freeze, acceptance };
}
