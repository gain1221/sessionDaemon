// web/server/services/long-task-checks.mjs
//
// Deterministic checks (spec §4.4): the commands come from the task's config snapshot (task.json), never from the
// clone, and only what is new against the base counts as a failure. The checks run on the base commit when the task
// starts, and that baseline is kept; after that:
//   - a test check (node --test, TAP) compares test by test: a test failing now that did not fail on the base is a
//     failure, and so is a test the base passed that the change lost, or now skips or marks todo — deleting or skipping
//     a failing test must not make it pass. A run with such failures is run once more, and a failure is forgiven only
//     when that run shows the test passing: a flaky test is not the unit's fault, but a rerun that crashed or ran out
//     of time before reaching it proves nothing;
//   - a pass/fail check (a build, a typecheck) fails only when it passed on the base, and only when it fails twice
//     running.
// The baseline gets the same second chance: a test or a build that passes once on the base passes there. A baseline
// cut off by the wall clock proves nothing, so a pass/fail check whose base is unknown is held to passing.
// A check that cannot start (its command is not there, its directory does not exist) fails, at once: on the base that
// stops the task before it starts — unless the directory is the change's to create, when the base is unknown.
// Checks are chosen by the paths the change touched. They run the task's own code, so they run with the step's
// isolated environment, in a process group of their own, inside the driver's guard (long-task-integrity.mjs).

import { createHash } from "node:crypto";
import { join } from "node:path";
import { RunCommand } from "./long-task-step-runner.mjs";

export const DEFAULT_CHECK_WALL_MS = 30 * 60e3;

// A check that cannot run at all on the base: the task's configuration is wrong (spec §4.4).
export class CheckError extends Error {}

// Full test name ("suite > test") → pass | fail | skip | todo, from node --test's TAP output. Node does not say which
// file a passing test came from, so a name can repeat, across files or within one: the second test of a name is
// "name #2", and so on, in the order the run reports them — the same order every run of the same files.
export function ParseTap(text) {
  const out = new Map();
  const seen = new Map();
  const stack = [];
  for (const line of String(text).split(/\r?\n/)) {
    const sub = /^( *)# Subtest: (.*)$/.exec(line);
    if (sub) {
      const k = Math.floor(sub[1].length / 4);
      stack.length = k;
      stack[k] = sub[2];
      continue;
    }
    const res = /^( *)(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO)\b.*)?$/.exec(line);
    if (res) {
      const k = Math.floor(res[1].length / 4);
      const name = [...stack.slice(0, k), res[3]].join(" > ");
      const n = (seen.get(name) ?? 0) + 1;
      seen.set(name, n);
      out.set(n === 1 ? name : `${name} #${n}`, res[4] ? res[4].toLowerCase() : res[2] === "ok" ? "pass" : "fail");
    }
  }
  return out;
}

