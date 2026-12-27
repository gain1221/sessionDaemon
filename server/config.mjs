// web/server/config.mjs
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BuildRuntimeRoots } from "./services/runtime-roots.mjs";
import { IsAllowedClaudeEnv } from "./services/env-policy.mjs";
import { IsEnvTruthy } from "./services/child-env.mjs";
import { ParsePublicOrigin_ } from "./services/public-origin.mjs";
import { ParseExternalAddressOrWarn_ } from "./services/external-address.mjs";
import { LongTaskConfig } from "./services/long-task-paths.mjs";
import { StandbyConfig } from "./services/standby-paths.mjs";
import { AssistantFeatureEnv, ReadAssistantSetting } from "./services/assistant-setting.mjs";
import { ResolveClaudeSettingsPath } from "./services/local-claude-config.mjs";
import { ResolveLocalConfigPath } from "./services/local-config.mjs";

/**
 * 认证/配置模式归一化：`relay` 为飞书登录 + relay 下发配置模式，
 * 其余（含未设置）一律落到 `local`（应用自有配置文件 .sedae-config.yaml 直连，默认模式）。
 */
export function NormalizeAuthMode_(raw) {
  return String(raw ?? "").trim().toLowerCase() === "relay" ? "relay" : "local";
}

/**
 * 在本机 PATH 上查找真实的 Claude Code CLI（`claude`），找不到返回 ""。
 *
 * 用途：智能伙伴（Standby）的无头进程调用的是 Claude Code 的无头协议
 * （`-p --output-format stream-json --json-schema --mcp-config --allowedTools ...`）。
 * 本版本的默认主 CLI 是内置桥接，只实现交互式通道），所以本地模式下
 * 当主 CLI 是内置桥接时，智能伙伴需要一个真实 CLI 才能调用模型；官方 Claude Code CLI
 * 与该协议兼容，这里只按 PATH 做文件存在性检查（不执行任何命令、不消耗额度）。
 *
 * 查找顺序（每个 PATH 目录内）：
 *   Windows：`<dir>/node_modules/@anthropic-ai/claude-code/bin/claude.exe`（npm 全局安装的
 *            真实二进制，避免 .cmd 批处理包装）→ `<dir>/claude.exe` → `<dir>/claude.cmd`；
 *   POSIX：  `<dir>/claude`。
 */
