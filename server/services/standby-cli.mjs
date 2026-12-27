// web/server/services/standby-cli.mjs
//
// The local CLI of one standby agent (spec §4.3, §4.9): `init` (create the directory, issue the instance
// token, generate the owner token — shown ONCE — and store its hash, record the owner email and external id),
// `reset-token`, `set-owner`. It never writes the log directly while the service holds the agent lock: it
// first tries the agent lock; acquired (the service is not running) it writes through the same discipline
// itself; not acquired it drops a delivery file into cli-requests/ for the service to apply under its lock —
// the service then refreshes its in-memory token hash, records the events, and notifies the old and new
// owners (§4.3).
//
// The write side of init/reset/set-owner lives here as pure builders (ApplyInit_, ApplyResetToken_,
// ApplySetOwner_) so the CLI's direct path and the service's delivery path go through ONE implementation —
// the two can never drift apart.
//
// Bot dedication (§4.9, m3-t4): these builders stay synchronous and network-free BY CONTRACT — none of
// them checks who the configured gitlab token belongs to. The CALLER (the CLI runner, M3) must run
// VerifyBotDedication (standby-outbound) on the validated config BEFORE ApplyInit_ and refuse with the
// conflicts spelled out; the service's PUT /config holds the same gate for runtime edits (both compare
// against the same pure comparator — one rule, two entry points).

import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { join } from "node:path";

import { AgentPaths, ValidateAgentConfig, StandbyConfigError } from "./standby-paths.mjs";
import { OpenStandbyLog } from "./standby-log.mjs";
import { CheckStandbyEvent } from "./standby-events.mjs";
import { Sha256, WriteFileAtomic_ } from "./standby-blobs.mjs";
import { AcquireLock, LockIdentity, ReleaseLock } from "./long-task-lock.mjs";

export { StandbyConfigError };

// init is once-only: the once-only refusal carries this code, so a caller answers by it and never by
// matching the message's words (the page's create route maps it to 409). Still a StandbyConfigError —
// the CLI's own catch prints its message like every other config refusal.
export const STANDBY_AGENT_EXISTS_CODE = "STANDBY_AGENT_EXISTS";

class StandbyAgentExistsError extends StandbyConfigError {
  constructor(agent) {
    super(`agent ${agent} already exists (init is once-only)`);
    this.code = STANDBY_AGENT_EXISTS_CODE;
  }
}

const DELIVERY_PREFIX = "cli-";
const TOKEN_BYTES = 32;

// The owner token: random, shown once, stored as its hash (§4.9). Its hash is what the API compares.
export function NewOwnerToken() {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, sha256: Sha256(token) };
}

// ---- the pure write builders (one implementation for both paths) --------------------------------------------
//
// Each takes the current agent.json (parsed) or null and the command's payload, and returns
// {config, events, token?, summary}: the new agent.json to persist, the events to append (validated), the
// owner token to hand out when one is issued, and a summary for the cli_delivery_applied event.

const ConfigHash_ = (config) => Sha256(JSON.stringify(config));

export function ApplyInit_(config, { now }) {
  // init is once-only: the agent directory either exists or it does not (the caller checks; this is the
  // second line of defense). `now` is not an event field — the envelope carries the timestamp.
  const validated = ValidateAgentConfig(config, { agent: config?.name });
  return {
    config: validated,
    events: [{
      type: "agent_created",
      name: validated.name,
      instance: validated.instance,
      owner_email: validated.owner.email,
      config_hash: ConfigHash_(validated),
    }],
    at: now,
    summary: `agent ${validated.name} initialized`,
  };
}

// The token itself is never rebuilt here, and the three call shapes are the whole contract:
//  1. {token, sha256} — a pair minted at issuance time (the CLI direct path): recorded, the token rides
//     the result for the CLI's own user.
//  2. {sha256} — a delivery the CLI already showed its user (only the hash rode the file to the service):
//     the hash is recorded, NO token comes back — the service can never reconstruct what it only stored.
//  3. {} — no pre-minted pair: one is minted here, both ride the result.
// A token WITHOUT a hash (shape {token}) can never be stored safely: refused.
export function ApplyResetToken_({ now, token = null, sha256 = null }) {
  if (token != null && sha256 == null) throw new StandbyConfigError("a token shown without its hash can never be stored");
  if (token != null) {
    return { events: [{ type: "owner_token_reset", by: "owner-cli" }], at: now, token_sha256: sha256, token, summary: "owner token reset" };
  }
  if (sha256 != null) {
    return { events: [{ type: "owner_token_reset", by: "owner-cli" }], at: now, token_sha256: sha256, summary: "owner token reset" };
  }
  const minted = NewOwnerToken();
  return { events: [{ type: "owner_token_reset", by: "owner-cli" }], at: now, token_sha256: minted.sha256, token: minted.token, summary: "owner token reset" };
}

