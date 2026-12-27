// web/server/services/provider.mjs
import * as fs from "node:fs";
import * as path from "node:path";
import { homedir } from "node:os";
import { Broadcast } from "../utils/broadcast.mjs";
import { MSG } from "../protocol.mjs";
import { HandleRelay401 } from "./relay-device-auth.mjs";
import { RelayDeviceCredentialStore } from "./relay-device-credential-store.mjs";
import { RELAY_DEVICE_SERVER_URL } from "./relay-device-flow.mjs";
import { KeyCredentialStore } from "./key-credential-store.mjs";
import { LocalProviderCredentialStore, ReadLocalProviderConfig } from "./local-provider-credential-store.mjs";
import { FormatNetError_, NewThrottledLog_ } from "../utils/net-error-log.mjs";
import {
  ReadLocalConfig,
  ResolveLocalConfigPath,
  BuildAuthHeaders_,
} from "./local-config.mjs";
import {
  ReadModelSettings_,
  ResolveModelSettingsPath_,
} from "./model-settings-store.mjs";

// ---------------------------------------------------------------------------
// 本地模式（SESSIONDAE_AUTH_MODE=local，默认）辅助
//
// 本地模式下应用自有配置文件（默认 ~/.sessiondae/.sedae-config.yaml，可用 SESSIONDAE_CONFIG 覆盖）
// 是网关地址、凭据与模型提示的唯一来源：
//   - 不再自动读取 ~/.claude/settings.json（Claude/Codex 配置仅作为一次性导入来源）；
//   - 不看 local-provider-credential.json marker（不再需要手动「应用并登录」）；
//   - 每次调用都重新读取（fresh-read），热更新后的新值在下一次调用即生效；
//   - 网关 /v1/models 不可用时回退为由配置字段合成的模型列表。
// ---------------------------------------------------------------------------

/** 是否处于本地模式（`local` 是 config.mjs 的默认值；缺配置对象时按 non-local 处理）。 */
function IsLocalMode_(ctx) {
  return ctx?.config?.auth_mode === "local";
}

/** 当前本地配置快照（fresh-read，永不抛；失败返回 { ok:false }）。 */
function ReadLocalModeSnapshot_(ctx) {
  try {
    const path = ctx?.config?.local_config_path
      || ResolveLocalConfigPath({
        app_root: ctx?.config?.app_root,
        home_dir: ctx?.config?.effective_home,
        env: process.env,
      });
    return ReadLocalConfig(path);
  } catch {
    return { ok: false, error: "LOCAL_CONFIG_MISSING" };
  }
}

/**
 * 本地模式模型列表：优先请求 {base_url}/v1/models；失败/空时回退为配置字段
 * 合成的列表（SynthesizeModelsFromConfig_）。永不抛。
 */
async function FetchLocalModelsWithFallback_(ctx, snapshot = null) {
  const snap = snapshot || ReadLocalModeSnapshot_(ctx);
  if (snap.ok) {
    try {
      const models = await FetchModelsForLocalProvider({
        home_dir: ctx?.config?.effective_home || homedir(),
        file_path: snap.path,
      });
      if (Array.isArray(models) && models.length > 0) return models;
    } catch { /* fall through to settings-derived models */ }
  }
  return Array.isArray(snap.models) ? snap.models : [];
}

// issue #90: relay 模型表拉取在 relay 不可达时每次调用/每次客户端连接都打
// error（一周 39+ 行）；按 key 墙钟限频聚合。
const net_warn_ = NewThrottledLog_();

// Memory cache TTL — kept generous so a flaky upstream (e.g. /v1/models hangs
// from inside a container) doesn't cause the model dropdown to empty out
// repeatedly. The disk cache survives restarts so the user always has *some*
// list to pick from even when upstream is fully unreachable.
const MODELS_CACHE_TTL_MS = 1_800_000; // 30 minutes
// Upstream /v1/models fetch timeout. Was 5s — too tight for users whose
// path to legacy-gateway.sessiondae.invalid is slow (VPN/proxy, canon-gated backend that
// stalls while the SSO session is expired). 20s still bounds a hung
// upstream without making a healthy-but-slow network feel unresponsive
// (the local reference install returns in <0.5s).
const MODELS_FETCH_TIMEOUT_MS = 20_000;
// Auto-recovery: when PreloadAllProviderModels finishes with zero models
// across every provider, start a retry loop on this interval. Each tick
// re-runs the full preload (which itself broadcasts on success), so the
// frontend dropdown recovers by itself once the upstream is reachable
// again — e.g. after the user re-runs `canon login`. Success stops the
// loop. Kept coarse (60s) so a flaky upstream doesn't get hammered.
const MODELS_RETRY_INTERVAL_MS = 60_000;
const MODELS_CACHE_FILE = "models-cache.json";
// On-disk schema version. Bump when the file layout changes; LoadModelsCache
// ignores files with an unknown version so a newer build's file doesn't get
// half-parsed by an older build (same defensive instinct as session-store).
const MODELS_CACHE_VERSION = 1;
// On a failed /api/models fetch we leave existing models in place but want to
// retry upstream "soon" instead of waiting for the full TTL.
const MODELS_NEGATIVE_CACHE_RETRY_MS = 30_000;

// --- relay models.json cache (full metadata for CLI ModelRegistry) ---
const RELAY_MODELS_CACHE_SCHEMA_VERSION = 1;
const RELAY_MODELS_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** Resolve the relay models.json cache path. Returns null if no data_dir. */
export function RelayModelsCachePath(ctx) {
  const p = ctx?.config?.models_cache_path;
  if (p) return path.isAbsolute(p) ? p : path.resolve(p);
  // Fallback: derive from data_dir or effective_home (for tests / standalone)
  const base = ctx?.config?.data_dir || ctx?.config?.effective_home;
  if (!base) return null;
  return path.join(base, "cache", "models.json");
}

/**
 * Atomically write relay models to <data_dir>/cache/models.json (0o600, replace semantics).
 * Empty array = no write (preserve old cache, F3 empty-response guard).
 */
