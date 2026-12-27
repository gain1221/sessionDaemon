// web/server/services/portal-cookie.mjs
//
// `portal_session` cookie for the standalone browser node v2 multi-user portal.
//
// Stateless HMAC-SHA256 value: `${exp_ms}.${email}.${hmac_hex}` where
// hmac = HMAC-SHA256(secret, `${exp_ms}.${email}`). Mirrors the gate-cookie
// (web/server/services/gate-cookie.mjs) shape so the two coexist on the same
// Cookie header without interference.
//
// The signing secret is derived from PORTAL_MASTER_KEY (env-supplied, so it
// survives process restarts) via a fixed label:
//   secret = HMAC-SHA256(portal_master_key, "portal-cookie-secret-v1") as hex.
// Deriving (rather than using the master key directly) keeps the cookie secret
// disjoint from any other consumer of PORTAL_MASTER_KEY.
//
// 30-day TTL with sliding renewal: `renew` is true once the value is at least
// PORTAL_COOKIE_RENEW_AFTER_MS old (derived from `issued = exp - TTL`), so the
// portal re-issues Set-Cookie at most once per day per client.
//
// Cookie attributes default to host-only + SameSite=Lax: Path=/, HttpOnly,
// NO Domain, NO Secure — mirrors the gate-cookie defaults, so plain-http
// deployments keep working unchanged. When the portal is embedded as a
// third-party iframe (Feishu workbench), callers pass `cross_site: true`,
// which arms `SameSite=None; Secure` so the browser actually sends the
// cookie in that cross-site context.

import { createHmac, timingSafeEqual } from "node:crypto";

import { KeyId_ } from "./portal-master-key.mjs";

export const PORTAL_COOKIE_NAME = "portal_session";
export const PORTAL_COOKIE_TTL_MS = 30 * 24 * 60 * 60 * 1000;       // 30 days
export const PORTAL_COOKIE_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;    // re-issue at most once/day
export const PORTAL_COOKIE_MAX_AGE_S = PORTAL_COOKIE_TTL_MS / 1000; // 2592000

const SIG_HEX_RE = /^[0-9a-f]{64}$/;
const EXP_RE = /^[0-9]+$/;
// 密钥编号前缀（I15）：`k<12 位十六进制>.`。没有前缀的值是轮换之前签发的。
const KEY_ID_PREFIX_RE = /^k([0-9a-f]{12})\./;

// Derive the cookie signing secret from PORTAL_MASTER_KEY using a fixed label.
// portal_master_key: 32-byte Buffer. Returns 64-hex-char secret.
export function DerivePortalCookieSecret_(portal_master_key) {
  if (!Buffer.isBuffer(portal_master_key) || portal_master_key.length !== 32) {
    throw new Error("DerivePortalCookieSecret_: portal_master_key must be 32-byte Buffer");
  }
  return createHmac("sha256", portal_master_key).update("portal-cookie-secret-v1").digest("hex");
}

/**
 * 把主密钥环换算成 cookie 签名密钥环：{ current, current_id, previous?, previous_id }。
 * 没有上一把密钥时 previous 为 undefined。
 */
export function PortalCookieSecretRing_({ current_key, current_id, previous_key, previous_id }) {
  const rotating = Boolean(previous_key) && KeyId_(previous_key) !== (current_id ?? KeyId_(current_key));
  return {
    current: DerivePortalCookieSecret_(current_key),
    current_id: current_id ?? KeyId_(current_key),
    previous: rotating ? DerivePortalCookieSecret_(previous_key) : undefined,
    previous_id: rotating ? (previous_id ?? KeyId_(previous_key)) : null,
    // 只有轮换期间签发的 cookie 才带密钥编号：这个版本之前的代码不认识带编号的值，
    // 升级后如果回滚到旧版本，带编号的 cookie 会被当成无效，用户要重新登录。
    versioned: rotating,
  };
}

/** 新签发 cookie 时使用的密钥编号：轮换期间是当前密钥的编号，否则为 null（不带编号）。 */
export function IssuingKeyId_(ring) {
  return ring?.versioned ? ring.current_id : null;
}

/**
 * 从 ctx 取 cookie 签名密钥环（ctx.portal_master_key + 可选的 ctx.portal_master_key_previous）。
 * 主密钥缺失或格式不对时返回 null，调用方按未配置处理。
 */
export function PortalCookieSecretRingForCtx_(ctx) {
  if (!Buffer.isBuffer(ctx?.portal_master_key) || ctx.portal_master_key.length !== 32) return null;
  const previous = ctx?.portal_master_key_previous;
  const previous_key = Buffer.isBuffer(previous) && previous.length === 32 ? previous : null;
  return PortalCookieSecretRing_({ current_key: ctx.portal_master_key, previous_key });
}

/** 按密钥编号取签名密钥。secret 可以是单个密钥字符串，也可以是密钥环。 */
function SecretForKey_(secret, key_id) {
  if (typeof secret !== "string" && (typeof secret !== "object" || secret === null)) return null;
  // 只给一个密钥字符串：没有可选择的密钥，编号不参与判断，直接用它验证。
  if (typeof secret === "string") return secret;
  if (key_id === null) return secret.current ?? null;
  if (key_id === secret.current_id) return secret.current ?? null;
  if (key_id === secret.previous_id) return secret.previous ?? null;
  return null;
}