export function ApplySetOwner_(config, { email, external_id = null, now }) {
  const validated = ValidateAgentConfig({ ...config, owner: { email, ...(external_id != null ? { external_id } : {}) } }, { agent: config?.name });
  return {
    config: validated,
    events: [
      { type: "owner_changed", old_email: config.owner.email, new_email: email, by: "owner-cli" },
      { type: "config_changed", config_hash: ConfigHash_(validated), by: "owner-cli" },
    ],
    at: now,
    summary: `owner changed to ${email}`,
  };
}

// M2.3 (personal-assistant M2 design §6.1): the egress settings — which GitLab project each delivered repo goes
// to, and the secrets/ file holding the owner's token. The token itself never passes through here.
export function ApplySetEgress_(config, { token_secret = null, base_url = null, projects, now }) {
  // What is not given keeps its configured value (review fix: a token rotation re-pointed a non-default instance).
  const cur = config?.egress?.gitlab ?? null;
  const egress = { gitlab: { token_secret: token_secret ?? cur?.token_secret ?? "gitlab-owner", ...((base_url ?? cur?.base_url) != null ? { base_url: base_url ?? cur.base_url } : {}), projects } };
  const validated = ValidateAgentConfig({ ...config, egress }, { agent: config?.name });
  return {
    config: validated,
    events: [{ type: "config_changed", config_hash: ConfigHash_(validated), by: "owner-cli", reason: "egress.gitlab set" }],
    at: now,
    summary: `egress set: ${Object.entries(projects).map(([r, p]) => `${r}→${p}`).join(", ")}`,
  };
}

/** The owner's GitLab token into secrets/<name>, 0600, atomically. Never logged, never in an event. */
export function WriteEgressToken(paths, name, token) {
  const t = String(token ?? "").trim();
  if (t === "" || /\s/.test(t)) throw new StandbyConfigError("the token must be one non-empty word (paste it on stdin)");
  mkdirSync(paths.secrets_dir, { recursive: true });
  WriteFileAtomic_(paths.secret(name), `${t}\n`, 0o600);
}

// ---- persistence helpers -----------------------------------------------------------------------------------

// The agent-owned files are single-user secrets (the hash still lets an attacker test guesses offline):
// 0600, never the umask default — a multi-user host must not read them. Atomic (tmp + rename): a crash
// mid-write must leave the previous file, never a truncated one the loader cannot read. The writer also
// re-chmods, because a rewrite of a pre-existing file keeps its old mode otherwise.
function WriteAgentJson_(paths, config) {
  WriteFileAtomic_(paths.agent_json, JSON.stringify(config, null, 2), 0o600);
}

function WriteTokenHash_(paths, sha256) {
  WriteFileAtomic_(paths.owner_token, `${sha256}\n`, 0o600);
}

// review 811 #13: the once-only guard of `init` — both paths (direct and delivery) ask the same
// question of the same file, so the check itself is one helper, not two inline copies.
// Absent or unreadable agent.json means init may proceed; a readable one means the agent exists.
function RefuseExistingAgent_(paths, agent) {
  let existing = null;
  try { existing = JSON.parse(readFileSync(paths.agent_json, "utf8")); } catch { /* unreadable or absent: init may proceed */ }
  if (existing != null) throw new StandbyAgentExistsError(agent);
}

function AppendEvents_(paths, events) {
  // The log keeps no handle — OpenStandbyLog reads and appends per call (fsync inside); no Close exists.
  // The batch key must be unique per CALL, not per millisecond: the log dedupes keys forever, so two
  // distinct direct-path commands inside the same millisecond would share `cli:<ts>` and the second batch
  // would be silently dropped — the CLI would print success while its events never landed. The delivery
  // id below already carries a random suffix for the same reason; this one now does too.
  const log = OpenStandbyLog(paths);
  log.Append(`cli:${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`, events);
}

