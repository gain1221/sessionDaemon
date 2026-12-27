// web/server/services/standby-auth.mjs
//
// The credential layer of one standby agent's HTTP surface (spec §4.9, plan m1-t13). Three credentials,
// one decision — and NOTHING here trusts 「请求来自本机」:
//
//   1. the OWNER TOKEN — minted only by the local CLI (standby-cli.mjs, never an HTTP interface), shown
//      once, stored as its sha256 under <agent>/owner-token.sha256. Scripts send it in the
//      x-standby-owner-token header; a hash compare decides. It works from ANY origin — a script does not
//      need a browser session, which is the whole point of a token (§4.9). A presented-but-wrong token is
//      a 401, never a quiet fall-through to reader: after a reset the old token's holder must be told the
//      token died, not be served reads as a passer-by.
//   2. the OWNER'S LOGIN COOKIE — meaningful only when the request is NOT local, the node is claimed, and
//      this is not portal mode: then the login gate's cookie verdict must carry EXACTLY the owner email
//      pinned in the agent's config. Re-claiming the node (a new owner.json) changes whom the login gate
//      serves — it never changes whom the standby agent belongs to; the pinned email is the rule (§4.9).
//      In portal mode no cookie is an owner credential (a per-user portal session is not the agent's owner
//      identity); the token is the only cookie-less owner credential there.
//   3. the external channel identity (§4.9 外部渠道身份) — milestone 3. When it lands it slots in as a
//      third branch with its own tests; nothing is pre-stubbed here.
//
// Everything else is a READER at most: a bare local request — a console operator, a relay-forwarded
// request, anything looped back through /node/<本机编号>/api/… — reads behind the login gate and nothing
// more (取值 8: 蓄意的本机攻击者不在首版范围, but localness is never a write credential). Localness comes
// from the kernel peer address only, the same rule as login-gate.mjs — never from a header the client
// controls.
//
// The READ range is deliberate (spec §4.9, review 810 #7): every identity the login gate passes reads every
// read interface of every assistant on this node (threads, requirements, memory, the owner's email); the
// route layer adds no second, per-owner check on reads. Its premises: the node is a PERSONAL node, and the
// login gate stands in front (nobody reads without the instance token, the bridge credential or a login
// cookie). Writes alone are bound to the owner (the token, or the owner's own cookie).
//
// The wake callback group (/_wake/*, plan resolved detail 6) uses the WAKE TOKEN instead: minted when a
// wake starts (CreateWakeTokenGuard.Mint — the service hands the token to the coordinator process's
// environment in M2), checked here by hash, dead the moment the wake ends (Drop). Only the hash is ever
// held in memory. It is the ONLY credential that group accepts: an owner token or cookie buys nothing on
// a wake callback, and a wake token buys nothing on the owner surface.

import { readFileSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";

import { IsLoopbackAddr } from "./headless-runner.mjs";
import { Sha256 } from "./standby-blobs.mjs";

// Constant-time hash compare (review: the hashes are public-ish digests, but the compare should not leak
// a prefix match). Length mismatch answers false without calling timingSafeEqual (it throws on unequal
// lengths).
const HashEquals_ = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
};

export const OWNER_TOKEN_HEADER = "x-standby-owner-token";
export const WAKE_TOKEN_HEADER = "x-standby-wake-token";

// The machine-readable code on every "invalid owner token" 401 (M1 review P1-1). A wrong/reset owner token is
// a FEATURE credential, not the browser's login session: the client's apiFetch bounces the whole app to the
// login gate on any 401 it cannot classify, so this 401 must say what it is. One constant, both sides (the
// client lists it in api-fetch.ts) — never an inline string match on the message.
export const OWNER_TOKEN_INVALID_CODE = "STANDBY_OWNER_TOKEN_INVALID";

