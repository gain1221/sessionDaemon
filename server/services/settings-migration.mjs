// web/server/services/settings-migration.mjs
//
// One-shot, boot-time convergence of ~/.claude/settings.json
// (spec 2026-10-21-settings-boot-migration-design.md).
//
// Root cause (spec §2): the CLI resolves the main model as
//   env.ANTHROPIC_MODEL > settings.model
// and the opus/sonnet/haiku families from
//   env.ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL   (no file-key fallback)
// so a stale env twin silently overrides what the 模型 page shows. Same
// story for the endpoint: env.ANTHROPIC_BASE_URL stuck on legacy-gateway.sessiondae.invalid
// is not in the health gate's expected set => the machine is judged
// unhealthy forever.
//
// Three rules, all write-only (spec I4 只写不删):
//   R1  top-level `model` (non-empty string)      -> env.ANTHROPIC_MODEL
//   R2  subagentModels.<family> (non-empty string) -> env.ANTHROPIC_DEFAULT_<FAMILY>_MODEL
//   R3  env.ANTHROPIC_BASE_URL host == legacy-gateway.sessiondae.invalid -> https://litellm.sessiondae.invalid
//
// Plus the endpoint's two copies (spec §3.1): pi's ~/.pi/agent/models.json
// provider entries and the ~/.sessionDae/local-provider-credential.json
// snapshot.
//
// NEVER throws: every failure degrades to {ok:false, error} + console.warn.
// settings.json is what every CLI session reads at startup, so writes go
// through canon-sync-apply's backup + atomic-0600 primitives — a half
// written file would break every new session, not just this migration.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { _Internal as CanonSyncInternal } from "./client-configs-apply.mjs";
import { PatchSettingsJson_ } from "./settings-file.mjs";
import { MODEL_ENV_KEYS, SUBAGENT_FAMILIES } from "./subagent-models-projection.mjs";

const CLAUDE_SUBDIR = ".claude";
const SETTINGS_FILENAME = "settings.json";
const PI_SUBDIR = ".pi";
const PI_AGENT_SUBDIR = "agent";
const PI_MODELS_FILENAME = "models.json";
const LOCAL_PROVIDER_FILENAME = "local-provider-credential.json";
const MARKER_FILENAME = "settings-migration.json";
const WEB_DATA_SUBDIR = ".sessionDae";

/** The pre-2026-10-20 gateway host we normalize away (spec §3, R3). */
export const LEGACY_ANTHROPIC_BASE_URL_HOST = "legacy-gateway.sessiondae.invalid";
/**
 * The canonical projection value (spec §3): no trailing slash, no path.
 * Legacy-gateway normalization target. Deliberately NOT the new projection
 * value (bifrost): this boot migration only rewrites the pre-2026-10-20
 * legacy-gateway.sessiondae.invalid host, and existing machines are not migrated by the
 * bifrost cutover (spec §5 "存量不迁").
 */
export const TARGET_ANTHROPIC_BASE_URL = "https://litellm.sessiondae.invalid";

// MODEL_ENV_KEYS / SUBAGENT_FAMILIES are the single source of truth for the
// four model slots and their env twins (R1/R2); CanonSyncInternal provides
// the backup + atomic write primitives for the two non-settings legs; the
// settings.json leg goes through PatchSettingsJson_ (lock + 锁内重读 +
// deep-equal 零写盘 + 原子写重试).