export function WriteRelayModelsCache(ctx, models) {
  const cache_path = RelayModelsCachePath(ctx);
  if (!cache_path) return;
  if (!Array.isArray(models) || models.length === 0) return;
  const payload = {
    schema_version: RELAY_MODELS_CACHE_SCHEMA_VERSION,
    fetched_at: new Date().toISOString(),
    source: "bifrost",
    models,
  };
  const tmp = `${cache_path}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(cache_path), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(tmp, cache_path);
    try { fs.chmodSync(cache_path, 0o600); } catch { /* best-effort */ }
  } catch (err) {
    console.error(`[server] relay models cache write failed: ${err.message}`);
    try { fs.unlinkSync(tmp); } catch { /* nothing */ }
  }
}

/**
 * Read relay models.json cache. Returns Map<id, modelObj> or null
 * (missing/corrupt/wrong-schema/stale = null, never throws).
 */
export function ReadRelayModelsCache(ctx) {
  const cache_path = RelayModelsCachePath(ctx);
  if (!cache_path) return null;
  let raw;
  try {
    raw = fs.readFileSync(cache_path, "utf-8");
  } catch { return null; }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || parsed.schema_version !== RELAY_MODELS_CACHE_SCHEMA_VERSION) return null;
  if (parsed.fetched_at) {
    const age = Date.now() - new Date(parsed.fetched_at).getTime();
    if (age > RELAY_MODELS_CACHE_MAX_AGE_MS) {
      console.warn(`[server] relay models cache stale (fetched ${parsed.fetched_at}), ignoring`);
      return null;
    }
  }
  if (!Array.isArray(parsed.models)) return null;
  const map = new Map();
  for (const m of parsed.models) {
    if (m && m.id) map.set(m.id, m);
  }
  return map.size > 0 ? map : null;
}

// Recommended model keywords — models whose id contains any of these keywords
// (case-insensitive) are sorted to the top of the list, in the order listed here.
// Override via env:
//   SESSIONDAE_RECOMMENDED_MODELS=deepseek-v4-flash,glm-5.2,qwen-3.8
const RECOMMENDED_MODEL_KEYWORDS = process.env.SESSIONDAE_RECOMMENDED_MODELS
  ? process.env.SESSIONDAE_RECOMMENDED_MODELS.split(",").map((s) => s.trim()).filter(Boolean)
  : ["glm-5.3", "deepseek-v4-pro", "deepseek-v4-flash", "glm-5.2", "qwen-3.8"];

/** Look up a provider by ID. Returns first provider if not found. */
export function GetProvider(ctx, provider_id) {
  if (!provider_id) return ctx.providers[0];
  return ctx.providers.find((p) => p.id === provider_id) || ctx.providers[0];
}

/**
 * Credential for a SERVER-SIDE direct LLM call (session title / intent judge).
 *
 * Must resolve the same credential the CLI itself uses, otherwise the call
 * goes out unauthenticated and the gateway rejects it: the server process env
 * often carries only ANTHROPIC_BASE_URL (no token at all), while the CLI is
 * spawned with env from BuildProviderEnv AND re-reads ~/.claude/settings.json
 * in its own process, overriding the spawn-time values. Reading only
 * `provider.auth_token || process.env.ANTHROPIC_API_KEY` therefore sends no
 * auth header and every session title 401s.
 *
 * Tiers (first hit wins):
 *   1. "key"      — stored business key credential (explicit key login).
 *   2. "settings" — ~/.claude/settings.json env, fresh-read. Only when it
 *                   carries BOTH a base_url and at least one token, so a
 *                   token-less settings.json never downgrades a working
 *                   provider-registry credential to no-auth.
 *   3. "provider" — server env / provider registry (the previous behavior).
 *
 * `auth_token` / `api_key` are kept separate because gateways may accept only
 * one of the two headers (litellm: a Bearer token that is not a valid virtual
 * key 401s while x-api-key works). Callers send `Authorization: Bearer
 * auth_token` and `x-api-key: api_key`, each only when non-empty.
 *
 * Never throws.
 */
export function ResolveServerCredential_(ctx, provider) {
  const fallback_token = provider?.auth_token || process.env.ANTHROPIC_API_KEY || "";
  try {
    // 本地模式：settings.json 是第一优先来源（即使没有 token 也返回 base_url，
    // 调用方按空 token 不发认证头）。key/provider 层不再参与。
    if (IsLocalMode_(ctx)) {
      const snap = ReadLocalModeSnapshot_(ctx);
      if (snap.ok) {
        return {
          source: "settings",
          base_url: snap.base_url,
          auth_token: snap.auth_token || snap.api_key || "",
          api_key: snap.api_key || snap.auth_token || "",
        };
      }
    }
    const key_cred = ReadKeyCredential_(ctx);
    if (key_cred) {
      return {
        source: "key",
        base_url: String(key_cred.base_url || "").replace(/\/+$/, ""),
        auth_token: key_cred.key,
        api_key: key_cred.key,
      };
    }
    const home = ctx?.config?.effective_home;
    if (typeof home === "string" && home.length > 0) {
      const config = ReadLocalProviderConfig(home);
      if (config.ok && (config.auth_token || config.api_key)) {
        return {
          source: "settings",
          base_url: config.base_url,
          auth_token: config.auth_token || config.api_key,
          api_key: config.api_key || config.auth_token,
        };
      }
    }
  } catch { /* fall through to the registry tier — never throw */ }
  return {
    source: "provider",
    base_url: String(provider?.base_url || "").replace(/\/+$/, ""),
    auth_token: fallback_token,
    api_key: fallback_token,
  };
}

/** Build env overrides for a PTY process based on provider config.
 *  Key mode (spec §5.4): a stored business key credential wins — the three
 *  env keys are filled with the real credential values (the "sk-proxy"
 *  placeholder becomes the real key, so the CLI's --bare startup check also
 *  passes) and the function returns early. Canon mode: the pre-key behavior
 *  is unchanged (provider.base_url + the "sk-proxy" placeholder, which the
 *  proxy upstream replaces with real auth). */
export function BuildProviderEnv(ctx, provider) {
  const env = {};
  // 应用自有技能目录：会话 CLI（sessionDae CLI / mock-cli）读取它加载技能。
  if (typeof ctx?.config?.skills_dir === "string" && ctx.config.skills_dir) {
    env.SESSIONDAE_SKILLS_DIR = ctx.config.skills_dir;
  }
  // 本地模式（默认）：只读取应用自有 .sedae-config.yaml，不看 marker；
  // 网关、凭据与模型字段一并注入 PTY 环境。读不到才落回旧分支。
  if (IsLocalMode_(ctx)) {
    const snap = ReadLocalModeSnapshot_(ctx);
    if (snap.ok) {
      env.ANTHROPIC_BASE_URL = snap.base_url;
      if (snap.token) {
        env.ANTHROPIC_AUTH_TOKEN = snap.token;
        env.ANTHROPIC_API_KEY = snap.token;
      } else {
        // 无认证本地网关：占位值满足 CLI --bare 的启动检查（既有约定）。
        env.ANTHROPIC_API_KEY = "sk-proxy";
      }
      for (const [k, v] of Object.entries(snap.model_envs || {})) {
        if (typeof v === "string" && v) env[k] = v;
      }
      // 设置页「模型」选择的模型（应用自有 model-settings.json；仅用于选择模型）：
      // 主模型覆盖默认模型，Opus/Sonnet/Haiku 族映射为 CLI 的子代理模型环境变量。
      try {
        const ms_path = ResolveModelSettingsPath_(ctx?.config);
        const ms = ms_path ? ReadModelSettings_(ms_path) : null;
        const claude = ms?.claude;
        if (claude?.main_model) env.ANTHROPIC_MODEL = claude.main_model;
        for (const family of ["opus", "sonnet", "haiku"]) {
          const picked = claude?.models?.[family];
          if (typeof picked === "string" && picked) {
            env[`ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`] = picked;
          }
        }
      } catch { /* 设置读取失败不影响会话启动 */ }
      return env;
    }
  }
  const key_cred = ReadKeyCredential_(ctx);
  if (key_cred) {
    env.ANTHROPIC_BASE_URL = key_cred.base_url;
    env.ANTHROPIC_AUTH_TOKEN = key_cred.key;
    env.ANTHROPIC_API_KEY = key_cred.key;
    return env;
  }
  // Local provider mode (spec §4.7): local marker present (no key) → fresh-read
  // ~/.claude/settings.json env. base_url always filled; token non-empty →
  // AUTH_TOKEN + API_KEY = real token (--bare startup check passes); token
  // empty → API_KEY = "sk-proxy" placeholder (no-auth local gateway path,
  // same semantics as relay mode). The local store is a marker only — the
  // real credential source is settings.json, fresh-read on every call so
  // edits take effect on the next PTY spawn after the next reload point.
  const local_cred = !key_cred ? ReadLocalCredential_(ctx) : null;
  if (local_cred) {
    const config = ReadLocalProviderConfig(ctx?.config?.effective_home || homedir());
    if (config.ok) {
      env.ANTHROPIC_BASE_URL = config.base_url;
      if (config.token) {
        env.ANTHROPIC_AUTH_TOKEN = config.token;
        env.ANTHROPIC_API_KEY = config.token;
      } else {
        env.ANTHROPIC_API_KEY = "sk-proxy";
      }
      return env;
    }
  }
  if (provider.base_url) {
    env.ANTHROPIC_BASE_URL = provider.base_url;
  }
  // --bare mode requires ANTHROPIC_API_KEY to exist.
  // All requests go through the proxy which handles real authentication,
  // so this is just a placeholder to satisfy the CLI's startup check.
  env.ANTHROPIC_API_KEY = "sk-proxy";
  return env;
}

/** Inject the sessionDae web-port marker into a PTY provider env.
 *  Spec 2026-11-02 webai-mock-page §5.2: every sessionDae-backend spawn point
 *  (fresh create, LazyRespawn, team spawner) must expose the loopback port so
 *  the CLI's MockPageTool gate stays active. pi never gets this marker. */
export function InjectsessionDaePort_(ctx, env, backend_id) {
  if (backend_id === "sessionDae") {
    env.SESSIONDAE_WEB_PORT = String(ctx.config.port);
  }
  return env;
}

/** Inject the instance local token into a PTY provider env.
 *  Spec 2026-12-10 loopback-local-token §3.1: the login gate
 *  (2026-12-08 shared-node-identity-isolation §4.2) rejects every loopback
 *  /api/* request that doesn't carry `x-sessiondae-local-token`, so the CLI's
 *  loopback clients (dispatch / team / mock_page) can only get through if the
 *  server hands them ctx.local_token at spawn time.
 *
 *  Fail closed: a null / missing / non-string token (unreadable or corrupt
 *  ~/.sessionDae/local-token) injects NOTHING — the session then 401s exactly
 *  as it does today. Never re-derive, never default. pi never gets it. */
export function InjectLocalToken_(ctx, env, backend_id) {
  if (backend_id === "sessionDae") {
    const token = ctx?.local_token;
    if (typeof token === "string" && token.length > 0) {
      env.SESSIONDAE_LOCAL_TOKEN = token;
    }
  }
  return env;
}

/**
 * Sort models so that recommended ones (matching keywords) appear first,
 * in the order their keyword appears in RECOMMENDED_MODEL_KEYWORDS.
 * Within the same keyword bucket, models are sorted by match closeness:
 * exact match first, then by shorter model ID → longer (fewer extra prefix/suffix
 * characters = higher overlap with the keyword). Within the "others" group,
 * original order is preserved.
 */
export function SortModelsByRecommendation(models) {
  const buckets = RECOMMENDED_MODEL_KEYWORDS.map(() => []);
  const others = [];
  for (const m of models) {
    const id_lower = m.id.toLowerCase();
    const idx = RECOMMENDED_MODEL_KEYWORDS.findIndex(
      (kw) => id_lower.includes(kw.toLowerCase())
    );
    if (idx >= 0) {
      buckets[idx].push(m);
    } else {
      others.push(m);
    }
  }
  // Within each keyword bucket, sort by match closeness: exact match → shorter
  // ID → longer ID. This ensures e.g. "deepseek-v4-flash" sorts before
  // "deepseek-v4-flash-extended" when both match the same keyword.
  for (const bucket of buckets) {
    bucket.sort((a, b) => a.id.length - b.id.length);
  }
  return [...buckets.flat(), ...others];
}

/**
 * Fetch models from a specific provider's upstream API.
 * @param {object} provider — a provider entry
 */
export async function FetchModelsForProvider(provider) {
  const token = provider.auth_token || process.env.ANTHROPIC_API_KEY || "";

  // GET request — no Content-Type needed (some proxies reject it on bodyless requests).
  const headers = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
    headers["x-api-key"] = token;
  }

  const url = `${provider.base_url}/v1/models`;
  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS) });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "(unreadable)");
    const err = new Error(`${url} returned ${resp.status}: ${body.substring(0, 200)}`);
    err.status = resp.status;
    throw err;
  }
  const body = await resp.json();
  const raw_models = body.data || [];

  // Filter out embedding models and deduplicate by id.
  const seen = new Set();
  const models = [];
  for (const m of raw_models) {
    if (!m.id || m.id.includes("embedding") || seen.has(m.id)) continue;
    seen.add(m.id);
    models.push({
      id: m.id,
      display_name: m.display_name || m.id,
      provider: m.owned_by || "Unknown",
    });
  }

  return SortModelsByRecommendation(models);
}

/**
 * Fetch models from relay `GET /v1/models` (bifrost gateway set + catalog
 * metadata) using the relay device token from ~/.sessionDae/relay-device.json.
 * Relay returns the already-normalized 10-field list — pass it through
 * unchanged so the metadata survives end-to-end. Falls back to
 * FetchModelsForProvider at call sites (PreloadProviderModels).
 *
 * Throws Error with `err.status = <http status>` on relay non-2xx so the
 * caller's retry/fallback path (FetchRelayModelsWithRetry, the .catch
 * fallbacks) sees the status code.
 */
export async function FetchRelayModels(ctx) {
  const relay_base = (ctx?.config?.relay_base_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  const home_dir = ctx?.config?.effective_home || homedir();
  const store = new RelayDeviceCredentialStore(home_dir);
  if (!store.HasFreshToken()) throw new Error("relay device token unavailable — run `sessionDae login`");
  const read = store.Read();
  if (!read.ok || !read.token) throw new Error("relay device token unavailable — run `sessionDae login`");
  const resp = await fetch(`${relay_base}/v1/models`, {
    headers: { Authorization: `Bearer ${read.token}` },
    signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "(unreadable)");
    const err = new Error(`${relay_base}/v1/models returned ${resp.status}: ${body.substring(0, 200)}`);
    err.status = resp.status;
    throw err;
  }
  const body = await resp.json();
  const models = Array.isArray(body.models) ? body.models : [];
  return SortModelsByRecommendation(models);
}

/**
 * Fetch relay models with hardening: 401 → HandleRelay401 rebind + retry-once
 * (R1 Y7), 401/403/5xx/network → keep old cache (F3), empty models → don't
 * overwrite (F3), concurrent calls deduped (F10). Accepts optional { fetchFn,
 * handleRelay401 } for test injection; production uses the real
 * FetchRelayModels + HandleRelay401 path.
 *
 * On 401 the catch block invokes HandleRelay401 to force-rebind the device
 * token, then retries fetchFn ONCE. If the retry succeeds, the result flows
 * back to the caller — the F3 empty-response guard at the top of the outer
 * try is NOT re-applied inside the retry's inner try (R1 Y8). The only
 * production caller (StartRelayModelsBackgroundRefresh) discards the result
 * via .catch(() => {}), and WriteRelayModelsCache has its own length===0
 * guard at line 56 (never called from the retry path), so an empty retry
 * has no downstream effect. If HandleRelay401 returns null or the retry
 * also throws, falls through to `return null` so the caller's fallback chain
 * takes over (iron rule #1 — no session loss).
 */
export async function FetchRelayModelsWithRetry(ctx, opts = {}) {
  if (ctx.models_fetch_promise) return ctx.models_fetch_promise;
  ctx.models_fetch_promise = (async () => {
    // Hoist fetchFn out of the try block so the catch's retry path can
    // re-invoke the same function reference.
    const fetchFn = opts.fetchFn || (() => FetchRelayModels(ctx));
    try {
      const models = await fetchFn();
      if (!Array.isArray(models) || models.length === 0) {
        console.warn("[server] relay returned empty models, keeping old cache");
        return null;
      }
      WriteRelayModelsCache(ctx, models);
      return models;
    } catch (err) {
      const status = err?.status || err?.response?.status;
      if (status === 401) {
        // Token rejected by relay — force-rebind and retry once.
        const fresh = await (opts.handleRelay401 || HandleRelay401)({
          home_dir: ctx?.config?.effective_home,
          server_url: ctx?.config?.relay_base_url,
          ctx,
        });
        if (fresh) {
          // Retry's inner try does NOT re-apply the F3 empty-response guard
          // (R1 Y8). The retry's result flows back to the caller directly;
          // WriteRelayModelsCache is never called from this path (the outer
          // try's WriteRelayModelsCache at line 56 is unreachable from here).
          try { return await fetchFn(); } catch { /* fall through to outer return null */ }
        }
      } else {
        // 403/5xx/network: keep stale cache, fall through to FetchModelsForProvider at call site.
        net_warn_.Warn_("relay_models", `[server] relay model fetch failed: ${FormatNetError_(err)}`);
      }
      return null;
    } finally {
      ctx.models_fetch_promise = null;
    }
  })();
  return ctx.models_fetch_promise;
}

/**
 * Non-exported key-credential reader (single entry point, reused by
 * PreloadProviderModels / BuildProviderEnv in later tasks): key store
 * present → the Read() result; absent or unreadable → null. Never throws.
 */
function ReadKeyCredential_(ctx) {
  try {
    const store = new KeyCredentialStore(ctx?.config?.effective_home || homedir());
    const read = store.Read();
    return read.ok ? read : null;
  } catch { return null; }
}

/**
 * Non-exported local-provider-credential reader (spec §4.6, mirror of
 * ReadKeyCredential_ :318-324): local store present → the Read() result
 * (which contains base_url + applied_at; the marker carries NO token — the
 * real credential lives in ~/.claude/settings.json and is fresh-read by
 * FetchModelsForLocalProvider via ReadLocalProviderConfig); absent or
 * unreadable → null. Never throws. The marker presence is the sole signal
 * "local provider login applied" — the actual fetch reads settings.json fresh
 * so an edited base_url/token takes effect on the next model fetch without
 * re-applying the login.
 */
function ReadLocalCredential_(ctx) {
  try {
    const store = new LocalProviderCredentialStore(ctx?.config?.effective_home || homedir());
    const read = store.Read();
    return read.ok ? read : null;
  } catch { return null; }
}

/**
 * Fetch models from the litellm gateway using the stored business key
 * (spec §5.1). Wire and normalization run parallel to VerifyBusinessKey
 * (key-auth.mjs) — two side-by-side functions with no cross-import (D4):
 * GET `${credential.base_url}/v1/models` with dual header
 * `Authorization: Bearer ${key}` + `x-api-key: ${key}`, embedding filter,
 * id dedup, 3-field normalization, then SortModelsByRecommendation.
 *
 * A 2xx with an empty/missing data array returns [] as-is (D3: the fetch
 * layer does not intercept empties — the route layer treats empty as
 * failure). Non-2xx throws Error with `err.status = <http status>` so the
 * caller can distinguish 401 from 5xx (mirrors FetchRelayModels);
 * network errors / timeouts throw a plain Error (no status).
 */
export async function FetchModelsForKey(credential) {
  const base = String(credential?.base_url || "").replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${credential.key}`,
    "x-api-key": credential.key,
  };
  const url = `${base}/v1/models`;
  const resp = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "(unreadable)");
    const err = new Error(`${url} returned ${resp.status}: ${body.substring(0, 200)}`);
    err.status = resp.status;
    throw err;
  }
  const body = await resp.json();
  const raw_models = Array.isArray(body?.data) ? body.data : [];
  const seen = new Set();
  const models = [];
  for (const m of raw_models) {
    if (!m.id || m.id.includes("embedding") || seen.has(m.id)) continue;
    seen.add(m.id);
    models.push({
      id: m.id,
      display_name: m.display_name || m.id,
      provider: m.owned_by || "Unknown",
    });
  }
  return SortModelsByRecommendation(models);
}

