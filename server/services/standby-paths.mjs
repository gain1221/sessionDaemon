// web/server/services/standby-paths.mjs
//
// Standby (form two) layout: one directory per agent under <data_dir>/standby/<agent>/ holding everything the
// service owns — event log segments, content-addressed blobs, snapshots, wake records, long-term memory, repo
// mirrors, the coordinator's isolated HOME and the agent's secrets (spec
// 2026-11-02-long-task-standby-form-design.md §4.3, plan resolved details 5/7/8).
//
// Also here: the standby config defaults (§4.4 fallbacks and approval timeouts, §4.16 budgets — 首版取值 4/7),
// the id formats the server issues, the start gate (§4.3: off unless opted in, form one on and loaded, never in
// portal mode) and the agent.json structure — what standby-cli writes at init and every consumer validates against.
// The write-gate table (§4.7) is code, not agent config; per-agent budget overrides are task_budget below.

import { join, resolve } from "node:path";
import { AddressHost, HttpsAuthority } from "./standby-egress-auth.mjs";
import { StartsWithCliCommandPrefix } from "./cli-command-prefix.mjs";
import { AtMostHourly, EverFires, ParseCron, ValidTimeZone } from "./standby-cron.mjs";

export const DEFAULT_SCHEDULE_TIMEZONE = "Asia/Shanghai";
export const DEFAULT_SCHEDULE_MAX_PER_DAY = 24;
import { randomBytes } from "node:crypto";
import {
  DEFAULT_IDENTITY,
  ValidateChecks,
  ValidateInit,
  BRANCH_RE,
  MODEL_ALIASES,
} from "./long-task-taskfile.mjs";
import { ResolveProfile } from "./long-task-budget.mjs";
import { EFFORT_LEVELS } from "./long-task-isolation.mjs";

export class StandbyConfigError extends Error {}

// The project-experience candidate floor (§4.10, m3-t8): a category must hit this on either axis (rejected +
// deferred, or verified) to become a candidate. A config DEFAULT, so it lives here with the others and
// standby-lessons imports it (review 810 #44: the other way round made standby-paths and standby-lessons import
// each other, and the lessons proposer had to copy LiveAgentConfig to stay out of the cycle).
export const LESSONS_MIN_COUNT = 2;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const Str = (v) => typeof v === "string" && v.trim() !== "";
const Obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const Fail_ = (msg) => {
  throw new StandbyConfigError(msg);
};
const Try_ = (v, validate, where) => {
  try {
    return validate(v);
  } catch (e) {
    Fail_(`${where}: ${e.message}`);
  }
};

// Agent names: lowercase letters, digits, . _ - up to 64, starting (not ending) with a letter or digit. The directory
// name IS the name itself — sessionDae's sanitizePath would collapse "a.b" and "a_b" into one directory (§3), which
// would merge two agents; keeping the raw name keeps them apart.
const AGENT_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// Windows device names: a directory we cannot use on the dev machine.
const RESERVED_AGENT_NAMES = new Set([
  "con", "prn", "aux", "nul",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);
// Repo whitelist keys: same shape as agent names, kept short — they name mirrors/<key>.git and appear in ids.
const REPO_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function IsValidAgentName(name) {
  if (typeof name !== "string" || !AGENT_NAME_RE.test(name)) return false;
  if (name.endsWith(".")) return false;
  return !RESERVED_AGENT_NAMES.has(name);
}

// A git address passed as one argument (mirror fetch §4.7, delivery push §4.15): never option-shaped (leading "-"),
// no whitespace or control characters, bounded length. What makes it a valid URL is git's business at fetch time.
const MAX_ADDRESS = 2048;
function Address_(v, where) {
  if (!Str(v) || v.length > MAX_ADDRESS) Fail_(`${where} must be an address string`);
  if (v.startsWith("-")) Fail_(`${where} must not start with "-"`);
  if (/[\s\u0000-\u001f]/.test(v)) Fail_(`${where} must not contain whitespace or control characters`);
  return v;
}

// ---- Ids (plan resolved detail 8: all issued by the server) -------------------------------------------

// rq- / ap- / wk- / in- / nb-<yyyymmdd>-<6 hex>: one shape, one prefix per kind — same grammar as form one's lt- ids.
function PrefixedIdRe_(prefix) {
  return new RegExp(`^${prefix}-\\d{8}-[0-9a-f]{6}$`);
}
const REQUEST_ID_RE = PrefixedIdRe_("rq");
const APPROVAL_ID_RE = PrefixedIdRe_("ap");
const WAKE_ID_RE = PrefixedIdRe_("wk");
const INTENT_ID_RE = PrefixedIdRe_("in");
const NOTICE_ID_RE = PrefixedIdRe_("nb");
// M2 (personal-assistant M2 design §3): a plan the coordinator proposes, and the work items inside it.
const PLAN_ID_RE = PrefixedIdRe_("pl");
const WORK_ITEM_ID_RE = PrefixedIdRe_("wi");
const MEMORY_ENTRY_ID_RE = PrefixedIdRe_("me");

const DateStamp_ = (now) => now.toISOString().slice(0, 10).replaceAll("-", "");

function NewPrefixedId_(prefix, re, kind, now, rand) {
  const id = `${prefix}-${DateStamp_(now)}-${rand()}`;
  if (!re.test(id)) throw new Error(`generated an invalid ${kind} id: ${id}`);
  return id;
}

export const IsValidRequestId = (id) => typeof id === "string" && REQUEST_ID_RE.test(id);
export const IsValidApprovalId = (id) => typeof id === "string" && APPROVAL_ID_RE.test(id);
export const IsValidWakeId = (id) => typeof id === "string" && WAKE_ID_RE.test(id);
export const IsValidPlanId = (id) => typeof id === "string" && PLAN_ID_RE.test(id);
export const IsValidWorkItemId = (id) => typeof id === "string" && WORK_ITEM_ID_RE.test(id);
export function NewPlanId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("pl", PLAN_ID_RE, "plan", now, rand);
}
export function NewWorkItemId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("wi", WORK_ITEM_ID_RE, "work item", now, rand);
}

