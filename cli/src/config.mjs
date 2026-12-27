// sessionDae/cli/src/config.mjs
//
// CLI 配置解析：
//   - 模型网关：环境变量（服务端会话注入）优先；独立运行时回退读取应用自有
//     ~/.sessiondae/.sedae-config.yaml（兼容旧版 <项目目录>/config.json 只读回退）；
//   - 数据目录 / 会话目录 / 技能目录：应用自有目录（~/.sessionDae/...），不读写 Claude 配置；
//   - 设置页模型选择（~/.sessionDae/model-settings.json）提供默认 effort 映射；
//   - 解析 --settings / --agents / --agent / --plugin-dir 等参数。

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ListSkills_ } from "../../server/services/skills.mjs";
import { LoadPricing_ } from "./pricing.mjs";
import { ResolveSkillsPaths_ } from "../../server/services/skills.mjs";
import { CheckStructuredOutputSchema_ } from "./agent/structured-output.mjs";
import { ParseYaml_ } from "../../server/services/local-config-yaml.mjs";
import { GetTeamConfig_ } from "./team/env.mjs";

const OWN_CONFIG_FILENAME = ".sedae-config.yaml";
const OWN_CONFIG_DIRNAME = ".sessiondae";

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

const CLI_SRC_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(CLI_SRC_DIR, "..", "..");

function IsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function CleanString(v) {
  return typeof v === "string" ? v.trim() : "";
}

function ReadJsonFile_(p) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(p, "utf8")) };
  } catch (err) {
    return { ok: false, error: err };
  }
}

