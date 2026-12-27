// web/server/services/team-store.mjs
//
// Disk-backed team metadata store for Agent Teams.
//
// Layout (rooted at <effective_home>/.claude/teams/):
//   teams/
//   ├── <team-id>/
//   │   ├── meta.json        — team identity, members, lead, token
//   │   ├── tasks.json       — task list (managed by team-task-store)
//   │   ├── events.log       — JSONL audit log
//   │   └── artifacts/       — worker output dump (passed by reference)
//   └── index.json           — { teams: [{ id, name, created_at, status }] }
//
// Concurrency model:
//   - meta.json writes go through `WriteMetaUnderMutex(mutator)` — the
//     CALLER is responsible for holding the per-team mutex (see TeamAcl).
//     This function does NOT acquire the mutex; it only enforces the
//     §4 invariant before atomic-write.
//   - index.json writes go through `AppendToIndex_Locked` which uses
//     proper-lockfile to serialize cross-team creation/dissolution.
//
// Invariant (spec §4 YL-R2): there must exist m ∈ member_sessions such
// that m.session_id == meta.lead_session_id && m.agent_id == meta.lead_agent_id.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";

function GenToken() {
  return randomBytes(32).toString("hex");
}

function AtomicWriteJson(path, data) {
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  renameSync(tmp, path);
}

function ValidateMetaInvariant(meta) {
  if (!meta.lead_agent_id || !meta.lead_session_id) {
    throw new Error("meta invariant: missing lead_agent_id / lead_session_id");
  }
  if (!Array.isArray(meta.member_sessions) || meta.member_sessions.length === 0) {
    throw new Error("meta invariant: member_sessions must be non-empty");
  }
  const ok = meta.member_sessions.some(
    (m) => m.agent_id === meta.lead_agent_id && m.session_id === meta.lead_session_id,
  );
  if (!ok) throw new Error("meta invariant: lead must appear in member_sessions");
}

export class TeamStore {
  /**
   * @param {string | { teams_root: string }} root_or_opts  Legacy home string or explicit canonical teams root.
   */
  constructor(root_or_opts) {
    const teams_root = root_or_opts && typeof root_or_opts === "object"
      ? root_or_opts.teams_root
      : (root_or_opts ? join(root_or_opts, ".claude", "teams") : "");
    if (!teams_root) throw new Error("TeamStore: teams_root required (effective_home required for legacy constructor)");
    this.teams_root = resolve(teams_root);
    this.index_path = join(this.teams_root, "index.json");
  }

  TeamDir_(team_id) { return join(this.teams_root, team_id); }
  /** Public alias of TeamDir_ — used by callers that need the absolute
   *  team directory path BEFORE CreateTeam_Internal runs (e.g. the env
   *  block passed to a teammate PTY needs SESSIONDAE_TEAM_DIR up front). */
  TeamDir(team_id) { return this.TeamDir_(team_id); }
  MetaPath_(team_id) { return join(this.TeamDir_(team_id), "meta.json"); }
  ArtifactsDir_(team_id) { return join(this.TeamDir_(team_id), "artifacts"); }
  TasksPath_(team_id) { return join(this.TeamDir_(team_id), "tasks.json"); }

  /**
   * Pre-allocate a (team_id, team_token) pair before disk init.  Used by
   * TeamLifecycle.CreateTeam so the lead PTY can be spawned with the
   * correct SESSIONDAE_TEAM_ID / SESSIONDAE_TEAM_TOKEN / SESSIONDAE_TEAM_DIR env
   * values — the team_id has to exist before the spawner runs, but the
   * meta.json can't be written until we have the lead's session_id back.
   *
   * Caller MUST pass the returned ids back into CreateTeam_Internal so the
   * disk-side identity matches what was injected into env.
   *
   * @returns {{ team_id: string, team_token: string }}
   */
  ReserveTeamId() {
    return { team_id: randomUUID(), team_token: GenToken() };
  }

