// web/server/services/model-sync.mjs
//
// `sessionDae sync` core (sessionDae sync spec §5.2 / §5.3 / §5.5).
//
// One pull from relay `GET /v1/models` (device credential — the same token
// `sessionDae login` persisted) feeds two consumers that otherwise only get
// refreshed inside a running web server:
//
//   - ~/.claude/cache/models.json   (SESSIONDAE_MODELS_CACHE for the sessionDae CLI)
//   - ~/.codex/model-catalog.json   (codex `/model` picker — see
//                                    codex-catalog-sync.mjs)
//
// Everything here is report-shaped and NEVER throws outward: command entry
// points decide the exit code, login wraps this in a warn-only quiet call.
//
// Iron rules:
//   - a failed pull writes NOTHING (a stale cache beats a truncated one);
//   - an empty upstream list is a failure, never a "clear the cache" signal
//     (mirrors provider.mjs F3);
//   - partial success (cache written, codex failed) is reported as ok:false
//     with both halves' status, so a script can tell what landed.

import { UsesPersonalCodex_ } from "./codex-preference.mjs";
import { spawn } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { ReadEnv_, SplitPathList_ } from "../utils/env-path.mjs";
import { _Internal as CanonSyncInternal } from "./client-configs-apply.mjs";
import { SyncCodexCatalog } from "./codex-catalog-sync.mjs";
import { EnsureCodexCatalogJsonLine_ } from "./codex-model-projection.mjs";
import { ConvergeEndpoints_ } from "./endpoint-converge.mjs";
import { RelayDeviceCredentialStore } from "./relay-device-credential-store.mjs";
import { RELAY_DEVICE_SERVER_URL } from "./relay-device-flow.mjs";

const FETCH_TIMEOUT_MS = 30_000;
const CLAUDE_SUBDIR = ".claude";
const CACHE_SUBDIR = "cache";
const CACHE_FILENAME = "models.json";
const CACHE_SCHEMA_VERSION = 1;
const CACHE_FILE_MODE = 0o600;
const CODEX_CATALOG_FILENAME = "model-catalog.json";

/** <home>/.claude/cache/models.json — same path the web server writes. */
export function SessionDaeCachePath_(home_dir) {
  return join(home_dir || homedir(), CLAUDE_SUBDIR, CACHE_SUBDIR, CACHE_FILENAME);
}

function DefaultFetch_() { return globalThis.fetch; }

function BaseUrl_(server_url) {
  return (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
}

async function SafeErrorText_(resp) {
  try { return (await resp.text()).slice(0, 200); } catch { return "(unreadable)"; }
}

/**
 * Pull the relay model list.
 *
 * @param {{server_url?: string, token: string, fetch_impl?: Function,
 *          refresh?: boolean, timeout_ms?: number,
 *          on_warning?: (msg: string) => void}} opts
 *   refresh=true asks relay to rebuild its snapshot first (admin-only); a
 *   rejected or failed refresh degrades to a plain GET — the point of sync is
 *   to land a list, not to insist on a refresh.
 *
 * @returns {Promise<Array<object>>} relay's normalized 10-field models, untouched.
 * @throws  Error with `err.status` on non-2xx, plain Error on transport failure
 *          or an empty list, and on a missing token (no network happens).
 */
export async function FetchGatewayModels({
  server_url,
  token,
  fetch_impl,
  refresh = false,
  timeout_ms = FETCH_TIMEOUT_MS,
  on_warning,
} = {}) {
  if (typeof token !== "string" || token.trim() === "") {
    throw new Error("relay device token missing — run `sessionDae login` first");
  }
  const fetch_ = fetch_impl || DefaultFetch_();
  const base = BaseUrl_(server_url);
  const headers = { Authorization: `Bearer ${token}` };
  const warn = (msg) => { try { on_warning?.(msg); } catch { /* diagnostics only */ } };

  if (refresh) {
    try {
      const resp = await fetch_(`${base}/v1/models/refresh`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(timeout_ms),
      });
      if (!resp.ok) {
        warn(`model list refresh rejected (${resp.status}); using the cached list`);
      }
    } catch (err) {
      warn(`model list refresh failed (${err?.message || err}); using the cached list`);
    }
  }

  const resp = await fetch_(`${base}/v1/models`, {
    headers,
    signal: AbortSignal.timeout(timeout_ms),
  });
  if (!resp.ok) {
    const err = new Error(`${base}/v1/models returned ${resp.status}: ${await SafeErrorText_(resp)}`);
    err.status = resp.status;
    throw err;
  }
  const body = await resp.json();
  const models = Array.isArray(body?.models) ? body.models : [];
  if (models.length === 0) {
    throw new Error("relay returned an empty model list — keeping existing caches");
  }
  return models;
}

