// sessionDae/server/services/local-claude-config.mjs
//
// Claude 配置文件（~/.claude/settings.json）的只读解析器与旧本地配置服务。
// 注意：本地模式运行时已改用应用自有配置文件（见 local-config.mjs）；本模块现在主要作为
// 「读取 Claude 配置」的导入源解析器（ImportConfigFromClaude 复用 ReadLocalClaudeConfig），
// 以及既有工具/测试的底层读取器。本地模式启动与运行均不再调用本模块读取配置。
//
// 职责：
//   - 只读解析 <home>/.claude/settings.json 的 env：ANTHROPIC_BASE_URL（必填）、
//     ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY（凭据，分离保存）、以及模型相关字段
//     （ANTHROPIC_MODEL、ANTHROPIC_DEFAULT_{HAIKU,SONNET,OPUS,FABLE}_MODEL(_NAME)）。
//   - 由模型字段合成回退模型列表（网关 /v1/models 不可用时前端下拉框仍可用）。
//   - 把配置投影到 process.env（只管理自己的键，负责清理已消失的受管键）。
//   - 监听文件变化（chokidar 监听目录 + 文件名过滤，覆盖 ccswitch/编辑器的原子替换），
//     防抖后刷新并向订阅者广播；半写入的无效 JSON 被忽略，保留上一次有效配置。
//
// 边界（铁律）：
//   - 绝不修改/回写 settings.json（ccswitch 是它的唯一写入方）。
//   - 绝不把完整密钥写入日志或响应；对外只允许 MaskKey_ 之后的尾号。
//   - 读取失败不抛异常，一律返回 { ok:false, error:<code> }。
//
// 依赖方向：只依赖 node 内置模块与 chokidar（本地配置的专用依赖），
// 不依赖 provider / auth-api，避免循环依赖。

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as chokidar from "chokidar";

// 错误码（auth-api / 前端按这些字符串分支，改动需同步前端）
export const LOCAL_CONFIG_MISSING = "LOCAL_CONFIG_MISSING";                 // 文件不存在 / 不可读
export const LOCAL_CONFIG_INVALID = "LOCAL_CONFIG_INVALID";                 // 非法 JSON / 顶层不是对象
export const LOCAL_CONFIG_MISSING_BASE_URL = "LOCAL_CONFIG_MISSING_BASE_URL"; // 缺 env.ANTHROPIC_BASE_URL

// 模型相关环境变量（配置里的模型提示 / 需要透传给 PTY 的键）。
// 顺序即「主模型 → 默认族」的优先级，与 CLI 的解析顺序
// (env.ANTHROPIC_MODEL > settings.model) 保持一致。
export const MODEL_FAMILIES = Object.freeze(["FABLE", "OPUS", "SONNET", "HAIKU"]);
export const MODEL_ENV_KEYS = Object.freeze([
  "ANTHROPIC_MODEL",
  "ANTHROPIC_MODEL_NAME",
  ...MODEL_FAMILIES.flatMap((f) => [
    `ANTHROPIC_DEFAULT_${f}_MODEL`,
    `ANTHROPIC_DEFAULT_${f}_MODEL_NAME`,
  ]),
]);
/** 受管环境键：ApplyLocalConfigToEnv 负责写入 / 更新的全部键。 */
export const MANAGED_ENV_KEYS = Object.freeze([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  ...MODEL_ENV_KEYS,
]);

const WATCH_DEBOUNCE_MS = 150;
const WATCH_RETRY_MS = 500;
const AWAIT_WRITE_STABILITY_MS = 200;
const AWAIT_WRITE_POLL_MS = 50;

function IsPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function NonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : "";
}

/**
 * 脱敏密钥，仅用于展示与日志：`sk-7ab0…c14c` 形式。
 * 短串只保留尾部 2 位；空串返回空串。
 */
export function MaskKey_(key) {
  const raw = typeof key === "string" ? key : "";
  if (!raw) return "";
  if (raw.length <= 8) return `…${raw.slice(-2)}`;
  return `${raw.slice(0, 4)}…${raw.slice(-4)}`;
}

/** 解析配置文件路径：显式覆盖 > SESSIONDAE_CLAUDE_SETTINGS > <home>/.claude/settings.json。 */
export function ResolveClaudeSettingsPath(home_dir, override = "") {
  const explicit = NonEmptyString(override) || NonEmptyString(process.env.SESSIONDAE_CLAUDE_SETTINGS);
  if (explicit) return explicit;
  return join(home_dir || homedir(), ".claude", "settings.json");
}

