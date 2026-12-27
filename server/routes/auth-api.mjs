// web/server/routes/auth-api.mjs
//
// Relay device auth API routes — the only auth surface. Relay device
// credentials (~/.sessionDae/relay-device.json) are the source of truth;
// legacy ~/.canon/auth.json is never read as an auth source and is cleared
// on every status/logout call so stale Canon state can never log a node in.
//
//   GET  /api/auth/status   — current login identity (relay device store
//                              first, then the key-only store; spec §4.3).
//                              Never exposes tokens or the key body.
//   POST /api/auth/logout    — clears BOTH credential stores (relay device
//                              AND key-only) plus any stale Canon local
//                              login; does not touch settings.json.
//   POST /api/auth/device/start  — start a relay device broker flow and
//                              register the in-flight flow (device_code →
//                              client_secret) the browser must present at
//                              /device/complete (spec §4.2b). v3 (2026-11-01,
//                              spec §4 [S0]): relay /code now mints the local
//                              login session + client_secret; the response is
//                              {session_id, device_code, client_secret,
//                              relay_server_url, expires_in, provider} — no
//                              verification_uri, no user_code.
//   POST /api/auth/device/complete — double-factor cookie issuance: device_code
//                              + client_secret must match a live flow whose
//                              funnel verdict is ok, then the gate cookie is
//                              minted. Zero Set-Cookie on every non-200 path.
//   POST /api/auth/feishu/code — channel A feishu JSAPI forward (spec §4 [A2]):
//                              browser inside Feishu's in-app browser POSTs
//                              {code, session_id}; node forwards to relay's
//                              /v1/auth/feishu/exchange (channel:"A"). Pre-login
//                              route on PUBLIC_API_PATHS_ alongside /device/start.
//   POST /api/auth/key/verify — key-only login (spec §4.3): verify a
//                              litellm business key, persist the key
//                              credential, clear the relay device
//                              credential (later login wins), and project
//                              the three ANTHROPIC_* keys into
//                              ~/.claude/settings.json.
//
// The previous POST /api/auth/device/poll HTTP route has been removed as
// part of the SSE cutover (spec 2026-07-25-relay-device-flow-sse-design).
// Browsers now subscribe directly to relay-server's SSE endpoint
// (GET /v1/auth/relay/device/wait/:device_code) via relay-app's
// `subscribeRelayDevice`. The CLI's equivalent path goes through
// `SubscribeRelayDeviceFlow` in services/relay-device-flow.mjs, called by
// `RunDeviceFlowOnce_` in services/relay-device-auth.mjs — also no longer
// proxied through this route.
//
// These routes are local-only (no canon_auth gate): they ARE the auth
// surface, so they must be reachable without a credential to report
// logged_in:false and to drive the login UI.

import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
// Post-canon (spec 2026-11-16 §3.4): federation is gone; the status payload
// keeps the field for client compatibility, hard-wired false.
function IsCanonFederationEnabled() {
  return false;
}
import { RelayDeviceCredentialStore } from "../services/relay-device-credential-store.mjs";
import { StartRelayDeviceFlow, RELAY_DEVICE_SERVER_URL } from "../services/relay-device-flow.mjs";
import { StartBackgroundDeviceSubscription } from "../services/relay-device-auth.mjs";
import {
  AVATAR_ENRICHMENT_COOLDOWN_MS,
  AVATAR_URL_MAX_LENGTH,
  ArmAvatarEnrichmentCooldown_,
  DISPLAY_NAME_MAX_LENGTH,
  FetchRelayVerifyAvatar_,
  IsAvatarEnrichmentCoolingDown_,
  _ResetAvatarEnrichmentCooldownForTests_,
} from "../services/relay-avatar-verify.mjs";
import {
  CheckDeviceFlowSecret_,
  GetDeviceFlow_,
  PORTAL_MAX_INFLIGHT_FLOWS_,
  RecordDeviceFlowVerdict_,
  RegisterDeviceFlow_,
} from "../services/device-flow-registry.mjs";
import {
  FormatGateCookieClearHeader_,
  FormatGateCookieHeader_,
  ParseCookieHeader_,
  ReadOrCreateGateSecret_,
} from "../services/gate-cookie.mjs";
import {
  IssuingKeyId_,
  PortalCookieSecretRingForCtx_,
  FormatPortalCookieClearHeader_,
  FormatPortalCookieHeader_,
  PORTAL_COOKIE_NAME,
  VerifyPortalCookieValue_,
} from "../services/portal-cookie.mjs";
import { CreatePortalIdentity_, EnsurePortalIdentityRegistration_, WarmPortalIdentity_ } from "../services/portal-login.mjs";
import { IsCrossSiteCookieMode_, ResolveDeviceStartClientOrigin_ } from "../services/public-origin.mjs";
import { ReadOwnerClaim_, SOURCE_BROWSER } from "../services/owner-claim.mjs";
import { ReadJsonBodyDrain } from "../utils/json-body.mjs";
import { KeyCredentialStore } from "../services/key-credential-store.mjs";
import { VerifyBusinessKey, CheckKeyVerifyRate_, KEY_INVALID, GATEWAY_UNREACHABLE, RATE_LIMITED } from "../services/key-auth.mjs";
import { ApplyKeySettingsProjection_ } from "../services/key-settings-projection.mjs";
import { ReloadSettingsEnv } from "../config.mjs";
import { ApplyLocalProviderLogin, LOCAL_TOKEN_INVALID } from "../services/local-provider-login.mjs";
import { LocalProviderCredentialStore, LOCAL_CONFIG_MISSING } from "../services/local-provider-credential-store.mjs";
import {
  ReadLocalConfig,
  ResolveLocalConfigPath,
  MaskKey_,
  ApplyLocalConfigToEnv,
  WriteLocalConfig,
  ImportLocalConfigFrom,
} from "../services/local-config.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MSG } from "../protocol.mjs";
import {
  FetchModelsForLocalProvider,
  MakeProviderListPayload,
  SaveModelsCache,
} from "../services/provider.mjs";
import { BuildInstanceIdentity_ } from "../services/instance-identity.mjs";
import { IsLoopbackAddr } from "../services/headless-runner.mjs";
import { DecideGate_ } from "../services/login-gate.mjs";
import { RelayIdentityFingerprint_ } from "../services/device-credential-binding.mjs";
import {
  AdoptKeyOwner_,
  ClaimKeyOwner_,
  DecideKeyOwnerAction_,
  KeyFingerprint_,
  ReadKeyOwnerClaim_,
} from "../services/key-owner-claim.mjs";
import { FormatLocalCookieHeader_ } from "../services/local-token.mjs";

/**
 * 浏览器 device flow 能否接管本机（spec 2026-12-09 §4.4）。
 *
 * `/api/auth/device/start` 是 PUBLIC_API_PATHS_ 里的 pre-auth 端点，远程可达；
 * 接管必须收口到「本人在本机」：请求来自 loopback **且**已过本机门（本机
 * token / owner cookie / 内部桥接）。裸 loopback 不算 —— 同机其他 OS 用户
 * 没有 0600 的 local-token，必须抢不走节点。判定必须在 /device/start 时捕获：
 * SSE terminal 在后台 resolve，届时已无请求上下文。任何异常一律 false。
 */
export function DecideBrowserTakeover_(ctx, req) {
  try {
    if (IsLoopbackAddr(req?.socket?.remoteAddress) !== true) return false;
    return DecideGate_(ctx, req, {}).ok === true;
  } catch {
    return false;
  }
}

