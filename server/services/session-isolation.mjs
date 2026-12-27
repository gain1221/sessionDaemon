// web/server/services/session-isolation.mjs
//
// An isolated interactive session (personal-assistant M2 design §5.3, decision A): a work item's session runs
// with the same isolation form one's steps run with — its own HOME and config dir, an environment built from an
// allowlist (the model credential passed in explicitly), git that can neither push nor fetch — plus what a web
// session needs on top (a real terminal, the web adapter's frames). Nothing the server read from a login shell
// (a GitLab token, for one), nothing of the user's ~/.claude/settings.json, no git credential helper reaches it.
//
// The isolation is a field of the SESSION ROW (`isolation: {kind, home}`), never a spawn-time flag only: every
// spawn path (create, and the LazyRespawn after a restart or an idle suspend) reads it from the row, so a
// respawned session can never come back un-isolated.
//
// Transcripts stay where every session tool looks for them: the isolated config dir's `projects/` is a link to the
// canonical projects root, so resume, heal, the mirror and the structured view work unchanged. What this does NOT
// give is OS-level confidentiality — the session runs as the same OS user. What stands between it and the rest of the
// machine is the CLI's own permission engine run unattended (design §10-4, M2 spec §14): don't-ask mode — anything
// no rule allows is refused on the spot, no prompt ever waits for a human — with a per-session rule set allowing
// edits inside the clone, its tests and local git, and naming network / remote / git-config commands as denied.

import { accessSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, posix, resolve, win32 } from "node:path";
import { BuildStepEnv, ScratchPaths } from "./long-task-isolation.mjs";
import { PathDelimiterFor_ } from "../utils/env-path.mjs";
import { StepProviderEnv } from "./long-task-loader.mjs";
import { ReadLocalProviderConfig } from "./local-provider-credential-store.mjs";
import { IsWin32_ } from "./win32-gate.mjs";
import { ClearWslLeftoversAsync, KillWslSession, MountRootDir, RefreshWslReadiness, WinToWslPath, WslReadiness } from "./wsl-exec.mjs";

/** The model credential of an isolated session: `provider_env` (BuildProviderEnv's), completed with the token the
 *  CLI would read from ~/.claude/settings.json in canon mode — StepProviderEnv, form one's own seam. */
export function IsolatedProviderEnv(ctx, provider_env) {
  return StepProviderEnv(ctx, { BuildProviderEnv: () => ({ ...provider_env }), GetProvider: () => null, ReadLocalProviderConfig });
}

export const ISOLATION_KINDS = Object.freeze(new Set(["standby_work_item"]));

/** The row's isolation when it is a valid one, else null. A malformed value is treated as isolated-but-broken by
 *  the caller (IsolationOf_ throws) — never silently as "not isolated". */
export function IsolationOf(row) {
  const iso = row?.isolation;
  if (iso == null) return null;
  if (typeof iso !== "object" || !ISOLATION_KINDS.has(iso.kind) || typeof iso.home !== "string" || !isAbsolute(iso.home)
    || (iso.cwd != null && iso.cwd !== "workspace") || (iso.exec != null && !IsWslExec_(iso.exec))) {
    throw new Error("the session's isolation record is malformed — refusing to spawn it un-isolated");
  }
  return {
    kind: iso.kind,
    home: resolve(iso.home),
    ...(iso.cwd === "workspace" ? { cwd: "workspace" } : {}),
    ...(iso.exec != null ? { exec: { kind: "wsl", distro: iso.exec.distro, mount_root: iso.exec.mount_root, uid: iso.exec.uid } } : {}),
  };
}

// The row's WSL target (M8): where its CLI runs on a Windows node — decided when the row is created, so every spawn
// and every transcript lookup of that row agree.
function IsWslExec_(x) {
  return x != null && typeof x === "object" && x.kind === "wsl"
    && typeof x.distro === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(x.distro)
    && typeof x.mount_root === "string" && /^\/[^\0]*\/$/.test(x.mount_root)
    && Number.isInteger(x.uid) && x.uid >= 0;
}

/**
 * Where a NEW work-item session runs on this node (M8): null = in place — on Linux/macOS under the OS sandbox, on
 * Windows natively WITHOUT one (the default: the assistant works like sessionDae web itself — install and use, nothing
 * more to set up; the page says the node has no sandbox). {kind: "wsl", …} only when the node's owner opted in
 * (SESSIONDAE_WSL_WORK_ITEMS=1 — never by itself: many machines run WSL for other things, the assistant does not start
 * or occupy theirs). Opted in but not ready → the reason is thrown (never a silent fall back to no sandbox).
 */
