// web/server/services/standby-dispatch.mjs
//
// The dispatch assembly and the mirror baseline (spec §4.7 派发与镜像, plan m1-t12). What form one receives
// as its task's requirement text is assembled HERE and only here — the coordinator's brief is one fence
// among four, never the whole requirement:
//   * 来源原文 — the request's own source blob, as the person wrote it;
//   * 高水位以内的人话 — every person_message the thread pin covers, each with its author and time, verbatim;
//   * 协调者简报 — the coordinator's brief for this dispatch;
//   * 生效的项目经验 — the agent's effective lessons (§4.10), omitted when there are none.
// Invisible format characters (Unicode Cf — zero-width joiners, the tag block) and HTML comments are
// stripped and COUNTED, and the counts are stated in the requirement's own header line: form one's model
// sees what was removed and by how much, instead of silently receiving altered text. The assembly is PURE —
// the same inputs assemble to the same bytes — which is what the approval bindings' re-verify (m1-t11's
// VerifyBinding_, wired here) relies on: the requirement hash pinned at commit time must reproduce from
// the thread. Nothing downstream ever parses the fences back apart; they exist to be read.
//
// The mirror (§4.7): `mirrors/<repo>.git`, a bare repo this agent owns. The fetch runs against the
// CONFIGURED address and ref with fixed git flags, never the mirror's own remote config — a tampered
// mirror cannot redirect the baseline. `git ls-remote <地址> <引用>` then names the tip the remote
// actually holds, and the two must agree: a fetch that landed something other than what the remote names
// today is a FAILED baseline, never a different one. Over form one's requirement cap the assembly is NOT
// truncated (§4.13) — the caller hands the request to the owner as a dispatch failure.
//
// 确定性代码,不调模型: the assembler is pure; the service's local reads are blobs and the mirror; the only
// network is git against the configured remote.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { WriteBlob, ReadBlob, Sha256 } from "./standby-blobs.mjs";
import { ValidateTaskSpec, MAX_REQUIREMENT } from "./long-task-taskfile.mjs";
import { NewDispatchKey, LiveAgentConfig } from "./standby-paths.mjs";
import { RedactText } from "./standby-redact.mjs";
import { EgressGitAuth, EGRESS_GIT_FLAGS, EnsureEmptyGitConfig, IsolatedGitEnv } from "./standby-egress-auth.mjs";

// ---- the cleaning and the assembly (pure) ----------------------------------------------------------------------

// What never rides into a requirement (§4.7): HTML comments — complete ones, and an opener that never
// closed runs to the end of its text — and Unicode Cf, the format characters: zero-width joiners and the
// tag block. Comments go first, so a comment's own Cf passengers leave with it uncounted — they were never
// part of the text. Each removal counts one: one comment, one character. (The comment grammar itself — the
// leftmost opener, the first closer after it, an unclosed one to the end — is applied by the walk in Clean_.)
const FORMAT_CHAR_RE = /\p{gc=Cf}/gu;