function JsonResponse(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function RelayDeviceHome_(ctx) {
  return ctx.config?.effective_home || ctx.config?.canonical_home;
}

/** 自有配置文件路径（SESSIONDAE_CONFIG > ~/.sessiondae/.sedae-config.yaml）。 */
function LocalConfigPath_(ctx) {
  return ctx?.config?.local_config_path
    || ResolveLocalConfigPath({
      app_root: ctx?.config?.app_root,
      home_dir: ctx?.config?.effective_home,
      env: process.env,
    });
}

/**
 * 当前本地配置快照（本地模式用，应用自有 .sedae-config.yaml）：
 *   - 优先用 ctx.local_config 服务持有的快照（由 index.mjs 创建并监听热更新）；
 *   - 无服务（单测 / 直接路由调用）时按 config 路径 fresh-read。
 * 永远只读自有配置文件，不再回退读取 ~/.claude/settings.json。
 * 永不抛；读取失败返回 { ok:false, error, path }。
 */
function LocalConfigSnapshot_(ctx) {
  let service_snap = null;
  try {
    const service = ctx?.local_config;
    if (service && typeof service.Snapshot === "function") {
      service_snap = service.Snapshot();
      if (service_snap?.ok) return service_snap;
    }
  } catch { /* fall through to fresh read */ }
  try {
    const path = LocalConfigPath_(ctx);
    const fresh = ReadLocalConfig(path);
    if (fresh?.ok) return fresh;
    return fresh || service_snap || { ok: false, error: "LOCAL_CONFIG_MISSING", path };
  } catch {
    return service_snap || { ok: false, error: "LOCAL_CONFIG_MISSING", path: LocalConfigPath_(ctx) };
  }
}

/** 本地配置错误码 → 面向用户的中文提示（错误响应 / UI 复用）。 */
function LocalConfigErrorMessage_(code, path) {
  const where = path ? `（${path}）` : "";
  switch (code) {
    case "LOCAL_CONFIG_INVALID":
      return `本地配置文件格式不正确${where}，请检查是否为合法 YAML/JSON 且 base_url 为 http/https 地址`;
    case "LOCAL_CONFIG_MISSING_BASE_URL":
      return `本地配置缺少 base_url${where}，请填写网关地址`;
    case "LOCAL_CONFIG_MISSING_API_KEY":
      return `本地配置缺少 api_key${where}，请填写 API Key`;
    case "LOCAL_CONFIG_WRITE_FAILED":
      return `本地配置写入失败${where}`;
    default:
      return `本地配置文件不存在或不可读${where}，请选择读取 Claude 配置、读取 Codex 配置或手动填写 URL 与 API Key`;
  }
}

/** 状态页用的导入来源可用性（只检查文件是否存在，不读取密钥内容）。 */
function LocalImportSources_(ctx) {
  const home = RelayDeviceHome_(ctx);
  const claude_path = ctx?.config?.local_claude_settings_path || join(home || "", ".claude", "settings.json");
  const codex_home = ctx?.config?.codex_home || join(home || "", ".codex");
  const codex_path = join(codex_home, "config.toml");
  return {
    claude: { available: !!claude_path && existsSync(claude_path), path: claude_path || null },
    codex: { available: existsSync(codex_path), path: codex_path },
  };
}

function RelayServerUrl_(ctx) {
  return ctx.config?.relay_base_url || RELAY_DEVICE_SERVER_URL;
}

// Spec §5.2 boundary defense (R5): wrong-typed / empty / oversized display
// values are treated as missing, so neither a compromised relay nor a corrupt
// pool blob can leak junk into the status payload.
function BoundedDisplayField_(value, max_length) {
  return typeof value === "string" && value.length > 0 && value.length <= max_length ? value : null;
}

function RelayUserFromCredential_(credential) {
  const user = credential?.user && typeof credential.user === "object" ? credential.user : {};
  return {
    logged_in: true,
    provider: "relay",
    mode: "relay",
    user_email: user.email ?? null,
    user_name: user.name ?? user.displayName ?? null,
    user_avatar_url: user.avatar_url ?? user.avatarUrl ?? null,
    canon_user_id: user.id ?? credential?.account_id ?? null,
    federation_enabled: IsCanonFederationEnabled(),
  };
}

// --- Avatar enrichment (spec §5.2) ---
// Existing users with credentials written before relay MR-1 deployed have no
// avatar_url. GET /api/auth/status enriches them once via relay's public
// POST /v1/auth/relay/device/verify (already online since 2026-07-15),
// writes the avatar back to the credential store (idempotent), and cools
// down 60s per user on failure (wall-clock Date.now(), CLAUDE.md rule 6).
// The cooldown table + verify fetch live in services/relay-avatar-verify.mjs
// (single source shared with the portal status branch, spec §5.2/§12); this
// route keeps only the credential-store-shaped parts.
function AvatarEnrichmentCooldownKey_(credential) {
  const user = credential?.user && typeof credential.user === "object" ? credential.user : {};
  if (typeof user.id === "string" && user.id.length > 0) return user.id;
  if (typeof user.email === "string" && user.email.length > 0) return user.email;
  return null;
}

// Enrichment entry: if credential.user exists and has no avatar_url → fetch
// from relay verify → read+mutate+write credential → return enriched user.
// Failure → return original credential as-is + arm 60s cooldown. Idempotent
// after write-back (subsequent calls see avatar_url and skip).
async function EnrichAvatarFromRelay_(ctx, store, read) {
  const user = read.user && typeof read.user === "object" ? read.user : {};
  const has_avatar = (typeof user.avatar_url === "string" && user.avatar_url.length > 0)
    || (typeof user.avatarUrl === "string" && user.avatarUrl.length > 0);
  if (has_avatar) return read;

  const key = AvatarEnrichmentCooldownKey_(read);
  if (IsAvatarEnrichmentCoolingDown_(key)) return read;

  const result = await FetchRelayVerifyAvatar_({
    server_url: RelayServerUrl_(ctx),
    token: read.token,
    fetch_impl: fetch,
  });
  if (!result) {
    ArmAvatarEnrichmentCooldown_(key);
    return read;
  }

  // Read + mutate + write: preserve token/account_id/scopes/expires_at,
  // set user.avatar_url (+ user.displayName if missing).
  const enriched_user = { ...user };
  if (result.avatar_url) enriched_user.avatar_url = result.avatar_url;
  if (result.display_name && !enriched_user.displayName) enriched_user.displayName = result.display_name;
  try {
    store.Write({
      token: read.token,
      account_id: read.account_id,
      user: enriched_user,
      scopes: read.scopes,
      expires_at: read.expires_at,
    });
  } catch {
    // Write failure → return as-is (don't arm cooldown — next poll retries).
    return read;
  }
  return { ...read, user: enriched_user };
}

/**
 * Legacy cutover cleanup: delete the pre-bifrost ~/.canon/auth.json so a stale
 * Canon login can never be read back as an identity. Best-effort; the file is
 * not part of any current credential family.
 */
function ClearLegacyCanonLogin_(ctx) {
  try {
    const home = ctx.config?.canonical_home;
    if (!home) return;
    unlinkSync(join(home, ".canon", "auth.json"));
  } catch { /* absent / unreadable → nothing to clean */ }
}

/**
 * GET /api/auth/status
 *
 * Returns the current login identity. Dual source (spec §4.3): the relay
 * device credential store (~/.sessionDae/relay-device.json) is checked
 * first; when relay is absent, the key-only store
 * (~/.sessionDae/key-credential.json) yields mode:"key" with a bare
 * tail-4 key_alias. Any stale legacy Canon local login (~/.canon/auth.json)
 * is cleared on every call so it can never log a node back in. Never leaks
 * tokens or the key body.
 */
async function HandleAuthStatus(ctx, req, res) {
  // 本机（loopback）无 token 的引导标记：前端据此渲染 token 面板而不是普通登录页。
  const local_token_required = req?.gate_auth?.code === "local_token_required";

  // Portal mode (browser node v2 §5): per-user sessions via the self-contained
  // portal_session cookie. Read the cookie directly here — a loopback caller
  // (e.g. the test http server on 127.0.0.1) makes the gate return mode:
  // "loopback", which would otherwise hide the portal identity. NEVER read any
  // instance credential store: portal mode bypasses the owner-gate path
  // entirely (no relay-device.json, no key-credential.json, no owner.json).
  if (ctx?.config?.portal === true) {
    const cookies = ParseCookieHeader_(req?.headers?.cookie);
    const raw_value = cookies[PORTAL_COOKIE_NAME];
    if (typeof raw_value === "string" && raw_value.length > 0
        && Buffer.isBuffer(ctx?.portal_master_key) && ctx.portal_master_key.length === 32) {
      const secret = PortalCookieSecretRingForCtx_(ctx);
      const verified = VerifyPortalCookieValue_({ value: raw_value, secret });
      if (verified.ok) {
        const pool = ctx?.portal_identity_pool ?? null;
        const identity = (pool && typeof pool.GetIdentity === "function")
          ? (pool.GetIdentity(verified.email) ?? null) : null;
        let user_name = null;
        let user_avatar_url = null;
        if (identity && typeof identity === "object") {
          user_name = BoundedDisplayField_(identity.display_name, DISPLAY_NAME_MAX_LENGTH);
          user_avatar_url = BoundedDisplayField_(identity.avatar_url, AVATAR_URL_MAX_LENGTH);
          const token = (typeof identity.relay_device_token === "string" && identity.relay_device_token.length > 0)
            ? identity.relay_device_token : null;
          if ((user_name === null || user_avatar_url === null) && token
              && !IsAvatarEnrichmentCoolingDown_(verified.email)) {
            const result = await FetchRelayVerifyAvatar_({ server_url: RelayServerUrl_(ctx), token, fetch_impl: fetch });
            if (result) {
              // D7 (mandatory): merge into the existing identity
              // ({...identity, display_name, avatar_url}). UpsertIdentity
              // re-encrypts the whole plain object, so writing a slim object
              // here would silently destroy the machine/relay credentials.
              const enriched = { ...identity };
              let changed = false;
              if (result.avatar_url && user_avatar_url === null) { enriched.avatar_url = result.avatar_url; changed = true; }
              if (result.display_name && user_name === null) { enriched.display_name = result.display_name; changed = true; }
              if (changed) {
                try {
                  pool.UpsertIdentity(enriched);
                  user_avatar_url = enriched.avatar_url;
                  user_name = enriched.display_name;
                } catch (err) {
                  console.warn("[auth-status] portal enrichment write failed:", err?.message || err);
                }
              } else {
                // Non-null result but nothing writable (avatar already
                // present, display_name permanently absent): arm the 60s
                // cooldown too, or every status poll refetches verify
                // forever (contradicts the shared module's anti-churn
                // contract).
                ArmAvatarEnrichmentCooldown_(verified.email);
              }
            } else {
              // 60s wall-clock cooldown (CLAUDE.md rule 6); R9 accepts the
              // first-paint concurrent-poll duplicate fetch.
              ArmAvatarEnrichmentCooldown_(verified.email);
            }
          }
        }
        JsonResponse(res, 200, {
          logged_in: true,
          provider: "relay",
          mode: "portal",
          user_email: verified.email,
          ...(user_name !== null ? { user_name } : {}),
          ...(user_avatar_url !== null ? { user_avatar_url } : {}),
          federation_enabled: IsCanonFederationEnabled(),
        });
        return;
      }
    }
    JsonResponse(res, 200, {
      logged_in: false,
      provider: "relay",
      mode: "portal",
      federation_enabled: IsCanonFederationEnabled(),
    });
    return;
  }
  // 本地模式（SESSIONDAE_AUTH_MODE=local，默认）：身份与凭据都来自应用自有
  // 配置文件 ~/.sessiondae/.sedae-config.yaml（只读展示）。不读 relay/key 凭据库，
  // 也不下发任何密钥 — key_alias 只是 MaskKey_ 之后的脱敏值。远端匿名仍保持最小探测响应。
  if (ctx?.config?.auth_mode === "local") {
    const instance = BuildInstanceIdentity_({
      home_dir: RelayDeviceHome_(ctx),
      version: ctx?.config?.server_version ?? null,
    });
    const gate = req?.gate_auth;
    if (gate?.mode === "anonymous") {
      JsonResponse(res, 200, {
        auth_mode: "local",
        claimed: false,
        authed: false,
        instance,
      });
      return;
    }
    const snap = LocalConfigSnapshot_(ctx);
    const ok = snap?.ok === true && !!snap.base_url;
    const secret = ok ? (snap.token || snap.auth_token || snap.api_key || "") : "";
    JsonResponse(res, 200, {
      authed: true,
      logged_in: ok,
      provider: "local",
      mode: "local",
      auth_mode: "local",
      claimed: false,
      instance,
      local_base_url: ok ? snap.base_url : null,
      config_path: snap?.path || LocalConfigPath_(ctx) || null,
      config_ok: ok,
      config_error: ok ? null : (snap?.error || "LOCAL_CONFIG_MISSING"),
      config_source: ok ? (snap.source || "manual") : null,
      config_model: ok ? (snap.model || null) : null,
      import_sources: LocalImportSources_(ctx),
      key_alias: MaskKey_(secret),
      models_count: Array.isArray(snap?.models) ? snap.models.length : 0,
    });
    return;
  }
  // 实例身份（spec 2026-12-08-shared-node-identity-isolation §4.6，2026-12-10 修订）：
  // owner-scoped 节点的概念 —— 共享机器撞端口时「我连的是谁的实例」。
  // portal（多租户集中服务）在上面的分支提前返回，**永不下发**：portal 的身份是
  // 登录账号 + 当前节点（NodeBanner），服务器 OS 账户对用户无行动价值，且
  // /api/auth/status 是 pre-auth 公网可达的。披露面严格限定为
  // os_user / hostname / machine_id_prefix / version。
  const instance = BuildInstanceIdentity_({
    home_dir: RelayDeviceHome_(ctx),
    version: ctx?.config?.server_version ?? null,
  });
  // Login-gate verdict (spec §4.4 / §5 #9): an anonymous remote gets the
  // minimal claim probe ONLY — no relay/key/local identity, and no avatar
  // enrichment fetch. Short-circuit BEFORE any credential read.
  // instance 是例外：它正是「还没登录时最需要知道」的东西（撞端口时对面是谁）。
  const gate = req.gate_auth;
  if (gate?.mode === "anonymous") {
    // 本机且实例未被 SSO 账号认领 → 未登录也可以直接用业务 key 登录
    // （spec 2026-12-13-loopback-key-login-preauth §3.5）。
    const key_login_preauth = local_token_required
      && !ReadOwnerClaim_(RelayDeviceHome_(ctx)).claimed;
    JsonResponse(res, 200, {
      claimed: ReadOwnerClaim_(RelayDeviceHome_(ctx)).claimed,
      authed: false,
      instance,
      local_token_required,
      key_login_preauth,
    });
    return;
  }
  // Authed/loopback (and the direct-router test/dev path where gate_auth is
  // undefined) gets the full identity shape plus these two gate fields, so a
  // loopback browser on a key/local-only node never lands on the login page
  // (spec §4.7 / §5 #18 UX).
  const authed_shape = {
    authed: true,
    claimed: ReadOwnerClaim_(RelayDeviceHome_(ctx)).claimed,
    instance,
    ...(local_token_required ? { local_token_required: true } : {}),
  };
  ClearLegacyCanonLogin_(ctx);
  const store = new RelayDeviceCredentialStore(RelayDeviceHome_(ctx));
  if (store.HasFreshToken()) {
    const read = store.Read();
    if (read.ok) {
      const enriched = await EnrichAvatarFromRelay_(ctx, store, read);
      JsonResponse(res, 200, { ...RelayUserFromCredential_(enriched), ...authed_shape });
      return;
    }
  }
  // Key-only chain (spec §4.3): relay absent but a business-key credential
  // present -> logged in via the key chain. No canon user identity (the key
  // chain has none); the key body itself is never returned — only a bare
  // tail-4 alias.
  const key_read = new KeyCredentialStore(RelayDeviceHome_(ctx)).Read();
  if (key_read.ok) {
    JsonResponse(res, 200, {
      logged_in: true,
      provider: "relay",
      mode: "key",
      key_alias: key_read.key.slice(-4),
      federation_enabled: IsCanonFederationEnabled(),
      ...authed_shape,
    });
    return;
  }
  // Local provider chain (spec §4.3, priority: relay > key > local): no
  // relay, no key, but a local-provider marker present -> mode:"local" with
  // the marker's base_url snapshot. No user identity (the local chain has
  // none); the token itself lives in ~/.claude/settings.json and is NEVER
  // returned — only the base_url snapshot (URL is not a secret).
  const local_read = new LocalProviderCredentialStore(RelayDeviceHome_(ctx)).Read();
  if (local_read.ok) {
    JsonResponse(res, 200, {
      logged_in: true,
      provider: "relay",
      mode: "local",
      local_base_url: local_read.base_url,
      federation_enabled: IsCanonFederationEnabled(),
      ...authed_shape,
    });
    return;
  }
  JsonResponse(res, 200, {
    logged_in: false,
    provider: "relay",
    federation_enabled: IsCanonFederationEnabled(),
    ...authed_shape,
  });
}

/**
 * POST /api/auth/logout
 *
 * Clears BOTH credential stores (relay device + key-only) and any stale
 * legacy Canon local login. Does not touch settings.json — the residual key
 * projection stays usable as a CLI-side credential (spec §4.5).
 */
function HandleAuthLogout(ctx, req, res) {
  // Portal mode (browser node v2 §5): clear the portal_session cookie only.
  // Portal sessions live in the cookie, not in instance stores — clearing
  // relay-device.json / key-credential.json would wipe the portal identity
  // pool's relay credentials for nothing (and is the explicit §P8 invariant:
  // instance stores MUST survive portal logout). /api/auth/logout is NOT
  // whitelisted (PUBLIC_API_PATHS_), so an anonymous remote never reaches
  // here.
  if (ctx?.config?.portal === true) {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Set-Cookie": FormatPortalCookieClearHeader_({ cross_site: IsCrossSiteCookieMode_(ctx) }),
    });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  ClearLegacyCanonLogin_(ctx);
  const store = new RelayDeviceCredentialStore(RelayDeviceHome_(ctx));
  store.Clear();
  // Dual clear (spec §4.3): logout clears BOTH credential chains. settings.json
  // is deliberately untouched — the residual key projection stays usable as a
  // CLI-side credential (§4.5 logout semantics).
  new KeyCredentialStore(RelayDeviceHome_(ctx)).Clear();
  // Triple clear (spec §4.3): logout also clears the local provider marker.
  // settings.json stays untouched (the local chain's data source, §4.5).
  new LocalProviderCredentialStore(RelayDeviceHome_(ctx)).Clear();
  // Success also expires the gate cookie in place (spec §4.3 登出) so the
  // browser leaves the authed state immediately instead of waiting for the
  // next 401. /api/auth/logout is NOT whitelisted: only an authed or loopback
  // caller ever reaches this handler (spec §5 #17).
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Set-Cookie": FormatGateCookieClearHeader_({ cross_site: IsCrossSiteCookieMode_(ctx) }),
  });
  res.end(JSON.stringify({ logged_in: false }));
}

