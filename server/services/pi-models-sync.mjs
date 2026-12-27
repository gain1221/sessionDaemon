// web/server/services/pi-models-sync.mjs
//
// Sync upstream `/v1/models` into pi's own config at
// `<pi_config_dir>/agent/models.json` so the pi CLI spawned by PtyManager
// recognises the same model ids the web UI shows.
//
// Why this exists: pi's `findInitialModel` falls through to
// `defaultModelPerProvider` (opencode-go first) when `--model <id>` isn't
// registered under any provider in models.json. Web UI lists every model
// upstream advertises (glm-5.2, gpt-5.4, ...), so users pick one pi has
// never heard of and get "No API key found for opencode-go".
//
// Strategy: read existing models.json (preserve structure + any user edits),
// merge upstream ids into the shared provider's `models[]` (dedup, never
// delete), atomic-write back. Original file is preserved as
// `models.json.bak.<ts>` the first time a sync changes something — a
// one-shot backup so a bad merge is recoverable but we don't pile up
// timestamped copies on every boot.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { ContextWindowForModelId as ContextWindowForModelId_ } from "./model-context-window.mjs";
import { ImageInputForModelId as ImageInputForModelId_ } from "./model-image-support.mjs";

// Provider entry in models.json whose `baseUrl` is shared with the sessionDae
// upstream (legacy-gateway.sessiondae.invalid). We sync into this provider's models[].
const SHARED_PROVIDER_HINTS = ["sessionDae", "legacy-gateway.sessiondae.invalid"];

// Context-window resolution (the shared glm-* → 1M override) now lives in
// model-context-window.mjs so the statusbar fallback (model-context-limit.mjs)
// and this pi models.json seeder stay in sync.

/**
 * Resolve the pi-side config dir.
 *
 * Layout (~/.pi/agent/...): the file we edit is
 * `<pi_config_dir>/agent/models.json`. Default is `$HOME/.pi`. Override via
 * PI_CONFIG_DIR for unusual installs.
 */
export function ResolvePiConfigDir(ctx) {
  const explicit = process.env.PI_CONFIG_DIR;
  if (explicit) return explicit;
  // pi_sessions_root is `<home>/.pi/agent/sessions` by default → strip the
  // last two segments to get `<home>/.pi`. We prefer the runtime-derived path
  // over $HOME because container installs sometimes set HOME differently
  // for the web server vs the spawned pi process.
  const sessions_root = ctx?.config?.pi_sessions_root;
  if (sessions_root) {
    const agent_dir = path.dirname(sessions_root); // .../agent
    const pi_root = path.dirname(agent_dir); // .../.pi
    if (agent_dir.endsWith("agent") && pi_root && pi_root !== agent_dir) {
      return pi_root;
    }
  }
  // Fallback: $HOME/.pi
  return path.join(ctx?.config?.effective_home || process.env.HOME || "/tmp", ".pi");
}

/**
 * Build the set of upstream model ids to sync. Walks ctx.providers (same
 * list the web UI dropdown shows) and collects every model id from every
 * provider whose base_url matches our shared upstream.
 */
