// sessionDae/server/services/child-env.mjs
//
// 子进程（CLI PTY）环境变量构建：BuildChildEnv_ 等——在服务端环境基础上注入 CLI 别名、模型/供应商、插件目录与后端差异变量。

import { realpathSync } from "node:fs";
import { resolve, isAbsolute } from "node:path";
import { IsAllowedClaudeEnv } from "./env-policy.mjs";
import { FindEnvKey_, PathDelimiterFor_, SplitPathList_ } from "../utils/env-path.mjs";

const BLOCKED_ENV = new Set([
  "SESSIONDAE_HOME",
  "USER",
  "LOGNAME",
]);

function IsBlockedEnvKey_(key) {
  if (IsAllowedClaudeEnv(key)) return false;
  return BLOCKED_ENV.has(key) || key.startsWith("CLAUDE_") || key.startsWith("XDG_");
}

/** Truthy env test mirroring sessionDae's isEnvTruthy (sessionDae/src/utils/envUtils.ts):
 *  1/true/yes/on (case-insensitive). Used for SESSIONDAE_DISABLE_MOUSE. */
export function IsEnvTruthy(envVar) {
  if (envVar === undefined || envVar === null) return false;
  if (typeof envVar === "boolean") return envVar;
  return ["1", "true", "yes", "on"].includes(String(envVar).toLowerCase().trim());
}

/**
 * CLAUDE_CODE_DISABLE_MOUSE=1 tells sessionDae's isMouseTrackingEnabled()
 * (sessionDae/src/utils/fullscreen.ts) to fully disable SGR mouse tracking. That
 * lets xterm.js keep native text selection/copy (issue #281) at the cost of
 * wheel scroll, which is recovered client-side by synthesizing SGR wheel
 * reports when sessionDae owns the alternate buffer (issue #286).
 *
 * CLAUDE_CODE_NO_FLICKER=1 tells sessionDae's isFullscreenEnvEnabled() to enter
 * fullscreen/alt-screen mode. External users default to OFF; the web UI always
 * wants fullscreen (virtualized scrollback) — without it the wheel-synth feature
 * (issue #286) never activates (buffer.active.type stays 'normal'). Auto-inject
 * so operators don't have to hand-edit ~/.claude/settings.json. An explicit
 * opt-out in settings.json (CLAUDE_CODE_NO_FLICKER=0) still wins: sessionDae
 * re-reads settings.json in its own process and overrides spawn-time env.
 *
 * Scoped to the sessionDae backend; pi does not read these env vars. Opt out of
 * the mouse policy by setting SESSIONDAE_DISABLE_MOUSE=0. Must be applied AFTER
 * BuildChildEnv_, which strips CLAUDE_* keys from the inherited env.
 *
 * CLAUDE_CODE_SCROLL_SPEED=3: the web client synthesizes ONE SGR wheel report
 * per browser wheel event (no pre-amplification — see wheel-to-sgr.ts), so
 * the CLI's accel lands in its discrete trackpad path where each event's
 * rows = base mult. 3 matches the desktop-mouse default 3-row notch and
 * keeps scrolling linear/predictable. sessionDae re-reads settings.json in its
 * own process, so a user override in ~/.claude/settings.json still wins over
 * this spawn-time injection.
 */
export function MouseTrackingEnvForBackend_(backend_id, disable_mouse) {
  if (backend_id !== "sessionDae") return {};
  // Fullscreen is always wanted for sessionDae web sessions — independent of the
  // mouse-disable flag (the SESSIONDAE_DISABLE_MOUSE=0 opt-out path also needs
  // fullscreen for sessionDae's native SGR wheel scroll).
  const env = {
    CLAUDE_CODE_NO_FLICKER: "1",
    CLAUDE_CODE_SCROLL_SPEED: "3",
  };
  if (disable_mouse) {
    env.CLAUDE_CODE_DISABLE_MOUSE = "1";
  }
  return env;
}

/** pi 会话注入 PI_AGENT_RUNTIME_V2=1(spec 阶段 4 §4.1)—— V2 工具注册门
 * (Agent/Skill/AskUserQuestion/WebFetch/WebSearch;AUQ 全链前提)。sessionDae /
 * 未知 backend 不注入;注入点在 BuildChildEnv_ 之后,与
 * MouseTrackingEnvForBackend_ 同款 backend-scoped 模式。 */
