// web/server/services/long-task-workspace.mjs
//
// The task's own clone, and the git the driver runs in it (spec §4.3, §4.4, §4.11).
//   - The clone holds the base commit and its history only: it is an empty repository that fetched the base by its id
//     from the user's repository, so no later commit (an evaluation's reference answer, say) is in it at all, and
//     nothing in it — refs, stash, config, hooks — is shared with the user's repository. The task works on the branch
//     lt/<task_id>.
//   - Steps work in the clone with full permissions, so every git command the driver runs there leaves the clone's
//     own say out: its config and info/exclude are put back from the driver's copies first, hooks point at an empty
//     directory, fsmonitor is off, no system or global config is read, diffs use no external or textconv driver, and
//     it runs only on a .git that is the clone's own directory. (Filter and diff drivers live in config, so putting
//     the config back disarms the attributes that name them.)
//   - The driver runs git in the clone only while nothing of the task runs there (every call is stopped before the
//     driver looks, long-task-procs.mjs). So a lock file it finds is stale — left by a git a stop killed — and goes.
//   - Everything here is asynchronous: the driver lives in the web server, and a fetch, a dependency copy or an
//     `add -A` on a large tree must not stall the user's sessions.

import { spawn } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, readFile, readlink, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { KeepReviewsLocal, WriteReviewConfig } from "./long-task-isolation.mjs";
import { ReadEnv_ } from "../utils/env-path.mjs";

export class GitError extends Error {}

const NO_PUSH = "file:///nonexistent/long-task-push-disabled";
const STALE_LOCKS = ["index.lock", "HEAD.lock", "ORIG_HEAD.lock", "FETCH_HEAD.lock", "config.lock", "packed-refs.lock", "shallow.lock"];
// Repositories nested in repositories a step created, how many levels deep at most.
const NESTED_ROUNDS = 8;

export function WorkspacePaths(paths) {
  const driver = join(paths.workspace, "driver");
  return {
    clone: paths.clone,
    driver,
    config_copy: join(driver, "git-config"),
    exclude_copy: join(driver, "info-exclude"),
    hooks: join(driver, "no-hooks"),
    global_config: join(driver, "empty-gitconfig"),
    nested: join(driver, "nested-repos"),
  };
}

export function BranchName(task_id) {
  return `lt/${task_id}`;
}

// The environment of the driver's own git in the clone: no prompt, no system or global config, and the repository
// named outright — git must not go looking for one.
function GitEnv_(w, base_env) {
  const env = {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: w.global_config,
    GIT_DIR: join(w.clone, ".git"),
    GIT_WORK_TREE: w.clone,
  };
  for (const key of ["PATH", "SystemRoot", "windir", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "TEMP", "TMP", "TMPDIR", "LANG"]) {
    const value = ReadEnv_(base_env, key);
    if (typeof value === "string" && value !== "") env[key] = value;
  }
  return env;
}

// A step can replace the clone's .git with a pointer to another repository (a gitfile, a symlink, a commondir), and
// the driver's next reset or commit would land there — in the user's own repository, say. The driver only runs git
// on a .git that is a real directory of the clone's own.
function CheckGitDir_(w) {
  const dir = join(w.clone, ".git");
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    throw new GitError("the clone has no .git directory");
  }
  if (!st.isDirectory()) throw new GitError("the clone's .git is not a directory of its own");
  if (existsSync(join(dir, "commondir"))) throw new GitError("the clone's .git points at another repository (commondir)");
}