function ComputeSig_({ exp_ms, email, secret }) {
  return createHmac("sha256", secret).update(`${exp_ms}.${email}`).digest("hex");
}

/**
 * Sign a portal cookie value. 给了 key_id 时值前面带密钥编号前缀。
 * @returns {string} `[k<key_id>.]${exp_ms}.${email}.${hmac_hex}`
 */
export function SignPortalCookieValue_({ email, secret, now_ms = Date.now(), key_id = null } = {}) {
  if (typeof email !== "string" || email.length === 0) {
    throw new Error("portal cookie: email required");
  }
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("portal cookie: secret required");
  }
  const exp_ms = now_ms + PORTAL_COOKIE_TTL_MS;
  const body = `${exp_ms}.${email}.${ComputeSig_({ exp_ms, email, secret })}`;
  return key_id ? `k${key_id}.${body}` : body;
}

/**
 * Verify a portal cookie value. Email may contain dots: the value splits on
 * the first "." (exp) and the last "." (signature), everything between is email.
 *
 * `secret` is a signing secret or a ring from PortalCookieSecretRing_. A value
 * that carries a key id is verified with that key only. A value without one
 * (issued before a rotation) is tried under the current key, then under the
 * previous key; in the second case `renew` is true so the caller re-issues
 * the cookie under the current key.
 *
 * @returns {{ ok: true, email: string, renew: boolean } | { ok: false }}
 */
export function VerifyPortalCookieValue_({ value, secret, now_ms = Date.now() } = {}) {
  if (typeof value !== "string" || !secret) {
    return { ok: false };
  }
  const prefixed = KEY_ID_PREFIX_RE.exec(value);
  const key_id = prefixed ? prefixed[1] : null;
  const body = prefixed ? value.slice(prefixed[0].length) : value;

  const first_dot = body.indexOf(".");
  const last_dot = body.lastIndexOf(".");
  if (first_dot <= 0 || last_dot <= first_dot + 1 || last_dot === body.length - 1) {
    return { ok: false };
  }
  const exp_raw = body.slice(0, first_dot);
  const email = body.slice(first_dot + 1, last_dot);
  const sig_hex = body.slice(last_dot + 1);
  if (!EXP_RE.test(exp_raw) || !SIG_HEX_RE.test(sig_hex)) return { ok: false };
  const exp_ms = Number(exp_raw);
  if (now_ms >= exp_ms) return { ok: false };

  const current_secret = SecretForKey_(secret, null);
  if (key_id !== null || MatchesSig_({ exp_ms, email, sig_hex, secret: current_secret })) {
    const picked = SecretForKey_(secret, key_id);
    if (picked && MatchesSig_({ exp_ms, email, sig_hex, secret: picked })) {
      const rotated = typeof secret !== "string" && picked !== secret.current;
      return Finish_(exp_ms, email, now_ms, rotated);
    }
    return { ok: false };
  }
  // 没有编号、当前密钥验不过：轮换之前签发的值，用上一把密钥再验一次。
  const previous = typeof secret === "string" ? null : secret.previous;
  if (previous && MatchesSig_({ exp_ms, email, sig_hex, secret: previous })) {
    return Finish_(exp_ms, email, now_ms, true);
  }
  return { ok: false };
}

function MatchesSig_({ exp_ms, email, sig_hex, secret }) {
  if (typeof secret !== "string" || secret.length === 0) return false;
  const expected = Buffer.from(ComputeSig_({ exp_ms, email, secret }), "hex");
  const actual = Buffer.from(sig_hex, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function Finish_(exp_ms, email, now_ms, rotated) {
  const issued_ms = exp_ms - PORTAL_COOKIE_TTL_MS;
  const renew = rotated || (now_ms - issued_ms) >= PORTAL_COOKIE_RENEW_AFTER_MS;
  return { ok: true, email, renew };
}

/**
 * Build the Set-Cookie header for a freshly minted portal cookie (host-only:
 * no Domain, no Secure). `cross_site: true` switches to `SameSite=None;
 * Secure` for third-party iframe embeds; the default keeps Lax.
 */
export function FormatPortalCookieHeader_({ email, secret, now_ms = Date.now(), cross_site = false, key_id = null } = {}) {
  const attrs = cross_site ? "SameSite=None; Secure" : "SameSite=Lax";
  return `${PORTAL_COOKIE_NAME}=${SignPortalCookieValue_({ email, secret, now_ms, key_id })}; Path=/; Max-Age=${PORTAL_COOKIE_MAX_AGE_S}; HttpOnly; ${attrs}`;
}

/** Set-Cookie header that expires the portal cookie in place. */
export function FormatPortalCookieClearHeader_({ cross_site = false } = {}) {
  const attrs = cross_site ? "SameSite=None; Secure" : "SameSite=Lax";
  return `${PORTAL_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; ${attrs}`;
}

// ParseCookieHeader_ is shared with gate-cookie — re-export to avoid duplication.
export { ParseCookieHeader_ } from "./gate-cookie.mjs";
