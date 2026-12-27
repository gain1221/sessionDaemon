// web/server/services/long-task-delivery.mjs
//
// Delivery and the handoff (spec §4.14, §4.15):
//   - local: the result stays on lt/<task_id> in the task's clone;
//   - push / mr: the branch is fetched into the user's own repository and pushed from there with the server's own
//     environment — the user's credentials and git config are the user's repository's, exactly as when they push by
//     hand. An explicit refspec, never force, never onto the remote's default branch; mr adds GitLab push options for a
//     Draft merge request;
//   - when a task finishes, whatever its end, the handoff report (report.md) and its metrics (metrics.json) are written
//     from the event log and the gate's ledger.

import { devNull } from "node:os"; // core.hooksPath: the platform null device, said explicitly (Git for Windows maps "/dev/null" to nul itself — M8)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { ReadEvents } from "./long-task-events.mjs";
import { ActiveMs, Fold } from "./long-task-state.mjs";
import { ReadTask, BRANCH_RE } from "./long-task-taskfile.mjs";
import { BranchName, PinBranch, GitError } from "./long-task-workspace.mjs";
import { StepAttempts, StepFile, LastCommit } from "./long-task-artifacts.mjs";
import { ParseContract } from "./long-task-docs.mjs";
import { RunMetrics, RunReplay } from "../review-gate-cli.mjs";

const PUSH_WALL_MS = 5 * 60e3;

// git in the user's repository, as the user would run it.
function UserGit_(repo, args, base_env, { wall_ms = PUSH_WALL_MS } = {}) {
  return new Promise((resolve) => {
    const child = spawn("git", ["-C", repo, ...args], { env: { ...base_env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      out += s;
    });
    child.stderr.on("data", (s) => {
      err = (err + s).slice(-4000);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), wall_ms);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ status: -1, stdout: "", stderr: e.message });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout: out, stderr: err });
    });
  });
}

// GitLab's push options for a Draft merge request, title from the requirement's first line.
export function MergeRequestOptions(task, task_id) {
  const first = String(task.requirement).split(/\r?\n/).find((l) => l.trim()) ?? task_id;
  const title = `Draft: ${first.trim().slice(0, 80)} (${task_id})`;
  return [
    "-o", "merge_request.create",
    ...(task.push?.target_branch ? ["-o", `merge_request.target=${task.push.target_branch}`] : []),
    "-o", `merge_request.title=${title}`,
  ];
}

// ---- supplement delivery (form two, §4.15) -----------------------------------------------------------------------
//
// An ended task's branch pushed on request: to an explicit address, never a remote name, with GitLab push options
// when a Draft merge request is asked for. The path is the driver's own deliver — the branch pinned at the commit
// the caller expects, fetched into task.repo, pushed from there — so a supplement and a delivery at the task's end
// behave the same way. The caller (the standby service) supplies title, description, assignee and ci.skip; over
// HTTP only the default title exists.

export class DeliveryRequestError extends Error {}

const Plain = (v) => typeof v === "string" && v !== "" && !/[\u0000\u000a\u000d]/.test(v);

// The HTTP door takes network transports only (review M4): file://, bare paths, and ext:: are local-file or
// local-code-execution surfaces a logged-in caller has no business reaching. The in-process door (the standby
// service and the tests) keeps accepting local paths — its address comes from the agent's own config.
const NETWORK_ADDRESS_RE = /^(https|ssh):\/\/[^\s]+$/i;
const SCP_LIKE_RE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/;
export const IsNetworkDeliveryAddress = (v) =>
  typeof v === "string" && (NETWORK_ADDRESS_RE.test(v) || SCP_LIKE_RE.test(v));

