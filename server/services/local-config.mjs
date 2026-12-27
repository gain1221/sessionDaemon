// sessionDae/server/services/local-config.mjs
//
// 应用自有配置文件（默认 ~/.sessiondae/.sedae-config.yaml）的读取、写入、热更新与导入。
//
// 本地模式（SESSIONDAE_AUTH_MODE=local，默认）现在只认这份自有配置：
//   - 启动/运行都不再自动读取 ~/.claude/settings.json；Claude / Codex 的配置只在用户
//     主动选择「读取 Claude 配置 / 读取 Codex 配置」时被导入一次，写入自有配置文件；
//   - 文件不存在时服务端照常启动，由前端登录门展示三种配置方式（读取 Claude 配置 /
//     读取 Codex 配置 / 手动填写 URL 与 API Key）；
//   - 配置变化（手动编辑或页面保存）经 chokidar 监听后热更新 env / provider / 模型；
//   - 对外响应只暴露脱敏密钥（MaskKey_），绝不返回完整 api_key。
//   - 读取同时兼容 YAML 与 JSON（旧 config.json 内容仍可读）；写入按文件扩展名选择格式：
//     .yaml / .yml 写 YAML，其余（如显式 SESSIONDAE_CONFIG=.../config.json）写 JSON。
//
// 配置格式（~/.sessiondae/.sedae-config.yaml）：
//   version: 1
//   source: manual            # manual | claude | codex
//   base_url: https://api.deepseek.com/anthropic
//   api_key: sk-...
//   model: deepseek-v4-flash  # 可选：默认模型
//   models:                   # 可选：离线回退模型列表
//     - deepseek-v4-flash
//   updated_at: 2026-12-27T...
//
// 依赖方向：只依赖 node 内置模块、chokidar、local-config-yaml.mjs 与 local-claude-config.mjs。

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as chokidar from "chokidar";
import { ParseYaml_, StringifyYaml_ } from "./local-config-yaml.mjs";
import {
  ReadLocalClaudeConfig,
  ResolveClaudeSettingsPath,
  ApplyLocalConfigToEnv,
  BuildAuthHeaders_,
  MaskKey_,
  MANAGED_ENV_KEYS,
  LOCAL_CONFIG_MISSING,
  LOCAL_CONFIG_INVALID,
  LOCAL_CONFIG_MISSING_BASE_URL,
} from "./local-claude-config.mjs";

export {
  ApplyLocalConfigToEnv,
  BuildAuthHeaders_,
  MaskKey_,
  MANAGED_ENV_KEYS,
  LOCAL_CONFIG_MISSING,
  LOCAL_CONFIG_INVALID,
  LOCAL_CONFIG_MISSING_BASE_URL,
};

export const LOCAL_CONFIG_VERSION = 1;
export const LOCAL_CONFIG_FILENAME = ".sedae-config.yaml";
export const LOCAL_CONFIG_DIRNAME = ".sessiondae";

// 导入来源错误码
export const CODEX_CONFIG_MISSING = "CODEX_CONFIG_MISSING";
export const CODEX_CONFIG_INVALID = "CODEX_CONFIG_INVALID";
export const CODEX_CONFIG_MISSING_BASE_URL = "CODEX_CONFIG_MISSING_BASE_URL";
export const CODEX_CONFIG_MISSING_API_KEY = "CODEX_CONFIG_MISSING_API_KEY";
export const CLAUDE_CONFIG_MISSING = "CLAUDE_CONFIG_MISSING";
export const CLAUDE_CONFIG_INVALID = "CLAUDE_CONFIG_INVALID";
export const CLAUDE_CONFIG_MISSING_BASE_URL = "CLAUDE_CONFIG_MISSING_BASE_URL";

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

function DisplayNameFor_(id) {
  return String(id).replace(/\[[0-9]+[mkMK]\]$/, "");
}

