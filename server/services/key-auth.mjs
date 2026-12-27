// web/server/services/key-auth.mjs
// Key-only login chain: business-key verification against the AI gateway
// (gateway.sessiondae.invalid; litellm.sessiondae.invalid is an alias of the same gateway),
// per-IP rate limiting, and the centralized semantic error codes
// for the /api/auth/key/* route family (spec §4.2). The wire shape mirrors
// FetchModelsForProvider (provider.mjs:173-201) but the verify semantics are
// independent: a 2xx with a non-empty model list is the ONLY path that counts
// as verified (R2-Y2: an empty list means the gateway response is unusable —
// verification incomplete is not verification passed, nothing gets persisted).

import { SortModelsByRecommendation } from "./provider.mjs"; // one-way dependency, D4

export const KEY_INVALID = "KEY_INVALID";
export const GATEWAY_UNREACHABLE = "GATEWAY_UNREACHABLE";
export const RATE_LIMITED = "RATE_LIMITED";

// Upstream /v1/models fetch timeout — same family as provider.mjs:21
// (bounds a hung gateway without failing a healthy-but-slow one).
const MODELS_FETCH_TIMEOUT_MS = 20_000;
// Per-IP fixed minute-window rate limit for key verification attempts
// (anti key-scraping). Counted per window, not a token bucket; wall-clock
// timestamps only (CLAUDE.md rule 6), no loopback exemption (D7).
const KEY_VERIFY_RATE_LIMIT = 6;
const KEY_VERIFY_RATE_WINDOW_MS = 60_000;
// ip -> { window_start, count }, module-level (D7).
const key_verify_rate_map_ = new Map();

/**
 * Fixed minute-window per-IP counter. Returns true while the ip is within
 * its allowance for the current window, false once exceeded. The caller
 * (auth-api handler) invokes this only AFTER the cheap precheck passes,
 * so only precheck-passing attempts are counted (D7).
 */
export function CheckKeyVerifyRate_(ip, now_ms = Date.now()) {
  const entry = key_verify_rate_map_.get(ip);
  if (!entry || now_ms - entry.window_start >= KEY_VERIFY_RATE_WINDOW_MS) {
    key_verify_rate_map_.set(ip, { window_start: now_ms, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= KEY_VERIFY_RATE_LIMIT;
}

/**
 * Resolve the gateway base URL: explicit base_url wins, then
 * SESSIONDAE_LITELLM_BASE_URL, then the canonical gateway default. Trailing
 * slashes are stripped (same convention as relay_base_url, config.mjs:386).
 *
 * 2026-11-24: 默认值 litellm → bifrost（两域名指向同一网关）。这里不只影响
 * 校验请求：key 登录投影（key-settings-projection.mjs）把 ResolveKeyBaseUrl_
 * 的结果写进 ~/.claude/settings.json，若默认还停在 litellm，key 登录机器每次
 * 重验 key 都会把 env_check 刚收敛到 bifrost 的值改写回去。
 */
export function ResolveKeyBaseUrl_(base_url) {
  const raw = typeof base_url === "string" && base_url.length > 0
    ? base_url
    : (process.env.SESSIONDAE_LITELLM_BASE_URL || "https://gateway.sessiondae.invalid");
  return raw.replace(/\/+$/, "");
}

/**
 * Boot-time ANTHROPIC_BASE_URL default (spec 2026-10-20-fresh-install-oob,
 * I1: 缺 env 不是拒启理由 — issue #15). Fill-only + lowest priority:
 * .env / shell rc / ~/.claude/settings.json all keep precedence (must be
 * called LAST in the boot chain, after LoadSettingsEnv). Default chain is
 * single-sourced with the key gateway (ResolveKeyBaseUrl_:
 * SESSIONDAE_LITELLM_BASE_URL > gateway.sessiondae.invalid). Empty/whitespace counts
 * as unset, matching InitProviders' "empty is not set" semantics — never
 * falls back to api.anthropic.com (spec §5 property preserved).
 */
export function EnsureAnthropicBaseUrlDefault_() {
  const cur = process.env.ANTHROPIC_BASE_URL;
  if (typeof cur !== "string" || cur.trim() === "") {
    process.env.ANTHROPIC_BASE_URL = ResolveKeyBaseUrl_();
  }
}

/**
 * Verify a business key by fetching GET `${base_url}/v1/models` from the
 * AI gateway. Never throws; `fetch_impl` is injectable for tests
 * (defaults to globalThis.fetch). Wire: dual header
 * `Authorization: Bearer ${key}` + `x-api-key: ${key}` (mirrors
 * FetchModelsForProvider provider.mjs:173-177) with an
 * AbortSignal.timeout(20s).
 *
 * Outcome mapping (centralized here — no inline status matching at call
 * sites):
 *  - 2xx with a non-empty normalized list -> {ok:true, models, base_url}
 *    (models: embedding-filtered, id-deduped, 3-field normalized —
 *    id / display_name: m.display_name||m.id / provider:
 *    m.owned_by||"Unknown", same as provider.mjs:188-201 — then
 *    SortModelsByRecommendation; base_url is the resolved base echoed back
 *    so the caller persists exactly the base that was verified, D2).
 *  - 2xx but empty/missing data -> {ok:false, code:GATEWAY_UNREACHABLE}
 *    (R2-Y2: empty is not verified, nothing gets persisted).
 *  - 401/403 -> {ok:false, code:KEY_INVALID}.
 *  - any other non-2xx / network error / timeout -> {ok:false,
 *    code:GATEWAY_UNREACHABLE} (unknown validity is not verified either).
 *
 * @returns {Promise<{ok:true, models:Array, base_url:string}
 *                  |{ok:false, code:"KEY_INVALID"|"GATEWAY_UNREACHABLE"}>}
 */
export async function VerifyBusinessKey({ key, base_url, fetch_impl }) {
  const fetch_fn = fetch_impl || globalThis.fetch;
  const resolved_base = ResolveKeyBaseUrl_(base_url);
  const headers = {
    Authorization: `Bearer ${key}`,
    "x-api-key": key,
  };

  let resp;
  try {
    resp = await fetch_fn(`${resolved_base}/v1/models`, {
      headers,
      signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
    });
  } catch {
    // Network error or the AbortSignal timeout firing on a hung gateway.
    return { ok: false, code: GATEWAY_UNREACHABLE };
  }

  if (resp.status === 401 || resp.status === 403) {
    return { ok: false, code: KEY_INVALID };
  }
  if (!resp.ok) {
    return { ok: false, code: GATEWAY_UNREACHABLE };
  }

  let body;
  try {
    body = await resp.json();
  } catch {
    return { ok: false, code: GATEWAY_UNREACHABLE };
  }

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

  if (models.length === 0) {
    // R2-Y2: a 2xx with no usable models means the gateway response is
    // unusable — the key is NOT considered verified (nothing gets persisted).
    return { ok: false, code: GATEWAY_UNREACHABLE };
  }

  return { ok: true, models: SortModelsByRecommendation(models), base_url: resolved_base };
}

export const _Internal = {
  ResolveKeyBaseUrl_,
  CheckKeyVerifyRate_,
  ResetKeyVerifyRateLimitForTests() {
    key_verify_rate_map_.clear();
  },
};
