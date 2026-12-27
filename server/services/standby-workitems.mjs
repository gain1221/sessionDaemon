// web/server/services/standby-workitems.mjs — the personal assistant's work items at work (M2 design §5).
//
// A work item the owner approved runs in its own isolated workspace and interactive session:
//   - Prepare (intent wi_prepare, §5.1): the repo's mirror at the verified baseline → an independent clone on a
//     fresh sa/* branch, push disabled, the repo's commit identity in the clone's own config;
//   - Spawn (intent wi_spawn, §5.2): an ordinary session owned by the assistant (dispatch registry, standby owner),
//     isolated (session-isolation.mjs), its permissions decided by rules unattended (don't-ask mode, M2 spec §14 —
//     no prompt ever waits for the owner), its first message the brief + the report format;
//   - Input (intent wi_input, §5.6): the coordinator's answer to a QUESTION the session asks (never a permission
//     prompt — those are the owner's), or a follow-up message;
//   - Observe (§5.4/§5.5): what the session's row, its open dialog and its last reply say, judged ONCE per CLI round
//     (work_item_observed.round) — the registry's events only hint that it is time to look; the sweep looks on every
//     tick as well, so a lost event never strands a work item (断线重连铁律: the live event stream is not the truth).
//
// The judging (ObserveWorkItem) is a pure function of its inputs; the service around it reads the world and commits
// under the request lock.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { readdir, stat as stat_fsp } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { ReadBlob, WriteBlob, WriteFileAtomic_ } from "./standby-blobs.mjs";
import { CreateClone } from "./long-task-workspace.mjs";
import { IsolationExecForNode, PrewarmWslReadiness } from "./session-isolation.mjs";
import { LiveAgentConfig } from "./standby-paths.mjs";
import { WORK_ITEM_WAIT_KINDS } from "./standby-events.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";
import { EGRESS_GIT_FLAGS } from "./standby-egress-auth.mjs";
import { RunToExitAsync } from "./win32-procs.mjs";

// ---- names and texts -------------------------------------------------------------------------------------------------

/** The directories of one work item, under the agent's own dir: the clone the session works in, and its HOME. */
export function WorkItemPaths(paths, work_item_id) {
  const root = join(paths.dir, "work", work_item_id);
  return { root, workspace: root, clone: join(root, "repo"), home: join(root, "home") };
}

/** sa/<request date-tail>-<seq>-<slug>: unique per work item, readable, a valid ref (ASCII slug, "item" when the
 *  title has none). */
export function WorkItemBranch(wi) {
  const tail = String(wi.request_id ?? "").replace(/^rq-/, "");
  const source = `${wi.mr_title ?? ""} ${wi.title ?? ""}`;
  const words = source.toLowerCase().replace(/^[a-z]+(\([^)]*\))?:\s*/, "").match(/[a-z0-9]+/g) ?? [];
  let slug = "";
  for (const w of words) {
    const next = slug === "" ? w : `${slug}-${w}`;
    if (next.length > 32) break;
    slug = next;
  }
  return `sa/${tail}-${wi.seq}-${slug || "item"}`;
}

// The names the session's OS sandbox mounts placeholders at inside the clone while a command runs (seen on s53,
// 2026-12-11: .bashrc, .gitconfig, .mcp.json, .vscode … appear as untracked empty files). Excluded in the clone's own
// .git/info/exclude so a `git add -A` never carries them into a commit (a tracked file of these names is unaffected).
export const SANDBOX_PLACEHOLDERS = Object.freeze([
  ".bash_profile", ".bashrc", ".profile", ".zprofile", ".zshrc", ".gitconfig", ".gitmodules", ".ripgreprc",
  ".mcp.json", ".idea", ".vscode", ".claude",
]);
const EXCLUDE_MARK = "# sessionDae work-item sandbox placeholders";

/** Append the placeholder names to the clone's .git/info/exclude (once; idempotent). */
export function ExcludeSandboxPlaceholders(clone) {
  const info = join(clone, ".git", "info");
  const file = join(info, "exclude");
  const cur = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (cur.includes(EXCLUDE_MARK)) return false;
  mkdirSync(info, { recursive: true });
  const nl = String.fromCharCode(10);
  const lead = cur === "" || cur.endsWith(nl) ? "" : nl;
  appendFileSync(file, lead + [EXCLUDE_MARK, ...SANDBOX_PLACEHOLDERS.map((n) => `/${n}`)].join(nl) + nl);
  return true;
}

/** The names as the session's prompt lists them. */
const PLACEHOLDER_NAMES = SANDBOX_PLACEHOLDERS.join("、");

/**
 * What the task put under a placeholder name and its commits left out (review 810 #13). The exclusion above is
 * by NAME: a file the task itself adds there (.claude/skills/x.md, .vscode/launch.json …) is ignored like a
 * mount's placeholder, and the session's usual `git add -A` skips it without a word — the item reports done and
 * the delivered MR lacks the file. Asks git what is ignored under those names in `clone`, and keeps what is NOT
 * an empty file or an empty directory (a mount's placeholder is empty; anything with content is the task's).
 * → the repo-relative paths (at most 20); [] when there are none, or when git did not answer (nothing is claimed).
 *
 * Off the event loop (review 810, round 2): the `git status --ignored` scan and the placeholder walk are
 * async now — a delivery used to hold the live server's event loop for the whole scan (10 s bound, seconds on a
 * large clone on Windows/WSL), freezing every session's PTY output and every other request with it. The default
 * `run` is win32-procs' RunToExitAsync (its own process, the same 10 s bound); the answer's shape is the same
 * either way ({status/error/stdout} of the old sync form or {code/stdout} of RunToExitAsync). Awaits its caller.
 *
 * The default `run` carries the egress's own git discipline (review 810, round 3 #1, security): the -c backstop
 * of EGRESS_GIT_FLAGS (no hooks, no fsmonitor, no ext:: transport) and a MINIMAL environment — never the
 * server's whole. The session this scan reads the clone of can write the clone's .git/config (the threat model
 * the file's own baseline block names); a bare git in there would run what that config names AS THE SERVER
 * USER, past every sandbox and next to every secret that user can read. The scan answers anyway on any failure
 * (its contract above: nothing is claimed) — the backstop is what keeps the scan's own git from being the hole.
 */