  EnsureRoot_() {
    if (!existsSync(this.teams_root)) mkdirSync(this.teams_root, { recursive: true });
  }

  /**
   * Read meta.json without locking. Caller is responsible for mutex if the
   * read participates in a read-modify-write cycle.
   * @returns {object | null}
   */
  ReadMeta(team_id) {
    const p = this.MetaPath_(team_id);
    if (!existsSync(p)) return null;
    return JSON.parse(readFileSync(p, "utf8"));
  }

  /**
   * Apply `mutator(meta) => next_meta`, validate the §4 invariant, and
   * atomically replace meta.json. Caller MUST hold the per-team mutex.
   * Throws if team does not exist or invariant violated (no write occurs).
   * @returns {object} the new meta
   */
  WriteMetaUnderMutex(team_id, mutator) {
    const cur = this.ReadMeta(team_id);
    if (!cur) throw new Error(`team ${team_id} not found`);
    const next = mutator(cur);
    if (!next || typeof next !== "object") {
      throw new Error("WriteMetaUnderMutex: mutator must return next meta");
    }
    ValidateMetaInvariant(next);
    AtomicWriteJson(this.MetaPath_(team_id), next);
    return next;
  }

  /**
   * Read index.json (no locking — fine for snapshot reads).
   * @returns {{ teams: Array<{ id: string, name: string, created_at: number, status: string }> }}
   */
  ReadIndex() {
    if (!existsSync(this.index_path)) return { teams: [] };
    return JSON.parse(readFileSync(this.index_path, "utf8"));
  }

  /**
   * Append a team entry to index.json under a cross-team flock. Internal —
   * called by CreateTeam_Internal.
   */
  async AppendToIndex_Locked_(team_id, name, created_at) {
    this.EnsureRoot_();
    // Ensure the index file exists before locking — proper-lockfile requires
    // the target to exist.
    if (!existsSync(this.index_path)) {
      AtomicWriteJson(this.index_path, { teams: [] });
    }
    const release = await lockfile.lock(this.index_path, {
      retries: { retries: 5, minTimeout: 50, maxTimeout: 500 },
      stale: 10_000,
    });
    try {
      const idx = this.ReadIndex();
      idx.teams.push({ id: team_id, name, created_at, status: "active" });
      AtomicWriteJson(this.index_path, idx);
    } finally {
      await release();
    }
  }

  /**
   * Mark a team's index entry as dissolved (under the same cross-team flock).
   */
  async MarkIndexDissolved_Locked_(team_id) {
    if (!existsSync(this.index_path)) return;
    const release = await lockfile.lock(this.index_path, {
      retries: { retries: 5, minTimeout: 50, maxTimeout: 500 },
      stale: 10_000,
    });
    try {
      const idx = this.ReadIndex();
      const hit = idx.teams.find((t) => t.id === team_id);
      if (hit) hit.status = "dissolved";
      AtomicWriteJson(this.index_path, idx);
    } finally {
      await release();
    }
  }