// The stored owner-token hash (standby-cli writes it; a CLI delivery the service applies rewrites it).
// The file is the truth — read per request, no cache to go stale. Absent, unreadable or malformed → null:
// the token credential is unavailable, fail closed (the owner re-mints via the local CLI).
export function ReadOwnerTokenHash(paths) {
  try {
    const v = readFileSync(paths.owner_token, "utf8").trim();
    return /^[0-9a-f]{64}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

// Kernel-supplied peer address only (login-gate.mjs's rule): Origin/Forwarded/Host are client-controlled
// and never consulted. A request the node proxy looped back to this server lands here as loopback — the
// bare-local shape a relay-forwarded request produces (§4.9).
export function IsLocalRequest(req) {
  return IsLoopbackAddr(req?.socket?.remoteAddress);
}

/**
 * The one credential decision (§4.9), pure — the route layer gathers the facts. `gate` is the login
 * gate's verdict ({ok, mode, email} — req.gate_auth): the login gate has ALREADY run in front, and a
 * local request passed it at step one without any cookie being looked at.
 *
 * @returns {{ ok: true, role: "owner", via: "token"|"cookie", email: string }
 *         | { ok: true, role: "reader", via: "local"|"cookie"|"portal" }
 *         | { ok: false, status: 401, error: string }}
 */
export function DecideStandbyCredential({
  owner_token,
  token_sha256,
  is_local,
  portal,
  node_claimed,
  gate,
  owner_email,
}) {
  // 1. the owner token — any origin, one hash compare.
  if (owner_token != null) {
    if (token_sha256 != null && typeof owner_token === "string" && HashEquals_(Sha256(owner_token), token_sha256)) {
      return { ok: true, role: "owner", via: "token", email: owner_email };
    }
    return { ok: false, status: 401, error: "invalid owner token", code: OWNER_TOKEN_INVALID_CODE };
  }

  // 2. a local request the login gate ACCEPTED — a reader, nothing more. This is also exactly what a
  //    relay-forwarded request looks like when it arrives (the node proxy loops back to this server,
  //    carrying the internal bridge credential), so that path needs no rule of its own.
  //    spec 2026-12-08-shared-node-identity-isolation §4.2：裸 loopback 不再是凭证 —— 共享机器上
  //    任何 OS 用户都能连 127.0.0.1:PORT，reader 也不是白给的，必须过门（本机 token / 内部桥接 /
  //    owner cookie）。
  if (is_local && gate?.ok === true) return { ok: true, role: "reader", via: "local" };

  // 3. the owner's login cookie — non-local, claimed node, not portal, and the cookie email IS the
  //    pinned owner email. Anything else the gate passed stays a reader: another logged-in user, or a
  //    portal session (a portal user is not the agent's owner).
  if (!portal && node_claimed === true && gate?.ok === true && gate.mode === "cookie" && gate.email === owner_email) {
    return { ok: true, role: "owner", via: "cookie", email: owner_email };
  }
  if (gate?.ok === true) return { ok: true, role: "reader", via: gate.mode };

  return { ok: false, status: 401, error: "unauthorized" };
}

/**
 * The per-wake callback tokens (plan resolved detail 6). One guard per agent, owned by the service
 * runtime: Mint at the wake's start (the token goes to the coordinator's environment, never to disk),
 * Drop at its end — 「只在该唤醒进行中有效」 is the guard's own lifetime, not a timestamp to check.
 * Only the token's hash is kept; Check never reveals whether a wake id exists (a wrong token and an
 * unknown wake are the same 401).
 */
export function CreateWakeTokenGuard({ random = () => randomBytes(32).toString("base64url") } = {}) {
  const live = new Map(); // wake_id → sha256 of the token minted for that wake
  return {
    Mint(wake_id) {
      const token = random();
      live.set(wake_id, Sha256(token));
      return token;
    },
    Check(wake_id, header) {
      const expected = live.get(wake_id);
      return expected != null && typeof header === "string" && HashEquals_(Sha256(header), expected);
    },
    Drop(wake_id) {
      live.delete(wake_id);
    },
  };
}
