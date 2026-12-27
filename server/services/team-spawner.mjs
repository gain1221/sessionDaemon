// web/server/services/team-spawner.mjs
//
// Factory that builds the `spawn_session_pty(args)` callback consumed by
// TeamLifecycle.  Wraps the existing session-creation pipeline used by
// HandleSessionCreate so that team-spawned PTYs reuse the same scrollback,
// pty_parser, HandlePtyData/HandlePtyExit machinery as ordinary sessions.
//
// Why a factory:
//   TeamLifecycle does not know about ctx layout (session_store, pty_manager,
//   scrollback, ...).  Keeping that knowledge here lets tests inject a
//   trivial deterministic spawner.
//
// What it does per call:
//   1. session_store.Create — assign a session_id + initial metadata
//   2. mkdir workspace (idempotent)
//   3. session_storage.EnsureSession + pty_parser.Init
//   4. Resolve per-session symlinked cwd (conversation isolation)
//   5. Build team_env via `make_team_env(session_id)` (the callback can now
//      embed the freshly-minted session_id into SESSIONDAE_SESSION_ID — see
//      CLI spec sessionDae/src/team/env.ts which requires it).
//   6. pty_manager.Spawn — provider_env merged with team_env so the CLI
//      sees both ANTHROPIC_* and SESSIONDAE_TEAM_* in its environment
//   7. Update session_store status → idle; broadcast SESSION_CREATED so the
//      ordinary session-list UI also picks up the teammate's PTY
//
// Returns { session_id, pid } as TeamLifecycle expects.  On failure removes
// the half-created session row so lifecycle's catch can roll back cleanly.
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeSessionCreatedMessage } from "../protocol.mjs";
import { GetProvider, BuildProviderEnv, InjectsessionDaePort_, InjectLocalToken_ } from "./provider.mjs";
import { GetSessionCwd_ } from "./session-utils.mjs";
import { HandlePtyData, HandlePtyExit } from "./pty-lifecycle.mjs";
import { ApplySessionContextLimit } from "./session-context-limit.mjs";
import { GetAgent } from "./agent-registry.mjs";
import { SerializeAgentForCli, SerializeError } from "./agent-cli-serializer.mjs";
import { EnsureAttachmentsDir_, GetAttachmentsDir_ } from "./attachment-registry.mjs";

/**
 * @param {object} ctx  AppContext (session_store, pty_manager, scrollback, pty_parser, ...)
 * @returns {(args: object) => { session_id: string, pid: number }}
 */