const SCAN_ENV_KEYS = new Set(["path", "systemroot", "windir", "comspec", "pathext", "temp", "tmp", "tmpdir", "lang", "lc_all", "home", "userprofile"]);
const ScanGitEnv_ = () => {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (SCAN_ENV_KEYS.has(k.toLowerCase()) && typeof v === "string") env[k] = v;
  return env;
};
export async function ExcludedTaskContent(clone, {
  run = (args) => RunToExitAsync("git", ["-C", clone, ...EGRESS_GIT_FLAGS, ...args], { timeout_ms: 10_000, stdout: true, env: ScanGitEnv_() }),
  stat = (p) => stat_fsp(p),
} = {}) {
  if (typeof clone !== "string" || clone === "") return [];
  let r;
  try {
    r = await run(["status", "--porcelain", "--ignored", "--", ...SANDBOX_PLACEHOLDERS]);
  } catch {
    return [];
  }
  if (r == null || r.error != null || !(r.status === 0 || r.code === 0)) return [];
  const has_content = async (abs, depth = 0) => {
    let st;
    try {
      st = await stat(abs);
    } catch {
      return false;
    }
    if (!st.isDirectory()) return st.size > 0;
    if (depth >= 8) return false;
    let names = [];
    try {
      names = await readdir(abs);
    } catch {
      return false;
    }
    for (const n of names) {
      if (await has_content(join(abs, n), depth + 1)) return true;
    }
    return false;
  };
  const out = [];
  for (const line of String(r.stdout ?? "").split(/\r?\n/)) {
    if (!line.startsWith("!! ")) continue;
    const rel = line.slice(3).trim().replace(/^"|"$/g, "").replace(/\/+$/, "");
    if (rel !== "" && await has_content(join(clone, rel)) && !out.includes(rel)) out.push(rel);
  }
  return out.slice(0, 20);
}

// ---- the clone's git-configuration baseline (review 810 #2, round 2, security) ---------------------------------------
//
// A work item's session can write inside its clone — including the clone's .git/config and its root
// .gitattributes. A git the config drives runs whatever the config names (url.<…>.insteadOf rewriting a local
// path into an ssh:// target, core.sshCommand, a filter driver's command) AS THE SERVER USER, past every sandbox
// and next to every secret that user can read — so the egress's SyncBranch, which runs git INSIDE the clone,
// refuses to when the config is not the one the prepare wrote (fail closed; the baseline lives beside the clone,
// out of the session's sandbox, written atomically at prepare time). The hashes, not the bytes, are kept: the
// comparison is exact and the baseline never grows.

/** The clone's git-config fingerprint: the sha256 of its .git/config and of its root .gitattributes (the hash of
 *  "" for one that is absent). Pure file reads; a config that cannot be read hashes as absent, never throws. */
export function GitConfigFingerprint(clone) {
  const hash_of = (p) => { try { return createHash("sha256").update(readFileSync(p)).digest("hex"); } catch { return createHash("sha256").update("").digest("hex"); } };
  return { config: hash_of(join(clone, ".git", "config")), attributes: hash_of(join(clone, ".gitattributes")) };
}

/** The baseline file of a clone: beside it (the work item's own root, not inside the clone — the session's
 *  sandbox never writes there). */
export const GitBaselinePath = (clone) => join(dirname(clone), "git-baseline.json");

/** Cut the baseline at prepare time. Atomic (a crash never leaves half of one); never throws. */
export function WriteGitBaseline(clone) {
  try {
    WriteFileAtomic_(GitBaselinePath(clone), `${JSON.stringify(GitConfigFingerprint(clone), null, 2)}\n`, 0o600);
    return true;
  } catch {
    return false;
  }
}

/** The recorded baseline of a clone, or null (never prepared, unreadable — the caller fails closed). */
export function ReadGitBaseline(clone) {
  try {
    const v = JSON.parse(readFileSync(GitBaselinePath(clone), "utf8"));
    return typeof v?.config === "string" && typeof v?.attributes === "string" ? v : null;
  } catch {
    return null;
  }
}

export const REPORT_FENCE = "work-item-report";