export function IsolationExecForNode({ env = process.env } = {}) {
  if (!IsWin32_() || !WslOptedIn(env)) return null;
  const { probe, problem } = WslReadiness();
  if (problem != null) throw new Error(problem);
  return { kind: "wsl", distro: probe.distro, mount_root: probe.mount_root, uid: probe.uid };
}

/** Whether this node's owner opted work-item sessions into WSL (Windows only; M8). */
export function WslOptedIn(env = process.env) {
  return env?.SESSIONDAE_WSL_WORK_ITEMS === "1";
}

/**
 * Asks for the node's WSL readiness without blocking (wsl-exec.mjs RefreshWslReadiness — never rejects): for the
 * callers that can wait BEFORE a spawn path asks WslReadiness for it — the readiness a spawn reads is the cache
 * only, so a cold cache means a spawn that fails with "being checked". Nothing on a node that did not opt in, or
 * is not Windows: its WSL is never started for it.
 */
export async function PrewarmWslReadiness({ env = process.env } = {}) {
  if (!IsWin32_() || !WslOptedIn(env)) return;
  await RefreshWslReadiness();
}

// The sessions whose Linux side this server process ended (or found gone) before a spawn of theirs. Only a process
// of an EARLIER server can leave one: within this one the stop owns the Linux side (pty-manager's asynchronous
// pkill, which a respawn waits for). So the blocking clear before a spawn runs once per session per server process
// — never on every spawn of a live server (review 810 #18). A stop whose own pkill did not run forgets the session
// here, and its next spawn clears the Linux side itself again. A FIRST spawn never clears at all: its session id
// was minted this instant, no CLI ever carried it — nothing of an earlier server can match it (review 810, round 2:
// that first-spawn wsl.exe used to hold the live event loop of every first start, 20 approved work items deep).
const wsl_cleared_ = new Set();
export function ForgetWslSessionCleared(session_id) {
  if (session_id != null) wsl_cleared_.delete(session_id);
}
// The bound of that one blocking clear on a spawn path: a distro that answers ends pkill in a fraction of this; one
// that hangs (or is still booting — then nothing of an earlier server can be alive in it) must not freeze the
// server's event loop for the pkill's full 15 s.
const WSL_SPAWN_CLEAR_MS = 2_000;

/**
 * The clear of a respawning WSL session's Linux leftovers, OFF the event loop (review 810, round 2): the confirmed
 * clear KillWslSession's `wait: true` does on the spawn path, awaited — for the respawn drivers that have an async
 * boundary before they respawn (the kill-then-respawn of a model switch, the boot's auto-respawn). True when the
 * leftovers are confirmed gone (the row is then in wsl_cleared_, its spawn's check passes without blocking); false
 * when they are not — the caller refuses the respawn, exactly as the spawn path would. A row without a WSL target
 * answers true at once. Never throws.
 */
export async function ClearWslLeftoverAsync(row, { clear_wsl_leftover = ClearWslLeftoversAsync, timeout_ms = WSL_SPAWN_CLEAR_MS } = {}) {
  // A malformed isolation record throws out of IsolationOf (the spawn path's own gate — "never silently as not
  // isolated"); here the "Never throws" contract above it wins: the throw is read as "not confirmed" and the
  // caller refuses the respawn with a warn (review 810, round 3 #21 — the async respawn driver used to leave
  // that throw as an unhandledRejection that killed the whole web server).
  let isolation = null;
  try {
    isolation = IsolationOf(row);
  } catch (e) {
    console.warn(`[session-isolation] session ${row?.id ?? "?"}: its isolation record is malformed (${e?.message ?? e}) — a respawn of it is refused until the row is fixed`);
    return false;
  }
  const exec = isolation?.exec;
  if (exec?.kind !== "wsl") return true;
  if (wsl_cleared_.has(row?.id)) return true;
  const ok = await clear_wsl_leftover({ distro: exec.distro, session_id: row?.id, timeout_ms });
  if (ok) wsl_cleared_.add(row?.id);
  else console.warn(`[session-isolation] session ${row?.id}: the Linux side of this session (WSL ${exec.distro}) could not be confirmed ended — a respawn of it is refused until it is`);
  return ok;
}

/** The isolation a work-item session gets on this node, as the page shows it: "os" (Linux/macOS sandbox), "wsl"
 *  (Windows, opted in) or "none" (Windows, native — no OS sandbox; rules, no token in the env, the push check). */
export function NodeSandboxMode({ env = process.env } = {}) {
  if (!IsWin32_()) return "os";
  return WslOptedIn(env) ? "wsl" : "none";
}

