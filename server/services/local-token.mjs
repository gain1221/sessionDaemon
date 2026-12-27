// web/server/services/local-token.mjs
//
// 本机（loopback）访问的实例凭证（spec 2026-12-08-shared-node-identity-isolation §4.1）。
//
// loopback 不再等于「本人」：共享机器上 TCP 不携带 uid，任何 OS 用户都能连
// 127.0.0.1:PORT。本模块提供那个缺失的凭证 —— 一个只有实例 owner 能读到的
// 0600 文件（~/.sessionDae/local-token）。它只在 loopback 上生效，远程访问
// 仍走 device flow / gate cookie / portal cookie。
//
// 铁律：
//   - read-or-create，损坏/不可读一律返回 null（fail closed），**绝不重新生成**
//     —— 重新生成会静默作废所有本机 cookie。轮换 = 运维 rm 文件 + 重启。
//   - 比较一律常量时间。
//   - cookie 名必须随 token 变化：浏览器 cookie 作用域**不含端口**，同机多实例
//     （宿主机不同端口 / 容器随机端口）同名 cookie 会互相覆盖。

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HappyDir_ } from "./machine-identity.mjs";

export const LOCAL_TOKEN_HEADER = "x-sessiondae-local-token";
export const LOCAL_TOKEN_QUERY = "local_token";
// relay 桥接（node-api-request）用的进程内凭证头，与本机 token 是两套东西：
// 前者只存在于进程内存、每进程随机；后者是 owner 可读的持久化文件。
export const INTERNAL_TOKEN_HEADER = "x-sessiondae-internal";
export const LOCAL_COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60; // 30 天，与 gate cookie 对齐

// 32 字节 base64url（无 padding）恒为 43 字符。
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function LocalTokenPath_(home_dir) {
  return join(HappyDir_(home_dir), "local-token");
}

function ReadExistingToken_(path) {
  const raw = readFileSync(path, "utf8").trim();
  if (!TOKEN_RE.test(raw)) {
    throw new Error(`local-token is corrupt (expected 43 base64url chars): ${path}`);
  }
  return raw;
}

/**
 * 读取本机 token；不存在则创建。
 * @returns {string|null} null = fail closed（读失败/损坏/无法创建），调用方必须按「无凭证」处理。
 */
export function ReadOrCreateLocalToken_(home_dir) {
  const path = LocalTokenPath_(home_dir);
  try {
    if (existsSync(path)) return ReadExistingToken_(path);

    const dir = HappyDir_(home_dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* best effort */ }

    const token = randomBytes(32).toString("base64url");
    try {
      writeFileSync(path, token, { mode: 0o600, flag: "wx" });
    } catch (err) {
      // 输给并发创建者：保留赢家的 token。
      if (err && err.code === "EEXIST") return ReadExistingToken_(path);
      throw err;
    }
    try { chmodSync(path, 0o600); } catch { /* best effort */ }
    return token;
  } catch (err) {
    console.warn(`[local-token] unavailable (fail closed): ${err?.message || err}`);
    return null;
  }
}

/**
 * 只读版本：token 不存在 / 损坏 / 不可读一律 null，**绝不创建**。
 * 本机 CLI（`sessionDae login` 的 login-nudge）用它 —— 铸造本机 token 是
 * 服务端 boot 的职责，CLI 不该在用户 home 里凭空造一个。
 *
 * @returns {string|null}
 */
export function ReadLocalToken_(home_dir) {
  const path = LocalTokenPath_(home_dir);
  try {
    if (!existsSync(path)) return null;
    return ReadExistingToken_(path);
  } catch {
    return null;
  }
}

/** 常量时间字符串比较；长度不等或非字符串直接 false（不抛）。 */
export function TokenEquals_(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const buf_a = Buffer.from(a, "utf8");
  const buf_b = Buffer.from(b, "utf8");
  if (buf_a.length !== buf_b.length) return false;
  return timingSafeEqual(buf_a, buf_b);
}

/** per-instance cookie 名：token 的 sha256 前 8 位（token 轮换即失效，符合预期）。 */
export function LocalCookieName_(token) {
  const digest = createHash("sha256").update(String(token ?? ""), "utf8").digest("hex");
  return `sessionDae_local_${digest.slice(0, 8)}`;
}

/** Set-Cookie 头：host-only（无 Domain）、无 Secure（部署是明文 http）、SameSite=Lax。 */
export function FormatLocalCookieHeader_({ token, max_age_s = LOCAL_COOKIE_MAX_AGE_S }) {
  return `${LocalCookieName_(token)}=${token}; Path=/; Max-Age=${max_age_s}; HttpOnly; SameSite=Lax`;
}