  /**
   * Create a new team on disk and append to the index.
   * Does NOT take any per-team mutex (the team_id is fresh — nothing else
   * can race on it).  Returns the persisted meta object (with team_token).
   *
   * @param {object} args
   * @param {string} args.name
   * @param {string} args.workspace
   * @param {string} args.lead_agent_id
   * @param {string} args.lead_agent_name
   * @param {string} args.lead_session_id
   * @param {Array<{session_id: string, agent_id: string, agent_name: string}>} args.member_sessions
   *        Must include the lead entry; invariant is validated.
   * @param {number} [args.max_members=8]
   * @returns {Promise<object>}
   */
  async CreateTeam_Internal({
    name,
    workspace,
    lead_agent_id,
    lead_agent_name,
    lead_session_id,
    member_sessions,
    max_members = 8,
    team_id: reserved_team_id,
    team_token: reserved_team_token,
  }) {
    if (!name || !workspace || !lead_agent_id || !lead_session_id) {
      throw new Error("CreateTeam_Internal: name, workspace, lead_agent_id, lead_session_id required");
    }
    // Accept pre-reserved identity (from ReserveTeamId) so the lead PTY's
    // env values match the eventual on-disk team_id. If absent, generate
    // here for backwards compatibility with callers that don't need a
    // pre-spawn id.
    const team_id = reserved_team_id || randomUUID();
    const team_token = reserved_team_token || GenToken();
    const created_at = Date.now();

    const dir = this.TeamDir_(team_id);
    mkdirSync(this.ArtifactsDir_(team_id), { recursive: true });

    const meta = {
      version: 1,
      id: team_id,
      name,
      workspace,
      lead_session_id,
      lead_agent_id,
      lead_agent_name,
      member_sessions,
      team_token,
      created_at,
      status: "active",
      max_members,
    };
    ValidateMetaInvariant(meta);

    AtomicWriteJson(this.MetaPath_(team_id), meta);
    AtomicWriteJson(this.TasksPath_(team_id), { version: 1, tasks: [] });
    await this.AppendToIndex_Locked_(team_id, name, created_at);
    return meta;
  }

  /**
   * Return all teams from the index, joined with on-disk meta when present.
   * Teams with missing meta.json (e.g. partially dissolved) are filtered out.
   * @returns {Array<object>}
   */
  ListTeams() {
    const idx = this.ReadIndex();
    return idx.teams
      .map((entry) => {
        const meta = this.ReadMeta(entry.id);
        return meta ? { ...meta, index_status: entry.status } : null;
      })
      .filter(Boolean);
  }

  /**
   * Convenience wrapper for ReadMeta with same null-on-missing semantics.
   * @returns {object | null}
   */
  GetTeam(team_id) {
    return this.ReadMeta(team_id);
  }

  /**
   * Mark a team dissolved: flip meta.status="dissolved", update index entry,
   * remove the artifacts/ directory.  Caller MUST hold the per-team mutex
   * (the meta write goes through WriteMetaUnderMutex).  Returns the post-
   * mutation meta, or null if the team did not exist.
   *
   * The `_LockedInternal_` suffix signals (a) this method participates in
   * the per-team mutex protocol — callers are responsible for acquisition —
   * and (b) it is internal to the Lifecycle layer; routes/WS handlers MUST
   * go through TeamLifecycle.DissolveTeam, which wraps this in the mutex.
   *
   * NOTE: tasks.json and events.log are deliberately kept on disk — they
   * may be referenced by post-mortem tooling.  Cleanup is a separate ops
   * concern.
   */
  async DissolveTeam_LockedInternal_(team_id) {
    const cur = this.ReadMeta(team_id);
    if (!cur) return null;
    const next = this.WriteMetaUnderMutex(team_id, (m) => ({
      ...m,
      status: "dissolved",
      dissolved_at: Date.now(),
    }));
    await this.MarkIndexDissolved_Locked_(team_id);
    return next;
  }

  /**
   * Boot-time scan: read every team's meta.json and return [{ team_id, team_token, status }]
   * so the TeamAcl can rehydrate its in-memory token map.  Tolerates
   * missing/corrupt meta.json (logs to console, skips that team).
   * @returns {Array<{ team_id: string, team_token: string, status: string }>}
   */
  ScanForAclRehydration() {
    const idx = this.ReadIndex();
    const out = [];
    for (const entry of idx.teams) {
      try {
        const meta = this.ReadMeta(entry.id);
        if (!meta || !meta.team_token) continue;
        out.push({ team_id: meta.id, team_token: meta.team_token, status: meta.status });
      } catch (e) {
        console.warn(`[team-store] skip corrupt meta for ${entry.id}: ${e.message}`);
      }
    }
    return out;
  }
}

// Test-only helper to nuke a team directory.  Not exported through the
// boot wiring — only the tests reach for this.
export function _RemoveTeamDirForTest(store, team_id) {
  const dir = store.TeamDir_(team_id);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
