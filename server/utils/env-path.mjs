// web/server/utils/env-path.mjs
//
// Windows 进程环境块里 PATH 的键名是 "Path"（大小写混合），Node 的 process.env
// 保留 OS 原始大小写。环境对象在这里是普通 JS 对象，`env.PATH` 在 Windows 上取到
// undefined —— 曾导致子 CLI 的 PATH 被覆盖成只剩 CLI 目录，CLI 找不到 git-bash
// 后 exit 1（Windows 用户 2026-11-19 现场）。所有读取/切分 PATH 的地方走这里，
// 不要各自写 case-insensitive 兜底。

/** PATH 列表分隔符：Windows 是 ";"，POSIX 是 ":"。 */
export function PathDelimiterFor_(platform = process.platform) {
  return platform === "win32" ? ";" : ":";
}

/** 找到 name 在 env 中的实际键名：精确命中优先，其次大小写不敏感的首个匹配。 */
export function FindEnvKey_(env, name) {
  if (!env || typeof env !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(env, name)) return name;
  const upper = String(name).toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper) return key;
  }
  return undefined;
}

/** 按 name 取值（大小写不敏感）；不存在时返回 undefined。 */
export function ReadEnv_(env, name) {
  const key = FindEnvKey_(env, name);
  return key === undefined ? undefined : env[key];
}

/** 按平台分隔符切分 PATH 列表并丢弃空项。 */
export function SplitPathList_(value, platform = process.platform) {
  if (typeof value !== "string" || value === "") return [];
  return value.split(PathDelimiterFor_(platform)).filter(Boolean);
}
