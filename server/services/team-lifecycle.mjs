// web/server/services/team-lifecycle.mjs
//
// Orchestration for the Agent Teams lifecycle: ties together TeamStore,
// TeamAcl, TeamWatcher and the existing PtyManager/SessionStore so that
// HTTP/WS routes can call high-level intent methods without knowing the
// disk layout or mutex protocol.
//
// Concurrency contract (spec §5.5 / R3):
//   - CreateTeam:        no team_id exists yet → no mutex needed
//   - SpawnTeammate:     CALLER must hold the per-team mutex
//                        (route handler does `acl.GetMutex(id).runExclusive`)
//   - ReassignLead:      CALLER must hold the per-team mutex
//   - DissolveTeam:      CALLER must hold the per-team mutex
//   - RegisterTeammate:  fast path is unlocked (no meta drift); drift path
//                        takes the per-team mutex
//
// PTY spawn is injected via `spawn_session_pty(args) => { session_id, pid }`
// so tests can run without a real sessionDae CLI binary.  In production this
// wraps SessionStore.Create + PtyManager.Spawn with the standard
// HandlePtyData/HandlePtyExit callbacks and the team-mode env vars below.
//
// Team-mode environment variables injected into every teammate PTY.
// The CLI's sessionDae/src/team/env.ts:GetTeamConfig() requires ALL 7 to
// be present and well-formed before the team plugin will register its
// tools.  Drift here will throw on first PTY exec, leaving the user with
// a broken CLI and no way to participate in the team.
//   SESSIONDAE_TEAM_ID         — UUID of the team (also a member of the URL)
//   SESSIONDAE_AGENT_ID        — this teammate's stable agent_id
//   SESSIONDAE_AGENT_ROLE      — "lead" | "member" (enum-validated by CLI)
//   SESSIONDAE_TEAM_DIR        — absolute path to ~/.claude/teams/<team_id>/
//   SESSIONDAE_WEB_PORT        — loopback port (decimal string, validated 1..65535)
//   SESSIONDAE_TEAM_TOKEN      — bearer token sent as X-SessionDae-Team-Token
//   SESSIONDAE_SESSION_ID      — the PTY session_id (matches sessions.json row)
//
// The legacy SESSIONDAE_LOOPBACK_URL / SESSIONDAE_AGENT_NAME / SESSIONDAE_TEAM_ROLE
// names were never read by the CLI and are intentionally removed.
import {
  MakeTeamCreatedMessage,
  MakeTeamDissolvedMessage,
  MakeTeamMemberAddedMessage,
  MakeTeamLeadChangedMessage,
} from "../protocol.mjs";

export class TeamLifecycle {
  /**
   * @param {object} deps
   * @param {object} deps.ctx                AppContext (used for broadcasting)
   * @param {import("./team-store.mjs").TeamStore} deps.team_store
   * @param {import("./team-acl.mjs").TeamAcl} deps.team_acl
   * @param {import("./team-watcher.mjs").TeamWatcher} deps.team_watcher
   * @param {object} deps.pty_manager        PtyManager (Kill, GetSession, ...)
   * @param {(args: object) => { session_id: string, pid: number }} deps.spawn_session_pty
   *        Injected PTY spawner.  Receives:
   *          { workspace, agent_name, team_env: {...}, role: "lead"|"member" }
   *        and must return the new session_id (already registered with
   *        session_store) plus the PID.
   * @param {(msg: object) => void} [deps.broadcast]  Optional broadcast hook
   *        (defaults to wss.clients fan-out via ctx).
   */
  constructor({ ctx, team_store, team_acl, team_watcher, pty_manager, spawn_session_pty, broadcast }) {
    if (!team_store) throw new Error("TeamLifecycle: team_store required");
    if (!team_acl) throw new Error("TeamLifecycle: team_acl required");
    if (!team_watcher) throw new Error("TeamLifecycle: team_watcher required");
    if (!pty_manager) throw new Error("TeamLifecycle: pty_manager required");
    if (typeof spawn_session_pty !== "function") {
      throw new Error("TeamLifecycle: spawn_session_pty required");
    }
    this.ctx = ctx;
    this.team_store = team_store;
    this.team_acl = team_acl;
    this.team_watcher = team_watcher;
    this.pty_manager = pty_manager;
    this.spawn_session_pty = spawn_session_pty;
    this.broadcast = broadcast || ((msg) => this.DefaultBroadcast_(msg));
  }