/**
 * Fetch models from a local provider gateway using the credential in
 * ~/.claude/settings.json (spec §4.6). Self-contained in provider.mjs
 * (spec §13 F2 anti-cycle): provider.mjs does NOT import
 * local-provider-login.mjs — that module is the auth-api-side login handler
 * and would form a cycle (local-provider-login → provider for
 * SortModelsByRecommendation; key-auth.mjs mirrors the same one-way shape).
 *
 * Fresh-reads settings.json env (ANTHROPIC_BASE_URL +
 * ANTHROPIC_AUTH_TOKEN||ANTHROPIC_API_KEY) on every call — so a user editing
 * settings.json after applying the local login sees the new base_url/token
 * take effect on the next model fetch without re-applying. Mirrors
 * FetchModelsForKey :340-371 wire + normalization (embedding filter, id
 * dedup, 3-field normalize, SortModelsByRecommendation) with dual header
 * Authorization: Bearer ${token} + x-api-key: ${token} only when token is
 * non-empty (no-auth local gateway path).
 *
 * Throws Error with `err.status = <http status>` on non-2xx (mirrors
 * FetchModelsForKey err.status pattern) so the caller (HandleRelayCanonModels
 * local branch) can distinguish 401 (LOCAL_TOKEN_INVALID) from 5xx
 * (MODELS_UNAVAILABLE). LOCAL_CONFIG_MISSING (no/invalid settings.json)
 * throws a plain Error without `err.status` so the caller treats it as
 * 5xx/retry. Network errors / timeouts throw a plain Error (no status).
 * A 2xx with an empty/missing data array returns [] as-is (D3: the fetch
 * layer does not intercept empties — the route layer treats empty as failure).
 */