/** The session's first message: the brief, where it works, what it must not do, and how to hand back. */
export function BuildWorkItemPrompt({ wi, brief, request_title, branch, base_sha }) {
  return [
    `你在为需求「${request_title}」做一个工作项：${wi.title}`,
    "",
    `仓库：${wi.repo}。当前目录是它的独立克隆，分支 ${branch}（基于 ${String(base_sha).slice(0, 12)}）。`,
    "- 只在这个分支上本地提交（git commit）；不要推送，也不要建 issue 或 MR —— 完成后由助手统一交付。",
    `- 克隆里这些名字默认被 git 忽略（${PLACEHOLDER_NAMES}）：git add -A 不会带上它们。任务确实要在其中新增或修改文件时，用 git add -f <路径> 把它们加进提交，并在 summary 里写明。`,
    "- 权限按规则自动处理，不会有人确认：克隆内改文件、跑测试、本地 git 提交直接放行；联网、推送、改 git 配置、碰克隆外的文件等会被直接拒绝。被拒绝的操作不要反复重试，换个办法；确实绕不过去就用 blocked 报告说明。",
    "- 提问工具在这里用不了。有问题要问就以 blocked 报告结束这一轮：问题写进 summary，只有主人能定的写进 needs_owner，助手会回复你。",
    ...(wi.mr_title ? [`- 计划里的 MR 标题：${wi.mr_title}`] : []),
    "",
    "任务说明：",
    brief,
    "",
    `完成后（或者卡住、需要人决定时），在最后一条回复的末尾附一个代码块，语言标记写 ${REPORT_FENCE}，内容是 JSON：`,
    "```" + REPORT_FENCE,
    '{"status": "done", "summary": "做了什么、怎么验证的", "needs_owner": []}',
    "```",
    "status 填 done（完成）或 blocked（卡住，需要助手或主人决定）；needs_owner 列出需要主人决定的事，没有就写空数组。",
    "summary 只写改了什么、怎么验证的，不要写提交号或「未推送 / 未建 MR」这类交付状态——summary 会原样出现在 MR 里，那时已经推送了。",
  ].join("\n");
}

/**
 * M4 (design §3.2): the message a delivered item's session gets for a follow-up — the same branch, the same MR, the
 * same rules, and the same report at the end. `sync.moved` = the branch took commits from GitLab first.
 */
export function FollowUpPrompt(wi, message, sync = null) {
  const mr = wi?.deliverable?.mr_iid != null ? `Draft MR !${wi.deliverable.mr_iid}` : "已开的 Draft MR";
  return [
    `后续修改：这个工作项已经交付为 ${mr}（分支 ${wi?.branch ?? "?"}），现在需要在同一个分支上接着改。`,
    ...(sync?.moved ? [`- 分支在 GitLab 上有别人新加的提交，已经同步到本地（当前是 ${String(sync.head ?? "").slice(0, 12)}），在它基础上改。`] : []),
    "- 照常只在这个分支上本地提交，不要推送；改完由助手再次交付到同一个 MR。",
    "",
    "要改的内容：",
    String(message ?? ""),
    "",
    `改完后，照常在最后一条回复的末尾附 ${REPORT_FENCE} 代码块（status 为 done 或 blocked，summary 写这次改了什么、怎么验证的，不写提交号或推送状态——它会原样出现在 MR 的评论里）。`,
  ].join("\n");
}

const REPORT_RE = new RegExp("```" + REPORT_FENCE + "[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n```", "g");

/**
 * The LAST work-item-report block of a reply: {ok: true, report: {status, summary, needs_owner}} | {ok: false,
 * reason} (a block that does not parse — the coordinator is told, never a silent finish) | null (no block at all).
 */
export function ParseWorkItemReport(text) {
  if (typeof text !== "string" || text === "") return null;
  const blocks = [...text.matchAll(REPORT_RE)];
  if (blocks.length === 0) return null;
  let v;
  try {
    v = JSON.parse(blocks[blocks.length - 1][1]);
  } catch (e) {
    return { ok: false, reason: `the report block is not JSON: ${String(e?.message ?? e).slice(0, 120)}` };
  }
  if (v == null || typeof v !== "object" || Array.isArray(v)) return { ok: false, reason: "the report block is not a JSON object" };
  const status = v.status ?? "done";
  if (status !== "done" && status !== "blocked") return { ok: false, reason: `the report's status must be done or blocked, not ${JSON.stringify(status).slice(0, 40)}` };
  if (typeof v.summary !== "string" || v.summary.trim() === "") return { ok: false, reason: "the report has no summary" };
  const needs = Array.isArray(v.needs_owner) ? v.needs_owner.filter((x) => typeof x === "string" && x.trim() !== "").map((x) => x.slice(0, 500)).slice(0, 20) : [];
  return { ok: true, report: { status, summary: v.summary.slice(0, 8000), needs_owner: needs } };
}

// The dialogs the coordinator may answer (design §5.6, decision 4): the session's own QUESTION to the user
// (AskUserQuestion — the "prompt" dialog). Every other kind — tool/sandbox permission, an MCP form, the CLI's own
// notices — is the owner's. Since M2 spec §14 (don't-ask mode) the CLI refuses AskUserQuestion itself and refuses
// instead of prompting, so neither normally opens: a question comes back as a blocked report, answered with a
// follow-up. These paths stay for a session whose mode the owner switched by hand in the terminal.
export const COORDINATOR_ANSWERABLE_DIALOGS = Object.freeze(new Set(["prompt"]));

// ---- what the owner should see (pure, M2.4 — design §7) -------------------------------------------------------------

export const WORK_ITEM_STUCK_MS = 30 * 60 * 1000;

/**
 * One work item's claim on the owner's attention, or null — derived at read time from the folded item and the
 * session's live facts, so a reconnect re-derives it (断线重连铁律). "Stuck" needs a LIVE session (a last output
 * time) and the wall clock: a session that is not running claims nothing.
 */