/** The settings an isolated session runs with (passed with --settings; review fixes): no hooks from anywhere but
 *  the machine's managed settings, and no transcript cleanup — its projects/ is the user's real one, and the CLI's
 *  default 30-day cleanup would otherwise run against every transcript the user has. */
export const ISOLATED_SESSION_SETTINGS = Object.freeze({ disableAllHooks: true, cleanupPeriodDays: 36500 });
export const IsolatedSettingsPath = (home) => join(resolve(home), "session-settings.json");

/** The permission mode of an isolated session: every "ask" becomes a denial (sessionDae permissions.ts applies it
 *  last, after every rule, so no early return skips it). Also passed as --permission-mode (pty-manager). */
export const ISOLATED_PERMISSION_MODE = "dontAsk";

// Commands an isolated session may run unattended (M2 spec §14). Read-only commands (ls, cat, grep, git status /
// diff / log …) need no rule: the CLI allows them by itself inside the working directories and refuses them
// elsewhere. A prefix rule "x:*" also matches the bare "x"; a compound command runs only when EVERY part is allowed.
// NOTE: tests and builds run the repo's own code — these rules stop the obvious (a push, a curl, an edit outside the
// clone); they are no sandbox. What keeps secrets out is the env allowlist (no token reaches the session) and git
// without push credentials.
export const ISOLATED_BASH_ALLOW = Object.freeze([
  "git add", "git commit", "git status", "git diff", "git log", "git show", "git restore", "git rm", "git mv", "git stash",
  "npm test", "npm t", "npm run test", "npm run lint", "npm run build", "npm run typecheck", "npm run check", "npm run format",
  "node",
  "pytest", "python -m pytest", "python3 -m pytest",
  "go test", "go build", "go vet",
  "cargo test", "cargo build", "cargo check",
  "make test", "make check",
  "mkdir",
]);
// Named as denied although an unmatched command is refused anyway: a deny rule wins over every allow (so
// "node … && curl …" is refused as a whole), and the list states what never runs.
// Without an OS sandbox (a Windows node running natively — NodeSandboxMode "none") the session is the same OS user
// as the server, and the assistant's GitLab token sits in a file it could read (standby-cli's egress token). These
// entries run whatever code they are handed with NOTHING of the repo in between (`node -e`, a pytest conftest), so
// there they are not allowed: what keeps running the repo's code are its own runners (npm test, cargo test …),
// which is the accepted residual risk of D18 (design 2026-12-07 §4.9 "各平台的实际行为") — a repo one trusts.
export const UNSANDBOXED_BASH_REMOVE = Object.freeze(["node", "pytest", "python -m pytest", "python3 -m pytest"]);

/** The command allowlist a session gets: all of it under an OS sandbox, without the direct interpreters when not. */
export function IsolatedBashAllow({ sandboxed = true } = {}) {
  return sandboxed ? ISOLATED_BASH_ALLOW : ISOLATED_BASH_ALLOW.filter((c) => !UNSANDBOXED_BASH_REMOVE.includes(c));
}
export const ISOLATED_BASH_DENY = Object.freeze([
  "git push", "git pull", "git fetch", "git remote", "git config", "git clone", "git submodule", "git credential", "git ls-remote",
  "curl", "wget", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "telnet",
  "npm publish", "npm login", "npm adduser", "npm token",
]);
export const ISOLATED_TOOL_DENY = Object.freeze(["WebFetch", "WebSearch", "EnterPlanMode", "ExitPlanMode"]);
// EnterPlanMode / ExitPlanMode (review fix): entering plan mode switches the session OUT of don't-ask mode — every
// later "ask" would become a real dialog waiting for a human, and ExitPlanMode always asks.

/**
 * Whether this node can run the work-item sandbox, or why not (pure but for the PATH probe): Linux needs bubblewrap
 * and socat on PATH, macOS sandbox-exec; Windows has no sandbox (M8 decides its boundary) → null there. A missing
 * tool fails the spawn with this reason — never a session that starts unsandboxed or exits without a word.
 */