export async function FetchModelsForLocalProvider({ home_dir, fetch_impl, file_path }) {
  const fetch_fn = fetch_impl || globalThis.fetch;
  // 统一走自有配置读取器（支持显式 file_path = ctx 解析出的路径）。
  const config = ReadLocalConfig(file_path || ResolveLocalConfigPath({ home_dir, env: process.env }));
  if (!config.ok) {
    // LOCAL_CONFIG_* — plain Error, no err.status: the caller treats
    // this as 5xx/retry (spec §4.6), NOT as a 401 token-rejection.
    throw new Error(`local config unavailable (${config.error}) — configure base_url and api_key in ${config.path}`);
  }
  const { base_url } = config;
  // 请求头按「有哪个发哪个」：Bearer 来自 ANTHROPIC_AUTH_TOKEN，x-api-key 来自
  // ANTHROPIC_API_KEY（缺省回落到 AUTH_TOKEN）；两者都没有则不发认证头。
  const headers = BuildAuthHeaders_(config);
  const url = `${base_url}/v1/models`;
  let resp;
  try {
    resp = await fetch_fn(url, { headers, signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS) });
  } catch (err) {
    // Network / timeout — plain Error, no err.status (mirrors FetchModelsForKey
    // network-throw path; the caller maps to 500 MODELS_UNAVAILABLE).
    throw err;
  }
  if (!resp.ok) {
    const body = await resp.text().catch(() => "(unreadable)");
    const err = new Error(`${url} returned ${resp.status}: ${body.substring(0, 200)}`);
    err.status = resp.status;
    throw err;
  }
  const body = await resp.json();
  const raw_models = Array.isArray(body?.data) ? body.data : [];
  const seen = new Set();
  const models = [];
  for (const m of raw_models) {
    if (!m.id || m.id.includes("embedding") || seen.has(m.id)) continue;
    seen.add(m.id);
    models.push({
      id: m.id,
      display_name: m.display_name || m.id,
      provider: m.owned_by || "Unknown",
    });
  }
  return SortModelsByRecommendation(models);
}