// What a supplement request may carry (form two, §4.15). Everything is plain text: the strings ride in git
// arguments, where a newline or a NUL is never honest input — a push option cannot carry one.
export function ValidateDeliveryRequest(payload, { network_only = false } = {}) {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new DeliveryRequestError("the delivery request must be an object");
  if (!Plain(payload.request_number) || payload.request_number.length > 128) throw new DeliveryRequestError("request_number required (plain text, at most 128 characters)");
  if (typeof payload.expected_sha !== "string" || !/^[0-9a-f]{7,64}$/i.test(payload.expected_sha)) throw new DeliveryRequestError("expected_sha must be a commit id (7 to 64 hex digits)");
  if (!Plain(payload.address) || payload.address.length > 2048 || payload.address.startsWith("-")) throw new DeliveryRequestError("address required: where to push to, not a remote name");
  if (network_only && !IsNetworkDeliveryAddress(payload.address)) throw new DeliveryRequestError("address must be a network git address (https://, ssh://, or user@host:path); local paths and ext:: are refused over HTTP");
  if (payload.target_branch != null && !(typeof payload.target_branch === "string" && BRANCH_RE.test(payload.target_branch) && !payload.target_branch.startsWith("lt/"))) {
    throw new DeliveryRequestError("target_branch must be a branch name, and not one of the task namespace (lt/)");
  }
  if (payload.mode != null && !["push", "mr"].includes(payload.mode)) throw new DeliveryRequestError("mode must be push or mr");
  if (payload.title != null && !(Plain(payload.title) && payload.title.length <= 255)) throw new DeliveryRequestError("title must be plain text of at most 255 characters");
  if (payload.description != null && !(Plain(payload.description) && payload.description.length <= 2000)) throw new DeliveryRequestError("description must be plain text of at most 2000 characters");
  if (payload.assign != null && !(Number.isInteger(payload.assign) && payload.assign >= 1)) throw new DeliveryRequestError("assign must be a user number (a whole number)");
  if (payload.ci_skip != null && typeof payload.ci_skip !== "boolean") throw new DeliveryRequestError("ci_skip must be true or false");
  return {
    request_number: payload.request_number,
    expected_sha: payload.expected_sha.toLowerCase(),
    address: payload.address,
    ...(payload.target_branch !== undefined ? { target_branch: payload.target_branch } : {}),
    ...(payload.mode !== undefined ? { mode: payload.mode } : {}),
    ...(payload.title !== undefined ? { title: payload.title } : {}),
    ...(payload.description !== undefined ? { description: payload.description } : {}),
    ...(payload.assign !== undefined ? { assign: payload.assign } : {}),
    ...(payload.ci_skip !== undefined ? { ci_skip: payload.ci_skip } : {}),
  };
}

// GitLab's push options for a supplemented Draft MR: what the caller gave — its title under the Draft prefix, its
// description, the assignee, ci.skip — or the requirement's first line when no title came.
export function SupplementMrOptions({ task, task_id, target_branch = null, title = null, description = null, assign = null, ci_skip = false }) {
  const first = String(task.requirement).split(/\r?\n/).find((l) => l.trim()) ?? task_id;
  const t = title != null ? `Draft: ${title}` : `Draft: ${first.trim().slice(0, 80)} (${task_id})`;
  return [
    "-o", "merge_request.create",
    ...(target_branch ? ["-o", `merge_request.target=${target_branch}`] : []),
    "-o", `merge_request.title=${t}`,
    ...(description != null ? ["-o", `merge_request.description=${description}`] : []),
    ...(assign != null ? ["-o", `merge_request.assign=@${assign}`] : []),
    ...(ci_skip ? ["-o", "ci.skip"] : []),
  ];
}

/**
 * Pushes an ended task's branch to an explicit address. Never rejects; the outcome is a discriminated result:
 * {mode, ref, mr_url?} or {error}. `hardened` (a standby-owned task) runs every git call with hooks and fsmonitor
 * off — the task's repository is a mirror form two keeps, and nothing of its own may run there.
 */