// The notice renderer (m3-t4) reuses the SAME cleaner for coordinator-written text — one strip
// implementation, the dispatch assembly and the outbound render can never drift (§4.8).
//
// ONE pass over the text, linear in its length (review fix, MR !810 #16 — no pass budget, and no quadratic
// loop either). Removing one comment or one format character can join the pieces of another — "<!<!-- -->--
// x -->" or "<!​-- x -->" — so a single regex replace is not a strip; the earlier fix looped whole-text
// passes until stable, which is one pass per nesting layer: a deep nest of N layers cost N × the text
// length, on the event loop (about a second for a 100 KB nest, minutes for a megabyte). The same result in
// one walk: the surviving characters stack up left to right, and each character is looked at once —
//   * a format character never enters the stack: outside a comment it leaves on its own and counts; inside
//     one it leaves with the comment, uncounted (the rule above, kept);
//   * the stack's top closing a comment opener ("<!--") opens one — the EARLIEST open opener is the one a
//     closer ends (the regex's leftmost-shortest match, `<!--[\s\S]*?-->`): an opener inside an open
//     comment is content, and the first "-->" after the opener ends it;
//   * a closer ("-->") at the top of the stack ends the open comment right there: everything from its opener
//     is dropped and counted. The drop can join what surrounds it into a new opener or closer — the next
//     characters are simply pushed onto what is left, so the joined pieces are seen as they form;
//   * at the end, an opener still open is an unclosed comment: it and everything after it go, counted.
// The output therefore cannot contain "<!--" by construction (no fallback cut), ordinary texts clean exactly
// as the regex did, and a nest of any depth costs one walk.
export function Clean_(text) {
  if (typeof text !== "string") throw new Error("requirement sections must be text");
  let comments = 0;
  let cf = 0;
  const out = []; // the surviving characters, in order
  let open = -1; // index in `out` of the comment opener not closed yet; -1 = none
  // The format characters are the seams between the pieces: one seam between each pair of parts.
  const parts = text.split(FORMAT_CHAR_RE);
  for (let k = 0; k < parts.length; k++) {
    if (k > 0 && open < 0) cf += 1;
    for (const ch of parts[k]) {
      out.push(ch);
      const n = out.length;
      if (open < 0) {
        if (n >= 4 && out[n - 4] === "<" && out[n - 3] === "!" && out[n - 2] === "-" && out[n - 1] === "-") open = n - 4;
      } else if (n >= 3 && out[n - 3] === "-" && out[n - 2] === "-" && out[n - 1] === ">") {
        out.length = open;
        open = -1;
        comments += 1;
      }
    }
  }
  if (open >= 0) {
    comments += 1;
    out.length = open;
  }
  return { text: out.join(""), cf, comments };
}

/**
 * Assemble the requirement text form one receives. PURE: the same inputs give the same bytes, so the
 * hash pinned in a dispatch binding reproduces. `messages` are the person's own lines within the pin,
 * each { author, ts, text } — the caller (build_task_spec) owns the pin filter; `lessons` are the
 * effective project lessons as plain texts. The fence headers are fixed strings, never derived from
 * content; a payload can neither forge one nor escape its own.
 */
export function AssembleRequirement({ source, messages = [], brief, lessons = [] }) {
  // Pass one — clean everything, count as we go: the header line states the TOTALS, so it must be built
  // after every section is cleaned, never per-section.
  const src = Clean_(source);
  const msgs = messages.map((m) => ({ author: m.author, ts: m.ts, text: Clean_(m.text) }));
  const brf = Clean_(brief);
  const ls = lessons.map((t) => Clean_(t));
  const cf = src.cf + brf.cf + msgs.reduce((n, m) => n + m.text.cf, 0) + ls.reduce((n, l) => n + l.cf, 0);
  const comments = src.comments + brf.comments
    + msgs.reduce((n, m) => n + m.text.comments, 0) + ls.reduce((n, l) => n + l.comments, 0);

  // Pass two — the fixed format: header with the strip counts, then the four sections in order.
  const lines = [
    "<<<拼装说明>>>",
    `本需求由待命服务按固定格式拼装，原文之外无添加；拼装时去除不可见格式字符 ${cf} 处、HTML 注释 ${comments} 处。`,
    "<<<来源原文>>>",
    src.text,
  ];
  for (const m of msgs) {
    lines.push("<<<人话>>>", `来自：${m.author ?? "unknown"}`, `时间：${m.ts ?? "unknown"}`, "", m.text.text);
  }
  lines.push("<<<协调者简报>>>", brf.text);
  if (ls.length > 0) {
    lines.push("<<<项目经验>>>");
    ls.forEach((l, i) => lines.push(`${i + 1}. ${l.text}`));
  }
  return { text: lines.join("\n"), cf, comments };
}

// Thread positions are {segment, seq} — the pin covers a message only when its position is at or below it.
const PosLTE_ = (a, b) => a.segment < b.segment || (a.segment === b.segment && a.seq <= b.seq);

// ---- the real git runner --------------------------------------------------------------------------------------

// git as a seam: array args (never a shell), a hard timeout, stderr in the error. Mirrors and baseline
// checks go through this one door so tests can watch every call.
function RealGit_(args, { cwd = null, timeout_ms = 30_000, env = null } = {}) {
  // env: the whole environment of THIS call when the caller decides it (a token-carrying fetch: IsolatedGitEnv);
  // otherwise the server's, never prompting — a git asking for a password would hang until the timeout.
  if (env == null) env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env, timeout: timeout_ms, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        // The arguments and stderr may carry the configured remote URL, i.e. an oauth2 token (review M5):
        // redact both before the message reaches an event or an API reader.
        err.message = `git ${RedactText(args.join(" "))}: ${RedactText(String(stderr || err.message).slice(0, 500))}`;
        reject(err);
        return;
      }
      resolve(String(stdout));
    });
  });
}