// The checks to run for a change: those whose paths it touched, and those without paths (always).
export function SelectChecks(checks, changed_paths) {
  return checks.filter((c) => !c.paths?.length || changed_paths.some((p) => c.paths.some((prefix) => p === prefix || p.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`))));
}

async function RunOnce_(check, { clone, env, run, on_process }) {
  const [command, ...args] = check.cmd;
  const r = await run({ command, args, env, cwd: check.cwd ? join(clone, check.cwd) : clone, wall_ms: check.wall_ms ?? DEFAULT_CHECK_WALL_MS, on_process });
  const base = { exit_code: r.exit_code, killed_by_driver: r.killed_by_driver, output_tail: (r.stdout + r.stderr_tail).slice(-4000) };
  // It never started (RunCommand): there is nothing to read, and running it again changes nothing.
  if (r.spawn_error) return { ...base, spawn_error: r.spawn_error, cwd_missing: Boolean(r.cwd_missing), ...(check.kind === "tap" ? { results: new Map() } : { passed: false }) };
  if (check.kind === "tap") return { ...base, results: ParseTap(r.stdout) };
  return { ...base, passed: r.exit_code === 0 && !r.killed_by_driver };
}

// A test run that reported no test at all and did not succeed: the runner itself failed.
const Crashed_ = (res) => res.results.size === 0 && (res.exit_code !== 0 || res.killed_by_driver);

// Two baseline runs of a test check as one: a test passed on the base if it passed in either.
function MergeTap_(a, b) {
  const out = new Map(a);
  for (const [test, status] of b) {
    const prev = out.get(test);
    if (prev === undefined || status === "pass" || (status === "fail" && prev !== "pass")) out.set(test, status);
  }
  return out;
}

async function BaselineOf_(check, ctx) {
  const first = await RunOnce_(check, ctx);
  // A check that cannot start on the base proves nothing there. Its directory may come with the change (a unit creates
  // it): then the base is unknown and the check is held to passing. Anything else — a command that is not there — is a
  // check that can never run, and the task cannot start with it (prepare fails, spec §4.4).
  if (first.spawn_error) {
    if (!first.cwd_missing) throw new CheckError(`check ${check.name} cannot start on the base: ${first.spawn_error}`);
    return check.kind === "tap" ? { kind: "tap", results: {}, cwd_missing: true } : { kind: check.kind, passed: null, cwd_missing: true };
  }
  if (check.kind === "tap") {
    if (!first.killed_by_driver && !Crashed_(first) && ![...first.results.values()].includes("fail")) {
      return { kind: "tap", results: Object.fromEntries(first.results) };
    }
    const second = await RunOnce_(check, ctx);
    return {
      kind: "tap",
      results: Object.fromEntries(MergeTap_(first.results, second.results)),
      ...(Crashed_(first) && Crashed_(second) ? { crashed: true } : {}),
    };
  }
  if (first.passed) return { kind: check.kind, passed: true };
  const second = await RunOnce_(check, ctx);
  if (second.passed) return { kind: check.kind, passed: true };
  // Cut off by the wall clock: whether the base passes is unknown, and the check is held to passing.
  return { kind: check.kind, passed: first.killed_by_driver || second.killed_by_driver ? null : false };
}

// Runs every check on the base commit; the result is the baseline the task keeps.
export async function RecordBaseline(checks, { clone, env, run = RunCommand, on_process }) {
  const baseline = {};
  for (const check of checks) baseline[check.name] = await BaselineOf_(check, { clone, env, run, on_process });
  return baseline;
}

// What a test run shows that the base did not: { test, why }, why being fail, missing, skip or todo.
function NewTapFailures_(base, now) {
  const found = [];
  for (const [test, status] of now) if (status === "fail" && base[test] !== "fail") found.push({ test, why: "fail" });
  for (const [test, status] of Object.entries(base)) {
    if (status !== "pass") continue;
    const s = now.get(test);
    if (s === undefined) found.push({ test, why: "missing" });
    else if (s === "skip" || s === "todo") found.push({ test, why: s });
  }
  return found;
}

const Describe_ = ({ test, why }) => (why === "fail" ? test : `${test} (${why})`);

// Runs the selected checks against the baseline. A check missing from the baseline is judged on its own.
export async function RunChecks(checks, baseline, { clone, env, run = RunCommand, on_process }) {
  const failures = [];
  const ctx = { clone, env, run, on_process };
  for (const check of checks) {
    const base = baseline[check.name];
    const res = await RunOnce_(check, ctx);
    if (res.spawn_error) {
      failures.push({ check: check.name, what: `cannot start: ${res.spawn_error}` });
      continue;
    }
    if (res.killed_by_driver) {
      failures.push({ check: check.name, what: "wall-clock limit" });
      continue;
    }
    if (check.kind === "tap") {
      const base_results = base?.kind === "tap" ? base.results : {};
      let found = NewTapFailures_(base_results, res.results);
      // A runner that reported nothing is a failure of the check itself — unless it did the same on the base.
      if (Crashed_(res) && !base?.crashed) found.push({ test: "(no results)", why: "crash" });
      if (found.length > 0) {
        // Once more: a failure is forgiven only where this run shows the test passing.
        const again = await RunOnce_(check, ctx);
        found = found.filter((f) => (f.why === "crash" ? Crashed_(again) : again.results.get(f.test) !== "pass"));
      }
      for (const f of found) failures.push({ check: check.name, what: f.why === "crash" ? f.test : Describe_(f) });
    } else if (!res.passed && base?.passed !== false) {
      const again = await RunOnce_(check, ctx);
      if (!again.passed) failures.push({ check: check.name, what: again.killed_by_driver ? "wall-clock limit" : `exited ${again.exit_code}` });
    }
  }
  const names = failures.map((f) => `${f.check}: ${f.what}`).sort();
  return {
    passed: failures.length === 0,
    failures,
    // The same failures twice in a row is no progress (spec §4.4); the signature says which failures these were.
    signature: failures.length === 0 ? null : createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 16),
  };
}