/**
 * Signature of a relay model list — the three fields the effort decision
 * depends on (id / reasoning / tags), sorted by id so relay's response order
 * never changes the signature (order-independent, content-aware).
 */
function RelayModelsSignature_(models) {
  const rows = (Array.isArray(models) ? models : [])
    .map((m) => [m?.id, m?.reasoning ?? null, m?.tags ?? null])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify(rows);
}

/**
 * Sync a relay model list into ctx.providers[].models (spec §4.3, 根因 1).
 *
 * Why: the model dropdown reads the LIVE `/api/relay/canon/models` route response
 * (relay metadata: tags / reasoning), but the server-side effort decision
 * reads ctx.providers[].models[] — a boot-time snapshot. The 30min refresh
 * tick used to DISCARD the relay fetch result (only the CLI cache file was
 * written), so a newly-listed model stayed invisible to the server
 * until reboot. This helper is the single write point for both call sites
 * (tick + route).
 *
 * Iron rules baked in here:
 * - NEVER throws outward. The tick's `.catch(() => {})` is only the outer
 *   safety net; an exception bubbling into the timer would take the node
 *   process down (every user drops), and one bubbling into the route's
 *   catch would degrade a successful relay response into legacy fallback.
 * - F3 empty-response guard: an empty/null list never overwrites the
 *   existing providers.
 * - Signature gate (broadcast-loop breaker): the client refetches
 *   /api/relay/canon/models on every provider-list broadcast, so a naive
 *   write+broadcast would loop forever. Same content → no write, no
 *   broadcast. The gate compares the CURRENT provider content (not a
 *   stored signature) so a legacy 3-field fallback that overwrote the
 *   providers is healed by the next relay fetch instead of sticking.
 */
export function SyncRelayModelsToProviders_(ctx, models) {
  try {
    if (!Array.isArray(models) || models.length === 0) return; // F3 empty-response guard
    const sig = RelayModelsSignature_(models);
    const cur_sig = RelayModelsSignature_(ctx?.providers?.[0]?.models ?? []);
    if (sig === cur_sig) return; // content unchanged → no write, no broadcast
    for (const p of (ctx?.providers ?? [])) {
      p.models = models;
      p.models_ts = Date.now();
    }
    ctx.relay_models_sig = sig; // observation only — the gate uses cur_sig
    SaveModelsCache(ctx); // mirror the boot path so a restart keeps the list
    Broadcast(ctx, MakeProviderListPayload(ctx));
  } catch (err) {
    console.error("[server] SyncRelayModelsToProviders_ failed:", err?.message || err);
  }
}

/**
 * Start a background interval that refreshes the relay model list every 30min.
 * Used for container deployments with no UI /api/models requests (F14).
 */
export function StartRelayModelsBackgroundRefresh(ctx) {
  const interval_ms = 30 * 60 * 1000;
  if (ctx.relay_refresh_timer) clearInterval(ctx.relay_refresh_timer);
  ctx.relay_refresh_timer = setInterval(() => {
    // Key mode (spec §5.6) + local mode (spec §4.6): this tick is a no-op —
    // no relay fetch, no cache write, no HandleRelay401 rebind. Checked
    // on EVERY tick (not once at arm time) so login/logout transitions
    // mid-flight behave correctly.
    if (ReadKeyCredential_(ctx) || ReadLocalCredential_(ctx)) return;
    FetchRelayModelsWithRetry(ctx)
      .then((models) => { if (models) SyncRelayModelsToProviders_(ctx, models); })
      .catch(() => {});
  }, interval_ms);
  if (ctx.relay_refresh_timer.unref) ctx.relay_refresh_timer.unref();
}

