// web/server/services/model-capabilities.mjs
//
// Canon-driven model effort capability resolution (spec 2026-10-11 §4.2,
// revised by spec 2026-10-20 §4.1/§4.2).
// Pure functions, first param ctx (respects routes/ws → services → utils
// dependency direction). Canon publishes per-model reasoning.supported_efforts
// (effort tiers), reasoning.default and tags on ctx.providers[].models[]; this
// module consumes that metadata to resolve the top effort tier on model switch
// (D3), validate effort changes, and compute the creation/restore default
// effort (D1/D4 decision chain). On canon-miss the functions fall back to the
// current 4-tier list (FALLBACK_EFFORTS) and the domestic determination
// migrated here as the single source (DOMESTIC_MODEL_PREFIXES + canon tags).

// Strength axis — none is deliberately excluded (treated as the lowest tier,
// strength-off, not a strength ceiling). Used for top-effort resolution and
// canon list sorting only; it is NOT a validation whitelist (D2 dynamic).
export const KNOWN_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];

// Canon-miss fallback: the current 4 tiers servers validated against before
// canon metadata existed. Used for effort validation when GetSupportedEfforts_
// returns null (D2 dynamic values, but canon-miss keeps current behavior —
// §4.9 fallback matrix, no regression).
export const FALLBACK_EFFORTS = ["low", "medium", "high", "max"];

// Domestic vendor namespaces. Used as the fallback signal of the domestic
// determination (canon tags are the primary signal — see IsDomesticModel_).
// Single source: apply-model-defaults.mjs imports this; do not duplicate.
export const DOMESTIC_MODEL_PREFIXES = [
  "deepseek-",
  "glm-",
  "qwen",
  "seed-",
  "kimi-",
  "minimax",
  "doubao-",
  "moonshot-",
];

/**
 * Domestic model determination (shared pure function, spec 2026-10-20 §4.2).
 * OR semantics: canon tags containing "chinese" (exact, case-insensitive) OR a
 * DOMESTIC_MODEL_PREFIXES prefix hit ⇒ domestic.
 *   - entry: the canon model entry (may be null → prefix-only determination)
 *   - model_id: blank/null ⇒ false, never throws
 * Tag matching is exact (not substring) so "not-chinese" does not hit.
 */
export function IsDomesticModel_(model_id, entry = null) {
  if (!model_id) return false;
  const tags = Array.isArray(entry?.tags) ? entry.tags : [];
  const tag_hit = tags.some(
    (t) => typeof t === "string" && t.toLowerCase() === "chinese",
  );
  if (tag_hit) return true;
  const id = String(model_id).toLowerCase();
  return DOMESTIC_MODEL_PREFIXES.some((prefix) => id.startsWith(prefix));
}

// Find the canon model entry by exact id match across ctx.providers[].models[].
// Mirrors LookupCanonContextLength_'s iteration pattern (session-context-limit.mjs).
// Returns null for any miss / degraded ctx (no providers, no models, no match).
export function FindModelEntry_(ctx, model_id) {
  if (!ctx || typeof model_id !== "string") return null;
  const id = model_id.trim();
  if (!id) return null;
  const providers = ctx.providers;
  if (!Array.isArray(providers)) return null;
  for (const provider of providers) {
    const models = provider?.models;
    if (!Array.isArray(models)) continue;
    for (const m of models) {
      if (m?.id === id) return m;
    }
  }
  return null;
}

/**
 * Look up a model's canon-advertised supported effort tiers from
 * ctx.providers[].models[].reasoning.supported_efforts. Returns null for any
 * degradation path: missing ctx/providers, model not found, reasoning null
 * (3-field degradation), missing supported_efforts key, empty array, or
 * non-array. A non-empty array is returned as-is (canon ordering preserved).
 */
export function GetSupportedEfforts_(ctx, model_id) {
  const m = FindModelEntry_(ctx, model_id);
  if (!m) return null;
  const efforts = m?.reasoning?.supported_efforts;
  return Array.isArray(efforts) && efforts.length > 0 ? efforts : null;
}

/**
 * Resolve the highest supported effort tier from a canon supported_efforts
 * list (D3 top-effort). "none" is the lowest tier (strength-off) and is
 * excluded from "highest" — it is the jump target ONLY when it is the sole
 * option. Rules:
 *   - List contains known non-none efforts → highest per KNOWN_EFFORT_ORDER
 *   - List has unknown non-none efforts (no known) → last non-none element
 *     (canon lists are likely strength-ordered, so last = strongest)
 *   - List only contains "none" → "none" (strength-off is the only option)
 *   - Empty array / null / non-array → null (caller treats as "no jump")
 */
