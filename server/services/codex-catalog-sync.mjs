// web/server/services/codex-catalog-sync.mjs
//
// Gateway model list -> codex model catalog (sessionDae sync spec §5.4).
//
// codex CLI's `/model` picker is populated from the catalog file named by
// `model_catalog_json` in ~/.codex/config.toml — NOT from the gateway's
// /v1/models. A gateway that lists a new model therefore does not make the
// model selectable; this module closes that gap.
//
// Scope rules (spec 2026-12-08 §4, superseding 2026-11-18 D1/D3):
//   - every chat model the gateway lists is written, OpenAI family or not;
//     non-chat ids (embedding / asr / audio / tts / speech / whisper / rerank /
//     transcribe) are excluded — codex cannot address them;
//   - OpenAI family ids (`gpt-*` / containing `codex`) are ALWAYS in scope, so
//     the previously-written set never shrinks;
//   - every managed entry from the gateway REPLACES the catalog's previous
//     entry of the same slug (retired models disappear), while entries the user
//     added that the gateway does not list (bedrock/*, custom providers …)
//     survive byte-for-byte.
//
// Entry shape is codex-version-specific. The template source is the local
// codex's own catalog (`codex debug models`) with the builtin template as the
// no-codex fallback; the write is validated by re-reading through codex, and a
// failed validation restores the backup (never leave codex with a catalog it
// cannot parse).
//
// Everything that touches the filesystem returns a report; nothing throws.

import { UsesPersonalCodex_ } from "./codex-preference.mjs";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { EFFORT_DESCRIPTIONS, CloneTemplate_, _Internal as TemplateInternal } from "./codex-catalog-template.mjs";
import { _Internal as CanonSyncInternal } from "./client-configs-apply.mjs";

const CODEX_SUBDIR = ".codex";
const CATALOG_FILENAME = "model-catalog.json";
const BACKUPS_SUBDIR = "backups";
const CANON_SUBDIR = ".canon";
const CATALOG_FILE_MODE = 0o644;
const MANAGED_MANIFEST_FILENAME = "codex-catalog-managed.json";
const MANAGED_MANIFEST_FILE_MODE = 0o600;

/** OpenAI family: `gpt-` prefix or id containing `codex` (template preference + retirement rule). */
export function IsOpenAiFamilyModel_(id) {
  if (typeof id !== "string" || id.length === 0) return false;
  return id.startsWith("gpt-") || id.includes("codex");
}

/**
 * Non-chat id fragments (lowercased substring match). The gateway's
 * NormalizedModel carries no modality field, so the scope can only be decided
 * by name; a miss only adds an unusable picker row, never a broken catalog.
 */
const NON_CHAT_ID_TOKENS = Object.freeze([
  "embedding", "asr", "audio", "tts", "speech", "whisper", "rerank", "transcribe",
]);

/** Catalog scope: OpenAI family unconditionally, everything else minus non-chat ids. */
export function IsCodexCatalogModel_(id) {
  if (typeof id !== "string" || id.length === 0) return false;
  if (IsOpenAiFamilyModel_(id)) return true;
  const lower = id.toLowerCase();
  return !NON_CHAT_ID_TOKENS.some((token) => lower.includes(token));
}

function CatalogPath_(home_dir) {
  return join(home_dir, CODEX_SUBDIR, CATALOG_FILENAME);
}

function ManagedManifestPath_(home_dir) {
  return join(home_dir, CANON_SUBDIR, MANAGED_MANIFEST_FILENAME);
}

/**
 * Slugs the previous sync wrote — the only way to tell a retired managed model
 * from an entry the user added by hand. Lives under ~/.canon (our own state,
 * never inside ~/.codex) so it cannot affect how codex parses the catalog.
 *
 * Absent / unreadable / wrong shape → empty set + a warning, which degrades to
 * "keep every non-gpt entry" rather than deleting anything we cannot identify.
 */
function ReadManagedManifest_(home_dir, report) {
  const path = ManagedManifestPath_(home_dir);
  try {
    if (!existsSync(path)) return new Set();
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(parsed?.slugs)) throw new Error("no slugs array");
    return new Set(parsed.slugs.filter((slug) => typeof slug === "string" && slug.length > 0));
  } catch {
    report.warnings.push("managed_manifest_unreadable");
    return new Set();
  }
}

/**
 * Supported-reasoning descriptors from the gateway's effort list. Unknown
 * effort names keep their own string as the description — codex renders it
 * verbatim, and inventing prose for an effort we don't know would be a lie.
 */
