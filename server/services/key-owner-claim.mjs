// web/server/services/key-owner-claim.mjs
//
// Key-fingerprint ownership claim (spec
// 2026-12-13-loopback-key-login-preauth-design §3.1/§3.2).
//
// A business-key login carries no email, so the owner-claim state machine in
// owner-claim.mjs (email-based) cannot express "this instance belongs to the
// person holding THIS key". This module records exactly that — as a SHA-256
// fingerprint, never the key itself — in `~/.sessionDae/key-owner.json`.
//
// It is what lets a business-key user log in on their own machine (loopback)
// without the instance token, while keeping 2026-12-08's local isolation: on
// a shared host another OS user is on loopback too, and their own valid key
// must not open (or re-key) an instance that belongs to someone else.
//
// Rules:
//   - An SSO claim (owner.json) always wins: see DecideKeyOwnerAction_.
//   - `rm key-owner.json` is the escape hatch, same as `rm owner.json`.
//   - Corrupt / unreadable file reads as "unclaimed" and never throws.
//   - The file is written 0600 through a same-directory tmp file.

import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

const CLAIM_DIR = ".sessionDae";
const CLAIM_FILE = "key-owner.json";
const OWNER_ONLY_MODE = 0o600;

/** SHA-256 hex of the key string. The only thing ever persisted about a key. */
export function KeyFingerprint_(key) {
  return createHash("sha256").update(String(key ?? ""), "utf8").digest("hex");
}

export function KeyOwnerClaimPath_(home_dir) {
  return join(home_dir, CLAIM_DIR, CLAIM_FILE);
}

function ReadClaimFile_(path) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { claimed: false };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { claimed: false };
  if (typeof parsed.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(parsed.fingerprint)) {
    return { claimed: false };
  }
  const claimed_at = Number.isFinite(parsed.claimed_at) ? parsed.claimed_at : null;
  return { claimed: true, fingerprint: parsed.fingerprint, claimed_at };
}

/** @returns {{ claimed: false } | { claimed: true, fingerprint: string, claimed_at: number|null }} */
export function ReadKeyOwnerClaim_(home_dir) {
  const path = KeyOwnerClaimPath_(home_dir);
  try {
    if (!existsSync(path)) return { claimed: false };
    return ReadClaimFile_(path);
  } catch {
    return { claimed: false };
  }
}

function WriteTmp_(path, value) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(JSON.stringify(value, null, 2), "utf8");
  let fd;
  try {
    fd = openSync(tmp, "w", OWNER_ONLY_MODE);
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset);
      if (written <= 0) throw new Error("failed to write key-owner claim tmp file");
      offset += written;
    }
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* best effort */ } }
    try { unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
  closeSync(fd);
  return tmp;
}

function Finish_(path) {
  try { chmodSync(path, OWNER_ONLY_MODE); } catch { /* best effort */ }
}

/**
 * First claim: atomic EXCLUSIVE create, so of two concurrent first logins
 * exactly one wins. Claiming again with the SAME fingerprint is a no-op;
 * a different fingerprint throws `key_owner_already_claimed` and leaves the
 * winner's claim untouched.
 */
export function ClaimKeyOwner_(home_dir, fingerprint, now_ms = Date.now()) {
  const path = KeyOwnerClaimPath_(home_dir);
  const existing = ReadClaimFile_(path);
  if (existing.claimed) {
    if (existing.fingerprint === fingerprint) return;
    throw AlreadyClaimed_();
  }
  const tmp = WriteTmp_(path, { fingerprint, claimed_at: Number.isFinite(now_ms) ? now_ms : Date.now() });
  try {
    // link(2) fails with EEXIST when the target is there: rename would let
    // the last writer win silently.
    linkSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* best effort */ }
    if (err && err.code === "EEXIST") {
      const winner = ReadClaimFile_(path);
      if (winner.claimed && winner.fingerprint === fingerprint) return;
      throw AlreadyClaimed_();
    }
    throw err;
  }
  try { unlinkSync(tmp); } catch { /* best effort */ }
  Finish_(path);
}

/**
 * Move the claim to `fingerprint` unconditionally (atomic replace). Used
 * after an AUTHENTICATED key login succeeded: the owner changed keys, and the
 * claim must follow or the new key could not log in token-free next time.
 */
export function AdoptKeyOwner_(home_dir, fingerprint, now_ms = Date.now()) {
  const path = KeyOwnerClaimPath_(home_dir);
  const tmp = WriteTmp_(path, { fingerprint, claimed_at: Number.isFinite(now_ms) ? now_ms : Date.now() });
  renameSync(tmp, path);
  Finish_(path);
}

function AlreadyClaimed_() {
  const err = new Error("key_owner_already_claimed: this instance belongs to a different business key");
  err.code = "key_owner_already_claimed";
  return err;
}

/**
 * May an UNAUTHENTICATED loopback caller log in with a key whose fingerprint
 * is `fingerprint`? Pure.
 *
 * @param {{ sso_claim: {claimed: boolean}, key_owner_claim: {claimed: boolean, fingerprint?: string},
 *           stored_key_fingerprint?: string|null, fingerprint: string }} o
 * @returns {"allow"|"deny"}
 */
export function DecideKeyOwnerAction_({
  sso_claim,
  key_owner_claim,
  stored_key_fingerprint,
  fingerprint,
} = {}) {
  if (typeof fingerprint !== "string" || fingerprint.length === 0) return "deny";
  // An instance owned by a logged-in SSO account is never taken over by an
  // unauthenticated key login.
  if (sso_claim?.claimed === true) return "deny";
  if (key_owner_claim?.claimed === true) {
    return key_owner_claim.fingerprint === fingerprint ? "allow" : "deny";
  }
  // No claim recorded yet, but a key credential is stored: an instance that
  // was using a key before claims existed. Only that same key may enter.
  if (typeof stored_key_fingerprint === "string" && stored_key_fingerprint.length > 0) {
    return stored_key_fingerprint === fingerprint ? "allow" : "deny";
  }
  // Fresh instance: the first verified key becomes the owner.
  return "allow";
}
