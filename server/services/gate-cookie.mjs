// web/server/services/gate-cookie.mjs
//
// `sessionDae_gate` session cookie for the web login gate (spec §4.3).
//
// Stateless HMAC-SHA256 value: `${exp_ms}.${email}.${hmac_hex}` where
// hmac = HMAC-SHA256(secret, `${exp_ms}.${email}`). The signing secret is a
// 64-hex-char random value persisted 0600 at ~/.sessionDae/gate-secret
// (dir 0700), created on first use and never regenerated — regenerating would
// silently invalidate every live session, so a corrupt/unreadable file throws
// and the gate caller converts that to a fail-closed 401.
//
// Cookie attributes default to host-only + SameSite=Lax: Path=/, HttpOnly,
// NO Domain (cookie must follow the bare `IP:port` origin), NO Secure
// (deployments are plain http behind a container port mapping). When the
// portal is embedded as a third-party iframe (Feishu workbench), callers
// pass `cross_site: true`, which arms `SameSite=None; Secure` so the
// browser actually sends the cookie in that cross-site context.
//
// 30-day TTL with sliding renewal: `renew` is true once the value is at least
// GATE_COOKIE_RENEW_AFTER_MS old (derived from `issued = exp - TTL`), so the
// gate re-issues Set-Cookie at most once per day per client.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const GATE_COOKIE_NAME = "sessionDae_gate";
export const GATE_COOKIE_TTL_MS = 30 * 24 * 60 * 60 * 1000;       // 30 days
export const GATE_COOKIE_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;    // re-issue at most once/day
export const GATE_COOKIE_MAX_AGE_S = GATE_COOKIE_TTL_MS / 1000;   // 2592000

const SECRET_HEX_RE = /^[0-9a-f]{64}$/;
const SIG_HEX_RE = /^[0-9a-f]{64}$/;
const EXP_RE = /^[0-9]+$/;

export function GateSecretPath_(home_dir) {
  return join(home_dir, ".sessionDae", "gate-secret");
}

function ReadExistingSecret_(path) {
  const raw = readFileSync(path, "utf8");
  const secret = raw.trim();
  if (!SECRET_HEX_RE.test(secret)) {
    throw new Error(`web gate-secret is corrupt (expected 64 hex chars): ${path}`);
  }
  return secret;
}

/**
 * Read-or-create the gate signing secret.
 * @param {string} home_dir - canonical home (locates ~/.sessionDae/gate-secret)
 * @returns {string} 64 hex chars
 * @throws when the existing file is unreadable/corrupt (caller fails closed —
 *         NEVER regenerate on read error)
 */
export function ReadOrCreateGateSecret_(home_dir) {
  const path = GateSecretPath_(home_dir);
  if (existsSync(path)) return ReadExistingSecret_(path);

  const dir = join(home_dir, ".sessionDae");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }

  const secret = randomBytes(32).toString("hex");
  try {
    writeFileSync(path, secret, { mode: 0o600, flag: "wx" });
  } catch (err) {
    // Lost a create race: keep the winner's secret.
    if (err && err.code === "EEXIST") return ReadExistingSecret_(path);
    throw err;
  }
  try { chmodSync(path, 0o600); } catch { /* best effort */ }
  return secret;
}

function ComputeGateSignature_({ exp_ms, email, secret }) {
  return createHmac("sha256", secret).update(`${exp_ms}.${email}`).digest("hex");
}

function NormalizeIdentity_({ email, secret }) {
  if (typeof email !== "string" || email.length === 0) {
    throw new Error("gate cookie: email is required");
  }
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("gate cookie: secret is required");
  }
}

/**
 * Sign a gate cookie value.
 * @returns {string} `${exp_ms}.${email}.${hmac_hex}`
 */
export function SignGateCookieValue_({ email, secret, now_ms = Date.now() } = {}) {
  NormalizeIdentity_({ email, secret });
  const exp_ms = now_ms + GATE_COOKIE_TTL_MS;
  return `${exp_ms}.${email}.${ComputeGateSignature_({ exp_ms, email, secret })}`;
}

/**
 * Verify a gate cookie value. Email may contain dots: the value splits on the
 * first "." (exp) and the last "." (signature), everything between is email.
 * @returns {{ ok: true, email: string, renew: boolean } | { ok: false }}
 */
export function VerifyGateCookieValue_({ value, secret, now_ms = Date.now() } = {}) {
  if (typeof value !== "string" || typeof secret !== "string" || secret.length === 0) {
    return { ok: false };
  }
  const first_dot = value.indexOf(".");
  const last_dot = value.lastIndexOf(".");
  if (first_dot <= 0 || last_dot <= first_dot + 1 || last_dot === value.length - 1) {
    return { ok: false };
  }
  const exp_raw = value.slice(0, first_dot);
  const email = value.slice(first_dot + 1, last_dot);
  const sig_hex = value.slice(last_dot + 1);
  if (!EXP_RE.test(exp_raw) || !SIG_HEX_RE.test(sig_hex)) return { ok: false };

  const exp_ms = Number(exp_raw);
  const expected = Buffer.from(ComputeGateSignature_({ exp_ms, email, secret }), "hex");
  const actual = Buffer.from(sig_hex, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false };
  }
  if (now_ms >= exp_ms) return { ok: false };

  const issued_ms = exp_ms - GATE_COOKIE_TTL_MS;
  const renew = (now_ms - issued_ms) >= GATE_COOKIE_RENEW_AFTER_MS;
  return { ok: true, email, renew };
}

/**
 * Build the Set-Cookie header for a freshly minted gate cookie (host-only:
 * no Domain, no Secure). `cross_site: true` switches to `SameSite=None;
 * Secure` for third-party iframe embeds; the default keeps Lax.
 */
export function FormatGateCookieHeader_({ email, secret, now_ms = Date.now(), cross_site = false } = {}) {
  const value = SignGateCookieValue_({ email, secret, now_ms });
  const attrs = cross_site ? "SameSite=None; Secure" : "SameSite=Lax";
  return `${GATE_COOKIE_NAME}=${value}; Path=/; Max-Age=${GATE_COOKIE_MAX_AGE_S}; HttpOnly; ${attrs}`;
}

/** Set-Cookie header that expires the gate cookie in place. */
export function FormatGateCookieClearHeader_({ cross_site = false } = {}) {
  const attrs = cross_site ? "SameSite=None; Secure" : "SameSite=Lax";
  return `${GATE_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; ${attrs}`;
}

/**
 * Parse a Cookie request header. Malformed segments (no "=", empty name) are
 * ignored; later duplicates win.
 * @returns {Record<string,string>}
 */
export function ParseCookieHeader_(header) {
  const out = {};
  if (typeof header !== "string" || header.length === 0) return out;
  for (const segment of header.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    if (!name) continue;
    out[name] = trimmed.slice(eq + 1).trim();
  }
  return out;
}