/**
 * POST /api/auth/device/start
 *
 * Start a relay device-login flow from the browser. Returns everything the
 * browser needs to drive the flow itself — including `device_code` (the
 * path param for relay-server's SSE wait endpoint) and `relay_server_url`
 * (the origin to construct the SSE URL). The browser subscribes directly:
 *   `${relay_server_url}/v1/auth/relay/device/wait/${device_code}?client_type=browser`
 *
 * CRITICAL: before returning to the browser, the node opens its OWN SSE
 * subscription to the same wait endpoint with `?client_type=headless`.
 * The node must be the FIRST subscriber so the complete event variant is
 * locked to headless (which carries `device_token` — needed to persist the
 * credential). The browser subscribes after and becomes a passive
 * subscriber: it receives the headless variant (with device_token, which
 * the browser ignores) and just calls /api/auth/status on completion, which
 * reads the credential the node's background subscription wrote to
 * ~/.sessionDae/relay-device.json.
 *
 * The node awaits the EventSource "open" event (fast, ms) before returning
 * to the browser — this guarantees the subscription is established. If the
 * subscription's `opened` promise rejects (defensive: shouldn't happen per
 * EventSource spec), the HTTP response is 502 so the browser doesn't
 * subscribe to a stale device_code.
 *
 * The session_id returned here is no longer used to drive a follow-up
 * /api/auth/device/poll call (that route is deleted as part of the SSE
 * cutover, spec 2026-07-25-relay-device-flow-sse-design). It is kept in
 * the response shape for backwards compatibility with older browser
 * bundles that may still reference it.
 */