export function MakeTeamPtySpawner(ctx) {
  return function SpawnTeamSessionPty(args) {
    const { workspace, agent_id, agent_name, role, team_env, make_team_env } = args;
    if (!workspace) throw new Error("team-spawner: workspace required");
    if (!agent_id) throw new Error("team-spawner: agent_id required");

    // Mark the session row so the ordinary UI can distinguish team members
    // (the "team" prefix is also how header rendering & search filters
    // recognize them without a separate session type).
    const session = ctx.session_store.Create({
      name: `${role}:${agent_name || agent_id}`,
      workspace: "",
      features: {},
    });

    if (!existsSync(workspace)) {
      mkdirSync(workspace, { recursive: true });
    }
    ctx.session_store.Update(session.id, { workspace });

    // Record agent (+ resolved model) so Sidebar can render the purple
    // [A] chip and its tooltip shows `name · model`. Mirrors
    // HandleSessionCreate's two Update calls in session-handlers.mjs:108-117.
    // GetAgent may return null if the agent was deleted between team
    // creation and member spawn — we still record the name so the badge
    // appears, just without a resolved model.
    if (agent_name) {
      // Step A — mirror HandleSessionCreate's inline-injection write so a
      // team member's session_store row carries the same agent_def_json
      // payload. Spec §10.3: GetAgent falls back from source workspace to
      // user-level (no client-cache concept on team path); GetAgent total
      // miss + SerializeError both soft-fail (warn + skip def_json) — team
      // creation is half-async, a hard error here would corrupt the team
      // invariant on partial spawn.
      const patch = { agent: agent_name };
      const agent_def = GetAgent(ctx, agent_name, workspace)
                     ?? GetAgent(ctx, agent_name, "");
      if (!agent_def) {
        console.warn(`[team-spawner] agent ${agent_name} not found in source/user-level, fallback to --agent`);
      } else {
        if (agent_def.model) patch.agent_model = agent_def.model;
        try {
          patch.agent_def_json = SerializeAgentForCli({ ...agent_def, name: agent_name });
          console.log(`[agent-serialize] success name=${agent_name} via=team-spawner`);
        } catch (e) {
          if (e instanceof SerializeError) {
            console.warn(`[team-spawner] serialize failed name=${agent_name} code=${e.code}: ${e.message}`);
          } else {
            throw e;
          }
        }
      }
      ctx.session_store.Update(session.id, patch);
      // Spec §10.2.1 — same Flush-before-Spawn discipline as HandleSessionCreate:
      // a kill -9 between this Update and Spawn must leave a complete record on
      // disk so LazyRespawn can rebuild the CLI invocation from agent_def_json.
      ctx.session_store.Flush();
    }

    // Per-session SessionStorage append fd. EnsureSession is idempotent
    // (same pattern as HandleSessionCreate) so the team teammate's first PTY
    // data can append without a race. Defensive try/catch matches
    // session-handlers wiring.
    if (ctx.session_storage) {
      try { ctx.session_storage.EnsureSession(session.id); }
      catch (err) { console.warn(`[session-storage] EnsureSession ${session.id} failed: ${err.message}`); }
    }
    ApplySessionContextLimit(ctx, session.id, { reset_parser: true });

    // Provider env follows the same rules as ordinary sessions — first
    // provider in the list wins by default.  The team-mode env vars are
    // layered on top so the CLI's team plugin can read them.
    //
    // We prefer `make_team_env(session_id)` because the CLI requires
    // SESSIONDAE_SESSION_ID and that id only exists *after* session_store.Create
    // above.  Plain `team_env` is supported as a fallback for tests that
    // don't care about session_id.
    const provider = GetProvider(ctx, null);
    const provider_env = BuildProviderEnv(ctx, provider);
    // Teams are sessionDae-only (cli_backend_id is pinned to "sessionDae" at
    // Spawn below), so the backend guard is hardcoded. This is a DIRECT
    // injection orthogonal to the team_env layer: the marker must not depend
    // on make_team_env carrying it (spec 2026-11-02 webai-mock-page §5.2).
    InjectsessionDaePort_(ctx, provider_env, "sessionDae");
    // Login gate (spec 2026-12-10 loopback-local-token §3.1): team members are
    // spawned by this path, NOT by session-spawn — without the instance local
    // token every team tool call 401s at the gate. Direct injection, orthogonal
    // to the team_env layer (same reason as the web-port marker above).
    InjectLocalToken_(ctx, provider_env, "sessionDae");
    const built_team_env = typeof make_team_env === "function"
      ? make_team_env(session.id)
      : (team_env || {});
    const merged_env = { ...provider_env, ...built_team_env };

    const session_cwd = GetSessionCwd_(ctx, session.id, workspace);

    let pid;
    try {
      // Spec §10.3 — team Spawn must pass `agent` and `agent_def_json`
      // explicitly. BuildCliArgs_'s guard requires both pieces; passing
      // only def_json (or only agent) skips the inline injection. When
      // GetAgent misses we still pass agent_name so the CLI can warn.
      // patch is defined inside the `if (agent_name)` block above; pull
      // agent_def_json from session_store row to avoid relying on closure.
      const session_row = ctx.session_store.Get(session.id);
      // R1 (attachment-upload spec §4.1): mkdir the attachments dir BEFORE
      // Spawn — the CLI silently skips a missing --add-dir target. Idempotent;
      // relay sids no-op (registry returns undefined → no --add-dir).
      EnsureAttachmentsDir_(ctx, session.id);
      // Pre-REPL gates are now CLI-native (sessionDae !50, 2026-10-10 spec §3.4):
      // no server-side seeding on the team spawn path either.
      const r = ctx.pty_manager.Spawn(
        session.id,
        {
          workspace: session_cwd,
          add_dir_workspace: workspace,
          features: {},
          provider_env: merged_env,
          session_id: session.id,
          // Teams are a sessionDae-only feature (SESSIONDAE_TEAM_* env + CLI team
          // plugin). Pin cli_backend_id so a future default change can never
          // accidentally spawn a teammate under a different backend.
          cli_backend_id: "sessionDae",
          agent: agent_name || null,
          agent_def_json: session_row ? session_row.agent_def_json : undefined,
          attachments_dir: GetAttachmentsDir_(ctx, session.id),
        },
        (data) => HandlePtyData(ctx, session.id, data),
        (exit_code) => HandlePtyExit(ctx, session.id, exit_code),
      );
      pid = r.pid;
      ctx.session_store.Update(session.id, { status: "idle", pid });
      // Spec §10.2.1 — pair pid + agent_def_json on disk.
      ctx.session_store.Flush();
    } catch (err) {
      // Half-spawned — remove the row AND tear down per-session storage
      // (B-2: plain Remove leaves the {data_dir}/sessions/{id}/ directory
      // orphaned because EnsureSession created it before the spawn failed).
      // Delete is null-safe when storage_ isn't injected (test fixtures).
      try { ctx.session_store.Delete(session.id); } catch { /* ignore */ }
      throw err;
    }

    Broadcast(ctx, MakeSessionCreatedMessage(ctx.session_store.Get(session.id), ctx.config));
    return { session_id: session.id, pid };
  };
}