/** 去掉 `[1M]` / `[1m]` 这类模型 id 后缀，得到可读显示名。 */
function DisplayNameFor_(id, name_hint) {
  const hint = NonEmptyString(name_hint);
  if (hint) return hint;
  return String(id).replace(/\[[0-9]+[mkMK]\]$/, "");
}

/**
 * 从配置 env + 顶层 model 合成去重模型列表（保序）。
 * 返回 [{ id, display_name, provider: "local" }]。
 */
export function SynthesizeModelsFromConfig_(parsed) {
  const env = IsPlainObject(parsed?.env) ? parsed.env : {};
  const models = [];
  const seen = new Set();
  const add = (id_raw, name_hint) => {
    const id = NonEmptyString(id_raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    models.push({ id, display_name: DisplayNameFor_(id, name_hint), provider: "local" });
  };
  // 1) 主模型（env.ANTHROPIC_MODEL）—— 与 CLI 的 env > settings.model 优先级一致
  add(env.ANTHROPIC_MODEL, env.ANTHROPIC_MODEL_NAME);
  // 2) 各默认族（FABLE/OPUS/SONNET/HAIKU）
  for (const family of MODEL_FAMILIES) {
    add(env[`ANTHROPIC_DEFAULT_${family}_MODEL`], env[`ANTHROPIC_DEFAULT_${family}_MODEL_NAME`]);
  }
  // 3) 顶层 settings.model 仅作为兜底提示（env 中没有任何模型字段时）
  if (models.length === 0 && typeof parsed?.model === "string" && parsed.model.trim()) {
    add(parsed.model, "");
  }
  return models;
}

/**
 * 从已解析的 JSON 对象构造归一化配置快照。
 * 返回 { ok:true, ... } 或 { ok:false, path, error }。
 */
function NormalizeConfig_(parsed, path) {
  if (!IsPlainObject(parsed)) return { ok: false, path, error: LOCAL_CONFIG_INVALID };
  const env = IsPlainObject(parsed.env) ? parsed.env : {};
  const base_url_raw = NonEmptyString(env.ANTHROPIC_BASE_URL);
  if (!base_url_raw) return { ok: false, path, error: LOCAL_CONFIG_MISSING_BASE_URL };
  const base_url = base_url_raw.replace(/\/+$/, "");
  const auth_token = typeof env.ANTHROPIC_AUTH_TOKEN === "string" ? env.ANTHROPIC_AUTH_TOKEN.trim() : "";
  const api_key = typeof env.ANTHROPIC_API_KEY === "string" ? env.ANTHROPIC_API_KEY.trim() : "";
  const token = auth_token || api_key || "";

  const model_envs = {};
  for (const key of MODEL_ENV_KEYS) {
    const val = typeof env[key] === "string" ? env[key].trim() : "";
    if (val) model_envs[key] = val;
  }
  const model_defaults = {};
  for (const family of MODEL_FAMILIES) {
    model_defaults[family.toLowerCase()] = model_envs[`ANTHROPIC_DEFAULT_${family}_MODEL`] || "";
  }

  return {
    ok: true,
    path,
    base_url,
    auth_token,
    api_key,
    token,
    has_token: token.length > 0,
    model: model_envs.ANTHROPIC_MODEL || "",
    model_defaults,
    model_envs,
    models: SynthesizeModelsFromConfig_(parsed),
  };
}

/**
 * 读取并归一化配置文件。永不抛出。
 *
 * @param {string} file_path  settings.json 的绝对路径
 * @returns {object} 成功: { ok:true, path, base_url, auth_token, api_key, token, has_token,
 *                           model, model_defaults, model_envs, models, mtime_ms }
 *                   失败: { ok:false, path, error: LOCAL_CONFIG_* }
 */
export function ReadLocalClaudeConfig(file_path) {
  const path = file_path || ResolveClaudeSettingsPath(homedir());
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { ok: false, path, error: LOCAL_CONFIG_MISSING };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, path, error: LOCAL_CONFIG_INVALID };
  }
  const snap = NormalizeConfig_(parsed, path);
  if (!snap.ok) return snap;
  try { snap.mtime_ms = statSync(path).mtimeMs; } catch { snap.mtime_ms = 0; }
  return snap;
}