export function ResolveTopEffort_(supported) {
  if (!Array.isArray(supported) || supported.length === 0) return null;
  // D3: none is excluded from "highest" — filter it before the strength rank.
  const known = supported.filter((e) => e !== "none" && KNOWN_EFFORT_ORDER.includes(e));
  if (known.length > 0) {
    let best = known[0];
    let best_rank = KNOWN_EFFORT_ORDER.indexOf(best);
    for (let i = 1; i < known.length; i += 1) {
      const rank = KNOWN_EFFORT_ORDER.indexOf(known[i]);
      if (rank > best_rank) {
        best = known[i];
        best_rank = rank;
      }
    }
    return best;
  }
  // No known non-none tiers. Drop none so a strength-ordered canon list never
  // jumps to strength-off; take the last non-none element (strongest per the
  // canon-list strength-ordering contract). If only none remains, return none.
  const non_none = supported.filter((e) => e !== "none");
  return non_none.length > 0 ? non_none[non_none.length - 1] : "none";
}

/**
 * Decision chain for session creation/restore/switch default effort.
 * Single semantic source for ApplyModelDefaults, restore-history-session,
 * session-import, and HandleFeature(model):
 *   1. canon reasoning.supported_efforts non-null:
 *        a. reasoning.default_effort ?? reasoning.default ∈ list → use it
 *        b. "medium" ∈ list → "medium"
 *        c. else → ResolveTopEffort_(list) ?? "medium"
 *   2. canon no data → "medium"
 */
export function ResolveCreationEffort_(ctx, model_id) {
  const supported = GetSupportedEfforts_(ctx, model_id);
  const entry = FindModelEntry_(ctx, model_id);
  if (supported) {
    const def = entry?.reasoning?.default_effort ?? entry?.reasoning?.default;
    if (typeof def === "string" && supported.includes(def)) return def;
    if (supported.includes("medium")) return "medium";
    const top = ResolveTopEffort_(supported);
    return top !== null ? top : "medium";
  }
  return "medium";
}

// Known session effort tiers (same domain as the CLI's SESSION_EFFORT_LEVELS).
// Only used on canon-miss: with no supported_efforts list to judge legality,
// an unknown string must never be handed to `--effort`.
export const EFFORT_TIER_ALLOWLIST = ["none", "low", "medium", "high", "xhigh", "max"];

/**
 * User-configured per-model default effort layered on top of the canon chain
 * (spec 2026-12-10 §3.1). `user_default` comes from settings.json
 * `modelDefaultEffort[model_id]`.
 *   1. non-empty user value:
 *        a. canon list present → canon is the authority (in list → use it)
 *        b. canon-miss → only the known tiers pass through
 *   2. anything else (absent / blank / non-string / illegal) → the unchanged
 *      ResolveCreationEffort_ result.
 */
export function ResolveEffortWithUserDefault_(ctx, model_id, user_default) {
  const value = typeof user_default === "string" ? user_default.trim() : "";
  if (value) {
    const supported = GetSupportedEfforts_(ctx, model_id);
    if (supported ? supported.includes(value) : EFFORT_TIER_ALLOWLIST.includes(value)) {
      return value;
    }
  }
  return ResolveCreationEffort_(ctx, model_id);
}

/**
 * Sort comparator for canon effort lists (used by the client; exported for
 * shared semantics). Known efforts sort by the strength axis (KNOWN_EFFORT_ORDER),
 * unknown non-none efforts sort after known (stable among themselves, preserving
 * canon original order), and "none" always sorts last. Use with Array.sort
 * (stable in V8) — both-unknown pairs return 0 so their relative order holds.
 */
export function IsKnownEffortOrder_(a, b) {
  const a_none = a === "none";
  const b_none = b === "none";
  if (a_none && b_none) return 0;
  if (a_none) return 1; // none always last
  if (b_none) return -1;
  const ra = KNOWN_EFFORT_ORDER.indexOf(a);
  const rb = KNOWN_EFFORT_ORDER.indexOf(b);
  if (ra !== -1 && rb !== -1) return ra - rb;
  if (ra !== -1) return -1; // known before unknown
  if (rb !== -1) return 1;
  return 0; // both unknown: stable
}