function Run_(w, args, { input = "", base_env = process.env, ok_codes = [0], init = false } = {}) {
  if (!init) CheckGitDir_(w);
  return new Promise((resolve, reject) => {
    const child = spawn("git", [
      "-c", `core.hooksPath=${w.hooks}`,
      "-c", "core.fsmonitor=false",
      "-c", "core.untrackedCache=false",
      "-c", "diff.external=",
      "-c", "core.pager=cat",
      ...args,
    ], { cwd: w.clone, env: GitEnv_(w, base_env), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      stdout += s;
    });
    child.stderr.on("data", (s) => {
      stderr += s;
    });
    child.stdin.on("error", () => {});
    child.on("error", (e) => reject(new GitError(`git ${args[0]}: ${e.message}`)));
    child.on("close", (status) => {
      if (!ok_codes.includes(status)) reject(new GitError(`git ${args.join(" ")} exited ${status}: ${stderr.trim().slice(0, 400)}`));
      else resolve({ status, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

async function RemoveLocksUnder_(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await RemoveLocksUnder_(p);
    else if (e.name.endsWith(".lock")) await rm(p, { force: true });
  }
}

async function ClearStaleLocks_(w) {
  const git = join(w.clone, ".git");
  for (const name of STALE_LOCKS) await rm(join(git, name), { force: true });
  await RemoveLocksUnder_(join(git, "refs"));
}

// Stale locks go, and the driver's copies of the clone's config and info/exclude go back — a step may have removed
// the directory they live in.
async function RestoreOwn_(w) {
  CheckGitDir_(w);
  await ClearStaleLocks_(w);
  if (existsSync(w.config_copy)) await copyFile(w.config_copy, join(w.clone, ".git", "config"));
  if (existsSync(w.exclude_copy)) {
    await mkdir(join(w.clone, ".git", "info"), { recursive: true });
    await copyFile(w.exclude_copy, join(w.clone, ".git", "info", "exclude"));
  }
}

// Every driver git command in the clone, after RestoreOwn_.
async function Git_(w, args, opts) {
  await RestoreOwn_(w);
  return Run_(w, args, opts);
}

// Creates the clone of `repo` at `base_sha` on lt/<task_id>. Redoing it after a crash keeps a clone that is already
// complete — the driver's copy of its config is written last — and starts over from an incomplete one, which no step
// has seen yet.
// `branch` and `extra_config` are the personal assistant's work items (M2 design §5.1): an sa/* branch instead of lt/<task>,
// and the commit identity in the clone's own config — written before the driver's copy, so a restore keeps it. Form one
// passes neither and gets exactly what it always did.
export async function CreateClone(paths, { repo, base_sha, task_id, base_env = process.env, branch: branch_name = null, extra_config = [] }) {
  const w = WorkspacePaths(paths);
  const branch = branch_name ?? BranchName(task_id);
  await mkdir(w.hooks, { recursive: true });
  await writeFile(w.global_config, "");
  if (existsSync(w.config_copy)) {
    const head = (await Git_(w, ["rev-parse", "HEAD"], { base_env })).stdout.trim();
    return { clone: w.clone, branch, base_sha: head, created: false };
  }
  await rm(w.clone, { recursive: true, force: true });
  await mkdir(w.clone, { recursive: true });
  await Run_(w, ["init", "-q", "-b", branch], { base_env, init: true });
  for (const [k, v] of [["core.autocrlf", "false"], ["core.fsmonitor", "false"], ["core.hooksPath", w.hooks], ["remote.origin.url", repo], ["remote.origin.pushurl", NO_PUSH], ...extra_config]) {
    await Run_(w, ["config", k, v], { base_env });
  }
  // By id, from the user's repository: the base and its history, nothing later.
  await Run_(w, ["fetch", "-q", "--no-tags", "origin", base_sha], { base_env });
  await Run_(w, ["reset", "-q", "--hard", "FETCH_HEAD"], { base_env });
  const head = (await Run_(w, ["rev-parse", "HEAD"], { base_env })).stdout.trim();
  if (!head.startsWith(base_sha)) throw new GitError(`clone at ${head}, expected ${base_sha}`);
  KeepReviewsLocal(w.clone);
  await mkdir(w.driver, { recursive: true });
  await copyFile(join(w.clone, ".git", "config"), w.config_copy);
  await copyFile(join(w.clone, ".git", "info", "exclude"), w.exclude_copy);
  return { clone: w.clone, branch, base_sha: head, created: true };
}

// The driver's copies of the clone's config and info/exclude, put back — before another program of the server's own
// (the gate's precheck) runs git in the clone. Nothing of the task runs then, so stale locks go too.
export async function RestoreCloneConfig(paths) {
  await RestoreOwn_(WorkspacePaths(paths));
}

// The environment for such a program: no system or global config, no fsmonitor, no hooks, no prompt — what the
// driver's own git runs with (Run_), passed the way a child's git reads it.
export function CloneGitEnv(paths, base_env = process.env) {
  const w = WorkspacePaths(paths);
  const env = {};
  for (const key of ["PATH", "SystemRoot", "windir", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "TEMP", "TMP", "TMPDIR", "LANG"]) {
    const value = ReadEnv_(base_env, key);
    if (typeof value === "string" && value !== "") env[key] = value;
  }
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: w.global_config,
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "core.fsmonitor",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "core.hooksPath",
    GIT_CONFIG_VALUE_1: w.hooks,
    GIT_CONFIG_KEY_2: "core.untrackedCache",
    GIT_CONFIG_VALUE_2: "false",
  };
}

// Absolute links into `from` that a copy carried over point into the copy instead, at its final place `to`: a write
// through them must land in the clone, never in the user's checkout. Relative links stay as they are.
async function RelinkInto_(root, from, to) {
  const src = resolve(from);
  let entries;
  try {
    entries = await readdir(root, { recursive: true, withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isSymbolicLink()) continue;
    const link = join(e.parentPath ?? e.path, e.name);
    const target = await readlink(link);
    const abs = resolve(target);
    if (target !== abs || (abs !== src && !abs.startsWith(src + sep))) continue;
    await unlink(link);
    await symlink(join(to, relative(src, abs)), link);
  }
}

// A path of the clone as a gitignore pattern that names exactly it, anchored at the top.
function ExactPattern_(rel) {
  const p = rel.split(sep).join("/").replace(/^\/+/, "");
  return `/${p.replace(/[\\*?[\]]/g, (c) => `\\${c}`).replace(/ $/, "\\ ")}`;
}

// What init copies in is the task's environment, not its work: it goes into the driver's copy of info/exclude, so it is
// never committed or delivered, and the cleaning a recovery does leaves it alone (no -x). Written beside and moved in:
// a crash never leaves a cut-off exclude for the next git to put back.
async function ExcludeAll_(w, rels) {
  if (rels.length === 0 || !existsSync(w.exclude_copy)) return;
  const text = await readFile(w.exclude_copy, "utf8");
  const have = new Set(text.split(/\r?\n/));
  const add = rels.map(ExactPattern_).filter((l) => !have.has(l));
  if (add.length === 0) return;
  const tmp = `${w.exclude_copy}.${randomBytes(3).toString("hex")}.tmp`;
  const nl = text === "" || text.endsWith("\n") ? "" : "\n";
  await writeFile(tmp, `${text}${nl}${add.join("\n")}\n`);
  await rename(tmp, w.exclude_copy);
  await RestoreOwn_(w);
}

// The repo's init, as the driver's saved repo config gives it (spec §4.3) — never read from the clone, which steps
// can change. Directories are copied, not linked: an `npm install` in a step would go through a link and change the
// user's checkout. A copy is made beside the clone and moved in when complete, so one a crash cut short is never taken
// for a finished one; links keep their targets, and absolute ones into the source point into the copy.
export async function RunInit(paths, init = {}) {
  const w = WorkspacePaths(paths);
  const copied = [];
  await mkdir(w.driver, { recursive: true });
  await ExcludeAll_(w, (init.copy ?? []).map((c) => c.to));
  for (const [i, { from, to }] of (init.copy ?? []).entries()) {
    const dst = join(w.clone, to);
    const prefix = `init-${i}-partial-`;
    for (const name of await readdir(w.driver)) if (name.startsWith(prefix)) await rm(join(w.driver, name), { recursive: true, force: true });
    if (existsSync(dst)) continue;
    const tmp = join(w.driver, `${prefix}${randomBytes(3).toString("hex")}`);
    await cp(from, tmp, { recursive: true, verbatimSymlinks: true });
    await RelinkInto_(tmp, from, dst);
    await mkdir(dirname(dst), { recursive: true });
    await rename(tmp, dst);
    copied.push(to);
  }
  return { copied };
}

// A repository a step created inside the work tree (a scaffolder's `git init`) would stop `git add` outright, or go
// into a commit as a bare gitlink. Git does not descend into one: `ls-files --others` lists it as a single "path/"
// entry, at any depth, unless it is ignored. Its .git is moved aside — kept in the driver dir — so its files count as
// the task's own; a repository that was inside one shows up on the next round.
async function AbsorbNestedRepos_(w) {
  const absorbed = [];
  for (let round = 0; round < NESTED_ROUNDS; round++) {
    const found = (await Git_(w, ["ls-files", "--others", "--exclude-standard", "-z"])).stdout
      .split("\0")
      .filter((p) => p.endsWith("/") && existsSync(join(w.clone, p, ".git")));
    if (found.length === 0) return absorbed;
    await mkdir(w.nested, { recursive: true });
    for (const p of found) {
      const rel = p.slice(0, -1);
      await rename(join(w.clone, rel, ".git"), join(w.nested, `${rel.replace(/[\\/]+/g, "__")}-${randomBytes(3).toString("hex")}.git`));
      absorbed.push(rel);
    }
  }
  return absorbed;
}

// HEAD's commit — null when HEAD has none (a step ran `git checkout --orphan`) — and the branch it is on.
export async function Head(paths) {
  const w = WorkspacePaths(paths);
  const head = (await Git_(w, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], { ok_codes: [0, 1] })).stdout.trim() || null;
  const ref = (await Git_(w, ["symbolic-ref", "-q", "--short", "HEAD"], { ok_codes: [0, 1] })).stdout.trim();
  return { head, branch: ref || null };
}

// Where a step left HEAD, against the last commit the driver recorded (spec §4.4):
//   "clean"     — on lt/<task_id> at the recorded commit;
//   "committed" — still on lt/<task_id>, at a descendant: the step committed by itself;
//   "moved"     — anything else: another branch, a detached HEAD, rewritten history, a branch with no commit.
export async function CheckHead(paths, task_id, recorded) {
  const w = WorkspacePaths(paths);
  const { head, branch } = await Head(paths);
  if (head && branch === BranchName(task_id)) {
    if (head === recorded) return { state: "clean", head };
    if ((await Git_(w, ["merge-base", "--is-ancestor", recorded, head], { ok_codes: [0, 1] })).status === 0) return { state: "committed", head };
  }
  return { state: "moved", head, branch };
}

// A step's own commits are undone, its changes kept: the driver commits once the checks pass.
export async function KeepChangesUncommitted(paths, recorded) {
  await Git_(WorkspacePaths(paths), ["reset", "-q", "--soft", recorded]);
}

function FreeName_(file) {
  if (!existsSync(file)) return file;
  for (let n = 1; ; n++) if (!existsSync(`${file}.${n}`)) return `${file}.${n}`;
}

// Everything in the work tree — tracked, untracked, binary — as one patch; the index is left as it was found. An
// empty change writes nothing, and a patch already there is never overwritten: a recovery redone finds a clean tree,
// and must not erase the only copy of the work it saved the first time.
export async function SavePatch(paths, file) {
  const w = WorkspacePaths(paths);
  const absorbed = await AbsorbNestedRepos_(w);
  await Git_(w, ["add", "-A"]);
  const diff = (await Git_(w, ["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv"])).stdout;
  await Git_(w, ["reset", "-q"]);
  if (diff === "") return { file: null, empty: true, absorbed };
  const target = FreeName_(file);
  await writeFile(target, diff);
  return { file: target, empty: false, absorbed };
}

export async function BackupRef(paths, name, sha) {
  const ref = `refs/lt-backup/${name}`;
  await Git_(WorkspacePaths(paths), ["update-ref", ref, sha]);
  return ref;
}

// Back to a recorded commit on lt/<task_id>. Untracked files go — nested repositories included, so save first what
// must survive — but ignored ones stay (no -x): the copied dependencies survive.
export async function ResetTo(paths, task_id, sha) {
  const w = WorkspacePaths(paths);
  await Git_(w, ["checkout", "-q", "-f", "-B", BranchName(task_id), sha]);
  await Git_(w, ["reset", "-q", "--hard", sha]);
  await Git_(w, ["clean", "-q", "-ffd"]);
}

// HEAD moved where the driver did not put it: keep a ref to it (when it has a commit) and a patch of the work tree,
// then go back.
export async function RestoreMoved(paths, task_id, recorded, { label, patch_file }) {
  const { head } = await Head(paths);
  const ref = head ? await BackupRef(paths, label, head) : null;
  const patch = await SavePatch(paths, patch_file);
  await ResetTo(paths, task_id, recorded);
  return { ref, patch: patch.file, head };
}

// After the task's own code ran in the clone — a step, the checks, the acceptance — HEAD goes back under the driver's
// rule (spec §4.4): commits made on lt/<task_id> are undone with their changes kept (the driver commits once the checks
// pass); HEAD anywhere else is kept as a backup ref, the work tree as a patch, and the clone goes back to `recorded`.
export async function SettleHead(paths, task_id, recorded, { label, patch_file }) {
  const head = await CheckHead(paths, task_id, recorded);
  if (head.state === "committed") await KeepChangesUncommitted(paths, recorded);
  if (head.state !== "moved") return { state: head.state };
  return { state: "moved", branch: head.branch, ...(await RestoreMoved(paths, task_id, recorded, { label, patch_file })) };
}

// Commits everything as the task's identity, with the trailers that tie it to the task and the step (spec §4.4).
// Hooks do not run: they are the clone's, and steps can write them.
export async function Commit(paths, { subject, body = "", task_id, step, attempt, identity }) {
  const w = WorkspacePaths(paths);
  await AbsorbNestedRepos_(w);
  await Git_(w, ["add", "-A"]);
  const message = [subject, body, `Long-Task: ${task_id}\nLong-Task-Step: ${step}/${attempt}`].filter(Boolean).join("\n\n");
  await Git_(w, ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`, "commit", "-q", "--no-verify", "--allow-empty", "-F", "-"], { input: `${message}\n` });
  return (await Git_(w, ["rev-parse", "HEAD"])).stdout.trim();
}

// The change between two commits the driver recorded — for routing and for the gate's view of the MR — never the work
// tree or wherever HEAD happens to be. Paths come out as the files are named (core.quotePath=false); git still quotes
// one with a quote, a backslash or a control character in it, and the gate's diff parser reads that (review-regions).
export async function DiffBetween(paths, from, to) {
  return (await Git_(WorkspacePaths(paths), ["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", `${from}..${to}`])).stdout;
}

// The files the work tree changed since `recorded` — committed, staged, untracked alike: what the checks are chosen by.
export async function ChangedFiles(paths, recorded) {
  const w = WorkspacePaths(paths);
  await AbsorbNestedRepos_(w);
  await Git_(w, ["add", "-A"]);
  const out = (await Git_(w, ["diff", "--cached", "--name-only", "-z", "--no-renames", recorded])).stdout;
  await Git_(w, ["reset", "-q"]);
  return out.split("\0").filter(Boolean);
}

// The commit HEAD is, when it is the one the driver made for this step on top of `recorded` — a commit a crash kept
// the driver from recording. Null otherwise. The trailers are the message's last two lines, compared whole: step 3's
// attempt 1 is not attempt 10.
export async function DriverCommitAtHead(paths, { recorded, task_id, step, attempt }) {
  const w = WorkspacePaths(paths);
  const { head, branch } = await Head(paths);
  if (!head || branch !== BranchName(task_id)) return null;
  const out = (await Git_(w, ["log", "-1", "--format=%H%x00%P%x00%B", head])).stdout;
  const [sha, parents, body = ""] = out.split("\0");
  if (parents?.trim() !== recorded) return null;
  const lines = body.replace(/\s+$/, "").split("\n");
  return lines.at(-2) === `Long-Task: ${task_id}` && lines.at(-1) === `Long-Task-Step: ${step}/${attempt}` ? sha.trim() : null;
}

// A throwaway worktree for a review step, at the commit under review: whatever the review changes never reaches the
// task's branch. The review skill reads its CE config at the worktree's top level, so the worktree gets its own copy
// (spec §4.2).
export async function MakeReviewWorktree(paths, dir, commit) {
  await Git_(WorkspacePaths(paths), ["worktree", "add", "-q", "--detach", dir, commit]);
  WriteReviewConfig(dir);
  return dir;
}

export async function RemoveReviewWorktree(paths, dir) {
  const w = WorkspacePaths(paths);
  await Git_(w, ["worktree", "remove", "--force", dir], { ok_codes: [0, 128] });
  await Git_(w, ["worktree", "prune"]);
}

// The task's branch as one file (spec §4.14) — with the backup refs recovery and the HEAD rule left, an interrupted
// step's own commits that are kept nowhere else: what survives when the workspace is deleted. A clone whose branch
// never got a commit (a prepare that failed) has nothing to keep: null.
export async function BundleBranch(paths, task_id, file) {
  const w = WorkspacePaths(paths);
  const refs = (await Git_(w, ["for-each-ref", "--format=%(refname)", `refs/heads/${BranchName(task_id)}`, "refs/lt-backup/"])).stdout.split("\n").filter(Boolean);
  if (refs.length === 0) return null;
  await Git_(w, ["bundle", "create", file, ...refs]);
  return file;
}

// Puts lt/<task_id> back at the commit the driver recorded when the task's own code (a check, a probe) moved it or
// HEAD: what leaves the clone is what the gate judged. Where the branch had gone is kept as a backup ref, and the clone
// is checked out at the recorded commit.
export async function PinBranch(paths, task_id, sha) {
  const w = WorkspacePaths(paths);
  const at = (await Git_(w, ["rev-parse", "-q", "--verify", `refs/heads/${BranchName(task_id)}^{commit}`], { ok_codes: [0, 1] })).stdout.trim();
  const { head, branch } = await Head(paths);
  if (at === sha && head === sha && branch === BranchName(task_id)) return { moved: false };
  if (at && at !== sha) await BackupRef(paths, `pinned-${at.slice(0, 12)}`, at);
  await ResetTo(paths, task_id, sha);
  return { moved: true };
}