export function WorkItemAttention(wi, { now_ms, last_output_ms = null, stuck_ms = WORK_ITEM_STUCK_MS }) {
  if (wi == null) return null;
  const waited_ms = now_ms - Date.parse(wi.state_at ?? "");
  const wait = WaitOf_(wi);
  if (wi.state === "waiting_input") {
    if (wait?.kind === "dialog" && !COORDINATOR_ANSWERABLE_DIALOGS.has(wait.dialog_kind)) return { kind: "wi_permission", detail: "会话在等你确认（权限）——打开会话处理" };
    if (wait?.kind === "blocked") return { kind: "wi_blocked", detail: "会话卡住了，需要决定" };
    // A question the coordinator may answer, still open after the stuck threshold: the owner sees it too (review
    // fix — a missed or unanswered wake must never leave the session waiting unseen).
    if (wait?.kind === "dialog" && Number.isFinite(waited_ms) && waited_ms >= stuck_ms) return { kind: "wi_question", detail: `会话提问已等待 ${Math.floor(waited_ms / 60_000)} 分钟——打开会话回答` };
    // Stopped without a report and nobody followed it up (M2.5 finding): the owner sees it after the threshold.
    if ((wait?.kind === "no_report" || wait?.kind === "idle" || wait?.kind === "not_started") && Number.isFinite(waited_ms) && waited_ms >= stuck_ms) {
      return { kind: "wi_idle", detail: `会话已停下 ${Math.floor(waited_ms / 60_000)} 分钟，没有交回结果` };
    }
    return null;
  }
  if (wi.state === "finished" && Number.isFinite(waited_ms) && waited_ms >= stuck_ms) {
    return { kind: "wi_undelivered", detail: `已完成 ${Math.floor(waited_ms / 60_000)} 分钟，还没有交付` };
  }
  if (wi.state === "running" && typeof last_output_ms === "number" && now_ms - last_output_ms >= stuck_ms) {
    return { kind: "wi_stuck", detail: `会话已 ${Math.floor((now_ms - last_output_ms) / 60_000)} 分钟没有新输出` };
  }
  if (wi.state === "failed") return { kind: "wi_failed", detail: `失败：${String(wi.reason ?? "").slice(0, 200)}` };
  return null;
}

// ---- the observation (pure) ------------------------------------------------------------------------------------------

/**
 * Whether a session row reads LIVE: the session exists and is neither stopped nor suspended. ONE rule for
 * every reader (the pure judgment, the sweep's not-live clock, the owner's attention claim) — three copies
 * once disagreed, and the one that left "suspended" out kept claiming a suspended session was stuck.
 */
export const SessionRowIsLive = (row) => row != null && row.status !== "stopped" && row.status !== "suspended";


// running / waiting_input: the session works or waits; failed: only a session that ENDED may come back (the owner
// resumed it) — a failure the owner gave up on, or a prepare that failed, stays failed; dropped: the request ended
// with the session already running — nothing is judged any more, only its spend is still counted (review fix).
export const OBSERVED_STATES = Object.freeze(new Set(["running", "waiting_input", "failed", "dropped"]));
export const SESSION_ENDED_PREFIX = "the session ";
// A session row that reads stopped or suspended counts as ended only after this long (wall clock): after a server
// restart every row reads stopped until the auto-respawn brings it back (review fix — never a false "failed").
export const SESSION_ENDED_GRACE_MS = 3 * 60 * 1000;
// How long a "running" item whose session reads idle (its last round already judged) is given before it is healed
// to "waits for input" (wall clock since the item's state_at — review fix 2026-12-09): a follow-up moves the item
// to running when the text is QUEUED, before the CLI's running frame — healing at once woke the coordinator about
// its own follow-up and invited a duplicate message.
export const IDLE_HEAL_GRACE_MS = 2 * 60 * 1000;
// A "running" item whose session never had a round (its first message never reached the CLI: a long paste's Enter
// swallowed on Windows — M8 trial 2026-12-11 —, a restart between the injection and the CLI taking it, the
// injection's ready timeout) was "running" forever: the idle heal needs a judged round. It gets, each after this long
// in the previous step (wall clock since state_at — every step is a state event): Enter re-sent (the text may still
// sit in the input row; an Enter on an empty row is a no-op), then the whole task message re-sent, then "waits for
// input" with a wake — a bounded ladder, never a loop.
export const NOT_STARTED_GRACE_MS = 3 * 60 * 1000;
export const NOT_STARTED_NUDGED = "the session has not started on its task — Enter re-sent";
export const NOT_STARTED_RESENT = "the session had not started on its task — its task message was re-sent";
export const NOT_STARTED_WAIT = "the session never started on its task";

/**
 * What one look at a work item's session concludes. Inputs: the folded work item, the session row (null when it
 * is gone), the open dialog ({request_id, kind} | null), the session's last reply text (read only when needed —
 * pass a function), and how long the row has read not-live (null = it reads live). Returns {to, reason, observed:
 * {round, outcome} | null, report | null, wake: note | null}, or null when nothing changed. Idempotent by
 * construction: a round already judged (round ≤ wi.last_round) is never judged again, a transition to the state
 * the item is already in is never repeated.
 */
/**
 * WHY an item waits or failed — {kind, dialog_kind?, dialog_request_id?, step?} | null (WORK_ITEM_WAIT_KINDS) —
 * from the item's `wait` field (every work_item_state event since review 810 #14/#15 carries it). For an item
 * recorded before that field existed, the same answer is derived here, once, from the reason texts of that time:
 * the ONE place that still reads those strings, so rewording a reason can no longer move a state transition.
 */