/**
 * 按「有哪个发哪个」构造网关请求头：
 *   - Authorization: Bearer  — 仅当存在 ANTHROPIC_AUTH_TOKEN；
 *   - x-api-key             — API_KEY，缺省时回落到 AUTH_TOKEN（Anthropic 兼容网关
 *                             通常只认 x-api-key；既有实现也是两头发同一个 token）。
 */
export function BuildAuthHeaders_(snapshot) {
  const headers = {};
  if (snapshot?.auth_token) headers.Authorization = `Bearer ${snapshot.auth_token}`;
  const api_key = snapshot?.api_key || snapshot?.auth_token || "";
  if (api_key) headers["x-api-key"] = api_key;
  return headers;
}

/**
 * 把本地配置投影到环境对象（默认 process.env）。
 * 只触碰 MANAGED_ENV_KEYS；配置里消失的受管键会被删除（避免旧模型名残留）。
 *
 * @param {object} snapshot  成功读取的快照（!ok 时直接返回，不改 env）
 * @param {Record<string,string|undefined>} env  目标环境对象
 * @param {Set<string>} managed_keys  调用方持有的受管键集合（会被原地更新）
 * @returns {Set<string>} managed_keys
 */
export function ApplyLocalConfigToEnv(snapshot, env = process.env, managed_keys = new Set()) {
  if (!snapshot || snapshot.ok !== true) return managed_keys;
  const desired = {
    ANTHROPIC_BASE_URL: snapshot.base_url || "",
    ANTHROPIC_AUTH_TOKEN: snapshot.auth_token || "",
    ANTHROPIC_API_KEY: snapshot.api_key || "",
    ...(snapshot.model_envs || {}),
  };
  for (const key of MANAGED_ENV_KEYS) {
    const val = typeof desired[key] === "string" ? desired[key] : "";
    if (val) {
      env[key] = val;
      managed_keys.add(key);
    } else if (managed_keys.has(key)) {
      delete env[key];
      managed_keys.delete(key);
    }
  }
  return managed_keys;
}

/** 判断两个成功快照的内容是否等价（用于变更去重）。 */
function SnapshotFingerprint_(snap) {
  if (!snap || snap.ok !== true) return "";
  return JSON.stringify({
    base_url: snap.base_url,
    auth_token: snap.auth_token,
    api_key: snap.api_key,
    model_envs: snap.model_envs,
  });
}

/**
 * 本地 Claude 配置服务：持有当前快照、负责热更新与订阅。
 *
 * @param {object} opts
 * @param {string} opts.home_dir          用户 home（解析默认路径用）
 * @param {string} [opts.file_path]       显式配置文件路径
 * @param {object} [opts.env]             环境对象（默认 process.env；测试可注入）
 * @param {boolean} [opts.watch]          是否启动文件监听（默认 true；测试可关）
 * @param {object} [opts.log]             日志接口 { log, warn }（默认 console）
 * @param {Set<string>} [opts.managed_keys] 复用 boot 期的受管键账本（可选）
 */
