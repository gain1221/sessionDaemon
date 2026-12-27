// web/server/services/session-spawn.mjs
//
// Shared SpawnSession pipeline — spec §3 #1 + §4.1 + §4.3 signature.
//
// Both server-side session-spawn paths call this:
//   - HandleSessionCreate (WS path, web browser) — ws/session-handlers.mjs
//   - SpawnSessionForRpc  (RPC path, relay-app → relay-server →
//     relay-machine-client) — services/rpc-spawn.mjs
//
// Behavior aligns with HandleSessionCreate's current implementation (invariant
// #9 — P0 doesn't touch web logic, only extracts the layer so app can reuse).
// Callers retain their path-specific concerns:
//   - WS: input type check / MAX_ACTIVE_SESSIONS / MAX_FEEDBACK_SESSIONS_PER_WS
//         / feedback_flag computation / per-WS counter / ws._active_session_id
//         / WsSend error response
//   - RPC: "happy-" sid prefix / WaitForServerSessionId await
//
// Spec §4.5 fallback table: error paths either throw (caller decides how to
// surface) or soft-fail (record error code + continue). pty_manager.Spawn
// throws are NOT caught here — caller decides (Open Q #1 locked decision).
// Iron rule #1: no session row data is lost. Originally RPC path hardcoded
// agent_def_json: null — replaced by proper ResolveAgentDef 3-tier, so
// LazyRespawn can rebuild the CLI invocation after server restart.
//
// Synchronous: the pipeline has no internal awaits (all steps are CPU/FS
// bound). Declared sync so HandleSessionCreate can use plain try/catch
// without an async boundary — the WS path's existing callers (and tests)
// invoke HandleSessionCreate synchronously. RPC callers may still `await`
// the call: `await SpawnSession(...)` on a non-Promise value returns the
// value, and a sync throw inside an async caller becomes a rejected Promise.

import { existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { ResolveBackendId_, GetSessionCwd_, ResolveDefaultWorkspaceRoot, CanonicalProjectRoot_ } from "./session-utils.mjs";
import { IsolatedSpawnInputs } from "./session-isolation.mjs";
import { GetProvider, BuildProviderEnv, InjectsessionDaePort_, InjectLocalToken_ } from "./provider.mjs";
import { ApplyModelDefaults } from "../ws/apply-model-defaults.mjs";
import { HandlePtyData, HandlePtyExit } from "./pty-lifecycle.mjs";
import { ApplySessionContextLimit } from "./session-context-limit.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeSessionCreatedMessage } from "../protocol.mjs";
import { NormalizeSourceWorkspace_, ResolveAgentDef } from "./agent-resolve.mjs";
import { SerializeAgentForCli, SerializeError } from "./agent-cli-serializer.mjs";
import { EnsureAttachmentsDir_, GetAttachmentsDir_ } from "./attachment-registry.mjs";
// Feedback prompt/on_data wrapper lives in services/ (shared with the
// cold-respawn path); importing it here avoids the services → ws cycle.
import { WrapWithFeedbackPrompt } from "./feedback-prompt.mjs";

/**
 * Shared session-spawn pipeline. Called by HandleSessionCreate (WS) and
 * SpawnSessionForRpc (RPC). Behavior aligns with HandleSessionCreate's
 * current implementation (invariant #9 — P0 doesn't touch web logic, only
 * extracts the layer).
 *
 * 6 shared steps (spec §4.1):
 *   1. ResolveBackendId_ + ApplyModelDefaults
 *   2. session_store.Create({ id?, name, workspace, features, name_source,
 *      cli_backend_id, feedback })
 *      (name fallback "untitled" — aligns with WS HandleSessionCreate:360-361
 *       current behavior; doesn't introduce ValidateSessionName — spec §7
 *       carried-forward debt)
 *   3. workspace resolve + existsSync + mkdir
 *   4. ResolveAgentDef 3-tier + SerializeAgentForCli + agent_model stamping
 *      (agent_def.model !== "inherit") + agent_def_serialize_error record
 *   5. EnsureSession + ApplySessionContextLimit + GetSessionCwd_ +
 *      provider_env + SESSIONDAE_WEB_PORT injection (sessionDae only)
 *   6. Spawn + on_data wrapper (feedback ? WrapWithFeedbackPrompt :
 *      HandlePtyData) + on_exit
 *   7. Update({status:"idle", pid}) + Flush + Broadcast(MakeSessionCreatedMessage)
 *   8. return { session, pid }
 *
 * **Does NOT call ValidateSessionName** (WS path HandleSessionCreate:279-528
 * also doesn't call it; only HandleSessionRename:698 is the caller). Empty
 * name fallback is "untitled" (aligns with WS current behavior).
 *
 * **Does NOT catch pty_manager.Spawn throw** (spec §4.5 + Open Q #1 locked
 * decision: caller decides). WS caller catches + Update stopped + no
 * Broadcast; RPC caller lets it propagate to _HandleRpcRequest's catch.
 *
 * **Does NOT delete the session on AGENT_RESOLVE_FAIL** (spec §4.5: shared
 * function doesn't delete; caller decides — WS caller calls Delete, RPC
 * caller lets the throw propagate to _HandleRpcRequest's catch).
 *
 * **Attaches `session_id` to thrown errors** after step 2 (Create). When
 * SpawnSession throws (AGENT_RESOLVE_FAIL in step 4, or propagates a Spawn
 * throw from step 6), the session row already exists in the store. The
 * caller needs the id to Delete (WS path on AGENT_RESOLVE_FAIL) or Update
 * status=stopped (WS path on Spawn throw). The shared function attaches
 * `err.session_id = sid` and re-throws — it does NOT swallow the error.
 *
 * @param {object} ctx — AppContext (session_store, pty_manager, config, ...)
 * @param {object} params
 * @param {string|null} [params.id] — explicit session id (RPC: "happy-<...>",
 *        WS: undefined → session_store.Create randomUUID())
 * @param {string} [params.name] — session display name. Empty fallback "untitled".
 * @param {boolean} [params.name_is_default=false] — WS path passes the
 *        client hint; RPC path doesn't (defaults false → name_source = "user")
 * @param {string} [params.workspace] — workspace path (WS: msg.workspace,
 *        RPC: directory)
 * @param {object} [params.features] — ApplyModelDefaults input (client-provided)
 * @param {string} [params.cli_backend_id] — 'sessionDae' | 'pi' (sanitized)
 * @param {boolean} [params.feedback=false] — feedback session flag
 * @param {object|null} [params.agent] — agent name (null = No Agent)
 * @param {string} [params.agent_source_workspace] — for ResolveAgentDef tier-1
 * @param {object} [params.agent_def_cache] — for ResolveAgentDef tier-3 snapshot
 * @param {object} [params.ws] — WS handle (WS path passes; RPC path null)
 * @returns {{ session: SessionRow, pid: number }} — synchronous return;
 *          RPC callers may still `await` it (await on a non-Promise is a
 *          passthrough).
 * @throws {Error} AGENT_RESOLVE_FAIL when agent provided but ResolveAgentDef
 *         returns null. `err.session_id` is set so the WS caller can Delete.
 * @throws {Error} Any non-SerializeError throw from the pipeline. Spawn
 *         throws propagate (NOT caught here — caller decides). `err.session_id`
 *         is attached so the WS caller can Update status=stopped.
 */
export function SpawnSession(ctx, params) {
  // Step 1: backend_id resolution + ApplyModelDefaults.
  const backend_id = ResolveBackendId_(params.cli_backend_id);
  const features = ApplyModelDefaults(ctx, { ...(params.features || {}) }, backend_id);

  // Step 2: name_source computation + session_store.Create.
  // Trust the caller's name_is_default hint only when the name itself matches
  // the auto-generated session-<timestamp> shape (belt-and-suspenders —
  // session_store.Create also downgrades to "user" on mismatch).
  const is_default_shape = /^session-\d{10,}$/.test(params.name || "");
  const name_source = params.name_is_default === true && is_default_shape ? "default" : "user";
  const session = ctx.session_store.Create({
    id: params.id,
    name: params.name || "untitled",
    workspace: params.workspace || "",
    features,
    name_source,
    cli_backend_id: backend_id,
    feedback: params.feedback === true,
  });
  const sid = session.id;

  // Dispatch-orchestration(2026-11-07 spec §4.1 / 2026-11-08 事故观察):
  // 父归属字段必须在下方 SESSION_CREATED 广播之前落到行上 —— 客户端左栏树的
  // 真相源就是这条消息里的 parent_session_id;先前 SpawnChild 在广播之后才
  // Update,导致派发子会话在重连/刷新前一直平铺显示为普通新会话。
  // 只允许内部调用方传(SpawnChild);WS/RPC 路径不传。
  if (params.post_create_fields && typeof params.post_create_fields === "object") {
    ctx.session_store.Update(sid, params.post_create_fields);
  }

  // Steps 3-8 run under a metadata-attaching guard: if anything throws after
  // Create, the session row exists in the store but the caller (WS path) needs
  // the id to Delete (AGENT_RESOLVE_FAIL) or Update stopped (Spawn throw).
  // We attach `err.session_id = sid` and re-throw — the shared function does
  // NOT swallow errors (spec §4.5 + Open Q #1: caller decides how to surface).
  try {
    // Step 3: workspace resolve + mkdir + Update.
    // Empty workspace → ResolveDefaultWorkspaceRoot (configured or factory).
    let workspace = (params.workspace && params.workspace.trim()) || ResolveDefaultWorkspaceRoot(ctx);
    if (!existsSync(workspace)) {
      mkdirSync(workspace, { recursive: true });
      console.log(`[server] Created workspace directory: ${workspace}`);
    }
    ctx.session_store.Update(sid, { workspace });

    // Step 4: agent validation + recording (only when caller passed an agent).
    // ResolveAgentDef 3-tier: source_workspace → user_level → client_cache.
    // agent_model stamping only for concrete models (skip "inherit").
    // SerializeAgentForCli soft-fail: SerializeError records the code + continues
    // with the legacy --agent <name> path. Non-SerializeError throw propagates.
    let agent_name = null;
    let post_persist = null;
    if (params.agent) {
      const resolved = ResolveAgentDef(ctx, {
        agent: params.agent,
        agent_source_workspace: params.agent_source_workspace,
        agent_def_cache: params.agent_def_cache,
        workspace,
      });
      if (!resolved) {
        throw new Error(`AGENT_RESOLVE_FAIL: Agent "${params.agent}" not found`);
      }
      const agent_def = resolved.def;
      agent_name = params.agent;
      if (typeof agent_def.model === "string" && agent_def.model.trim() && agent_def.model.trim() !== "inherit") {
        ctx.session_store.Update(sid, { agent_model: agent_def.model.trim() });
      }
      let cli_json = null;
      try {
        cli_json = SerializeAgentForCli({ ...agent_def, name: agent_name });
      } catch (e) {
        if (e instanceof SerializeError) {
          console.warn(`[agent-serialize] error name=${agent_name} code=${e.code}`);
          ctx.session_store.Update(sid, { agent_def_serialize_error: e.code });
        } else {
          throw e;
        }
      }
      if (cli_json) {
        ctx.session_store.Update(sid, { agent_def_json: cli_json });
        console.log(`[agent-serialize] success name=${agent_name} via=${resolved.resolved_via}`);
      }
    }
    if (agent_name) {
      ctx.session_store.Update(sid, { agent: agent_name });
    }
    // Spec §10.2.1 — force agent + agent_def_json onto disk before Spawn so a
    // kill -9 between this point and the pid Update can't strand the session
    // without its def_json (LazyRespawn would otherwise fall back to --agent
    // <name> and fail when the .md is gone).
    ctx.session_store.Flush();
    post_persist = ctx.session_store.Get(sid);

    console.log(`[server] Creating session ${sid} (${session.name}) in ${workspace}`);

    // Step 5: EnsureSession + ApplySessionContextLimit + GetSessionCwd_ +
    // provider_env (SESSIONDAE_WEB_PORT for sessionDae only).
    if (ctx.session_storage) {
      try { ctx.session_storage.EnsureSession(sid); }
      catch (err) { console.warn(`[session-storage] EnsureSession ${sid} failed: ${err.message}`); }
    }
    ApplySessionContextLimit(ctx, sid, { reset_parser: true });

    // R1 (attachment-upload spec §4.1/§7.14): mkdir the session attachments dir
    // BEFORE Spawn — the CLI silently skips a missing --add-dir target
    // (pathNotFound). Idempotent; relay sids ("happy-" prefix) no-op here and
    // get attachments_dir: undefined below.
    EnsureAttachmentsDir_(ctx, sid);

    const provider = GetProvider(ctx, session.features.provider);
    const provider_env = { ...BuildProviderEnv(ctx, provider) };
    InjectsessionDaePort_(ctx, provider_env, backend_id);
    // Login gate (spec 2026-12-10 loopback-local-token §3.1): every sessionDae
    // session — INCLUDING dispatch children — needs the instance local token or
    // its loopback calls (dispatch / team / mock_page) 401 at the gate. Children
    // keep this one; only the dispatch token below is stripped for them.
    InjectLocalToken_(ctx, provider_env, backend_id);
    // Dispatch-orchestration env contract (spec 2026-11-07 §4.4): every
    // sessionDae spawn gets SESSIONDAE_DISPATCH_TOKEN so the session's CLI can
    // authenticate loopback dispatch calls (minted here, persisted on the
    // session row — Create stays zero-knowledge). Dispatched CHILD spawns
    // (params.dispatch_parent) explicitly DON'T get it: children have no
    // dispatch capability (F7 recursion guard).
    if (backend_id === "sessionDae") {
      if (params.dispatch_parent) {
        delete provider_env.SESSIONDAE_DISPATCH_TOKEN;
      } else {
        // Reuse the PERSISTED token (GetDispatchToken_ reads the raw row —
        // the Get exit strips secrets). Minting only on first spawn keeps
        // the env token stable across respawn/restart: a still-running CLI
        // holding the old env token keeps authenticating (review F-2).
        let token = ctx.session_store.GetDispatchToken_?.(sid) ?? null;
        if (typeof token !== "string" || !token) {
          token = randomUUID();
          ctx.session_store.Update(sid, { dispatch_token: token });
        }
        provider_env.SESSIONDAE_DISPATCH_TOKEN = token;
        if (ctx.goals?.eligible(session)) provider_env.SESSIONDAE_GOAL_SESSION = sid;
      }
    }

    // Pre-REPL gates are now CLI-native (sessionDae !50, 2026-10-10 spec):
    // firstRunGates.ts AUTO_ACCEPT_FIRST_RUN_GATES short-circuits every
    // gate inside the CLI, so the web server no longer pre-seeds
    // ~/.claude.json before Spawn. Single source, no mirror drift.

    const session_cwd = GetSessionCwd_(ctx, sid, workspace);

    // An isolated session (personal-assistant M2 §5.3): the row's isolation — written by post_create_fields above,
    // before this spawn — decides the env, exactly as it will on every respawn. first_spawn: the row was created in
    // this very call (its session id minted moments ago), so no Linux leftover of an earlier server can carry it —
    // the WSL clear is skipped instead of blocking the event loop for one (review 810, round 2).
    const iso = IsolatedSpawnInputs(ctx, ctx.session_store.Get(sid), provider_env, { canonical_projects_root: () => CanonicalProjectRoot_(ctx), first_spawn: true });

    // Step 6: pty_manager.Spawn + on_data wrapper (feedback ? WrapWithFeedbackPrompt
    // : HandlePtyData) + on_exit.
    // NOT catching Spawn throw (spec §4.5 + Open Q #1 locked decision: caller decides).
    const use_feedback_wrapper = params.feedback === true && backend_id === "sessionDae";
    const on_data_fn = use_feedback_wrapper ? WrapWithFeedbackPrompt(HandlePtyData) : HandlePtyData;
    const on_data = (data) => on_data_fn(ctx, sid, data);
    const { pid } = ctx.pty_manager.Spawn(
      sid,
      {
        workspace: session_cwd,
        add_dir_workspace: workspace,
        features: session.features,
        side_session: !!params.post_create_fields?.side_parent_id,
        provider_env: iso.provider_env,
        ...(iso.isolation != null ? { isolation: iso.isolation } : {}),
        session_id: sid,
        cli_backend_id: backend_id,
        agent: agent_name,
        agent_def_json: (post_persist && post_persist.agent_def_json) || null,
        attachments_dir: GetAttachmentsDir_(ctx, sid),
      },
      on_data,
      (code) => HandlePtyExit(ctx, sid, code),
    );

    // Step 7: Update({status:idle, pid}) + Flush + Broadcast(MakeSessionCreatedMessage).
    ctx.session_store.Update(sid, { status: "idle", pid });
    ctx.session_store.Flush();
    Broadcast(ctx, MakeSessionCreatedMessage(ctx.session_store.Get(sid), ctx.config));

    // Gate-seed notices removed with pre-repl-gates.mjs (2026-10-10 spec §3.4):
    // the CLI now auto-accepts gates natively, so there is no implicit-consent
    // compensation to announce.

    // Step 8: return { session, pid } for caller's per-path use (WS: sets
    // ws._active_session_id; RPC: awaits WaitForServerSessionId).
    return { session: ctx.session_store.Get(sid), pid };
  } catch (err) {
    // Attach session_id so the WS caller can Delete (AGENT_RESOLVE_FAIL) or
    // Update status=stopped (Spawn throw / other pipeline error). We do NOT
    // swallow — re-throw after attaching metadata (spec §4.5: shared function
    // doesn't handle errors; caller decides).
    if (err && typeof err === "object" && !("session_id" in err)) {
      err.session_id = sid;
    }
    throw err;
  }
}
