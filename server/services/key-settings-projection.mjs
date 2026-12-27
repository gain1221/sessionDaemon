// web/server/services/key-settings-projection.mjs
//
// §4.5 D-2 拍板 A —— key verify 成功时把 ~/.claude/settings.json env 的
// ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY 三键
// 改写(非删除)为 key 模式值,其余键全部保留。动机:CLI managedEnv 对
// trusted settings 直接覆盖 spawn 注入,relay 登录过的机器 settings.json
// 残留 canon 值会让 key 会话用旧凭证打 litellm → 401;投影改写让
// managedEnv 恢复源与 PTY env 继承源两臂同值。
//
// key store 是唯一真相源 —— settings.json 只是 CLI 子进程一致性投影,
// 因此读/写失败一律降级返回 { ok:false },NEVER throws,不 fail verify
// (调用方 console.warn;spec §4.5 降级语义)。
//
// 写盘走统一原语 PatchSettingsJson_(spec 2026-12-15 §3.1/§3.2/§3.4):
// 跨进程锁 + 锁内重读 + 定点补丁 + 无变化零写盘 + 原子写(失败重试,绝不回落
// 非原子直写)。坏 JSON / 根不是对象 / env 不是对象 ⇒ 拒绝写,原字节不动。

import { join } from "node:path";
import { ReloadSettingsEnv } from "../config.mjs";
import { PatchSettingsJson_ } from "./settings-file.mjs";

const CLAUDE_SUBDIR = ".claude";
const SETTINGS_FILENAME = "settings.json";
const PROJECTION_KEYS = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"];

/**
 * 新机器的开箱默认值（只在对应键缺失时填，绝不覆盖用户已有选择）。
 *
 * 与 relay 登录投影（relayConfigRoutes.ts 的 BuildConfigItems）保持一致：
 * 主模型 = deepseek-v4.1-flash，默认权限模式 = bypassPermissions。
 * 两条新机路径（relay 登录 / key-only 登录）产出的 settings.json 应当同形。
 */
export const DEFAULT_PROJECTED_MODEL = "deepseek-v4.1-flash";
export const DEFAULT_PERMISSION_MODE = "bypassPermissions";

function IsPlainObject_(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 把 settings.json env 三键改写为 credential 值(其余键全保留),前置
 * backup(CreateBackupRoot_ → <home>/.canon/backups/login-<ts>/claude-code/
 * settings.json,沿 ApplyClientConfigs backup 形态),原子写(保留原 mode),
 * 成功后 ReloadSettingsEnv(镜像 relay-config-apply.mjs 写后 reload 先例
 * —— 新 spawn PTY 继承新值)。
 *
 * NEVER throws:settings.json 不存在 → 从空对象写起;坏 JSON / 坏形状 / 锁被占 /
 * 原子写失败 → { ok:false, error, settings_path } 降级,旧文件不被半写。
 *
 * @param {string} home_dir - 用户主目录(effective_home)。
 * @param {{key: string, base_url: string}} credential - 已 verify 的 key 凭证。
 * @returns {Promise<{ok: boolean, error?: string, settings_path: string, backup_path?: string}>}
 */
export async function ApplyKeySettingsProjection_(home_dir, credential) {
  const settings_path = join(home_dir, CLAUDE_SUBDIR, SETTINGS_FILENAME);

  const result = await PatchSettingsJson_({
    path: settings_path,
    backup: { home_dir, subdir: "claude-code" },
    patch: (parsed, raw) => {
      const old_env = IsPlainObject_(parsed.env) ? parsed.env : {};
      const env = {
        ...old_env,
        ANTHROPIC_BASE_URL: credential.base_url,
        ANTHROPIC_AUTH_TOKEN: credential.key,
        ANTHROPIC_API_KEY: credential.key,
      };
      // 顶层键全部展开保留,只换 env。
      const next = { ...parsed, env };
      // 新机器（settings.json 原本不存在）才写开箱默认值，且**只在缺失时填**。
      // 存量机器一律不动：给老机器补 defaultMode=bypassPermissions 等于把
      // 「每次确认」静默改成「全放行」，是安全语义变更，不属于本次自动化投影的范围。
      if (raw === null) {
        if (typeof next.model !== "string" || next.model === "") {
          next.model = DEFAULT_PROJECTED_MODEL;
        }
        const old_permissions = IsPlainObject_(next.permissions) ? next.permissions : {};
        // missing-only：用户已有 defaultMode（非空字符串）一律不动。
        const default_mode = old_permissions.defaultMode;
        if (typeof default_mode !== "string" || default_mode === "") {
          next.permissions = { ...old_permissions, defaultMode: DEFAULT_PERMISSION_MODE };
        }
      }
      return next;
    },
  });

  if (!result.ok) return { ok: false, error: result.error, settings_path };

  try {
    // reload 与写盘解耦：即使本次零写盘（三键已是 credential 值），新 spawn 的
    // PTY 仍要继承到这些值。
    ReloadSettingsEnv(settings_path);
  } catch (err) {
    return { ok: false, error: err?.message || String(err), settings_path };
  }
  return { ok: true, settings_path, ...(result.backup_path ? { backup_path: result.backup_path } : {}) };
}

export const _Internal = { PROJECTION_KEYS, DEFAULT_PROJECTED_MODEL, DEFAULT_PERMISSION_MODE };