export function NewRequestId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("rq", REQUEST_ID_RE, "request", now, rand);
}
export function NewApprovalId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("ap", APPROVAL_ID_RE, "approval", now, rand);
}
export function NewWakeId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("wk", WAKE_ID_RE, "wake", now, rand);
}
// Intents (§4.13) and outbox notices (§4.9) follow the same grammar; recorded free-form in the events, but
// minted here so every id in the log shares one shape.
export function NewIntentId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("in", INTENT_ID_RE, "intent", now, rand);
}
export function NewNoticeId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("nb", NOTICE_ID_RE, "notice", now, rand);
}
export const IsValidIntentId = (id) => typeof id === "string" && INTENT_ID_RE.test(id);
export const IsValidNoticeId = (id) => typeof id === "string" && NOTICE_ID_RE.test(id);
// Long-term memory entries (§4.10): the same grammar — the id the extraction mints and the projection
// keys on; standby-memory's ValidateMemoryEntry checks the same shape on the way in.
export function NewMemoryEntryId(now = new Date(), rand = () => randomBytes(3).toString("hex")) {
  return NewPrefixedId_("me", MEMORY_ENTRY_ID_RE, "memory entry", now, rand);
}
export const IsValidMemoryEntryId = (id) => typeof id === "string" && MEMORY_ENTRY_ID_RE.test(id);

// The instance token separates two lifetimes of the same agent: a re-created agent can never collide with the
// previous instance's dispatch keys. Issued once at init (standby-cli), stored in agent.json.
const INSTANCE_TOKEN_RE = /^[0-9a-f]{8}$/;
export function NewInstanceToken(rand = () => randomBytes(4).toString("hex")) {
  const token = rand();
  if (!INSTANCE_TOKEN_RE.test(token)) throw new Error(`generated an invalid instance token: ${token}`);
  return token;
}

// sb-<agent>-<instance>-<seq>: the client key standby passes to form one's CreateTask. The seq comes from the
// per-agent dispatch counter in the projection.
export function NewDispatchKey(agent, instance, seq) {
  if (!IsValidAgentName(agent)) Fail_(`invalid agent name: ${JSON.stringify(agent)}`);
  if (!INSTANCE_TOKEN_RE.test(instance)) Fail_(`invalid instance token: ${JSON.stringify(instance)}`);
  if (!Number.isInteger(seq) || seq < 1) Fail_(`invalid dispatch seq: ${JSON.stringify(seq)}`);
  return `sb-${agent}-${instance}-${seq}`;
}

export function ParseDispatchKey(key) {
  if (typeof key !== "string" || !key.startsWith("sb-")) return null;
  const rest = key.slice(3);
  const parts = rest.split("-");
  if (parts.length < 3) return null;
  const seq = Number(parts.pop());
  const instance = parts.pop();
  const agent = parts.join("-");
  if (!Number.isInteger(seq) || seq < 1) return null;
  if (!INSTANCE_TOKEN_RE.test(instance)) return null;
  if (!IsValidAgentName(agent)) return null;
  // Round-trip: only what NewDispatchKey builds parses back.
  return NewDispatchKey(agent, instance, seq) === key ? { agent, instance, seq } : null;
}

// sbr-<agent>-<seq>: the request number stamped on every request standby sends to form one (rulings, cancels,
// delivery — form one's inbox batch key is built from it).
export function NewFormOneRequestNumber(agent, seq) {
  if (!IsValidAgentName(agent)) Fail_(`invalid agent name: ${JSON.stringify(agent)}`);
  if (!Number.isInteger(seq) || seq < 1) Fail_(`invalid request seq: ${JSON.stringify(seq)}`);
  return `sbr-${agent}-${seq}`;
}

export function ParseFormOneRequestNumber(v) {
  if (typeof v !== "string" || !v.startsWith("sbr-")) return null;
  const parts = v.slice(4).split("-");
  const seq = Number(parts.pop());
  const agent = parts.join("-");
  if (!Number.isInteger(seq) || seq < 1) return null;
  if (!IsValidAgentName(agent)) return null;
  return NewFormOneRequestNumber(agent, seq) === v ? { agent, seq } : null;
}

// ---- Paths (§4.3) ---------------------------------------------------------------------------------------

