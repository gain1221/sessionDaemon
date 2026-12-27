// sessionDae/server/services/model-settings-store.mjs
//
// 设置页「模型」使用的应用自有简单配置（model-settings.json）。
//
// 目的：
//   - 设置页只负责「选择模型」，不再读写 Claude 的 ~/.claude/settings.json
//     （subagentModels / modelDefaultEffort）或 Codex 的 ~/.codex/config.toml；
//   - 使用一个简单的、面向本应用前端的 JSON 格式，保存后在会话默认模型、
//     子代理族模型与每模型 effort 默认值上生效；
//   - 文件默认位于数据目录 <data_dir>/model-settings.json（通常 ~/.sessionDae/），
//     可用 SESSIONDAE_MODEL_SETTINGS 覆盖；原子写入 0600，文件内不含任何密钥。
//
// 格式（version 1）：
//   {
//     "version": 1,
//     "claude": {
//       "main_model": "",
//       "models": { "opus": "", "sonnet": "", "haiku": "" },
//       "efforts": { "<model-id>": "high" }
//     },
//     "codex": { "model": "" }
//   }
//
// 依赖方向：只依赖 node 内置模块；可被 routes / services / ws 复用，绝不抛异常（读）。

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const MODEL_SETTINGS_VERSION = 1;
export const MODEL_SETTINGS_FILENAME = "model-settings.json";
export const MODEL_FAMILIES = Object.freeze(["opus", "sonnet", "haiku"]);
export const EFFORT_TIERS = Object.freeze(["none", "low", "medium", "high", "xhigh", "max"]);

const MODEL_ID_MAX = 200;
const EFFORT_VALUE_MAX = 32;
const MAX_EFFORT_ENTRIES = 200;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function IsPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function HasControlChar_(value) {
  return CONTROL_CHAR_RE.test(value);
}

/** 读取时的宽松清洗：非字符串/超长/控制字符一律降级为空串，不改写用户文件。 */
function CleanReadString_(value, max = MODEL_ID_MAX) {
  if (typeof value !== "string") return "";
  const trimmed = value.replace(CONTROL_CHAR_RE, "").trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function DefaultClaude_() {
  return {
    main_model: "",
    models: { opus: "", sonnet: "", haiku: "" },
    efforts: {},
  };
}

function DefaultSettings_() {
  return { version: MODEL_SETTINGS_VERSION, claude: DefaultClaude_(), codex: { model: "" } };
}

/** 把任意读入值归一化成干净的前端格式（缺失字段补默认值）。 */
export function NormalizeModelSettings_(raw) {
  const out = DefaultSettings_();
  if (!IsPlainObject(raw)) return out;
  const claude = IsPlainObject(raw.claude) ? raw.claude : {};
  out.claude.main_model = CleanReadString_(claude.main_model);
  const models = IsPlainObject(claude.models) ? claude.models : {};
  for (const family of MODEL_FAMILIES) out.claude.models[family] = CleanReadString_(models[family]);
  const efforts = IsPlainObject(claude.efforts) ? claude.efforts : {};
  let count = 0;
  for (const [raw_key, raw_val] of Object.entries(efforts)) {
    if (count >= MAX_EFFORT_ENTRIES) break;
    const key = CleanReadString_(raw_key);
    const val = CleanReadString_(raw_val, EFFORT_VALUE_MAX);
    if (!key || !val) continue;
    out.claude.efforts[key] = val;
    count++;
  }
  const codex = IsPlainObject(raw.codex) ? raw.codex : {};
  out.codex.model = CleanReadString_(codex.model);
  return out;
}

/** 解析 model-settings.json 路径：SESSIONDAE_MODEL_SETTINGS > config.model_settings_path > <data_dir>/model-settings.json。 */
export function ResolveModelSettingsPath_(config, env = process.env) {
  const explicit = typeof env?.SESSIONDAE_MODEL_SETTINGS === "string" ? env.SESSIONDAE_MODEL_SETTINGS.trim() : "";
  if (explicit) return resolve(explicit);
  if (typeof config?.model_settings_path === "string" && config.model_settings_path.trim()) {
    return resolve(config.model_settings_path);
  }
  const data_dir = typeof config?.data_dir === "string" && config.data_dir.trim()
    ? config.data_dir
    : (typeof config?.effective_home === "string" && config.effective_home.trim()
      ? join(config.effective_home, ".sessionDae")
      : "");
  return data_dir ? resolve(data_dir, MODEL_SETTINGS_FILENAME) : resolve(MODEL_SETTINGS_FILENAME);
}

/**
 * 读取模型设置文件。永不抛。
 * @returns {{settings: object, exists: boolean, valid: boolean, error: string | null, path: string}}
 */
export function ReadModelSettingsState_(file_path) {
  const path = resolve(file_path || resolve(MODEL_SETTINGS_FILENAME));
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { settings: DefaultSettings_(), exists: false, valid: false, error: "MODEL_SETTINGS_MISSING", path };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { settings: DefaultSettings_(), exists: true, valid: false, error: "MODEL_SETTINGS_INVALID", path };
  }
  if (!IsPlainObject(parsed)) {
    return { settings: DefaultSettings_(), exists: true, valid: false, error: "MODEL_SETTINGS_INVALID", path };
  }
  return { settings: NormalizeModelSettings_(parsed), exists: true, valid: true, error: null, path };
}