export function PiRuntimeV2EnvForBackend_(backend_id) {
  if (backend_id !== "pi") return {};
  return { PI_AGENT_RUNTIME_V2: "1" };
}

export function BuildChildEnv_({
  base_env = process.env,
  canonical_home,
  cli_dir,
  term,
  provider_env = {},
  models_cache_path,
  platform = process.platform,
}) {
  const env = {};
  // Child identity is canonical HOME: drop inherited SESSIONDAE_HOME,
  // CLAUDE_*, XDG_*, USER/LOGNAME; re-add CLAUDE_CODE_SIMPLE for CLI UI mode.
  for (const [key, value] of Object.entries(base_env)) {
    if (IsBlockedEnvKey_(key)) continue;
    env[key] = value;
  }

  // Windows 的进程环境键名是 "Path"（大小写混合），而 env 是普通对象，
  // env.PATH 取不到 → 旧代码把子进程 PATH 覆盖成只有 cli_dir，CLI 找不到
  // git-bash 后 exit 1（Windows 用户 2026-11-19 现场）。先折叠所有大小写变体，
  // 只留一个大写 PATH；分隔符按平台取（":" 会把两个 Windows 路径粘成一条）。
  const inherited_key = FindEnvKey_(env, "PATH");
  const inherited_path = inherited_key === undefined ? "" : env[inherited_key];
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PATH") delete env[key];
  }
  const delimiter = PathDelimiterFor_(platform);
  env.PATH = inherited_path
    ? (SplitPathList_(inherited_path, platform).includes(cli_dir)
        ? inherited_path
        : `${cli_dir}${delimiter}${inherited_path}`)
    : cli_dir;
  env.HOME = resolve(canonical_home);
  env.TERM = term;
  env.SESSIONDAE_NO_RESOLVE_CWD = "1";
  env.CLAUDE_CODE_SIMPLE = "0";
  // Marker so child CLIs (sessionDae already emits unconditionally; pi gates on
  // this) know they run under the web adapter and should emit OSC 9998/9999
  // status / cost / context frames for the PTY parser. Harmless when unset.
  env.SESSIONDAE_WEB = "1";

  // Inject canon models cache path (absolute, for CLI ModelRegistry.load()).
  // Single injection point (F7): all PTY callers go through BuildChildEnv_.
  // Must be absolute (F6) so nested PTYs with different cwd resolve identically.
  if (models_cache_path) {
    env.SESSIONDAE_MODELS_CACHE = isAbsolute(models_cache_path)
      ? models_cache_path
      : resolve(models_cache_path);
  }

  const child = { ...env, ...provider_env };
  for (const key of Object.keys(child)) {
    const name = key.toUpperCase();
    if (name.startsWith("SESSIONDAE_GOAL_") && !(key === "SESSIONDAE_GOAL_SESSION" &&
        provider_env.SESSIONDAE_DISPATCH_TOKEN && provider_env.SESSIONDAE_GOAL_SESSION)) delete child[key];
  }
  return child;
}

function ResolveForFactoryCompare_(path) {
  const lexical_path = resolve(path);
  try {
    return realpathSync(lexical_path);
  } catch {
    return lexical_path;
  }
}

export function BuildAddDirs_({ canonical_home, workspace, factory_workspace_cwd, attachments_dir }) {
  const dirs = [];
  const seen = new Set();
  const add = (p) => {
    if (!p) return;
    const r = resolve(p);
    if (seen.has(r)) return;
    seen.add(r);
    dirs.push(r);
  };

  add(canonical_home);
  const has_factory_workspace = factory_workspace_cwd != null && factory_workspace_cwd !== "";
  if (workspace && (
    !has_factory_workspace ||
    ResolveForFactoryCompare_(workspace) !== ResolveForFactoryCompare_(factory_workspace_cwd)
  )) {
    add(workspace);
  }
  // Attachments dir (attachment-upload spec §4.1): exposed to the CLI so it can
  // read uploaded files. undefined → no-op via add()'s null-guard.
  add(attachments_dir);
  return dirs;
}