export function CreateLocalClaudeConfigService({
  home_dir,
  file_path,
  env = process.env,
  watch = true,
  log = console,
  managed_keys: initial_managed_keys,
} = {}) {
  const resolved_path = file_path || ResolveClaudeSettingsPath(home_dir);
  const managed_keys = initial_managed_keys instanceof Set ? initial_managed_keys : new Set();
  const listeners = new Set();
  let last_good = null;          // 最后一次成功读取的快照
  let last_error = null;         // 最近一次读取失败的错误码
  let last_attempt_failed = false;
  let watcher = null;
  let debounce_timer = null;
  let retry_timer = null;
  let started = false;

  /** 当前有效快照：优先最后一次成功结果；从未成功过则返回错误快照。永不返回 null。 */
  function Snapshot() {
    if (last_good) return last_good;
    return { ok: false, path: resolved_path, error: last_error || LOCAL_CONFIG_MISSING };
  }

  /** 最近一次读取错误码（null = 最近一次成功）。 */
  function LastError() {
    return last_error;
  }

  /**
   * 重新读取配置文件。
   * 成功 → 更新 last_good，返回 { ok:true, changed, snapshot, prev }；
   * 失败 → 保留 last_good（供 provider 继续使用），记录 last_error，返回 { ok:false, error }。
   */
  function Refresh() {
    const prev = last_good;
    const result = ReadLocalClaudeConfig(resolved_path);
    if (!result.ok) {
      last_error = result.error;
      last_attempt_failed = true;
      return { ok: false, error: result.error, path: resolved_path };
    }
    last_good = result;
    last_error = null;
    last_attempt_failed = false;
    const changed = SnapshotFingerprint_(prev) !== SnapshotFingerprint_(result);
    return { ok: true, changed, snapshot: result, prev };
  }

  /** 把当前快照投影到 env（只有成功快照才生效）。 */
  function ApplyEnv() {
    if (!last_good) return managed_keys;
    return ApplyLocalConfigToEnv(last_good, env, managed_keys);
  }

  function Emit_(snapshot, prev) {
    for (const fn of listeners) {
      try { fn(snapshot, prev); } catch (err) { log.warn?.(`[local-claude-config] listener error: ${err?.message || err}`); }
    }
  }

  /** 监听触发的刷新：成功且内容变化 → ApplyEnv + 广播；失败 → 保留旧快照并稍后重试一次。 */
  function HandleWatchEvent_() {
    const res = Refresh();
    if (!res.ok) {
      // 半写入 / 原子替换间隙：忽略本次，稍后重试一次（期间保留旧快照）
      if (retry_timer) clearTimeout(retry_timer);
      retry_timer = setTimeout(() => {
        retry_timer = null;
        const retry = Refresh();
        if (retry.ok && retry.changed) {
          ApplyEnv();
          log.log?.(`[local-claude-config] reloaded after retry: ${resolved_path} (base=${last_good.base_url})`);
          Emit_(last_good, retry.prev);
        }
      }, WATCH_RETRY_MS);
      retry_timer.unref?.();
      return;
    }
    if (!res.changed) return;
    ApplyEnv();
    log.log?.(`[local-claude-config] reloaded: ${resolved_path} (base=${last_good.base_url}, models=${last_good.models.length})`);
    Emit_(last_good, res.prev);
  }

  function ScheduleRefresh_() {
    if (debounce_timer) clearTimeout(debounce_timer);
    debounce_timer = setTimeout(() => {
      debounce_timer = null;
      HandleWatchEvent_();
    }, WATCH_DEBOUNCE_MS);
    debounce_timer.unref?.();
  }

  /** 启动文件监听（监听所在目录 + 文件名过滤，覆盖原子替换 rename）。 */
  function Start() {
    if (started || watch === false) return;
    started = true;
    const watch_fn = typeof chokidar.watch === "function" ? chokidar.watch : chokidar.default?.watch;
    if (typeof watch_fn !== "function") {
      log.warn?.("[local-claude-config] chokidar.watch unavailable — hot reload disabled");
      return;
    }
    const dir = dirname(resolved_path);
    const base = basename(resolved_path);
    try {
      watcher = watch_fn(dir, {
        depth: 0,
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: AWAIT_WRITE_STABILITY_MS, pollInterval: AWAIT_WRITE_POLL_MS },
      });
      watcher.on("all", (_event, changed_path) => {
        if (typeof changed_path !== "string") return;
        if (basename(changed_path) !== base) return;
        ScheduleRefresh_();
      });
      watcher.on("error", (err) => {
        log.warn?.(`[local-claude-config] watcher error: ${err?.message || err}`);
      });
    } catch (err) {
      watcher = null;
      log.warn?.(`[local-claude-config] watcher start failed: ${err?.message || err}`);
    }
  }

  /** 停止监听与定时器。 */
  function Stop() {
    started = false;
    if (debounce_timer) { clearTimeout(debounce_timer); debounce_timer = null; }
    if (retry_timer) { clearTimeout(retry_timer); retry_timer = null; }
    if (watcher) {
      try { watcher.close(); } catch { /* best-effort */ }
      watcher = null;
    }
  }

  /** 订阅变更（仅内容变化且成功后触发）。返回取消订阅函数。 */
  function Subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    FilePath: () => resolved_path,
    Snapshot,
    LastError,
    Refresh,
    ApplyEnv,
    Start,
    Stop,
    Subscribe,
    ManagedKeys: () => managed_keys,
    IsStarted: () => started,
  };
}

export const _Internal = {
  NormalizeConfig_,
  SnapshotFingerprint_,
  DisplayNameFor_,
  WATCH_DEBOUNCE_MS,
  WATCH_RETRY_MS,
};