/** Build the provider-list WS payload for clients (id + name only — models
 *  travel via /api/relay/canon/models reverse-proxy route; spec 2026-07-30
 *  §3 item 5 "provider-list = node capability list" intent). */
export function MakeProviderListPayload(ctx) {
  return {
    type: MSG.PROVIDER_LIST,
    providers: ctx.providers.map((p) => ({
      id: p.id,
      name: p.name,
    })),
  };
}

export async function HandleProviders(ctx, _req, res) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    providers: ctx.providers.map((p) => ({
      id: p.id,
      name: p.name,
    })),
  }));
}

/**
 * Reverse-proxy route handler for GET /api/relay/canon/models. Fetches relay
 * models via the existing FetchRelayModelsWithRetry fallback chain
 * (spec 2026-07-22 §4.2: FetchRelayModels → HandleRelay401 rebind +
 * retry-once → cache). Returns 10-field NormalizedModel[] on success
 * (source: "bifrost"), 3-field legacy list on fallback (source: "fallback"),
 * or 500 + { ok: false, error } when every layer fails.
 *
 * `source` is "bifrost" | "cache" | "fallback" | "key" | "local" — the relay wire format
 * distinguishes cache/canon, but FetchRelayModels strips that metadata
 * before returning. Forward-compat: a future spec can let FetchRelayModels
 * return { source, models } to surface cache hits distinctly.
 *
 * Iron law #1 (no session loss): when FetchRelayModelsWithRetry returns
 * null (relay 5xx / network / empty), the try-block's fallback path invokes
 * FetchModelsForProvider(provider) — the legacy /v1/models endpoint on
 * provider.base_url — so the client always gets SOME model list. Only when
 * both relay AND the legacy fallback fail do we surface 500 (the catch-block
 * retries the legacy fallback once more before giving up, to tolerate a
 * single transient /v1/models blip).
 */
export async function HandleRelayCanonModels(ctx, _req, res) {
  try {
    // Local mode (default): serve the model list straight from the local
    // Claude config. No marker, no relay, no key chain.
    //   1) GET {base_url}/v1/models → 200 { ok:true, source:"local", models }
    //   2) 401/403 → 401 { ok:false, error:{ code:LOCAL_TOKEN_INVALID }, models:<settings-derived> }
    //      (the fallback list rides along so the dropdown stays usable while the
    //       UI shows the key hint)
    //   3) other failure / empty / config unavailable → settings-derived list
    //      (200 source:"local-settings"), or 500 MODELS_UNAVAILABLE if empty.
    if (IsLocalMode_(ctx)) {
      const snap = ReadLocalModeSnapshot_(ctx);
      if (!snap.ok) {
        return res.writeHead(500, { "Content-Type": "application/json" })
          .end(JSON.stringify({
            ok: false,
            error: { code: "MODELS_UNAVAILABLE", message: `local config unavailable (${snap.error}) — configure base_url and api_key in ${snap.path}` },
          }));
      }
      try {
        const models = await FetchModelsForLocalProvider({
          home_dir: ctx?.config?.effective_home || homedir(),
          file_path: snap.path,
        });
        if (Array.isArray(models) && models.length > 0) {
          return res.writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify({ ok: true, source: "local", models }));
        }
      } catch (err) {
        const status = err?.status;
        if (status === 401 || status === 403) {
          return res.writeHead(401, { "Content-Type": "application/json" })
            .end(JSON.stringify({
              ok: false,
              error: { code: "LOCAL_TOKEN_INVALID", message: err?.message || "local token rejected" },
              models: Array.isArray(snap.models) ? snap.models : [],
            }));
        }
        // network / timeout / 5xx / empty → fall through to settings-derived list
      }
      return res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ ok: true, source: "local-config", models: Array.isArray(snap.models) ? snap.models : [] }));
    }
    // Key chain takes priority (spec §5.2): when a business key credential is
    // present the whole request is served from the key gateway — no relay
    // main path, no legacy fallback, no HandleRelay401 rebind (single-source).
    // An empty list is treated as failure here (D3), not intercepted in the
    // fetch layer. 401/403 surfaces as KEY_INVALID so the client can prompt
    // re-verification instead of silently degrading to another source.
    const key_cred = ReadKeyCredential_(ctx);
    if (key_cred) {
      try {
        const models = await FetchModelsForKey(key_cred);
        if (Array.isArray(models) && models.length > 0) {
          return res.writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify({ ok: true, source: "key", models }));
        }
        throw new Error("key gateway returned empty models");
      } catch (err) {
        const status = err?.status;
        if (status === 401 || status === 403) {
          return res.writeHead(401, { "Content-Type": "application/json" })
            .end(JSON.stringify({
              ok: false,
              error: { code: "KEY_INVALID", message: err?.message || "key rejected" },
            }));
        }
        return res.writeHead(500, { "Content-Type": "application/json" })
          .end(JSON.stringify({
            ok: false,
            error: { code: "MODELS_UNAVAILABLE", message: err?.message || "key models unavailable" },
          }));
      }
    }
    // Local provider chain (spec §4.6): when a local provider marker is
    // present (and no key credential), the whole request is served from the
    // local provider gateway via FetchModelsForLocalProvider (which fresh-reads
    // ~/.claude/settings.json env) — no relay main path, no legacy fallback,
    // no HandleRelay401 rebind (single-source, mirror of the key branch above).
    // An empty list is treated as failure here (D3), not intercepted in the
    // fetch layer. 401/403 surfaces as LOCAL_TOKEN_INVALID so the client can
    // prompt re-apply instead of silently degrading to another source.
    const local_cred = ReadLocalCredential_(ctx);
    if (local_cred) {
      try {
        const models = await FetchModelsForLocalProvider({ home_dir: ctx?.config?.effective_home || homedir(), file_path: ctx?.config?.local_config_path });
        if (Array.isArray(models) && models.length > 0) {
          return res.writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify({ ok: true, source: "local", models }));
        }
        throw new Error("local provider returned empty models");
      } catch (err) {
        const status = err?.status;
        if (status === 401 || status === 403) {
          return res.writeHead(401, { "Content-Type": "application/json" })
            .end(JSON.stringify({
              ok: false,
              error: { code: "LOCAL_TOKEN_INVALID", message: err?.message || "local token rejected" },
            }));
        }
        return res.writeHead(500, { "Content-Type": "application/json" })
          .end(JSON.stringify({
            ok: false,
            error: { code: "MODELS_UNAVAILABLE", message: err?.message || "local models unavailable" },
          }));
      }
    }
    const models = await FetchRelayModelsWithRetry(ctx);
    if (Array.isArray(models) && models.length > 0) {
      // Relay branch ONLY: the key / local / fallback branches below return
      // 3-field legacy models — syncing those would erase the relay metadata
      // (tags / reasoning) the effort decision depends on.
      SyncRelayModelsToProviders_(ctx, models);
      return res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ ok: true, source: "bifrost", models }));
    }
    // F3 empty-response: relay returned null (empty array guard or 5xx) →
    // fall back to the legacy /v1/models path on provider.base_url.
    const provider = ctx.providers[0];
    const fallback = await FetchModelsForProvider(provider).catch(() => []);
    if (fallback.length > 0) {
      return res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ ok: true, source: "fallback", models: fallback }));
    }
    // Canon empty/failed AND legacy threw → escalate to catch for the
    // last-resort retry + 500 surface.
    throw new Error("relay models and legacy provider models both unavailable");
  } catch (err) {
    // Last-resort: try fallback once more before surfacing 500 (tolerates a
    // single transient /v1/models blip between the try and catch attempts).
    const provider = ctx.providers[0];
    const fallback = await FetchModelsForProvider(provider).catch(() => []);
    if (fallback.length > 0) {
      return res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ ok: true, source: "fallback", models: fallback }));
    }
    net_warn_.Warn_("relay_canon_models_route", `[server] /api/relay/canon/models failed: ${FormatNetError_(err)}`);
    return res.writeHead(500, { "Content-Type": "application/json" })
      .end(JSON.stringify({
        ok: false,
        error: { code: "MODELS_UNAVAILABLE", message: err.message },
      }));
  }
}