export function WaitOf_(wi) {
  if (wi == null) return null;
  if (wi.wait != null) return WORK_ITEM_WAIT_KINDS.has(wi.wait.kind) ? wi.wait : null;
  const reason = String(wi.reason ?? "");
  if (wi.state === "failed") {
    if (reason.startsWith(SESSION_ENDED_PREFIX)) return { kind: "session_ended" };
    if (reason.startsWith("delivery given up")) return { kind: "delivery_given_up" };
    return null;
  }
  const m = /^dialog (\S+) (\S+)/.exec(reason);
  if (wi.state === "waiting_input" || wi.state === "running") {
    if (m != null) return { kind: "dialog", dialog_kind: m[1], dialog_request_id: m[2] };
    if (reason.startsWith("the session is blocked")) return { kind: "blocked" };
    if (reason === NO_REPORT_WAIT) return { kind: "no_report" };
    if (reason === IDLE_WAIT) return { kind: "idle" };
    if (reason === NOT_STARTED_WAIT) return { kind: "not_started", step: "waiting" };
    if (reason === NOT_STARTED_RESENT) return { kind: "not_started", step: "resent" };
    if (reason === NOT_STARTED_NUDGED) return { kind: "not_started", step: "nudged" };
  }
  return null;
}

// Whether the item's wait IS this open dialog (the same one it already waits on — nothing new to record).
const SameDialog_ = (wait, dialog) => wait?.kind === "dialog"
  && String(wait.dialog_request_id) === String(dialog.request_id) && String(wait.dialog_kind ?? "?") === String(dialog.kind ?? "?");

export function ObserveWorkItem({ wi, row, dialog, last_text, not_live_for_ms = null, now_ms = null }) {
  if (wi == null || !OBSERVED_STATES.has(wi.state) || wi.session_id == null) return null;
  const wait = WaitOf_(wi);
  const round = Number(row?.last_running_at) || 0;
  const live = SessionRowIsLive(row);
  const new_round = row != null && row.status === "idle" && round > 0 && round > (wi.last_round ?? 0);

  // Dropped with a session still around: only its spend — no state, no wake.
  if (wi.state === "dropped") {
    return live && new_round ? { to: null, reason: null, observed: { round, outcome: "no_report" }, report: null, wake: null } : null;
  }

  if (!live) {
    if (wi.state === "failed") return null;
    // Gone for good at once; stopped / suspended only after the grace (a restart's respawn).
    if (row != null && (not_live_for_ms == null || not_live_for_ms < SESSION_ENDED_GRACE_MS)) return null;
    const why = row == null
      ? `${SESSION_ENDED_PREFIX}is gone`
      : row.status === "suspended"
        ? `${SESSION_ENDED_PREFIX}is suspended and not running`
        : `${SESSION_ENDED_PREFIX}was stopped${row.exit_code != null ? ` (exit ${row.exit_code})` : ""}`;
    return { to: "failed", reason: why, wait: { kind: "session_ended" }, observed: { round, outcome: "ended" }, report: null, wake: `${why} before handing back a finished report` };
  }

  // A failed item comes back only when it failed because its session ended and the session is live again — said
  // by its wait, never guessed from the words of its reason.
  if (wi.state === "failed") {
    if (wait?.kind !== "session_ended") return null;
    return { to: "running", reason: "the session is live again", wait: null, observed: null, report: null, wake: null };
  }

  if (dialog != null && dialog.request_id != null) {
    const tag = `dialog ${dialog.kind ?? "?"} ${dialog.request_id}`;
    if (wi.state === "waiting_input" && SameDialog_(wait, dialog)) return null;
    const answerable = COORDINATOR_ANSWERABLE_DIALOGS.has(dialog.kind);
    return {
      to: "waiting_input",
      reason: tag,
      wait: { kind: "dialog", dialog_kind: String(dialog.kind ?? "?"), dialog_request_id: String(dialog.request_id) },
      observed: { round, outcome: "dialog" },
      report: null,
      wake: answerable
        ? `the session asks a question (dialog ${dialog.request_id}) — answer it with answer_work_item, or leave it to the owner`
        : `the session waits for the owner's decision (${dialog.kind ?? "dialog"}) — only the owner answers it, in the session`,
    };
  }

  // No dialog and working again: whatever it waited for (a dialog, a decision after a blocked report) is over.
  if (row.status === "running") {
    if (wi.state === "waiting_input") return { to: "running", reason: "working again", wait: null, observed: null, report: null, wake: null };
    return null;
  }

  // Idle after a round not yet judged: read the last reply for the report.
  // Idle, its last round already judged, yet "running": nothing runs — the session waits for input (M2.5 finding:
  // the coordinator read "running" and never followed up; this also heals items a restart left that way).
  // Only after IDLE_HEAL_GRACE_MS in that state (wall clock): right after a follow-up the row still reads idle. The
  // same heal covers a waiting_input item still claiming a dialog that has closed. The heal judges NO reply: with
  // no new round there is no telling whether the last reply answers the latest message (a follow-up the CLI never
  // took, a lost running frame) — an old report must never re-finish an item. It says "idle" and points at the
  // output; a report there is asked for again, and the next round is judged normally.
  if (!new_round) {
    const since = Date.parse(wi.state_at ?? "");
    // Never started (NOT_STARTED_GRACE_MS): no round ever, idle, nothing judged. `redeliver` is the Observe's act
    // after the step is committed ("enter" | "prompt").
    const never_ran = round === 0 && (wi.last_round ?? 0) === 0 && row.status === "idle" && wi.state === "running";
    if (never_ran && now_ms != null && Number.isFinite(since) && now_ms - since >= NOT_STARTED_GRACE_MS) {
      // The ladder's step is the item's wait (not_started: nudged → resent → waiting), not its reason's words.
      if (wait?.kind === "not_started" && wait.step === "resent") return { to: "waiting_input", reason: NOT_STARTED_WAIT, wait: { kind: "not_started", step: "waiting" }, observed: null, report: null, wake: NOT_STARTED_WAKE };
      if (wait?.kind === "not_started" && wait.step === "nudged") return { to: "running", reason: NOT_STARTED_RESENT, wait: { kind: "not_started", step: "resent" }, observed: null, report: null, wake: null, redeliver: "prompt" };
      return { to: "running", reason: NOT_STARTED_NUDGED, wait: { kind: "not_started", step: "nudged" }, observed: null, report: null, wake: null, redeliver: "enter" };
    }
    const settled = now_ms != null && Number.isFinite(since) && now_ms - since >= IDLE_HEAL_GRACE_MS;
    const stale_claim = wi.state === "running" || (wi.state === "waiting_input" && wait?.kind === "dialog");
    if (settled && stale_claim && row.status === "idle" && round > 0 && round <= (wi.last_round ?? 0)) {
      return { to: "waiting_input", reason: IDLE_WAIT, wait: { kind: "idle" }, observed: null, report: null, wake: IDLE_WAKE };
    }
    return null;
  }
  return JudgeReply_(typeof last_text === "function" ? last_text() : last_text, round);
}