// set_egress's apply-and-record — ONE routine for both paths (review fix, MR !810 #48: it was written out
// twice, event literal included): the new config to agent.json, then the builder's events with the
// applied-marker, in one append through the path's own seam (the CLI's direct write under the lock, the
// service's delivery path).
function RecordSetEgress_(paths, applied, at, append) {
  WriteAgentJson_(paths, applied.config);
  append([...applied.events, { type: "cli_delivery_applied", kind: "set_egress", at, summary: applied.summary }]);
}

// ---- the delivery path (service holds the lock) -------------------------------------------------------------
//
// A delivery is a JSON file in cli-requests/: {id, kind, payload, at}. The service (m1-t15) reads and applies
// them under its lock, in id order (files are prefixed with a sortable id), then removes the file. Pure
// helpers here so the service's side and the CLI's side agree on the shape.

export function WriteCliDelivery(paths, { kind, payload }) {
  const id = `${Date.now().toString(36).padStart(10, "0")}-${randomBytes(4).toString("hex")}`;
  const delivery = { id, kind, payload, at: new Date().toISOString() };
  // 0600: a delivery may carry an owner-token hash (never the token itself — only its hash is written
  // anywhere); even the hash is single-user. Atomic, so a crash leaves no half-written delivery to skip.
  WriteFileAtomic_(join(paths.cli_requests, `${DELIVERY_PREFIX}${id}.json`), JSON.stringify(delivery, null, 2), 0o600);
  return delivery;
}