function CollectUpstreamModelIds(ctx) {
  const ids = new Set();
  const providers = ctx?.providers || [];
  for (const p of providers) {
    const base = String(p?.base_url || "").toLowerCase();
    const matches = SHARED_PROVIDER_HINTS.some((h) => base.includes(h));
    if (!matches) continue;
    for (const m of p.models || []) {
      const id = typeof m === "string" ? m : m?.id;
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * Find the provider entry inside models.json whose baseUrl matches our
 * shared upstream. Returns the provider key + object so the caller can edit
 * it in place.
 */
function FindSharedProvider(models_json) {
  const providers = models_json?.providers || {};
  for (const [key, p] of Object.entries(providers)) {
    const base = String(p?.baseUrl || p?.base_url || "").toLowerCase();
    if (SHARED_PROVIDER_HINTS.some((h) => base.includes(h))) {
      return { key, provider: p };
    }
  }
  return null;
}

/**
 * Merge upstream ids into the shared provider's models[] list, and backfill the
 * image-input capability on entries that lack it.
 * Returns { changed: boolean, added: string[], backfilled: string[] }.
 */
function MergeIntoProvider(provider, upstream_ids) {
  const existing = new Set();
  for (const m of provider.models || []) {
    const id = typeof m === "string" ? m : m?.id;
    if (id) existing.add(id);
  }
  const added = [];
  if (!Array.isArray(provider.models)) provider.models = [];
  for (const id of upstream_ids) {
    if (!existing.has(id)) {
      // Stamp the context window so pi shows an accurate '?/NNk' indicator and
      // only compacts when the model truly runs low, and the image-input
      // capability so pi accepts images for vision-capable models (without it,
      // pi defaults every model to text-only — issue: all models reported
      // "does not support images"). Pre-existing entries are left untouched —
      // never clobber a user-authored contextWindow.
      provider.models.push({
        id,
        contextWindow: ContextWindowForModelId_(id),
        input: ImageInputForModelId_(id),
      });
      added.push(id);
    }
  }

  // Backfill: existing object entries that predate the `input` field get it
  // stamped now (older models.json wrote only {id, contextWindow}). Only fill
  // when `input` is absent — never overwrite a user-authored value. Object
  // entries only; bare-string entries can't carry capability and are left
  // as-is (the loader defaults them to text-only, matching prior behaviour).
  const backfilled = [];
  for (const m of provider.models) {
    if (m && typeof m === "object" && m.id && m.input === undefined) {
      m.input = ImageInputForModelId_(m.id);
      backfilled.push(m.id);
    }
  }

  return { changed: added.length > 0 || backfilled.length > 0, added, backfilled };
}

/**
 * Atomic write: tmp file in the same dir, then rename. fs.rename is atomic
 * on the same filesystem.
 */
function AtomicWrite(file_path, payload) {
  const dir = path.dirname(file_path);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file_path)}.tmp.${process.pid}`);
  fs.writeFileSync(tmp, payload, { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmp, file_path);
}

/**
 * Bootstrap a fresh models.json from the web server's own context. Used when
 * no user-authored models.json exists yet.
 *
 * Why this is safe to do at boot (previously this case was skipped):
 *   - ctx.providers[0] is built by InitProviders from ANTHROPIC_BASE_URL +
 *     ANTHROPIC_AUTH_TOKEN (canonical ~/.claude/settings.json env).
 *   - PreloadAllProviderModels runs BEFORE SyncPiModels_, so by the time we
 *     get here provider[0].models is already populated by an actual call to
 *     the upstream /v1/models endpoint. If upstream was unreachable, models
 *     stays empty — we still write the file so pi can at least boot and the
 *     next SyncPiModels_ pass will fill in models as soon as upstream returns.
 *
 * Provider shape mirrors the Mac reference install:
 *   key "sessionDae", api "openai-completions", baseUrl + apiKey from ctx.providers[0].
 *
 * Also bootstraps settings.json (defaultProvider=sessionDae, defaultModel) when
 * absent, so pi's own model resolver (login, /model, --less paths) lands on
 * the configured upstream instead of pi's built-in fallback table.
 *
 * @returns {boolean} true on write, false if preconditions aren't met
 *   (no provider, no auth, base_url not platform-shaped).
 */
function SeedFromContext_(ctx, agent_dir) {
  const provider = ctx?.providers?.[0];
  const base_url = String(provider?.base_url || "").trim();
  const api_key = String(provider?.auth_token || "").trim();
  // Guard: only seed if the configured upstream is platform-shaped. A custom
  // proxy or stock api.anthropic.com would need a different api/api-key and we
  // don't want to silently misconfigure pi for those cases.
  const matches_hint = SHARED_PROVIDER_HINTS.some((h) => base_url.toLowerCase().includes(h));
  if (!base_url || !api_key || !matches_hint) return false;

  const models_out = [];
  for (const m of provider.models || []) {
    const id = typeof m === "string" ? m : m?.id;
    if (id) {
      // Stamp the context window (per-prefix override or default) so pi
      // reports an accurate indicator instead of its conservative fallback,
      // and the image-input capability so pi accepts images for vision-capable
      // models (absent it, pi defaults every model to text-only).
      models_out.push({
        id,
        contextWindow: ContextWindowForModelId_(id),
        input: ImageInputForModelId_(id),
      });
    }
  }

  const models_path = path.join(agent_dir, "models.json");
  const payload = {
    providers: {
      sessionDae: {
        baseUrl: base_url,
        api: "openai-completions",
        apiKey: api_key,
        models: models_out,
      },
    },
  };
  AtomicWrite(models_path, JSON.stringify(payload, null, "\t") + "\n");
  console.log(
    `[pi-models-sync] bootstrapped ${models_path} with ${models_out.length} models `
    + `from ${base_url} (api: openai-completions, key: ${api_key ? "***" : "<missing>"})`,
  );

  // settings.json — only when absent, never clobber a user-authored one.
  // defaultModel preference: ANTHROPIC_MODEL (canonical ~/.claude/settings.json
  // env, already folded into process.env by LoadSettingsEnv) if it's one of the
  // synced ids; otherwise the first synced model; otherwise omit (pi picks).
  const settings_path = path.join(agent_dir, "settings.json");
  if (!fs.existsSync(settings_path)) {
    const candidate = String(process.env.ANTHROPIC_MODEL || "").trim();
    const ids = new Set(models_out.map((m) => m.id));
    const default_model = candidate && ids.has(candidate) ? candidate : models_out[0]?.id;
    const settings_payload = { defaultProvider: "sessionDae" };
    if (default_model) settings_payload.defaultModel = default_model;
    AtomicWrite(settings_path, JSON.stringify(settings_payload, null, "\t") + "\n");
    console.log(
      `[pi-models-sync] bootstrapped ${settings_path} `
      + `(defaultProvider=sessionDae${default_model ? `, defaultModel=${default_model}` : ""})`,
    );
  }

  return true;
}

/**
 * Top-level entry. Idempotent — calling it twice with the same upstream set
 * is a no-op after the first call.
 *
 * @param {object} ctx — AppContext (needs ctx.providers, ctx.config.pi_sessions_root)
 * @returns {object} result — { skipped: boolean, reason?: string, added?: string[], path?: string }
 */
export function SyncPiModels_(ctx) {
  const config_dir = ResolvePiConfigDir(ctx);
  const agent_dir = path.join(config_dir, "agent");
  const models_path = path.join(agent_dir, "models.json");

  if (!fs.existsSync(models_path)) {
    // No pi config yet — bootstrap one from ctx.providers[0] (built from
    // ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN in ~/.claude/settings.json).
    // Seeds models.json + settings.json. Returns skipped if the upstream
    // isn't platform-shaped or has no auth.
    const seeded = SeedFromContext_(ctx, agent_dir);
    if (!seeded) {
      return { skipped: true, reason: `cannot bootstrap models.json at ${models_path} (provider missing, no auth, or upstream not platform-shaped)` };
    }
    return { skipped: false, seeded: true, path: models_path };
  }

  const upstream_ids = CollectUpstreamModelIds(ctx);
  if (upstream_ids.size === 0) {
    return { skipped: true, reason: "no matching upstream models in ctx.providers" };
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(models_path, "utf-8"));
  } catch (err) {
    console.error(`[pi-models-sync] refusing to touch unparseable ${models_path}: ${err.message}`);
    return { skipped: true, reason: `unparseable models.json: ${err.message}` };
  }

  const shared = FindSharedProvider(parsed);
  if (!shared) {
    // pi's config has no provider pointed at our shared upstream. Nothing to
    // merge into. Don't create one — that would need an apiKey we don't own.
    return { skipped: true, reason: `no provider matching ${SHARED_PROVIDER_HINTS.join("/")} in models.json` };
  }

  const { changed, added, backfilled } = MergeIntoProvider(shared.provider, upstream_ids);
  if (!changed) {
    return { skipped: true, reason: "upstream models already registered", path: models_path };
  }

  // One-shot backup. Keep .bak.<ts> only on the first write that changes
  // something; subsequent boots are idempotent and shouldn't pile backups.
  // The backup is taken *before* the new write so it always holds the last
  // user-authored state.
  const bak_path = `${models_path}.bak`;
  if (!fs.existsSync(bak_path)) {
    try {
      fs.copyFileSync(models_path, bak_path);
    } catch (err) {
      console.warn(`[pi-models-sync] backup write failed (continuing anyway): ${err.message}`);
    }
  }

  AtomicWrite(models_path, JSON.stringify(parsed, null, "\t") + "\n");

  console.log(
    `[pi-models-sync] merged ${added.length} model(s) into pi provider "${shared.key}":`,
    added.slice(0, 5).join(", "),
    added.length > 5 ? `(+${added.length - 5} more)` : "",
    backfilled.length ? `(+backfilled input on ${backfilled.length} existing)` : "",
  );

  return { skipped: false, added, backfilled, path: models_path };
}