// A tool counts only when it can be RUN (s53 verification: a non-executable /usr/local/bin/rg was picked, and the CLI's
// sandbox then refused it as "not found").
const Executable_ = (p) => {
  try {
    accessSync(p, fsConstants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

export function SandboxMissing({ platform = process.platform, path = process.env.PATH ?? "", exists = Executable_ } = {}) {
  if (platform === "win32") return null;
  const dirs = String(path).split(PathDelimiterFor_(platform)).filter(Boolean);
  const on_path = (name) => dirs.some((d) => exists(join(d, name)));
  // ripgrep too (s53 sandbox verification, 2026-12-11): the CLI's sandbox checks for rg, and the compiled build's own
  // copy is not there — the sandbox is given the node's rg (SandboxRipgrep below).
  if (platform === "darwin") {
    if (!exists("/usr/bin/sandbox-exec")) return "the work-item sandbox needs /usr/bin/sandbox-exec (macOS)";
    return on_path("rg") ? null : "the work-item sandbox needs ripgrep (rg) on this node (brew install ripgrep)";
  }
  const missing = ["bwrap", "socat", "rg"].filter((n) => !on_path(n));
  return missing.length === 0 ? null : `the work-item sandbox needs ${missing.join(", ")} on this node (apt install bubblewrap socat ripgrep)`;
}

/** The node's ripgrep for the sandbox (the first `rg` on PATH, absolute), or null. */
export function SandboxRipgrep({ platform = process.platform, path = process.env.PATH ?? "", exists = Executable_ } = {}) {
  if (platform === "win32") return null;
  for (const d of String(path).split(PathDelimiterFor_(platform)).filter(Boolean)) {
    const p = join(d, "rg");
    if (isAbsolute(p) && exists(p)) return p;
  }
  return null;
}

// The probe the spawn paths use; tests that spawn isolated rows on a node without bubblewrap swap it (never production).
let sandbox_probe_ = () => SandboxMissing();
export function SetSandboxProbeForTests(fn) {
  sandbox_probe_ = typeof fn === "function" ? fn : () => SandboxMissing();
}

/**
 * The CLI's temp dir on Linux: a short link under /tmp to the session HOME's tmp (s53 sandbox verification,
 * 2026-12-11). The sandbox's network bridge listens on "<os.tmpdir()>/claude-socks-<16 hex>.sock" — 35 characters
 * past the temp dir — and Linux caps a socket path at 107 bytes: a work item's home/tmp under the data dir is too deep
 * (112 there), socat refuses the path and the sandbox never starts. The link gives the name only; the files stay in
 * the work item's directory. Deterministic per HOME (a respawn reuses it), per user (uid in the name). Other
 * platforms: null — macOS's sandbox has no socket bridge, Windows no sandbox.
 */
let sandbox_tmp_base_ = "/tmp";
/** Tests: where the links go (null = /tmp) — a suite never leaves links in the machine's /tmp. */
export function SetSandboxTmpBaseForTests(dir) {
  sandbox_tmp_base_ = typeof dir === "string" && dir !== "" ? dir : "/tmp";
}

export function SandboxTmpLink(home, { platform = process.platform, uid = process.getuid?.() ?? 0, base = sandbox_tmp_base_ } = {}) {
  if (platform !== "linux" || typeof home !== "string" || home === "") return null;
  const tag = createHash("sha256").update(resolve(home)).digest("hex").slice(0, 12);
  return `${base}/fcsa-${uid}-${tag}`;
}

/**
 * Creates (or keeps) SandboxTmpLink(home) → `target`. /tmp is shared: anything there that is not this user's own
 * symlink refuses the spawn (someone else's entry cannot be trusted nor removed); this user's link to another target
 * is replaced. A race that creates the name first makes symlinkSync throw — the spawn fails, never follows it.
 */
export function EnsureSandboxTmpLink(link, target, { uid = process.getuid?.() ?? 0 } = {}) {
  let st = null;
  try { st = lstatSync(link); } catch (e) { if (e?.code !== "ENOENT") throw e; }
  if (st != null) {
    if (!st.isSymbolicLink() || st.uid !== uid) throw new Error(`refusing the sandbox temp link ${link}: it is not this user's link`);
    if (readlinkSync(link) === target) return link;
    rmSync(link, { force: true });
  }
  symlinkSync(target, link);
  return link;
}

// Home-directory files that hold credentials or the owner's own configuration — never readable by a sandboxed command.
const HOME_SECRETS = Object.freeze([".ssh", ".gnupg", ".claude", ".config", ".netrc", ".git-credentials", ".gitlab-token", ".zshrc", ".bashrc", ".profile", ".bash_profile", ".npmrc", ".pypirc", ".docker", ".kube", ".aws"]);

/**
 * The OS sandbox of an isolated session (review fix, security — the owner chose sessionDae's sandbox): the permission
 * rules only see a command's first words, while tests and builds run the repo's own code. Every Bash command of the
 * session runs sandboxed (Linux: bubblewrap; macOS: seatbelt) — no network, writes only into the clone, the session
 * HOME and its tmp; nothing readable under the server's data dir (every other session, the assistant's secrets,
 * mirrors and log) or the real HOME's credentials — except the clone, the session HOME and the attachments. If the
 * sandbox cannot start (missing bubblewrap/socat, unsupported platform), the CLI exits at once (failIfUnavailable):
 * a work item fails visibly, it never runs unsandboxed. Bubblewrap takes no globs: every path is absolute.
 */
export function IsolatedSandbox({ workspace, home, real_home = null, data_dir = null, attachments_dir = null, ripgrep = null, posix_paths = false }) {
  // posix_paths: the paths are the WSL side's (M8) — resolved as POSIX paths whatever the server's platform.
  const P = posix_paths ? posix : { isAbsolute, resolve, join };
  const abs = (p) => (typeof p === "string" && P.isAbsolute(p) ? P.resolve(p) : null);
  const clone = abs(workspace);
  const h = abs(home);
  const keep = [clone, h, abs(attachments_dir)].filter((x) => x != null);
  const deny = [
    abs(data_dir),
    ...(abs(real_home) != null ? HOME_SECRETS.map((f) => P.join(abs(real_home), f)) : []),
  ].filter((x) => x != null);
  return {
    enabled: true,
    failIfUnavailable: true,
    ...(typeof ripgrep === "string" && P.isAbsolute(ripgrep) ? { ripgrep: { command: ripgrep } } : {}),
    allowUnsandboxedCommands: false,
    network: { allowedDomains: [] },
    filesystem: {
      allowWrite: [clone, h].filter((x) => x != null),
      denyRead: [...new Set(deny)],
      allowRead: [...new Set(keep)],
    },
  };
}

const GLOB_META_RE = /[*?[\]{}!\\]/;

/**
 * An absolute path as a permission-rule root: "//" + its POSIX form (the CLI's convention: "//" = the filesystem
 * root; on Windows "//c/…" = C:\…). Throws on a path a glob would misread or the filesystem root — never a rule
 * wider than the clone.
 */
export function RuleRootOf_(abs, platform = process.platform) {
  const P = platform === "win32" ? win32 : posix;
  if (typeof abs !== "string" || !P.isAbsolute(abs)) throw new Error("the isolated session's workspace must be an absolute path");
  let p = P.resolve(abs);
  if (platform === "win32") {
    const m = /^([A-Za-z]):\\(.*)$/.exec(p);
    if (m == null) throw new Error(`refusing a permission rule for ${abs}: not a drive path`);
    p = `/${m[1].toLowerCase()}/${m[2].split("\\").join("/")}`;
  }
  p = p.replace(/\/+$/, "");
  if (p === "" || p === "/" || (platform === "win32" && /^\/[a-z]$/.test(p))) throw new Error("refusing a permission rule rooted at a filesystem root");
  if (GLOB_META_RE.test(p)) throw new Error(`refusing a permission rule for ${abs}: the path has glob characters`);
  return `/${p}`;
}

/**
 * The permission block of an isolated session's settings: don't-ask mode, edits allowed inside `workspace` (the
 * clone; an Edit rule covers every file-editing tool), the command allowlist, the denylist. No workspace → no edit
 * rule (every edit refused) — never a rule wider than the clone. `sandboxed` false (no OS sandbox under the
 * session): the allowlist without its direct interpreters (UNSANDBOXED_BASH_REMOVE).
 */
export function IsolatedPermissions({ workspace = null, platform = process.platform, sandboxed = true } = {}) {
  const allow = [];
  if (workspace != null) allow.push(`Edit(${RuleRootOf_(workspace, platform)}/**)`);
  for (const c of IsolatedBashAllow({ sandboxed })) allow.push(`Bash(${c}:*)`);
  const deny = [...ISOLATED_TOOL_DENY];
  for (const c of ISOLATED_BASH_DENY) deny.push(`Bash(${c}:*)`);
  return { defaultMode: ISOLATED_PERMISSION_MODE, allow, deny };
}

/** The whole settings file of an isolated session. */
export function IsolatedSessionSettings({ workspace = null, platform = process.platform, sandbox = null } = {}) {
  // The OS sandbox (Linux/macOS): sessionDae's sandbox does not run on Windows — there the session keeps the rule-based
  // policy alone (personal-assistant M8 decides Windows' boundary), without the commands that run any code handed
  // to them (UNSANDBOXED_BASH_REMOVE): the session could read the assistant's token file from the disk.
  const sandboxed = platform !== "win32";
  return {
    ...ISOLATED_SESSION_SETTINGS,
    permissions: IsolatedPermissions({ workspace, platform, sandboxed }),
    ...(sandbox != null && platform !== "win32" ? { sandbox } : {}),
  };
}

// One directory of the isolated config dir, linked to the real one. Idempotent; a stale link is replaced. NEVER
// deletes a real directory with content (review fix: a malformed row pointing home at the user's HOME would have
// removed every transcript) — an empty one is replaced, anything else refuses the spawn.
function LinkDir_(link, target, platform) {
  const t = resolve(target);
  mkdirSync(t, { recursive: true });
  if (resolve(link) === t) throw new Error(`refusing to isolate: ${link} IS the real directory`);
  let st = null;
  try { st = lstatSync(link); } catch { st = null; }
  if (st != null) {
    if (st.isSymbolicLink()) {
      if (resolve(readlinkSync(link)) === t) return;
      rmSync(link, { force: true });
    } else if (st.isDirectory()) {
      if (readdirSync(link).length > 0) throw new Error(`refusing to replace ${link}: a real directory with content`);
      rmdirSync(link);
    } else {
      throw new Error(`refusing to replace ${link}: not a link`);
    }
  }
  symlinkSync(t, link, platform === "win32" ? "junction" : "dir");
}

/**
 * The isolated HOME, (re)built before every spawn: its config dir, temp dir, its settings file, and two links into
 * the real config dir — `projects/` (transcripts where the session tools look) and `session-state/` (the CLI's
 * state file the server's scanner reconciles status from). Returns the scratch paths.
 */
export function PrepareIsolatedHome(home, { canonical_projects_root, canonical_session_state_dir = null, workspace = null, platform = process.platform, sandbox_paths = null, wsl = null }) {
  // Computed first: a workspace no rule can express fails the spawn before anything is touched.
  // wsl (M8): the session's CLI runs in WSL — the settings speak the WSL side's paths (the clone, HOME and
  // attachments through the mount), the rules are POSIX ones, and the sandbox denies the WHOLE Windows mount
  // (every drive: the data dir, the owner's HOME, everything) plus the WSL user's secrets — the clone, the session
  // HOME and the attachments excepted. Stricter than a Linux node, where only the data dir and HOME secrets are denied.
  let sandbox;
  let settings;
  if (wsl != null) {
    const W = (p) => (typeof p === "string" && p !== "" ? WinToWslPath(p, wsl.mount_root) : null);
    sandbox = IsolatedSandbox({ workspace: W(workspace), home: W(home), real_home: wsl.linux_home, data_dir: MountRootDir(wsl.mount_root), attachments_dir: W(sandbox_paths?.attachments_dir), ripgrep: wsl.rg, posix_paths: true });
    settings = IsolatedSessionSettings({ workspace: W(workspace), platform: "linux", sandbox });
  } else {
    sandbox = sandbox_paths != null ? IsolatedSandbox({ workspace, home, ...sandbox_paths }) : null;
    settings = IsolatedSessionSettings({ workspace, platform, sandbox });
  }
  const p = ScratchPaths(home);
  for (const dir of [p.home, p.config_dir, p.tmp]) mkdirSync(dir, { recursive: true });
  // The sandbox's sockets need a short temp dir (SandboxTmpLink); BuildIsolatedSessionEnv points TMPDIR at it.
  // In WSL the launcher makes its own (wsl-exec.mjs WslTmpDir — a Linux dir: no unix socket on the Windows mount).
  const tmp_link = sandbox != null && wsl == null ? SandboxTmpLink(home, { platform }) : null;
  if (tmp_link != null) EnsureSandboxTmpLink(tmp_link, resolve(p.tmp));
  if (wsl != null && workspace != null) {
    // WSL (M8): the CLI names its transcript dir after ITS cwd (/mnt/c/… → "-mnt-c-…"); the server looks under the
    // Windows one ("C--…"). projects/ is a real dir holding exactly that one name, linked to the server's dir: the
    // CLI writes where every server lookup (resume, heal, mirror, import) already looks — no lookup changes.
    WslProjectsDir_(join(p.config_dir, "projects"), canonical_projects_root, { workspace, mount_root: wsl.mount_root });
  } else {
    LinkDir_(join(p.config_dir, "projects"), canonical_projects_root, platform);
  }
  if (canonical_session_state_dir != null) LinkDir_(join(p.config_dir, "session-state"), canonical_session_state_dir, platform);
  writeFileSync(IsolatedSettingsPath(home), `${JSON.stringify(settings, null, 2)}\n`);
  return p;
}

// The CLI's project-dir name for a cwd (sessionDae sanitizePath): non-alphanumerics → "-". Past 200 characters the CLI
// appends a hash the server cannot compute — refused (a work-item path is ~80 characters).
export function CliProjectKey_(cwd) {
  const k = String(cwd).replace(/[^a-zA-Z0-9]/g, "-");
  if (k.length > 200) throw new Error(`the session's path is too long for a predictable transcript dir (${k.length} > 200)`);
  return k;
}

function WslProjectsDir_(projects_dir, canonical_projects_root, { workspace, mount_root }) {
  const win_key = CliProjectKey_(resolve(workspace));
  const wsl_key = CliProjectKey_(WinToWslPath(resolve(workspace), mount_root));
  // A projects/ that is still the whole-root link (a home prepared the other way) is replaced by the real dir —
  // the link only, never what it points at.
  let st = null;
  try { st = lstatSync(projects_dir); } catch { st = null; }
  if (st != null && st.isSymbolicLink()) rmSync(projects_dir, { force: true });
  mkdirSync(projects_dir, { recursive: true });
  LinkDir_(join(projects_dir, wsl_key), join(resolve(canonical_projects_root), win_key), "win32");
}

/**
 * The environment of an isolated interactive session. `provider_env` must already carry the model credential
 * (StepProviderEnv — the CLI will not read ~/.claude/settings.json for it). The web adapter's own variables are
 * set last: a real terminal, the 9998/9999 frames, the models cache; the sessionDae web mouse/fullscreen policy is
 * applied by the caller like for every session.
 */
export function BuildIsolatedSessionEnv({
  isolation,
  provider_env = {},
  model = null,
  cli_dir,
  models_cache_path = null,
  base_env = process.env,
  platform = process.platform,
}) {
  const env = BuildStepEnv({ home: isolation.home, provider_env, model, base_env, platform });
  const delimiter = PathDelimiterFor_(platform);
  if (cli_dir && !String(env.PATH ?? "").split(delimiter).includes(cli_dir)) {
    env.PATH = env.PATH ? `${cli_dir}${delimiter}${env.PATH}` : cli_dir;
  }
  env.TERM = "xterm-256color";
  env.FORCE_COLOR = "1";
  env.COLORTERM = "truecolor";
  env.SESSIONDAE_NO_RESOLVE_CWD = "1";
  env.CLAUDE_CODE_SIMPLE = "0";
  env.SESSIONDAE_WEB = "1";
  // Linux: the short link PrepareIsolatedHome made (the sandbox's socket paths); same files, shorter name.
  const tmp_link = SandboxTmpLink(isolation.home, { platform });
  if (tmp_link != null) env.TMPDIR = env.TEMP = env.TMP = tmp_link;
  if (models_cache_path) env.SESSIONDAE_MODELS_CACHE = isAbsolute(models_cache_path) ? models_cache_path : resolve(models_cache_path);
  return WithoutInstanceTokens_(env);
}

// The two tokens an isolated session's environment never carries — wherever that environment came from (the step
// environment above, a spawn path's provider environment): defense in depth, every path strips them itself.
//   - SESSIONDAE_DISPATCH_TOKEN: a work item's session never dispatches (F7) and never holds the dispatch token.
//   - SESSIONDAE_LOCAL_TOKEN: never the instance local token (rebase onto main 2026-12-14: InjectLocalToken_ puts it in
//     provider_env for every sessionDae session) — with it a repo's code, run unsandboxed on a Windows node, could drive
//     this web server.
function WithoutInstanceTokens_(env) {
  delete env.SESSIONDAE_DISPATCH_TOKEN;
  delete env.SESSIONDAE_LOCAL_TOKEN;
  return env;
}

/** The --add-dir set of an isolated session: its workspace and attachments — never the user's HOME. */
export function IsolatedAddDirs({ workspace, attachments_dir }) {
  const out = [];
  for (const d of [workspace, attachments_dir]) {
    if (!d) continue;
    const r = resolve(d);
    if (!out.includes(r)) out.push(r);
  }
  return out;
}


/**
 * What a spawn path (create or respawn) passes to the PTY for `row`: `{isolation, provider_env}`. A row without
 * isolation gets `{isolation: null}` and its provider_env back untouched. An isolated one gets its HOME (re)built
 * and the model credential the CLI would otherwise take from ~/.claude/settings.json (StepProviderEnv — the same
 * seam form one's steps take). Throws on a malformed isolation record: the caller's spawn fails visibly instead of
 * starting the session un-isolated.
 */
export function IsolatedSpawnInputs(ctx, row, provider_env, { canonical_projects_root, canonical_session_state_dir = null, step_provider_env = IsolatedProviderEnv, kill_wsl_session = KillWslSession, first_spawn = false } = {}) {
  const isolation = IsolationOf(row);
  if (isolation == null) return { isolation: null, provider_env };
  // Lazy: only an isolated row needs (and may compute) the canonical directories. The session-state dir is the one
  // the server's scanner reads (session-state-scanner.mjs GetHome_).
  const lazy = (v) => (typeof v === "function" ? v() : v);
  const state_dir = lazy(canonical_session_state_dir) ?? join(ctx?.config?.effective_home || process.env.HOME || homedir(), ".claude", "session-state");
  const attachments_dir = typeof row?.attachments_dir === "string" ? row.attachments_dir : null;
  const workspace = typeof row?.workspace === "string" && row.workspace !== "" ? row.workspace : null;
  // Windows (M8): a row the owner's WSL opt-in created runs in WSL under the Linux sandbox. Every other Windows row
  // runs natively — no OS sandbox (Windows has none sessionDae can use); the rules, the env without a token, the push
  // check still apply, and the page says the node has no sandbox (NodeSandboxMode). The row decides, never the node's
  // current switch: a WSL row whose WSL went away fails visibly instead of starting unsandboxed.
  // `exec` null = not a WSL row: in place, under the OS sandbox where there is one.
  let exec = null;
  if (IsWin32_() && isolation.exec?.kind === "wsl") {
    const { probe, problem } = WslReadiness({ distro: isolation.exec.distro });
    if (problem != null) throw new Error(problem);
    // The row's paths (its transcript key) were made with the row's mount root: a changed one is a changed node.
    if (probe.mount_root !== isolation.exec.mount_root) throw new Error(`the WSL mount root changed (${isolation.exec.mount_root} → ${probe.mount_root}) — refusing to start the session with paths that no longer match`);
    exec = { ...isolation.exec, cli: probe.cli, linux_home: probe.home, rg: probe.tools?.rg ?? null };
    // A Linux process of this session left by an earlier server (a crash, a killed wsl.exe) goes first: two CLIs on
    // one session must never run. Once per session per server process (wsl_cleared_), bounded (WSL_SPAWN_CLEAR_MS),
    // and WAITED for (wsl-exec KillWslSession wait: true): the pkill having been sent is not the old CLI being gone.
    // Not confirmed gone — the pkill did not run, or a process was still listed at the bound — the spawn is refused:
    // the old CLI may still be writing in the clone and the transcript. The failure is said out loud; the session
    // stays out of wsl_cleared_, so the next spawn attempt clears its Linux side again.
    // A FIRST spawn (first_spawn: the row was created inside this very spawn — its id minted moments ago) skips the
    // clear: no CLI ever carried this id, nothing of an earlier server can match it, and the wsl.exe of the clear
    // no longer holds the live event loop of every first start (review 810, round 2). The async respawn drivers
    // pre-clear instead (ClearWslLeftoverAsync) — their LazyRespawn then finds the row in wsl_cleared_ already.
    if (!first_spawn && !wsl_cleared_.has(row?.id)) {
      if (!kill_wsl_session({ distro: exec.distro, session_id: row?.id, wait: true, timeout_ms: WSL_SPAWN_CLEAR_MS })) {
        console.warn(`[session-isolation] session ${row?.id}: the Linux side of this session (WSL ${exec.distro}) could not be confirmed ended — not starting a second CLI on it`);
        throw new Error(`the Linux side of session ${row?.id} (WSL ${exec.distro}) could not be confirmed ended — refusing to start another CLI on this session; try again`);
      }
      wsl_cleared_.add(row?.id);
    }
  } else {
    // No sandbox, no session (review fix, security): a node without bubblewrap/socat fails the spawn visibly.
    const missing = sandbox_probe_();
    if (missing != null) throw new Error(missing);
  }
  // The HOME is (re)built on every path (review 810 #34: one call, one environment — the difference between the two
  // execution modes is only what PrepareIsolatedHome is told). The edit rule's root is the ROW's workspace (the
  // clone), never the spawn cwd. Without WSL the OS sandbox's paths (review fix, security): the server's data dir
  // and the real HOME are the deny roots.
  PrepareIsolatedHome(isolation.home, {
    canonical_projects_root: lazy(canonical_projects_root),
    canonical_session_state_dir: state_dir,
    workspace,
    platform: exec != null ? "win32" : process.platform,
    sandbox_paths: exec != null
      ? { attachments_dir }
      : {
        real_home: ctx?.config?.effective_home || process.env.HOME || homedir(),
        data_dir: ctx?.config?.data_dir ?? null,
        attachments_dir,
        ripgrep: SandboxRipgrep(),
      },
    ...(exec != null ? { wsl: exec } : {}),
  });
  const env = WithoutInstanceTokens_({ ...step_provider_env(ctx, provider_env) });
  return { isolation: exec != null ? { ...isolation, exec } : isolation, provider_env: env };
}