/**
 * Write the sessionDae CLI model cache. Schema and mode deliberately match the
 * web server's WriteRelayModelsCache (provider.mjs) so the two writers can
 * alternate without either misreading the file.
 *
 * @returns {{written: boolean, path: string, count: number}}
 */
export function WriteSessionDaeModelsCache_({ home_dir, models, now } = {}) {
  const path = SessionDaeCachePath_(home_dir);
  if (!Array.isArray(models) || models.length === 0) {
    return { written: false, path, count: 0 };
  }
  const now_ms = (typeof now === "function" ? now : Date.now)();
  const payload = {
    schema_version: CACHE_SCHEMA_VERSION,
    fetched_at: new Date(now_ms).toISOString(),
    source: "bifrost",
    models,
  };
  // WriteAtomic_ mkdirs with 0o755; this cache sits next to credential-adjacent
  // state, so tighten the directory to the spec's 0o700 afterwards (mkdir on an
  // existing dir is a no-op for mode, hence the explicit chmod).
  const dir = dirname(path);
  CanonSyncInternal.WriteAtomic_(path, Buffer.from(JSON.stringify(payload), "utf8"), CACHE_FILE_MODE);
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  return { written: true, path, count: models.length };
}

/**
 * Absolute path of the codex catalog; mirrors what codex resolves for the
 * relative `model_catalog_json = "model-catalog.json"` (CODEX_HOME = ~/.codex).
 */
export function CodexCatalogPath_(home_dir) {
  return join(home_dir || homedir(), ".codex", CODEX_CATALOG_FILENAME);
}