export async function SupplementDeliver({ paths, task, payload, base_env = process.env, git = UserGit_, hardened = false, network_only = false }) {
  const branch = BranchName(paths.task_id);
  const pre = hardened ? ["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false"] : [];
  // The HTTP door's own belt-and-braces: even with the validation above, the git calls against the CALLER'S
  // address refuse local transports (review M4). The guard is scoped to the address-bearing calls only — the
  // internal fetch below reads the task's own local clone, and `protocol.file.allow=never` would refuse it
  // (review c3 P1: every HTTP delivery failed at that first git call before reaching the network).
  const guard = network_only ? ["-c", "protocol.file.allow=never", "-c", "protocol.ext.allow=never"] : [];
  const local = (args) => git(task.repo, [...pre, ...args], base_env);
  const net = (args) => git(task.repo, [...pre, ...guard, ...args], base_env);

  // What leaves is what the caller judged: the last commit the driver recorded, and exactly the one expected.
  const events = ReadEvents(paths.events);
  const state = Fold(events);
  const last = LastCommit(events, state.base_sha ?? task.base_sha);
  if (last !== payload.expected_sha) return { error: `the task's last recorded commit is ${last}, not the expected ${payload.expected_sha}` };
  try {
    await PinBranch(paths, paths.task_id, last);
  } catch (e) {
    if (e instanceof GitError) return { error: `putting ${branch} at the recorded commit failed: ${e.message}` };
    throw e;
  }
  const mode = payload.mode ?? task.delivery;
  if (mode === "local") return { error: "delivery is local; there is nothing to push" };

  // Into the task's own repository first, without force: a branch of that name that is not this task's is refused.
  const fetched = await local(["fetch", "--no-tags", paths.clone, `refs/heads/${branch}:refs/heads/${branch}`]);
  if (fetched.status !== 0) return { error: `fetching ${branch} into ${task.repo} failed: ${fetched.stderr.trim().slice(0, 300)}` };

  // Never onto the address's default branch — asked of the address itself, not of a remote name.
  const to = payload.target_branch ?? branch;
  const sym = await net(["ls-remote", "--symref", payload.address, "HEAD"]);
  if (sym.status !== 0) return { error: `reading the default branch of the push address failed: ${sym.stderr.trim().slice(0, 300)}` };
  // git prints the symref line with a literal tab and the platform's line ending; \s* covers the CR a CRLF pipe leaves.
  const head_branch = sym.stdout.match(/^ref:\s*refs\/heads\/(\S+)\s+HEAD\s*$/m)?.[1] ?? null;
  if (head_branch === to) return { error: `${to} is the default branch of the push address` };

  const options = mode === "mr"
    ? SupplementMrOptions({ task, task_id: paths.task_id, target_branch: payload.target_branch ?? null, title: payload.title ?? null, description: payload.description ?? null, assign: payload.assign ?? null, ci_skip: payload.ci_skip === true })
    : [];
  // A remote that does not take push options fails the push outright — no silent delivery without its MR.
  const pushed = await net(["push", ...options, payload.address, `refs/heads/${branch}:refs/heads/${to}`]);
  if (pushed.status !== 0) return { error: `git push to the given address failed: ${pushed.stderr.trim().slice(0, 300)}` };
  const mr_url = (pushed.stderr + pushed.stdout).match(/https?:\/\/\S+\/merge_requests\/\d+/)?.[0] ?? null;
  return { mode, ref: to, ...(mr_url ? { mr_url } : {}) };
}

