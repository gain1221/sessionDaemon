// web/server/services/standby-gitlab-egress.mjs — the personal assistant's ONLY way out to GitLab (M2 design §6).
//
// Everything the assistant publishes in the owner's name goes through here, and only these things exist:
//   - push one sa/* branch (no force) to the repo's remote — from the server-owned MIRROR, never from the worker's
//     clone: the branch is fetched from the clone into the mirror first (no force), then checked to grow from the
//     plan's baseline and to carry commits, then pushed. The token rides ONLY this git call's environment as an
//     http.extraHeader (never argv, never a config file); an SSH remote pushes with the server user's own keys;
//   - open an issue — only when the approved plan asked for one;
//   - open a Draft MR against the project's default branch (`Closes #N` when the plan's issue was opened).
// Merge, approve, auto-merge, branch protection, deleting or force-pushing a branch, project settings: none of
// them is a function here or in the client (standby-gitlab.mjs) — they cannot be called, not "checked and refused".
//
// Every text written in the owner's name is neutralized (§6.3): HTML comments and invisible characters stripped,
// every line start escaped (quick actions like /merge never run), @mentions and closing keywords defused (only the
// egress's own `Closes #N` may close anything), and a footer says the assistant wrote it. Every step is idempotent
// (§6.4): an existing remote branch at the same commit is not re-pushed, the issue and the MR are found again by
// the hidden marker <!-- sa:wi=<work item> --> before anything is created. The writes done are returned for the
// ledger (gitlab_write_recorded), including the ones done before a later step failed.
//
// Note what this cannot do: the worker session runs as the same OS user and could read the token file. The token
// stays out of its environment and configuration (session-isolation.mjs); its permission prompts guard the rest.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CreateGitlabClient, GitlabApiError } from "./standby-gitlab.mjs";
import { RedactText } from "./standby-redact.mjs";
import { AddressHost, EGRESS_GIT_FLAGS, EnsureEmptyGitConfig, GitAuthConfig, IsolatedGitEnv, IsTokenAddress } from "./standby-egress-auth.mjs";
import { GitConfigFingerprint, ReadGitBaseline } from "./standby-workitems.mjs";
import { LiveAgentConfig } from "./standby-paths.mjs";
// review 811 #14: the text rules live in standby-egress-text.mjs now; re-exported here so the
// egress's long-standing importers (loader, reader, views, the tests) keep their one import.
import {
  HasClosingReference,
  NeutralizeBlock,
  NeutralizeInline,
  ExactRefSha,
  WorkItemMarker,
  FollowUpMarker,
  DropStaleDeliveryClaims,
  BuildFollowUpNote,
  BuildIssueText,
  BuildMrText,
} from "./standby-egress-text.mjs";
export {
  HasClosingReference,
  NeutralizeBlock,
  NeutralizeInline,
  ExactRefSha,
  WorkItemMarker,
  FollowUpMarker,
  DropStaleDeliveryClaims,
  BuildFollowUpNote,
  BuildIssueText,
  BuildMrText,
};

export const SA_BRANCH_RE = /^sa\/[0-9a-z][0-9a-z-]{0,100}$/;
const GIT_FLAGS = EGRESS_GIT_FLAGS; // one table with the mirror fetch (standby-egress-auth.mjs)
const GIT_TIMEOUT_MS = 300_000;
// The token backstop reads what the push would carry in batches of at most this many bytes; an object larger than
// a batch is read alone, and one whose answer could not fit git's output buffer at all is refused by name before
// anything is read (OversizedObjectText_): nothing is ever cut and taken for whole.
const OBJECT_SCAN_BATCH_BYTES = 8 * 1024 * 1024;
// RealGit_'s output buffer (execFile's maxBuffer), and what cat-file --batch adds around an object ("<oid> <type>
// <size>\n" before, "\n" after): an object this close to the buffer cannot be read whole either.
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const OBJECT_HEADROOM_BYTES = 4096;
const OID_RE = /^[0-9a-f]{40,64}$/;
// The environment git needs and nothing more: PATH, the platform's system variables, temp and locale.
const MINIMAL_ENV_KEYS = new Set(["path", "systemroot", "windir", "comspec", "pathext", "temp", "tmp", "tmpdir", "lang", "lc_all", "home", "userprofile"]);
function MinimalEnv_(base_env) {
  const out = {};
  for (const [k, v] of Object.entries(base_env ?? {})) if (MINIMAL_ENV_KEYS.has(k.toLowerCase())) out[k] = v;
  return out;
}

/** A typed egress failure. `permanent` ones go to the owner at once; the rest retry on the backoff. */
export class EgressError extends Error {
  constructor(code, message, { permanent = false } = {}) {
    super(message);
    this.name = "EgressError";
    this.code = code;
    this.permanent = permanent;
  }
}

/** One place that decides what an error means (CLAUDE.md: 集中错误映射). → {code, permanent, message}. */
export function ClassifyEgressError(e) {
  const message = RedactText(String(e?.message ?? e)).slice(0, 400);
  if (e instanceof EgressError) return { code: e.code, permanent: e.permanent, message };
  if (e instanceof GitlabApiError) {
    if (e.code === "gitlab_auth") return { code: "auth", permanent: true, message: `GitLab rejected the owner's token — replace it, then retry (${message})` };
    if (e.code === "gitlab_forbidden") return { code: "forbidden", permanent: true, message };
    if (e.code === "gitlab_config") return { code: "config", permanent: true, message };
    if (e.code === "gitlab_rate_limit" || e.code === "gitlab_network") return { code: "transient", permanent: false, message };
    // 409 (an MR for the branch appeared meanwhile) retries: the next round finds it by the marker.
    if (e.code === "gitlab_http" && (e.status == null || e.status >= 500 || e.status === 409)) return { code: "transient", permanent: false, message };
    return { code: "rejected", permanent: true, message };
  }
  return { code: "transient", permanent: false, message };
}

