// web/server/services/long-task-taskfile.mjs
//
// task.json (spec §4.3): what a task was created with — the requirement, the repository and its base commit, delivery,
// the commit identity, the checks, the init, budget overrides, the model and its effort — validated once by the API,
// written once by CreateTask, frozen by its hash. Executors read their configuration from it, never from the clone.

import { readFileSync } from "node:fs";
import { isAbsolute, normalize } from "node:path";
import { PROFILES, ResolveProfile, MachineLimits } from "./long-task-budget.mjs";
import { EFFORT_LEVELS } from "./long-task-isolation.mjs";

export class TaskSpecError extends Error {}

const DELIVERY = new Set(["local", "push", "mr"]);
const CHECK_KINDS = new Set(["tap", "pass_fail"]);
// Exported for the standby assembly (m1-t12): over the cap a requirement is refused whole, never truncated.
export const MAX_REQUIREMENT = 100 * 1024;
const MAX_CHECKS = 20;
// The CLI's aliases name no model of their own: pinned everywhere (long-task-isolation.mjs ModelEnv), "sonnet" would go
// to the gateway as a model name and every call of the task would fail (an independent review, 2026-10-29).
const MODEL_ALIASES = new Set(["sonnet", "opus", "haiku", "best", "opusplan", "default"]);
export const DEFAULT_IDENTITY = Object.freeze({ name: "sessionDae long task", email: "long-task@localhost" });

const Str = (v) => typeof v === "string" && v.trim() !== "";
const Obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
// A caller's own label (the standby service's idempotency key, its ownership mark): plain text, no control
// characters — it rides in task.json and in git arguments, where a newline or a NUL is never honest input.
const Label = (v) => Str(v) && v.length <= 128 && !/[\u0000-\u001f\u007f]/.test(v);
// A branch name: path segments of letters, digits and ._-, none starting with - or ., no ".." (git check-ref-format,
// narrowed to what a push option carries safely).
const BRANCH_RE = /^(?![-.])[A-Za-z0-9._-]+(?:\/(?![-.])[A-Za-z0-9._-]+)*$/;

function Fail_(msg) {
  throw new TaskSpecError(msg);
}

// A path inside the clone, never out of it.
function InsidePath_(p, where) {
  if (!Str(p) || isAbsolute(p)) Fail_(`${where} must be a relative path`);
  const n = normalize(p).replace(/\\/g, "/");
  if (n === ".." || n.startsWith("../") || n.split("/").includes("..")) Fail_(`${where} must stay inside the repository`);
  return n;
}

function Checks_(v) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > MAX_CHECKS) Fail_(`checks must be a list of at most ${MAX_CHECKS}`);
  const names = new Set();
  return v.map((c, i) => {
    const where = `checks[${i}]`;
    if (!Obj(c)) Fail_(`${where} must be an object`);
    if (!Str(c.name) || names.has(c.name)) Fail_(`${where}.name must be a unique non-empty string`);
    names.add(c.name);
    if (!CHECK_KINDS.has(c.kind)) Fail_(`${where}.kind must be tap or pass_fail`);
    if (!Array.isArray(c.cmd) || c.cmd.length === 0 || !c.cmd.every(Str)) Fail_(`${where}.cmd must be a non-empty list of strings`);
    if (c.wall_ms != null && !(Number.isInteger(c.wall_ms) && c.wall_ms > 0)) Fail_(`${where}.wall_ms must be a positive whole number`);
    return {
      name: c.name,
      kind: c.kind,
      cmd: [...c.cmd],
      ...(c.cwd != null ? { cwd: InsidePath_(c.cwd, `${where}.cwd`) } : {}),
      ...(c.paths != null ? { paths: (Array.isArray(c.paths) ? c.paths : Fail_(`${where}.paths must be a list`)).map((p, k) => InsidePath_(p, `${where}.paths[${k}]`)) } : {}),
      ...(c.wall_ms != null ? { wall_ms: c.wall_ms } : {}),
    };
  });
}

function Init_(v) {
  if (v == null) return { copy: [] };
  if (!Obj(v)) Fail_("init must be an object");
  const copy = v.copy ?? [];
  if (!Array.isArray(copy)) Fail_("init.copy must be a list");
  return {
    copy: copy.map((c, i) => {
      if (!Obj(c) || !Str(c.from) || !isAbsolute(c.from)) Fail_(`init.copy[${i}].from must be an absolute path`);
      const to = InsidePath_(c.to, `init.copy[${i}].to`);
      // Into the work tree, never over all of it or into git's own directory.
      if (to === "." || to === ".git" || to.startsWith(".git/")) Fail_(`init.copy[${i}].to must name a directory of the work tree`);
      return { from: normalize(c.from), to };
    }),
  };
}