export function AgentPaths(cfg, agent) {
  if (!Obj(cfg) || !Str(cfg.state_root)) throw new Error("AgentPaths needs a config with state_root");
  if (!IsValidAgentName(agent)) throw new Error(`invalid agent name: ${JSON.stringify(agent)}`);
  const dir = join(cfg.state_root, agent);
  const segment = (n) => String(n).padStart(6, "0");
  return {
    agent,
    dir,
    agent_json: join(dir, "agent.json"),
    // The owner token itself is only ever shown once by the CLI; only its hash is stored (§4.9).
    owner_token: join(dir, "owner-token.sha256"),
    // CLI requests delivered while the service holds the lock (§4.3).
    cli_requests: join(dir, "cli-requests"),
    // Append-only event log segments: 000001.jsonl…, rolled over at 4 MB or on a month boundary.
    events_dir: join(dir, "events"),
    events: (n) => join(dir, "events", `${segment(n)}.jsonl`),
    // Content-addressed blobs, sharded by the first two hex chars (plan resolved detail 5).
    blobs_dir: join(dir, "blobs"),
    blob: (sha256) => join(dir, "blobs", sha256.slice(0, 2), sha256),
    // Projection snapshot per finished segment: segment hash, fold version, retained batch keys.
    snapshots_dir: join(dir, "snapshots"),
    snapshot: (n) => join(dir, "snapshots", `${segment(n)}.json`),
    // One directory per wake: assembled input, prompt files, staged actions, read-tool ledger, tail, result.
    wakes_dir: join(dir, "wakes"),
    wake: (wake_id) => join(dir, "wakes", wake_id),
    // Long-term memory (§4.10): index.md + topics/ + versions/ + proposed.jsonl + quarantine.jsonl.
    // The files are version-cut artifacts (standby-memory's snapshot writer refreshes them); live reads
    // always come from the projection.
    memory: join(dir, "memory"),
    memory_index: join(dir, "memory", "index.md"),
    memory_topics: join(dir, "memory", "topics"),
    memory_topic: (topic) => join(dir, "memory", "topics", `${topic}.md`),
    memory_versions: join(dir, "memory", "versions"),
    memory_version: (n) => join(dir, "memory", "versions", String(n)),
    memory_proposed: join(dir, "memory", "proposed.jsonl"),
    memory_quarantine: join(dir, "memory", "quarantine.jsonl"),
    // One bare mirror per whitelisted repo; dispatched clones are built from here (§4.7).
    mirrors_dir: join(dir, "mirrors"),
    mirror: (repo) => join(dir, "mirrors", `${repo}.git`),
    // The coordinator's isolated HOME, rebuilt before every wake.
    home: join(dir, "home"),
    // Fault state lives outside the event log so it can be written when the log itself is the problem.
    fault: join(dir, "fault.json"),
    // Channel tokens, mode 0600, read only by the adapters (plan resolved detail 7).
    secrets_dir: join(dir, "secrets"),
    secret: (name) => join(dir, "secrets", name),
    lock: join(dir, "lock"),
  };
}

// ---- Config (§4.4 fallbacks, §4.5 sweep, §4.16 budgets — 首版取值 4/7) ----------------------------------

