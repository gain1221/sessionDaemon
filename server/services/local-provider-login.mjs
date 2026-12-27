// web/server/services/local-provider-login.mjs
// Local provider login (spec §4.2). Reads ~/.claude/settings.json via
// ReadLocalProviderConfig (from local-provider-credential-store.mjs), fetches
// GET {base_url}/v1/models, returns { ok:true, models, base_url } on 2xx
// non-empty. Mirrors VerifyBusinessKey (key-auth.mjs:80-133) wire shape.
//
// One-way imports (spec §13 F2): SortModelsByRecommendation from provider.mjs
// (mirror key-auth.mjs:10 D4), GATEWAY_UNREACHABLE from key-auth.mjs,
// ReadLocalProviderConfig + LOCAL_CONFIG_MISSING from store module.
// NOT imported by provider.mjs (cycle prevention).

import { SortModelsByRecommendation } from "./provider.mjs";
import { GATEWAY_UNREACHABLE } from "./key-auth.mjs";
import { LOCAL_CONFIG_MISSING } from "./local-provider-credential-store.mjs";
import { ReadLocalClaudeConfig, ResolveClaudeSettingsPath } from "./local-claude-config.mjs";

export const LOCAL_TOKEN_INVALID = "LOCAL_TOKEN_INVALID";
const MODELS_FETCH_TIMEOUT_MS = 20_000;

/**
 * Apply local provider login: fresh-read ~/.claude/settings.json env, fetch
 * GET {base_url}/v1/models, normalize, return { ok:true, models, base_url } on
 * 2xx non-empty. Never throws; `fetch_impl` is injectable for tests (defaults
 * to globalThis.fetch). Wire: dual header Authorization Bearer + x-api-key
 * (only when token non-empty — no-auth local gateway path), AbortSignal
 * timeout(20s).
 *
 * Outcome mapping (centralized here — no inline status matching at call sites):
 *  - ReadLocalProviderConfig fails -> {ok:false, code:LOCAL_CONFIG_MISSING}.
 *  - 2xx with a non-empty normalized list -> {ok:true, models, base_url}
 *    (models: embedding-filtered, id-deduped, 3-field normalized —
 *    id / display_name: m.display_name||m.id / provider:
 *    m.owned_by||"Unknown", same as VerifyBusinessKey key-auth.mjs:113-124 —
 *    then SortModelsByRecommendation; base_url is the resolved base echoed back
 *    so the caller persists exactly the base that was verified).
 *  - 2xx but empty/missing data -> {ok:false, code:GATEWAY_UNREACHABLE}
 *    (R2-Y2: empty is not verified).
 *  - 401/403 -> {ok:false, code:LOCAL_TOKEN_INVALID}.
 *  - any other non-2xx / network error / timeout -> {ok:false,
 *    code:GATEWAY_UNREACHABLE}.
 *
 * This function does NOT persist anything — the caller (auth-api handler)
 * writes the marker store only on success (spec §4.3).
 *
 * @returns {Promise<{ok:true, models:Array, base_url:string}
 *                  |{ok:false, code:"LOCAL_CONFIG_MISSING"|"LOCAL_TOKEN_INVALID"|"GATEWAY_UNREACHABLE"}>}
 */
export async function ApplyLocalProviderLogin({ home_dir, fetch_impl }) {
  const fetch_fn = fetch_impl || globalThis.fetch;
  const config = ReadLocalClaudeConfig(ResolveClaudeSettingsPath(home_dir));
  if (!config.ok) return { ok: false, code: config.error || LOCAL_CONFIG_MISSING };

  const { base_url, token } = config;
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers["x-api-key"] = token;
  }

  let resp;
  try {
    resp = await fetch_fn(`${base_url}/v1/models`, {
      headers,
      signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
    });
  } catch {
    // Network error or the AbortSignal timeout firing on a hung gateway.
    return { ok: false, code: GATEWAY_UNREACHABLE };
  }

  if (resp.status === 401 || resp.status === 403) {
    return { ok: false, code: LOCAL_TOKEN_INVALID };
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
    // unusable — NOT verified (nothing gets persisted).
    return { ok: false, code: GATEWAY_UNREACHABLE };
  }

  return { ok: true, models: SortModelsByRecommendation(models), base_url };
}