  DefaultBroadcast_(msg) {
    if (!this.ctx || !this.ctx.wss) return;
    const payload = JSON.stringify(msg);
    for (const client of this.ctx.wss.clients) {
      if (client.readyState === client.OPEN) client.send(payload);
    }
    try { this.ctx?.node_mirror_publish?.(msg, msg?.session_id ?? null); } catch {}
  }

  /**
   * Build the env block passed into a teammate's PTY.  The shape exactly
   * matches the 7-var contract enforced by sessionDae/src/team/env.ts:
   * GetTeamConfig() — any deviation throws on first PTY exec.
   *
   * Pulled out so tests can introspect what would be injected; also called
   * via the `make_team_env(session_id)` callback in CreateTeam /
   * SpawnTeammate so that SESSIONDAE_SESSION_ID is the id of the freshly
   * created session row (only known *after* the spawner calls
   * session_store.Create).
   */
  BuildTeamEnv_({ team_id, team_token, agent_id, role, team_dir, web_port, session_id }) {
    return {
      SESSIONDAE_TEAM_ID: team_id,
      SESSIONDAE_AGENT_ID: agent_id,
      SESSIONDAE_AGENT_ROLE: role,
      SESSIONDAE_TEAM_DIR: team_dir,
      SESSIONDAE_WEB_PORT: String(web_port),
      SESSIONDAE_TEAM_TOKEN: team_token,
      SESSIONDAE_SESSION_ID: session_id,
    };
  }