// A task's spec as the API received it → what goes into task.json. Throws TaskSpecError with a message for a 400.
export function ValidateTaskSpec(spec) {
  if (!Obj(spec)) Fail_("the request body must be an object");
  if (!Str(spec.requirement) || spec.requirement.length > MAX_REQUIREMENT) Fail_(`requirement must be non-empty text of at most ${MAX_REQUIREMENT} characters`);
  if (!Str(spec.repo) || !isAbsolute(spec.repo)) Fail_("repo must be the absolute path of a git repository");
  if (typeof spec.base_sha !== "string" || !/^[0-9a-f]{7,40}$/i.test(spec.base_sha)) Fail_("base_sha must be a commit id (7 to 40 hex digits)");
  const delivery = spec.delivery ?? "local";
  if (!DELIVERY.has(delivery)) Fail_("delivery must be local, push or mr");
  const profile = spec.profile ?? "default";
  if (!Object.hasOwn(PROFILES, profile)) Fail_(`profile must be one of ${Object.keys(PROFILES).join(", ")}`);
  const budget = spec.budget ?? {};
  if (!Obj(budget)) Fail_("budget must be an object");
  try {
    ResolveProfile(profile, budget);
  } catch (e) {
    Fail_(e.message);
  }
  const identity = spec.identity ?? DEFAULT_IDENTITY;
  if (!Obj(identity) || !Str(identity.name) || !Str(identity.email) || /[<>\n]/.test(identity.name + identity.email)) {
    Fail_("identity must be { name, email }");
  }
  let push = null;
  if (delivery !== "local") {
    const p = spec.push ?? {};
    if (!Obj(p)) Fail_("push must be an object");
    const remote = p.remote ?? "origin";
    // A name git cannot read as one of its options: delivery passes it to `git push` as an argument.
    if (typeof remote !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(remote)) Fail_("push.remote must be a remote name");
    if (p.target_branch != null && !(typeof p.target_branch === "string" && BRANCH_RE.test(p.target_branch) && !p.target_branch.includes(".."))) {
      Fail_("push.target_branch must be a branch name");
    }
    push = { remote, ...(p.target_branch ? { target_branch: p.target_branch } : {}) };
  }
  const model = typeof spec.model === "string" ? spec.model.trim() : spec.model;
  if (model != null && !Str(model)) Fail_("model must be a model name");
  if (model && (MODEL_ALIASES.has(model.toLowerCase()) || /\[1m\]$/i.test(model))) Fail_(`model must name a model, not the CLI's alias ${JSON.stringify(model)}`);
  if (spec.effort != null && !EFFORT_LEVELS.includes(spec.effort)) Fail_(`effort must be one of ${EFFORT_LEVELS.join(", ")}`);
  // Form two (standby) marks the tasks it owns (form-two design §4.15): a caller's idempotency key and an
  // ownership string, both recorded in task.json and frozen by its hash. Nothing else reads them here.
  if (spec.client_key != null && !Label(spec.client_key)) Fail_("client_key must be plain text of at most 128 characters");
  if (spec.owner != null && !Label(spec.owner)) Fail_("owner must be plain text of at most 128 characters");
  return {
    requirement: spec.requirement,
    repo: normalize(spec.repo),
    base_sha: spec.base_sha.toLowerCase(),
    delivery,
    profile,
    budget,
    identity: { name: identity.name, email: identity.email },
    checks: Checks_(spec.checks),
    init: Init_(spec.init),
    ...(push ? { push } : {}),
    ...(model ? { model } : {}),
    ...(spec.effort ? { effort: spec.effort } : {}),
    ...(spec.client_key !== undefined ? { client_key: spec.client_key } : {}),
    ...(spec.owner !== undefined ? { owner: spec.owner } : {}),
  };
}

export function ReadTask(paths) {
  return JSON.parse(readFileSync(paths.task, "utf8"));
}

// The task's profile with its budget overrides, and the machine limits that follow from it.
export function TaskProfile(task) {
  return ResolveProfile(task.profile ?? "default", task.budget ?? {});
}

export function TaskLimits(task) {
  return MachineLimits(TaskProfile(task));
}

// Exported for form two (standby): its repo whitelist carries the same checks / init / branch grammar / model rules
// into form one's task specs, so both sides validate with one copy (standby-paths.mjs). Pure re-export, no behavior.
export { Checks_ as ValidateChecks, Init_ as ValidateInit, BRANCH_RE, MODEL_ALIASES };