function IsHttpUrl_(value) {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function CleanModelId_(model) {
  return String(model || "").replace(/\[[0-9]+[mkMK]\]$/, "");
}

export function ResolveDataDir_(env = process.env) {
  if (CleanString(env?.SESSIONDAE_WEB_DATA_DIR)) return resolve(env.SESSIONDAE_WEB_DATA_DIR);
  const home = CleanString(env?.HOME) || CleanString(env?.USERPROFILE) || homedir();
  return join(home, ".sessionDae");
}

export function NormalizePermissionMode_(raw, fallback = "default") {
  const v = CleanString(raw).toLowerCase();
  if (!v) return fallback;
  if (v === "default") return "default";
  if (v === "acceptedits" || v === "accept-edits" || v === "accept_edits") return "acceptEdits";
  if (v === "plan") return "plan";
  if (v === "bypasspermissions" || v === "bypass-permissions" || v === "bypass_permissions" || v === "bypass") return "bypassPermissions";
  if (v === "dontask" || v === "dont-ask" || v === "dont_ask") return "dontAsk";
  return fallback;
}

export function ResolveOwnConfigPath_(env = process.env) {
  const explicit = CleanString(env?.SESSIONDAE_CONFIG);
  if (explicit) return resolve(explicit);
  const data_env = CleanString(env?.SESSIONDAE_WEB_DATA_DIR);
  if (data_env) return resolve(data_env, OWN_CONFIG_FILENAME);
  const home = CleanString(env?.HOME) || CleanString(env?.USERPROFILE) || homedir();
  return join(home, OWN_CONFIG_DIRNAME, OWN_CONFIG_FILENAME);
}

function ParseOwnConfigText_(raw) {
  const text = String(raw ?? "").replace(/^\uFEFF/, "").trim();
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (IsPlainObject(parsed)) return parsed;
    } catch { /* fall through to YAML */ }
  }
  try {
    const parsed = ParseYaml_(raw);
    return IsPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function ReadOwnConfig_(env) {
  const explicit = CleanString(env?.SESSIONDAE_CONFIG);
  const path = ResolveOwnConfigPath_(env);
  let actual_path = path;
  if (!explicit && !existsSync(path)) {
    // 只读兼容旧版项目根目录 config.json（新版本首次启动会自动迁移到 YAML）。
    const legacy = resolve(PROJECT_ROOT, "config.json");
    if (existsSync(legacy)) actual_path = legacy;
  }
  if (!existsSync(actual_path)) return { path, exists: false, value: null };
  try {
    const value = ParseOwnConfigText_(readFileSync(actual_path, "utf8"));
    return { path: actual_path, exists: true, value: IsPlainObject(value) ? value : null };
  } catch {
    return { path: actual_path, exists: true, value: null };
  }
}

function ReadModelSettings_(env, data_dir) {
  const path = CleanString(env?.SESSIONDAE_MODEL_SETTINGS)
    ? resolve(env.SESSIONDAE_MODEL_SETTINGS)
    : join(data_dir, "model-settings.json");
  if (!existsSync(path)) return { path, value: null };
  const read = ReadJsonFile_(path);
  if (!read.ok || !IsPlainObject(read.value)) return { path, value: null };
  return { path, value: read.value };
}

function ParseAgents_(raw) {
  const text = CleanString(raw);
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!IsPlainObject(parsed)) return {};
    const out = {};
    for (const [name, def] of Object.entries(parsed)) {
      if (!name || !IsPlainObject(def)) continue;
      const raw_model = CleanString(def.model);
      const tools = Array.isArray(def.tools) ? def.tools.filter((x) => typeof x === "string") : null;
      const raw_disallowed = def.disallowedTools ?? def.disallowed_tools;
      out[name] = {
        description: CleanString(def.description),
        prompt: typeof def.prompt === "string" ? def.prompt : (typeof def.systemPrompt === "string" ? def.systemPrompt : ""),
        tools,
        disallowed_tools: Array.isArray(raw_disallowed) ? raw_disallowed.filter((x) => typeof x === "string") : null,
        model: raw_model.toLowerCase() === "inherit" ? "" : raw_model,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function ResolveModelAlias_(model, env, settings_ms) {
  const raw = CleanString(model);
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (lower === "opus" || lower === "sonnet" || lower === "haiku") {
    const from_env = CleanString(env?.[`ANTHROPIC_DEFAULT_${lower.toUpperCase()}_MODEL`]);
    if (from_env) return from_env;
    const from_settings = CleanString(settings_ms?.models?.[lower]);
    if (from_settings) return from_settings;
  }
  return raw;
}

function ReadSettingsFile_(settings_path, base_dir = process.cwd()) {
  const out = { defaultMode: "", allow: [], deny: [] };
  if (!CleanString(settings_path)) return out;
  const path = resolve(base_dir || process.cwd(), settings_path);
  if (!existsSync(path)) return out;
  const read = ReadJsonFile_(path);
  if (!read.ok || !IsPlainObject(read.value)) return out;
  const perms = IsPlainObject(read.value.permissions) ? read.value.permissions : {};
  out.defaultMode = CleanString(perms.defaultMode);
  if (Array.isArray(perms.allow)) out.allow = perms.allow.filter((x) => typeof x === "string");
  if (Array.isArray(perms.deny)) out.deny = perms.deny.filter((x) => typeof x === "string");
  return out;
}

/** 解析 --allowedTools 等规则列表：按逗号/空白切分（括号内空格保留）。 */
export function SplitToolRuleList_(raw) {
  const text = String(raw ?? "");
  const out = [];
  let cur = "";
  let depth = 0;
  const flush = () => {
    const s = cur.trim();
    if (s) out.push(s);
    cur = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") { depth++; cur += c; }
    else if (c === ")") { depth = Math.max(0, depth - 1); cur += c; }
    else if (depth === 0 && (c === "," || /\s/.test(c))) flush();
    else cur += c;
  }
  flush();
  return out;
}

function ParseBuiltinToolFilter_(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return [];
  return [...new Set(s.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean))];
}

/** 加载技能：应用自有技能目录（优先）+ --plugin-dir 内的 skills 目录；按名称去重。 */
export function LoadCliSkills_({ skills_dir, plugin_dirs = [] } = {}) {
  const out = [];
  const seen = new Set();
  const add = (list) => {
    for (const skill of list || []) {
      if (!skill || !skill.name || seen.has(skill.name)) continue;
      seen.add(skill.name);
      out.push(skill);
    }
  };
  add(ListSkills_(skills_dir));
  for (const pdir of plugin_dirs || []) {
    if (!pdir) continue;
    const base = resolve(pdir);
    try {
      if (!statSync(base).isDirectory()) continue;
    } catch { continue; }
    add(ListSkills_(join(base, "skills")));
    add(ListSkills_(join(base, ".claude", "skills")));
  }
  return out;
}

/**
 * 构建 CLI 运行配置。失败时抛出 ConfigError（可读中文提示）。
 * @param {ReturnType<import("./args.mjs").ParseArgs_>} args
 */
export function BuildCliConfig_(args, { env = process.env, cwd = process.cwd() } = {}) {
  const session_cwd = resolve(args?.cwd ? args.cwd : cwd);
  const team_env = GetTeamConfig_(env);
  const data_dir = ResolveDataDir_(env);
  const sessions_dir = CleanString(env?.SESSIONDAE_CLI_SESSIONS_DIR)
    ? resolve(env.SESSIONDAE_CLI_SESSIONS_DIR)
    : join(data_dir, "cli", "sessions");
  const { skills_dir } = ResolveSkillsPaths_({ data_dir }, env);

  // --- 网关配置：env（服务端注入） > ~/.sessiondae/.sedae-config.yaml（兼容旧 config.json）---
  const own = ReadOwnConfig_(env);
  const env_base = CleanString(env?.ANTHROPIC_BASE_URL);
  const own_base = CleanString(own.value?.base_url);
  let base_url = env_base || own_base;
  if (!base_url) {
    throw new ConfigError(
      `未配置模型网关：请先设置 ANTHROPIC_BASE_URL，或在 ${own.path} 中配置 base_url 与 api_key（首次启动可在网页配置页选择读取 Claude / Codex 配置或手动填写）。`,
    );
  }
  if (!IsHttpUrl_(base_url)) {
    throw new ConfigError(`模型网关地址不合法（需要 http/https）：${base_url}`);
  }
  base_url = base_url.replace(/\/+$/, "");

  const env_token = CleanString(env?.ANTHROPIC_AUTH_TOKEN) || CleanString(env?.ANTHROPIC_API_KEY);
  const own_token = CleanString(own.value?.api_key);
  const token = env_token || own_token;

  const model_settings = ReadModelSettings_(env, data_dir);
  const settings_ms = IsPlainObject(model_settings.value?.claude) ? model_settings.value.claude : {};
  const efforts_map = IsPlainObject(settings_ms.efforts) ? settings_ms.efforts : {};
  const agents = ParseAgents_(args?.agents_raw);
  const agent_name = CleanString(args?.agent);
  const agent_def = agent_name && agents[agent_name] ? agents[agent_name] : null;
  const model_list = [];
  const pushModel = (m) => {
    const id = CleanString(m);
    if (id && !model_list.includes(id)) model_list.push(id);
  };
  if (Array.isArray(own.value?.models)) {
    for (const m of own.value.models) pushModel(typeof m === "string" ? m : m?.id);
  }
  pushModel(own.value?.model);
  if (Array.isArray(settings_ms.models)) {
    for (const m of settings_ms.models) pushModel(typeof m === "string" ? m : m?.id);
  } else if (IsPlainObject(settings_ms.models)) {
    for (const m of Object.values(settings_ms.models)) pushModel(m);
  }
  pushModel(settings_ms.main_model);

  const agent_model = agent_def?.model ? ResolveModelAlias_(agent_def.model, env, settings_ms) : "";
  const model = CleanString(args?.model)
    || agent_model
    || CleanString(env?.ANTHROPIC_MODEL)
    || CleanString(own.value?.model)
    || CleanString(settings_ms.main_model)
    || model_list[0]
    || "";
  if (!model) {
    throw new ConfigError("未配置模型：请设置 --model、ANTHROPIC_MODEL，或先在网页「本地配置 / 设置 → 模型」中选择模型。");
  }
  const api_model = CleanModelId_(model);
  const env_effort = CleanString(env?.CLAUDE_CODE_EFFORT_LEVEL).toLowerCase();
  const effort = CleanString(args?.effort)
    || (["none", "low", "medium", "high", "xhigh", "max"].includes(env_effort) ? env_effort : "")
    || CleanString(efforts_map[model])
    || CleanString(efforts_map[api_model])
    || "high";
  const thinking = CleanString(args?.thinking) || "enabled";

  const settings = ReadSettingsFile_(args?.settings_path, session_cwd);
  const explicit_mode = CleanString(args?.permission_mode);
  let permission_mode = args?.bypass ? "bypassPermissions" : NormalizePermissionMode_(explicit_mode, "");
  if (!permission_mode) permission_mode = NormalizePermissionMode_(settings.defaultMode, "default");

  const allowed_tools_arg = SplitToolRuleList_(args?.allowed_tools_raw);
  const disallowed_tools_arg = SplitToolRuleList_(args?.disallowed_tools_raw);
  const permission_allow = [...settings.allow, ...allowed_tools_arg];
  const permission_deny = [
    ...settings.deny,
    ...disallowed_tools_arg,
    ...(agent_def?.disallowed_tools || []),
  ];
  const builtin_tools_filter = ParseBuiltinToolFilter_(args?.tools_raw);

  let system_prompt_override = args?.system_prompt || "";
  const sp_file = CleanString(args?.system_prompt_file);
  if (sp_file) {
    const sp_path = resolve(session_cwd, sp_file);
    try {
      system_prompt_override = readFileSync(sp_path, "utf8");
    } catch (err) {
      throw new ConfigError(`无法读取 --system-prompt-file：${sp_path}（${err?.message || err}）`);
    }
  }
  let append_system_prompt = args?.append_system_prompt || "";
  const asp_file = CleanString(args?.append_system_prompt_file);
  if (asp_file) {
    const asp_path = resolve(session_cwd, asp_file);
    try {
      append_system_prompt = readFileSync(asp_path, "utf8");
    } catch (err) {
      throw new ConfigError(`无法读取 --append-system-prompt-file：${asp_path}（${err?.message || err}）`);
    }
  }

  let json_schema_obj = null;
  const json_schema_raw = CleanString(args?.json_schema);
  if (json_schema_raw) {
    try {
      const parsed = JSON.parse(json_schema_raw);
      if (!IsPlainObject(parsed)) throw new Error("schema 必须是 JSON 对象");
      const schema_err = CheckStructuredOutputSchema_(parsed);
      if (schema_err) throw new Error(schema_err);
      json_schema_obj = parsed;
    } catch (err) {
      throw new ConfigError(`无效的 --json-schema：${err?.message || err}`);
    }
  }

  const skills = LoadCliSkills_({ skills_dir, plugin_dirs: args?.plugin_dirs || [] });

  const max_steps_env = Number.parseInt(env?.SESSIONDAE_CLI_MAX_STEPS ?? env?.MOCK_CLI_MAX_STEPS ?? "", 10);
  const max_steps = args?.max_turns > 0
    ? Math.min(200, args.max_turns)
    : (Number.isFinite(max_steps_env) && max_steps_env >= 1 ? Math.min(200, max_steps_env) : 40);

  const context_limit_env = Number.parseInt(env?.SESSIONDAE_CONTEXT_LIMIT ?? "", 10);
  const context_limit = Number.isFinite(context_limit_env) && context_limit_env >= 8192 ? context_limit_env : 200_000;
  const max_tokens_env = Number.parseInt(env?.SESSIONDAE_MAX_TOKENS ?? "", 10);
  const max_tokens = Number.isFinite(max_tokens_env) && max_tokens_env >= 256 ? max_tokens_env : 8192;

  const output_format = ["text", "json", "stream-json"].includes(String(args?.output_format || "text"))
    ? String(args?.output_format || "text")
    : "text";

  return {
    args,
    project_root: PROJECT_ROOT,
    cwd: session_cwd,
    base_url,
    token,
    model,
    api_model,
    fallback_model: CleanString(args?.fallback_model),
    thinking,
    effort,
    permission_mode,
    allow_bypass_toggle: !!(args?.allow_bypass || args?.bypass || explicit_mode === ""),
    permission_allow,
    permission_deny,
    settings_path: CleanString(args?.settings_path) ? resolve(session_cwd, args.settings_path) : "",
    add_dirs: (args?.add_dirs || []).map((p) => resolve(session_cwd, p)),
    plugin_dirs: (args?.plugin_dirs || []).map((p) => resolve(session_cwd, p)),
    system_prompt_override,
    append_system_prompt,
    builtin_tools_filter,
    allowed_tools: allowed_tools_arg,
    disallowed_tools: disallowed_tools_arg,
    json_schema: json_schema_obj,
    mcp_config_raw: CleanString(args?.mcp_config),
    agent_name,
    agent_def,
    agents,
    skills,
    skills_dir,
    team: team_env.config,
    team_warning: team_env.warning,
    data_dir,
    sessions_dir,
    model_settings_path: model_settings.path,
    own_config_path: own.path,
    pricing_table: LoadPricing_({ env }),
    context_limit,
    max_tokens,
    max_steps,
    max_budget_usd: args?.max_budget_usd || 0,
    output_format,
    print_mode: !!args?.print,
    no_session_persistence: !!args?.no_session_persistence,
    include_partial_messages: !!args?.include_partial_messages,
    verbose: !!args?.verbose,
    debug_file: CleanString(args?.debug_file),
    session_id_arg: CleanString(args?.session_id),
    resume_arg: CleanString(args?.resume),
    continue_session: !!args?.continue_session,
    bare: !!args?.bare,
  };
}

export const _Internal = { ReadOwnConfig_, ReadModelSettings_, ParseAgents_, ReadSettingsFile_, PROJECT_ROOT };