// ---- git (array args, a hard timeout, an explicit env, redacted errors) ---------------------------------------------

// `input` (a git that reads object ids from stdin), `buffer` (the output as raw bytes — a scan over file
// contents must not pass through a text decoding).
function RealGit_(args, { cwd, env, timeout_ms = GIT_TIMEOUT_MS, input = undefined, buffer = false }) {
  return new Promise((resolve) => {
    const child = execFile("git", args, { cwd, env, timeout: timeout_ms, maxBuffer: GIT_MAX_BUFFER_BYTES, windowsHide: true, encoding: buffer ? null : "utf8" }, (err, stdout, stderr) => {
      // Output past maxBuffer is CUT (the process is killed and what was read so far is returned): a caller that
      // checks a text for something must know it did not see all of it (review fix).
      const truncated = err != null && err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: stdout ?? (buffer ? Buffer.alloc(0) : ""), stderr: RedactText(String(stderr ?? "")).slice(0, 2000), truncated });
    });
    if (input != null) {
      // A git that exited before reading (a bad object, a full disk) fails through its exit code, not here.
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    }
  });
}

// The isolated git env, the host / header rule and the token's config entries live in standby-egress-auth.mjs
// (shared with the mirror fetch): IsolatedGitEnv, AddressHost and GitAuthConfig are used under their own names.

// What git's own words say about a failed remote call (review fix: matching "401|403" anywhere hit host names and
// paths). One map: the token itself refused → auth; this account / branch / hook refused → forbidden (the owner
// fixes rights, never a token hold); a remote without push options → push_options; anything else is the network.
const GIT_AUTH_RE = /authentication failed|http basic: access denied|could not read username|invalid username or password|returned error: 401\b/i;
const GIT_FORBIDDEN_RE = /returned error: 403\b|not allowed to push|you are not allowed|protected branch|pre-receive hook declined|permission denied/i;
const GIT_REJECTED_RE = /\[rejected\]|non-fast-forward|fetch first/i;
// git send-pack's own message when the server did not advertise the push-options capability.
const GIT_PUSH_OPTIONS_RE = /does not support (?:--)?push options/i;
export function GitRemoteFailure(stderr, what) {
  const text = String(stderr ?? "").trim().slice(0, 300);
  if (GIT_REJECTED_RE.test(text)) return new EgressError("rejected", `${what}: ${text}`, { permanent: true });
  // A configuration the retry cannot change: this used to be read as the network and retried for an hour. The egress
  // sends `-o ci.skip` so a push in the owner's name does not run the project's CI; a remote that cannot take it is
  // refused for good. The fix comes before git's words: the owner reads this text cut at 200 characters (the
  // wi_deliver_failed approval's error).
  if (GIT_PUSH_OPTIONS_RE.test(text)) {
    return new EgressError("push_options", `${what}: the remote takes no git push options. Fix: set delivery.ci to "run" for this repo (the push then sends no -o ci.skip), or use a GitLab that takes them — retrying alone will not help (${text})`, { permanent: true });
  }
  if (GIT_AUTH_RE.test(text)) return new EgressError("auth", `${what}: ${text}`, { permanent: true });
  if (GIT_FORBIDDEN_RE.test(text)) return new EgressError("forbidden", `${what}: ${text}`, { permanent: true });
  return new EgressError("transient", `${what}: ${text}`, { permanent: false });
}

export function ReadEgressToken(paths, egress) {
  let text;
  try {
    text = readFileSync(paths.secret(egress.token_secret), "utf8");
  } catch (e) {
    throw new EgressError("config", `cannot read the owner's GitLab token secrets/${egress.token_secret} (${e.code ?? e.message})`, { permanent: true });
  }
  const token = text.trim();
  if (token === "") throw new EgressError("config", `secrets/${egress.token_secret} is empty`, { permanent: true });
  return token;
}

/** A short, one-way name for a token (what the log keeps to tell "the same token" from "a replaced one"). */
export const TokenFingerprint_ = (token) => createHash("sha256").update(String(token)).digest("hex").slice(0, 12);

export const EGRESS_HEALTH_EVERY_MS = 12 * 60 * 60 * 1000;
// No two health asks closer than this, whatever changed (review fix: an unreachable GitLab with a changed token file
// was asked on every tick).
export const EGRESS_HEALTH_MIN_GAP_MS = 60 * 1000;
// After an ask GitLab did not answer, the next one waits EGRESS_HEALTH_MIN_GAP_MS, then twice as long each time,
// up to this (HealthCheck).
export const EGRESS_HEALTH_BACKOFF_MAX_MS = 30 * 60 * 1000;
export const TOKEN_EXPIRY_WARN_MS = 7 * 24 * 60 * 60 * 1000;

/** Where a repo's deliveries are pushed: its delivery.push_remote when configured, else its remote. */
export const PushTarget = (repo_cfg) => repo_cfg?.delivery?.push_remote ?? repo_cfg?.remote ?? null;

/**
 * The coordinator's stage-time check (deliver_work_item), over a getter for the runtime's egress: null = the repo can
 * be delivered, a string = why not. NotDeliverable's null MEANS deliverable — never coalesce it into a refusal (the
 * M2.5 real test found `egress?.NotDeliverable(repo) ?? "not wired"` refusing every delivery).
 */