export function StandbyConfig(env, data_dir) {
  return {
    // Off unless SESSIONDAE_STANDBY=1; the start gate below adds the form-one and portal conditions.
    enabled: env.SESSIONDAE_STANDBY === "1",
    state_root: resolve(data_dir, "standby"),
    // The event-log segment cap (§4.3: segments roll at 4 MB or a month). null = the appender's own
    // default (SEGMENT_MAX_BYTES in standby-log); the loader passes any other value through — the E3
    // drill compresses it to force rollovers on demand, everything else keeps the production cap.
    segment_rollover_bytes: null,
    // Periodic sweep interval (§4.5): every 30 s, one at a time, due sets are pure functions of the projection.
    sweep_interval_ms: 30_000,
    // Stall detection (§4.5 停机检测): a gap longer than this between sweeps means the service was down or
    // asleep. Every human-facing timeout item waits out sweep_stall_grace_ms from the resume — a decision
    // that lands inside the grace wins over the timeout. The inbound poll is NOT stall-gated: it runs every
    // sweep and paces itself (the gitlab adapter polls ~once a minute).
    sweep_stall_after_ms: 5 * MINUTE,
    sweep_stall_grace_ms: 15 * MINUTE,
    // The sweep's own external calls are hard-timed (§4.13 no I/O without a deadline): the reconcile hook
    // awaits form one inside the single-flight window, so a wedged hook must cut the sweep loose — the next
    // tick runs a fresh pass instead of coalescing onto a dead promise (and starving every other agent's
    // cadence with it). 30 s, the executor's seam discipline.
    hook_timeout_ms: 30_000,
    // Decide's in-lock binding re-verify (§4.8 step 2): a local form-one read that cannot finish in this is
    // wedged — the answer reads as changed (stale), the lock is released, the owner re-answers. Never a
    // hijack, never a hostage.
    verify_timeout_ms: 10_000,
    // Per wake (§4.16). The estimate constants feed the metadata-only context estimate (§4.5 只看元数据 —
    // packing, not assembly; §4.12 re-checks real sizes).
    wake: {
      max_rounds: 20,
      max_cost_usd: 2,
      wall_ms: 10 * MINUTE,
      context_tokens: 30_000,
      max_requests: 5,
      estimate_per_request_tokens: 600,
      estimate_per_thread_entry_tokens: 180,
      // An env-class pause retries after this long (the env error may be one request's content — the retry
      // loop plus the isolation rules sort it out; a quota pause only the owner lifts). Every deferral
      // re-checks within this bound (§4.5 每轮最多 5 分钟) — the countdown never sleeps past it.
      env_retry_ms: 5 * MINUTE,
      defer_max_ms: 5 * MINUTE,
      // A request whose wakes keep aborting on transient errors waits before it wakes again (§4.6 临时错误
      // 退避后重跑): step n of a consecutive transient-abort streak, the last step repeating. The same curve
      // as the intent executor's retries (INTENT_BACKOFF_MS) — one backoff shape across the service.
      transient_abort_backoff_ms: [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE],
    },
    // Wake rate (§4.16): over the cap wakes are deferred, the sweep and deterministic notifications keep running.
    wake_rate: { per_hour: 12, per_day: 100 },
    // Coordinator spend per day incl. digests and memory extraction (§4.16). Model "" = the same model as the
    // dispatched tasks (取值 7); effort low.
    coordinator: { cost_usd_per_day: 30, model: "", effort: "low" },
    // Tasks (§4.16): existing-and-unfinished form-one tasks (own queued requests and orphans excluded), new
    // dispatches per day, task spend per day, and the lifetime dispatch cap per request (over → triage, not queued).
    tasks: {
      max_open: 3,
      dispatches_per_day: 3,
      cost_usd_per_day: 300,
      max_dispatches_per_request: 2,
    },
    // Work items (personal-assistant M2 §5.2, §5.6): no concurrency cap (decision 5) — the day's spend of their
    // sessions is the fallback: past it no new session starts until the UTC day rolls. A running session with no
    // new output for stuck_after_ms is shown to the owner.
    work_items: { cost_usd_per_day: 100, stuck_after_ms: 30 * 60 * 1000 },
    // Intake (§4.16): per person per day / per hour; a single message is capped at the same size as form one's
    // task requirement — over it, only the first bytes are stored and noted (§4.12). The gitlab inbound's
    // poll cadence (m3-t2) — the adapter runs every sweep and paces itself by this (tests compress it).
    intake: {
      requests_per_person_per_day: 5,
      messages_per_person_per_hour: 20,
      max_message_bytes: 100 * 1024,
      poll_every_ms: 60_000,
    },
    // Threads (§4.16, §4.5): to one person per hour, follow-ups per request with the 30 min → 1 h → 2 h backoff.
    thread: {
      messages_to_person_per_hour: 6,
      followups_per_request: 3,
      followup_after_ms: [30 * MINUTE, HOUR, 2 * HOUR],
    },
    // Thread digests (§4.12): scheduled when the undigested coordinator lines / tokens pass these.
    digest: { unpinned_entries_threshold: 20, unpinned_tokens_threshold: 8_000 },
    // Memory extraction (§4.10, m3-t6): one call per speaker over their own increment — the input window
    // is bounded (oldest first, the cursor advances only through what was actually offered), and the
    // result is capped by the extraction schema's candidate ceiling anyway. lessons_min_count is the
    // project-experience candidate floor (m3-t8): a repo's problem category below it on BOTH axes
    // (rejected+deferred, verified) produces no candidate.
    memory: {
    extract_max_messages: 30,
    extract_max_bytes: 40 * 1024,
    lessons_min_count: LESSONS_MIN_COUNT,
    // 整理 (§4.10, standby-consolidate): a same-day second consolidation turns due once the standing
    // preference count grew this much past the last run's anchor, and each run shows at most this many
    // standing preferences with their full text (the rest are slim rows — expirable/keepable, not
    // mergeable).
    consolidate_min_candidates: 4,
    consolidate_max_entries: 24,
  },
    // State wall-clock fallbacks (§4.4). Owned by the sweep on wall-clock timestamps, never by a status counter.
    fallbacks: {
      received_idle_notify_ms: 2 * HOUR,
      received_triage_ms: 24 * HOUR,
      clarifying_remind_ms: 24 * HOUR,
      clarifying_stalled_ms: 72 * HOUR,
      queued_notify_ms: 24 * HOUR,
      queued_escalate_ms: 7 * DAY,
      dispatching_failed_ms: HOUR,
      dispatched_notify_ms: 30 * MINUTE,
      dispatched_stuck_ms: 4 * HOUR,
      delivering_recheck_ms: HOUR,
      cancelling_retry_ms: 10 * MINUTE,
      cancelling_stuck_ms: HOUR,
      // Any intent that has kept failing for this long since its first attempt (§4.8's 503 row): the state's
      // own fallback approval opens beside the still-retrying intent — the owner gains a way out the
      // backoff alone never gives.
      intent_stuck_ms: HOUR,
      // A dispatch PREP that has kept failing for this long since its first defer (§4.13's mirror row:
      // baseline unreachable, spec assembly unreadable): the commit hands the request to the owner as a
      // dispatch failure — the wake cadence is the backoff, this clock is the way out.
      dispatch_prep_stuck_ms: HOUR,
    },
    // Approval timeouts (§4.4), by kind. On timeout the approval's own disposition runs; requests always end.
    approvals: {
      dispatch_ms: 72 * HOUR,
      redispatch_ms: 72 * HOUR,
      escalation_remind_ms: [24 * HOUR, 72 * HOUR],
      escalation_timeout_ms: 7 * DAY,
      quota_ms: 72 * HOUR,
      cancel_task_ms: 72 * HOUR,
      triage_ms: 7 * DAY,
      failure_ms: 7 * DAY,
      foreign_change_ms: 7 * DAY,
      confirm_memory_ms: 30 * DAY,
      // M2: the plan the coordinator proposes before anything is done or published in the owner's name.
      plan_ms: 7 * DAY,
      // M4: a follow-up on a delivered MR that waits for the owner (a reviewer's opinion, a CI fix past its cap).
      follow_up_ms: 7 * DAY,
    },
    // Notifications (§4.5, §4.9): the coordinator's grace before its propose-less approval goes out verbatim,
    // merge window for non-urgent notices, grace past a promise's due time before the owner is told.
    notify: {
      coordinator_grace_ms: 10 * MINUTE,
      digest_merge_ms: 2 * HOUR,
      promise_overdue_grace_ms: HOUR,
    },
  };
}