// Preload models for a single provider with retries.
// Upstream (canon /v1/models or the legacy provider.base_url /v1/models) can
// be briefly unavailable during startup, so retry with backoff. Backoff is
// kept short (1.5s base) because the fetch timeout already absorbs most
// upstream slowness; total worst-case wall time is ~40s
// (5×5s timeouts + 1.5+3+4.5+6s sleeps).
//
// Primary path is canon /v1/models (uses ~/.canon/auth.json access token,
// written by `sessionDae login`). Falls back to the legacy
// FetchModelsForProvider(provider.auth_token from settings.json env) when canon
// is not configured or not logged in — keeps custom deployments working.
export async function PreloadProviderModels(ctx, provider, max_retries = 5) {
  // Local mode (default): the local Claude settings file is the single source.
  // Fetch {base_url}/v1/models, fall back to the settings-derived model list;
  // never touch relay / key / marker paths. One attempt is enough (the
  // fallback list is synchronous to compute) — keep the retry loop only for
  // the non-local paths (relay mode) below.
  if (IsLocalMode_(ctx)) {
    for (let attempt = 1; attempt <= max_retries; attempt++) {
      const snap = ReadLocalModeSnapshot_(ctx);
      const models = await FetchLocalModelsWithFallback_(ctx, snap);
      if (models.length > 0) {
        provider.models = models;
        provider.models_ts = Date.now();
        console.log(`[server] Loaded ${models.length} models from local config (${snap.ok ? snap.base_url : "unavailable"})`);
        return;
      }
      // 配置既无网关列表也无模型字段：短退避重试（让刚写入的配置文件有机会被读到），
      // 次数用尽后保留空列表并结束。
      if (attempt < max_retries) {
        const delay = 1500 * attempt;
        await new Promise((r) => setTimeout(r, delay));
      } else {
        provider.models = [];
        provider.models_ts = Date.now();
        console.warn("[server] Local config has no models — add a model field in .sedae-config.yaml or make the gateway /v1/models reachable");
        return;
      }
    }
    return;
  }
  // Key chain (spec §5.3): the branch lives INSIDE the function so every
  // caller covers it — both the startup preload (PreloadAllProviderModels)
  // and each StartModelsRetryLoop tick re-invoke this same function, so one
  // branch covers both paths. Key present → litellm is the single source
  // (401/5xx counts as failure → the existing retry-with-backoff below);
  // key absent → the existing canon → legacy chain is unchanged.
  const key_cred = ReadKeyCredential_(ctx);
  const local_cred = !key_cred ? ReadLocalCredential_(ctx) : null;
  for (let attempt = 1; attempt <= max_retries; attempt++) {
    try {
      const models = key_cred
        ? await FetchModelsForKey(key_cred)
        : local_cred
        ? await FetchModelsForLocalProvider({ home_dir: ctx?.config?.effective_home || homedir(), file_path: ctx?.config?.local_config_path })
        : await FetchRelayModels(ctx)
          .catch(() => FetchModelsForProvider(provider));
      provider.models = models;
      provider.models_ts = Date.now();
      console.log(`[server] Loaded ${models.length} models from provider ${provider.name}`);
      return;
    } catch (err) {
      if (attempt < max_retries) {
        const delay = 1500 * attempt; // 1.5s, 3s, 4.5s, 6s
        console.log(`[server] Provider ${provider.name} model preload attempt ${attempt}/${max_retries} failed (${err.message}), retrying in ${delay / 1000}s...`);
        await new Promise((r) => setTimeout(r, delay));
      } else {
        console.log(`[server] Provider ${provider.name} model preload attempt ${attempt}/${max_retries} failed (${err.message}).`);
      }
    }
  }
  console.error(`[server] Could not preload models for provider ${provider.name} — will retry when a client connects.`);
}

export async function PreloadAllProviderModels(ctx) {
  await Promise.allSettled(ctx.providers.map((p) => PreloadProviderModels(ctx, p)));
  // Persist whatever we got so the next boot has a seed even if upstream is down.
  SaveModelsCache(ctx);
  // Broadcast to any already-connected clients.
  Broadcast(ctx, MakeProviderListPayload(ctx));
  // Auto-recovery: if every provider still has zero models, start a
  // background retry loop. Once upstream comes back (e.g. user re-logs in
  // to canon) the next tick repopulates + broadcasts, and the dropdown
  // heals without a manual server restart.
  // Local mode: PreloadProviderModels already retried with its own short
  // backoff and the settings-derived fallback is synchronous — no endless
  // 60s retry loop; a config hot-reload triggers a fresh preload instead.
  if (!ctx.providers.some((p) => p.models.length > 0) && !IsLocalMode_(ctx)) {
    StartModelsRetryLoop(ctx);
  } else {
    // A successful load cancels any pending retry loop from an earlier failure.
    StopModelsRetryLoop(ctx);
  }
}