// What a session's reply to round `round` says: a report (done → finished, blocked → waiting_input), or "waits
// for input".
function JudgeReply_(text, round) {
  const parsed = ParseWorkItemReport(text);
  if (parsed?.ok === true) {
    const done = parsed.report.status === "done";
    return {
      to: done ? "finished" : "waiting_input",
      reason: done ? "the session handed back its report" : "the session is blocked and asks for a decision",
      wait: done ? null : { kind: "blocked" },
      observed: { round, outcome: "report" },
      report: parsed.report,
      wake: done
        ? `the session finished: ${parsed.report.summary.slice(0, 300)}`
        : `the session is blocked: ${parsed.report.summary.slice(0, 300)}`,
    };
  }
  // A round ended without a report: the session sits idle and WAITS FOR INPUT — said so, never "running" (M2.5
  // finding: an idle item shown as running was never followed up).
  return {
    to: "waiting_input",
    reason: NO_REPORT_WAIT,
    wait: { kind: "no_report" },
    observed: { round, outcome: "no_report" },
    report: null,
    wake: parsed?.ok === false
      ? `the session stopped with an unreadable report (${parsed.reason}) and waits for input — look at its output with work_item_status, then follow it up (answer_work_item with a message) or tell the owner`
      : NO_REPORT_WAKE,
  };
}

export const NO_REPORT_WAIT = "the session stopped without a report and waits for input";
const NO_REPORT_WAKE = "the session stopped without a report and waits for input — look at its output with work_item_status, then follow it up (answer_work_item with a message) or tell the owner";
export const IDLE_WAIT = "the session is idle and waits for input";
const IDLE_WAKE = "the session is idle and waits for input; its last reply was not judged as a new round — read its output with work_item_status: if it holds a finished report, ask the session to repeat the report (answer_work_item), otherwise follow it up or tell the owner";
const NOT_STARTED_WAKE = "the session never started on its task: its first message did not arrive, even after Enter and then the whole task message were re-sent — read its output with work_item_status, then send the task again with answer_work_item or tell the owner";

// ---- the service ----------------------------------------------------------------------------------------------------

/**
 * `registry` is a getter for the dispatch registry (ctx.dispatch_registry); `sessions` reads the session side:
 * {Get(sid) → row|null, Dialog(sid) → {request_id, kind}|null, LastText(sid) → string|null}. All of it is the world
 * the pure judging above is fed from.
 */
