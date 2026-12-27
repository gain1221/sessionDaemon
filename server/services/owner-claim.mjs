// web/server/services/owner-claim.mjs
// Owner claim for the cookie login gate (issue #20, spec §4.2).
// `~/.sessionDae/owner.json` names the single owner email of this node; the
// state machine decides whether a completed device-flow login may write
// credentials at all. v2: a browser flow may claim an unclaimed node (the first
// completed device flow wins, spec §1.3 accepted risk), and an existing claim
// can never be overwritten by another email.
// Mirrors the atomic-write convention of key-credential-store.mjs.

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
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export const SOURCE_BROWSER = "browser";
export const SOURCE_CLI_STARTUP = "cli_startup";
export const SOURCE_UPSTREAM_401 = "upstream_401";
export const SOURCE_CLI_LOGIN = "cli_login";

const CLAIM_DIR = ".sessionDae";
const CLAIM_FILE = "owner.json";
const OWNER_ONLY_MODE = 0o600;

// Sources allowed to perform the FIRST claim (v2 §5.1 / §1.3 accepted risk:
// a fresh node's first completed device flow becomes the owner; the email is
// left on record in owner.json and `rm owner.json` re-opens the claim).
const FIRST_CLAIM_SOURCES_ = new Set([SOURCE_CLI_STARTUP, SOURCE_CLI_LOGIN, SOURCE_BROWSER]);

function IsPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Emails are compared as trimmed strings, never case folded (spec §4.2 review).
function NormalizeEmail_(email) {
  return typeof email === "string" ? email.trim() : "";
}

export function OwnerClaimPath_(home_dir) {
  return join(home_dir || homedir(), CLAIM_DIR, CLAIM_FILE);
}

function ParseClaimObject_(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return IsPlainObject(parsed) ? parsed : null;
}

// Fully usable record: usable email AND usable claimed_at.
function ReadUsableClaim_(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const parsed = ParseClaimObject_(raw);
  if (!parsed) return null;
  const email = NormalizeEmail_(parsed.email);
  if (email.length === 0) return null;
  if (!Number.isFinite(parsed.claimed_at)) return null;
  return { email, claimed_at: parsed.claimed_at };
}

// Identity present even if the rest of the record is unusable. Used by the
// anti-overwrite check: a partially-corrupt owner.json must still shield its
// email from being replaced by a different one.
function ReadClaimedEmail_(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const parsed = ParseClaimObject_(raw);
  if (!parsed) return null;
  const email = NormalizeEmail_(parsed.email);
  return email.length > 0 ? email : null;
}

// Tmp half of key-credential-store.mjs AtomicWriteJson_ (ported verbatim,
// minus the rename: tmp = `${path}.${pid}.${randomUUID()}.tmp`, 0600 + fsync;
// failure unlinks tmp and rethrows; credential dir 0700 recursive). The caller
// picks the commit primitive: linkSync for the exclusive first-claim create,
// renameSync for the in-place repair of an existing same-email record.
function WriteClaimTmp_(path, value) {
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
      if (written <= 0) throw new Error("failed to write owner claim tmp file");
      offset += written;
    }
    try { chmodSync(tmp, OWNER_ONLY_MODE); } catch {}
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
  try { closeSync(fd); } catch {}
  return tmp;
}