// Where the service may start at all (§4.3): explicitly opted in, form one enabled and loaded, never portal mode.
// A refusal means: no service, no routes behavior, nothing created — a clear error line in the log, everything else
// about the instance unchanged. Pure, so the loader (standby-loader.mjs) and tests share one rule.
export function StandbyStartGate({ standby_enabled, long_tasks_enabled, portal }) {
  if (standby_enabled !== true) return { start: false, reason: "standby-disabled" };
  if (long_tasks_enabled !== true) return { start: false, reason: "long-tasks-disabled" };
  if (portal === true) return { start: false, reason: "portal-mode" };
  return { start: true, reason: "" };
}

// ---- agent.json (§4.3) ---------------------------------------------------------------------------------

const SECRET_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const EMAIL_RE = /^[^\s<>@]+@[^\s<>@]+$/;
const PosInt_ = (v) => Number.isInteger(v) && v >= 1;
// GitLab project paths as configured: namespace segments, at least one slash (a project always lives in a
// namespace). No leading/trailing slash, no consecutive slashes, no whitespace.
const GITLAB_PROJECT_RE = /^[A-Za-z0-9_.~-]+\/[A-Za-z0-9_.~-]+(\/[A-Za-z0-9_.~-]+)*$/;

// A repo entry: everything form one's task spec needs (identity, checks, init), how standby mirrors and baselines
// it (remote, ref) and how it delivers (§4.7) — plus which external project it is.
function RepoEntry_(v, i) {
  const where = `repos[${i}]`;
  if (!Obj(v)) Fail_(`${where} must be an object`);
  if (!Str(v.repo) || !REPO_KEY_RE.test(v.repo) || v.repo.endsWith(".")) {
    Fail_(`${where}.repo must be a short repository key (letters, digits, . _ -, at most 64)`);
  }
  const remote = Address_(v.remote, `${where}.remote`);
  const ref = v.ref ?? "refs/heads/main";
  if (typeof ref !== "string" || !/^refs\/(heads|tags)\//.test(ref) || /\s/.test(ref) || ref.includes("..")) {
    Fail_(`${where}.ref must be a full refname (default refs/heads/main)`);
  }
  const identity = v.identity ?? DEFAULT_IDENTITY;
  if (!Obj(identity) || !Str(identity.name) || !Str(identity.email) || /[<>\n]/.test(identity.name + identity.email)) {
    Fail_(`${where}.identity must be { name, email }`);
  }
  const delivery = v.delivery ?? {};
  if (!Obj(delivery)) Fail_(`${where}.delivery must be an object`);
  const mode = delivery.mode ?? "local";
  if (mode !== "local" && mode !== "mr") Fail_(`${where}.delivery.mode must be local or mr`);
  let push = null;
  if (mode === "mr") {
    push = {
      // An explicit address (not a remote name — form one's small change §4.15): the push target the executor uses.
      push_remote: Address_(delivery.push_remote, `${where}.delivery.push_remote`),
      // Optional: omitted means the remote's default branch (ls-remote --symref, §4.15). Never a task branch —
      // delivery pushes the task branch itself and opens an MR targeting another branch.
      ...(delivery.target_branch != null
        ? {
            target_branch: (typeof delivery.target_branch === "string"
                && BRANCH_RE.test(delivery.target_branch)
                && !delivery.target_branch.includes("..")
                && !delivery.target_branch.startsWith("lt/")
                ? delivery.target_branch
                : Fail_(`${where}.delivery.target_branch must be a branch name, not under lt/`)),
          }
        : {}),
    };
  }
  const ci = delivery.ci ?? "skip";
  if (ci !== "skip" && ci !== "run") Fail_(`${where}.delivery.ci must be skip or run`);
  if (delivery.mr_pipelines != null && typeof delivery.mr_pipelines !== "boolean") {
    Fail_(`${where}.delivery.mr_pipelines must be true or false`);
  }
  // M6 (design §3): what an issue assigned to the owner in this repo's project becomes — a suggestion the owner
  // accepts (default), or taken over at once ("auto").
  const suggestions = delivery.suggestions ?? "suggest";
  if (suggestions !== "suggest" && suggestions !== "auto") Fail_(`${where}.delivery.suggestions must be suggest or auto`);
  if (v.gitlab_project_id != null && !PosInt_(v.gitlab_project_id)) {
    Fail_(`${where}.gitlab_project_id must be a positive number`);
  }
  return {
    repo: v.repo,
    remote,
    ref,
    identity: { name: identity.name, email: identity.email },
    // The shared form-one validators throw TaskSpecError; re-raise as this file's one error type.
    checks: Try_(v.checks, ValidateChecks, `${where}.checks`),
    init: Try_(v.init, ValidateInit, `${where}.init`),
    delivery: {
      mode,
      ci,
      mr_pipelines: delivery.mr_pipelines === true,
      ...(suggestions === "auto" ? { suggestions } : {}),
      ...(push ?? {}),
    },
    ...(v.gitlab_project_id != null ? { gitlab_project_id: v.gitlab_project_id } : {}),
  };
}