function IsPlainObject_(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function SettingsPath_(home_dir) { return join(home_dir, CLAUDE_SUBDIR, SETTINGS_FILENAME); }
function PiModelsPath_(home_dir) { return join(home_dir, PI_SUBDIR, PI_AGENT_SUBDIR, PI_MODELS_FILENAME); }
function LocalProviderPath_(data_dir) { return join(data_dir, LOCAL_PROVIDER_FILENAME); }
function MarkerPath_(data_dir) { return join(data_dir, MARKER_FILENAME); }

/** A leg that had nothing to do (file absent) — not a failure. */
function skippedOutcome_(path) {
  return { ok: true, path, status: "skipped", changed: false };
}

/**
 * @typedef {Object} MigrationFileOutcome
 * @property {boolean} ok       - false only on a real failure (existing but unreadable/unparseable)
 * @property {string}  path     - absolute path
 * @property {"applied"|"unchanged"|"skipped"|"failed"} status
 * @property {boolean} changed  - bytes actually rewritten
 * @property {string[]} [categories] - logical change ids: "model_env_twin" | "endpoint"
 * @property {string[]} [mirrored] - env keys mirrored into process.env (settings leg only)
 * @property {string}  [error]
 *
 * @typedef {Object} SettingsMigrationReport
 * @property {boolean} ok             - every attempted operation succeeded
 * @property {boolean} skipped         - true when the version gate short-circuited the run
 * @property {string}  version         - the version the gate compared against ("unknown" when unresolvable)
 * @property {string[]} changed        - logical change ids across all three legs
 * @property {string[]} changed_keys   - env keys rewritten in settings.json
 * @property {string[]} mirrored_keys  - env keys mirrored into process.env
 * @property {string[]} files_written  - absolute paths actually written (incl. the marker)
 * @property {MigrationFileOutcome} settings
 * @property {MigrationFileOutcome} pi_models
 * @property {MigrationFileOutcome} local_provider
 * @property {{path:string, written:boolean, error?:string}} marker
 * @property {string} [error]
 */

/**
 * Host match, not string equality (spec §3): covers http/https, paths,
 * trailing slashes, ports. A value that does not parse as a URL is left
 * alone (garbage in ⇒ don't guess).
 */
function IsLegacyBaseUrlHost_(value) {
  if (typeof value !== "string" || value === "") return false;
  try {
    return new URL(value).hostname === LEGACY_ANTHROPIC_BASE_URL_HOST;
  } catch {
    return false;
  }
}

/**
 * Compute the next env block from the parsed settings object.
 *
 * ONE env object, built once (spec §4.1) — three rules write into it, the
 * caller writes it once. Rules:
 *   R1  top-level `model` (non-empty string)      -> env.ANTHROPIC_MODEL
 *   R2  subagentModels.<family> (non-empty string) -> env.ANTHROPIC_DEFAULT_<FAMILY>_MODEL
 *   R3  env.ANTHROPIC_BASE_URL host == legacy-gateway.sessiondae.invalid -> https://litellm.sessiondae.invalid
 *
 * R1/R2 收敛（spec 2026-12-15 §3.2）：**twin 缺失不补** —— 只有 twin 已经存在
 * 且与文件键冲突时才对齐（冲突属我们自己的漂移：四个 twin 由模型页 dual-write
 * 托管）。发明一个用户没选过的值等于替用户做主。
 * CLI 侧兜底已核对（sessionDae/src/utils/model/model.ts）：
 * `getDefault{Opus,Sonnet,Haiku}Model()` 在 env twin 缺失时回落
 * `getModelStrings().*` 内置族默认；主模型解析链是
 * env.ANTHROPIC_MODEL > settings.model，文件键仍生效。
 *
 * A file key that is absent / empty / not a string means「这一格没值」⇒ the
 * slot is left exactly as it was (spec §3: 缺文件键就不动 — deleting the
 * twin would lose the user's value, writing one would invent a value the
 * user never picked).
 *
 * @param {Record<string, any>} parsed
 * @returns {{env: Record<string, any>, changes: Array<{key:string, old:any, new:string}>, categories: string[]}}
 */
function BuildNextEnv_(parsed) {
  const prior_env = IsPlainObject_(parsed.env) ? parsed.env : {};  // 坏形状 ⇒ 视作空对象
  const env = { ...prior_env };
  const changes = [];
  const categories = [];

  // R1 — 主模型文件键 → env 双胞胎（仅 twin 已存在且冲突时对齐）。
  const main_model = parsed.model;
  if (typeof main_model === "string" && main_model !== "") {
    const key = MODEL_ENV_KEYS.main_model;                       // "ANTHROPIC_MODEL"
    if (key in prior_env && prior_env[key] !== main_model) {
      changes.push({ key, old: prior_env[key], new: main_model });
      categories.push("model_env_twin");
      env[key] = main_model;
    }
  }

  // R2 — 三族文件键 → env 双胞胎（同 R1：仅冲突才对齐）。
  const families = IsPlainObject_(parsed.subagentModels) ? parsed.subagentModels : {};
  for (const family of SUBAGENT_FAMILIES) {                     // ["opus","sonnet","haiku"]
    const value = families[family];
    if (typeof value !== "string" || value === "") continue;
    const key = MODEL_ENV_KEYS[family];                          // "ANTHROPIC_DEFAULT_OPUS_MODEL" 等
    if (key in prior_env && prior_env[key] !== value) {
      changes.push({ key, old: prior_env[key], new: value });
      categories.push("model_env_twin");
      env[key] = value;
    }
  }

  // R3 — endpoint 归一：host 命中 legacy-gateway.sessiondae.invalid 才换。
  // 目标值 TARGET_ANTHROPIC_BASE_URL = litellm（历史网关，非 bifrost 投影值；
  // 见常量注释——存量机器不迁移）。token 不动。
  const base_url = prior_env.ANTHROPIC_BASE_URL;
  if (typeof base_url === "string" && IsLegacyBaseUrlHost_(base_url)) {
    changes.push({ key: "ANTHROPIC_BASE_URL", old: base_url, new: TARGET_ANTHROPIC_BASE_URL });
    categories.push("endpoint");
    env.ANTHROPIC_BASE_URL = TARGET_ANTHROPIC_BASE_URL;
  }

  return { env, changes, categories };
}

/**
 * Targeted mirror into process.env (spec §4.2).
 *
 * NOT ReloadSettingsEnv — that one overwrites unconditionally and would let
 * settings.json stomp the install dir's .env (which start.sh sources as the
 * authoritative config source).
 *
 * We mirror ONLY the keys this migration actually rewrote, and ONLY when
 * process.env still holds that key's PRE-migration value — i.e. "this value
 * came from settings.json, so it moves with the file". A value injected by
 * .env / shell rc is left alone.
 *
 * `old === undefined` means the key was absent from the file's env block;
 * `process.env[key] === undefined` then means nobody provided it ⇒ filling it
 * is the same fill-missing semantics LoadSettingsEnv uses.
 *
 * @param {Array<{key:string, old:any, new:string}>} changes
 * @returns {string[]} the keys actually mirrored
 */
function ApplyEnvMirror_(changes) {
  const mirrored = [];
  for (const c of changes) {
    const old_str = c.old === undefined ? undefined : String(c.old);
    if (process.env[c.key] !== old_str) continue;
    process.env[c.key] = String(c.new);
    mirrored.push(c.key);
  }
  return mirrored;
}

/**
 * Leg 1 — ~/.claude/settings.json.
 *
 * Read + parse + degrade contract (t-2), the R1/R2 model env twins + R3
 * endpoint rule (t-3/t-4), and the write contract (t-5):
 *   - absent            -> skipped (nothing to do)
 *   - unreadable        -> failed
 *   - unparseable / not a plain object / env not an object -> failed, bytes untouched
 *   - parsed, 无规则命中 -> unchanged (文件字节不变,零写入)
 *   - parsed, env 有差异 -> 备份原字节 + 原子写 {...parsed, env}（保留原 mode）
 *
 * 写盘走统一原语 `PatchSettingsJson_`（spec 2026-12-15 §3.1）：跨进程锁 +
 * 锁内重读 + 深度相等零写盘 + 原子写重试（绝不回落非原子直写）。`changes` /
 * `categories` 在锁内重读之后才算 —— 报告与实际落盘内容同源。
 *
 * 写盘成功后做定向 process.env 镜像(spec §4.2,见 ApplyEnvMirror_):只有
 * process.env 里仍等于该键迁移前旧值的键才跟着走,别的来源(.env / shell)
 * 注入的值不动。
 *
 * @param {string} home_dir
 * @returns {Promise<MigrationFileOutcome>}
 */
async function MigrateSettingsJson_(home_dir) {
  const settings_path = SettingsPath_(home_dir);
  if (!existsSync(settings_path)) return skippedOutcome_(settings_path);

  let changes = [];
  let categories = [];
  const result = await PatchSettingsJson_({
    path: settings_path,
    backup: { home_dir, subdir: "claude-code" },
    patch: (current) => {
      const built = BuildNextEnv_(current);
      changes = built.changes;
      categories = built.categories;
      // 顶层键原样保留,只换 env 块。
      return { ...current, env: built.env };
    },
  });

  if (!result.ok) {
    const error = result.error;
    console.warn(`[settings-migration] settings.json not written: ${error}`);
    return { ok: false, path: settings_path, status: "failed", changed: false, error };
  }
  if (!result.written) {
    return { ok: true, path: settings_path, status: "unchanged", changed: false };
  }

  // 定向 process.env 镜像(spec §4.2):写在写盘之后 —— 只在 applied 路径发生。
  const mirrored = ApplyEnvMirror_(changes);
  return {
    ok: true, path: settings_path, status: "applied", changed: true,
    backup_path: result.backup_path, changes, categories, mirrored,
  };
}

/**
 * Leg 2 — pi's ~/.pi/agent/models.json (endpoint copy).
 *
 * pi resolves its provider by baseUrl SUBSTRING (pi-models-sync.mjs's
 * FindSharedProvider matches "sessionDae" / "legacy-gateway.sessiondae.invalid" anywhere inside the
 * URL), so the entry key is not necessarily "sessionDae" — we iterate EVERY entry
 * under `providers` and match on the URL HOST, never on the key name.
 *
 * The write keeps the field it read (baseUrl, or the snake base_url when that
 * is the field present) so we never invent a second key, and it keeps every
 * other field of the entry. No change ⇒ no write ⇒ the file bytes are
 * untouched (spec §3.1's invariant, same as settings.json).
 *
 * @param {string} home_dir
 * @returns {MigrationFileOutcome}
 */
function MigratePiModels_(home_dir) {
  const models_path = PiModelsPath_(home_dir);
  const outcome = { ok: true, path: models_path, status: "skipped", changed: false };
  if (!existsSync(models_path)) return outcome;

  let raw = null;
  try {
    raw = readFileSync(models_path);
  } catch (err) {
    const error = `failed to read ${models_path}: ${err?.message || err}`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch (err) {
    const error = `failed to parse ${models_path}: ${err?.message || err}`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  if (!IsPlainObject_(parsed)) {
    const error = `${models_path} is not a JSON object`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  // providers 缺失 / 不是普通对象 ⇒ 视作没有 provider(没有可归一的条目)。
  const providers = IsPlainObject_(parsed.providers) ? parsed.providers : {};
  const next_providers = { ...providers };
  let changed = false;
  for (const [key, entry] of Object.entries(providers)) {
    if (!IsPlainObject_(entry)) continue;
    // 字段名以「读到的那一个」为准:baseUrl 保持 baseUrl,base_url 保持 base_url,
    // 绝不凭空造第二个键。
    const field = typeof entry.baseUrl === "string" ? "baseUrl"
      : (typeof entry.base_url === "string" ? "base_url" : null);
    if (!field) continue;
    if (!IsLegacyBaseUrlHost_(entry[field])) continue;
    next_providers[key] = { ...entry, [field]: TARGET_ANTHROPIC_BASE_URL };
    changed = true;
  }

  // 没有实际改动 ⇒ 不写盘 ⇒ 文件字节不变。
  if (!changed) return { ...outcome, status: "unchanged" };

  try {
    // 落盘格式与 pi-models-sync.mjs 一致:Tab 缩进 + 尾换行。
    // 顶层键原样保留,只换 providers 块。
    const bytes = Buffer.from(
      JSON.stringify({ ...parsed, providers: next_providers }, null, "\t") + "\n",
      "utf8",
    );
    CanonSyncInternal.WriteAtomic_(models_path, bytes, 0o600);
  } catch (err) {
    const error = `failed to write ${models_path}: ${err?.message || err}`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  return { ok: true, path: models_path, status: "applied", changed: true, categories: ["endpoint"] };
}

/**
 * Leg 3 — ~/.sessionDae/local-provider-credential.json (endpoint copy).
 *
 * IN-PLACE patch of the `base_url` field only. We deliberately do NOT call
 * LocalProviderCredentialStore.Write() — that drops unknown fields and
 * refreshes `applied_at`, i.e. it would forge a fresh local-provider login.
 *
 * The snapshot is what the 设置页 shows in local-provider mode, so leaving it
 * on claude while the effective endpoint is litellm is another
 * 「页面显示 A、实际 B」.
 *
 * @param {string} data_dir
 * @returns {MigrationFileOutcome}
 */
function MigrateLocalProviderSnapshot_(data_dir) {
  const path = LocalProviderPath_(data_dir);
  const outcome = { ok: true, path, status: "skipped", changed: false };

  let raw = null;
  try {
    if (!existsSync(path)) return outcome;
    raw = readFileSync(path);
  } catch (err) {
    const error = `failed to read ${path}: ${err?.message || err}`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch (err) {
    const error = `failed to parse ${path}: ${err?.message || err}`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  if (!IsPlainObject_(parsed)) {
    const error = `${path} is not a JSON object`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  // 只归一 base_url:非字符串 / 非 claude host ⇒ 不动(文件字节不变)。
  const base_url = parsed.base_url;
  if (typeof base_url !== "string" || !IsLegacyBaseUrlHost_(base_url)) {
    return { ...outcome, status: "unchanged" };
  }

  try {
    // 其余字段(schema_version / applied_at / 扩展字段)原样保留 —— 不调用
    // store 的 Write(),它会丢未知字段并刷新 applied_at(伪造一次新登录)。
    const next = { ...parsed, base_url: TARGET_ANTHROPIC_BASE_URL };
    // 落盘格式跟 store 的 AtomicWriteJson_ 一致:2 空格缩进、无尾换行。
    const bytes = Buffer.from(JSON.stringify(next, null, 2), "utf8");
    CanonSyncInternal.WriteAtomic_(path, bytes, 0o600);
  } catch (err) {
    const error = `failed to write ${path}: ${err?.message || err}`;
    console.warn(`[settings-migration] ${error}`);
    return { ...outcome, ok: false, status: "failed", error };
  }

  return { ok: true, path, status: "applied", changed: true, categories: ["endpoint"] };
}

/**
 * Read the marker's version. Any unusable marker (absent / unparseable /
 * no version field) reads as null ⇒ the gate runs (safe re-run, idempotent).
 *
 * @param {string} marker_path
 * @returns {string|null} the version recorded in the marker, or null
 */
function ReadMarkerVersion_(marker_path) {
  try {
    if (!existsSync(marker_path)) return null;
    const parsed = JSON.parse(readFileSync(marker_path, "utf-8"));
    if (!IsPlainObject_(parsed)) return null;
    return typeof parsed.version === "string" && parsed.version !== "" ? parsed.version : null;
  } catch {
    return null;
  }
}

/**
 * One-shot settings convergence (spec §4.1).
 *
 * @param {object} args
 * @param {string} args.home_dir - the canonical home (settings.json + pi config live under it)
 * @param {string} [args.data_dir] - <home>/.sessionDae (marker + local-provider snapshot)
 * @param {string} [args.version] - the suite version the gate compares against
 * @returns {Promise<SettingsMigrationReport>}
 */
export async function RunSettingsMigration_({ home_dir, data_dir, version } = {}) {
  const home = (typeof home_dir === "string" && home_dir) ? home_dir : homedir();
  const data = (typeof data_dir === "string" && data_dir) ? data_dir : join(home, WEB_DATA_SUBDIR);
  const ver = (typeof version === "string" && version) ? version : "unknown";
  const marker_path = MarkerPath_(data);

  const empty = {
    ok: true, skipped: false, version: ver,
    changed: [], changed_keys: [], mirrored_keys: [], files_written: [],
    results: {
      settings: skippedOutcome_(SettingsPath_(home)),
      pi_models: skippedOutcome_(PiModelsPath_(home)),
      local_provider: skippedOutcome_(LocalProviderPath_(data)),
    },
    marker: { path: marker_path, written: false },
  };

  // 版本闸门(spec §4.4):标记缺失,或标记里的 version ≠ 当前 suite 版本 ⇒ 跑一趟。
  // version 解析不出来时是普通闸门值("unknown"):跑一趟后写 version:"unknown",
  // 此后不再重复;等真的 VERSION 出现(值变了)⇒ 再跑一趟。不会退化成「每次启动都跑」。
  if (ReadMarkerVersion_(marker_path) === ver) {
    return {
      ok: true, skipped: true, version: ver,
      changed: [], changed_keys: [], mirrored_keys: [], files_written: [],
      results: {
        settings: skippedOutcome_(SettingsPath_(home)),
        pi_models: skippedOutcome_(PiModelsPath_(home)),
        local_provider: skippedOutcome_(LocalProviderPath_(data)),
      },
      marker: { path: marker_path, written: false },
    };
  }

  try {
    // 三条腿互相独立(spec §4.4):一条失败不阻断其余两条。
    const settings = await MigrateSettingsJson_(home);
    const pi_models = MigratePiModels_(home);
    const local_provider = MigrateLocalProviderSnapshot_(data);

    const changed = [];
    const changed_keys = [];
    const mirrored_keys = [];
    const files_written = [];
    for (const leg of [settings, pi_models, local_provider]) {
      for (const c of leg.categories || []) if (!changed.includes(c)) changed.push(c);
      if (leg.status === "applied") files_written.push(leg.path);
    }
    for (const c of settings.changes || []) changed_keys.push(c.key);
    for (const k of settings.mirrored || []) mirrored_keys.push(k);

    // 标记的写入条件(spec §4.4):只有 settings.json 存在且成功处理完(无论有没有
    // 实际改动)才写标记。缺失 / 不可解析 ⇒ 不写 ⇒ 下次启动重试(不把「没做」记成「做过了」)。
    let marker_written = false;
    let marker_error;
    if (settings.status === "applied" || settings.status === "unchanged") {
      try {
        const marker_bytes = Buffer.from(
          JSON.stringify({ version: ver, applied_at: new Date().toISOString(), changed }, null, 2) + "\n",
          "utf8",
        );
        CanonSyncInternal.WriteAtomic_(marker_path, marker_bytes, 0o600);
        marker_written = true;
        files_written.push(marker_path);
      } catch (err) {
        // 标记写失败不是迁移失败(spec §4.4):只 warn,不影响本次跑的 ok。
        marker_error = `failed to write marker: ${err?.message || err}`;
        console.warn(`[settings-migration] ${marker_error}`);
      }
    }

    const first_error = [settings, pi_models, local_provider].find((l) => l.error)?.error;
    return {
      ...empty,
      ok: settings.ok && pi_models.ok && local_provider.ok,
      changed,
      changed_keys,
      mirrored_keys,
      files_written,
      results: { settings, pi_models, local_provider },
      marker: {
        path: marker_path,
        written: marker_written,
        ...(marker_error ? { error: marker_error } : {}),
      },
      ...(first_error ? { error: first_error } : {}),
    };
  } catch (err) {
    // NEVER throws(spec §4.1):任何异常降级成 {ok:false,error} + console.warn。
    console.warn(`[settings-migration] failed: ${err?.message || err}`);
    return { ...empty, ok: false, error: String(err?.message || err) };
  }
}