function SessionError_(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Pull once, write both consumers.
 *
 * @param {{home_dir?: string, server_url?: string, refresh?: boolean,
 *          fetch_impl?: Function, run_codex?: Function|null,
 *          codex_cli_path?: string|null, now?: () => number}} opts
 *   run_codex: injected codex runner (argv after binary). If omitted the codex
 *   side runs with `run_codex: null`, i.e. builtin template + no validation.
 *
 * @returns {Promise<{ok: boolean, fetched_at: string|null, gateway_count: number,
 *   sessionDae_cache: {written: boolean, path: string, count: number},
 *   codex_catalog: object|null,
 *   config_toml: {action: string, value: string|null, warning?: string}|null,
 *   warnings: string[], errors: string[]}>}
 *   NEVER throws.
 */
export async function SyncAllModels({
  home_dir,
  server_url,
  refresh = false,
  fetch_impl,
  run_codex,
  codex_cli_path,
  spawn_impl,
  codex_timeout_ms,
  now,
} = {}) {
  const hd = home_dir || homedir();
  const now_ms = (typeof now === "function" ? now : Date.now)();
  const result = {
    ok: false,
    fetched_at: null,
    gateway_count: 0,
    sessionDae_cache: { written: false, path: SessionDaeCachePath_(hd), count: 0 },
    codex_catalog: null,
    config_toml: null,
    endpoints: null,
    warnings: [],
    errors: [],
  };

  // Endpoint convergence is independent of the gateway pull: an unreadable
  // network or an expired credential is EXACTLY when a settings.json pointing
  // at a dead gateway hurts most, so this runs on every exit path. Warn-only —
  // it can never turn a successful sync into a failure.
  // Warn-only, as promised: an endpoint problem is an ADVISORY on a sync.
  // Pushing these into result.errors would flip `ok` to false and make
  // `sessionDae sync` exit 1 because a settings.json had, say, a BOM —
  // while the model pull, the thing the command is named after, succeeded.
  // The caller renders `endpoints.errors` as ⚠ lines.
  const ConvergeEndpoints = async () => {
    try {
      result.endpoints = await ConvergeEndpoints_({ home_dir: hd });
    } catch (err) {
      result.endpoints = { ok: false, claude: null, codex: null, warnings: [], errors: [err?.message || String(err)] };
    }
    if (!result.endpoints.ok) {
      for (const e of result.endpoints.errors || []) {
        result.warnings.push(`endpoint: ${e}`);
      }
    }
  };

  let models;
  try {
    const store = new RelayDeviceCredentialStore(hd);
    if (!store.HasFreshToken()) {
      throw SessionError_("not_logged_in", "no fresh relay device credential — run `sessionDae login` first");
    }
    const read = store.Read();
    if (!read.ok || !read.token) {
      throw SessionError_("not_logged_in", "relay device credential unreadable — run `sessionDae login` first");
    }
    models = await FetchGatewayModels({
      server_url,
      token: read.token,
      fetch_impl,
      refresh,
      on_warning: (w) => result.warnings.push(w),
    });
  } catch (err) {
    result.errors.push(err?.code === "not_logged_in" ? "not_logged_in" : (err?.message || String(err)));
    await ConvergeEndpoints();
    result.ok = false;
    return result;
  }

  result.gateway_count = models.length;
  result.fetched_at = new Date(now_ms).toISOString();

  // --- sessionDae CLI cache ---
  try {
    result.sessionDae_cache = WriteSessionDaeModelsCache_({ home_dir: hd, models, now: () => now_ms });
  } catch (err) {
    result.errors.push(`sessionDae cache: ${err?.message || err}`);
  }

  // --- codex catalog ---
  // Runner discovery happens HERE, after the credential gate: a not-logged-in
  // run must have zero side effects, and discovering a codex means spawning
  // every candidate's --version.
  try {
    const codex_runner = run_codex === undefined && !UsesPersonalCodex_(hd)
      ? await MakeCodexRunner_({ codex_cli_path, spawn_impl, codex_timeout_ms })
      : run_codex;
    result.codex_catalog = await SyncCodexCatalog({
      home_dir: hd,
      gateway_models: models,
      run_codex: typeof run_codex === "function" ? run_codex : codex_runner,
      now: () => now_ms,
    });
    if (!result.codex_catalog.ok) {
      result.errors.push(`codex catalog: ${result.codex_catalog.error || "failed"}`);
    }
    for (const w of result.codex_catalog.warnings || []) result.warnings.push(w);
  } catch (err) {
    result.codex_catalog = { ok: false, error: err?.message || String(err), written: false };
    result.errors.push(`codex catalog: ${err?.message || err}`);
  }

  // --- config.toml model_catalog_json ---
  // ONLY when the catalog we just wrote actually exists. A dangling pointer is
  // worse than no pointer: codex hard-fails every run ("No such file or
  // directory") instead of falling back to its builtin catalog, so a failed or
  // rolled-back catalog would break the user's codex CLI.
  const catalog_available = result.codex_catalog?.ok === true && result.codex_catalog?.written === true;
  if (result.codex_catalog?.skipped === "personal" || UsesPersonalCodex_(hd)) {
    result.config_toml = { action: "skipped", value: null };
  } else if (!catalog_available) {
    result.config_toml = { action: "skipped", value: null, warning: "codex 目录未就绪，未写入 config.toml 指针（避免悬空引用）" };
  } else {
    try {
      const ensured = EnsureCodexCatalogJsonLine_(hd, CODEX_CATALOG_FILENAME);
      result.config_toml = ensured.ok
        ? { action: ensured.action, value: ensured.value, ...(ensured.warning ? { warning: ensured.warning } : {}) }
        : { action: "error", value: null, warning: ensured.error };
      if (!ensured.ok) result.errors.push(`config.toml: ${ensured.error}`);
      else if (ensured.warning) result.warnings.push(ensured.warning);
    } catch (err) {
      result.config_toml = { action: "error", value: null, warning: err?.message || String(err) };
      result.errors.push(`config.toml: ${err?.message || err}`);
    }
  }

  await ConvergeEndpoints();

  result.ok = result.errors.length === 0;
  return result;
}

/**
 * Warn-only wrapper for `sessionDae login` (spec §5.5): a sync failure must
 * never fail the login command, and must never throw into the caller.
 *
 * @param {{impl?: Function} & Parameters<typeof SyncAllModels>[0]} opts
 *   impl: test/DI override for the whole orchestration.
 */
export async function RunModelSyncQuiet_(opts = {}) {
  const { impl, ...rest } = opts;
  try {
    const run = typeof impl === "function" ? impl : SyncAllModels;
    const result = await run(rest);
    return result && typeof result === "object" ? result : { ok: false, errors: ["sync returned no report"] };
  } catch (err) {
    return { ok: false, errors: [err?.message || String(err)] };
  }
}

// ---------------------------------------------------------------------------
// Real codex runner (spec §9: SESSIONDAE_CODEX_CLI → PATH codex → mac app path)
// ---------------------------------------------------------------------------

const CODEX_DEBUG_TIMEOUT_MS = 20_000;
const CODEX_DEBUG_MAX_OUTPUT = 2 * 1024 * 1024; // 2 MiB guard on the catalog dump
const MAC_CODEX_FALLBACK = "/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";

/**
 * Every candidate codex binary, deduped, in preference order
 * (SESSIONDAE_CODEX_CLI → PATH → mac app bundle).
 */
export function CodexCandidates_({
  env = process.env,
  exists = (p) => existsSync(p),
  platform = process.platform,
} = {}) {
  const out = [];
  const push = (p) => {
    if (typeof p === "string" && p.trim() !== "" && exists(p) && !out.includes(p)) out.push(p);
  };
  push(ReadEnv_(env, "SESSIONDAE_CODEX_CLI"));
  push(FindOnPath_(ReadEnv_(env, "PATH"), "codex", exists, platform));
  if (platform === "darwin") push(MAC_CODEX_FALLBACK);
  return out;
}

/** "codex-cli 0.169.0-alpha.11.1" → [0, 169, 0]; null when unparseable. */
export function ParseCodexVersion_(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(typeof text === "string" ? text : "");
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function CompareVersions_(a, b) {
  if (!a) return !b ? 0 : -1;
  if (!b) return 1;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * Choose the NEWEST codex among the candidates.
 *
 * Why newest rather than first-found: the catalog file is shared, and a codex
 * rejects a catalog containing an effort variant it does not know (measured:
 * 0.131 → `unknown variant 'max'`, 0.169 → fine). Picking the oldest binary
 * would silently strip capabilities from the codex the user actually runs
 * (typically the desktop app), while the older CLI already cannot read such a
 * catalog today — so "newest" preserves the status quo and never regresses the
 * primary client. Candidates whose version probe fails are treated as
 * unknown; if none reports a version, the first candidate wins.
 *
 * @returns {Promise<string|null>}
 */
export async function PickNewestCodex_({ candidates, spawn_impl } = {}) {
  const list = Array.isArray(candidates) ? candidates : CodexCandidates_();
  if (list.length === 0) return null;
  if (list.length === 1) return list[0];
  const probe = spawn_impl || DefaultSpawn_;
  let best = null;
  let best_version = null;
  for (const binary of list) {
    let version = null;
    try {
      const result = await probe(binary, ["--version"], CODEX_DEBUG_TIMEOUT_MS);
      const text = `${result?.stdout || ""} ${result?.stderr || ""}`;
      version = ParseCodexVersion_(text);
    } catch {
      version = null;
    }
    if (best === null || CompareVersions_(version, best_version) > 0) {
      best = binary;
      best_version = version;
    }
  }
  return best;
}

function FindOnPath_(path_value, name, exists, platform = process.platform) {
  for (const dir of SplitPathList_(path_value, platform)) {
    const candidate = join(dir, name);
    if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * Build the `run_codex(args)` runner the catalog sync expects.
 *
 * @returns {null | ((args: string[]) => Promise<{ok: boolean, stdout: string, stderr: string, status: number|null}>)}
 *   null when no codex binary is available (catalog sync then uses the
 *   builtin template and skips validation).
 */
export async function MakeCodexRunner_({ codex_cli_path, spawn_impl, codex_timeout_ms } = {}) {
  // undefined = auto-detect (newest of the candidates); null/"" = explicitly
  // "no codex here".
  const binary = codex_cli_path === undefined
    ? await PickNewestCodex_({ spawn_impl })
    : codex_cli_path;
  if (!binary) return null;
  const spawn = spawn_impl || DefaultSpawn_;
  return async function run_codex(args) {
    try {
      const result = await spawn(binary, args, codex_timeout_ms || CODEX_DEBUG_TIMEOUT_MS);
      const stdout = typeof result?.stdout === "string" ? result.stdout : "";
      return {
        ok: result?.status === 0,
        stdout: stdout.length > CODEX_DEBUG_MAX_OUTPUT ? "" : stdout,
        stderr: typeof result?.stderr === "string" ? result.stderr : "",
        status: typeof result?.status === "number" ? result.status : null,
      };
    } catch (err) {
      return { ok: false, stdout: "", stderr: err?.message || String(err), status: null };
    }
  };
}

function DefaultSpawn_(binary, args, timeout_ms) {
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolvePromise({ ok: false, stdout: "", stderr: err?.message || String(err), status: null });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, timeout_ms);
    timer.unref?.();
    // NOTE: deliberately NOT child.unref(). An unref'd child leaves the event
    // loop with nothing to wait on, so Node exits immediately — the whole sync
    // silently does nothing (measured). Bounding login's total time is handled
    // by passing a smaller `codex_timeout_ms`, not by detaching the child.
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < CODEX_DEBUG_MAX_OUTPUT) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, stdout, stderr: err?.message || String(err), status: null });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ ok: code === 0, stdout, stderr, status: typeof code === "number" ? code : null });
    });
  });
}

export const _Internal = {
  SessionDaeCachePath_,
  CodexCatalogPath_,
  BaseUrl_,
  SessionError_,
  CACHE_SCHEMA_VERSION,
  CACHE_FILE_MODE,
  FindOnPath_,
  CODEX_DEBUG_TIMEOUT_MS,
  CODEX_DEBUG_MAX_OUTPUT,
};