export function ReadCliDeliveries(paths) {
  try {
    const names = readdirSync(paths.cli_requests).filter((n) => n.startsWith(DELIVERY_PREFIX) && n.endsWith(".json")).sort();
    const out = [];
    for (const name of names) {
      try {
        const parsed = JSON.parse(readFileSync(join(paths.cli_requests, name), "utf8"));
        if (parsed?.id && parsed?.kind && typeof parsed.payload === "object") out.push({ file: name, ...parsed });
      } catch {
        // An unparseable delivery stays for the service's fault path — here it is skipped, not deleted.
      }
    }
    return out;
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}

export function RemoveCliDelivery(paths, file) {
  try {
    rmSync(join(paths.cli_requests, file), { force: true });
  } catch {
    // removing a delivery that is already gone is fine
  }
}

// Applying one delivery: the SAME builders as the direct path, plus the applied-marker event. The service
// calls this under its agent lock with the projection's config in hand; it returns what to persist and what
// token was issued (the service can no longer show it — the CLI showed it at delivery time; the hash is
// read from disk per request, so the write itself is the refresh).
//
// `append_events` is the service's seam: the service passes its OWN long-lived log appender so the events
// land in the one instance that owns the segment's tail (a second OpenStandbyLog would leave the service's
// instance repairing the file — truncating these very events away). The service's seam batches under
// `cli:${delivery.id}`: a crash between append and remove replays the same key and skips wholesale, where
// the direct path's fresh key is fine because it runs once with no replay.
export function ApplyCliDelivery(paths, delivery, { read_config, append_events = null }) {
  const append = append_events != null
    ? (events) => append_events(`cli:${delivery.id}`, events)
    : (events) => AppendEvents_(paths, events);
  if (delivery.kind === "init") {
    const r = ApplyInit_(delivery.payload.config, { now: delivery.at });
    WriteAgentJson_(paths, r.config);
    WriteTokenHash_(paths, delivery.payload.token_sha256);
    append([...r.events, { type: "cli_delivery_applied", kind: "init", at: delivery.at, summary: r.summary }]);
    return { ...r, via: "delivery" };
  }
  if (delivery.kind === "reset_token") {
    const config = read_config();
    // The pair was minted at delivery time; the service persists only the hash (no token comes back).
    const r = ApplyResetToken_({ now: delivery.at, sha256: delivery.payload.token_sha256 });
    WriteTokenHash_(paths, delivery.payload.token_sha256);
    append([...r.events, { type: "cli_delivery_applied", kind: "reset_token", at: delivery.at, summary: r.summary }]);
    return { ...r, config, via: "delivery" };
  }
  if (delivery.kind === "set_egress") {
    const config = read_config();
    const r = ApplySetEgress_(config, { ...delivery.payload, now: delivery.at });
    RecordSetEgress_(paths, r, delivery.at, append);
    return { ...r, via: "delivery" };
  }
  if (delivery.kind === "set_owner") {
    const config = read_config();
    const r = ApplySetOwner_(config, { ...delivery.payload, now: delivery.at });
    WriteAgentJson_(paths, r.config);
    append([...r.events, { type: "cli_delivery_applied", kind: "set_owner", at: delivery.at, summary: r.summary }]);
    return { ...r, via: "delivery" };
  }
  throw new StandbyConfigError(`unknown cli delivery kind: ${JSON.stringify(delivery.kind)}`);
}

// ---- the command entry points ------------------------------------------------------------------------------

/**
 * `init`: create the agent (the ONLY command that may run without an existing agent.json). Never allowed to
 * clobber: an existing agent.json with a valid config is an error, not a re-init.
 *
 * Bot dedication (§4.9): the CALLER must run `VerifyBotDedication` on the validated config BEFORE the agent
 * exists — the spec's rule is 「建 agent 与改配置时按令牌查一次」, and PUT /config only guards the second
 * half. `verify_bot` is the seam (production: standby-outbound's VerifyBotDedication over `paths`; the
 * secret file must already sit at `secrets/<token_secret>`, which the operator places before init). The
 * check is async because it is one network round-trip; a config with no gitlab channel answers ok without
 * touching the network, so the no-channel path stays effectively synchronous.
 */
export async function CliInit(cfg, { agent, config, now = () => new Date().toISOString(), verify_bot = null }) {
  const paths = AgentPaths(cfg, agent);
  const at = now();
  const { token, sha256 } = NewOwnerToken();
  const r = ApplyInit_({ ...config, name: agent }, { now: at });
  // The bot-dedication gate runs on the VALIDATED config, before anything is written: the service's account
  // may never be the owner's, an approver's, or a requester's own account. Refusing here (with the conflicts
  // spelled out) is the only place the rule can hold for creation — PUT /config guards edits only.
  if (typeof verify_bot === "function") {
    const verdict = await verify_bot(r.config);
    if (verdict != null && verdict.ok === false) {
      const who = verdict.bot != null ? ` (token belongs to ${verdict.bot.username ?? verdict.bot.id ?? "an unknown account"})` : "";
      const conflicts = Array.isArray(verdict.conflicts) ? verdict.conflicts.join(", ") : String(verdict.conflicts ?? "");
      throw new StandbyConfigError(`the gitlab token is not a dedicated bot account${who}: ${conflicts}`);
    }
  }
  // The token itself never touches disk: the delivery carries only its hash, and the plaintext exists only
  // in this process's return value, shown once to the CLI's user.
  const payload = { config: r.config, token_sha256: sha256 };

  // The direct path: acquire the agent lock and write it all ourselves. The lock is form-one's own file
  // lock — a running service holds it, and then the delivery path below is the only way in.
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  // The agent's own tree is owner-only; `mode` only applies at creation, so harden an existing one too.
  try { chmodSync(paths.dir, 0o700); } catch { /* best effort on platforms without modes */ }
  const identity = LockIdentity(`standby:${agent}`);
  const lock = AcquireLock(paths.lock, identity);
  if (lock.acquired) {
    try {
      RefuseExistingAgent_(paths, agent);
      // agent.json goes LAST: the once-only guard keys on it, so a crash before it leaves nothing that
      // blocks the next init — the events and token hash already on disk are inert without it, and the
      // re-run completes (the events re-append under a fresh key; the fold applies both benignly).
      WriteTokenHash_(paths, sha256);
      AppendEvents_(paths, [...r.events, { type: "cli_delivery_applied", kind: "init", at, summary: r.summary }]);
      WriteAgentJson_(paths, r.config);
    } finally {
      ReleaseLock(paths.lock, identity);
    }
    return { via: "direct", token, config: r.config };
  }

  // The delivery path: the service applies it and notifies the owners; the token it carries was minted HERE
  // and is shown to this CLI's user now — the service only ever stores the hash. The once-only rule is checked
  // HERE too (M1 review P2-4): the service would refuse and drop the delivery, but this CLI would already have
  // said "created" and printed a token that never becomes valid.
  RefuseExistingAgent_(paths, agent);
  const delivery = WriteCliDelivery(paths, { kind: "init", payload });
  return { via: "delivery", token, delivery, config: r.config };
}

/** `reset-token`: the old token dies the moment the new one is recorded (either path). */
export function CliResetToken(cfg, { agent, now = () => new Date().toISOString() }) {
  const paths = AgentPaths(cfg, agent);
  const at = now();
  ReadAgentConfig_(paths); // reset requires an existing agent
  const { token, sha256 } = NewOwnerToken();
  const payload = { token_sha256: sha256 }; // never the token itself (see init)

  const identity = LockIdentity(`standby:${agent}`);
  const lock = AcquireLock(paths.lock, identity);
  if (lock.acquired) {
    try {
      WriteTokenHash_(paths, sha256);
      // The pair minted above is passed through so the builder records exactly what was written.
      const r = ApplyResetToken_({ now: at, token, sha256 });
      AppendEvents_(paths, [...r.events, { type: "cli_delivery_applied", kind: "reset_token", at, summary: r.summary }]);
    } finally {
      ReleaseLock(paths.lock, identity);
    }
    return { via: "direct", token };
  }

  const delivery = WriteCliDelivery(paths, { kind: "reset_token", payload });
  return { via: "delivery", token, delivery };
}

/** `set-owner`: change the owner; the service notifies old and new (its delivery path). */
export function CliSetOwner(cfg, { agent, email, external_id = null, now = () => new Date().toISOString() }) {
  const paths = AgentPaths(cfg, agent);
  const at = now();
  const config = ReadAgentConfig_(paths);
  const payload = { email, ...(external_id != null ? { external_id } : {}) };

  const identity = LockIdentity(`standby:${agent}`);
  const lock = AcquireLock(paths.lock, identity);
  if (lock.acquired) {
    try {
      const r = ApplySetOwner_(config, { ...payload, now: at });
      WriteAgentJson_(paths, r.config);
      AppendEvents_(paths, [...r.events, { type: "cli_delivery_applied", kind: "set_owner", at, summary: r.summary }]);
    } finally {
      ReleaseLock(paths.lock, identity);
    }
    return { via: "direct", config };
  }

  const delivery = WriteCliDelivery(paths, { kind: "set_owner", payload });
  return { via: "delivery", delivery };
}

/** `egress`: set the egress projects (+ the token file, when one is given) — direct, or the service's delivery. */
export function CliSetEgress(cfg, { agent, projects, token = null, token_secret = null, base_url = null, now = () => new Date().toISOString() }) {
  const paths = AgentPaths(cfg, agent);
  const at = now();
  const config = ReadAgentConfig_(paths);
  const payload = { ...(token_secret != null ? { token_secret } : {}), ...(base_url != null ? { base_url } : {}), projects };
  // Built and validated once, before anything is written (the token file goes down first); the same result is
  // what the direct path records below — never a second, diverging computation.
  const applied = ApplySetEgress_(config, { ...payload, now: at });
  if (token != null) WriteEgressToken(paths, applied.config.egress.gitlab.token_secret, token);

  const identity = LockIdentity(`standby:${agent}`);
  const lock = AcquireLock(paths.lock, identity);
  if (lock.acquired) {
    try {
      RecordSetEgress_(paths, applied, at, (events) => AppendEvents_(paths, events));
    } finally {
      ReleaseLock(paths.lock, identity);
    }
    return { via: "direct", paths, base_url: applied.config.egress.gitlab.base_url };
  }
  const delivery = WriteCliDelivery(paths, { kind: "set_egress", payload });
  return { via: "delivery", delivery, paths, base_url: applied.config.egress.gitlab.base_url };
}

/**
 * Where `egress` would put the token for this agent and which GitLab it belongs to — the same builder
 * CliSetEgress applies, run on the current config with nothing written. The entry needs both BEFORE the token
 * file is replaced (MR !810 review #50: a token that is pasted over a working one is confirmed with GitLab
 * first, and the file is left alone when GitLab refuses it).
 */
export function EgressTarget(cfg, { agent, projects, token_secret = null, base_url = null, now = () => new Date().toISOString() }) {
  const paths = AgentPaths(cfg, agent);
  const config = ReadAgentConfig_(paths);
  const target = ApplySetEgress_(config, { token_secret, base_url, projects, now: now() });
  const gitlab = target.config.egress.gitlab;
  return { token_file: paths.secret(gitlab.token_secret), base_url: gitlab.base_url };
}

function ReadAgentConfig_(paths) {
  try {
    const parsed = JSON.parse(readFileSync(paths.agent_json, "utf8"));
    return ValidateAgentConfig(parsed, { agent: paths.agent });
  } catch (e) {
    if (e.code === "ENOENT") throw new StandbyConfigError(`agent ${paths.agent} is not initialized (run init first)`);
    throw e;
  }
}

function ReadTokenHash_(paths) {
  try {
    return readFileSync(paths.owner_token, "utf8").trim();
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