/**
 * Periodically retry PreloadAllProviderModels until at least one provider
 * has models. Idempotent — a second call while a loop is running is a no-op
 * (guarded by ctx.models_retry_timer). The loop stops itself on success;
 * StopModelsRetryLoop / shutdown also clear it. "unref" keeps the timer
 * from keeping the event loop alive on exit.
 */
export function StartModelsRetryLoop(ctx) {
  if (ctx.models_retry_timer) return;
  console.log(`[server] Models empty — starting auto-retry every ${MODELS_RETRY_INTERVAL_MS / 1000}s until upstream is reachable`);
  const tick = async () => {
    if (ctx.shutting_down) { StopModelsRetryLoop(ctx); return; }
    console.log("[server] Retrying model preload (auto-recovery)...");
    try {
      await Promise.allSettled(ctx.providers.map((p) => PreloadProviderModels(ctx, p)));
      SaveModelsCache(ctx);
      if (ctx.providers.some((p) => p.models.length > 0)) {
        console.log(`[server] Model preload recovered — ${ctx.providers[0].models.length} model(s) loaded, dropdown restored`);
        Broadcast(ctx, MakeProviderListPayload(ctx));
        StopModelsRetryLoop(ctx);
      }
    } catch (err) {
      console.warn(`[server] Model retry tick failed: ${err.message}`);
    }
  };
  ctx.models_retry_timer = setInterval(tick, MODELS_RETRY_INTERVAL_MS);
  ctx.models_retry_timer.unref?.();
}

/** Clear the auto-retry loop (success, shutdown, or manual stop). */
export function StopModelsRetryLoop(ctx) {
  if (!ctx.models_retry_timer) return;
  clearInterval(ctx.models_retry_timer);
  ctx.models_retry_timer = null;
}

/**
 * Resolve the on-disk cache path. Returns null when no data_dir is configured
 * (e.g. unit tests with a stub ctx) — callers should treat that as "skip persistence".
 */
function ModelsCachePath(ctx) {
  const data_dir = ctx?.config?.data_dir;
  if (!data_dir) return null;
  return path.join(data_dir, MODELS_CACHE_FILE);
}

/**
 * Hydrate ctx.providers[*].models from the on-disk cache (best effort).
 * Call once after InitProviders so the first WS client sees a populated dropdown
 * even when upstream /v1/models is unreachable on this boot.
 *
 * Format: { version: MODELS_CACHE_VERSION, providers: { <provider_id>: { models, ts } } }
 * Unknown / corrupt / future-version files are logged and ignored — never throws.
 */
export function LoadModelsCache(ctx) {
  const cache_path = ModelsCachePath(ctx);
  if (!cache_path) return;
  let raw;
  try {
    raw = fs.readFileSync(cache_path, "utf-8");
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error(`[server] models cache read failed: ${err.message}`);
    }
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error(`[server] models cache parse failed: ${err.message}`);
    return;
  }
  if (!parsed || typeof parsed !== "object" || !parsed.providers) return;
  if (parsed.version !== MODELS_CACHE_VERSION) {
    console.log(`[server] models cache version mismatch (got ${parsed.version}, expected ${MODELS_CACHE_VERSION}) — ignoring`);
    return;
  }

  let restored_total = 0;
  for (const p of ctx.providers) {
    const entry = parsed.providers[p.id];
    if (!entry || !Array.isArray(entry.models) || entry.models.length === 0) continue;
    p.models = entry.models;
    p.models_ts = typeof entry.ts === "number" ? entry.ts : 0;
    restored_total += entry.models.length;
  }
  if (restored_total > 0) {
    console.log(`[server] Restored ${restored_total} cached models from disk`);
  }
}

/**
 * Persist ctx.providers[*].models to disk atomically (tmp + rename).
 * Failures are logged and swallowed — the cache is best-effort.
 */
export function SaveModelsCache(ctx) {
  const cache_path = ModelsCachePath(ctx);
  if (!cache_path) return;
  const providers_payload = {};
  let any_models = false;
  for (const p of ctx.providers) {
    if (!Array.isArray(p.models) || p.models.length === 0) continue;
    providers_payload[p.id] = { models: p.models, ts: p.models_ts || 0 };
    any_models = true;
  }
  if (!any_models) return; // nothing worth saving — keep the previous file.
  const payload = { version: MODELS_CACHE_VERSION, providers: providers_payload };
  // Per-call unique tmp suffix so two overlapping saves (e.g. preload finishing
  // while /api/models is in flight) can't trample each other's tmp file.
  const tmp = `${cache_path}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(cache_path), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, cache_path);
  } catch (err) {
    console.error(`[server] models cache save failed: ${err.message}`);
    // Best-effort cleanup so a writeFileSync that succeeded but then renameSync
    // failed doesn't leak a tmp file forever.
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean */ }
  }
}

/**
 * Build the providers array from environment variables.
 * Call once at startup, result stored on ctx.providers.
 *
 * After the Canon SSO migration, canon /v1/models is the primary model source
 * and returns a flat list spanning all vendors (智谱 AI / Anthropic / Moonshot
 * / OpenAI / 阿里云). The "provider" concept here is now just the Anthropic API
 * endpoint the CLI spawns against (ANTHROPIC_BASE_URL, optionally plus a
 * secondary ANTHROPIC_VERTEX_BASE_URL); the loaded models array is identical
 * across providers because FetchRelayModels ignores provider.base_url.
 */
export function InitProviders() {
  const providers = [];
  const primary_url = process.env.ANTHROPIC_BASE_URL;
  if (!primary_url) {
    throw new Error(
      "ANTHROPIC_BASE_URL not set; cannot init providers (refusing to fallback to api.anthropic.com). " +
      "本地模式请在 ~/.sessiondae/.sedae-config.yaml 中配置 base_url 与 api_key；或设置 SESSIONDAE_AUTH_MODE=relay 使用 relay 登录。",
    );
  }
  const primary_url_norm = primary_url.replace(/\/+$/, "");
  const primary_token = process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY || "";

  providers.push({
    id: "vertex",
    name: "Vertex",
    type: "vertex",
    base_url: primary_url_norm,
    auth_token: primary_token,
    models: [],
    models_ts: 0,
  });

  // If there's a secondary URL (ANTHROPIC_VERTEX_BASE_URL) and it's different, add as second provider.
  const secondary_url = (process.env.ANTHROPIC_VERTEX_BASE_URL || "").replace(/\/+$/, "");
  if (secondary_url && secondary_url !== primary_url_norm) {
    const secondary_token = process.env.ANTHROPIC_VERTEX_AUTH_TOKEN || primary_token;
    providers.push({
      id: "vertex-2",
      name: "Vertex",
      type: "vertex",
      base_url: secondary_url,
      auth_token: secondary_token,
      models: [],
      models_ts: 0,
    });
  }

  return providers;
}