// Route entry: reads an OPTIONAL JSON body. An absent / empty / unparseable
// body is treated as "no hints" rather than a 400 — the browser flow shipped
// for months without a body, and older bundles (plus curl probes) still send
// none. Only the `delivery` hint is consumed (review R2).
function HandleAuthDeviceStart(ctx, req, res) {
  const chunks = [];
  let size = 0;
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > DEVICE_START_MAX_BODY) { aborted = true; return; }
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  req.on("error", () => { aborted = true; });
  req.on("end", () => {
    let payload = null;
    if (!aborted) {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (raw.length > 0) {
        try { payload = JSON.parse(raw); } catch { payload = null; }
      }
    }
    void HandleAuthDeviceStartBody_(ctx, req, res, payload);
  });
}

const DEVICE_START_MAX_BODY = 4 * 1024;

async function HandleAuthDeviceStartBody_(ctx, req, res, payload) {
  let handle;
  try {
    const relay_server_url = RelayServerUrl_(ctx);
    // Review R2: the browser states how this flow will be completed. Only a
    // top-level authorise (iOS WebKit, spec §4.2) may be redirected back to the
    // app by relay's callback; the iframe flow must keep relay's postMessage
    // page. Anything other than the literal "top" is treated as iframe.
    const delivery = payload?.delivery === "top" ? "top" : undefined;
    // spec 2026-11-17 §4.2: forward the deployment's public origin so relay's
    // feishu callback can 302 straight back to this app (top-level delivery)
    // instead of rendering the in-iframe postMessage page — the iframe path
    // never completes on iOS WebKit (third-party cookie blocking), which is
    // the "scanned the QR, asked to scan again" production symptom. A node
    // without SESSIONDAE_PUBLIC_ORIGIN passes nothing → relay keeps the legacy
    // iframe behaviour byte-identical.
    //
    // Local-install fix (Safari/Firefox "授权完成后重开又要登录"): a local
    // node serves plain http on loopback and has no https public origin to
    // forward, so the top-level authorize flow had nowhere to land — the Tab
    // stayed on relay's "return to the terminal" page. When there is no
    // public origin AND this request itself came from a loopback http origin,
    // forward that origin (the browser's own Origin header): relay's callback
    // then 302s the tab back to `http://127.0.0.1:PORT/?login=ok` and the
    // page's resume leg claims the cookie automatically. Anything else keeps
    // the legacy no-client_origin behaviour (relay never receives a non-loopback
    // http origin — ResolveDeviceStartClientOrigin_ enforces both halves).
    const client_origin = ResolveDeviceStartClientOrigin_(
      ctx?.config?.public_origin,
      req?.headers?.origin,
    );
    const result = await StartRelayDeviceFlow({ server_url: relay_server_url, client_origin, delivery });
    // v3 (2026-11-01, spec §4.2 / §4 [S0]): relay /code now mints the local
    // login session and returns `client_secret` alongside `session_id` +
    // `device_code`. The node no longer generates client_secret itself — it
    // passes the relay-minted one straight into the device-flow-registry
    // double-factor (spec §4.4 — relay is the sole minter; the node never
    // fabricates secrets). Register BEFORE opening the SSE subscription so a
    // verdict landing the instant the subscription opens is never dropped for
    // a flow already in flight.
    RegisterDeviceFlow_(result.device_code, {
      client_secret: result.client_secret,
      ttl_ms: Math.max(60_000, (result.expires_in || 600) * 1000),
      // Portal mode (browser node v2 §5): the progressive 600-user rollout
      // can spike first-login concurrent device flows past the default 32;
      // portal registers under PORTAL_MAX_INFLIGHT_FLOWS_ (64). Non-portal
      // paths leave max_inflight undefined → default cap, zero change.
      ...(ctx?.config?.portal === true ? { max_inflight: PORTAL_MAX_INFLIGHT_FLOWS_ } : {}),
    });
    // Open the node-side SSE subscription BEFORE returning to the browser.
    // The terminal handler (writes credential on complete, logs on error)
    // runs in the background and MUST NOT crash the node. `on_result` parks
    // the funnel verdict on the registry record for /device/complete.
    handle = StartBackgroundDeviceSubscription({
      home_dir: RelayDeviceHome_(ctx),
      server_url: relay_server_url,
      device_code: result.device_code,
      ctx,
      source: SOURCE_BROWSER,
      // spec 2026-12-09 §4.4：只有「loopback + 已过本机门」的浏览器登录
      // 才能接管本机；远程浏览器永远 false（保持 owner 门 fail closed）。
      allow_takeover: DecideBrowserTakeover_(ctx, req),
      on_result: (verdict) => RecordDeviceFlowVerdict_(result.device_code, verdict),
    });
    // Wait for the EventSource "open" event to confirm the subscription is
    // established. Fast (ms). If it rejects (terminal fired before open —
    // shouldn't happen per EventSource spec, but defensively), surface a 502
    // so the browser doesn't subscribe to a stale device_code.
    await handle.opened;
    // v3 response shape: {session_id, device_code, client_secret,
    // relay_server_url, expires_in, provider}. NO verification_uri, NO
    // user_code — relay no longer returns canon's device-flow page entry,
    // and the node must never fabricate one (spec §4.4 — no compat shims).
    JsonResponse(res, 200, {
      session_id: result.session_id,
      device_code: result.device_code,
      client_secret: result.client_secret,
      relay_server_url,
      expires_in: result.expires_in,
      provider: "relay",
    });
  } catch (err) {
    // If the background subscription's opened promise rejected, close it to
    // avoid a dangling EventSource. No-op if the subscription already
    // settled (Finish_ is idempotent).
    try { handle?.close(); } catch {}
    JsonResponse(res, 502, { error: err?.message || "failed to start device login" });
  }
}

/**
 * POST /api/auth/feishu/code
 *
 * Channel A forward (spec §4 [A2]): the browser is running inside Feishu's
 * in-app browser, where the JSAPI `tt.requestAuthCode` yields a feishu
 * `code` directly (no iframe / no OAuth redirect). The browser POSTs
 * `{code, session_id}` here; the node forwards it to relay's shared
 * exchange endpoint `${RelayServerUrl_(ctx)}/v1/auth/feishu/exchange` with
 * `channel:"A"`. Relay looks up the login session by `session_id`, runs
 * H2-H6 (feishu code → user_access_token → user_info → canonSub →
 * self-signed JWT → device credential), marks the session complete, and
 * broadcasts the terminal over SSE on the device_code — the node-side
 * background subscription records the verdict, the browser then finishes
 * via /api/auth/device/complete with the two factors it already has.
 *
 * Pre-login route (the whole point is the user ISN'T logged in yet): on
 * PUBLIC_API_PATHS_ alongside /device/start so an anonymous browser can
 * reach it. Error mapping: 410 → session expired/unknown, other non-ok →
 * 502 exchange_failed, fetch throw → 502 relay_unreachable. Never leaks
 * relay internals.
 */
const FEISHU_CODE_MAX_BODY = 16 * 1024;