function BuildReasoningLevels_(efforts) {
  return efforts.map((effort) => ({
    effort,
    description: EFFORT_DESCRIPTIONS[effort] || String(effort),
  }));
}

function ValidEfforts_(gw_model) {
  const efforts = gw_model?.reasoning?.supported_efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) return null;
  const cleaned = efforts.filter((e) => typeof e === "string" && e.length > 0);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Effort names the TEMPLATE's codex accepts. codex hard-rejects a catalog
 * containing an effort variant its own version does not know
 * (`unknown variant 'max', expected one of …` — measured: 0.131 lacks `max`,
 * 0.169 has it). The template comes from the local binary and is validated by
 * that same binary, so its effort set is the authoritative allowlist.
 */
function TemplateEfforts_(template) {
  const levels = Array.isArray(template?.supported_reasoning_levels) ? template.supported_reasoning_levels : [];
  const efforts = [];
  for (const level of levels) {
    if (level && typeof level.effort === "string" && level.effort.length > 0) efforts.push(level.effort);
  }
  return efforts;
}

/**
 * Gateway efforts ∩ template efforts, preserving gateway order. Falls back to
 * null (= keep the template's own levels) when the intersection is empty —
 * writing an empty reasoning list would be worse than inheriting.
 */
function NarrowEffortsToTemplate_(efforts, template) {
  if (!efforts) return null;
  const allowed = TemplateEfforts_(template);
  if (allowed.length === 0) return efforts;
  const allowed_set = new Set(allowed);
  const narrowed = efforts.filter((e) => allowed_set.has(e));
  return narrowed.length > 0 ? narrowed : null;
}

function BuildDescription_(display_name, context_length, supports_vision, efforts) {
  const parts = [display_name];
  if (Number.isFinite(context_length) && context_length > 0) {
    parts.push(`支持约 ${Math.round(context_length / 1000)}K 上下文`);
  }
  parts.push(supports_vision ? "图像输入" : "文本输入");
  if (Array.isArray(efforts) && efforts.length > 0) {
    parts.push(`思考强度 ${efforts.join(" / ")}`);
  }
  return `${parts.join("，")}。实际可用容量受 CLI 与网关限制。`;
}

/**
 * Clone the template into one catalog entry for a gateway model.
 * Every template field survives unless the gateway provides a better value
 * for one of the four derived fields (context window, priority, reasoning
 * levels, input modalities).
 */
export function BuildCodexEntry_(gw_model, template, priority) {
  const entry = TemplateInternal.DeepClone_(template);
  const id = String(gw_model?.id || "");
  const display_name = typeof gw_model?.display_name === "string" && gw_model.display_name
    ? gw_model.display_name
    : id;

  entry.slug = id;
  entry.display_name = display_name;
  entry.priority = priority;

  const context_length = gw_model?.context_length;
  if (Number.isFinite(context_length) && context_length > 0) {
    entry.context_window = context_length;
    entry.max_context_window = context_length;
  }

  const efforts = NarrowEffortsToTemplate_(ValidEfforts_(gw_model), template);
  if (efforts) {
    entry.supported_reasoning_levels = BuildReasoningLevels_(efforts);
    entry.default_reasoning_level = efforts.includes("medium") ? "medium" : efforts[0];
  }

  const vision = gw_model?.supports?.vision;
  if (vision === true) entry.input_modalities = ["text", "image"];
  else if (vision === false) entry.input_modalities = ["text"];

  entry.description = BuildDescription_(
    display_name,
    entry.context_window,
    Array.isArray(entry.input_modalities) && entry.input_modalities.includes("image"),
    efforts || entry.supported_reasoning_levels.map((l) => l.effort),
  );

  return entry;
}

/**
 * Pick the entry shape used as the clone base: the local codex catalog's own
 * entries are the only shapes we KNOW that codex accepts. Prefer an OpenAI
 * family entry (the family we always write); otherwise the first entry;
 * otherwise the builtin template.
 */
export function ChooseTemplate_(native_catalog) {
  const models = Array.isArray(native_catalog?.models) ? native_catalog.models : [];
  const base = models.find((m) => IsOpenAiFamilyModel_(m?.slug)) || models[0];
  if (base && typeof base === "object" && !Array.isArray(base)) {
    return { entry: TemplateInternal.DeepClone_(base), source: "codex" };
  }
  return { entry: CloneTemplate_(), source: "builtin" };
}

// ---------------------------------------------------------------------------
// Sync entry point (spec §5.4 steps 4-8)
// ---------------------------------------------------------------------------

