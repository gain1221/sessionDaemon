// web/server/services/subagent-model-probe.mjs
//
// Save-time reachability probe for a picked subagent model
// (subagent-model-config spec §6.4, user decision 8 / D4-D5).
//
// Why a probe at all: the model list the picker renders comes from the
// gateway's /v1/models, and that list is NOT the set of models the gateway
// can actually serve. free-code issue #4 is exactly this gap — Bifrost
// advertises deepseek-v4-pro, routes it to the zerail upstream, and the
// upstream answers 400 with an empty error.message. A user who picks such a
// model from a dropdown deserves to hear about it at save time rather than at
// the next subagent spawn.
//
// Why it probes /v1/messages and not /v1/models: a listing call proves the
// gateway knows the name, which is the thing that was already true in #4.
// Only a real inference request exercises the upstream route. One token of
// max_tokens makes that the cheapest honest question we can ask.
//
// Why only status codes decide (D8, mirrored from the CLI side): the 400 in
// #4 carries message:"" — there is no text to match on, and matching text
// would break the moment a gateway reworded it.
//
// Three outcomes, and the reason the middle one stays silent:
//   rejected  — 400 / 404 / 422: the gateway refused this model name.
//   unknown   — everything else (401/403 credential problems, 429 rate
//               limits, 5xx, network errors, timeouts). A busy or misconfigured
//               gateway is not evidence against the model, and warning here
//               would teach users to ignore the warning.
//   ok        — 2xx.
//
// D5: the probe NEVER blocks or fails a save. It runs after the write and its
// result is advisory.

/** Probe timeout — short, because this runs inline in a save request. */
const PROBE_TIMEOUT_MS = 10_000;

/** Statuses that mean "this gateway will not serve this model name". */
const REJECTED_STATUSES = new Set([400, 404, 422]);

export const PROBE_OK = "ok";
export const PROBE_REJECTED = "rejected";
export const PROBE_UNKNOWN = "unknown";

/**
 * Ask the gateway whether it will serve one model, with one token.
 *
 * NEVER throws; `fetch_impl` is injectable for tests and otherwise resolved
 * from globalThis.fetch at call time (so a test that swaps globalThis.fetch
 * is seen).
 *
 * @param {{model:string, base_url:string, key:string, fetch_impl?:Function}} args
 * @returns {Promise<"ok"|"rejected"|"unknown">}
 */
export async function ProbeSubagentModel({ model, base_url, key, fetch_impl }) {
  const fetch_fn = fetch_impl || globalThis.fetch;
  if (!model || !base_url || !key || typeof fetch_fn !== "function") return PROBE_UNKNOWN;

  let resp;
  try {
    resp = await fetch_fn(`${base_url.replace(/\/+$/, "")}/v1/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: "user", content: "." }],
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch {
    // Network error or the AbortSignal firing on a hung gateway — unknown,
    // not rejected.
    return PROBE_UNKNOWN;
  }

  if (REJECTED_STATUSES.has(resp.status)) return PROBE_REJECTED;
  if (resp.status >= 200 && resp.status < 300) return PROBE_OK;
  return PROBE_UNKNOWN;
}

/**
 * Probe every non-empty family concurrently and return warnings for the ones
 * the gateway refused.
 *
 * Concurrent because there are at most three and they are independent; a
 * serial loop would make a slow gateway hold the save response open for 30s.
 *
 * @param {{models:Record<string,string>, credentials:{base_url:string,key:string}|null, fetch_impl?:Function}} args
 * @returns {Promise<Array<{family:string, model:string, reason:string}>>}
 */
export async function ProbePickedModels({ models, credentials, fetch_impl }) {
  if (!credentials) return [];
  const picked = Object.entries(models).filter(([, model]) => Boolean(model));
  if (picked.length === 0) return [];

  const results = await Promise.all(
    picked.map(async ([family, model]) => ({
      family,
      model,
      outcome: await ProbeSubagentModel({
        model,
        base_url: credentials.base_url,
        key: credentials.key,
        fetch_impl,
      }),
    })),
  );

  return results
    .filter((r) => r.outcome === PROBE_REJECTED)
    .map((r) => ({
      family: r.family,
      model: r.model,
      reason: PROBE_REJECTED,
    }));
}

export const _Internal = { PROBE_TIMEOUT_MS, REJECTED_STATUSES };