async function HandleFeishuCodeBody_(ctx, req, res, payload) {
  const { code, session_id } = payload ?? {};
  if (typeof code !== "string" || typeof session_id !== "string" || !code || !session_id) {
    return JsonResponse(res, 400, { error: "invalid_request" });
  }
  const relay_url = RelayServerUrl_(ctx);
  let resp;
  try {
    resp = await fetch(`${relay_url}/v1/auth/feishu/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, session_id, channel: "A" }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // Network failure / abort / DNS — relay is unreachable from this node.
    JsonResponse(res, 502, { error: "relay_unreachable" });
    return;
  }
  if (!resp.ok) {
    // 410 = session expired or unknown to relay. Other non-ok (5xx etc.)
    // collapses to 502 exchange_failed; relay's internal error message is
    // never forwarded (could leak internals).
    const status = resp.status === 410 ? 410 : 502;
    const error = resp.status === 410 ? "session_expired_or_unknown" : "exchange_failed";
    JsonResponse(res, status, { error });
    return;
  }
  JsonResponse(res, 200, { ok: true });
}

function HandleFeishuCode(ctx, req, res) {
  ReadJsonBodyDrain(req, res, FEISHU_CODE_MAX_BODY, (payload) => {
    void HandleFeishuCodeBody_(ctx, req, res, payload);
  });
}

/**
 * POST /api/auth/device/complete
 *
 * Cookie issuance point (spec §4.2b, §5 #13/#14). The browser presents BOTH
 * factors: the `device_code` it received (public — it also travels through
 * relay's SSE path) and the `client_secret` only /device/start returned. The
 * flow's terminal verdict comes from the node-side background subscription
 * (identity verify + owner gate + credential write). The cookie is signed
 * only when the verdict is a successful funnel result; every other path —
 * unknown/expired flow, factor mismatch, pending verdict, rejected verdict,
 * corrupt gate secret, malformed body — answers without Set-Cookie.
 *
 * Retrying after a lost response is safe: the record (and its verdict) lives
 * until its TTL, so the same factors mint a fresh cookie.
 */
const DEVICE_COMPLETE_MAX_BODY = 16 * 1024;

async function HandleDeviceCompleteBody_(ctx, req, res, payload) {
  const { device_code, client_secret } = payload ?? {};
  if (typeof device_code !== "string" || typeof client_secret !== "string" || !device_code || !client_secret) {
    return JsonResponse(res, 401, { error: "unauthorized" });
  }
  const record = GetDeviceFlow_(device_code);
  if (!record) return JsonResponse(res, 401, { error: "unauthorized" });
  if (!CheckDeviceFlowSecret_(record, client_secret)) return JsonResponse(res, 401, { error: "unauthorized" });
  // Funnel still running: the browser keeps polling (zero Set-Cookie).
  if (!record.verdict) return JsonResponse(res, 202, { status: "pending" });
  // Funnel rejections (email mismatch, standalone account binding, …) surface
  // the machine code. Verdicts that carry a message (standalone account_bound
  // reset path, spec 2026-10-25 §4.2) surface it verbatim so the browser can
  // tell the operator how to reset; message-less verdicts keep today's exact
  // { code } shape.
  if (!record.verdict.ok) {
    const rejection = { code: record.verdict.code };
    if (typeof record.verdict.message === "string" && record.verdict.message.length > 0) {
      rejection.message = record.verdict.message;
    }
    return JsonResponse(res, 403, rejection);
  }
  // Portal mode (browser node v2 §5): per-user login. The verdict carries
  // the verified identity + device_token + account_id. Mint the portal_session
  // cookie and upsert the identity pool; NEVER touch the instance credential
  // stores (owner.json / relay-device.json / key-credential.json / gate-secret)
  // — portal mode bypasses the owner-gate path entirely. The same factors
  // (device_code + client_secret) gate this branch as the non-portal path.
  if (ctx?.config?.portal === true) {
    return HandlePortalDeviceComplete_(ctx, req, res, record.verdict);
  }
  // ReadOrCreateGateSecret_ THROWS on a corrupt/unreadable secret and never
  // regenerates it; a regenerated secret would silently invalidate every live
  // session. Fail closed — 500, zero Set-Cookie.
  let cookie;
  try {
    const secret = ReadOrCreateGateSecret_(RelayDeviceHome_(ctx));
    cookie = FormatGateCookieHeader_({ email: record.verdict.email, secret, now_ms: Date.now(), cross_site: IsCrossSiteCookieMode_(ctx) });
  } catch (err) {
    console.error("[auth-device-complete] gate cookie signing failed:", err?.message || err);
    return JsonResponse(res, 500, { error: "internal" });
  }
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Set-Cookie": cookie,
  });
  res.end(JSON.stringify({ ok: true, email: record.verdict.email }));
}

// Portal /device/complete branch (browser node v2 §5). Per-user login: mint the
// portal_session cookie, upsert the identity pool. NEVER touch instance
// credential stores. Self-contained error handling — the caller (HandleAuth
// DeviceComplete) fire-and-forgets this Promise via `void ... .catch(...)`.
async function HandlePortalDeviceComplete_(ctx, req, res, verdict) {
  try {
    // Per-user binding gate (§P3 / §P4): an existing portal_session under a
    // DIFFERENT email rejects the new login — the browser is already bound to
    // that account. A SAME-email cookie falls through to the pool path below:
    // the cookie is past-proof of identity (it verifies the operator logged
    // in here before), but the pool is the authority for the LIVE identity —
    // it may be empty after a server restart, or stale after a relay
    // device-token rotation. Falling through upserts the fresh token +
    // last_login_ms (or re-registers if empty), so the browser self-heals
    // instead of permanently 403'ing on /api/node-list with
    // identity_not_found. The cookie is verified under the portal master
    // key; a missing/malformed master key degrades to "no existing cookie"
    // (no 403, falls through to the first-login pool path).
    if (Buffer.isBuffer(ctx?.portal_master_key) && ctx.portal_master_key.length === 32) {
      const secret = PortalCookieSecretRingForCtx_(ctx);
      const cookies = ParseCookieHeader_(req?.headers?.cookie);
      const raw_value = cookies[PORTAL_COOKIE_NAME];
      if (typeof raw_value === "string" && raw_value.length > 0) {
        const existing = VerifyPortalCookieValue_({ value: raw_value, secret });
        if (existing.ok) {
          if (existing.email !== verdict.email) {
            return JsonResponse(res, 403, {
              error: "account_bound",
              message: `此浏览器已绑定账号 ${existing.email};请先登出再切换账号`,
            });
          }
          // Same email (§P4): fall through to the pool path — the pool is
          // the live authority, the cookie only proves past login. Refresh
          // token + last_login_ms (or re-register if the pool was wiped).
        }
      }
    }

    const pool = ctx?.portal_identity_pool;
    if (!pool || typeof pool.GetIdentity !== "function" || typeof pool.UpsertIdentity !== "function") {
      console.error("[auth-device-complete] portal identity pool missing on ctx");
      return JsonResponse(res, 500, { error: "internal" });
    }

    const existing_identity = pool.GetIdentity(verdict.email);
    let plain;
    if (existing_identity) {
      // Re-login same account (§P2): refresh the token + bump last_login_ms;
      // keep the existing machine_id + keypair — zero friction, no re-register.
      // display_name/avatar_url follow the fresh verdict too (spec 2026-11-03
      // §5.2 / R10): a stale carry-over would pin the gear avatar to an old
      // photo/name forever.
      plain = {
        ...existing_identity,
        relay_device_token: verdict.device_token,
        last_login_ms: Date.now(),
        display_name: verdict.display_name ?? null,
        avatar_url: verdict.avatar_url ?? null,
      };
      // §P4 self-heal: re-login used to skip ALL relay-side registration, so a
      // viewer machine row retired by relay machine retention stayed gone and
      // the viewer could never unseal again (portal renders zero sessions —
      // "brand-new account"). Repair row + publicKey + account-level key.
      // Fire-and-forget: the repair must never add login latency (a slow /
      // blackholed relay would otherwise stall the cookie mint behind up to
      // four sequential timeouts). The identity-mode consumer's RMC Start runs
      // the same repair on the next webai open, so nothing is lost.
      void EnsurePortalIdentityRegistration_({
        identity: plain,
        server_url: RelayServerUrl_(ctx),
        fetch_impl: fetch,
      }).then((ensured) => {
        if (ensured.row === "failed" || ensured.public_key === "failed") {
          console.warn("[auth-device-complete] portal identity registration ensure partial:", JSON.stringify(ensured));
        }
      }).catch((err) => {
        console.warn("[auth-device-complete] portal identity registration ensure failed:", err?.message || err);
      });
    } else {
      // First login for this account (§P1): register a fresh portal viewer
      // identity under the user's bearer token. ctx.portal_deps.create_identity
      // is the test seam; production falls back to CreatePortalIdentity_.
      const create_identity_fn = ctx?.portal_deps?.create_identity ?? CreatePortalIdentity_;
      try {
        plain = await create_identity_fn({
          email: verdict.email,
          account_id: verdict.account_id,
          token: verdict.device_token,
          server_url: RelayServerUrl_(ctx),
          fetch_impl: fetch,
        });
        // Carry the verdict's display fields onto the nine-field identity
        // (spec 2026-11-03 §5.2 / §8.2-1). CreatePortalIdentity_ stays
        // untouched — this is a pure additive merge on the plain blob.
        plain = {
          ...plain,
          display_name: verdict.display_name ?? null,
          avatar_url: verdict.avatar_url ?? null,
        };
      } catch (err) {
        console.warn("[auth-device-complete] portal identity registration failed:", err?.message || err);
        return JsonResponse(res, 502, { error: "portal_registration_failed" });
      }
    }
    pool.UpsertIdentity(plain);

    // Login-time warm-up (spec 2026-11-11-portal-login-dek-warm §4.3): refresh
    // the consumer roster in the BACKGROUND so every machine's DEK is
    // resolved/healed and the top-3 folds are prewarmed even when the user
    // never opens the UI. Fire-and-forget — a slow or hanging warm must never
    // delay or fail the login response. Both first-login and re-login converge
    // here after UpsertIdentity.
    try {
      const warm_fn = ctx?.portal_deps?.warm_identity ?? WarmPortalIdentity_;
      void Promise.resolve(warm_fn({ ctx, email: verdict.email })).catch((err) => {
        console.warn("[auth-device-complete] portal warm failed:", err?.message || err);
      });
    } catch (err) {
      console.warn("[auth-device-complete] portal warm threw:", err?.message || err);
    }

    // Mint the portal_session cookie. Fail closed if the master key is
    // missing/malformed — never mint an unsigned credential.
    if (!Buffer.isBuffer(ctx?.portal_master_key) || ctx.portal_master_key.length !== 32) {
      console.error("[auth-device-complete] portal_master_key missing/malformed at cookie mint");
      return JsonResponse(res, 500, { error: "internal" });
    }
    const secret = PortalCookieSecretRingForCtx_(ctx);
    const cookie = FormatPortalCookieHeader_({
      email: verdict.email, secret: secret.current, key_id: IssuingKeyId_(secret),
      now_ms: Date.now(), cross_site: IsCrossSiteCookieMode_(ctx),
    });
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Set-Cookie": cookie,
    });
    res.end(JSON.stringify({ ok: true, email: verdict.email, portal: true }));
  } catch (err) {
    // Defensive: portal /device/complete must never throw out (would leave the
    // client hanging and the identity pool in an undefined state). Surface the
    // failure as a 500, never leak identity/token in the response.
    console.error("[auth-device-complete] portal complete handler error:", err?.message || err);
    if (!res.headersSent) JsonResponse(res, 500, { error: "internal" });
    else { try { res.end(); } catch {} }
  }
}

function HandleAuthDeviceComplete(ctx, req, res) {
  // A malformed body is rejected by the helper itself (400, zero Set-Cookie).
  ReadJsonBodyDrain(req, res, DEVICE_COMPLETE_MAX_BODY, (payload) => {
    // HandleDeviceCompleteBody_ is async (portal path awaits create_identity);
    // sync throws are converted to rejections, so the try/catch below is
    // preserved for legacy sync throws AND the .catch swallows async rejects.
    try {
      void HandleDeviceCompleteBody_(ctx, req, res, payload).catch((err) => {
        console.error("[auth-device-complete] unexpected handler error:", err?.message || err);
        if (!res.headersSent) JsonResponse(res, 500, { error: "internal" });
        else { try { res.end(); } catch {} }
      });
    } catch (err) {
      // Defensive: the handler is sync-fail-closed already, but a router
      // callback must never throw out (that would leave the client hanging).
      console.error("[auth-device-complete] unexpected handler error:", err?.message || err);
      if (!res.headersSent) JsonResponse(res, 500, { error: "internal" });
      else { try { res.end(); } catch {} }
    }
  });
}

/**
 * POST /api/auth/key/verify
 *
 * Key-only login (spec §4.3). Body `{ key }`; the loose precheck only stops
 * obvious garbage (non-string / <8 / >512 chars) — the real verdict is the
 * litellm gateway's response. Only precheck-passing attempts count against
 * the per-IP minute window (D7). On success: write the key credential store,
 * clear the relay device credential store (later login wins), project the
 * three ANTHROPIC_* keys into ~/.claude/settings.json (degrades, never fails
 * the login), and return the full model list on the verify response (G2 —
 * no second fetch). Failure paths persist nothing.
 */
const KEY_VERIFY_MAX_BODY = 64 * 1024;

function IsPlausibleKey_(key) {
  return typeof key === "string" && key.length >= 8 && key.length <= 512;
}

async function HandleKeyVerifyBody_(ctx, req, res, payload) {
  // Pre-auth (spec 2026-12-13-loopback-key-login-preauth §3.4): the request
  // arrived WITHOUT a session, through the gate's loopback-only opening. The
  // key now has to prove more than validity — it has to prove ownership.
  const preauth = req?.gate_auth?.mode === "anonymous";
  if (preauth) {
    // Loopback only (the gate already enforces this; re-checked so the rule
    // lives with the code that acts on it) and JSON only: a cross-site HTML
    // form can post text/plain, never application/json without a preflight.
    if (!IsLoopbackAddr(req?.socket?.remoteAddress)) {
      JsonResponse(res, 401, { ok: false, code: KEY_LOGIN_LOCAL_ONLY });
      return;
    }
    const content_type = String(req?.headers?.["content-type"] ?? "");
    if (!/^application\/json\b/i.test(content_type.trim())) {
      JsonResponse(res, 415, { ok: false, code: KEY_LOGIN_JSON_REQUIRED });
      return;
    }
  }
  const key = payload?.key;
  if (!IsPlausibleKey_(key)) {
    JsonResponse(res, 400, { ok: false, error: "invalid key" });
    return;
  }
  const ip = req.socket?.remoteAddress || "unknown";
  if (!CheckKeyVerifyRate_(ip)) {
    JsonResponse(res, 429, { ok: false, code: RATE_LIMITED });
    return;
  }
  const result = await VerifyBusinessKey({ key });
  if (!result.ok) {
    if (result.code === KEY_INVALID) JsonResponse(res, 401, { ok: false, code: KEY_INVALID });
    else JsonResponse(res, 502, { ok: false, code: GATEWAY_UNREACHABLE });
    return; // nothing gets persisted
  }
  const home = RelayDeviceHome_(ctx);
  const fingerprint = KeyFingerprint_(key);
  if (preauth) {
    const action = DecideKeyOwnerAction_({
      sso_claim: ReadOwnerClaim_(home),
      key_owner_claim: ReadKeyOwnerClaim_(home),
      stored_key_fingerprint: StoredKeyFingerprint_(home),
      fingerprint,
    });
    if (action === "deny") {
      // Valid key, someone else's instance. Nothing is persisted.
      JsonResponse(res, 401, { ok: false, code: KEY_LOGIN_LOCAL_ONLY });
      return;
    }
    // Claim BEFORE the credential: in a race between two different keys on
    // a fresh instance the loser fails here and never writes a credential.
    // If the credential write below then fails, the claim already names this
    // key — retrying with the same key is let through and completes the login.
    try {
      ClaimKeyOwner_(home, fingerprint);
    } catch (err) {
      // Lost the race for a fresh instance to a different key.
      JsonResponse(res, 401, { ok: false, code: KEY_LOGIN_LOCAL_ONLY });
      return;
    }
  } else if (!ReadOwnerClaim_(home).claimed) {
    // Authenticated re-key: the claim follows the owner's new key, or that
    // key could not log in token-free after the next logout.
    try {
      AdoptKeyOwner_(home, fingerprint);
    } catch (err) {
      JsonResponse(res, 500, { ok: false, error: err?.message || "key owner claim write failed" });
      return;
    }
  }
  const credential = { key, base_url: result.base_url, verified_at: Date.now() };
  try {
    new KeyCredentialStore(home).Write(credential); // this side's source of truth
  } catch (err) {
    JsonResponse(res, 500, { ok: false, error: err?.message || "key store write failed" });
    return;
  }
  new RelayDeviceCredentialStore(home).Clear(); // clear the other side — later login wins; Clear never throws
  new LocalProviderCredentialStore(home).Clear(); // §4.4 three-way mutex: key verify wins -> clear local marker too
  const projection = await ApplyKeySettingsProjection_(home, credential); // NEVER throws
  if (!projection.ok) console.warn(`[auth-key] settings projection degraded: ${projection.error}`);
  // A login that arrived without a session leaves the browser WITH one: the
  // same per-instance cookie the `?local_token=` exchange mints, so the page
  // that just logged in is not bounced back to the token prompt.
  if (preauth && typeof ctx?.local_token === "string" && ctx.local_token.length > 0) {
    res.setHeader("Set-Cookie", FormatLocalCookieHeader_({ token: ctx.local_token }));
  }
  JsonResponse(res, 200, { ok: true, mode: "key", models: result.models });
}

/** Unauthenticated key login codes (spec 2026-12-13-loopback-key-login-preauth §3.4). */
const KEY_LOGIN_LOCAL_ONLY = "LOCAL_TOKEN_REQUIRED";
const KEY_LOGIN_JSON_REQUIRED = "JSON_REQUIRED";

/** Fingerprint of the stored key credential, or null when none is stored. */
function StoredKeyFingerprint_(home) {
  const stored = new KeyCredentialStore(home).Read();
  return stored.ok ? KeyFingerprint_(stored.key) : null;
}

function HandleAuthKeyVerify(ctx, req, res) {
  ReadJsonBodyDrain(req, res, KEY_VERIFY_MAX_BODY, (payload) => {
    void HandleKeyVerifyBody_(ctx, req, res, payload); // fire-and-forget house pattern (api.mjs:353-355)
  });
}

/**
 * POST /api/auth/local/login
 *
 * Local provider login (spec §4.3). ZERO-BODY route — does not read the
 * request body (no ReadJsonBodyDrain); the data source is
 * ~/.claude/settings.json (env.ANTHROPIC_BASE_URL + env.ANTHROPIC_AUTH_TOKEN
 * || env.ANTHROPIC_API_KEY), read fresh by ApplyLocalProviderLogin. On
 * success: write the local marker store, clear BOTH opposite-side stores
 * (relay + key — three-way later-login-wins), ReloadSettingsEnv (sync
 * process.env only — local chain NEVER writes settings.json, §4.5 root
 * asymmetry), return 200 with the full model list (G2 one-step). Failure
 * paths persist nothing (effectiveness unknown ≠ verified).
 */
/** 应用一份本地配置快照：投影 env → 拉模型 → 更新 provider → 落盘缓存 → 广播。仅本地模式使用。 */
async function ActivateLocalConfigSnapshot_(ctx, snap) {
  const home = RelayDeviceHome_(ctx);
  try {
    if (ctx?.local_config && typeof ctx.local_config.ApplyEnv === "function") ctx.local_config.ApplyEnv();
    else ApplyLocalConfigToEnv(snap, process.env, new Set());
  } catch { /* env projection is best-effort here */ }

  let models = [];
  let models_source = "local-config";
  let token_invalid = false;
  try {
    const fetched = await FetchModelsForLocalProvider({ home_dir: home, file_path: snap.path });
    if (Array.isArray(fetched) && fetched.length > 0) {
      models = fetched;
      models_source = "local";
    }
  } catch (err) {
    const status = err?.status;
    if (status === 401 || status === 403) token_invalid = true;
  }
  if (models.length === 0) models = Array.isArray(snap.models) ? snap.models : [];

  // 刷新 provider 列表并广播（无 wss 的测试路径静默跳过）
  try {
    const provider = ctx?.providers?.[0];
    if (provider) {
      provider.base_url = snap.base_url;
      provider.auth_token = snap.token || "";
      provider.models = models;
      provider.models_ts = Date.now();
    }
    SaveModelsCache(ctx);
    Broadcast(ctx, MakeProviderListPayload(ctx));
    Broadcast(ctx, {
      type: MSG.LOCAL_CONFIG_CHANGED,
      ok: true,
      base_url: snap.base_url,
      key_alias: MaskKey_(snap.token),
      source: snap.source,
      models_source,
      config_error: null,
      changed_at: Date.now(),
    });
  } catch { /* broadcast is best-effort (no wss in unit tests) */ }

  return { models, models_source, token_invalid };
}

/** 本地模式登录/保存/导入统一的成功响应。 */
function LocalConfigSuccessResponse_(snap, applied, extra = {}) {
  return {
    ok: true,
    mode: "local",
    source: snap.source || "manual",
    base_url: snap.base_url,
    key_alias: MaskKey_(snap.token),
    models: applied.models,
    models_source: applied.models_source,
    ...(applied.token_invalid ? { token_invalid: true } : {}),
    config_path: snap.path,
    ...extra,
  };
}

async function HandleAuthLocalLogin(ctx, req, res) {
  const home = RelayDeviceHome_(ctx);
  // -------------------------------------------------------------------------
  // 本地模式（默认）：POST /api/auth/local/login 的语义
  //   - 重新读取/校验应用自有 .sedae-config.yaml，刷新快照并投影到 process.env；
  //   - 尝试 GET {base_url}/v1/models：成功 → models_source "local"；
  //     401/403 → 带 token_invalid 提示但仍返回回退模型列表（ok:true）；
  //     网络/其它错误 → 回退为配置字段合成的模型（models_source "local-config"）；
  //   - 刷新 provider 模型并广播 provider-list 与 local-config-changed；
  //   - 不写 marker，也绝不读取/写入 ~/.claude/settings.json。
  // -------------------------------------------------------------------------
  if (ctx?.config?.auth_mode === "local") {
    const service = ctx?.local_config;
    try { service?.Refresh?.(); } catch { /* fall through to fresh read */ }
    const snap = LocalConfigSnapshot_(ctx);
    if (snap?.ok !== true || !snap.base_url) {
      const code = snap?.error || "LOCAL_CONFIG_MISSING";
      JsonResponse(res, 400, {
        ok: false,
        mode: "local",
        code,
        config_path: snap?.path || LocalConfigPath_(ctx) || null,
        message: LocalConfigErrorMessage_(code, snap?.path || LocalConfigPath_(ctx)),
      });
      return;
    }
    const applied = await ActivateLocalConfigSnapshot_(ctx, snap);
    JsonResponse(res, 200, LocalConfigSuccessResponse_(snap, applied));
    return;
  }
  // -------------------------------------------------------------------------
  // relay 模式：验证成功才写 marker。
  // -------------------------------------------------------------------------
  const result = await ApplyLocalProviderLogin({ home_dir: home });
  if (!result.ok) {
    if (result.code === LOCAL_CONFIG_MISSING
        || result.code === "LOCAL_CONFIG_INVALID"
        || result.code === "LOCAL_CONFIG_MISSING_BASE_URL") {
      JsonResponse(res, 400, {
        ok: false,
        code: result.code,
        message: "请先在 ~/.claude/settings.json 配置 ANTHROPIC_BASE_URL",
      });
    } else if (result.code === LOCAL_TOKEN_INVALID) {
      JsonResponse(res, 401, { ok: false, code: result.code });
    } else {
      JsonResponse(res, 502, { ok: false, code: result.code });
    }
    return;
  }
  // local-provider-login review t-4 YELLOW: mirror the key chain's 500 fallback
  // (auth-api.mjs :388-392). AtomicWriteJson_ rethrows on disk error — without
  // this try/catch the rejection escapes unhandled (router calls the handler
  // fire-and-forget, doesn't await its promise), the HTTP response is never
  // written, and the client hangs. Invariant mirrored verbatim: failure path
  // persists nothing AND never clears opposite-side stores (the marker was
  // not written, so later-login-wins never fired, peers MUST stay intact).
  // Position: AFTER Write, BEFORE Clear relay / Clear key — failed write must
  // short-circuit before any peer clear. ReloadSettingsEnv never throws
  // (config.mjs internal all-try/catch), no need to wrap it.
  try {
    new LocalProviderCredentialStore(home).Write({
      base_url: result.base_url,
      applied_at: Date.now(),
    });
  } catch (err) {
    JsonResponse(res, 500, { ok: false, error: err?.message || "local store write failed" });
    return;
  }
  new RelayDeviceCredentialStore(home).Clear(); // §4.4 three-way mutex: local wins -> clear both peers; Clear never throws
  new KeyCredentialStore(home).Clear();
  // ReloadSettingsEnv — NOT ApplyKeySettingsProjection_ (spec §4.5: local
  // chain NEVER writes settings.json; only syncs process.env so newly spawned
  // PTYs inherit the local config values).
  const settings_path = join(home, ".claude", "settings.json");
  ReloadSettingsEnv(settings_path);
  JsonResponse(res, 200, {
    ok: true,
    mode: "local",
    base_url: result.base_url,
    models: result.models,
  });
}

// ---------- POST /api/config/save · POST /api/config/import（本地模式自有配置） ----------
//
// 首次配置页面的三个入口：
//   - POST /api/config/import {source:"claude"|"codex"} — 读取 ~/.claude/settings.json 或
//     ~/.codex/config.toml(+auth.json) 一次，转成自有配置并写入 .sedae-config.yaml；
//   - POST /api/config/save {base_url, api_key, model?} — 手动填写 URL 与 API Key 写入 .sedae-config.yaml；
//   - 两者写完后都走与 /api/auth/local/login 相同的激活/广播流程，返回脱敏 key_alias。
// 只写自有 .sedae-config.yaml，绝不修改 ~/.claude/settings.json / ~/.codex 下的文件。
const LOCAL_CONFIG_BODY_MAX = 16 * 1024;

const LOCAL_CONFIG_BODY_OPTS = {
  reject: (res, reason) => JsonResponse(res, reason === "too_large" ? 413 : 400, {
    ok: false,
    code: reason === "too_large" ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON",
    message: reason === "too_large" ? "请求内容过大" : "请求不是合法 JSON",
  }),
};

function LocalConfigRequestError_(res, status, code, message, extra = {}) {
  JsonResponse(res, status, { ok: false, mode: "local", code, message, ...extra });
}

function RefreshLocalConfigService_(ctx) {
  try { ctx?.local_config?.Refresh?.(); } catch { /* best-effort */ }
}

async function FinishLocalConfigWrite_(ctx, res, written, extra = {}) {
  if (!written?.ok) {
    const code = written?.code || "LOCAL_CONFIG_WRITE_FAILED";
    const path = written?.path || LocalConfigPath_(ctx);
    LocalConfigRequestError_(res, 400, code, LocalConfigErrorMessage_(code, path), {
      config_path: path,
      ...(written?.message ? { detail: written.message } : {}),
    });
    return;
  }
  RefreshLocalConfigService_(ctx);
  const snap = written.snapshot;
  const applied = await ActivateLocalConfigSnapshot_(ctx, snap);
  JsonResponse(res, 200, LocalConfigSuccessResponse_(snap, applied, extra));
}

function HandleConfigSave(ctx, req, res) {
  ReadJsonBodyDrain(req, res, LOCAL_CONFIG_BODY_MAX, (payload) => {
    void (async () => {
      try {
        if (ctx?.config?.auth_mode !== "local") {
          LocalConfigRequestError_(res, 400, "NOT_LOCAL_MODE", "当前为 relay 模式，配置由 relay 下发");
          return;
        }
        const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
        const base_url = typeof body.base_url === "string" ? body.base_url.trim() : "";
        let api_key = typeof body.api_key === "string" ? body.api_key.trim() : "";
        const model = typeof body.model === "string" ? body.model.trim() : "";
        const config_path = LocalConfigPath_(ctx);
        if (!base_url) {
          LocalConfigRequestError_(res, 400, "LOCAL_CONFIG_MISSING_BASE_URL", "请填写网关地址（base_url）", { config_path });
          return;
        }
        // 编辑已有配置时允许留空密钥表示沿用原值；首次配置必须填写。
        if (!api_key && body.keep_existing_key === true) {
          const existing = ReadLocalConfig(config_path);
          if (existing.ok) api_key = existing.api_key || "";
        }
        if (!api_key) {
          LocalConfigRequestError_(res, 400, "LOCAL_CONFIG_MISSING_API_KEY", "请填写 API Key", { config_path });
          return;
        }
        const models = Array.isArray(body.models)
          ? body.models.filter((m) => typeof m === "string" && m.trim().length > 0)
          : undefined;
        const written = WriteLocalConfig(config_path, {
          source: "manual",
          base_url,
          api_key,
          model,
          ...(models && models.length > 0 ? { models } : {}),
        });
        await FinishLocalConfigWrite_(ctx, res, written, { source_path: config_path });
      } catch (err) {
        LocalConfigRequestError_(res, 500, "LOCAL_CONFIG_SAVE_FAILED", err?.message || "保存配置失败");
      }
    })();
  }, LOCAL_CONFIG_BODY_OPTS);
}

function HandleConfigImport(ctx, req, res) {
  ReadJsonBodyDrain(req, res, LOCAL_CONFIG_BODY_MAX, (payload) => {
    void (async () => {
      try {
        if (ctx?.config?.auth_mode !== "local") {
          LocalConfigRequestError_(res, 400, "NOT_LOCAL_MODE", "当前为 relay 模式，配置由 relay 下发");
          return;
        }
        const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
        const source = typeof body.source === "string" ? body.source.trim().toLowerCase() : "";
        if (source !== "claude" && source !== "codex") {
          LocalConfigRequestError_(res, 400, "IMPORT_UNKNOWN_SOURCE", "未知的配置来源，仅支持 claude 或 codex");
          return;
        }
        const imported = ImportLocalConfigFrom(source, {
          home_dir: RelayDeviceHome_(ctx),
          claude_settings_path: ctx?.config?.local_claude_settings_path,
          codex_home: ctx?.config?.codex_home,
          env: process.env,
        });
        if (!imported?.ok) {
          JsonResponse(res, 400, {
            ok: false,
            mode: "local",
            code: imported?.code || "IMPORT_FAILED",
            source,
            source_path: imported?.source_path || null,
            message: imported?.message || "读取配置失败",
          });
          return;
        }
        const config_path = LocalConfigPath_(ctx);
        const written = WriteLocalConfig(config_path, imported.config);
        await FinishLocalConfigWrite_(ctx, res, written, {
          source_path: imported.source_path,
          imported_source: source,
        });
      } catch (err) {
        LocalConfigRequestError_(res, 500, "LOCAL_CONFIG_IMPORT_FAILED", err?.message || "导入配置失败");
      }
    })();
  }, LOCAL_CONFIG_BODY_OPTS);
}

// ---------- POST /api/relay/login-nudge (spec 2026-11-24 §4.2) ----------
//
// The node-side half of the login→webai instant-visibility chain.
// `sessionDae login` runs in a SEPARATE process: when it writes the relay
// credential the running server has no idea, so relay-machine-client waits out
// its no-token backoff (3/5/10/30s) and node-view-consumer never retries at all.
// This loopback-only route lets the CLI poke it. Authorization is the standard
// loopback bypass inside DecideGate_ — no extra token (same trust level as
// /api/auth/local/login). The X-SessionDae-Nudge header is a CSRF/browser-form
// guard, not auth.
// The payload is ignored by design (the CLI sends "{}"), so the body is
// RESUMED, not parsed. ReadJsonBodyDrain is NOT a drain — it JSON-parses on
// 'end' and writes its own 400/413, which raced this handler's 200: the caller
// saw an error status while the retries had already fired, and on a fast path
// the late write threw ERR_HTTP_HEADERS_SENT into the uncaughtException
// handler (review rg-2). `req.on("error")` keeps a mid-upload client abort
// from surfacing as an unhandled 'error' event.
function DrainBodyForNudge_(req) {
  try {
    req.on("error", () => {});
    req.resume();
  } catch {}
}

async function HandleLoginNudge(ctx, req, res) {
  if (req?.headers?.["x-sessiondae-nudge"] !== "1") {
    return JsonResponse(res, 400, { error: "missing_nudge_header" });
  }
  DrainBodyForNudge_(req);
  const retried = {
    machine_client: false,
    node_view_consumer: false,
    identity_changed: false,
    relay_subsystem_started: false,
  };

  // spec 2026-12-09 §4.5 (B7)：接管把盘上的凭证与机器身份换成了另一个账号，
  // 但运行中的连接不会自己察觉 —— RetryNow 遇健康 socket 直接返回、遇旧账号的
  // auth 退避直接返回；EnsureStarted 遇已有 socket 直接返回。指纹变了就强制
  // 重连，没变则保持今天的轻量路径（同账号重登不 churn 活连接）。
  let identity_changed = false;
  try {
    const fingerprint = RelayIdentityFingerprint_(ctx?.config?.effective_home);
    identity_changed = typeof ctx?.relay_identity_fingerprint_ === "string"
      && ctx.relay_identity_fingerprint_ !== fingerprint;
    if (identity_changed) ctx.relay_identity_fingerprint_ = fingerprint;
  } catch (e) {
    console.warn("[login-nudge] identity fingerprint failed:", e?.message || e);
  }
  retried.identity_changed = identity_changed;

  try {
    if (identity_changed && typeof ctx?.machine_client?.Restart === "function") {
      retried.machine_client = (await ctx.machine_client.Restart()) !== false;
    } else if (typeof ctx?.machine_client?.RetryNow === "function") {
      retried.machine_client = (await ctx.machine_client.RetryNow()) !== false;
    }
  } catch (e) {
    console.warn("[login-nudge] machine_client retry failed:", e?.message || e);
  }
  try {
    if (identity_changed && typeof ctx?.node_view_consumer?.Stop === "function") {
      // Stop() 置空 socket_，否则 EnsureStarted 会把旧账号的死连接当成活连接。
      ctx.node_view_consumer.Stop();
    }
    if (typeof ctx?.node_view_consumer?.EnsureStarted === "function") {
      retried.node_view_consumer = (await ctx.node_view_consumer.EnsureStarted()) === true;
    }
  } catch (e) {
    console.warn("[login-nudge] consumer ensure failed:", e?.message || e);
  }
  // B4：boot 期凭证绑定被拒 → machine_client 从未创建。接管把凭证与 machine-id
  // 写成自洽之后，这里补启动一次（幂等），不必重启（重启会踢掉所有 PTY）。
  if (!ctx?.machine_client && typeof ctx?.start_relay_subsystem_ === "function") {
    try {
      retried.relay_subsystem_started = (await ctx.start_relay_subsystem_()) === true;
    } catch (e) {
      console.warn("[login-nudge] relay subsystem start failed:", e?.message || e);
    }
  }
  return JsonResponse(res, 200, { ok: true, retried });
}

/**
 * Portal (webai) is a multi-tenant viewer, not a node. It registers only the
 * routes its login flow needs; the node-level routes below write this
 * process's own credential stores and must stay unregistered there.
 */
export const PORTAL_AUTH_API_PATHS_ = Object.freeze(new Set([
  "/api/auth/status",
  "/api/auth/logout",
  "/api/auth/device/start",
  "/api/auth/device/complete",
  "/api/auth/feishu/code",
]));

export const NODE_ONLY_AUTH_API_PATHS_ = Object.freeze(new Set([
  "/api/auth/key/verify",
  "/api/auth/local/login",
  "/api/config/save",
  "/api/config/import",
  "/api/relay/login-nudge",
]));

export function RegisterAuthApiRoutes(router, ctx) {
  const node_form = ctx?.config?.portal !== true;
  router.get("/api/auth/status", (req, res) => HandleAuthStatus(ctx, req, res));
  router.post("/api/auth/logout", (req, res) => HandleAuthLogout(ctx, req, res));
  router.post("/api/auth/device/start", (req, res) => HandleAuthDeviceStart(ctx, req, res));
  router.post("/api/auth/device/complete", (req, res) => HandleAuthDeviceComplete(ctx, req, res));
  // Channel A feishu forward (spec §4 [A2]): pre-login route on
  // PUBLIC_API_PATHS_ alongside /device/start — the whole point is the user
  // isn't logged in yet, so the gate must not 401 this path.
  router.post("/api/auth/feishu/code", (req, res) => HandleFeishuCode(ctx, req, res));
  if (!node_form) return;
  router.post("/api/auth/key/verify", (req, res) => HandleAuthKeyVerify(ctx, req, res));
  // ZERO-BODY route: no ReadJsonBodyDrain — handler does not read the request
  // body (decision recorded, spec §4.3). The data source is
  // ~/.claude/settings.json, not the request payload.
  router.post("/api/auth/local/login", (req, res) => HandleAuthLocalLogin(ctx, req, res));
  // 自有 .sedae-config.yaml 的页面写入入口（手动填写 / 从 Claude、Codex 配置导入一次）。
  router.post("/api/config/save", (req, res) => HandleConfigSave(ctx, req, res));
  router.post("/api/config/import", (req, res) => HandleConfigImport(ctx, req, res));
  // Spec 2026-11-24 §4.2: loopback login nudge (sessionDae login → immediate
  // relay re-registration). Loopback-only via DecideGate_; the header is a
  // CSRF guard.
  router.post("/api/relay/login-nudge", (req, res) => {
    HandleLoginNudge(ctx, req, res).catch((e) => {
      console.warn("[login-nudge] handler error:", e?.message || e);
      try { JsonResponse(res, 500, { error: "internal" }); } catch {}
    });
  });
}

export const _Internal = {
  EnrichAvatarFromRelay_,
  AvatarEnrichmentCooldownKey_,
  AVATAR_ENRICHMENT_COOLDOWN_MS,
  _ResetAvatarEnrichmentCooldownForTests_,
};
