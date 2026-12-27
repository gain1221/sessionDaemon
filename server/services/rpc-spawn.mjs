// web/server/services/rpc-spawn.mjs
//
// SpawnSessionForRpc — the canonical implementation of the RPC
// `spawn-happy-session` handler. Lives here (extracted from the inline
// closure that used to live in web/server/index.mjs) so that the spawn
// semantics can be behavior-tested in
// web/server/__tests__/spawn-session-rpc.spec.mjs without driving the
// full socket.io + libsodium encryption stack.
//
// After W-4 (spec §3 #2 + §4.5 fallback table): the body now delegates to
// the shared SpawnSession pipeline (services/session-spawn.mjs), which is
// also called by HandleSessionCreate (ws/session-handlers.mjs). RPC-specific
// concerns ("happy-" sid prefix + WaitForServerSessionId await) stay here;
// everything else (ApplyModelDefaults / session_store.Create / workspace
// mkdir / ResolveAgentDef 3-tier / SerializeAgentForCli + agent_model stamping
// / EnsureSession + ApplySessionContextLimit + GetSessionCwd_ + provider_env
// + SESSIONDAE_WEB_PORT + Spawn + on_data wrapper + on_exit + Update + Flush
// + Broadcast) is shared.
//
// Spec §4.5 fallback table + iron rule #1: when agent is provided but
// ResolveAgentDef returns null, shared SpawnSession throws AGENT_RESOLVE_FAIL.
// RPC path lets the throw propagate to _HandleRpcRequest's try/catch
// (relay-machine-client.mjs:567-573) which converts to result error →
// relay-app shows toast, no session row left dangling. Originally RPC path
// hardcoded `agent_def_json: null` + silently spawned with `--agent <name>`,
// which stranded sessions after server restart when the .md was deleted —
// this risk is now eliminated (session row carries agent metadata, LazyRespawn
// can rebuild CLI invocation).

import { SpawnSession } from "./session-spawn.mjs";

/**
 * Spawn a sessionDae/pi CLI session via the RPC path (relay-app → relay-server
 * → relay-machine-client → here).
 *
 * Async since t-B2: awaits `ctx.machine_client.WaitForServerSessionId(sid, 5000)`
 * after Spawn + Broadcast. Without this wait, the RPC handler returns sid
 * synchronously while _StartSession is still POSTing /v1/sessions to
 * relay-server. relay-app's refreshSessions + navigateToSession lands before
 * the server knows about the session → "session deleted" flash (race-fix).
 *
 * @param {object} ctx — AppContext (session_store, pty_manager, config, machine_client)
 * @param {object} args
 * @param {string} args.directory — workspace dir (real, used for --add-dir)
 * @param {string|null} args.agent — agent name (null = No Agent default)
 * @param {object} [args.opts]
 * @param {object} [args.opts.features] — {model, thinking, effort, bypass_permissions, provider}
 * @param {string} [args.opts.cli_backend_id] — 'sessionDae' | 'pi' (sanitized)
 * @param {string} [args.opts.name] — session display name (empty → "untitled"
 *   via shared SpawnSession, aligned with WS path per spec §4.5 row 1)
 * @param {string} [args.opts.agent_source_workspace] — for ResolveAgentDef
 *   tier-1 (project-level). R2 fix server-side half (spec §4.2): forwarded
 *   from wire payload by relay-machine-client → here → shared SpawnSession.
 * @param {object} [args.opts.agent_def_cache] — for ResolveAgentDef tier-3
 *   snapshot. Same R2 fix path as agent_source_workspace.
 * @returns {Promise<string>} session id (prefixed "happy-"); resolves after
 *   server_session_id lands OR 5s timeout (session still created locally
 *   either way; relay-server pushes new-session event which triggers
 *   relay-app's sessionsSync.invalidate refetch)
 * @throws {Error} AGENT_RESOLVE_FAIL when agent provided but ResolveAgentDef
 *   returns null. Caller (_HandleRpcRequest) catch converts to result error →
 *   relay-app toast. Spec §4.5: RPC path throws, doesn't WsSend + Delete.
 */
export async function SpawnSessionForRpc(ctx, { directory, agent, opts = {} }) {
  // RPC-specific: "happy-" sid prefix. Shared SpawnSession takes the sid as
  // params.id (WS path leaves it undefined → session_store.Create randomUUID).
  //
  // The sid MUST be "happy-" + a full UUID (36 chars) so that after
  // pty-manager's StripRelaySidPrefixForCli strips the prefix at the CLI
  // invocation boundary, the remaining string is a valid UUID that passes
  // validateUuid (sessionDae/src/utils/uuid.ts). Earlier code sliced to 12
  // chars for shorter display, but the slice produced a fragment that
  // failed validateUuid → CLI exited with "Invalid session ID" → PTY died
  // → relay-app's spawn toast showed the error. UI display truncates long
  // sids separately, so no need to shorten at generation time.
  const uuid_part = globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36);
  const sid = "happy-" + uuid_part;

  // Delegate to shared SpawnSession pipeline. Spec §4.5 + §3 #2: shared
  // function runs ApplyModelDefaults → session_store.Create → workspace mkdir
  // → ResolveAgentDef (when agent provided) + SerializeAgentForCli + agent_model
  // stamping → EnsureSession + ApplySessionContextLimit + GetSessionCwd_ +
  // provider_env + SESSIONDAE_WEB_PORT → Spawn + on_data wrapper + on_exit →
  // Update({status:"idle", pid}) + Flush + Broadcast. Spec §4.5: Spawn throw
  // + AGENT_RESOLVE_FAIL propagate to caller (RPC path lets _HandleRpcRequest
  // catch them; doesn't WsSend).
  //
  // feedback: false — RPC path is never a feedback session (WS path is the
  // only caller that ever sets feedback=true).
  //
  // name_is_default: false — RPC path doesn't compute the client hint (WS
  // path does). Default false → name_source = "user" (matches pre-refactor
  // behavior where RPC always treated opts.name as user-supplied).
  //
  // ws: null — RPC path has no WS handle (relay-machine-client forwards
  // spawn via RPC; no browser WS to broadcast to). Shared SpawnSession's
  // Broadcast call uses ctx.wss.clients (web-client), not the caller's ws.
  await SpawnSession(ctx, {
    id: sid,
    name: opts.name,
    name_is_default: false,
    workspace: directory,
    features: opts.features,
    cli_backend_id: opts.cli_backend_id,
    feedback: false,
    agent,
    agent_source_workspace: opts.agent_source_workspace,
    agent_def_cache: opts.agent_def_cache,
    ws: null,
  });

  // Race-fix: await server_session_id landing so relay-app's
  // refreshSessions + navigateToSession see the session on the server
  // before navigating. Timeout 5s — if POST is slow, session is still
  // created locally + on server eventually (relay-server pushes new-session
  // event, relay-app's sessionsSync.invalidate triggers refetch). Optional
  // chain: ctx.machine_client is undefined in tests / early boot fallback.
  if (ctx.machine_client?.WaitForServerSessionId) {
    await ctx.machine_client.WaitForServerSessionId(sid, 5000);
  }

  return sid;
}
