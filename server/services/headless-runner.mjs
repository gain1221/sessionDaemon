// web/server/services/headless-runner.mjs
//
// Headless run lifecycle: spawn `sessionDae -p` as subprocess (NOT pty),
// pipe stdout/stderr, manage concurrency slots, support blocking & SSE
// streaming response modes. Mirrors pty-manager env/arg patterns.

import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { BuildChildEnv_, BuildAddDirs_ } from "./child-env.mjs";
import { GetInstalledPluginDirs_ } from "./plugin-discovery.mjs";
import { RunHeadlessViaEngine_ } from "./engine-client.mjs";

export const MAX_CONCURRENT_HEADLESS = 5;
export const STDOUT_CAP_BYTES = 16 * 1024 * 1024;     // 16 MB
export const STDERR_CAP_BYTES = 1 * 1024 * 1024;      // 1 MB
export const STDERR_TAIL_BYTES = 4 * 1024;            // 4 KB for error text fallback
export const KILL_GRACE_MS = 2000;
export const HEARTBEAT_INTERVAL_MS = 15_000;

/** Check whether ctx has capacity for another headless run. */
export function CanAcceptHeadlessRun(ctx) {
  return ctx.headless_inflight.size < MAX_CONCURRENT_HEADLESS;
}

/** Kill all inflight headless children. Best-effort SIGTERM to the full
 *  process group (children were spawned detached so they have their own
 *  pgid); fall back to direct child.kill if the group signal fails. */
export function KillAllHeadless(ctx) {
  for (const [, run] of ctx.headless_inflight) {
    const child = run.child;
    if (!child) continue;
    if (child.pid != null) {
      try { process.kill(-child.pid, "SIGTERM"); continue; }
      catch { /* fall through to direct kill */ }
    }
    try { child.kill("SIGTERM"); } catch { /* already dead */ }
  }
  ctx.headless_inflight.clear();
}

/**
 * Loopback check: 127.0.0.1, ::1, ::ffff:127.0.0.1, localhost.
 *
 * CONTRACT — caller MUST pass a kernel-supplied peer address
 * (`socket.remoteAddress` / `req.socket.remoteAddress` /
 * `ws._socket.remoteAddress`). The kernel never produces the literal
 * string "localhost"; that branch only exists for hand-written tests
 * and tooling. Do NOT feed header-derived input (`X-Forwarded-For`,
 * `Host`, etc.) — those are attacker-controlled and the "localhost"
 * branch would let a spoofed header bypass the gate.
 *
 * Match is intentionally exact-string, not prefix/regex. See
 * headless-runner.test.mjs for the regression cases this pins down.
 */
export function IsLoopbackAddr(addr) {
  if (!addr || typeof addr !== "string") return false;
  return addr === "127.0.0.1"
      || addr === "::1"
      || addr === "::ffff:127.0.0.1"
      || addr === "localhost";
}

/**
 * Build CLI args for a headless run.
 * Mirrors pty-manager.BuildCliArgs_ where applicable, but adds:
 *   -p, --output-format, --no-session-persistence, --max-turns, --max-budget-usd
 * and replaces session resume logic with a fixed --session-id <run_uuid>.
 *
 * Prompt MUST be the trailing positional argument.
 */
export function BuildHeadlessArgs_(opts) {
  const args = ["--bare", "-p"];

  const canonical_home = opts.canonical_home || homedir();

  // Re-enable plugins under --bare (same as pty-manager).
  for (const dir of GetInstalledPluginDirs_(canonical_home)) {
    args.push("--plugin-dir", dir);
  }

  // Re-enable skill discovery for canonical home plus explicit workspace. The
  // root-container factory cwd (/home/caros) is a workspace landing directory
  // only; do not scan it as config/skills.
  for (const dir of BuildAddDirs_({
    canonical_home,
    workspace: opts.workspace,
    factory_workspace_cwd: opts.factory_workspace_cwd,
  })) {
    args.push("--add-dir", dir);
  }

  // Anchor the CLI session to our run UUID for traceability.
  args.push("--session-id", opts.run_id);
  // Headless never persists.
  args.push("--no-session-persistence");

  if (opts.bypass_permissions) {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push("--allow-dangerously-skip-permissions");
  }

  // model XOR agent (route layer enforces mutual exclusion; we just emit).
  if (opts.model) args.push("--model", opts.model);
  // Step B1 / SB1.10 — inline-inject agent_def_json BEFORE --agent so the
  // CLI registers the def, then selects it by name. Mirrors
  // pty-manager.BuildCliArgs_ ordering. Both name AND def required (defends
  // against half-state where serialize failed but we still hold a name).
  if (opts.agent && opts.agent_def_json) {
    args.push("--agents", JSON.stringify({ [opts.agent]: opts.agent_def_json }));
  }
  if (opts.agent) args.push("--agent", opts.agent);

  if (opts.max_turns != null) args.push("--max-turns", String(opts.max_turns));
  if (opts.max_budget_usd != null) args.push("--max-budget-usd", String(opts.max_budget_usd));

  args.push("--output-format", opts.stream ? "stream-json" : "json");

  // Prompt is positional — MUST be last.
  args.push(opts.prompt);
  return args;
}