function ExternalIds_(v, where) {
  if (v == null) return [];
  if (!Array.isArray(v)) Fail_(`${where} must be a list of external user ids`);
  const ids = v.map((id, i) => {
    if (!PosInt_(id)) Fail_(`${where}[${i}] must be a positive number`);
    return id;
  });
  return [...new Set(ids)].sort((a, b) => a - b);
}

// The model every standby model call runs on (the coordinator's wakes, the digest, the extractor, the
// consolidation — 取值 7): the server config's coordinator.model when it names one, otherwise the agent's own
// model (the same model as the dispatched tasks). Resolved at CALL time from the live agent config, so a model
// switch (PUT /config, the assistant page's POST /model) reaches the very next call with no restart
// (personal-assistant M1). `agent_config` is the validated config value; null/undefined yields its model as-is.
export function ResolveRunnerModel(cfg, agent_config) {
  const pinned = cfg?.coordinator?.model;
  return typeof pinned === "string" && pinned.trim() !== "" ? pinned : agent_config?.model;
}

// The agent's config as it is RIGHT NOW. A service is handed either the validated config value or the loader's
// live getter (the config hot-reloads: a model switch reaches the next call with no restart) — this is the one
// place that difference is resolved, so no service has to repeat the rule.
export function LiveAgentConfig(agent_config) {
  return typeof agent_config === "function" ? agent_config() : agent_config;
}

// The two above, as ONE call (review 810, round 2: four services — the coordinator, the digest, the extractor,
// the consolidation — each carried a verbatim copy of `const Agent_ = () => LiveAgentConfig(agent_config)` and
// its three-line comment; a change to the rule had to be made four times or one of them silently kept the old
// one). The model a standby model call runs on, resolved from the live config at call time.
export function RunnerModelNow_(cfg, agent_config) {
  return ResolveRunnerModel(cfg, LiveAgentConfig(agent_config));
}

// The UTC day slice and the next UTC midnight, as every standby daily window reckons it (§4.16 — one day
// everywhere, never a local calendar day). ONE pair for the four windows that carried four private copies
// (the consolidation, the digest, the extractor, the wake gate — review 810, round 3 #19): a future change to
// the rule (a schedule-timezone local day, say) is made here, once, not four times with one silently missed.
export const UTC_DAY_MS = 24 * 60 * 60 * 1000;
export const DayOfUtc_ = (ms) => new Date(ms).toISOString().slice(0, 10); // UTC — one day everywhere (§4.16)
export const NextUtcMidnight_ = (ms) => (Math.floor(ms / UTC_DAY_MS) + 1) * UTC_DAY_MS;

// The author value on a request row depends on its origin channel (§4.9): API-origin requests carry the
// requester's login email, channel-origin requests (gitlab) carry the immutable external user id. One pair
// of predicates serves every consumer that must recognize a person from the row — the write gate
// (standby-commit), the provenance fences (standby-context) — so the same person matches under both
// representations. `value` may arrive as a number (gitlab JSON) or its string form (a replayed row).
export function AuthorIsOwner_(value, agent_config) {
  const s = value != null ? String(value) : "";
  if (s === "") return false;
  if (s === agent_config?.owner?.email) return true;
  const own = Number(agent_config?.owner?.external_id);
  return Number.isFinite(own) && Number(s) === own;
}

export function AuthorIsTrustedPerson_(value, agent_config) {
  if (AuthorIsOwner_(value, agent_config)) return true;
  const s = value != null ? String(value) : "";
  if (s === "") return false;
  const n = Number(s);
  return (agent_config?.trusted_requesters ?? []).some((id) => Number(id) === n);
}