  /**
   * Extract the port number from a loopback URL like "http://127.0.0.1:3000".
   * Throws on malformed input — CreateTeam / SpawnTeammate reject early
   * so we never half-spawn a PTY with a broken SESSIONDAE_WEB_PORT.
   */
  ParseWebPort_(loopback_url) {
    const u = new URL(loopback_url);
    const port = parseInt(u.port, 10);
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      throw new Error(`invalid loopback_url port: ${loopback_url}`);
    }
    return port;
  }

  /**
   * Create a new team.
   *
   * @param {object} args
   * @param {string} args.name
   * @param {string} args.workspace
   * @param {{ agent_id: string, agent_name: string }} args.lead
   * @param {Array<{ agent_id: string, agent_name: string }>} [args.members=[]]
   * @param {string} args.loopback_url
   * @returns {Promise<{ team_id: string, meta: object }>}
   */
  async CreateTeam({ name, workspace, lead, members = [], loopback_url }) {
    if (!lead || !lead.agent_id) throw new Error("CreateTeam: lead.agent_id required");
    if (!loopback_url) throw new Error("CreateTeam: loopback_url required");

    // Validate loopback_url up front so we don't half-spawn a lead PTY
    // and then discover SESSIONDAE_WEB_PORT is malformed.
    const web_port = this.ParseWebPort_(loopback_url);

    // Pre-reserve team_id + team_token so the lead's PTY env can carry
    // the correct SESSIONDAE_TEAM_ID / SESSIONDAE_TEAM_TOKEN / SESSIONDAE_TEAM_DIR
    // — these must match what we then persist in CreateTeam_Internal.
    const { team_id: reserved_team_id, team_token: reserved_team_token } =
      this.team_store.ReserveTeamId();
    const team_dir = this.team_store.TeamDir(reserved_team_id);

    // Spawn lead with a make_team_env callback — the spawner invokes it
    // *after* session_store.Create so we can stamp SESSIONDAE_SESSION_ID
    // with the real new session id.
    const lead_pty = this.spawn_session_pty({
      workspace,
      agent_id: lead.agent_id,
      agent_name: lead.agent_name,
      role: "lead",
      make_team_env: (session_id) => this.BuildTeamEnv_({
        team_id: reserved_team_id,
        team_token: reserved_team_token,
        agent_id: lead.agent_id,
        role: "lead",
        team_dir,
        web_port,
        session_id,
      }),
    });

    let meta;
    try {
      meta = await this.team_store.CreateTeam_Internal({
        name,
        workspace,
        lead_agent_id: lead.agent_id,
        lead_agent_name: lead.agent_name,
        lead_session_id: lead_pty.session_id,
        member_sessions: [
          { session_id: lead_pty.session_id, agent_id: lead.agent_id, agent_name: lead.agent_name },
        ],
        team_id: reserved_team_id,
        team_token: reserved_team_token,
      });
    } catch (e) {
      // Roll back the orphan PTY + session row if meta create failed.
      // I8: spawn_session_pty already wrote a session_store row (its callback
      // ran before CreateTeam_Internal); without Remove(), the row outlives
      // the killed PTY as a phantom that the UI lists but can never resume.
      // Guard `ctx.session_store` access — some test harnesses construct the
      // lifecycle with a minimal ctx that omits session_store.
      try { this.pty_manager.Kill(lead_pty.session_id); } catch { /* ignore */ }
      try {
        if (this.ctx && this.ctx.session_store) {
          // B-2: Delete also tears down per-session storage (the spawner
          // called EnsureSession which created `{data_dir}/sessions/{id}/`).
          // Delete is null-safe when storage_ isn't injected.
          this.ctx.session_store.Delete(lead_pty.session_id);
        }
      } catch { /* ignore */ }
      throw e;
    }

    this.team_acl.RegisterTeam(meta.id, meta.team_token, meta.status);
    this.team_watcher.Start(meta.id, this.team_store.TeamDir_(meta.id));

    // Lead PTY already has the correct env from the make_team_env callback
    // above (the team_id was reserved before spawn).  Now add each
    // additional member — SpawnTeammate handles env construction itself.
    for (const m of members) {
      try {
        await this.SpawnTeammate({
          team_id: meta.id,
          agent_id: m.agent_id,
          agent_name: m.agent_name,
          loopback_url,
          _skip_mutex: true, // CreateTeam is single-threaded — no mutex needed
        });
      } catch (e) {
        console.warn(`[team-lifecycle] failed to add initial member ${m.agent_id}: ${e.message}`);
      }
    }

    // Re-read meta to capture any added members.
    meta = this.team_store.ReadMeta(meta.id);
    this.broadcast(MakeTeamCreatedMessage(meta));
    return { team_id: meta.id, meta };
  }

  /**
   * Add a teammate to an existing team.  CALLER must hold the per-team
   * mutex unless `_skip_mutex` is true (used by CreateTeam internally).
   *
   * @returns {Promise<{ meta: object, member: object }>}
   */
  async SpawnTeammate({ team_id, agent_id, agent_name, loopback_url, _skip_mutex }) {
    void _skip_mutex; // caller-responsibility flag, kept for readability
    const cur = this.team_store.ReadMeta(team_id);
    if (!cur) throw new Error(`team ${team_id} not found`);
    if (cur.status !== "active") throw new Error(`team ${team_id} status=${cur.status}`);
    if (cur.member_sessions.some((m) => m.agent_id === agent_id)) {
      throw new Error(`agent ${agent_id} already in team`);
    }
    if (cur.member_sessions.length >= cur.max_members) {
      throw new Error(`team ${team_id} at max_members=${cur.max_members}`);
    }

    const web_port = this.ParseWebPort_(loopback_url);
    const team_dir = this.team_store.TeamDir(team_id);

    const spawned = this.spawn_session_pty({
      workspace: cur.workspace,
      agent_id,
      agent_name,
      role: "member",
      make_team_env: (session_id) => this.BuildTeamEnv_({
        team_id,
        team_token: cur.team_token,
        agent_id,
        role: "member",
        team_dir,
        web_port,
        session_id,
      }),
    });

    let meta;
    try {
      meta = this.team_store.WriteMetaUnderMutex(team_id, (m) => ({
        ...m,
        member_sessions: [
          ...m.member_sessions,
          { session_id: spawned.session_id, agent_id, agent_name },
        ],
      }));
    } catch (e) {
      // I-2: Mirror CreateTeam's rollback — kill the PTY *and* remove the
      // session_store row.  Without Remove(), the row outlives the killed
      // PTY as a phantom that the UI lists but can never resume.  Same
      // ctx.session_store guard pattern as the CreateTeam catch above.
      try { this.pty_manager.Kill(spawned.session_id); } catch { /* ignore */ }
      try {
        if (this.ctx && this.ctx.session_store) {
          // B-2: Delete also tears down per-session storage (the spawner
          // called EnsureSession which created `{data_dir}/sessions/{id}/`).
          // Delete is null-safe when storage_ isn't injected.
          this.ctx.session_store.Delete(spawned.session_id);
        }
      } catch { /* ignore */ }
      throw e;
    }

    const member = { session_id: spawned.session_id, agent_id, agent_name };
    this.broadcast(MakeTeamMemberAddedMessage(team_id, member));
    return { meta, member };
  }

  /**
   * Hand the lead role to another teammate.  CALLER must hold the per-team
   * mutex.  The new lead must already be a member.
   *
   * @returns {Promise<{ meta: object, new_lead_session_id: string }>}
   */
  async ReassignLead({ team_id, new_lead_agent_id }) {
    const cur = this.team_store.ReadMeta(team_id);
    if (!cur) throw new Error(`team ${team_id} not found`);
    if (cur.status !== "active") throw new Error(`team ${team_id} status=${cur.status}`);
    const target = cur.member_sessions.find((m) => m.agent_id === new_lead_agent_id);
    if (!target) throw new Error(`agent ${new_lead_agent_id} not in member_sessions`);
    if (cur.lead_agent_id === new_lead_agent_id) {
      return { meta: cur, new_lead_session_id: cur.lead_session_id };
    }

    const old_lead_agent_id = cur.lead_agent_id;
    const meta = this.team_store.WriteMetaUnderMutex(team_id, (m) => ({
      ...m,
      lead_agent_id: new_lead_agent_id,
      lead_session_id: target.session_id,
      lead_agent_name: target.agent_name || new_lead_agent_id,
    }));
    this.broadcast(
      MakeTeamLeadChangedMessage(team_id, old_lead_agent_id, new_lead_agent_id, target.session_id),
    );
    return { meta, new_lead_session_id: target.session_id };
  }

  /**
   * Tear down a team: kill all teammate PTYs, mark dissolved on disk +
   * index, revoke the ACL token, stop the watcher.  CALLER must hold
   * the per-team mutex.
   *
   * @returns {Promise<{ ok: true, team_id: string } | { ok: false, reason: string }>}
   */
  async DissolveTeam(team_id) {
    const cur = this.team_store.ReadMeta(team_id);
    if (!cur) return { ok: false, reason: "team_not_found" };
    if (cur.status === "dissolved") return { ok: true, team_id };

    // I-3: Mark dissolved on disk BEFORE killing PTYs.  If we kill first
    // and the stale-scanner fires in the gap, it sees active tasks with
    // dead PTYs (no heartbeat, no output) and rolls them back to pending —
    // writing to tasks.json of a team that is simultaneously being
    // dissolved.  The scanner filters on `status === "active"` (see
    // team-stale-scanner.mjs:63) so flipping to "dissolved" first makes
    // it skip the team during the kill window.
    const meta = await this.team_store.DissolveTeam_LockedInternal_(team_id);
    for (const m of cur.member_sessions) {
      try { this.pty_manager.Kill(m.session_id); } catch { /* ignore */ }
      // 派发级联(spec 2026-12-06 §4.2):成员会话若是派发父会话,它的子会话一并停
      try { this.ctx?.dispatch_registry?.StopChildren?.(m.session_id); } catch { /* ignore */ }
    }
    this.team_acl.MarkDissolved(team_id, cur.team_token);
    await this.team_watcher.Stop(team_id);
    this.broadcast(MakeTeamDissolvedMessage(team_id));
    void meta;
    return { ok: true, team_id };
  }

  /**
   * Idempotent re-register from a teammate that just (re)started.  The
   * fast path is unlocked: if (agent_id, session_id) already matches what
   * meta.json holds, we do nothing.  Drift means the teammate's PTY died
   * and a new one came up — we acquire the per-team mutex and update
   * member_sessions + (if applicable) lead_session_id.
   *
   * The fast path returns `{ ok: true, drifted: false }` so callers can
   * skip mutex acquisition.  The drift path returns `{ ok: true, drifted: true, meta }`.
   */
  async RegisterTeammate({ team_id, agent_id, session_id }) {
    const cur = this.team_store.ReadMeta(team_id);
    if (!cur) return { ok: false, reason: "team_not_found" };
    if (cur.status !== "active") return { ok: false, reason: `status_${cur.status}` };

    const existing = cur.member_sessions.find((m) => m.agent_id === agent_id);
    if (!existing) return { ok: false, reason: "not_a_member" };
    if (existing.session_id === session_id) {
      return { ok: true, drifted: false };
    }

    // Drift path — caller must take the mutex.  We document that here but
    // do not enforce; the route layer wraps this in `acl.GetMutex(id).runExclusive`.
    const meta = this.team_store.WriteMetaUnderMutex(team_id, (m) => {
      const next_members = m.member_sessions.map((mb) =>
        mb.agent_id === agent_id ? { ...mb, session_id } : mb,
      );
      const next = { ...m, member_sessions: next_members };
      // Lead drift — keep lead_session_id in sync.
      if (m.lead_agent_id === agent_id) next.lead_session_id = session_id;
      return next;
    });
    return { ok: true, drifted: true, meta };
  }
}