/**
 * Build env for a headless child process.
 *
 * Uses the shared child env base (PATH, HOME, SESSIONDAE_NO_RESOLVE_CWD,
 * CLAUDE_CODE_SIMPLE) and overrides terminal-specific vars: TERM=dumb,
 * FORCE_COLOR=0, NO_COLOR=1 (no ANSI in piped stdout). Provider env layered
 * last so it always wins.
 *
 * @param {object} provider_env — from BuildProviderEnv(ctx, provider)
 * @param {string} cli_dir — directory of ctx.config.cli_path, prepended to PATH
 * @param {object} opts
 * @param {string} opts.canonical_home — canonical HOME/config root for child
 */
export function BuildHeadlessEnv_(provider_env, cli_dir, opts = {}) {
  const env = BuildChildEnv_({
    canonical_home: opts.canonical_home || homedir(),
    cli_dir,
    term: "dumb",
    provider_env,
    models_cache_path: opts.models_cache_path,
  });
  env.FORCE_COLOR = "0";
  env.NO_COLOR = "1";
  env.COLORTERM = "";
  return env;
}

/**
 * Run sessionDae -p as a one-shot subprocess and return the parsed result.
 * Always uses --output-format json.
 *
 * Concurrency: caller must call CanAcceptHeadlessRun(ctx) first; this fn
 * registers a slot and always releases it.
 *
 * @returns {Promise<{
 *   ok: boolean,
 *   run_id: string,
 *   text: string,
 *   result: object|null,
 *   usage: {input_tokens:number|null, output_tokens:number|null, total_cost_usd:number|null}|null,
 *   session_id: string|null,
 *   exit_code: number|null,
 *   duration_ms: number,
 *   error: string|null,
 * }>}
 */
