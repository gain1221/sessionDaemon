// web/server/services/subagent-models-projection.mjs
//
// Read and write the ~/.claude/settings.json `subagentModels` key — plus the
// top-level `model` key (model-selection-card spec §5.2) — plus the four
// model env twins (dual-write spec §4.1: ANTHROPIC_MODEL +
// ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL, one per slot) — plus the
// single `env.CLAUDE_CODE_AUTO_MODE_SERVER` entry the「屏蔽 auto mode server」
// checkbox owns (2026-10-19: checked = "0", unchecked = entry deleted,
// absent = the CLI default) — and nothing else in that file
// (subagent-model-config spec §6.3, user decision 4 / anti-goal A6). Shape:
//
//   "subagentModels": { "opus": "glm-5.3", "sonnet": "...", "haiku": "..." }
//
// Cloned from key-settings-projection.mjs: read -> parse -> spread every
// top-level key -> merge the single key -> backup -> atomic 0600 write ->
// { ok } return, NEVER throws. Two deliberate deviations from that template:
//
//   1. No ReloadSettingsEnv (D10). subagentModels is NOT an env var — the CLI
//      reads it from settings.json through its own settings cache, which the
//      chokidar changeDetector refreshes within ~1s of an atomic write. Calling
//      ReloadSettingsEnv here would be a no-op at best and would re-import
//      unrelated env keys at worst. The checkbox entry and the four model
//      twins ARE env vars, but the no-reload still holds: sessionDae re-reads
//      settings.json in its own process and overrides spawn-time env
//      (protocol.mjs documents this exact mechanism for the
//      CLAUDE_CODE_NO_FLICKER sibling), so a server-side reload adds nothing
//      for the CLI sessions this key targets.
//   2. WriteAtomic_ / WriteFile_ / CreateBackupRoot_ are reached through the
//      CanonSyncInternal namespace object at call time rather than destructured
//      at module load, so the write seam stays observable to the per-test
//      swap idiom (third-party-auth-api.test.mjs:139).
//
// A family whose value is empty means「这一格没值」— and per D3 (只写不删) an
// empty slot is「不动」: the file key and its env twin stay exactly as they
// were, neither added nor deleted. A non-empty slot writes BOTH channels (the
// file key and its env twin — dual-write spec §4.3); the four model slots are
// write-only (never a delete); the one deletion this page still owns is the
// auto-mode checkbox's own env entry (CLAUDE_CODE_AUTO_MODE_SERVER). An
// all-empty payload is therefore a no-op on the model slots, not a "remove
// everything" gesture.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { _Internal as CanonSyncInternal } from "./client-configs-apply.mjs";
import { PatchSettingsJson_, HasControlChar_ } from "./settings-file.mjs";

const CLAUDE_SUBDIR = ".claude";
const SETTINGS_FILENAME = "settings.json";

/** The families the picker offers, in display order. */
export const SUBAGENT_FAMILIES = ["opus", "sonnet", "haiku"];

/**
 * 槽位 → env 双胞胎键名（spec §4.1 唯一真相表）。
 * 读侧兜底、写侧双写、process.env 镜像三处共用这一份，避免三套硬编码键名。
 */
export const MODEL_ENV_KEYS = Object.freeze({
  main_model: "ANTHROPIC_MODEL",
  opus: "ANTHROPIC_DEFAULT_OPUS_MODEL",
  sonnet: "ANTHROPIC_DEFAULT_SONNET_MODEL",
  haiku: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
});

/** 四个键的列表（SyncModelEnvToProcess_ 遍历用；顺序无关）。 */
export const MODEL_ENV_KEY_LIST = Object.freeze(Object.values(MODEL_ENV_KEYS));

/**
 * 有效值 = 文件键 || env 双胞胎（文件键优先，spec §4.2）。
 * 非字符串一律按缺省处理；不 trim（字节忠实，客户端保存时才 trim）。
 */