function BackupRoot_(home_dir, now_ms) {
  return join(home_dir, CANON_SUBDIR, BACKUPS_SUBDIR, `model-sync-${now_ms}`);
}

/**
 * Validation gate: re-read the freshly written catalog through the SAME codex
 * binary. A rejection rolls the write back; any other failure (binary broken,
 * unrelated crash) is inconclusive and the write stays with `validated:false`
 * — discarding a good catalog over an unrelated failure would be worse.
 *
 * The read is scoped to OUR file via `-c model_catalog_json=<abs path>` so a
 * user config pointing elsewhere cannot mask a bad write.
 */
function ValidateWithCodex_(run_codex, catalog_path) {
  return run_codex(["debug", "models", "-c", `model_catalog_json=${catalog_path}`]);
}

// codex rejects a catalog in more than one way, and every one of them is fatal
// to the user's codex install until the file is fixed:
//   - `failed to parse model_catalog_json path ...` (bad shape / unknown enum)
//   - `model_catalog_json path ... must contain at least one model` (empty set)
// Match on the key name rather than one message so new rejections of the same
// family are caught too (systemic fix, not a per-message patch).
const CATALOG_REJECTION_RE = /model_catalog_json/i;

function VerdictRejectsCatalog_(verdict) {
  if (!verdict || typeof verdict !== "object") return false;
  if (verdict.ok === true) return false;
  const text = `${verdict.stdout || ""}\n${verdict.stderr || ""}`;
  return CATALOG_REJECTION_RE.test(text);
}

/**
 * Write the gateway's chat models into ~/.codex/model-catalog.json.
 *
 * @param {{home_dir: string, gateway_models: Array<object>,
 *          run_codex?: ((args: string[]) => Promise<{ok: boolean, stdout?: string, [k: string]: unknown}>)|null,
 *          now?: () => number}} opts
 *   run_codex: injected codex runner. Receives argv AFTER the binary name.
 *     Omit/null = no codex available (builtin template, validation skipped).
 *     The runner is called twice: ambient catalog read (template source) and
 *     validation read with the override flag.
 *
 * @returns {Promise<{ok: boolean, path: string, written: boolean, count: number,
 *   added: string[], removed: string[], kept: number, backup_path: string|null,
 *   validated: boolean, template_source: "codex"|"builtin",
 *   warnings: string[], error?: string}>}
 *   NEVER throws.
 */