export async function RunHeadlessBlocking(ctx, opts) {
  const run_id = randomUUID();
  const root_opts = {
    canonical_home: ctx.config.canonical_home,
    factory_workspace_cwd: ctx.config.factory_workspace_cwd,
  };
  const blocking_opts = { ...opts, ...root_opts, stream: false, run_id };
  const args = BuildHeadlessArgs_(blocking_opts);
  const cli_dir = dirname(ctx.config.cli_path);
  const env = BuildHeadlessEnv_(opts.provider_env || {}, cli_dir, root_opts);
  const started_at = Date.now();

  // Resident-engine path (opt-in): create the session inside a warm engine
  // process over its unix socket instead of spawning a cold CLI. Any engine
  // failure falls back to the spawn path below (never a hard error).
  const engine_socket = ctx.config.engine_socket || process.env.SESSIONDAE_ENGINE_SOCKET;
  if (env.SESSIONDAE_ENGINE === "1" && engine_socket) {
    const r = await RunHeadlessViaEngine_(engine_socket, blocking_opts, opts.timeout_ms);
    if (r.ok) {
      let parsed = null;
      try { parsed = JSON.parse(r.stdout.trim()); } catch {}
      const duration_ms = Date.now() - started_at;
      if (parsed) {
        const text = ExtractText_(parsed, r.stderr);
        return {
          ok: true, run_id,
          text,
          result: parsed,
          usage: parsed.usage || null,
          session_id: parsed.session_id || run_id,
          exit_code: r.exit_code,
          duration_ms,
          error: null,
        };
      }
      return {
        ok: false, run_id,
        text: TailString_(r.stdout, STDERR_TAIL_BYTES) || TailString_(r.stderr, STDERR_TAIL_BYTES),
        result: null, usage: null,
        session_id: run_id, exit_code: r.exit_code, duration_ms,
        error: "output_parse_failed",
      };
    }
    // fall through to spawn fallback on engine failure
  }

  let child;
  try {
    child = spawn(ctx.config.cli_path, args, {
      cwd: opts.workspace,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Start in own process group so KillTree_ can SIGKILL the whole tree
      // (the CLI may exec sub-tools like bash/sleep that we must reap too).
      detached: true,
    });
  } catch {
    return {
      ok: false, run_id, text: "", result: null, usage: null,
      session_id: run_id, exit_code: null,
      duration_ms: Date.now() - started_at,
      error: "spawn_failed",
    };
  }

  ctx.headless_inflight.set(run_id, { child, started_at, kind: "blocking" });

  let stdout = "";
  let stderr = "";
  let stdout_truncated = false;
  child.stdout.setEncoding("utf-8");
  child.stderr.setEncoding("utf-8");
  child.stdout.on("data", (chunk) => {
    if (stdout.length + chunk.length > STDOUT_CAP_BYTES) {
      stdout += chunk.slice(0, STDOUT_CAP_BYTES - stdout.length);
      stdout_truncated = true;
    } else {
      stdout += chunk;
    }
  });
  child.stderr.on("data", (chunk) => {
    if (stderr.length + chunk.length <= STDERR_CAP_BYTES) {
      stderr += chunk;
    }
  });

  let timed_out = false;
  const timeout_handle = setTimeout(() => {
    timed_out = true;
    KillTree_(child);
  }, opts.timeout_ms);

  // Wait for exit OR spawn error.
  const exit_code = await new Promise((resolve_) => {
    let settled = false;
    function done(code) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout_handle);
      resolve_(code);
    }
    child.once("exit", (code) => done(code));
    child.once("error", () => done(null));
  });

  ctx.headless_inflight.delete(run_id);
  const duration_ms = Date.now() - started_at;

  if (timed_out) {
    return {
      ok: false, run_id, text: TailString_(stderr, STDERR_TAIL_BYTES),
      result: null, usage: null,
      session_id: run_id, exit_code: null, duration_ms,
      error: "timeout",
    };
  }

  // Try to parse the result JSON from stdout.
  let parsed = null;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    if (stdout_truncated || exit_code === 0) {
      // Stdout was too large or CLI claimed success but emitted garbage.
      return {
        ok: false, run_id,
        text: TailString_(stdout, STDERR_TAIL_BYTES) || TailString_(stderr, STDERR_TAIL_BYTES),
        result: null, usage: null,
        session_id: run_id, exit_code, duration_ms,
        error: "output_parse_failed",
      };
    }
    // CLI failed without valid JSON — surface stderr.
    return {
      ok: false, run_id,
      text: TailString_(stderr, STDERR_TAIL_BYTES),
      result: null, usage: null,
      session_id: run_id, exit_code, duration_ms,
      error: "cli_error",
    };
  }

  const text = ExtractText_(parsed, stderr);
  const usage = ExtractUsage_(parsed);
  const session_id = (parsed && parsed.session_id) || run_id;
  const cli_marked_error = !!(parsed && parsed.is_error);
  const ok = exit_code === 0 && !cli_marked_error;

  return {
    ok, run_id, text, result: parsed, usage, session_id,
    exit_code, duration_ms,
    error: ok ? null : "cli_error",
  };
}

/**
 * Start a streaming headless run. Returns a control handle: { run_id, cancel }.
 * - on_chunk(line: string) called per NDJSON line from stdout.
 * - on_done(summary) called exactly once when child exits cleanly.
 * - on_error({error, duration_ms}) called when spawn fails or timeout hits.
 *
 * Either on_done OR on_error fires per run — never both.
 */