/** 读取归一化后的设置（缺失/损坏返回默认值），永不抛。 */
export function ReadModelSettings_(file_path) {
  return ReadModelSettingsState_(file_path).settings;
}

function ValidateModelId_(value, field) {
  if (typeof value !== "string") return { ok: false, error: `${field} 必须是字符串` };
  const trimmed = value.trim();
  if (trimmed.length > MODEL_ID_MAX) return { ok: false, error: `${field} 超过 ${MODEL_ID_MAX} 个字符` };
  if (HasControlChar_(trimmed)) return { ok: false, error: `${field} 不能包含控制字符` };
  return { ok: true, value: trimmed };
}

/**
 * 校验并合并一次保存请求（支持只提交 claude 或只提交 codex 的部分更新）。
 * @returns {{ok: true, settings: object} | {ok: false, error: string}}
 */
export function ValidateModelSettingsPatch_(payload, current) {
  if (!IsPlainObject(payload)) return { ok: false, error: "请求体必须是 JSON 对象" };
  const base = NormalizeModelSettings_(current);
  const next = NormalizeModelSettings_(base);

  if (payload.claude !== undefined) {
    if (!IsPlainObject(payload.claude)) return { ok: false, error: "claude 必须是对象" };
    const patch = payload.claude;
    if (patch.main_model !== undefined) {
      const v = ValidateModelId_(patch.main_model, "main_model");
      if (!v.ok) return v;
      next.claude.main_model = v.value;
    }
    if (patch.models !== undefined) {
      if (!IsPlainObject(patch.models)) return { ok: false, error: "models 必须是对象" };
      for (const family of MODEL_FAMILIES) {
        if (patch.models[family] === undefined) continue;
        const v = ValidateModelId_(patch.models[family], `models.${family}`);
        if (!v.ok) return v;
        next.claude.models[family] = v.value;
      }
    }
    if (patch.efforts !== undefined) {
      if (!IsPlainObject(patch.efforts)) return { ok: false, error: "efforts 必须是对象" };
      const entries = Object.entries(patch.efforts);
      if (entries.length > MAX_EFFORT_ENTRIES) return { ok: false, error: `efforts 不能超过 ${MAX_EFFORT_ENTRIES} 项` };
      const efforts = {};
      for (const [raw_key, raw_val] of entries) {
        const k = ValidateModelId_(raw_key, "efforts 的模型 id");
        if (!k.ok) return k;
        if (!k.value) return { ok: false, error: "efforts 的模型 id 不能为空" };
        if (typeof raw_val !== "string") return { ok: false, error: `efforts["${k.value}"] 必须是字符串` };
        const val = raw_val.trim();
        if (!val) continue; // 空值 = 不设默认 effort
        if (val.length > EFFORT_VALUE_MAX) return { ok: false, error: `efforts["${k.value}"] 过长` };
        if (!EFFORT_TIERS.includes(val)) return { ok: false, error: `不支持的 effort 档位：${val}` };
        efforts[k.value] = val;
      }
      next.claude.efforts = efforts;
    }
  }

  if (payload.codex !== undefined) {
    if (!IsPlainObject(payload.codex)) return { ok: false, error: "codex 必须是对象" };
    if (payload.codex.model !== undefined) {
      const v = ValidateModelId_(payload.codex.model, "codex.model");
      if (!v.ok) return v;
      next.codex.model = v.value;
    }
  }

  next.version = MODEL_SETTINGS_VERSION;
  return { ok: true, settings: next };
}

/**
 * 原子写入模型设置（先校验，失败不落盘）。永不抛。
 * @returns {{ok: true, settings: object, path: string} | {ok: false, error: string, path: string}}
 */
export function WriteModelSettingsPatch_(file_path, payload) {
  const path = resolve(file_path || resolve(MODEL_SETTINGS_FILENAME));
  const current = ReadModelSettings_(path);
  const validated = ValidateModelSettingsPatch_(payload, current);
  if (!validated.ok) return { ok: false, error: validated.error, path };
  const settings = validated.settings;
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, error: `写入模型设置失败：${err?.message || err}`, path };
  }
  return { ok: true, settings, path };
}

/** 只取 per-model effort 默认值（供会话创建 / 模型切换使用）。 */
export function ReadModelEffortDefaults_(file_path) {
  return ReadModelSettings_(file_path).claude.efforts || {};
}

export const _Internal = {
  DefaultSettings_,
  CleanReadString_,
  ValidateModelId_,
  MAX_EFFORT_ENTRIES,
  // 测试/调用方偶尔需要判断文件状态但不解析内容
  exists: (p) => { try { return existsSync(p) && statSync(p).isFile(); } catch { return false; } },
};