export function CreateWorkItemService({
  paths,
  agent_config,
  projection,
  log,
  locks,
  resolve_baseline,
  registry,
  sessions,
  create_clone = CreateClone,
  isolation_exec_for_node = IsolationExecForNode,
  prewarm_isolation = PrewarmWslReadiness,
  now = () => new Date().toISOString(),
  logger = console,
}) {
  const Cfg_ = () => LiveAgentConfig(agent_config);
  const repo_cfg_of = (name) => (Cfg_().repos ?? []).find((r) => r.repo === name) ?? null;

  const not_live_since = new Map(); // work_item_id -> ms the session row first read stopped/suspended/gone

  // The one append-then-apply bridge, shared with every standby writer (review 810 #42 — the identical local
  // copy this file used to carry is the drift the batch module exists to end).
  const Commit_ = (batch, events) => CommitBatch(log, projection, batch, events);

  const preparing = new Map(); // work_item_id -> the in-flight prepare (a timed-out intent's retry awaits it)

  /** The clone at the verified baseline on the item's sa/* branch. Idempotent (a complete clone is kept). */
  function Prepare(wi) {
    const running = preparing.get(wi.work_item_id);
    if (running != null) return running;
    const p = PrepareOnce_(wi).finally(() => preparing.delete(wi.work_item_id));
    preparing.set(wi.work_item_id, p);
    return p;
  }

  async function PrepareOnce_(wi) {
    // The node's WSL readiness, asked for here where a wait costs nothing (an async step before the spawn): the
    // spawn reads the cached answer only and never blocks the server's event loop on a probe (review 810 #18).
    await Prewarm_();
    const repo_cfg = repo_cfg_of(wi.repo);
    if (repo_cfg == null) throw new Error(`repo ${wi.repo} is no longer in the agent's whitelist`);
    const { base_sha } = await resolve_baseline(repo_cfg);
    const wp = WorkItemPaths(paths, wi.work_item_id);
    const branch = WorkItemBranch(wi);
    const id = repo_cfg.identity ?? null;
    const out = await create_clone({ workspace: wp.workspace, clone: wp.clone }, {
      repo: paths.mirror(repo_cfg.repo),
      base_sha,
      task_id: wi.work_item_id,
      branch,
      // core.symlinks=false (review fix, security): a symlink the repo commits is checked out as a plain file — an
      // edit "inside the clone" through a link can never land outside it.
      extra_config: [...(id != null ? [["user.name", id.name], ["user.email", id.email]] : []), ["core.symlinks", "false"]],
    });
    ExcludeSandboxPlaceholders(out.clone);
    // The git-config baseline the egress's branch sync verifies before it runs any git inside this clone
    // (review 810 #2, round 2 — see the baseline block above). A write that fails leaves no baseline: the sync
    // refuses (fail closed), the prepare itself succeeds — the item's session works either way.
    WriteGitBaseline(out.clone);
    return { workdir: out.clone, branch, base_sha: out.base_sha };
  }

  /** The item's first message (its spawn's, and a never-started item's re-send). Throws when the brief is unreadable. */
  function TaskPrompt_(wi) {
    const brief = ReadBlob(paths, wi.brief, { max_bytes: 64 * 1024 });
    if (brief == null) throw new Error("the work item's brief is unreadable");
    const r = projection.Get().requests?.[wi.request_id];
    return BuildWorkItemPrompt({ wi, brief: brief.text, request_title: r?.title ?? wi.request_id, branch: wi.branch, base_sha: wi.base_sha });
  }

  /** The node's WSL readiness, refreshed where a caller can wait (the spawn's plan asks before it spawns — the
   *  answer's TTL may well have passed since the prepare). Never throws: a node without WSL, or not Windows,
   *  answers at once. */
  async function Prewarm_() {
    try {
      await prewarm_isolation();
    } catch { /* the spawn reads the cache and says what it holds; a probe that failed is an answer too */ }
  }

  /** The item's session: the existing one, or a new isolated one with the first message. */
  function Spawn(wi) {
    const reg = registry();
    const exec_once = isolation_exec_for_node();
    const isolation_exec = () => exec_once;
    if (reg == null) throw new Error("the session dispatcher is not available");
    const prompt = TaskPrompt_(wi);
    const out = reg.SpawnOwnedChild({
      owner: { kind: "standby", agent: Cfg_().name, work_item_id: wi.work_item_id },
      task_prompt: prompt,
      name: `助手·${wi.title}`.slice(0, 80),
      workspace: wi.workdir,
      model: typeof Cfg_().model === "string" ? Cfg_().model : null,
      // cwd "workspace": the session runs in its clone (see GetSessionCwd_ — the sandbox cannot read the link dir).
      // exec (M8): on a Windows node the CLI runs in WSL under the Linux sandbox — decided here, recorded on the row;
      // a node whose WSL is not ready throws its reason and the spawn fails visibly (no sandbox, no session).
      isolation: { kind: "standby_work_item", home: WorkItemPaths(paths, wi.work_item_id).home, cwd: "workspace", ...(isolation_exec() != null ? { exec: isolation_exec() } : {}) },
    });
    if (!out.ok) throw new Error(`spawn refused: ${out.reason}`);
    return { session_id: out.child_session_id };
  }

  /** The coordinator's input into the session: a dialog answer (questions only) or a message.
   *  review 811 #11: a message is delivered through SteerOwned's AWAITED submit — the returned ok
   *  is the real delivery verdict, which the wi_input intent records (never 「已入队」当「已送达」). */
  async function Input(wi, input) {
    const reg = registry();
    if (reg == null) return { ok: false, reason: "dispatcher_unavailable" };
    if (wi.session_id == null) return { ok: false, reason: "no_session" };
    if (input?.message != null) return reg.SteerOwned(wi.work_item_id, wi.session_id, input.message);
    const d = sessions.Dialog(wi.session_id);
    if (d == null || d.request_id !== input?.dialog_request_id) return { ok: false, reason: "stale_dialog" };
    if (!COORDINATOR_ANSWERABLE_DIALOGS.has(d.kind)) return { ok: false, reason: "owner_only_dialog" };
    return reg.ReplyDialog(wi.session_id, d.request_id, { kind: "select", index: input.option - 1 });
  }

  /** One look at one work item, committed under its request's lock. Never throws (the sweep and the event sink
   *  both call it — fire-and-forget callers). */
  async function Observe(work_item_id) {
    try {
      const wi0 = projection.Get().work_items?.[work_item_id];
      if (wi0 == null || !OBSERVED_STATES.has(wi0.state) || wi0.session_id == null) return null;
      return await locks.WithRequest(wi0.request_id, () => {
        const wi = projection.Get().work_items?.[work_item_id];
        if (wi == null || wi.session_id == null) return null;
        const row = sessions.Get(wi.session_id);
        const dialog = row == null ? null : sessions.Dialog(wi.session_id);
        const now_ms = Date.parse(now());
        const live = SessionRowIsLive(row);
        if (live) not_live_since.delete(work_item_id);
        else if (!not_live_since.has(work_item_id)) not_live_since.set(work_item_id, now_ms);
        const not_live_for_ms = live ? null : now_ms - not_live_since.get(work_item_id);
        const verdict = ObserveWorkItem({ wi, row, dialog, last_text: () => sessions.LastText(wi.session_id), not_live_for_ms, now_ms });
        if (verdict == null) return null;
        const events = [];
        if (verdict.report != null) {
          events.push({ type: "work_item_report_recorded", work_item_id, report: WriteBlob(paths, JSON.stringify(verdict.report)) });
        }
        if (verdict.observed != null) {
          const cost = typeof sessions.Cost === "function" ? sessions.Cost(wi.session_id) : null;
          events.push({ type: "work_item_observed", work_item_id, ...verdict.observed, ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { cost_usd: cost } : {}) });
        }
        if (verdict.to != null && (verdict.to !== wi.state || verdict.reason !== wi.reason)) {
          events.push({ type: "work_item_state", work_item_id, to: verdict.to, reason: verdict.reason.slice(0, 500), ...(verdict.wait != null ? { wait: verdict.wait } : {}) });
        }
        if (verdict.wake != null) {
          // A judged round is named by its round; anything else (a heal) by the state instance it leaves — the same
          // heal of a LATER state instance wakes again (review fix: a constant id fired once per item, ever).
          const key = verdict.observed != null ? `${verdict.observed.round}:${verdict.observed.outcome}` : `${verdict.to}@${wi.state_at ?? "-"}`;
          events.push({ type: "trigger_fired", trigger_id: `wi:${work_item_id}:${key}:${verdict.reason ?? ""}`.slice(0, 200), request_id: wi.request_id, kind: "work_item_changed", note: `work item ${wi.seq} (${work_item_id}): ${verdict.wake}`.slice(0, 500), at: now() });
        }
        if (events.length === 0) return null;
        // The batch key names exactly this judgment of this item's state instance: a replay appends nothing.
        const committed = Commit_(`wi-observe:${work_item_id}:${wi.state}:${wi.state_at}:${wi.last_round ?? 0}:${verdict.observed?.round ?? "-"}:${verdict.to ?? "-"}:${verdict.reason ?? "-"}`.slice(0, 400), events);
        // A never-started item's step (NOT_STARTED_GRACE_MS): acted on only when THIS call recorded the step — at
        // most once per step; a crash between the two leaves the next step (or the final wake) to follow.
        if (verdict.redeliver != null && committed?.appended > 0) Redeliver_(wi, verdict.redeliver);
        return verdict;
      });
    } catch (e) {
      try { logger.warn?.(`[standby] observe ${work_item_id} failed: ${e?.message ?? e}`); } catch { /* ignore */ }
      return null;
    }
  }

  /** A never-started item's re-send: "enter" (a bare Enter) or "prompt" (the whole first message). Never throws. */
  function Redeliver_(wi, what) {
    try {
      const reg = registry();
      if (reg == null || typeof reg.RedeliverOwned !== "function") return;
      const out = reg.RedeliverOwned(wi.work_item_id, wi.session_id, what === "prompt" ? TaskPrompt_(wi) : null);
      if (!out?.ok) logger.warn?.(`[standby] re-send to ${wi.work_item_id} (${what}) refused: ${out?.reason}`);
    } catch (e) {
      try { logger.warn?.(`[standby] re-send to ${wi.work_item_id} (${what}) failed: ${e?.message ?? e}`); } catch { /* ignore */ }
    }
  }

  /** The sweep's pass: every work item with a session that may still move. */
  async function ObserveAll() {
    const ids = Object.values(projection.Get().work_items ?? {})
      .filter((wi) => OBSERVED_STATES.has(wi.state) && wi.session_id != null)
      .map((wi) => wi.work_item_id);
    const out = [];
    for (const id of ids) out.push(await Observe(id));
    return out;
  }

  /** The coordinator's read (work_item_status): the folded item, the live session, its dialog and last words. */
  function Status(work_item_id) {
    const wi = projection.Get().work_items?.[work_item_id];
    if (wi == null) return null;
    const row = wi.session_id != null ? sessions.Get(wi.session_id) : null;
    const dialog = row != null ? sessions.Dialog(wi.session_id) : null;
    const report = wi.report != null ? (() => { try { return JSON.parse(ReadBlob(paths, wi.report, { max_bytes: 64 * 1024 })?.text ?? "null"); } catch { return null; } })() : null;
    return {
      work_item_id,
      seq: wi.seq,
      title: wi.title,
      repo: wi.repo,
      state: wi.state,
      reason: wi.reason,
      branch: wi.branch,
      session: row == null ? null : { session_id: row.id, status: row.status },
      dialog: dialog == null ? null : {
        request_id: dialog.request_id,
        kind: dialog.kind,
        answerable_by_you: COORDINATOR_ANSWERABLE_DIALOGS.has(dialog.kind),
        ...(dialog.question != null ? { question: dialog.question } : {}),
        ...(Array.isArray(dialog.options) ? { options: dialog.options } : {}),
      },
      last_output: row == null ? null : (sessions.LastText(wi.session_id) ?? "").slice(-3000),
      report,
    };
  }

  /** The owner-facing claim of one work item (M2.4), with the session's live output time. */
  function Attention(wi, { now_ms, stuck_ms }) {
    const row = wi?.session_id != null ? sessions.Get(wi.session_id) : null;
    const last_output_ms = SessionRowIsLive(row) && typeof sessions.LastOutputAt === "function" ? sessions.LastOutputAt(wi.session_id) : null;
    return WorkItemAttention(wi, { now_ms, last_output_ms, ...(stuck_ms != null ? { stuck_ms } : {}) });
  }

  /** The isolation record of a work item's session row (null without one) — the page's sandbox line is per ROW (M8). */
  function SessionIsolation(work_item_id) {
    const wi = projection.Get().work_items?.[work_item_id];
    if (wi?.session_id == null) return null;
    try { return sessions.Get(wi.session_id)?.isolation ?? null; } catch { return null; }
  }

  return { Prepare, Prewarm: Prewarm_, Spawn, Input, Observe, ObserveAll, Status, Attention, SessionIsolation, ExcludedTaskContent };
}