export function RunHeadlessStreaming(ctx, opts, on_chunk, on_done, on_error) {
  const run_id = randomUUID();
  const root_opts = {
    canonical_home: ctx.config.canonical_home,
    factory_workspace_cwd: ctx.config.factory_workspace_cwd,
  };
  const streaming_opts = { ...opts, ...root_opts, stream: true, run_id };
  const args = BuildHeadlessArgs_(streaming_opts);
  const cli_dir = dirname(ctx.config.cli_path);
  const env = BuildHeadlessEnv_(opts.provider_env || {}, cli_dir, root_opts);
  const started_at = Date.now();

  let child;
  try {
    child = spawn(ctx.config.cli_path, args, {
      cwd: opts.workspace,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Start in own process group so KillTree_ can SIGKILL the whole tree
      // (the CLI may exec sub-tools like bash/sleep that we must reap too).
      detached: true,
    });
  } catch {
    // Synchronous spawn failure (rare — usually emits 'error' async).
    on_error({ error: "spawn_failed", duration_ms: Date.now() - started_at });
    return { run_id, cancel: () => {} };
  }

  let settled = false;
  let timed_out = false;
  let stdout_buf = "";          // line buffer
  let stderr_buf = "";
  let last_result = null;       // last parsed type:'result' for summary

  function ForwardLine_(line) {
    if (!line) return;
    on_chunk(line);
    try {
      const parsed = JSON.parse(line);
      if (parsed && parsed.type === "result") last_result = parsed;
    } catch { /* not JSON — still forwarded as raw */ }
  }

  child.stdout.setEncoding("utf-8");
  child.stderr.setEncoding("utf-8");

  child.stdout.on("data", (chunk) => {
    stdout_buf += chunk;
    let idx;
    while ((idx = stdout_buf.indexOf("\n")) !== -1) {
      const line = stdout_buf.slice(0, idx);
      stdout_buf = stdout_buf.slice(idx + 1);
      ForwardLine_(line);
    }
  });
  child.stderr.on("data", (chunk) => {
    if (stderr_buf.length + chunk.length <= STDERR_CAP_BYTES) {
      stderr_buf += chunk;
    }
  });

  const timeout_handle = setTimeout(() => {
    timed_out = true;
    KillTree_(child);
  }, opts.timeout_ms);

  function Settle_(kind, payload) {
    if (settled) return;
    settled = true;
    clearTimeout(timeout_handle);
    ctx.headless_inflight.delete(run_id);
    if (kind === "done") on_done(payload);
    else on_error(payload);
  }

  child.once("error", () => {
    Settle_("error", { error: "spawn_failed", duration_ms: Date.now() - started_at });
  });
  child.once("exit", (exit_code) => {
    // Flush trailing partial line, if any.
    if (stdout_buf.length > 0) {
      ForwardLine_(stdout_buf);
      stdout_buf = "";
    }
    if (timed_out) {
      Settle_("error", { error: "timeout", duration_ms: Date.now() - started_at });
      return;
    }
    const usage = ExtractUsage_(last_result);
    const session_id = (last_result && last_result.session_id) || run_id;
    const cli_marked_error = !!(last_result && last_result.is_error);
    const ok = exit_code === 0 && !cli_marked_error;
    Settle_("done", {
      ok, run_id, exit_code,
      duration_ms: Date.now() - started_at,
      usage, session_id,
      error: ok ? null : "cli_error",
    });
  });

  const handle = {
    run_id,
    cancel: () => {
      KillTree_(child);
    },
  };

  ctx.headless_inflight.set(run_id, {
    child, started_at, kind: "streaming",
    cancel: handle.cancel,
  });

  return handle;
}

// --- Internal helpers ---

function TailString_(s, max_bytes) {
  if (!s) return "";
  if (s.length <= max_bytes) return s;
  return s.slice(s.length - max_bytes);
}

/** Extract user-visible text from a parsed CLI result, per spec §6.2 ladder. */
function ExtractText_(parsed, stderr_buffer) {
  if (parsed && typeof parsed.result === "string" && parsed.result.length > 0) {
    return parsed.result;
  }
  if (parsed && parsed.is_error && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    return String(parsed.errors[0]);
  }
  if (stderr_buffer) return TailString_(stderr_buffer, STDERR_TAIL_BYTES);
  return "";
}

/** Defensive snake_case/camelCase usage extraction. */
function ExtractUsage_(parsed) {
  if (!parsed) return null;
  const u = parsed.usage || {};
  const input_tokens = u.input_tokens ?? u.inputTokens ?? null;
  const output_tokens = u.output_tokens ?? u.outputTokens ?? null;
  const total_cost_usd = parsed.total_cost_usd ?? parsed.totalCostUsd ?? null;
  if (input_tokens == null && output_tokens == null && total_cost_usd == null) {
    return null;
  }
  return { input_tokens, output_tokens, total_cost_usd };
}

/** SIGTERM, then SIGKILL after KILL_GRACE_MS. */
function KillTree_(child) {
  if (!child || child.killed) return;
  if (child.pid == null) {
    console.warn("[headless] KillTree_: no pid, skipping group signal");
    return;
  }
  // child was spawned with detached:true, so it's the leader of its own
  // process group. Signal the negative pid to deliver to the whole group
  // (catches any bash subshells / sleep children). Falls back to direct
  // child.kill() if process.kill rejects (e.g. group not actually created).
  try { process.kill(-child.pid, "SIGTERM"); }
  catch {
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
  }
  setTimeout(() => {
    if (!child.killed) {
      try { process.kill(-child.pid, "SIGKILL"); }
      catch {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }
    }
  }, KILL_GRACE_MS).unref();
}