export function DeliverableCheck(get_egress) {
  return (repo) => {
    let eg = null;
    try { eg = get_egress(); } catch { eg = null; }
    if (eg == null || typeof eg.NotDeliverable !== "function") return "the GitLab egress is not wired on this instance";
    try {
      return eg.NotDeliverable(repo);
    } catch {
      return "the GitLab egress configuration is not readable";
    }
  };
}

// ---- the egress ------------------------------------------------------------------------------------------------------

export function CreateGitlabEgress({
  paths,
  agent_config,
  make_client = (opts) => CreateGitlabClient(opts),
  git = RealGit_,
  base_env = process.env,
}) {
  const Cfg_ = () => LiveAgentConfig(agent_config);

  /** Is this repo deliverable at all (the coordinator's stage-time check)? → null | a reason. */
  function NotDeliverable(repo) {
    const eg = Cfg_().egress?.gitlab ?? null;
    if (eg == null) return "this agent has no GitLab egress configured (egress.gitlab)";
    if (eg.projects?.[repo] == null) return `repo ${repo} has no GitLab project in egress.gitlab.projects`;
    return null;
  }

  // One delivery per work item at a time (review fix): an intent that timed out leaves its call running; the retry
  // awaits THAT call instead of starting a second one (two CreateIssue calls would make two issues).
  const delivering = new Map();
  function Deliver(args) {
    const id = args?.wi?.work_item_id;
    const running = delivering.get(id);
    if (running != null) return running;
    const p = DeliverOnce_(args).finally(() => delivering.delete(id));
    delivering.set(id, p);
    return p;
  }

  // The checks both ways out share (review fix: the delivery and the follow-up's branch sync asked them separately):
  // the repo is deliverable, still whitelisted, and its push address is the egress's own GitLab.
  // → {ok: true, eg, project, repo_cfg, push_to} | {ok: false, reason} — each caller words its own error shape.
  function EgressTarget_(wi) {
    const why = NotDeliverable(wi.repo);
    if (why != null) return { ok: false, reason: why };
    const cfg = Cfg_();
    const eg = cfg.egress.gitlab;
    const project = eg.projects[wi.repo];
    const repo_cfg = (cfg.repos ?? []).find((r) => r.repo === wi.repo) ?? null;
    if (repo_cfg == null) return { ok: false, reason: `repo ${wi.repo} is no longer in the agent's whitelist` };
    const push_to = PushTarget(repo_cfg);
    // The token goes only to the egress's own GitLab (review fix): a push target on another host is a config error.
    if (AddressHost(push_to) == null || AddressHost(push_to) !== AddressHost(eg.base_url)) {
      return { ok: false, reason: `the push address of ${wi.repo} is not on ${eg.base_url}` };
    }
    // …and an https push address on the host's OTHER port would not get the token at all (review fix: the port rule
    // the header is attached by — IsTokenAddress — asked up front, as a config error instead of a git call that
    // fails as "auth" later). Left alone: a plain http address (a loopback development setup pushes without the
    // token, as before) and an ssh / scp-style address (the server user's own keys).
    if (/^https:\/\//i.test(push_to) && !IsTokenAddress(push_to, eg.base_url)) {
      return { ok: false, reason: `the push address of ${wi.repo} (${push_to}) is not on ${eg.base_url} — the owner's token would not be sent there` };
    }
    return { ok: true, eg, project, repo_cfg, push_to };
  }

  // git for one way out: in the server-owned MIRROR with the isolated local env (`local_env`, the default of G) and
  // the network env that carries the owner's token (`net_env` — the remote calls only). `clone_env` is the minimal
  // environment of any git that reaches INSIDE the work item's clone (a session wrote its config): the commands the
  // clone's config names (a filter, a gpg program, the upload-pack a local fetch starts there) must not inherit the
  // server's environment and the tokens a login shell gave it (review fix, security).
  function MirrorGit_(repo_cfg, push_to, eg, token) {
    const mirror = paths.mirror(repo_cfg.repo);
    const empty_global = EnsureEmptyGitConfig(join(paths.dir, "egress"));
    const local_env = IsolatedGitEnv(base_env, empty_global);
    const net_env = IsolatedGitEnv(base_env, empty_global, GitAuthConfig(push_to, token, eg.base_url));
    const clone_env = IsolatedGitEnv(MinimalEnv_(base_env), empty_global);
    const G = (args, env = local_env, input = undefined, more = {}) => git([...GIT_FLAGS, ...args], { cwd: mirror, env, ...(input != null ? { input } : {}), ...more });
    return { mirror, net_env, clone_env, G };
  }

  // The mirror's branch moves to `to` by compare-and-swap on its old value, never a blind write.
  // → {ok: true, moved} | {ok: false, detail} — the caller words its own error shape.
  async function CasMirrorRef_(G, ref, to) {
    const current = (await G(["rev-parse", "--verify", "--quiet", ref])).stdout.trim();
    if (current === to) return { ok: true, moved: false };
    const upd = await G(["update-ref", ref, to, ...(current !== "" ? [current] : [])]);
    return upd.code === 0 ? { ok: true, moved: true } : { ok: false, detail: upd.stderr.trim() };
  }

  const MiB_ = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;

  // A text that is checked for something must have been read WHOLE (review fix, security): output cut at git's
  // buffer (a long history, an oversized change) or a git that failed would otherwise pass the token backstop and
  // the closing-reference check on the part that was seen. Fail closed: nothing is pushed. The cut names the
  // output that was cut and what to do about it (review 810 #41): a list this long means a great many commits or
  // very long commit messages — smaller deliveries do help here, unlike for one oversized file (OversizedObjectText_).
  function ReadWhole_(r, what, branch) {
    if (r.code === 0 && r.truncated !== true) return;
    if (r.truncated === true) {
      throw new EgressError("rejected", `${what} of ${branch} are too large to read in full (past git's ${MiB_(GIT_MAX_BUFFER_BYTES)} output buffer) — refusing to push unchecked. Ask the session to split the work into smaller deliveries (fewer or smaller commits), then deliver again`, { permanent: true });
    }
    throw new EgressError("transient", `reading ${what} of ${branch} failed: ${r.stderr.trim().slice(0, 300)}`, { permanent: false });
  }

  /**
   * Why ONE object refuses the delivery (review 810 #41): named — its type, its id and the path git listed for it —
   * with the cap and the way out. Splitting the delivery does not help a file this large: the file itself has to
   * leave the branch's history.
   */
  function OversizedObjectText_(branch, oid, type, size, path) {
    const name = `${type} ${oid.slice(0, 12)}${path ? ` (${path})` : ""}`;
    return `${branch} carries ${name}, ${MiB_(size)} — over the ${MiB_(GIT_MAX_BUFFER_BYTES)} the token backstop can read at once, so it cannot be checked for the owner's token and nothing is pushed. Splitting the work into smaller deliveries does not help: a file this large must leave the branch's history (rewrite the commits that add it, or the commit message itself; keep files over ${MiB_(GIT_MAX_BUFFER_BYTES)} out of git — GitLab LFS or an artifact store), then deliver again`;
  }

  /**
   * The token backstop over what the push would carry (review fix, security): every object reachable from the new
   * commits but not from the baseline — the content of EVERY new commit, so a file one commit added and a later one
   * deleted is seen too (the net diff between the two ends shows nothing of it), and binary files, whose bytes a
   * text diff never shows ("Binary files differ"). One git lists the objects, one tells their sizes, then they are
   * read in size-bounded batches and searched as raw bytes. Fails closed: an object that cannot be accounted for
   * or read whole refuses the delivery (nothing is pushed unchecked).
   */
  async function ScanObjects_(G, base_sha, incoming, token, branch) {
    const listed = await G(["rev-list", "--objects", `${base_sha}..${incoming}`]);
    ReadWhole_(listed, "the contents", branch);
    // rev-list --objects names "<oid> <path>" for blobs and trees (nothing for a commit): the path rides the refusal.
    const path_of = new Map();
    for (const line of listed.stdout.split(/\r?\n/)) {
      const oid = line.trim().split(/\s+/)[0];
      if (OID_RE.test(oid)) path_of.set(oid, line.slice(line.indexOf(oid) + oid.length).trim());
    }
    const ids = [...path_of.keys()];
    if (ids.length === 0) return;
    const checked = await G(["cat-file", "--batch-check"], undefined, ids.join("\n") + "\n");
    ReadWhole_(checked, "the contents", branch);
    const rows = checked.stdout.split(/\r?\n/).filter((line) => line.trim() !== "").map((line) => line.trim().split(/\s+/)); // <oid> <type> <size>
    if (rows.length !== ids.length || rows.some(([oid, , size]) => !OID_RE.test(oid) || !/^\d+$/.test(size ?? ""))) {
      throw new EgressError("transient", `reading the contents of ${branch} failed: the mirror could not account for every object the push would carry`, { permanent: false });
    }
    // An object whose cat-file answer could not fit the buffer is refused before anything is read — a cut answer
    // would otherwise fail closed with a message about splitting deliveries, which cannot help here.
    for (const [oid, type, size] of rows) {
      if (Number(size) + OBJECT_HEADROOM_BYTES > GIT_MAX_BUFFER_BYTES) throw new EgressError("rejected", OversizedObjectText_(branch, oid, type, Number(size), path_of.get(oid)), { permanent: true });
    }
    const needle = Buffer.from(token, "utf8");
    let batch = [];
    let bytes = 0;
    const search = async () => {
      if (batch.length === 0) return;
      const out = await G(["cat-file", "--batch"], undefined, batch.join("\n") + "\n", { buffer: true });
      ReadWhole_(out, "the contents", branch);
      const data = Buffer.isBuffer(out.stdout) ? out.stdout : Buffer.from(String(out.stdout), "utf8");
      batch = [];
      bytes = 0;
      if (data.includes(needle)) {
        throw new EgressError("rejected", `${branch} carries the owner's GitLab token — refusing to push it anywhere`, { permanent: true });
      }
    };
    for (const [oid, , size] of rows) {
      const n = Number(size);
      if (batch.length > 0 && bytes + n > OBJECT_SCAN_BATCH_BYTES) await search();
      batch.push(oid);
      bytes += n;
    }
    await search();
  }

  /**
   * Deliver one finished work item: {project, branch, head_sha, pushed, issue, mr, writes}. Throws an error that
   * ClassifyEgressError maps; the error carries `.writes` — what had been written before it failed.
   * `still_wanted` (optional, the caller's answer to "is the request still open?"): asked before every step that
   * writes in the owner's name — a step in between waits on git or GitLab for minutes, and the owner may withdraw
   * the request meanwhile (review fix). Answered false it throws EgressError "cancelled" with the writes made so far.
   */
  async function DeliverOnce_({ wi, report, brief, request_title, still_wanted = null }) {
    const writes = [];
    const Confirm_ = (step) => {
      let live = false;
      try { live = still_wanted == null || still_wanted() !== false; } catch { live = false; } // a callback that throws is no consent
      if (!live) throw new EgressError("cancelled", `the request is no longer open before ${step} — nothing more was published in the owner's name`, { permanent: true });
    };
    try {
      Confirm_("the delivery started");
      const route = EgressTarget_(wi);
      if (!route.ok) throw new EgressError("config", route.reason, { permanent: true });
      const { eg, project, repo_cfg, push_to } = route;
      const branch = wi.branch;
      if (typeof branch !== "string" || !SA_BRANCH_RE.test(branch)) throw new EgressError("config", `refusing to push ${JSON.stringify(branch)}: only sa/* branches leave`, { permanent: true });
      if (typeof wi.workdir !== "string" || typeof wi.base_sha !== "string") throw new EgressError("config", "the work item has no prepared workspace", { permanent: true });
      const token = ReadEgressToken(paths, eg);
      const ref = `refs/heads/${branch}`;
      const incoming = `refs/sa-incoming/${branch}`;
      const { G, net_env, clone_env } = MirrorGit_(repo_cfg, push_to, eg, token);

      // 1. The branch into a PRIVATE ref of the mirror (forced there: a reworded commit after a refusal is welcome),
      // then the checks on what would leave: it grows from the plan's baseline, it carries commits, and no commit
      // message would close an issue on merge — only the egress's own "Closes #N" may (review fix).
      // The fetch reads the work item's clone: git's own config there is the session's, so it runs on the minimal env.
      const fetched = await G(["fetch", "--no-tags", wi.workdir, `+${ref}:${incoming}`], clone_env);
      if (fetched.code !== 0) throw new EgressError("transient", `fetching ${branch} from the work item's clone failed: ${fetched.stderr.trim().slice(0, 300)}`, { permanent: false });
      const anc = await G(["merge-base", "--is-ancestor", wi.base_sha, incoming]);
      if (anc.code !== 0) throw new EgressError("rejected", `${branch} does not grow from the plan's baseline ${wi.base_sha.slice(0, 12)}`, { permanent: true });
      const head = (await G(["rev-parse", "--verify", incoming])).stdout.trim();
      const log = await G(["log", "--format=%H%x1f%s%x1f%B%x1e", `${wi.base_sha}..${incoming}`]);
      ReadWhole_(log, "the commit messages", branch); // every commit is checked, the ones in the middle too
      // Fail closed on the separators themselves (review 810, round 3 #14, adversarial): a commit message that
      // carries \x1f or \x1e cuts the parse short — an embedded \x1f makes `split` keep only the prefix of the
      // body, an embedded \x1e drops the record's tail outright — so the closing-reference check and the
      // message-level token check would read only what the session wanted them to see (the closing reference
      // "Closes #N" rides exactly such a tail). Any record that is not EXACTLY sha \x1f subject \x1f body, or any
      // non-empty fragment left over, refuses the delivery outright: no message can make the checks see a prefix.
      const fragments = log.stdout.split("\x1e").map((rec) => rec.replace(/^\s+/, ""));
      const malformed = fragments.find((rec) => rec !== "" && (!rec.includes("\x1f") || rec.split("\x1f").length !== 3));
      if (malformed != null) {
        throw new EgressError("rejected", `${branch} has a commit message carrying the log's own record separators (\\x1f/\\x1e) — the checks would read only its prefix; ask the session to reword it`, { permanent: true });
      }
      const commits = fragments.filter((rec) => rec !== "").map((rec) => {
        const [sha, subject, body] = rec.split("\x1f");
        return { sha, subject, body: body ?? "" };
      }).reverse();
      if (commits.length === 0) throw new EgressError("nothing", `${branch} has no commits past the baseline — nothing to deliver`, { permanent: true });
      // The token backstop (review fix, security): nothing that leaves carries the owner's token — not in a commit
      // message, not in any file content of any new commit (binary included). Permanent: the session must rewrite
      // its history. (The commit objects are in the scan too; their subjects are checked here for the message.)
      if (commits.some((c) => c.body.includes(token) || c.subject.includes(token))) {
        throw new EgressError("rejected", `${branch} carries the owner's GitLab token — refusing to push it anywhere`, { permanent: true });
      }
      await ScanObjects_(G, wi.base_sha, incoming, token, branch);
      const closing = commits.find((c) => HasClosingReference(c.body));
      if (closing != null) {
        throw new EgressError("rejected", `commit ${closing.sha.slice(0, 12)} has a message that would close an issue when merged ("${closing.subject.slice(0, 80)}") — ask the session to reword it`, { permanent: true });
      }
      // The branch itself only moves forward (history rewritten after an earlier delivery is refused).
      const cas = await CasMirrorRef_(G, ref, head);
      if (!cas.ok) throw new EgressError("transient", `updating ${branch} in the mirror failed: ${cas.detail.slice(0, 300)}`, { permanent: false });

      // 2. The push — only when the remote branch is not already at this commit. No force, exactly this ref.
      const remote_now = await G(["ls-remote", push_to, ref], net_env);
      if (remote_now.code !== 0) throw GitRemoteFailure(remote_now.stderr, `reading ${branch} on the remote failed`);
      const remote_sha = ExactRefSha(remote_now.stdout, ref) ?? "";
      let pushed = false;
      if (remote_sha !== head) {
        // The repo's delivery.ci decides the BRANCH pipeline (default skip — form one's delivery does the same): a
        // push in the owner's name must not run the project's CI on every work item, nor mail the owner its failures
        // (M2.5 real test). ci.skip only holds the branch pipeline; an MR pipeline, when the project has one, runs.
        const ci_skip = (repo_cfg.delivery?.ci ?? "skip") !== "run";
        Confirm_("the push");
        const push = await G(["push", "--no-verify", ...(ci_skip ? ["-o", "ci.skip"] : []), push_to, `${ref}:${ref}`], net_env);
        if (push.code !== 0) throw GitRemoteFailure(push.stderr, `git push ${branch} failed`);
        pushed = true;
        writes.push({ kind: "push", project, ref: branch, sha: head });
      }

      // 3. The issue (only when the approved plan asked for one) and the Draft MR. One found again is reused only
      // when it is really the assistant's (review fix): the marker AND the token's own account as author AND this
      // project (no fork) AND the project's default branch as target.
      const client = make_client({ base_url: eg.base_url, token });
      const me = await client.WhoAmI();
      const proj = await client.Project({ project });
      const target = proj.default_branch;
      if (typeof target !== "string" || target === "") throw new EgressError("config", `project ${project} reports no default branch`, { permanent: true });
      if (target === branch) throw new EgressError("config", `${branch} is the default branch of ${project}`, { permanent: true });
      const marker = WorkItemMarker(wi.work_item_id);
      let issue = null;
      if (wi.create_issue === true) {
        const found = (await client.IssuesSearch({ project, search: wi.work_item_id }))
          .find((x) => x.description.includes(marker) && x.author_id === me.id && (x.project_id == null || x.project_id === proj.id));
        if (found != null) {
          issue = { iid: found.iid, web_url: found.web_url, existing: true };
        } else {
          const text = BuildIssueText({ wi, brief, request_title });
          Confirm_("opening the issue");
          const made = await client.CreateIssue({ project, title: text.title, description: text.description });
          issue = { iid: made.iid, web_url: made.web_url, existing: false };
          writes.push({ kind: "issue", project, iid: made.iid, url: made.web_url });
        }
      }
      const own_project = (await client.MergeRequestsBySource({ project, source_branch: branch }))
        .filter((x) => x.source_project_id == null || x.source_project_id === proj.id);
      const ours = own_project.find((x) => x.description.includes(marker) && x.author_id === me.id
        && (x.target_project_id == null || x.target_project_id === proj.id));
      let mr;
      if (ours != null) {
        if (ours.target_branch != null && ours.target_branch !== target) {
          throw new EgressError("rejected", `the assistant's MR !${ours.iid} for ${branch} targets ${ours.target_branch}, not ${target}`, { permanent: true });
        }
        mr = { iid: ours.iid, web_url: ours.web_url, existing: true, state: ours.state };
      } else {
        if (own_project.length > 0) throw new EgressError("rejected", `an MR for ${branch} exists that the assistant did not open (!${own_project[0].iid})`, { permanent: true });
        const text = BuildMrText({ wi, report, commits, issue_iid: issue?.iid ?? null, request_title });
        Confirm_("opening the merge request");
        const made = await client.CreateDraftMergeRequest({ project, source_branch: branch, target_branch: target, title: text.title, description: text.description });
        mr = { iid: made.iid, web_url: made.web_url, existing: false, state: "opened" };
        writes.push({ kind: "mr", project, iid: made.iid, url: made.web_url });
      }
      // 4. (M4) A follow-up's re-delivery onto the existing MR leaves a note saying what changed — once per delivered
      // head: a note carrying this head's marker is found again, never posted twice.
      let note = null;
      const prev_head = wi.deliverable?.head_sha ?? null;
      if (mr.existing && wi.follow_up != null && prev_head != null && prev_head !== head) {
        const fu_marker = FollowUpMarker(wi.work_item_id, head);
        const found = (await client.Notes({ project, mr_iid: mr.iid })).find((n) => n.author_id === me.id && typeof n.body === "string" && n.body.includes(fu_marker));
        if (found != null) note = { iid: mr.iid, note_id: found.id };
        else {
          const prev_idx = commits.findIndex((c) => c.sha === prev_head);
          const fresh = prev_idx >= 0 ? commits.slice(prev_idx + 1) : commits;
          Confirm_("posting the follow-up note");
          const posted = await client.PostMrNote({ project, mr_iid: mr.iid, body: BuildFollowUpNote({ wi, report, commits: fresh, head_sha: head }) });
          note = { iid: mr.iid, note_id: posted.id };
        }
      }
      return { project, branch, head_sha: head, pushed, issue, mr, note, commits: commits.length, writes };
    } catch (e) {
      try { e.writes = writes; } catch { /* a frozen error keeps its own */ }
      TokenRefused_(e);
      throw e;
    }
  }

  /** The current token file's fingerprint, or null (no egress configured, no readable token). */
  function TokenFingerprint() {
    const eg = Cfg_().egress?.gitlab ?? null;
    if (eg == null) return null;
    try {
      return TokenFingerprint_(ReadEgressToken(paths, eg));
    } catch {
      return null;
    }
  }

  // GitLab refused the owner's token on one of the egress's paths. Only the delivery used to record it (the intent's
  // own outcome); the branch sync and every other token-carrying call retried the refusal as a transient fault, so
  // a dead token seen there held nothing. One place notes it now — the token's fingerprint, nothing else — and the
  // health check asks GitLab once at its next run and records the verdict exactly as it does after a delivery's
  // rejection: every delivery is then held until the token file is replaced. Decided by the one error map: a
  // refusal that is not the token's (403, a protected branch, a push rule — "forbidden") is never noted here.
  const token_refusal = { fingerprint: null }; // the token some egress path saw refused since GitLab's last answer
  function TokenRefused_(e) {
    if (ClassifyEgressError(e).code !== "auth") return;
    const fingerprint = TokenFingerprint();
    if (fingerprint != null) token_refusal.fingerprint = fingerprint;
  }

  // The token's health (design §6.1), asked of GitLab every 12 hours — at once when the token file changed (a
  // replaced token lifts a rejection without waiting), once right after a delivery recorded a rejection, and once
  // after any other egress path saw the token refused (TokenRefused_) — so a token GitLab still accepts is told
  // apart from one it refuses. Never two asks within a minute. Returns the one event to record, or null (nothing
  // new; an outage or a missing token is not a verdict on the token).
  // The 12 hours count from the last ask GitLab ANSWERED (review fix): an ask that failed on the network used to
  // start them too, so one unreachable moment kept the token's state (its expiry too) stale for 12 more hours.
  // …and an ask the network swallowed starts a BACKOFF instead (review 810, round 3): the next ask waits a minute,
  // then twice as long each time, at most EGRESS_HEALTH_BACKOFF_MAX_MS — not a minute, every minute, for as long as
  // GitLab is unreachable. Any answer (either verdict) restores the 12-hour rhythm; a replaced token file is asked
  // about at the next tick past the minute whatever the backoff says. In memory only: a restart starts afresh.
  let last_ask_ms = 0;
  let last_answer_ms = 0;
  let unanswered = 0; // consecutive asks that got no verdict
  let retry_at_ms = 0; // when the backoff allows the next ask (0: no backoff)
  let refused_fingerprint = null; // the token GitLab refused at the last ask
  let asked_fingerprint = null; // the token the last ask was about
  async function HealthCheck({ token_state, now_ms }) {
    const eg = Cfg_().egress?.gitlab ?? null;
    if (eg == null) return null;
    let token;
    try {
      token = ReadEgressToken(paths, eg);
    } catch {
      return null;
    }
    if (now_ms - last_ask_ms < EGRESS_HEALTH_MIN_GAP_MS) return null;
    const fingerprint = TokenFingerprint_(token);
    const changed = token_state == null || token_state.fingerprint !== fingerprint;
    // A rejection on record for the token GitLab refused at the LAST ask is that ask's own answer coming back from
    // the log (the fold stamps `at` when the event is committed, after the ask): not news, never a second ask.
    const answered = token_state?.state === "rejected" && token_state.fingerprint === refused_fingerprint;
    const fresh_rejection = !answered && (token_state?.state === "rejected" && Date.parse(token_state.at ?? "") > last_answer_ms
      || token_refusal.fingerprint === fingerprint);
    // The 12-hour rhythm for a token already asked about; the backoff for one whose last asks went unanswered — the
    // same token, whether or not an answer was ever recorded for it (a GitLab unreachable since the boot is asked
    // about once a minute, then less and less, not once a minute forever). A replaced token is asked about at once.
    const same_token = fingerprint === asked_fingerprint;
    if ((!changed && !fresh_rejection && now_ms < last_answer_ms + EGRESS_HEALTH_EVERY_MS) || (same_token && now_ms < retry_at_ms)) return null;
    last_ask_ms = now_ms;
    if (!same_token) { unanswered = 0; retry_at_ms = 0; } // a token replaced since the last ask is a new question
    asked_fingerprint = fingerprint;
    try {
      const self = await make_client({ base_url: eg.base_url, token }).TokenSelf();
      last_answer_ms = now_ms;
      unanswered = 0;
      retry_at_ms = 0;
      refused_fingerprint = null;
      token_refusal.fingerprint = null; // GitLab accepts it: whatever refused it elsewhere was not the token
      const expires_at = self.expires_at ?? undefined;
      if (!changed && token_state.state === "ok" && (token_state.expires_at ?? undefined) === expires_at) return null;
      return { type: "egress_token_state", state: "ok", fingerprint, ...(expires_at != null ? { expires_at: String(expires_at) } : {}) };
    } catch (e) {
      if (e instanceof GitlabApiError && e.code === "gitlab_auth") {
        last_answer_ms = now_ms; // a 401 is an answer (a verdict); the network failing is not
        unanswered = 0;
        retry_at_ms = 0;
        refused_fingerprint = fingerprint;
        token_refusal.fingerprint = null;
        if (!changed && token_state.state === "rejected") return null;
        return { type: "egress_token_state", state: "rejected", fingerprint, reason: "GitLab rejected the token (401)" };
      }
      unanswered += 1;
      retry_at_ms = now_ms + Math.min(EGRESS_HEALTH_MIN_GAP_MS * 2 ** (unanswered - 1), EGRESS_HEALTH_BACKOFF_MAX_MS);
      return null;
    }
  }

  /**
   * M4 (design §3.2, decision 3): before a follow-up, bring the work item's branch up to what GitLab has. The remote
   * sa/* branch is fetched (the owner's token, the isolated git env) into a PRIVATE ref of the mirror; then:
   *   at the delivered head            → nothing to do;
   *   grown past it (someone added commits on GitLab) → the mirror's branch and the clone fast-forward to it;
   *   anything else (rewritten, force-pushed, the token refused, the account's rights) → refused:
   *   {ok: false, permanent: true, reason} — the owner decides.
   * → {ok: true, moved, head} | {ok: false, permanent, reason}. Throws only on a transient remote failure.
   */
  async function SyncBranch(wi, { allow_head = null } = {}) {
    const route = EgressTarget_(wi);
    if (!route.ok) return { ok: false, permanent: true, reason: route.reason };
    const { eg, repo_cfg, push_to } = route;
    const branch = wi.branch;
    if (typeof branch !== "string" || !SA_BRANCH_RE.test(branch)) return { ok: false, permanent: true, reason: `not an sa/* branch: ${JSON.stringify(branch)}` };
    const delivered = wi.deliverable?.head_sha ?? null;
    if (typeof wi.workdir !== "string" || typeof delivered !== "string") return { ok: false, permanent: true, reason: "the work item has no delivered head or workspace" };
    const token = ReadEgressToken(paths, eg);
    const ref = `refs/heads/${branch}`;
    const remote_ref = `refs/sa-remote/${branch}`;
    const { mirror, G, net_env, clone_env } = MirrorGit_(repo_cfg, push_to, eg, token);
    // git INSIDE the clone (a session wrote it) runs on the minimal env (MirrorGit_, review fix, security), and
    // with the config-driven command keys overridden on the command line (the baseline guard above is the real
    // gate; this is the backstop for the keys git lets a caller pin with -c).
    const W = (args) => git([...GIT_FLAGS, "-c", "core.sshCommand=ssh", "-c", "core.gitProxy=none", ...args], { cwd: wi.workdir, env: clone_env });
    // A remote call that failed, in the sync's own shape: the network throws (the intent retries on its backoff);
    // a verdict retrying cannot change — the token refused above all — is the sync's permanent answer, like every
    // other refusal here (it used to throw too, and the follow-up intent read every throw as transient and retried
    // it). GitLab's refusal of the token is noted for the health check either way (TokenRefused_).
    const RemoteFailure_ = (r, what) => {
      const e = GitRemoteFailure(r.stderr, what);
      TokenRefused_(e);
      if (!e.permanent) throw e;
      return { ok: false, permanent: true, reason: e.message };
    };

    const listed = await G(["ls-remote", push_to, ref], net_env);
    if (listed.code !== 0) return RemoteFailure_(listed, `reading ${branch} on the remote failed`);
    if (ExactRefSha(listed.stdout, ref) == null) return { ok: false, permanent: true, reason: `${branch} no longer exists on GitLab` };
    const fetched = await G(["fetch", "--no-tags", push_to, `+${ref}:${remote_ref}`], net_env);
    if (fetched.code !== 0) return RemoteFailure_(fetched, `fetching ${branch} from the remote failed`);
    const remote = (await G(["rev-parse", "--verify", remote_ref])).stdout.trim();
    if (remote === delivered) return { ok: true, moved: false, head: delivered };
    const grown = await G(["merge-base", "--is-ancestor", delivered, remote]);
    if (grown.code !== 0) return { ok: false, permanent: true, reason: `${branch} on GitLab was rewritten since the delivery (${delivered.slice(0, 12)} is not in its history) — the owner decides` };
    // Commits on the branch the assistant did not deliver (review fix, security): whoever asked for this follow-up,
    // they are never taken in by themselves — the session would RUN them (its tests and builds run the repo's code).
    // The owner approves exactly this head (allow_head) or nothing moves.
    if (remote !== allow_head) {
      const log = await G(["log", "--format=%H%x1f%an <%ae>%x1f%s%x1e", `${delivered}..${remote}`]);
      const commits = log.stdout.split("\x1e").map((r) => r.trim()).filter((r) => r.includes("\x1f")).slice(0, 20).map((r) => {
        const [sha, author, subject] = r.split("\x1f");
        return { sha, author: String(author ?? "").slice(0, 200), subject: String(subject ?? "").slice(0, 200) };
      });
      return { ok: false, needs_owner: true, head: remote, commits, reason: `${branch} on GitLab has commits the assistant did not deliver — the owner approves them first` };
    }
    // Fast-forward the mirror's branch (CAS on its old value) and the clone (a delivered clone is clean; ff-only).
    // FAIL CLOSED before any git runs INSIDE the clone (review 810 #2, round 2, security): the session that worked
    // in it could write the clone's .git/config and .gitattributes (url.<…>.insteadOf rewriting the mirror path
    // into an ssh:// target, core.sshCommand, a filter driver's command) — a git that config drives would run its
    // commands as the server user, past every sandbox and next to every secret this user can read. The baseline was
    // cut at the item's prepare (standby-workitems WriteGitBaseline), beside the clone where the session's sandbox
    // cannot write; a clone whose git config no longer matches it is the owner's to decide on, never ours to run
    // git in. The W calls' own -c overrides are the backstop for the keys git can override on the command line.
    const baseline = ReadGitBaseline(wi.workdir);
    const current = GitConfigFingerprint(wi.workdir);
    if (baseline == null || baseline.config !== current.config || baseline.attributes !== current.attributes) {
      return { ok: false, permanent: true, reason: `the clone of this work item carries git configuration its prepare did not write${baseline == null ? " (no baseline on record)" : ""} — the owner decides whether its branch moves` };
    }
    const cas = await CasMirrorRef_(G, ref, remote);
    if (!cas.ok) return { ok: false, permanent: false, reason: `updating ${branch} in the mirror failed: ${cas.detail.slice(0, 200)}` };
    const into = await W(["fetch", "-q", "--no-tags", mirror, ref]);
    if (into.code !== 0) return { ok: false, permanent: false, reason: `fetching ${branch} into the clone failed: ${into.stderr.trim().slice(0, 200)}` };
    const ff = await W(["merge", "--ff-only", "-q", remote]);
    if (ff.code !== 0) return { ok: false, permanent: true, reason: `the clone cannot fast-forward to ${remote.slice(0, 12)}: ${ff.stderr.trim().slice(0, 200)}` };
    return { ok: true, moved: true, head: remote };
  }

  return { Deliver, NotDeliverable, TokenFingerprint, HealthCheck, SyncBranch };
}