export function EffectiveModelValue_(file_value, env_value) {
  const file = typeof file_value === "string" ? file_value : "";
  if (file) return file;
  return typeof env_value === "string" ? env_value : "";
}

/** Longest model id we will persist — guards against pasted junk. */
export const MODEL_ID_MAX = 512;

/**
 * The settings.json top-level key this page owns for the per-model default
 * thinking effort (spec 2026-12-10 §3.1): `{ "<model_id>": "<effort_tier>" }`.
 * Web-only — the CLI's settings schema root is `.passthrough()`, so an unknown
 * key is neither rejected nor dropped by any CLI session.
 */
export const MODEL_DEFAULT_EFFORT_KEY = "modelDefaultEffort";

/** Longest effort value we will persist (tier names are short; guards junk). */
export const EFFORT_VALUE_MAX = 64;

/**
 * The usable `modelDefaultEffort` map inside a parsed settings.json.
 * Only non-blank string → non-blank string entries survive; keys and values
 * are returned VERBATIM (no trim, no tier judgement) so a hand-written future
 * tier stays visible and survives the next save. A missing / non-object key
 * degrades to `{}`.
 */
function ModelDefaultEffortMapFromParsed_(parsed) {
  const stored = parsed?.[MODEL_DEFAULT_EFFORT_KEY];
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const map = {};
  for (const [model, effort] of Object.entries(stored)) {
    if (typeof model !== "string" || model.trim() === "") continue;
    if (typeof effort !== "string" || effort.trim() === "") continue;
    map[model] = effort;
  }
  return map;
}

/**
 * Tolerant read of the per-model default effort map (spec 2026-12-10 §3.1).
 * NEVER throws: a missing file, an unparseable file, or a non-object key all
 * degrade to `{}` — session creation must not fail because a settings file is
 * broken.
 */
export function ReadModelDefaultEffortMap_(home_dir) {
  try {
    const read = ReadSettings_(SettingsPath_(home_dir));
    if (!read.ok) return {};
    return ModelDefaultEffortMapFromParsed_(read.parsed);
  } catch {
    return {};
  }
}

/**
 * Validate a POST payload's `model_default_effort` field (spec 2026-12-10 §3.2).
 *
 *   undefined            → `{ ok:true, map: undefined }` — 「不动」, the key is
 *                          left exactly as it was on disk.
 *   plain object         → `{ ok:true, map }` — the whole key is REPLACED by
 *                          this map (an empty map deletes the key). Keys and
 *                          values are trimmed; NO tier whitelist here — an
 *                          unknown tier is preserved, and whether it takes
 *                          effect is decided by the resolution chain.
 *   anything else, or an entry whose key/value is not a non-blank string
 *   within the length caps → `{ ok:false, error }` (400, nothing written).
 */
export function ValidateModelDefaultEffort_(value) {
  if (value === undefined) return { ok: true, map: undefined };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "model_default_effort must be an object of model id -> effort" };
  }
  const map = {};
  for (const [model, effort] of Object.entries(value)) {
    if (typeof model !== "string") {
      return { ok: false, error: "model_default_effort keys must be string model ids" };
    }
    if (typeof effort !== "string") {
      return { ok: false, error: `model_default_effort["${model}"] must be a string effort tier` };
    }
    const trimmed_model = model.trim();
    const trimmed_effort = effort.trim();
    if (trimmed_model === "") {
      return { ok: false, error: "model_default_effort keys must be non-empty model ids" };
    }
    if (trimmed_effort === "") {
      return { ok: false, error: `model_default_effort["${trimmed_model}"] must be a non-empty effort tier` };
    }
    if (trimmed_model.length > MODEL_ID_MAX) {
      return { ok: false, error: `model_default_effort model id exceeds ${MODEL_ID_MAX} characters` };
    }
    if (trimmed_effort.length > EFFORT_VALUE_MAX) {
      return { ok: false, error: `model_default_effort effort exceeds ${EFFORT_VALUE_MAX} characters` };
    }
    // 值校验（spec 2026-12-15 §3.5）：模型 id 形状的键与值拒绝控制字符 ——
    // ANSI 残渣 / NUL / 粘贴脏数据进 settings.json 会让 CLI 解析出错。
    if (HasControlChar_(trimmed_model)) {
      return { ok: false, error: "model_default_effort model id must not contain control characters" };
    }
    if (HasControlChar_(trimmed_effort)) {
      return { ok: false, error: `model_default_effort["${trimmed_model}"] effort must not contain control characters` };
    }
    map[trimmed_model] = trimmed_effort;
  }
  return { ok: true, map };
}