// Atomic replace (rename). Only used once exclusivity is already established
// by the caller — in-place repair of an existing same-email record — never to
// install a first claim: rename has no EEXIST, so two concurrent first-claimers
// would BOTH "succeed" and the last one would silently win.
function AtomicWriteJson_(path, value) {
  const tmp = WriteClaimTmp_(path, value);
  try {
    renameSync(tmp, path);
    try { chmodSync(path, OWNER_ONLY_MODE); } catch {}
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

// → { claimed: true, email, claimed_at } | { claimed: false }
// Corrupt/malformed file → { claimed: false }: never throws, and a missing or
// unreadable file means "unclaimed", which the escape hatch (rm owner.json)
// relies on.
export function ReadOwnerClaim_(home_dir) {
  try {
    const usable = ReadUsableClaim_(OwnerClaimPath_(home_dir));
    if (!usable) return { claimed: false };
    return { claimed: true, email: usable.email, claimed_at: usable.claimed_at };
  } catch {
    return { claimed: false };
  }
}

// Bounded retries while concurrent writers keep deciding the race for us.
const CLAIM_ATTEMPTS_ = 16;

function ThrowAlreadyClaimed_() {
  const err = new Error("owner_already_claimed: a different owner email already claimed this node");
  err.code = "owner_already_claimed";
  throw err;
}

// An extractable email on disk decides everything: the same email may only
// repair a partially-unusable record in place (identity preserved, fresh
// claimed_at), a different email is always refused.
// → "resolved" (caller must return) | "absent" (no extractable identity on disk)
function ResolveExistingClaim_(path, normalized_email, claimed_at) {
  const existing_email = ReadClaimedEmail_(path);
  if (existing_email === null) return "absent";
  if (existing_email !== normalized_email) ThrowAlreadyClaimed_();
  // A record with an email but no usable claimed_at reads as unclaimed; a
  // same-email write must repair it, otherwise callers report success while
  // every reader (browser path included) keeps seeing an unclaimed node.
  if (ReadUsableClaim_(path) === null) {
    AtomicWriteJson_(path, { email: normalized_email, claimed_at });
  }
  return "resolved";
}

// 0600 write. The FIRST claim is an EXCLUSIVE create (linkSync, EEXIST for
// losers) so concurrent first-claimers can never both win — multi-process
// startup/`sessionDae login` races must not let a claimed email be replaced.
// Same email → idempotent no-op (or, for a partially-unusable record, an
// identity-preserving repair). Different email on an already claimed node →
// THROWS `owner_already_claimed` (a claim can never be overwritten).
//
// The ONLY sanctioned way past that rule is `sessionDae login --rebind`, and
// it goes through BackupOwnerClaim_ first: the previous owner's record is
// preserved on disk, never destroyed. Handing a box from one person to another
// is a real workflow (2026-11-23: a container copied between users), but an
// auditable trail of who owned it before is not optional.
//
// Ordering is QUARANTINE-then-copy, not copy-then-delete:
//   rename(owner.json → .pre-rebind-<ts>)   ← atomic; the claim leaves the path
//   if the copy is unusable → rename back    ← fail CLOSED, node stays claimed
// A missing owner.json reads as UNCLAIMED, so any crash window that leaves the
// path empty silently re-opens the node to whoever logs in first. Turning the
// backup itself into the rename removes that window entirely: after the atomic
// rename the node is unclaimed BY INTENT (the caller is mid-takeover), and if
// the process dies there the backup file is on disk for the operator to restore.
export function BackupOwnerClaim_(home_dir, now_ms = Date.now()) {
  const path = OwnerClaimPath_(home_dir);
  if (!existsSync(path)) return null;
  const stamp = new Date(Number.isFinite(now_ms) ? now_ms : Date.now())
    .toISOString()
    .replace(/[:.]/g, "-");
  const backup = `${path}.pre-rebind-${stamp}`;
  try {
    renameSync(path, backup);
    return backup;
  } catch (err) {
    // Fail CLOSED: if we cannot move the old claim aside we must not proceed
    // (the caller would then overwrite it).
    const e = new Error(`owner_claim_backup_failed: ${err?.message || err}`);
    e.code = "owner_claim_backup_failed";
    throw e;
  }
}

/**
 * Undo a `BackupOwnerClaim_` — used when a takeover aborts AFTER the claim was
 * moved aside (identity rotation failed). Without it the node would be left
 * unclaimed with the previous owner's claim only in a backup file, i.e. open
 * to whoever logs in first. Never throws: a failed restore prints the backup
 * path so the operator can move it back by hand.
 *
 * @returns {boolean} true when the claim is back at the canonical path.
 */
export function RestoreOwnerClaim_(backup_path, home_dir) {
  if (typeof backup_path !== "string" || backup_path.length === 0) return false;
  try {
    renameSync(backup_path, OwnerClaimPath_(home_dir));
    return true;
  } catch (err) {
    console.error(
      "[owner-claim] restore failed — move it back manually:",
      backup_path,
      "→",
      OwnerClaimPath_(home_dir),
      ":",
      err?.message || err,
    );
    return false;
  }
}

/**
 * 接管回滚的另一半：`BackupOwnerClaim_` 返回 null（接管前节点根本没有 owner.json）
 * 时，把**本次流程自己刚写下的** claim 撤掉，节点回到「未认领」。
 *
 * 只在盘上的 claim 仍是本流程写的那个邮箱时才删 —— 并发流程落下的 claim 绝不
 * 误删。删的只是本次流程独占创建（`WriteOwnerClaim_` 的 linkSync）的文件，不是
 * 用户数据；上一任 owner 的记录如果有，一定在 `*.pre-rebind-*` 备份里，走
 * `RestoreOwnerClaim_` 还原。
 *
 * @returns {boolean} true when the claim this flow wrote is gone.
 */
export function RemoveOwnClaim_(home_dir, email) {
  const normalized = NormalizeEmail_(email);
  if (normalized.length === 0) return false;
  const path = OwnerClaimPath_(home_dir);
  try {
    const usable = ReadUsableClaim_(path);
    if (!usable || usable.email !== normalized) return false;
    unlinkSync(path);
    return true;
  } catch (err) {
    console.error(
      "[owner-claim] own-claim rollback failed — remove it manually if the login was aborted:",
      path,
      ":",
      err?.message || err,
    );
    return false;
  }
}

export function WriteOwnerClaim_(home_dir, email, now_ms = Date.now()) {
  const normalized = NormalizeEmail_(email);
  if (normalized.length === 0) {
    const err = new Error("owner_email_required: a non-empty email is required to claim ownership");
    err.code = "owner_email_required";
    throw err;
  }

  const path = OwnerClaimPath_(home_dir);
  const claimed_at = Number.isFinite(now_ms) ? now_ms : Date.now();

  for (let attempt = 0; attempt < CLAIM_ATTEMPTS_; attempt += 1) {
    if (ResolveExistingClaim_(path, normalized, claimed_at) === "resolved") return;

    const tmp = WriteClaimTmp_(path, { email: normalized, claimed_at });
    try {
      try {
        // Atomic EXCLUSIVE create: exactly one racer wins; every other racer
        // gets EEXIST and re-reads the winner on the next iteration (same email
        // → idempotent, different → owner_already_claimed). renameSync cannot
        // do this — it silently lets the last writer win.
        linkSync(tmp, path);
        try { chmodSync(path, OWNER_ONLY_MODE); } catch {}
        return;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }

      // Occupied — possibly by a claim that landed after our read above. A
      // usable claim is always resolved here, never removed.
      if (ResolveExistingClaim_(path, normalized, claimed_at) === "resolved") return;

      // Still no extractable identity after a failed exclusive create: the file
      // is broken (unparseable, or an object with no usable email) and no claim
      // could ever pass through it — linkSync would EEXIST against it forever,
      // wedging the node. Move it aside and inspect what we actually grabbed;
      // never delete a file blind (deleting blind is how a claim that landed
      // in the window gets silently destroyed).
      //
      // Residual micro-window, pre-broken nodes only: this module never writes a
      // corrupt owner.json (tmp bytes are fsynced before the atomic link), so a
      // visible claim is always complete and extractable — but if a valid claim
      // lands between the read above and this rename, it is restored below, and
      // only a THIRD writer linking into the momentary gap between that rename
      // and the restore makes the restore fail with EEXIST, dropping the grabbed
      // claim in favour of the newer one. Operator escape hatch for any wedged
      // owner.json stays `rm ~/.sessionDae/owner.json`.
      const quarantined = `${path}.${process.pid}.${randomUUID()}.broken`;
      let grabbed = false;
      try {
        renameSync(path, quarantined);
        grabbed = true;
      } catch (err) {
        if (err.code !== "ENOENT") throw err; // vanished: retry the loop
      }
      if (grabbed) {
        if (ReadClaimedEmail_(quarantined) !== null) {
          // We moved a real claim aside: put it back before dropping anything.
          try { linkSync(quarantined, path); } catch (err) { if (err.code !== "EEXIST") throw err; }
        }
        try { unlinkSync(quarantined); } catch {}
      }
    } finally {
      try { unlinkSync(tmp); } catch {}
    }
  }

  // Unreachable in practice: the file would have to be re-created under us on
  // every attempt. Resolve what is on disk once more and otherwise fail closed
  // — never replace a claim.
  if (ResolveExistingClaim_(path, normalized, claimed_at) === "resolved") return;
  const err = new Error("owner_claim_contention: could not settle the owner claim under concurrent writes");
  err.code = "owner_claim_contention";
  throw err;
}

// Pure decision (spec §4.2 table as amended by v2 §5.1). `email` is the
// RELAY-VERIFIED email; `claim` is a ReadOwnerClaim_ result (or any equivalent
// object).
// → { ok: true, should_claim: boolean } | { ok: false, code: string }
export function DecideOwnerAction_({ claim, email, source } = {}) {
  if (claim != null && claim.claimed === true) {
    const incoming = NormalizeEmail_(email);
    // Fail closed: an unusable incoming email can never match a claim (an empty
    // incoming against an unusable stored email would otherwise "match").
    if (incoming.length === 0 || incoming !== NormalizeEmail_(claim.email)) {
      return { ok: false, code: "owner_email_mismatch" };
    }
    return { ok: true, should_claim: false };
  }

  if (FIRST_CLAIM_SOURCES_.has(source)) return { ok: true, should_claim: true };
  if (source === SOURCE_UPSTREAM_401) return { ok: false, code: "unclaimed_rebind_rejected" };
  return { ok: false, code: "unclaimed_source_rejected" }; // fail closed
}

/**
 * Takeover decision (spec 2026-12-09 §4.1): does this login hand the node to a
 * DIFFERENT account than the one this home directory was last used by?
 *
 * `email` MUST be the relay-VERIFIED email (never the device-flow blob's own
 * `user.email`). Two independent signals, either of which is enough:
 *   - `owner.json` names somebody else, or
 *   - the stored relay credential belongs to somebody else (a copied container
 *     whose `owner.json` was removed still carries a foreign token).
 *
 * A same-account re-login MUST return false: rotating the machine identity
 * there would strand the account's own relay row and detach its sessions.
 * An unusable incoming email fails closed — no authoritative identity, no
 * takeover.
 *
 * @param {{claim?: {claimed: boolean, email?: string},
 *          credential_user_email?: string|null,
 *          email?: string}} [args]
 * @returns {boolean}
 */
export function DecideTakeover_({ claim, credential_user_email, email } = {}) {
  const incoming = NormalizeEmail_(email);
  if (incoming.length === 0) return false;
  if (claim != null && claim.claimed === true && NormalizeEmail_(claim.email) !== incoming) return true;
  const stored = NormalizeEmail_(credential_user_email);
  return stored.length > 0 && stored !== incoming;
}