// web/server/services/long-task-step-exec.mjs
//
// The run_step executor (spec §4.8): one attempt of one step, run with sessionDae in the task's clone under the task's
// isolation (§4.2), its prompt on stdin (long-task-prompts.mjs), its files in its attempt directory
// (long-task-artifacts.mjs). After the process ends the executor judges what the step left — a document that parses, a
// review the gate can read, a fix result, a HEAD still where the driver put it — and writes result.json before it
// returns, so a driver that dies before recording the outcome finds it (long-task-recovery.mjs). A call the Tick cut
// short (`signal`: a stop or a cancel) stops at once and leaves no result: the driver settles it as interrupted.
//   - Documents are written to the scratch HOME's out/ and copied into the attempt directory; the state dir's
//     contract.md / plan.md are written only when a document freezes.
//   - Reviews run the review skills in a throwaway worktree (whatever they change never reaches the task's branch),
//     with the CE config that keeps the code on this machine. ce-doc-review's text result is converted to the gate's
//     plan-review format; ce-code-review returns the gate's ce-findings JSON. A review that left nothing the gate can
//     read is an output failure: the gate then hears of an infrastructure failure (§4.7).
//   - Implementation and fixes leave their changes uncommitted: a step that committed is taken back to the recorded
//     commit with its changes kept; one that moved HEAD elsewhere is backed up, saved as a patch and undone, and the
//     attempt failed (§4.4).

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { ReadEvents } from "./long-task-events.mjs";
import { GATE_STAGE } from "./long-task-state.mjs";
import { ReadTask, TaskProfile } from "./long-task-taskfile.mjs";
import { StepLimits } from "./long-task-budget.mjs";
import { BuildStepEnv, PrepareScratchHome } from "./long-task-isolation.mjs";
import { BuildStepArgs, RunStepProcess } from "./long-task-step-runner.mjs";
import { ClassifyStepOutcome } from "./long-task-errors.mjs";
import { StepDir, STEP_FILES, CurrentDraftFile, DOC_OF_STAGE, LastCommit } from "./long-task-artifacts.mjs";
import { SystemPrompt, StepPrompt, Progress } from "./long-task-prompts.mjs";
import { ParseContract, ParsePlan, ConvertDocReviewMessages, DocError, FencedSpans } from "./long-task-docs.mjs";
import { SettleHead, MakeReviewWorktree, RemoveReviewWorktree } from "./long-task-workspace.mjs";
import { ImportFixResult, ImportError } from "../utils/review-import.mjs";
import { RunContext } from "../review-gate-cli.mjs";

const REVIEW_KINDS = new Set(["doc_review", "code_review"]);
const CODE_KINDS = new Set(["implement", "code_fix"]);
// The review skills by the names the CE plugin's skills are called with: a plugin's skill is <plugin>:<skill>.
export const DOC_REVIEW_SKILL = "/compound-engineering:ce-doc-review";
export const CODE_REVIEW_SKILL = "/compound-engineering:ce-code-review";

// A port nothing listens on right now, for a server a step or a probe starts (spec §4.2).
export function FreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// The status line every prompted step ends with (long-task-prompts.mjs FINAL_LINE).
export function FinalStatus(text) {
  const lines = String(text ?? "").trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    const t = line.trim().replace(/^`+|`+$/g, "");
    if (!t.startsWith("{")) continue;
    try {
      const v = JSON.parse(t);
      if (v && typeof v === "object" && typeof v.status === "string") return v;
    } catch {
      // not the status line
    }
  }
  return null;
}