function IsHttpUrl_(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 解析自有配置文件路径：
 *   SESSIONDAE_CONFIG > <SESSIONDAE_WEB_DATA_DIR>/.sedae-config.yaml
 *   > <home>/.sessiondae/.sedae-config.yaml。
 */
export function ResolveLocalConfigPath({ app_root, home_dir, data_dir, env = process.env } = {}) {
  const explicit = NonEmptyString(env?.SESSIONDAE_CONFIG);
  if (explicit) return resolve(explicit);
  const explicit_data = NonEmptyString(data_dir) || NonEmptyString(env?.SESSIONDAE_WEB_DATA_DIR);
  if (explicit_data) return resolve(explicit_data, LOCAL_CONFIG_FILENAME);
  const home = NonEmptyString(home_dir)
    || NonEmptyString(env?.HOME)
    || NonEmptyString(env?.USERPROFILE)
    || homedir();
  return resolve(home, LOCAL_CONFIG_DIRNAME, LOCAL_CONFIG_FILENAME);
}

/** 旧版默认配置路径（<app_root>/config.json），仅用于一次性迁移/只读回退。 */
export function LegacyLocalConfigPath({ app_root } = {}) {
  return resolve(app_root || process.cwd(), "config.json");
}

function ParseLocalConfigText_(raw) {
  const text = String(raw ?? "").replace(/^\uFEFF/, "").trim();
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (IsPlainObject(parsed)) return parsed;
    } catch { /* fall through to YAML parser */ }
  }
  try {
    const parsed = ParseYaml_(raw);
    return IsPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 从配置里的 models 列表 + 主 model 合成去重模型列表 [{id, display_name, provider:"local"}]。 */
export function SynthesizeModelsFromOwnConfig_(config) {
  const ids = [];
  const seen = new Set();
  const add = (raw) => {
    const id = NonEmptyString(raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  if (Array.isArray(config?.models)) {
    for (const item of config.models) {
      if (typeof item === "string") add(item);
      else if (item && typeof item === "object" && typeof item.id === "string") add(item.id);
    }
  }
  add(config?.model);
  return ids.map((id) => ({ id, display_name: DisplayNameFor_(id), provider: "local" }));
}

/**
 * 归一化自有配置对象。成功返回与旧本地快照兼容的形状：
 * { ok:true, path, source, base_url, auth_token, api_key, token, has_token, model,
 *   model_defaults, model_envs, models, updated_at, mtime_ms }
 */
export function NormalizeOwnConfig_(parsed, path) {
  if (!IsPlainObject(parsed)) return { ok: false, path, error: LOCAL_CONFIG_INVALID };
  const base_url_raw = NonEmptyString(parsed.base_url);
  if (!base_url_raw) return { ok: false, path, error: LOCAL_CONFIG_MISSING_BASE_URL };
  if (!IsHttpUrl_(base_url_raw)) return { ok: false, path, error: LOCAL_CONFIG_INVALID };
  const base_url = base_url_raw.replace(/\/+$/, "");
  const api_key = typeof parsed.api_key === "string" ? parsed.api_key.trim() : "";
  const model = typeof parsed.model === "string" ? parsed.model.trim() : "";
  const source = typeof parsed.source === "string" && parsed.source.trim() ? parsed.source.trim() : "manual";
  const models = SynthesizeModelsFromOwnConfig_(parsed);
  return {
    ok: true,
    path,
    version: Number.isFinite(Number(parsed.version)) ? Number(parsed.version) : LOCAL_CONFIG_VERSION,
    source,
    base_url,
    auth_token: api_key,
    api_key,
    token: api_key,
    has_token: api_key.length > 0,
    model,
    model_defaults: {},
    model_envs: model ? { ANTHROPIC_MODEL: model } : {},
    models,
    updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : "",
    mtime_ms: 0,
  };
}

/** 读取并归一化自有配置文件（YAML 或 JSON）。永不抛出。 */
export function ReadLocalConfig(file_path) {
  const path = file_path || ResolveLocalConfigPath({});
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { ok: false, path, error: LOCAL_CONFIG_MISSING };
  }
  const parsed = ParseLocalConfigText_(raw);
  if (!parsed) return { ok: false, path, error: LOCAL_CONFIG_INVALID };
  const snap = NormalizeOwnConfig_(parsed, path);
  if (!snap.ok) return snap;
  try { snap.mtime_ms = statSync(path).mtimeMs; } catch { snap.mtime_ms = 0; }
  return snap;
}

/**
 * 写入自有配置文件（原子替换，0600）。字段非法时返回 {ok:false, code, path}，不落盘。
 * @param {string} file_path
 * @param {{ base_url: string, api_key?: string, model?: string, models?: string[], source?: string }} data
 */
export function WriteLocalConfig(file_path, data) {
  const path = resolve(file_path);
  const candidate = {
    version: LOCAL_CONFIG_VERSION,
    source: typeof data?.source === "string" && data.source.trim() ? data.source.trim() : "manual",
    base_url: typeof data?.base_url === "string" ? data.base_url.trim().replace(/\/+$/, "") : "",
    api_key: typeof data?.api_key === "string" ? data.api_key.trim() : "",
    ...(typeof data?.model === "string" && data.model.trim() ? { model: data.model.trim() } : {}),
    ...(Array.isArray(data?.models) && data.models.length > 0
      ? { models: [...new Set(data.models.map((m) => NonEmptyString(m)).filter(Boolean))] }
      : {}),
    updated_at: new Date().toISOString(),
  };
  const snap = NormalizeOwnConfig_(candidate, path);
  if (!snap.ok) return { ok: false, path, code: snap.error };
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const is_yaml = /\.(?:ya?ml)$/i.test(path);
    const body = is_yaml
      ? StringifyYaml_(candidate)
      : JSON.stringify(candidate, null, 2) + "\n";
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
    try { chmodSync(path, 0o600); } catch { /* Windows/best-effort */ }
  } catch (err) {
    return { ok: false, path, code: "LOCAL_CONFIG_WRITE_FAILED", message: err?.message || String(err) };
  }
  const fresh = ReadLocalConfig(path);
  return fresh.ok ? { ok: true, snapshot: fresh } : fresh;
}

/**
 * 把旧版 <app_root>/config.json 迁移到新的 YAML 配置文件（仅当目标不存在且源文件有效时）。
 * 不删除旧文件；调用方在需要时可自行清理。
 */
export function MigrateLegacyLocalConfigFile({ file_path, legacy_path, app_root } = {}) {
  const dest = resolve(file_path || ResolveLocalConfigPath({}));
  const src = resolve(legacy_path || LegacyLocalConfigPath({ app_root }));
  if (dest === src) return { migrated: false, reason: "same_path" };
  if (existsSync(dest)) return { migrated: false, reason: "dest_exists" };
  if (!existsSync(src)) return { migrated: false, reason: "legacy_missing" };
  const snap = ReadLocalConfig(src);
  if (!snap.ok) return { migrated: false, reason: "legacy_invalid", error: snap.error };
  const written = WriteLocalConfig(dest, {
    source: snap.source,
    base_url: snap.base_url,
    api_key: snap.api_key,
    model: snap.model,
    models: (snap.models || []).map((m) => m.id),
  });
  if (!written.ok) return { migrated: false, reason: "write_failed", error: written.code };
  return { migrated: true, from: src, to: dest, snapshot: written.snapshot };
}

// ---------------------------------------------------------------------------
// 导入来源：Claude 配置 / Codex 配置
// ---------------------------------------------------------------------------

/** 从 ~/.claude/settings.json 读取一次并转成自有配置字段。不修改 Claude 文件。 */
export function ImportConfigFromClaude({ home_dir, claude_settings_path } = {}) {
  const path = claude_settings_path || ResolveClaudeSettingsPath(home_dir || homedir());
  const snap = ReadLocalClaudeConfig(path);
  if (!snap.ok) {
    const code = snap.error === LOCAL_CONFIG_INVALID
      ? CLAUDE_CONFIG_INVALID
      : snap.error === LOCAL_CONFIG_MISSING_BASE_URL
        ? CLAUDE_CONFIG_MISSING_BASE_URL
        : CLAUDE_CONFIG_MISSING;
    const message = snap.error === LOCAL_CONFIG_INVALID
      ? `Claude 配置文件不是合法 JSON：${path}`
      : snap.error === LOCAL_CONFIG_MISSING_BASE_URL
        ? `Claude 配置缺少 env.ANTHROPIC_BASE_URL：${path}`
        : `未找到 Claude 配置文件：${path}`;
    return { ok: false, code, message, source_path: path };
  }
  return {
    ok: true,
    source_path: path,
    config: {
      source: "claude",
      base_url: snap.base_url,
      api_key: snap.token || "",
      model: snap.model || "",
      models: (snap.models || []).map((m) => m.id),
    },
  };
}

// ---- 极简 TOML 解析（只取 Codex config.toml 用到的字符串键） ----

function StripTomlComment_(line) {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (quote === '"' && c === "\\") { i++; continue; }
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function SplitTomlPath_(raw) {
  const parts = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (quote === '"' && c === "\\" && i + 1 < raw.length) { cur += raw[++i]; continue; }
      if (c === quote) { quote = ""; continue; }
      cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ".") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else {
      cur += c;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function ParseTomlStringValue_(raw) {
  const s = String(raw || "").trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
  return s;
}

function ParseCodexToml_(text) {
  const top = {};
  const providers = {};
  let section = null;
  for (const raw_line of String(text || "").split(/\r?\n/)) {
    const line = StripTomlComment_(raw_line).trim();
    if (!line) continue;
    if (line.startsWith("[[") && line.endsWith("]]")) { section = null; continue; }
    if (line.startsWith("[") && line.endsWith("]")) {
      const parts = SplitTomlPath_(line.slice(1, -1));
      if (parts[0] === "model_providers" && parts.length >= 2) {
        const id = parts.slice(1).join(".");
        if (!providers[id]) providers[id] = {};
        section = providers[id];
      } else {
        section = null;
      }
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const path = SplitTomlPath_(line.slice(0, eq));
    const key = path.join(".");
    if (!key) continue;
    const val = ParseTomlStringValue_(line.slice(eq + 1));
    if (section) section[key] = val;
    else top[key] = val;
  }
  return { top, providers };
}

/** 读取 ~/.codex/config.toml（及 auth.json / 环境变量）并转成自有配置字段。不修改 Codex 文件。 */
export function ImportConfigFromCodex({ home_dir, codex_home, env = process.env } = {}) {
  const home = home_dir || homedir();
  const dir = codex_home || NonEmptyString(env?.SESSIONDAE_CODEX_HOME) || NonEmptyString(env?.CODEX_HOME) || join(home, ".codex");
  const config_path = join(dir, "config.toml");
  const auth_path = join(dir, "auth.json");
  let raw;
  try {
    raw = readFileSync(config_path, "utf8");
  } catch {
    return { ok: false, code: CODEX_CONFIG_MISSING, message: `未找到 Codex 配置文件：${config_path}`, source_path: config_path };
  }
  let parsed;
  try {
    parsed = ParseCodexToml_(raw);
  } catch {
    return { ok: false, code: CODEX_CONFIG_INVALID, message: `无法解析 Codex 配置：${config_path}`, source_path: config_path };
  }
  const { top, providers } = parsed;
  const provider_id = NonEmptyString(top.model_provider)
    || (Object.keys(providers).length === 1 ? Object.keys(providers)[0] : "");
  const provider = provider_id ? providers[provider_id] : null;
  if (!provider) {
    return {
      ok: false,
      code: CODEX_CONFIG_MISSING_BASE_URL,
      message: `Codex 配置中没有自定义 model_providers 配置（${config_path}）；请手动填写 URL 和 API Key。`,
      source_path: config_path,
    };
  }
  const base_url_raw = NonEmptyString(provider.base_url ?? provider.baseUrl);
  if (!base_url_raw || !IsHttpUrl_(base_url_raw)) {
    return {
      ok: false,
      code: CODEX_CONFIG_MISSING_BASE_URL,
      message: `Codex 配置的 model_providers.${provider_id}.base_url 缺失或不是合法 URL（${config_path}）。`,
      source_path: config_path,
    };
  }
  let api_key = NonEmptyString(provider.experimental_bearer_token);
  const env_key = NonEmptyString(provider.env_key);
  if (!api_key && env_key) api_key = NonEmptyString(env?.[env_key]);
  if (!api_key) {
    try {
      const auth = JSON.parse(readFileSync(auth_path, "utf8"));
      if (IsPlainObject(auth)) {
        api_key = NonEmptyString(auth.OPENAI_API_KEY) || NonEmptyString(auth.api_key);
      }
    } catch { /* auth.json missing or not JSON */ }
  }
  if (!api_key) {
    return {
      ok: false,
      code: CODEX_CONFIG_MISSING_API_KEY,
      message: `Codex 配置中没有可用的 API Key（model_providers.${provider_id} 的 env_key / experimental_bearer_token 或 ${auth_path} 的 OPENAI_API_KEY）；请手动填写。`,
      source_path: config_path,
    };
  }
  const model = NonEmptyString(top.model);
  return {
    ok: true,
    source_path: config_path,
    config: {
      source: "codex",
      base_url: base_url_raw.replace(/\/+$/, ""),
      api_key,
      model,
      models: model ? [model] : [],
    },
  };
}

/** 导入入口：source = "claude" | "codex"。 */
export function ImportLocalConfigFrom(source, opts = {}) {
  if (source === "claude") return ImportConfigFromClaude(opts);
  if (source === "codex") return ImportConfigFromCodex(opts);
  return { ok: false, code: "IMPORT_UNKNOWN_SOURCE", message: `未知的配置来源：${source}` };
}

function SnapshotFingerprint_(snap) {
  if (!snap || snap.ok !== true) return "";
  return JSON.stringify({
    base_url: snap.base_url,
    api_key: snap.api_key,
    model: snap.model,
    model_envs: snap.model_envs,
    models: (snap.models || []).map((m) => m.id),
    source: snap.source,
  });
}

/**
 * 自有配置服务：持有当前快照、负责热更新与订阅。API 与旧的本地配置服务保持一致，
 * 便于 index.mjs / auth-api.mjs 复用同一套广播逻辑。
 */
export function CreateLocalConfigService({
  home_dir,
  file_path,
  env = process.env,
  watch = true,
  log = console,
  managed_keys: initial_managed_keys,
} = {}) {
  const resolved_path = resolve(file_path || ResolveLocalConfigPath({ home_dir, env }));
  const managed_keys = initial_managed_keys instanceof Set ? initial_managed_keys : new Set();
  const listeners = new Set();
  let last_good = null;
  let last_error = null;
  let watcher = null;
  let debounce_timer = null;
  let retry_timer = null;
  let started = false;

  function Snapshot() {
    if (last_good) return last_good;
    return { ok: false, path: resolved_path, error: last_error || LOCAL_CONFIG_MISSING };
  }
  function LastError() { return last_error; }

  function Refresh() {
    const prev = last_good;
    const result = ReadLocalConfig(resolved_path);
    if (!result.ok) {
      last_error = result.error;
      last_good = null;
      return { ok: false, error: result.error, path: resolved_path };
    }
    last_good = result;
    last_error = null;
    const changed = SnapshotFingerprint_(prev) !== SnapshotFingerprint_(result);
    return { ok: true, changed, snapshot: result, prev };
  }

  function ApplyEnv() {
    if (!last_good) return managed_keys;
    return ApplyLocalConfigToEnv(last_good, env, managed_keys);
  }

  function Emit_(snapshot, prev) {
    for (const fn of listeners) {
      try { fn(snapshot, prev); } catch (err) { log.warn?.(`[local-config] listener error: ${err?.message || err}`); }
    }
  }

  function HandleWatchEvent_() {
    const res = Refresh();
    if (!res.ok) {
      if (retry_timer) clearTimeout(retry_timer);
      retry_timer = setTimeout(() => {
        retry_timer = null;
        const retry = Refresh();
        if (retry.ok && retry.changed) {
          ApplyEnv();
          log.log?.(`[local-config] reloaded after retry: ${resolved_path} (base=${last_good.base_url})`);
          Emit_(last_good, retry.prev);
        }
      }, WATCH_RETRY_MS);
      retry_timer.unref?.();
      return;
    }
    if (!res.changed) return;
    ApplyEnv();
    log.log?.(`[local-config] reloaded: ${resolved_path} (base=${last_good.base_url}, models=${last_good.models.length})`);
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

  function Start() {
    if (started || watch === false) return;
    started = true;
    const watch_fn = typeof chokidar.watch === "function" ? chokidar.watch : chokidar.default?.watch;
    if (typeof watch_fn !== "function") {
      log.warn?.("[local-config] chokidar.watch unavailable — hot reload disabled");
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
        log.warn?.(`[local-config] watcher error: ${err?.message || err}`);
      });
    } catch (err) {
      watcher = null;
      log.warn?.(`[local-config] watcher start failed: ${err?.message || err}`);
    }
  }

  function Stop() {
    started = false;
    if (debounce_timer) { clearTimeout(debounce_timer); debounce_timer = null; }
    if (retry_timer) { clearTimeout(retry_timer); retry_timer = null; }
    if (watcher) {
      try { watcher.close(); } catch { /* best-effort */ }
      watcher = null;
    }
  }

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
  NormalizeOwnConfig_,
  SnapshotFingerprint_,
  ParseCodexToml_,
  ParseLocalConfigText_,
  DisplayNameFor_,
  WATCH_DEBOUNCE_MS,
  WATCH_RETRY_MS,
};