/**
 * The settings.json env entry the「屏蔽 auto mode server」checkbox owns:
 * checked writes "0", unchecked deletes the entry (absence of a setting =
 * the CLI default). That checked/unchecked pair is what keeps THIS entry free
 * of residue — the model slots are write-only per D3 (empty =「不动」, never a
 * delete), so the checkbox entry is the only deletion this page still owns.
 */
export const AUTO_MODE_SERVER_ENV_KEY = "CLAUDE_CODE_AUTO_MODE_SERVER";
const AUTO_MODE_SERVER_BLOCKED_VALUE = "0";

/**
 * Whether a parsed settings.json says the auto mode server is blocked —
 * strictly env.CLAUDE_CODE_AUTO_MODE_SERVER === "0" (trimmed). Anything else
 * (absent, "1", a non-string) is not blocked.
 */
function AutoModeServerBlocked_(parsed) {
  const env = parsed?.env;
  if (!env || typeof env !== "object" || Array.isArray(env)) return false;
  const value = env[AUTO_MODE_SERVER_ENV_KEY];
  return typeof value === "string" && value.trim() === AUTO_MODE_SERVER_BLOCKED_VALUE;
}

function SettingsPath_(home_dir) {
  return join(home_dir, CLAUDE_SUBDIR, SETTINGS_FILENAME);
}

/**
 * Parse settings.json into a plain object.
 *
 * Returns `{ ok:true, parsed, raw }` where `raw` is null when the file is
 * absent, or `{ ok:false, error }` when the file exists but does not parse.
 * A file that parses to a non-object (array, string, null) degrades to `{}`
 * — same tolerance as key-settings-projection.mjs:59.
 */