export function DetectClaudeCodeCli_(env = process.env, platform = process.platform, exists = existsSync) {
  const path_val = env.PATH || env.Path || env.path || "";
  const dirs = String(path_val).split(platform === "win32" ? ";" : ":").map((s) => s.trim()).filter(Boolean);
  // Windows 的 PATH 键名可能是 Path；node 在 win32 上 process.env 是大小写不敏感的代理，已覆盖。
  const candidates = [];
  for (const d of dirs) {
    if (platform === "win32") {
      candidates.push(resolve(d, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"));
      candidates.push(resolve(d, "claude.exe"));
      candidates.push(resolve(d, "claude.cmd"));
    } else {
      // 不用 host 的 path.resolve/join：platform 参数可能和当前运行平台不同（单测里验 POSIX 规则）。
      candidates.push(`${d.replace(/\/+$/, "")}/claude`);
    }
  }
  for (const c of candidates) {
    try { if (exists(c)) return c; } catch { /* 非法路径项：跳过 */ }
  }
  return "";
}

const __dirname = dirname(fileURLToPath(import.meta.url));

const SHELL_ENV_TIMEOUT_MS = 1500;
const BLOCKED_SHELL_ENV = new Set([
  "SESSIONDAE_HOME",
  "HOME",
  "USER",
  "LOGNAME",
]);
function IsBlockedShellEnvKey_(key) {
  if (IsAllowedClaudeEnv(key)) return false;
  return BLOCKED_SHELL_ENV.has(key) || key.startsWith("CLAUDE_") || key.startsWith("XDG_");
}

/**
 * Merge a login-shell PATH in front of an existing PATH, dropping duplicates
 * (case-insensitive on macOS) while preserving order. Returns the merged value.
 *
 * When the server is started by a GUI launcher (LaunchAgent / systemd user
 * unit / supervisor) its PATH is the launcher's minimal default (e.g.
 * `/usr/bin:/bin:/usr/sbin:/sbin`) and never sees the user's shell rc, so
 * Homebrew (`/opt/homebrew/bin`), `~/.local/bin`, `~/.bun/bin`, etc. are
 * missing. The login shell snapshot is the authoritative source of the
 * directories the user actually expects, so we prepend it and keep any
 * pre-existing entries (like the cli_dir prepended later) that it lacks.
 */
function MergePathPrepend_(rc_path, existing_path) {
  const rc_parts = (rc_path || "").split(":").filter(Boolean);
  const existing_parts = (existing_path || "").split(":").filter(Boolean);
  const seen = new Set();
  const merged = [];
  for (const part of [...rc_parts, ...existing_parts]) {
    const key = process.platform === "darwin" ? part.toLowerCase() : part;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(part);
  }
  return merged.join(":");
}

function ShellSourceCommand_(shell_path) {
  const shell_name = shell_path.split("/").pop() || "";
  const env_cmd = "/usr/bin/env";
  if (shell_name.includes("zsh")) {
    return `{ for f in ~/.zshenv ~/.zprofile ~/.zshrc ~/.zlogin; do [ -r "$f" ] && . "$f"; done; } >/dev/null; ${env_cmd} -0`;
  }
  return `{ for f in ~/.bash_profile ~/.bash_login ~/.profile ~/.bashrc; do [ -r "$f" ] && . "$f"; done; } >/dev/null; ${env_cmd} -0`;
}

function ParseNulEnv_(stdout) {
  const env = {};
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    env[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return env;
}

export function LoadShellRcEnv({
  home_dir,
  shell_path = process.env.SHELL,
  base_env = process.env,
  spawn_sync = spawnSync,
  exists_sync = existsSync,
  platform = process.platform,
  timeout_ms = SHELL_ENV_TIMEOUT_MS,
} = {}) {
  if (platform === "win32") return 0;
  const shell = shell_path || (platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  if (!shell || !exists_sync(shell)) return 0;

  const result = spawn_sync(shell, ["-c", ShellSourceCommand_(shell)], {
    cwd: home_dir || base_env.HOME || process.cwd(),
    env: { ...base_env, HOME: home_dir || base_env.HOME || "" },
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout: timeout_ms,
  });

  if (result.error || result.status !== 0) {
    if (base_env.SESSIONDAE_DEBUG_ENV === "1") {
      const reason = result.error?.code || result.error?.message || `exit ${result.status}`;
      console.warn(`[server] Skipped shell rc env loading: ${reason}`);
    }
    return 0;
  }
  let loaded = 0;
  for (const [key, val] of Object.entries(ParseNulEnv_(result.stdout || ""))) {
    if (val == null) continue;
    if (IsBlockedShellEnvKey_(key)) continue;
    // PATH is special: it always exists (the launcher gives a minimal one), so
    // the generic "only fill missing keys" branch would skip it and leave the
    // child PTY without Homebrew / ~/.local/bin. Prepend the rc PATH so the
    // user's real tool directories come back, while keeping entries already
    // present (e.g. the cli_dir added by BuildChildEnv_).
    if (key === "PATH") {
      const merged = MergePathPrepend_(String(val), process.env.PATH || "");
      if (merged && merged !== process.env.PATH) {
        process.env.PATH = merged;
        loaded++;
      }
      continue;
    }
    if (!(key in process.env)) {
      process.env[key] = String(val);
      loaded++;
    }
  }
  if (loaded > 0) console.log(`[server] Loaded ${loaded} env vars from shell rc`);
  return loaded;
}

/**
 * Load .env file — always overwrites process.env (highest priority).
 */
export function LoadEnvFile(env_path) {
  if (!existsSync(env_path)) return;
  for (const line of readFileSync(env_path, "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    process.env[key] = val;
  }
}

/**
 * Load env from ~/.claude/settings.json — only fills missing keys (lower priority).
 * Used at startup so .env / shell rc / launcher env take precedence.
 */
export function LoadSettingsEnv(settings_path) {
  if (!existsSync(settings_path)) return;
  try {
    const settings = JSON.parse(readFileSync(settings_path, "utf-8"));
    if (settings?.env && typeof settings.env === "object") {
      let loaded = 0;
      for (const [key, val] of Object.entries(settings.env)) {
        if (val == null) continue;
        if (!(key in process.env)) {
          process.env[key] = String(val);
          loaded++;
        }
      }
      console.log(`[server] Loaded ${loaded} env vars from ${settings_path}`);
    }
  } catch (e) {
    console.error(`[server] Failed to parse ${settings_path}: ${e.message}`);
  }
}

/**
 * Reload env from ~/.claude/settings.json — OVERWRITES existing keys.
 *
 * Called after canon sync writes a fresh settings.json at runtime (post-login).
 * Unlike LoadSettingsEnv (fill-missing, startup-only), this treats the on-disk
 * settings.env as the authoritative source: every key in settings.env is
 * written into process.env, replacing stale values from server-startup time.
 *
 * Without this, PTYs spawned after canon sync inherit the server's stale
 * process.env (e.g. empty ANTHROPIC_AUTH_TOKEN when settings.json was missing
 * at startup) and sessionDae's in-process settings reload can't always recover
 * (axios baseURL / API client may already be constructed). Reloading the
 * server's process.env before the new PTY spawns closes the gap.
 *
 * Does NOT delete keys that are absent from settings.env — only overwrites
 * keys that are present. .env-injected keys not appearing in settings.env
 * are left alone.
 */
export function ReloadSettingsEnv(settings_path) {
  if (!existsSync(settings_path)) return 0;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(settings_path, "utf-8"));
  } catch (e) {
    console.error(`[server] Failed to parse ${settings_path} for reload: ${e.message}`);
    return 0;
  }
  const env = parsed?.env;
  if (!env || typeof env !== "object") return 0;
  let reloaded = 0;
  for (const [key, val] of Object.entries(env)) {
    if (val == null) continue;
    const str_val = String(val);
    if (process.env[key] !== str_val) {
      process.env[key] = str_val;
      reloaded++;
    }
  }
  if (reloaded > 0) {
    console.log(`[server] Reloaded ${reloaded} env vars from ${settings_path} (canon sync)`);
  }
  return reloaded;
}

/**
 * Detect ~/.claude/settings.json mouse env values that defeat the web UI's
 * mouse policy (issue #281). sessionDae re-applies settings.json env in its own
 * process over spawn-time injection; the web server can only warn.
 */
function WarnOnConflictingDisableMouseEnv_(settings_path) {
  if (!existsSync(settings_path)) return;
  try {
    const settings = JSON.parse(readFileSync(settings_path, "utf-8"));
    const broad_raw = settings?.env?.CLAUDE_CODE_DISABLE_MOUSE;
    if (broad_raw != null && !IsEnvTruthy(broad_raw)) {
      console.warn(
        `[server] WARNING: ~/.claude/settings.json env sets CLAUDE_CODE_DISABLE_MOUSE="${broad_raw}". ` +
        "sessionDae re-applies this in its own process and will re-enable full SGR mouse tracking, " +
        "which breaks native xterm selection/copy (issue #281). Remove it from settings.json env.",
      );
    }
  } catch {
    // Parse errors are LoadSettingsEnv's concern; stay silent here.
  }
}

/**
 * Parse an integer env knob for session governance.
 * Non-numeric / negative → fallback. `0` is invalid unless explicitly allowed
 * (0 means "disabled" for the idle-suspend / boot-respawn knobs, but a 0
 * active-session cap would block every create).
 */
export function ParseSessionLimitEnv_(raw, fallback, { allow_zero = false } = {}) {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || Number.isNaN(n) || n < 0) return fallback;
  if (n === 0 && !allow_zero) return fallback;
  return n;
}

/**
 * Load configuration from .env + settings.json and return a config object.
 * MUST be called before any other import that depends on process.env.
 */
export function LoadConfig(home_dir, opts = {}) {
  const root_container_workspace = opts.root_container_workspace;
  const server_dir = __dirname;
  const app_root = resolve(server_dir, "..");
  const project_root = resolve(server_dir, "../..");

  if (opts.load_shell_env !== false) {
    LoadShellRcEnv({ home_dir });
  }

  // 1. .env (highest priority — always overwrites)
  LoadEnvFile(resolve(server_dir, ".env"));

  let roots = BuildRuntimeRoots({
    home_dir,
    uid: opts.uid,
    env: process.env,
    is_dir: opts.is_dir,
    root_container_workspace,
  });

  // 2. 不再读取 ~/.claude/settings.json 作为运行时配置来源：
  //    本地模式只使用应用自有配置文件（默认 ~/.sessiondae/.sedae-config.yaml，见 local-config.mjs）；
  //    Claude / Codex 配置仅在页面首次配置时按用户选择导入一次。relay 模式的配置由
  //    relay 子系统写入 process.env。保留 opts.load_settings 参数只为兼容旧调用方。

  // sessionDae CLI binary (default). Kept as the top-level `cli_path` field so
  // existing call sites (index.mjs PtyManager ctor, etc.) stay unchanged.
  // Prefer the production build (`build:full` → cli); fall back to cli-dev for
  // older dev checkouts. `bun build --compile` appends `.exe` on Windows.
  const cliFile = process.platform === "win32" ? "cli.exe" : "cli";
  const cliDevFile = process.platform === "win32" ? "cli-dev.exe" : "cli-dev";
  // 解析顺序（本地模式）：
  //   1) 显式 SESSIONDAE_CLI_PATH；
  //   2) 项目自有 CLI（<project_root>/cli/sessiondae(.cmd)，正式会话 CLI，支持 OSC 协议与自有技能）；
  //   3) 旧版真实 sessionDae CLI（project_root/sessionDae/cli(.exe) 或 cli-dev）；
  //   4) 内置桥接 CLI（tools/mock-cli，开发/离线测试替身；SESSIONDAE_USE_MOCK_CLI=1 可强制优先）。
  const bundled_cli = resolve(project_root, "sessionDae", existsSync(resolve(project_root, "sessionDae", cliFile)) ? cliFile : cliDevFile);
  const mock_cli = process.platform === "win32"
    ? resolve(server_dir, "../tools/mock-cli/mock-cli.cmd")
    : resolve(server_dir, "../tools/mock-cli/mock-cli.sh");
  const own_cli = process.platform === "win32"
    ? resolve(app_root, "cli", "sessiondae.cmd")
    : resolve(app_root, "cli", "sessiondae");
  const prefer_mock = IsEnvTruthy(process.env.SESSIONDAE_USE_MOCK_CLI ?? "0") && existsSync(mock_cli);
  const cli_path = process.env.SESSIONDAE_CLI_PATH
    || (prefer_mock ? mock_cli
      : existsSync(own_cli) ? own_cli
        : existsSync(bundled_cli) ? bundled_cli
          : existsSync(mock_cli) ? mock_cli : bundled_cli);
  // pi CLI binary — second backend. Override via PI_CLI_PATH (set by
  // install.sh to ~/.local/bin/pi in production). Fallback to the submodule's
  // build:binary output so dev runs Just Work after `bun run build:binary`.
  // bun compile appends `.exe` on Windows (see pi/scripts/build-binaries.sh),
  // so the dev-run fallback picks the platform-correct name. If neither exists,
  // spawn will ENOENT — explicit, not silent.
  const pi_dist_name = process.platform === "win32" ? "pi.exe" : "pi";
  const pi_cli_path = process.env.PI_CLI_PATH
    || resolve(project_root, "pi", "packages", "coding-agent", "dist", pi_dist_name);

  // pi agent session transcripts root. HistoryScanner reads this to discover
  // pi-side sessions. Override via PI_SESSIONS_ROOT for explicit installs.
  const pi_sessions_root = process.env.PI_SESSIONS_ROOT
    || resolve(roots.effective_home, ".pi", "agent", "sessions");

  // Codex CLI session transcripts root (import source, spec 2026-11-11 §4.5).
  // CODEX_HOME (Codex's own override) points at the agent home; sessions live
  // under its `sessions/` subdir. Default uses the effective home so container
  // and legacy-home environments resolve the same way as pi.
  const codex_home = process.env.SESSIONDAE_CODEX_HOME || process.env.CODEX_HOME || resolve(roots.effective_home, ".codex");
  const codex_sessions_root = resolve(codex_home, "sessions");

  // Container detection — reuses the runtime-roots detection so is_container
  // stays consistent with factory_workspace_cwd / EFFECTIVE_HOME logic.
  // ShouldUseRootContainerWorkspace checks existsSync("/home/caros") &&
  // process.getuid?.() === 0; we mirror that here for the feedback meta.
  const is_container = roots.effective_home === "/root"
    && existsSync("/home/caros");
  // Server log directory. install.sh writes sessionDae.{out,err}.log here
  // (scripts/installer/install.sh:108 — LOG_DIR="$INSTALL_DIR/logs").
  // Derived from the install root (effective_home-relative) to stay in sync
  // with install.sh path changes. SESSIONDAE_LOG_DIR override lets operators
  // point at a non-default install (operator-trust boundary, not user-input).
  const default_log_dir = is_container
    ? resolve(roots.effective_home, "sessionDae", "logs")
    : resolve(roots.effective_home, ".local/share/sessionDae/logs");
  const log_dir = process.env.SESSIONDAE_LOG_DIR || default_log_dir;

  // The assistant switch (personal-assistant M1): the settings page's saved choice fills SESSIONDAE_STANDBY /
  // SESSIONDAE_LONG_TASKS when the environment leaves them unset — explicit env still wins.
  const assistant_saved = ReadAssistantSetting(roots.data_dir);
  const assistant_env = AssistantFeatureEnv(process.env, assistant_saved);

  // Auth / model-config mode (local by default). In `local` mode the relay
  // subsystem is always disabled — the two relay env spellings are accepted
  // for back-compat (SESSIONDAE_RELAY_DISABLE is the historical config name,
  // SESSIONDAE_RELAY_DISABLED is what index.mjs / docs used).
  const auth_mode = NormalizeAuthMode_(process.env.SESSIONDAE_AUTH_MODE);
  const relay_disabled = auth_mode !== "relay"
    ? true
    : (process.env.SESSIONDAE_RELAY_DISABLE === "1" || process.env.SESSIONDAE_RELAY_DISABLED === "1");

  // 智能伙伴（Standby）无头进程使用的 CLI（coordinator / digest / extract / consolidate）。
  // 这些进程调用的是 Claude Code 的无头协议（-p --output-format stream-json --json-schema
  // --mcp-config --allowedTools）：项目自有 CLI 已实现同一协议，因此主 CLI 是自有 CLI 时
  // 直接使用自有 CLI；仅当主 CLI 是开发桥接 mock-cli（只实现交互通道）时，才尝试自动发现
  // 本机官方 `claude` CLI，找不到再回落到项目自有 CLI（或 mock-cli）。
  // 优先级：SESSIONDAE_STANDBY_CLI_PATH → 自有 CLI（主 CLI 为自有 CLI，或本地模式 mock-cli 无 claude 时）
  //         → 自动发现（仅本地模式且主 CLI 是 mock-cli）→ cli_path。
  const standby_cli_explicit = String(process.env.SESSIONDAE_STANDBY_CLI_PATH ?? "").trim();
  const is_own_main_cli = cli_path === own_cli;
  const is_mock_main_cli = cli_path === mock_cli;
  const standby_cli_detected = auth_mode !== "relay" && is_mock_main_cli ? DetectClaudeCodeCli_() : "";
  const own_cli_for_standby = existsSync(own_cli) ? own_cli : "";
  const standby_cli_path = standby_cli_explicit
    || (is_own_main_cli ? own_cli : "")
    || standby_cli_detected
    || (is_mock_main_cli && own_cli_for_standby ? own_cli_for_standby : cli_path);

  return {
    port: parseInt(process.env.PORT || "3000", 10),
    // `local` = 使用应用自有配置文件（默认 ~/.sessiondae/.sedae-config.yaml，见 local-config.mjs）直连模型网关；
    // `relay` = baseline login + relay-delivered config.
    auth_mode,
    // 应用自有配置文件（默认 ~/.sessiondae/.sedae-config.yaml，可用 SESSIONDAE_CONFIG 覆盖）。
    local_config_path: ResolveLocalConfigPath({ app_root, home_dir: roots.effective_home, env: process.env }),
    // 设置页「模型」的自有简单配置（仅用于选择模型；不读写 Claude/Codex 配置）。
    model_settings_path: process.env.SESSIONDAE_MODEL_SETTINGS
      ? resolve(process.env.SESSIONDAE_MODEL_SETTINGS)
      : resolve(roots.data_dir, "model-settings.json"),
    // 应用自有技能目录（兼容 Claude skill 的 SKILL.md 格式；默认 <data_dir>/skills）。
    skills_dir: process.env.SESSIONDAE_SKILLS_DIR
      ? resolve(process.env.SESSIONDAE_SKILLS_DIR)
      : resolve(roots.data_dir, "skills"),
    // 导入来源：Claude 配置（~/.claude/settings.json，只读）与 Codex 配置目录（~/.codex）。
    local_claude_settings_path: ResolveClaudeSettingsPath(roots.effective_home, process.env.SESSIONDAE_CLAUDE_SETTINGS),
    codex_home,
    app_root,
    // Local mode: allow loopback requests through the login gate without a
    // local-token cookie (default on; set SESSIONDAE_LOCAL_OPEN=0 to require it).
    local_open: IsEnvTruthy(process.env.SESSIONDAE_LOCAL_OPEN ?? "1"),
    // Session governance (spec 2026-11-11-session-idle-suspend §4):
    //   max_active_sessions — non-terminal session cap (suspended excluded)
    //   idle_suspend_ms     — idle TTL before auto-suspend; 0 disables
    //   boot_respawn_max    — max sessions auto-respawned on boot; 0 disables
    //   idle_suspend_keep_active — floor: never suspend while the number of
    //     live sessions (non stopped/suspended) is at or below N; 0 = no floor
    //     (spec 2026-11-12-idle-suspend-keep-active-floor §3 D2)
    max_active_sessions: ParseSessionLimitEnv_(process.env.SESSIONDAE_MAX_ACTIVE_SESSIONS, 50),
    idle_suspend_ms: ParseSessionLimitEnv_(process.env.SESSIONDAE_IDLE_SUSPEND_MIN, 30, { allow_zero: true }) * 60_000,
    boot_respawn_max: ParseSessionLimitEnv_(process.env.SESSIONDAE_BOOT_RESPAWN_MAX, 20, { allow_zero: true }),
    idle_suspend_keep_active: ParseSessionLimitEnv_(process.env.SESSIONDAE_IDLE_SUSPEND_KEEP_ACTIVE, 10, { allow_zero: true }),
    cli_path,
    // 智能伙伴无头进程的 CLI（见上方解析注释）；未配置/未发现时等于 cli_path。
    standby_cli_path,
    // Per-backend CLI binary paths. PtyManager reads this map so it can spawn
    // the right binary for each session's cli_backend_id.
    cli_paths: { sessionDae: cli_path, pi: pi_cli_path },
    client_dist: process.env.SESSIONDAE_CLIENT_DIST || resolve(server_dir, "../client/dist"),
    server_dir,
    ...roots,
    pi_sessions_root,
    codex_sessions_root,
    // Post-canon (spec 2026-11-16 §3.4): no Canon IdP config. The keys are
    // gone; anything still reading canon_* is dead code.
    // Absolute path to the relay models metadata cache (consumed by CLI via
    // SESSIONDAE_MODELS_CACHE env). Co-located with model-capabilities.json
    // in <claude_config_dir>/cache/ — cleanup.ts does not scan this dir.
    models_cache_path: resolve(roots.claude_config_dir, "cache", "models.json"),
    // Whether to disable SGR mouse tracking for sessionDae spawns (issue #281):
    // keeps native xterm selection/copy working. Wheel scroll is recovered
    // client-side via SGR synthesis (issue #286) gated by SESSIONDAE_WHEEL_SYNTH.
    // Default on; set SESSIONDAE_DISABLE_MOUSE=0 to opt back into full Ink mouse.
    disable_mouse: IsEnvTruthy(process.env.SESSIONDAE_DISABLE_MOUSE ?? "1"),
    // Whether the client should synthesize SGR wheel reports for sessionDae
    // alternate-buffer sessions (issue #286). Only effective when mouse tracking
    // is disabled (disable_mouse=true); orthogonal to SESSIONDAE_DISABLE_MOUSE.
    wheel_synth: IsEnvTruthy(process.env.SESSIONDAE_WHEEL_SYNTH ?? "1"),
    // Structured rendering master switch (spec §4.1): tap OSC 9997 frames off
    // the PTY stream and broadcast them as structured-event WS messages /
    // attach them to session snapshots. Default on; set
    // SESSIONDAE_STRUCTURED_RENDER=0 to force pure xterm rendering (operator
    // kill-switch for the dual-mode rollout — raw `data` path is unaffected).
    structured_render: IsEnvTruthy(process.env.SESSIONDAE_STRUCTURED_RENDER ?? "1"),
    // Native bubble rendering arm switch (spec §5.1 / §11.2, level-1
    // rollback): masks ONLY the CLI capability probe, the ui_generation
    // marking at spawn time, and the ui_generation snapshot attachment — it
    // never gates the structured attachment itself (that's structured_render
    // above, level 2; nesting them would kill the compat arm together with
    // the bubble arm). Default on; set SESSIONDAE_BUBBLE_RENDER=0 to fall new
    // sessions back to the compat/xterm arm.
    bubble_render: IsEnvTruthy(process.env.SESSIONDAE_BUBBLE_RENDER ?? "1"),
    // Bubble history backfill chain switch (spec §5.1 H9 / §7 row 3,
    // kill-switch): gates ONLY the structured.log retention writes, the
    // history-request replies and the snapshot `structured.history`
    // attachment — never the bubble rendering arm itself (that's
    // bubble_render above; the two switches are independent). Default on;
    // set SESSIONDAE_BUBBLE_HISTORY=0 to put the backfill arm to sleep (zero
    // traffic; already-written structured.log files stay on disk, harmless).
    bubble_history: IsEnvTruthy(process.env.SESSIONDAE_BUBBLE_HISTORY ?? "1"),
    // Structured storage v2 session.db dual-write switch (issue #6, ledger
    // #20 kill-switch): gates ONLY the session.db forwarding writes + boot
    // migrations — structured.log retention is the recovery source of truth
    // and is NEVER gated here (log writes stay unconditional). Default on;
    // set SESSIONDAE_DB_STORAGE=0 and CreateSessionDb_ hands back the disabled
    // instance (every entry point no-ops, zero disk touches).
    db_storage: IsEnvTruthy(process.env.SESSIONDAE_DB_STORAGE ?? "1"),
    // Passive wheel anomaly recorder (issue #323). Default on; the client
    // only sends WS events on anomaly (buffer transition / gate drop), so
    // healthy installs see zero traffic. Operators read
    // ~/.sessionDae/wheel-debug.log when a user reports a dead wheel.
    // Set SESSIONDAE_WHEEL_DEBUG=0 to opt out.
    wheel_debug: IsEnvTruthy(process.env.SESSIONDAE_WHEEL_DEBUG ?? "1"),
    is_container,
    log_dir,
    // Relay tunnel client (spec: docs/superpowers/specs/2026-07-03-relay-server-design.md)
    relay_disabled,
    // Relay device auth is now the only auth path. The legacy Canon Bearer
    // fallback (SESSIONDAE_RELAY_DEVICE_AUTH env gate) has been removed; the
    // env var is ignored. Canon local state is cleared at startup and never
    // used as an auth source. See docs/superpowers/specs/2026-07-14-relay-device-auth-design.md.
    relay_device_auth: true,
    // Base URL of the relay-server (tunnel broker + canon-models endpoint).
    // Iron rule #2 — port 8443 is forbidden across the suite; default points
    // at the canonical 11002 endpoint. Override via SESSIONDAE_RELAY_BASE_URL;
    // trailing slashes are stripped so concatenating "/v1/canon/models"
    // always yields a clean path.
    relay_base_url: (process.env.SESSIONDAE_RELAY_BASE_URL || "https://relay.sessiondae.invalid:11002").replace(/\/+$/, ""),
    // Operator-declared single public origin for browser traffic
    // (SESSIONDAE_PUBLIC_ORIGIN, e.g. https://web.sessiondae.invalid). One switch arms
    // the cross-site cookie attributes and the Origin backstop — see
    // services/public-origin.mjs. null = off, byte-identical to today;
    // malformed → throws here so a bad deployment fails at startup instead of
    // degrading silently.
    public_origin: ParsePublicOrigin_(process.env.SESSIONDAE_PUBLIC_ORIGIN),
    // 对外访问地址（目标架构 5.8 规则 5）：容器里是「宿主机地址:映射端口」，只用于
    // 日志和安装器显示，不改变监听地址，也不参与鉴权。null = 未配置；不合法的值在
    // 这里告警后忽略。
    external_address: ParseExternalAddressOrWarn_(process.env.SESSIONDAE_EXTERNAL_ADDRESS),
    node_id_path: resolve(roots.effective_home, ".sessionDae", "node-id"),
    // Long tasks (form one, issue #42): server-driven unattended coding tasks. Off unless SESSIONDAE_LONG_TASKS=1;
    // state and workspaces live under the data dir (docs/superpowers/specs/2026-10-27-long-task-session-form-design.md).
    long_tasks: LongTaskConfig(assistant_env.env, roots.data_dir),
    // Standby (form two, issue #49): the 24h standby coordinator. Off unless SESSIONDAE_STANDBY=1 — and the loader
    // (standby-loader.mjs) additionally refuses to start unless form one is on and loaded and this is not portal
    // mode (StandbyStartGate). State lives under <data_dir>/standby/<agent>/ (services/standby-paths.mjs).
    standby: StandbyConfig(assistant_env.env, roots.data_dir),
    // The settings page reads this (routes/assistant-setting-api.mjs): what was saved and what the environment
    // pins. The values above already include the switch.
    assistant_setting: { saved: assistant_saved, boot_saved: assistant_saved, locked: assistant_env.locked, data_dir: roots.data_dir },
  };
}