export function CreateDeliveryExecutors({ base_env = process.env, git = UserGit_ } = {}) {
  async function deliver(a) {
    const { paths, state } = a;
    const task = ReadTask(paths);
    const branch = BranchName(paths.task_id);
    // What leaves is what the gate judged: the last commit the driver recorded, wherever the task's own code (a check,
    // a probe) moved the branch since.
    try {
      await PinBranch(paths, paths.task_id, LastCommit(ReadEvents(paths.events), state.base_sha));
    } catch (e) {
      if (e instanceof GitError) return { error: `putting ${branch} at the recorded commit failed: ${e.message}` };
      throw e;
    }
    if (task.delivery === "local") return { mode: "local", ref: branch };
    const remote = task.push?.remote ?? "origin";
    // Validated when the task was created; never an argument git could take for an option.
    if (remote.startsWith("-")) return { error: `push.remote ${JSON.stringify(remote)} is not a remote name` };
    // Into the user's repository first, without force: a branch of that name that is not this task's is refused.
    const fetched = await git(task.repo, ["fetch", "--no-tags", paths.clone, `refs/heads/${branch}:refs/heads/${branch}`], base_env);
    if (fetched.status !== 0) return { error: `fetching ${branch} into ${task.repo} failed: ${fetched.stderr.trim().slice(0, 300)}` };
    const head = await git(task.repo, ["symbolic-ref", "--short", "-q", `refs/remotes/${remote}/HEAD`], base_env);
    if (head.status === 0 && head.stdout.trim() === `${remote}/${branch}`) return { error: `${branch} is the default branch of ${remote}` };
    const pushed = await git(task.repo, ["push", ...(task.delivery === "mr" ? MergeRequestOptions(task, paths.task_id) : []), remote, `refs/heads/${branch}:refs/heads/${branch}`], base_env);
    if (pushed.status !== 0) return { error: `git push ${remote} ${branch} failed: ${pushed.stderr.trim().slice(0, 300)}` };
    return { mode: task.delivery, ref: `${remote}/${branch}` };
  }

  async function finish(a) {
    const { paths, status } = a;
    const events = ReadEvents(paths.events);
    const task = ReadTask(paths);
    // Written before the task_finished event: the end it is about to record is `status`.
    const m = Metrics(paths, events, a.state, Date.parse(events.at(-1)?.ts ?? new Date().toISOString()), status);
    writeFileSync(paths.metrics, `${JSON.stringify(m, null, 2)}\n`);
    writeFileSync(paths.report, Report({ paths, task, events, state: a.state, status, metrics: m }));
  }

  return { deliver, finish };
}

// What the gate's ledger says about a stage, or null without one.
function Gate_(paths) {
  if (!existsSync(paths.ledger)) return null;
  try {
    const read = (p) => readFileSync(p, "utf8");
    return { metrics: RunMetrics({ ledger: paths.ledger }, { read }), replay: RunReplay({ ledger: paths.ledger }) };
  } catch {
    return null;
  }
}

// Task metrics (spec §4.15): steps by kind with their attempts, outcomes, time and money; pauses; escalations; the
// acceptance; the gate's own metrics.
export function Metrics(paths, events, state, now_ms, status = state.status) {
  const steps = {};
  const started = new Map();
  for (const e of events) {
    if (e.type === "step_started") started.set(`${e.step}/${e.attempt}`, { kind: e.kind, at: Date.parse(e.ts) });
    if (e.type !== "step_finished" && e.type !== "step_interrupted") continue;
    const s = started.get(`${e.step}/${e.attempt}`);
    if (!s) continue;
    const k = (steps[s.kind] ??= { attempts: 0, outcomes: {}, wall_ms: 0, cost_usd: 0 });
    k.attempts += 1;
    const cls = e.type === "step_finished" ? e.outcome.class : "interrupted";
    k.outcomes[cls] = (k.outcomes[cls] ?? 0) + 1;
    k.wall_ms += Math.max(0, Date.parse(e.ts) - s.at);
    k.cost_usd = Math.round((k.cost_usd + (e.cost_usd ?? 0)) * 1e4) / 1e4;
  }
  // Tokens, where the step's result message reported them (result.json): input counts what was read from and written
  // to the prompt cache too — with caching on, most of a step's input is there.
  let input_tokens = 0;
  let output_tokens = 0;
  let cache_read_tokens = 0;
  let cache_write_tokens = 0;
  for (const a of StepAttempts(events)) {
    try {
      const u = JSON.parse(readFileSync(StepFile(paths, a, "result"), "utf8")).usage;
      input_tokens += Number(u?.input_tokens) || 0;
      output_tokens += Number(u?.output_tokens) || 0;
      cache_read_tokens += Number(u?.cache_read_input_tokens) || 0;
      cache_write_tokens += Number(u?.cache_creation_input_tokens) || 0;
    } catch {
      // no result: interrupted, or recorded from elsewhere
    }
  }
  const gate = Gate_(paths);
  return {
    task_id: paths.task_id,
    status,
    active_ms: ActiveMs(state, now_ms),
    cost_usd: Math.round(state.cost_usd * 1e4) / 1e4,
    tokens: { input: input_tokens + cache_read_tokens + cache_write_tokens, output: output_tokens, cache_read: cache_read_tokens, cache_write: cache_write_tokens },
    steps,
    pauses: state.pauses,
    escalations: events.filter((e) => e.type === "escalated").map((e) => ({ at: e.ts, source: e.source, reason: e.reason, ...(e.detail ? { detail: e.detail } : {}) })),
    acceptance: state.acceptance,
    commits: state.commits,
    gate: gate?.metrics ?? null,
  };
}