function ReadSettings_(settings_path) {
  let raw = null;
  try {
    if (existsSync(settings_path)) raw = readFileSync(settings_path);
  } catch (err) {
    return { ok: false, error: `failed to read ${settings_path}: ${err?.message || err}` };
  }
  if (raw === null) return { ok: true, parsed: {}, raw: null };

  let parsed;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch (err) {
    return { ok: false, error: `failed to parse ${settings_path}: ${err?.message || err}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) parsed = {};
  return { ok: true, parsed, raw };
}

/**
 * Current per-family picks, every family present, absent ones as "", plus the
 * top-level `model` key as main_model.
 *
 * Each slot's value is the EFFECTIVE value (dual-write spec §4.2): the file
 * key when it holds a non-empty string, otherwise the env twin
 * (env.ANTHROPIC_MODEL / env.ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL),
 * otherwise "". The response shape is unchanged — the client needs no adapter.
 *
 * Unknown keys inside subagentModels (a family the CLI understands but this
 * picker does not, or a typo) are ignored rather than echoed — the picker only
 * speaks for the three families it renders, and echoing a key it cannot show
 * would make the next save silently drop it.
 *
 * @param {string} home_dir
 * @returns {{ok:true, models:Record<string,string>, main_model:string, auto_mode_server_blocked:boolean,
 *            settings_path:string, settings_exists:boolean}
 *          |{ok:false, error:string, settings_path:string}}
 */
export function ReadSubagentModels_(home_dir) {
  const settings_path = SettingsPath_(home_dir);
  const read = ReadSettings_(settings_path);
  if (!read.ok) return { ok: false, error: read.error, settings_path };

  const stored = read.parsed.subagentModels;
  const usable = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  // env 兜底（spec §4.2）：文件键缺失/空串时用 env 双胞胎。env 块非普通对象
  // ⇒ 视作没有双胞胎（不猜垃圾里的值）。
  const env_block =
    read.parsed.env && typeof read.parsed.env === "object" && !Array.isArray(read.parsed.env)
      ? read.parsed.env
      : {};
  const models = {};
  for (const family of SUBAGENT_FAMILIES) {
    models[family] = EffectiveModelValue_(usable[family], env_block[MODEL_ENV_KEYS[family]]);
  }
  const main_model = EffectiveModelValue_(read.parsed.model, env_block[MODEL_ENV_KEYS.main_model]);
  // settings_exists (2026-10-18): raw is null iff the file is absent — the
  //「模型」page turns a missing file into the invalid-model prompt on every
  // left-column dropdown (the user asked for an explicit re-select nudge
  // instead of a silent all-未设置 display).
  return {
    ok: true,
    models,
    main_model,
    auto_mode_server_blocked: AutoModeServerBlocked_(read.parsed),
    model_default_effort: ModelDefaultEffortMapFromParsed_(read.parsed),
    settings_path,
    settings_exists: read.raw !== null,
  };
}

/**
 * Validate a picker payload into trimmed per-family values plus the main
 * model's write value.
 *
 * Only strings are accepted — an array / object / number means a client bug or
 * a hand-rolled request, and guessing at it would risk writing nonsense into
 * the file every CLI session reads. Missing or empty families are「不动」
 * (D3): the file's existing value is kept — neither written nor deleted.
 *
 * @returns {{ok:true, models:Record<string,string>, main_model:string|undefined,
 *            auto_mode_server_blocked:boolean|undefined}
 *          |{ok:false, error:string}}
 */
export function ValidateSubagentModels_(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "body must be an object of family -> model id" };
  }
  const models = {};
  for (const family of SUBAGENT_FAMILIES) {
    const value = payload[family];
    if (value === undefined || value === null) {
      models[family] = "";
      continue;
    }
    if (typeof value !== "string") {
      return { ok: false, error: `${family} must be a string model id` };
    }
    const trimmed = value.trim();
    if (trimmed.length > MODEL_ID_MAX) {
      return { ok: false, error: `${family} model id exceeds ${MODEL_ID_MAX} characters` };
    }
    // 值校验（spec 2026-12-15 §3.5）：模型 id 形状拒绝控制字符。
    if (HasControlChar_(trimmed)) {
      return { ok: false, error: `${family} model id must not contain control characters` };
    }
    models[family] = trimmed;
  }
  // Main model (D3 只写不删): absent =「不动」, "" =「不动」(an empty slot is
  // never a delete), non-empty = write. The payload field is absent-or-string;
  // an explicit null is a client bug and is refused rather than guessed at.
  let main_model;
  if (payload.model !== undefined) {
    if (typeof payload.model !== "string") {
      return { ok: false, error: "model must be a string model id" };
    }
    main_model = payload.model.trim();
    if (main_model.length > MODEL_ID_MAX) {
      return { ok: false, error: `model id exceeds ${MODEL_ID_MAX} characters` };
    }
    if (HasControlChar_(main_model)) {
      return { ok: false, error: "model id must not contain control characters" };
    }
  }
  // The「屏蔽 auto mode server」checkbox is tri-state of its own: absent =
  // leave the env entry alone, true = set it to "0", false = delete it. A
  // non-boolean (explicit null included) is a client bug or a hand-rolled
  // request — refuse rather than guess (§5.1 posture).
  let auto_mode_server_blocked;
  if (payload.auto_mode_server_blocked !== undefined) {
    if (typeof payload.auto_mode_server_blocked !== "boolean") {
      return { ok: false, error: "auto_mode_server_blocked must be a boolean" };
    }
    auto_mode_server_blocked = payload.auto_mode_server_blocked;
  }
  return { ok: true, models, main_model, auto_mode_server_blocked };
}

/**
 * Merge the validated picks into settings.json, touching no other key.
 *
 * A non-empty slot writes BOTH channels: the file key and its env twin
 * (dual-write spec §4.3) — one env object built once, carrying the twin
 * writes and the auto-mode checkbox's entry together.
 *
 * Backup first (CreateBackupRoot_ -> <home>/.canon/backups/login-<ts>/
 * claude-code/settings.json, same shape as the key projection), then
 * WriteAtomic_ 0600 so a crash mid-write cannot leave a half file — the
 * 铁律 case here is that settings.json is what every CLI session reads at
 * startup, so a truncated file would break every new session, not just
 * subagents.
 *
 * NEVER throws: an unparseable existing file returns { ok:false } with the
 * original bytes untouched.
 *
 * @param {string} home_dir
 * @param {Record<string,string>} models - validated, trimmed.
 * @param {string|undefined} main_model - validated, trimmed; undefined / "" =
 *        leave the top-level `model` key alone (D3 只写不删), non-empty = set it.
 * @param {boolean|undefined} auto_mode_server_blocked - validated; undefined =
 *        leave the env entry alone, true = set env.CLAUDE_CODE_AUTO_MODE_SERVER
 *        to "0", false = delete the entry (and an emptied `env` key itself).
 * @param {Record<string,string>|undefined} model_default_effort - validated;
 *        undefined = leave the `modelDefaultEffort` key alone, {} = delete it,
 *        non-empty = replace the whole key (spec 2026-12-10 §3.2).
 * @returns {{ok:true, models:Record<string,string>, main_model:string, auto_mode_server_blocked:boolean,
 *            model_default_effort:Record<string,string>, settings_path:string, backup_path?:string}
 *          |{ok:false, error:string, settings_path:string}}
 */
export async function WriteSubagentModels_(home_dir, models, main_model, auto_mode_server_blocked, model_default_effort) {
  const settings_path = SettingsPath_(home_dir);
  /** @type {{next: Record<string, any>, next_key: Record<string, any>}|null} */
  let written_state = null;
  const result = await PatchSettingsJson_({
    path: settings_path,
    backup: { home_dir, subdir: "claude-code" },
    patch: (parsed) => {
      // Start from whatever is on disk so a family this picker does not render
      // survives, then apply the picks: a non-empty value sets the family, an
      // empty value leaves it exactly as it was (D3 只写不删 — an empty slot means
      //「不动」, never "delete").
      const prior = parsed.subagentModels;
      const next_key = prior && typeof prior === "object" && !Array.isArray(prior)
        ? { ...prior }
        : {};
      for (const family of SUBAGENT_FAMILIES) {
        // 空串 = 这一格没值 = 原样保留，不写也不删（D3：只写不删）。
        if (models[family]) next_key[family] = models[family];
      }

      // Every top-level key spread through verbatim; only subagentModels, model,
      // and the env block's model twins + checkbox entry move. main_model merges
      // independently of the families (§5.3); so does the env entry.
      const next = { ...parsed };
      // 主模型与族同语义：缺省 / 空串 = 不动，非空 = 写（D3 取消「空串 = 删除」）。
      if (main_model) next.model = main_model;
      // --- env 块单一构建规则（dual-write spec §4.3）---
      //
      // 三分支，一条 env 只构建一次：
      //   规则 1 —— 既无非空模型槽、auto-mode 字段又缺省 ⇒ env 一概不碰
      //              （不创建、不替换；「all-empty 不动垃圾」契约）。
      //   规则 2 —— 有模型槽要写 ⇒ env_obj 构建一次，四条双胞胎腿与 auto-mode
      //              两腿全部作用于它（两条腿各自从 parsed.env 起一份 ⇒
      //              「取消勾选 + 同次写模型」会把刚删掉的键复活，S15）。
      //   规则 3 —— 仅 auto-mode 动作 ⇒ 沿用既有语义分支（勾选写 "0"；取消
      //              删键，删空则连 env 一起删），不进规则 2 的流水线
      //              （「unchecked 不碰垃圾」契约原样成立）。
      const has_model_slot = SUBAGENT_FAMILIES.some((f) => !!models[f]) || !!main_model;
      const env_is_plain =
        !!parsed.env && typeof parsed.env === "object" && !Array.isArray(parsed.env);
      if (has_model_slot) {
        // 规则 2：一个 env_obj 承载全部写入（必有双胞胎写入 ⇒ 非空 ⇒ 不会产生空壳）。
        const env_obj = env_is_plain ? { ...parsed.env } : {};
        for (const family of SUBAGENT_FAMILIES) {
          if (models[family]) env_obj[MODEL_ENV_KEYS[family]] = models[family];
        }
        if (main_model) env_obj[MODEL_ENV_KEYS.main_model] = main_model;
        if (auto_mode_server_blocked === true) env_obj[AUTO_MODE_SERVER_ENV_KEY] = AUTO_MODE_SERVER_BLOCKED_VALUE;
        else if (auto_mode_server_blocked === false) delete env_obj[AUTO_MODE_SERVER_ENV_KEY];
        next.env = env_obj;
      } else if (auto_mode_server_blocked !== undefined) {
        // 规则 3：仅 auto-mode 动作 → 既有语义分支原样保留。
        if (auto_mode_server_blocked) {
          const prior_env = env_is_plain ? { ...parsed.env } : {};
          prior_env[AUTO_MODE_SERVER_ENV_KEY] = AUTO_MODE_SERVER_BLOCKED_VALUE;
          next.env = prior_env;
        } else if (env_is_plain) {
          const trimmed_env = { ...parsed.env };
          delete trimmed_env[AUTO_MODE_SERVER_ENV_KEY];
          if (Object.keys(trimmed_env).length === 0) delete next.env;
          else next.env = trimmed_env;
        }
      }
      // 规则 1：无模型槽 + auto-mode 缺省 ⇒ env 不创建不替换。
      if (Object.keys(next_key).length === 0) delete next.subagentModels;
      else next.subagentModels = next_key;

      // --- modelDefaultEffort（spec 2026-12-10 §3.2）---
      // 与模型槽 / env 三规则完全正交的三态：undefined = 不动，空对象 = 删除该键，
      // 非空 = 整体替换（映射语义，不是「只写不删」—— 用户删条目必须真的删掉）。
      if (model_default_effort !== undefined) {
        if (Object.keys(model_default_effort).length === 0) delete next[MODEL_DEFAULT_EFFORT_KEY];
        else next[MODEL_DEFAULT_EFFORT_KEY] = { ...model_default_effort };
      }

      written_state = { next, next_key };
      return next;
    },
  });

  if (!result.ok) return { ok: false, error: result.error, settings_path };
  if (!written_state) return { ok: false, error: "internal: patch never ran", settings_path };
  const { next, next_key } = written_state;

  // Symmetric backfill from the WRITTEN state, and it must be the EFFECTIVE
  // value (file key || env twin) — same algorithm as the read side
  // (spec §4.3 回填段). A slot whose file key is missing but whose env twin
  // exists still carries a value; backfilling the bare file key would report
  // "" and make the client drop the value it just showed.
  const next_env =
    next.env && typeof next.env === "object" && !Array.isArray(next.env) ? next.env : {};
  const written_models = {};
  for (const family of SUBAGENT_FAMILIES) {
    written_models[family] = EffectiveModelValue_(next_key[family], next_env[MODEL_ENV_KEYS[family]]);
  }
  const written_main_model = EffectiveModelValue_(next.model, next_env[MODEL_ENV_KEYS.main_model]);
  return {
    ok: true,
    models: written_models,
    main_model: written_main_model,
    auto_mode_server_blocked: AutoModeServerBlocked_(next), // symmetric backfill from the written state
    model_default_effort: ModelDefaultEffortMapFromParsed_(next), // symmetric backfill from the written state
    settings_path,
    ...(result.backup_path ? { backup_path: result.backup_path } : {}),
  };
}

/**
 * 把 settings.json 的 env 块里本页管的四个模型键镜像进服务端 process.env
 * （spec §4.4）：文件里有 → 设；文件里没有 → 删。只碰这四个键。
 *
 * 边界（不可放宽）：
 *  - 只在「文件存在且解析成功」时执行；缺失/不可解析 → 一律不动（无法判断真相）。
 *  - 不在启动路径上调用（只在保存成功后由路由调用），不会静默清掉部署环境注入的值。
 *  - 不复用 ReloadSettingsEnv（那只覆盖不删，且会无差别覆盖全部 env 键）。
 *
 * @param {string} home_dir
 * @returns {number} 实际改动（设置或删除）的键数。
 */
export function SyncModelEnvToProcess_(home_dir) {
  let read;
  try {
    read = ReadSettings_(SettingsPath_(home_dir));
  } catch {
    return 0;
  }
  if (!read.ok) return 0;              // 不可解析 → 不动
  if (read.raw === null) return 0;    // 文件不存在 → 不动
  const env = read.parsed.env;
  const plain = env && typeof env === "object" && !Array.isArray(env) ? env : {};
  let changed = 0;
  for (const key of MODEL_ENV_KEY_LIST) {
    const value = typeof plain[key] === "string" ? plain[key] : undefined;
    if (value === undefined) {
      if (key in process.env) {
        delete process.env[key];
        changed++;
      }
    } else if (process.env[key] !== value) {
      process.env[key] = value;
      changed++;
    }
  }
  return changed;
}

/**
 * The credentials a freshly spawned CLI session would inherit, read from the
 * same settings.json env the picker just wrote.
 *
 * The probe has to use exactly these — probing with a different base URL or
 * key than the CLI will use would answer a question nobody asked. Returns
 * null when either half is missing, which means "nothing to probe against".
 *
 * AUTH_TOKEN is preferred over API_KEY because the CLI's auth chain resolves
 * it first (auth-api.mjs:407-425 scavenger comment).
 *
 * @returns {{base_url:string, key:string}|null}
 */
export function ReadProbeCredentials_(home_dir) {
  const read = ReadSettings_(SettingsPath_(home_dir));
  if (!read.ok) return null;
  const env = read.parsed.env;
  if (!env || typeof env !== "object" || Array.isArray(env)) return null;
  const base_url = typeof env.ANTHROPIC_BASE_URL === "string" ? env.ANTHROPIC_BASE_URL.trim() : "";
  const token = typeof env.ANTHROPIC_AUTH_TOKEN === "string" ? env.ANTHROPIC_AUTH_TOKEN.trim() : "";
  const api_key = typeof env.ANTHROPIC_API_KEY === "string" ? env.ANTHROPIC_API_KEY.trim() : "";
  const key = token || api_key;
  if (!base_url || !key) return null;
  return { base_url: base_url.replace(/\/+$/, ""), key };
}

// ReadEnvOverrides_ removed (2026-10-18 user decision, superseding
// subagent-model-config D13 / model-selection-card D7): the「模型」page no
// longer renders env-override banners — the dropdown initial values already
// read back from the same settings file the picker writes, and a persistent
// banner above the selects only level-shifts the selects and the 保存 buttons
// down. The GET /api/subagent-models `env_overrides` field went with it.

export const _Internal = { ReadSettings_, SettingsPath_ };