// One raw JSON object, as ce-code-review's mode:agent promises. A model may still fence it and narrate around it, as
// glm-5.3 does with ce-doc-review's result (s53 smoke, 2026-10-28; long-task-docs.mjs DocReviewBlock). The result is
// then the last candidate in the message — a fenced block that holds an object, or an object written outside any
// fence — and only that one: an earlier object is never a fallback, since a quoted template, a reviewer's own result or
// a draft would read as the review's (an independent review, 2026-10-29). A last candidate that does not parse as an
// object is no result. JsonCandidate: null when the message holds no candidate at all — prose.
export function JsonCandidate(text) {
  const t = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  try {
    return JSON.parse(t);
  } catch {
    // fenced, or narrated
  }
  const lines = t.split("\n");
  const spans = FencedSpans(lines);
  const candidates = [];
  for (const [o, c] of spans) {
    const body = lines.slice(o + 1, c).join("\n").trim();
    if (body.startsWith("{")) candidates.push({ at: o, body });
  }
  // Outside the fences: from a line that opens an object to the last line of that stretch that closes one.
  const fenced = (i) => spans.some(([o, c]) => o <= i && i <= c);
  for (let i = 0; i < lines.length; i++) {
    if (fenced(i) || !lines[i].trimStart().startsWith("{")) continue;
    let end = i;
    for (let j = i; j < lines.length && !fenced(j); j++) if (lines[j].trimEnd().endsWith("}")) end = j;
    if (lines[end].trimEnd().endsWith("}")) candidates.push({ at: i, body: lines.slice(i, end + 1).join("\n") });
    while (i + 1 < lines.length && !fenced(i + 1)) i++;
  }
  const last = candidates.sort((a, b) => a.at - b.at).at(-1);
  if (!last) return null;
  const v = JSON.parse(last.body);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new SyntaxError("the result is not a JSON object");
  return v;
}

export function ParseJsonResult(text) {
  const v = JsonCandidate(text);
  if (v === null) throw new SyntaxError("no JSON object in the result");
  return v;
}

// A review's main-thread messages, the CLI's result last. The result need not be the last of them: when reviewers the
// skill ran in the background finish after it answered, the model replies to their notices, and that reply is what the
// CLI returns (s53 evaluation, 2026-10-29: three code reviews read as unusable, each with its receipt a few messages
// earlier).
function ReviewTexts_(r) {
  const texts = [...(r.texts ?? [])];
  const final = String(r.result?.result ?? "");
  if (final.trim() && texts.at(-1)?.trim() !== final.trim()) texts.push(final);
  return texts.length ? texts : [final];
}

// A code review's result: the last message that holds a JSON candidate; prose after it is passed over, an object that
// does not parse is not (no result) — never an earlier one.
function CodeReviewResult_(texts) {
  for (let i = texts.length - 1; i >= 0; i--) {
    const v = JsonCandidate(texts[i]);
    if (v !== null) return v;
  }
  throw new SyntaxError("no JSON object in the review's messages");
}

// Whether a code review's JSON is this review's result (null) or why not: a complete status and findings, and the
// scope the skill reports — the base it was given and the commit it reviewed. A quoted template or another review's
// result fails here (an independent review, 2026-10-29).
export function ReviewReceipt(json, { base, head }) {
  if (json.status !== "complete") return `its status is ${JSON.stringify(json.status ?? null)}, not "complete"`;
  if (!Array.isArray(json.findings)) return "it has no findings list";
  const Same = (given, full) => typeof given === "string" && given.length >= 7 && String(full).toLowerCase().startsWith(given.toLowerCase());
  if (!Same(json.scope?.base, base)) return `its scope.base ${JSON.stringify(json.scope?.base ?? null)} is not the base it was given`;
  if (!Same(json.scope?.head_sha, head)) return `its scope.head_sha ${JSON.stringify(json.scope?.head_sha ?? null)} is not the commit it reviewed`;
  return null;
}