// agent.json → the normalized config every consumer reads. Throws StandbyConfigError with a message for the CLI /
// the config route to show. `agent` (the directory name) must match `name` when given.
export function ValidateAgentConfig(config, { agent } = {}) {
  if (!Obj(config)) Fail_("agent config must be an object");
  if (!IsValidAgentName(config.name)) {
    Fail_("name must be lowercase letters, digits . _ - (at most 64, not ending in a dot)");
  }
  if (agent != null && config.name !== agent) {
    Fail_(`name ${JSON.stringify(config.name)} must match the agent directory ${JSON.stringify(agent)}`);
  }
  if (typeof config.instance !== "string" || !INSTANCE_TOKEN_RE.test(config.instance)) {
    Fail_("instance must be the agent's instance token (8 hex digits)");
  }
  const owner = config.owner;
  if (!Obj(owner) || !Str(owner.email) || !EMAIL_RE.test(owner.email)) {
    Fail_("owner.email must be the owner's login email");
  }
  if (owner.external_id != null && !PosInt_(owner.external_id)) {
    Fail_("owner.external_id must be a positive number");
  }
  const model = typeof config.model === "string" ? config.model.trim() : config.model;
  if (!Str(model)) Fail_("model must be a model name");
  if (MODEL_ALIASES.has(model.toLowerCase()) || /\[1m\]$/i.test(model)) {
    Fail_(`model must name a model, not the CLI's alias ${JSON.stringify(model)}`);
  }
  if (config.effort != null && !EFFORT_LEVELS.includes(config.effort)) {
    Fail_(`effort must be one of ${EFFORT_LEVELS.join(", ")}`);
  }
  // Per-agent task budget overrides (§4.16, the agent.json inventory's 预算): form-one's own profile-override
  // merge validates the shape (an unknown key or a non-positive number throws there), re-raised as this file's
  // one error type — the same Try_ pattern the repos' checks/init take. The override rides the dispatch's task
  // spec verbatim; the default profile applies when the field is absent.
  if (config.task_budget != null) {
    Try_(config.task_budget, (v) => ResolveProfile("default", v), "task_budget");
  }
  // No repository is a valid assistant (2026-12-21): it answers, asks, remembers and runs schedules; it can only
  // dispatch work once the owner adds one. The list must still be a list.
  if (!Array.isArray(config.repos)) Fail_("repos must be a list of repositories");
  const seen = new Set();
  const repos = config.repos.map((v, i) => {
    if (Str(v?.repo) && seen.has(v.repo)) Fail_(`repos[${i}].repo ${JSON.stringify(v.repo)} is listed twice`);
    if (Str(v?.repo)) seen.add(v.repo);
    return RepoEntry_(v, i);
  });
  const channel = config.channel ?? {};
  if (!Obj(channel)) Fail_("channel must be an object");
  let gitlab = null;
  if (channel.gitlab != null) {
    const g = channel.gitlab;
    if (!Obj(g)) Fail_("channel.gitlab must be an object");
    if (!Str(g.token_secret) || !SECRET_NAME_RE.test(g.token_secret) || g.token_secret.endsWith(".")) {
      Fail_("channel.gitlab.token_secret must be the name of a file under secrets/");
    }
    const base_url = GitlabOrigin_(g.base_url, "channel.gitlab.base_url");
    const seen_projects = new Set();
    const projects = (g.projects ?? []).map((v, i) => {
      if (!Str(v) || !GITLAB_PROJECT_RE.test(v)) Fail_(`channel.gitlab.projects[${i}] must be a project path like "group/project"`);
      if (seen_projects.has(v)) Fail_(`channel.gitlab.projects[${i}] ${JSON.stringify(v)} is listed twice`);
      seen_projects.add(v);
      return v;
    });
    gitlab = { token_secret: g.token_secret, base_url, projects };
  }
  // M2.3 (personal-assistant M2 design §6.1): the egress — the owner's own token, used ONLY by the egress to push
  // sa/* branches and open issues / Draft MRs in the projects listed here, one per whitelisted repo.
  const egress = config.egress ?? {};
  if (!Obj(egress)) Fail_("egress must be an object");
  let egress_gitlab = null;
  if (egress.gitlab != null) {
    const e = egress.gitlab;
    if (!Obj(e)) Fail_("egress.gitlab must be an object");
    if (!Str(e.token_secret) || !SECRET_NAME_RE.test(e.token_secret) || e.token_secret.endsWith(".")) {
      Fail_("egress.gitlab.token_secret must be the name of a file under secrets/");
    }
    const base_url = GitlabOrigin_(e.base_url, "egress.gitlab.base_url");
    // The owner's token travels only over https (a local test instance excepted) and only to this host (review fix).
    const base = new URL(base_url);
    const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
    if (base.protocol !== "https:" && !local) Fail_("egress.gitlab.base_url must be https (the owner's token travels with every call)");
    if (!Obj(e.projects) || Object.keys(e.projects).length === 0) Fail_("egress.gitlab.projects must map each delivered repo to its GitLab project");
    const projects = {};
    for (const [repo, path] of Object.entries(e.projects)) {
      const rc = repos.find((r) => r.repo === repo) ?? null;
      if (rc == null) Fail_(`egress.gitlab.projects names ${JSON.stringify(repo)}, which is not in repos`);
      const push_to = rc.delivery?.push_remote ?? rc.remote;
      // (review fix) The port is part of the host the token belongs to: over https, the push target is on the
      // egress's own GitLab only when its host:port authority matches base_url — a same-host different-port
      // target passed the hostname check and then never received the token on any push. A non-https target
      // (ssh, a local test instance) carries no token at all: the hostname check stands.
      const push_authority = HttpsAuthority(push_to);
      const on_own_gitlab = push_authority != null && HttpsAuthority(base_url) != null
        ? push_authority === HttpsAuthority(base_url)
        : AddressHost(push_to) === base.hostname.toLowerCase();
      if (!on_own_gitlab) {
        Fail_(`repos ${JSON.stringify(repo)} pushes to ${JSON.stringify(push_to)}, which is not on ${base_url} — the egress pushes only to its own GitLab`);
      }
      if (/^http:\/\//i.test(push_to) && !local) Fail_(`repos ${JSON.stringify(repo)} must be pushed over https`);
      if (!Str(path) || !GITLAB_PROJECT_RE.test(path)) Fail_(`egress.gitlab.projects[${JSON.stringify(repo)}] must be a project path like "group/project"`);
      projects[repo] = path;
    }
    egress_gitlab = { token_secret: e.token_secret, base_url, projects };
  }
  // M3 (personal-assistant M3 design §3): the owner-identity mode (egress.gitlab — GitLab written in the owner's
  // name, approvals only on the Web) and form two's bot mode (channel.gitlab — a dedicated bot account whose
  // comment commands are read) exclude each other. By structure, not by a runtime check: in owner mode there is
  // no command parser running at all — on GitLab the owner's comments and the assistant's look alike.
  if (gitlab != null && egress_gitlab != null) {
    Fail_("channel.gitlab and egress.gitlab cannot both be set: the bot channel (form two) reads GitLab commands, the owner-identity egress (personal assistant) never does — configure one");
  }
  // GitLab triggers are verified by the immutable user number (§4.9) — a channel whose inbound can never
  // distinguish the owner from a username thief is not a channel, it is a hole.
  if (gitlab != null && gitlab.projects.length > 0 && owner.external_id == null) {
    Fail_("owner.external_id is required when channel.gitlab.projects is set");
  }
  return {
    name: config.name,
    instance: config.instance,
    owner: {
      email: owner.email,
      ...(owner.external_id != null ? { external_id: owner.external_id } : {}),
    },
    approvers: ExternalIds_(config.approvers, "approvers"),
    trusted_requesters: ExternalIds_(config.trusted_requesters, "trusted_requesters"),
    model,
    ...(config.effort != null ? { effort: config.effort } : {}),
    ...(config.task_budget != null ? { task_budget: config.task_budget } : {}),
    repos,
    channel: { ...(gitlab ? { gitlab } : {}) },
    ...(egress_gitlab ? { egress: { gitlab: egress_gitlab } } : {}),
    ...ValidateSchedules_(config, repos),
  };
}

// M6 (design §2.1): the owner's scheduled tasks. Each: an id, a 5-field cron rule at least an hour apart, what to do
// (the request's text — its first line the title), an optional whitelisted repo, paused or not. One time zone for all.
export const SCHEDULE_MAX = 20;
export const SCHEDULE_TEXT_MAX = 2000;
export const SCHEDULE_MIN_GAP_MS = 60 * 60 * 1000;
const SCHEDULE_ID_RE = /^sc-[0-9a-z]{4,32}$/;
function ValidateSchedules_(config, repos) {
  const list = config.schedules;
  const out = {};
  if (config.schedule_timezone != null) {
    if (typeof config.schedule_timezone !== "string" || !ValidTimeZone(config.schedule_timezone)) Fail_("schedule_timezone must be an IANA time zone such as Asia/Shanghai");
    out.schedule_timezone = config.schedule_timezone;
  }
  if (config.schedule_max_per_day != null) {
    if (!Number.isInteger(config.schedule_max_per_day) || config.schedule_max_per_day < 1 || config.schedule_max_per_day > 100) Fail_("schedule_max_per_day must be an integer between 1 and 100");
    out.schedule_max_per_day = config.schedule_max_per_day;
  }
  if (list == null) return out;
  if (!Array.isArray(list)) Fail_("schedules must be a list");
  if (list.length > SCHEDULE_MAX) Fail_(`at most ${SCHEDULE_MAX} schedules`);
  const tz = out.schedule_timezone ?? DEFAULT_SCHEDULE_TIMEZONE;
  const seen = new Set();
  out.schedules = list.map((v, i) => {
    const where = `schedules[${i}]`;
    if (!Obj(v)) Fail_(`${where} must be an object`);
    if (typeof v.id !== "string" || !SCHEDULE_ID_RE.test(v.id)) Fail_(`${where}.id must look like sc-xxxx`);
    if (seen.has(v.id)) Fail_(`${where}.id ${v.id} is used twice`);
    seen.add(v.id);
    let cron;
    try {
      cron = ParseCron(v.cron);
    } catch (e) {
      Fail_(`${where}.cron: ${e.message}`);
    }
    if (!EverFires(cron)) Fail_(`${where}.cron never fires (no day of any month matches)`);
    if (!AtMostHourly(cron)) Fail_(`${where}.cron fires more often than once an hour (give the minute field ONE value)`);
    const text = typeof v.text === "string" ? v.text.trim() : "";
    if (text === "") Fail_(`${where}.text is required: what to do`);
    if (text.length > SCHEDULE_TEXT_MAX) Fail_(`${where}.text is over ${SCHEDULE_TEXT_MAX} characters`);
    // The schedule's text is typed into a session like any other message (the shared rule, cli-command-prefix.mjs).
    if (StartsWithCliCommandPrefix(text)) Fail_(`${where}.text may not start with "/", "!" or "#"`);
    if (v.repo != null && !repos.some((r) => r.repo === v.repo)) Fail_(`${where}.repo ${JSON.stringify(v.repo)} is not in repos`);
    if (v.paused != null && typeof v.paused !== "boolean") Fail_(`${where}.paused must be true or false`);
    return { id: v.id, cron: String(v.cron).trim().split(/\s+/).join(" "), text, ...(v.repo != null ? { repo: v.repo } : {}), paused: v.paused === true };
  });
  return out;
}

// A GitLab base URL: a bare origin (scheme://host[:port], no path, no credentials); the company instance by default.
function GitlabOrigin_(value, where) {
  const base_url = value ?? "https://git.sessiondae.invalid";
  let ok_url = false;
  try {
    const u = new URL(base_url);
    ok_url = (u.protocol === "https:" || u.protocol === "http:") && u.origin === base_url && u.username === "" && u.password === "";
  } catch { /* falls through with ok_url false */ }
  if (!ok_url) Fail_(`${where} must be a bare origin (scheme://host[:port], no path, no credentials)`);
  return base_url;
}