// Every mirror call runs with the egress's fixed git flags (EGRESS_GIT_FLAGS, standby-egress-auth.mjs — one table
// for both). The mirror's own remote config is never consulted — the address is an argument.
const GIT_TIMEOUTS = Object.freeze({ init: 30_000, fetch: 120_000, ls_remote: 30_000, rev_parse: 10_000 });

/**
 * The dispatch service. `paths` is the agent's AgentPaths result (blobs + mirrors under it);
 * `agent_config` the VALIDATED agent.json (ValidateAgentConfig's output — model is a plain string);
 * `lessons` a getter for the effective project lessons, keyed by the AGENT-CONFIG repo name (§4.10 —
 * M1 wires none, the fence is ready; m3-t8's loader passes the effective confirmed lessons for that
 * repo, so a dispatch only ever carries its own repo's lessons).
 * `read_blob`/`git` injectable for tests. Returns the seams the commit (m1-t9) and the approvals
 * (m1-t11) are wired against:
 *   * build_task_spec({...}) — LOCAL READS ONLY, called under the request lock: blobs, the thread, the
 *     repo config — never the network. Returns a validated spec (requirement = the assembled blob's
 *     hash) or { too_long, cap } when the assembly exceeds form one's cap — never a truncation.
 *   * resolve_baseline(repo_cfg) — the mirror fetch + ls-remote, ASYNC, called outside every lock
 *     (the commit's prepare phase). Throws on any failure; the caller owns the retry/wall policy.
 *   * find_repo_cfg(hash) / mint_client_key(p) — the approvals' re-assembly side.
 */