export async function SyncCodexCatalog({ home_dir, gateway_models, run_codex, now } = {}) {
  const now_ms = (typeof now === "function" ? now : Date.now)();
  const report = {
    ok: false,
    path: "",
    written: false,
    count: 0,
    managed_count: 0,
    added: [],
    removed: [],
    kept: 0,
    backup_path: null,
    validated: false,
    template_source: "builtin",
    warnings: [],
    error: undefined,
  };

  try {
    if (!home_dir) return { ...report, error: "home_dir required" };
    const skipped = () => ({ ...report, ok: true, written: false, skipped: "personal" });
    if (UsesPersonalCodex_(home_dir)) return skipped();
    const catalog_path = CatalogPath_(home_dir);
    report.path = catalog_path;

    // --- existing catalog: absent = empty; unparseable = refuse (never paper over) ---
    let existing_models = [];
    let existing_raw = null;
    if (existsSync(catalog_path)) {
      existing_raw = readFileSync(catalog_path);
      let parsed;
      try {
        parsed = JSON.parse(existing_raw.toString("utf8"));
      } catch (err) {
        return { ...report, error: `existing model-catalog.json is not valid JSON (${err?.message || err}); refusing to overwrite` };
      }
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.models)) {
        return { ...report, error: "existing model-catalog.json has no models array; refusing to overwrite" };
      }
      existing_models = parsed.models.filter((m) => m && typeof m === "object");
    }

    // --- template source: the local codex's own catalog, else builtin ---
    let template;
    if (typeof run_codex === "function") {
      try {
        const read = await run_codex(["debug", "models"]);
        if (read?.ok && typeof read.stdout === "string") {
          let native = null;
          try { native = JSON.parse(read.stdout); } catch { native = null; }
          const chosen = ChooseTemplate_(native);
          template = chosen.entry;
          report.template_source = chosen.source;
        }
      } catch {
        report.warnings.push("codex_template_read_failed");
      }
    }
    if (!template) {
      const chosen = ChooseTemplate_(null);
      template = chosen.entry;
      report.template_source = "builtin";
    }

    // --- merge: gateway in-scope entries replace old ones, custom survive ---
    const gateway_models_safe = Array.isArray(gateway_models) ? gateway_models : [];
    const codex_gateway = gateway_models_safe.filter((m) => IsCodexCatalogModel_(m?.id));
    if (codex_gateway.length === 0) report.warnings.push("no_managed_models");

    const merged = codex_gateway.map((m, index) => BuildCodexEntry_(m, template, index));
    const new_slugs = merged.map((m) => m.slug);
    const managed = new Set(new_slugs);
    const managed_prev = ReadManagedManifest_(home_dir, report);

    // Old entries fall into four buckets: managed (the gateway lists the slug
    // now → replaced by the fresh entry), retired OpenAI family (dropped, as
    // before), retired managed (we wrote it last time and the gateway no longer
    // lists it → dropped), and everything else the user added (kept byte-for-byte).
    const IsKeptCustom_ = (m) => {
      const slug = m?.slug;
      if (typeof slug !== "string" || slug.length === 0) return true;
      if (managed.has(slug)) return false;
      if (IsOpenAiFamilyModel_(slug)) return false;
      if (managed_prev.has(slug)) return false;
      return true;
    };
    const custom = existing_models.filter(IsKeptCustom_);
    const dropped_slugs = existing_models.filter((m) => !IsKeptCustom_(m)).map((m) => m.slug);

    // `added` is a DIFF, not the gateway list: a re-sync with nothing new must
    // report 新增 0, otherwise the human report lies on every idle run.
    report.added = new_slugs.filter((slug) => !dropped_slugs.includes(slug));
    report.removed = dropped_slugs.filter((slug) => !new_slugs.includes(slug));
    report.kept = custom.length;
    report.managed_count = merged.length;

    const next_doc = { models: [...merged, ...custom] };
    const next_bytes = Buffer.from(`${JSON.stringify(next_doc, null, 2)}\n`, "utf8");

    // The user can switch modes while the Codex subprocess runs.
    if (UsesPersonalCodex_(home_dir)) return skipped();
    // --- backup before any write ---
    if (existing_raw) {
      const root = BackupRoot_(home_dir, now_ms);
      mkdirSync(root, { recursive: true, mode: 0o700 });
      report.backup_path = join(root, CATALOG_FILENAME);
      CanonSyncInternal.WriteFile_(report.backup_path, existing_raw, CATALOG_FILE_MODE);
    }

    CanonSyncInternal.WriteAtomic_(catalog_path, next_bytes, CATALOG_FILE_MODE);
    report.written = true;
    report.count = next_doc.models.length;   // managed + preserved custom entries

    // --- validation gate: a catalog this codex cannot parse is rolled back ---
    if (typeof run_codex === "function") {
      let verdict = null;
      try {
        verdict = await ValidateWithCodex_(run_codex, catalog_path);
      } catch {
        verdict = null;
      }
      if (UsesPersonalCodex_(home_dir)) return skipped();
      if (VerdictRejectsCatalog_(verdict)) {
        // rollback: restore the old bytes, or remove the file we created
        if (existing_raw) {
          CanonSyncInternal.WriteAtomic_(catalog_path, existing_raw, CATALOG_FILE_MODE);
        } else {
          try { unlinkSync(catalog_path); } catch { /* nothing to remove */ }
        }
        return {
          ...report,
          written: false,               // rolled back — nothing of ours is on disk
          validated: false,
          error: `codex rejected the generated catalog (validation failed); ${existing_raw ? "previous file restored" : "new file removed"}`,
        };
      }
      report.validated = Boolean(verdict?.ok);
      if (!verdict?.ok) report.warnings.push("validation_inconclusive");
    }

    // The catalog on disk now holds exactly these slugs; record them so the
    // next sync can retire the ones the gateway drops. Never written on the
    // rollback path above.
    CanonSyncInternal.WriteAtomic_(
      ManagedManifestPath_(home_dir),
      Buffer.from(`${JSON.stringify({ schema_version: 1, slugs: new_slugs }, null, 2)}\n`, "utf8"),
      MANAGED_MANIFEST_FILE_MODE,
    );

    return { ...report, ok: true };
  } catch (err) {
    return { ...report, error: err?.message || String(err) };
  }
}

export const _Internal = {
  CatalogPath_,
  BuildReasoningLevels_,
  ValidEfforts_,
  BuildDescription_,
  BackupRoot_,
  CATALOG_FILENAME,
  BACKUPS_SUBDIR,
  CANON_SUBDIR,
  CATALOG_FILE_MODE,
  // re-exported so tests can stub the write path the same way
  // codex-model-projection.mjs does.
  existsSync,
  readFileSync,
  unlinkSync,
  mkdirSync,
  CanonSyncInternal,
};