function ReadIf_(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

// The gate's own summary of the stage's ledger: what a fix step works from, and what a later step must not re-raise.
function LedgerSummary_(paths, gate_stage) {
  if (!gate_stage || !existsSync(paths.ledger)) return null;
  try {
    return RunContext({ ledger: paths.ledger, stage: gate_stage, as: "md" }, { read: (p) => readFileSync(p, "utf8") });
  } catch {
    return null;
  }
}

// What went wrong with the previous attempt of the same step, or with the checks a new implementation attempt follows.
function LastFailure_(events, a, state) {
  const out = [];
  if (a.rerun_of) {
    const prev = events.filter((e) => e.type === "step_finished" && e.step === a.step && e.attempt === a.attempt - 1).at(-1);
    if (prev) out.push(`上一次尝试的结局: ${prev.outcome.class}${prev.outcome.reason ? `（${prev.outcome.reason}）` : ""}`);
  }
  if (CODE_KINDS.has(a.kind)) {
    const checks = events.filter((e) => e.type === "checks_recorded").at(-1);
    if (checks && !checks.passed && Array.isArray(checks.failures)) out.push(`上次检查没有通过:\n${checks.failures.map((f) => `- ${f}`).join("\n")}`);
  }
  if (a.kind === "doc_fix" && state.fix_reason === "precheck") {
    const pre = events.filter((e) => e.type === "precheck_recorded").at(-1);
    if (pre?.problems?.length) out.push(`预检发现的问题:\n${pre.problems.map((p) => `- ${p}`).join("\n")}`);
  }
  if (a.kind === "code_fix" && state.acceptance) {
    const failed = state.acceptance.results.filter((r) => r.status === "not_met");
    if (failed.length) out.push(`没有通过的验收标准:\n${failed.map((r) => `- ${r.ac}${r.evidence ? `: ${String(r.evidence).slice(0, 500)}` : ""}`).join("\n")}`);
  }
  return out.length ? out.join("\n\n") : null;
}

// `cli_prefix`: arguments before sessionDae's own (a script interpreter's, in tests).
export function CreateStepExecutor({ registry = null, cli_path, cli_prefix = [], provider_env = () => ({}), plugin_dirs = () => [], base_env = process.env, run = RunStepProcess, now_ms = () => Date.now(), free_port = FreePort }) {
  return async function RunStep(a, { on_process } = {}) {
    const { paths, state, call, signal = null } = a;
    const task = ReadTask(paths);
    const limits = StepLimits(TaskProfile(task));
    const events = ReadEvents(paths.events);
    const step = { n: a.step, kind: a.kind, attempt: a.attempt };
    const dir = StepDir(paths, step);
    mkdirSync(dir, { recursive: true });
    const scratch = PrepareScratchHome(paths.home);
    // Every attempt starts from an empty out/: what is there afterwards is this attempt's.
    rmSync(scratch.out, { recursive: true, force: true });
    mkdirSync(scratch.out, { recursive: true });
    const stage = state.stage;
    const doc = DOC_OF_STAGE[stage] ?? null;
    const doc_out = doc ? join(scratch.out, `${doc}.md`) : null;
    const contract_text = ReadIf_(paths.contract);
    let cwd = paths.clone;
    let worktree = null;
    let prompt;
    let system_file = null;
    try {
      if (a.kind === "doc_review" || a.kind === "doc_fix") {
        const draft = CurrentDraftFile(paths, events, stage);
        if (!draft) throw new Error(`${a.kind}: there is no ${doc} draft to work on`);
        copyFileSync(draft, doc_out);
        if (a.kind === "doc_review") copyFileSync(draft, join(dir, STEP_FILES.reviewed));
      }
      if (REVIEW_KINDS.has(a.kind)) {
        worktree = join(paths.workspace, "review", `${a.step}-${a.attempt}`);
        rmSync(worktree, { recursive: true, force: true });
        await MakeReviewWorktree(paths, worktree, LastCommit(events, state.base_sha));
        cwd = worktree;
        if (a.kind === "doc_review") {
          prompt = `${DOC_REVIEW_SKILL} mode:non-interactive ${doc_out}`;
        } else {
          const plan_file = existsSync(paths.plan) ? join(scratch.home, "plan.md") : null;
          if (plan_file) copyFileSync(paths.plan, plan_file);
          prompt = `${CODE_REVIEW_SKILL} mode:agent base:${state.base_sha}${plan_file ? ` plan:${plan_file}` : ""}`;
        }
      } else {
        const materials = [];
        if (a.kind === "implement" && existsSync(paths.plan)) {
          const unit = ParsePlan(readFileSync(paths.plan, "utf8")).units.find((u) => u.id === a.unit);
          // The block's title names the unit; its body is the unit's section without the heading line.
          if (unit) materials.push({ title: `计划单元 ${unit.id} ${unit.title}`.trim(), body: unit.text.split("\n").slice(1).join("\n") });
        }
        prompt = StepPrompt({
          kind: a.kind,
          requirement: task.requirement,
          materials,
          ledger: a.kind === "doc_fix" || a.kind === "code_fix" ? LedgerSummary_(paths, GATE_STAGE[stage]) : null,
          progress: Progress(events),
          last_failure: LastFailure_(events, a, state),
          out: scratch.out,
          doc,
          unit: a.unit ?? null,
          fix_reason: state.fix_reason,
        });
        system_file = join(scratch.home, `system-${a.kind}.md`);
        writeFileSync(system_file, SystemPrompt({ kind: a.kind, contract_text: stage === "contract" ? null : contract_text }));
        copyFileSync(system_file, join(dir, STEP_FILES.system));
      }
      writeFileSync(join(dir, STEP_FILES.prompt), prompt);

      // A review runs its reviewers in the foreground: one it starts in the background can finish after the review has
      // answered, and the model's reply to its notice becomes the CLI's result (s53 evaluation, 2026-10-29). They still
      // run side by side — the Agent calls of one message run concurrently.
      const env = {
        ...BuildStepEnv({ home: paths.home, provider_env: provider_env(), model: task.model ?? null, effort: task.effort ?? null, base_env, task_id: paths.task_id, call }),
        LONG_TASK_PORT: String(await free_port()),
        ...(REVIEW_KINDS.has(a.kind) ? { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } : {}),
      };
      const args = BuildStepArgs({
        plugin_dirs: plugin_dirs(),
        settings: scratch.settings,
        add_dirs: [cwd],
        contract_file: system_file,
        max_turns: limits.max_turns,
        max_budget_usd: limits.max_budget_usd,
        model: task.model ?? null,
      });
      const untrack = [];
      let r;
      try {
        r = await run({
          command: cli_path,
          args_prefix: cli_prefix,
          args,
          env,
          cwd,
          prompt,
          wall_ms: limits.wall_ms,
          stream_file: join(dir, STEP_FILES.stream),
          signal,
          on_process: (p) => {
            if (registry) untrack.push(registry.Track({ task_id: paths.task_id, proc: p, call }));
            on_process?.(p);
          },
        });
      } finally {
        for (const u of untrack) u();
      }
      // Cut short: the driver records nothing for this attempt, and recovery must find no result.
      if (r.aborted || signal?.aborted) return { class: "temporary", reason: "cut short" };

      const judged = await Judge_(a, { r, dir, scratch, doc, doc_out, paths, events, state });
      const outcome = ClassifyStepOutcome({ ...r, usable: judged.usable, infeasible: judged.infeasible ?? null, now_ms: now_ms() });
      if (outcome.class === "output" && judged.reason) outcome.reason = judged.reason;
      // `models`: every model the step's process called — its subagents and helper calls included (the result's
      // modelUsage) — so a run can be checked against the models it was allowed.
      const models = r.result?.modelUsage && typeof r.result.modelUsage === "object" ? Object.keys(r.result.modelUsage) : null;
      const result = { outcome, ...(typeof r.cost_usd === "number" ? { cost_usd: r.cost_usd } : {}), ...(r.result?.usage ? { usage: r.result.usage } : {}), ...(models ? { models } : {}) };
      writeFileSync(join(dir, STEP_FILES.result), JSON.stringify(result));
      return { ...outcome, ...(typeof r.cost_usd === "number" ? { cost_usd: r.cost_usd } : {}) };
    } finally {
      if (worktree) await RemoveReviewWorktree(paths, worktree).catch(() => {});
    }
  };
}

// What the step left, by kind: { usable, reason?, infeasible? }.
async function Judge_(a, { r, dir, scratch, doc, doc_out, paths, events, state }) {
  const text = String(r.result?.result ?? "");
  const status = REVIEW_KINDS.has(a.kind) ? null : FinalStatus(text);
  const infeasible = status?.status === "infeasible" ? String(status.evidence ?? "").trim() || "the step reports the requirement cannot be met" : null;
  switch (a.kind) {
    case "contract_write":
    case "plan_write":
    case "doc_fix": {
      const body = ReadIf_(doc_out);
      if (!body || !body.trim()) return { usable: false, infeasible, reason: `the step left no ${doc} in out/` };
      if (a.kind === "contract_write" && ParseContract(body).acs.length === 0) return { usable: false, infeasible, reason: "the contract has no acceptance criteria" };
      if (a.kind === "plan_write" && ParsePlan(body).units.length === 0) return { usable: false, infeasible, reason: "the plan has no units" };
      if (a.kind === "doc_fix" && state.fix_reason === "gate") {
        const fix = FixResult_(join(scratch.out, "fix.json"));
        if (!fix.ok) return { usable: false, infeasible, reason: fix.reason };
        writeFileSync(join(dir, STEP_FILES.fix), JSON.stringify(fix.json));
      }
      writeFileSync(join(dir, STEP_FILES.doc), body);
      return { usable: true, infeasible };
    }
    case "doc_review": {
      let json;
      try {
        json = ConvertDocReviewMessages(ReviewTexts_(r));
      } catch (e) {
        if (!(e instanceof DocError)) throw e;
        // A result the converter cannot read is still the review's result: the gate gets it as unreadable — no
        // findings list — and retries the review once before escalating (convergence spec §4.5, rule 2b). It never
        // reads as a clean review, and it is not an infrastructure failure either.
        json = { unreadable: `ce-doc-review's result could not be read: ${e.message}${Said_(text)}`.slice(0, 500) };
      }
      writeFileSync(join(dir, STEP_FILES.review), JSON.stringify(json));
      // The skill applies its mechanical fixes to the copy it was handed: that version is the draft a fix works on from
      // here (the draft that freezes is the one the gate judged, long-task-artifacts.mjs JudgedDraftFile).
      const after = json.unreadable ? null : ReadIf_(doc_out);
      if (after && after !== readFileSync(join(dir, STEP_FILES.reviewed), "utf8")) writeFileSync(join(dir, STEP_FILES.doc), after);
      return { usable: true };
    }
    case "code_review": {
      let json;
      try {
        json = CodeReviewResult_(ReviewTexts_(r));
      } catch {
        return { usable: false, reason: `the code review left no JSON result${Said_(text)}` };
      }
      if (!json || typeof json !== "object" || json.status === "failed") {
        return { usable: false, reason: `the code review did not complete${json?.reason ? `: ${String(json.reason).slice(0, 200)}` : ""}` };
      }
      const not_ours = ReviewReceipt(json, { base: state.base_sha, head: LastCommit(events, state.base_sha) });
      if (not_ours) return { usable: false, reason: `the code review's result is not this review's: ${not_ours}`.slice(0, 300) };
      writeFileSync(join(dir, STEP_FILES.review), JSON.stringify(json));
      return { usable: true };
    }
    case "implement":
    case "code_fix": {
      const recorded = LastCommit(events, state.base_sha);
      const head = await SettleHead(paths, paths.task_id, recorded, { label: `step-${a.step}-${a.attempt}`, patch_file: join(dir, "moved.patch") });
      if (head.state === "moved") {
        const kept = [head.ref, head.patch].filter(Boolean).join(" and ") || "nothing to keep";
        return { usable: false, infeasible, reason: `the step moved HEAD off lt/${paths.task_id}; its work is kept as ${kept}` };
      }
      if (a.kind === "code_fix") {
        const fix = FixResult_(join(scratch.out, "fix.json"));
        if (!fix.ok) return { usable: false, infeasible, reason: fix.reason };
        writeFileSync(join(dir, STEP_FILES.fix), JSON.stringify(fix.json));
      }
      return { usable: true, infeasible };
    }
    default:
      return { usable: false, reason: `no judge for step kind ${a.kind}` };
  }
}

// The head of what a review answered, for the reason it is unusable: the CLI's own words say most (an unknown skill).
function Said_(text) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t ? ` — it said: ${JSON.stringify(t.length > 200 ? `${t.slice(0, 200)}…` : t)}` : "";
}

function FixResult_(file) {
  const text = ReadIf_(file);
  if (!text) return { ok: false, reason: "the fix step left no out/fix.json" };
  try {
    const json = JSON.parse(text);
    ImportFixResult(json);
    return { ok: true, json };
  } catch (e) {
    return { ok: false, reason: `out/fix.json is not a valid fix result: ${e instanceof ImportError || e instanceof SyntaxError ? e.message : String(e)}` };
  }
}
