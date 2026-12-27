// web/server/services/long-task-isolation.mjs
//
// What every process the driver starts for a task runs with (spec §4.2) — init, steps, checks, acceptance commands:
//   - a scratch HOME and config dir of the task's own, outside the state dir: a web/server started from the clone
//     reads and writes its own empty ~/.sessionDae, never the live session store, and the CLI's transcripts land
//     there too, out of reach of the history import;
//   - an environment built from an allowlist, not inherited: nothing the server read from a login shell (a GitLab
//     token, for one) reaches the task; the model provider's variables are passed in explicitly;
//   - git that can neither push nor fetch: every transport is refused, and every push URL is rewritten to one that
//     cannot exist. Delivery pushes with the driver's own environment (§4.14).

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PathDelimiterFor_, ReadEnv_ } from "../utils/env-path.mjs";

// Taken from the server's environment when present. Nothing else is.
const ALLOW = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TZ"];
// Windows needs these for a process to start at all; tasks themselves run on Linux and macOS only (spec §2).
const ALLOW_WIN32 = ["SystemRoot", "windir", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"];
const NO_PUSH = "file:///nonexistent/long-task-push-disabled";
const CE_LOCAL_CONFIG = ".compound-engineering/config.local.yaml";

export function ScratchPaths(home) {
  return {
    home,
    config_dir: join(home, ".claude"),
    // Document steps read and write their doc here; the driver copies it in and out (spec §4.8).
    out: join(home, "out"),
    tmp: join(home, "tmp"),
    settings: join(home, "step-settings.json"),
  };
}

// The scratch HOME of one task: its own config dir, out/ and temp dir, and the settings file passed with --settings —
// the only settings a CLI call of the task reads besides the machine's managed ones (long-task-step-runner.mjs). It
// turns hooks off whatever else it says: the clone's, a plugin's, a skill's. Only the machine's managed hooks still
// run — sessionDae treats disableAllHooks outside managed settings as managed-only. Rewritten before every call, so
// nothing a step writes to it reaches the next one.
// The auto-updater's state goes before every call too: an update a web/server staged in this HOME — one a step
// started before its updater was pointed nowhere (BuildStepEnv), or one killed mid-download — would be installed over
// the machine's install by the next server that boots here, with no update server asked (an independent review,
// 2026-10-29).
export function PrepareScratchHome(home, { settings = {} } = {}) {
  const p = ScratchPaths(home);
  rmSync(join(home, ".autoupdate-client"), { recursive: true, force: true });
  for (const dir of [p.home, p.config_dir, p.out, p.tmp]) mkdirSync(dir, { recursive: true });
  writeFileSync(p.settings, `${JSON.stringify({ ...settings, disableAllHooks: true }, null, 2)}\n`);
  return p;
}

// The environment of a task's processes. `provider_env` comes from BuildProviderEnv (the model endpoint and its
// credential); everything isolating is set last, so neither the server's nor the provider's variables override it.
// `call` tags every process of one executor call (LONG_TASK_CALL): children inherit it, so after a crash the driver
// finds what a call left running even when its leader is gone or was never recorded (long-task-recovery.mjs).
// `path_prepend` comes first on PATH: by default the directory of the server's own node, so `node` in a step, a
// check or an acceptance command is the bundled one even where the server's PATH has none (an installed container).
// Siblings of that node come with it — npm above all: a contract names its verification command in npm terms, and the
// reviewer rejects a command that cannot run or filters its failures away (!413 evaluation, 2026-10-29: a run stopped
// at round_cap on exactly that).
// Every model choice sessionDae makes on its own, pinned to the task's model (spec §4.12): the main loop, the opus /
// sonnet / haiku aliases, subagents — all of them, whatever model they ask for —, the small fast model behind internal
// helper calls, the Explore agent. Without it a review skill's subagent or a helper call would go to a model the task
// never chose (the CLI's defaults are Claude models). None without a model: the CLI decides then.
export function ModelEnv(model) {
  if (typeof model !== "string" || model.trim() === "") return {};
  const m = model.trim();
  return {
    ANTHROPIC_MODEL: m,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m,
    ANTHROPIC_DEFAULT_SONNET_MODEL: m,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
    ANTHROPIC_SMALL_FAST_MODEL: m,
    CLAUDE_CODE_SUBAGENT_MODEL: m,
    CLAUDE_CODE_SUBAGENT_OPUS_MODEL: m,
    CLAUDE_CODE_SUBAGENT_SONNET_MODEL: m,
    CLAUDE_CODE_SUBAGENT_HAIKU_MODEL: m,
    CLAUDE_CODE_EXPLORE_MODEL: m,
  };
}

// The reasoning effort a task asks of every CLI call (spec §4.12): one of sessionDae's levels. Without one the CLI
// decides — for Chinese models (glm, deepseek…) the highest level it knows —, and output was most of what one contract
// review cost (s53 evaluation, 2026-10-28: ~300k output tokens).
export const EFFORT_LEVELS = Object.freeze(["low", "medium", "high", "xhigh", "max"]);

export function EffortEnv(effort) {
  return EFFORT_LEVELS.includes(effort) ? { CLAUDE_CODE_EFFORT_LEVEL: effort } : {};
}

// The directories put first on PATH by default: the server's own node's directory, and its session-tools/ when the
// install has one — the suite's npm/npx (run by the bundled node). They live there, not beside node in bin/, because
// bin/ is on the USER's shell PATH too: an npm there would shadow the user's own (and `npm i -g` would install into
// the suite dir, lost at the next upgrade — review fix 2026-12-14). Only steps and work-item sessions get them.
export function DefaultPathPrepend_(platform, node_dir, { exists = existsSync } = {}) {
  const dirs = [node_dir];
  const tools = join(node_dir, "session-tools");
  if (exists(tools)) dirs.push(tools);
  return [...new Set(dirs)];
}

export function BuildStepEnv({ home, provider_env = {}, model = null, effort = null, base_env = process.env, platform = process.platform, task_id = null, call = null, path_prepend = DefaultPathPrepend_(platform, dirname(process.execPath)) }) {
  const p = ScratchPaths(home);
  const env = {};
  // Windows 的进程环境键名是 "Path"（大小写混合），直接 base_env["PATH"] 取不到 →
  // 任务子进程 PATH 只剩 path_prepend。按名字大小写不敏感取，统一落到大写键。
  for (const key of [...ALLOW, ...(platform === "win32" ? ALLOW_WIN32 : [])]) {
    const value = ReadEnv_(base_env, key);
    if (typeof value === "string" && value !== "") env[key] = value;
  }
  const path = [...path_prepend, env.PATH].filter((x) => typeof x === "string" && x !== "");
  if (path.length) env.PATH = path.join(PathDelimiterFor_(platform));
  env.LANG ??= "C.UTF-8";
  return {
    ...env,
    ...provider_env,
    // After the provider's: the task's model is the one every call uses, at the task's effort.
    ...ModelEnv(model),
    ...EffortEnv(effort),
    HOME: home,
    // What os.homedir() reads on Windows.
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: p.config_dir,
    TMPDIR: p.tmp,
    TEMP: p.tmp,
    TMP: p.tmp,
    TERM: "dumb",
    // No auto-update, telemetry or error reports from a task's CLI.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // No auto-update from a web/server a step or a probe starts in the clone either: its updater would install the
    // published suite over the machine's install and restart the user's instance (an evaluation server did, s53
    // 2026-10-28). Its update server is a port nothing listens on, so it never stages anything; what an earlier server
    // staged goes with the scratch HOME's updater state (PrepareScratchHome).
    AUTOUPDATE_SERVER: "http://127.0.0.1:9",
    // What a CLI call of the task leaves out (spec §4.2), beside the flags it runs with (long-task-step-runner.mjs): no
    // memory of its own — the state dir is the task's memory —, no workflows and no scheduled prompts. The clone's
    // CLAUDE.md is read, from the directory the call is given with --add-dir: settings sources are off, so nothing
    // else of the clone is (its settings, skills, hooks), and no CLAUDE.md above it.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_WORKFLOWS: "1",
    CLAUDE_CODE_DISABLE_CRON: "1",
    CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "none",
    // An empty prefix matches every URL: whatever remote a step adds, its push URL cannot exist.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${NO_PUSH}.pushInsteadOf`,
    GIT_CONFIG_VALUE_0: "",
    ...(task_id ? { LONG_TASK_ID: task_id } : {}),
    ...(call ? { LONG_TASK_CALL: call } : {}),
  };
}

// The review skills hand the reviewed code to another provider unless the repo's CE config turns that off (spec
// §4.2). The skill looks for the config at `git rev-parse --show-toplevel`, so every tree a review runs in needs it:
// the clone and each review worktree. The clone's info/exclude keeps it out of every diff and commit — worktrees share
// it, so writing the file is enough there.
export function WriteReviewConfig(dir) {
  const file = join(dir, CE_LOCAL_CONFIG);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "cross_model_review_mode: off\n");
  return file;
}

export function KeepReviewsLocal(clone) {
  const file = WriteReviewConfig(clone);
  const exclude = join(clone, ".git", "info", "exclude");
  const cur = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!cur.split(/\r?\n/).includes(CE_LOCAL_CONFIG)) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${cur && !cur.endsWith("\n") ? "\n" : ""}${CE_LOCAL_CONFIG}\n`);
  }
  return file;
}