export function CreateDispatchService({
  paths,
  agent_config,
  lessons = () => [],
  read_blob = ReadBlob,
  git = RealGit_,
  validate = ValidateTaskSpec,
}) {
  if (agent_config == null) throw new Error("the dispatch service needs the agent config");
  // A live view, not a snapshot: a PUT /config landing while the service runs must reach the next
  // dispatch (review M6). Production passes a getter; tests may keep passing a plain object.
  const Cfg_ = () => LiveAgentConfig(agent_config);

  // A blob's text or a thrown reason — an unreadable requirement section is a defer (the caller decides
  // how long to retry), never a silently-empty fence.
  const BlobText_ = (hash, what) => {
    const out = read_blob(paths, hash);
    if (out == null || out.truncated) throw new Error(`${what} blob ${String(hash)} unreadable`);
    return out.text;
  };

  function build_task_spec({ repo_cfg, client_key, brief_hash, base_sha, request, action = null, thread_high_water = null }) {
    // The pin (§4.7 高水位): the thread as it stood when the dispatch was decided — the commit passes the
    // request as read under its lock, the approvals' re-assembly passes the binding's pinned water.
    const pin = thread_high_water ?? request?.high_water ?? null;
    if (pin == null) throw new Error("no thread pin to assemble against");
    const messages = (Array.isArray(request?.thread) ? request.thread : [])
      .filter((m) => m?.kind === "person_message" && PosLTE_(m.position, pin))
      .map((m) => ({ author: m.author ?? "unknown", ts: m.ts ?? null, text: BlobText_(m.text, "person message") }));
    const { text } = AssembleRequirement({
      source: BlobText_(request.requirement, "request source"),
      messages,
      brief: BlobText_(brief_hash, "coordinator brief"),
      lessons: lessons(repo_cfg.repo),
    });
    if (text.length > MAX_REQUIREMENT) {
      // 超上限不截断 (§4.13): the owner sees the real size and the real cap — the caller hands the request
      // over as a dispatch failure. Nothing is written; no half-spec exists.
      return { too_long: text.length, cap: MAX_REQUIREMENT };
    }
    const current = Cfg_();
    const spec = validate({
      requirement: WriteBlob(paths, text),
      repo: paths.mirror(repo_cfg.repo),
      base_sha,
      client_key,
      owner: `standby:${current.name}`,
      ...(typeof current.model === "string" ? { model: current.model } : {}),
      ...(current.effort != null ? { effort: current.effort } : {}),
      // The agent's own task budget overrides (§4.16): pinned the same way model/effort are, so the profile's
      // caps can be sized for what this agent's tasks really cost — the default step cap cannot carry a review
      // round that costs more than it (the owner cannot grant step budget, only task budget, and a review
      // rerun cannot finish what its first run could not). Absent: form one's default profile, unchanged.
      // Read from the same LIVE config as model/effort (review M6).
      ...(current.task_budget != null ? { budget: current.task_budget } : {}),
      identity: repo_cfg.identity,
      ...(repo_cfg.checks != null ? { checks: repo_cfg.checks } : {}),
      ...(repo_cfg.init != null ? { init: repo_cfg.init } : {}),
      // Standby tasks never auto-deliver (§4.15): the repo's own delivery mode drives the standby's
      // deliver intent (m1-t6) — form one's task ends, standby pushes. So the task itself is always local.
      delivery: "local",
      profile: action?.profile ?? "default",
    });
    return spec;
  }

  async function resolve_baseline(repo_cfg) {
    const mirror = paths.mirror(repo_cfg.repo);
    if (!existsSync(join(mirror, "HEAD"))) {
      // Init once: a bare repo this agent owns. The refnames inside are ours — the fetch writes the
      // configured ref to the same name, so ls-remote and the local tip are always comparable.
      mkdirSync(dirname(mirror), { recursive: true });
      await git(["init", "--bare", "--quiet", mirror], { timeout_ms: GIT_TIMEOUTS.init });
    }
    const ref = repo_cfg.ref ?? "refs/heads/main";
    // A private repo the egress maps is read with the owner's token (2026-12-09: a server user without git
    // credentials could not baseline it) — the same rule AND the same isolated env as the egress's push (review
    // fix: no system/global config, so no insteadOf can carry the header to another host, no helper prompts).
    // A repo the token does not cover fetches the way it always did, with the server user's own git setup.
    const auth = EgressGitAuth(paths, Cfg_(), repo_cfg, repo_cfg.remote);
    const net = auth.length > 0 ? { env: IsolatedGitEnv(process.env, EnsureEmptyGitConfig(join(paths.dir, "egress")), auth) } : {};
    // One retry: the remote may move between the fetch and the ls-remote — re-fetch, re-compare. Two
    // disagreements in a row mean the fetch is not landing what the remote names: a failed baseline.
    for (let attempt = 1; attempt <= 2; attempt++) {
      await git([...EGRESS_GIT_FLAGS, "fetch", "--no-tags", repo_cfg.remote, `+${ref}:${ref}`], {
        cwd: mirror,
        timeout_ms: GIT_TIMEOUTS.fetch,
        ...net,
      });
      const local = (await git(["rev-parse", "--verify", ref], { cwd: mirror, timeout_ms: GIT_TIMEOUTS.rev_parse })).trim();
      const out = await git(["ls-remote", repo_cfg.remote, ref], { timeout_ms: GIT_TIMEOUTS.ls_remote, ...net });
      const line = out.split(/\r?\n/).map((l) => l.split("\t")).find((p) => p.length === 2 && p[1] === ref);
      const remote_tip = line?.[0] ?? null;
      if (local !== "" && remote_tip === local) return { base_sha: local, ref };
    }
    throw new Error(`mirror of ${repo_cfg.repo} does not agree with ${repo_cfg.remote} on ${ref}`);
  }

  // The approvals' side (m1-t11's wiring): the repo config the binding pinned, found by its own hash —
  // a delisted or edited repo no longer matches, and the approval is stale, never re-guessed.
  function find_repo_cfg(repo_config_hash) {
    for (const cfg of Cfg_().repos ?? []) {
      if (Sha256(JSON.stringify(cfg)) === repo_config_hash) return cfg;
    }
    return null;
  }

  // A fresh key per dispatch (the fold ticks the seq on every dispatch_recorded, so keys never collide —
  // the same discipline as the commit's own mint).
  const mint_client_key = (p) => NewDispatchKey(Cfg_().name, Cfg_().instance, (p.dispatch_seq ?? 0) + 1);

  return { build_task_spec, resolve_baseline, find_repo_cfg, mint_client_key };
}