const STATUS_TEXT = { done: "完成", done_with_deferrals: "完成（有遗留）", cancelled: "已取消" };

// The handoff report (spec §4.13 report): what was done, every AC with its result and evidence, what is left for a
// human, and the metrics.
export function Report({ paths, task, events, state, status, metrics }) {
  const lines = [`# 交接报告: ${paths.task_id}`, ""];
  lines.push(`- 状态: ${STATUS_TEXT[status] ?? status}`);
  lines.push(`- 仓库: ${task.repo}，基线 ${state.base_sha}`);
  lines.push(`- 分支: ${BranchName(paths.task_id)}（任务克隆 ${paths.clone}）`);
  if (state.delivered) lines.push(`- 交付: ${state.delivered.mode}${state.delivered.ref ? ` → ${state.delivered.ref}` : ""}`);
  lines.push("", "## 需求", "", String(task.requirement).trim(), "");
  lines.push("## 阶段", "");
  for (const [st, d] of Object.entries(state.stages)) lines.push(`- ${st}: ${d}`);
  if (state.contract) lines.push(`- 契约 v${state.contract.version} 冻结`);
  if (state.plan) lines.push(`- 计划 v${state.plan.version} 冻结，单元 ${state.plan.units.join("、")}`);
  lines.push("", "## 提交", "");
  for (const e of events.filter((x) => x.type === "commit_recorded")) lines.push(`- ${e.sha.slice(0, 12)}${e.unit ? ` ${e.unit}` : ""}`);
  lines.push("", "## 验收", "");
  const acs = existsSync(paths.contract) ? ParseContract(readFileSync(paths.contract, "utf8")).acs : [];
  const results = new Map((state.acceptance?.results ?? []).map((r) => [r.ac, r]));
  if (acs.length === 0) lines.push("（没有冻结的契约）");
  for (const ac of acs) {
    const r = results.get(ac.id);
    const mark = r ? { met: "满足", not_met: "未满足", manual: "待人工核对" }[r.status] : "未验收";
    lines.push(`### ${ac.id} ${ac.text} —— ${mark}`, "");
    if (r?.evidence) lines.push("```", String(r.evidence).trim(), "```", "");
  }
  const gate = Gate_(paths);
  const deferred = Object.values(gate?.replay?.stages ?? {}).flatMap((s) => s.findings.filter((f) => f.status === "deferred"));
  lines.push("## 遗留", "");
  const manual = [...results.values()].filter((r) => r.status === "manual");
  if (manual.length === 0 && deferred.length === 0) lines.push("（无）");
  for (const r of manual) lines.push(`- ${r.ac}: 需要人工核对`);
  for (const f of deferred) lines.push(`- ${f.id} [${f.severity}] ${f.title}${f.waiver?.reason ? `（${f.waiver.reason}）` : ""}`);
  lines.push("", "## 升级记录", "");
  if (metrics.escalations.length === 0) lines.push("（无）");
  for (const e of metrics.escalations) lines.push(`- ${e.at} ${e.source}: ${e.reason}${e.detail ? `（${e.detail}）` : ""}`);
  lines.push("", "## 用量", "");
  lines.push(`- 执行时长: ${Math.round(metrics.active_ms / 60e3)} 分钟`);
  lines.push(`- 花费: $${metrics.cost_usd}`);
  lines.push(`- 暂停: ${metrics.pauses.count} 次`);
  lines.push(`- 步骤: ${Object.entries(metrics.steps).map(([k, v]) => `${k} ${v.attempts} 次`).join("，") || "无"}`);
  return `${lines.join("\n")}\n`;
}
