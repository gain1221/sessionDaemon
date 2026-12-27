// web/server/services/machine-rebind.mjs
//
// `sessionDae login --rebind` — take a node handed over from someone else.
//
// The scenario (2026-11-23): a container image + config directory is copied to
// a new user. Everything under ~/.sessionDae travels with it, including the
// machine identity (machine-id / machine-key / access.key) and owner.json. The
// new user logs in successfully, but the machine can never appear under their
// account: Machine.id is the relay's GLOBAL primary key, so registration is
// rejected as a conflict against the original owner.
//
// What "rebind" means here is therefore NOT "move the old machine row to the
// new account" — the original owner's machine may still be running, and
// stealing its id would strand that machine, orphan its node events and detach
// its sessions (the iron rule forbids losing sessions). Instead the copied node
// derives a FRESH identity and registers under the new account, leaving the
// original completely untouched.

import { createCipheriv, randomBytes } from "node:crypto";
import { hostname, homedir } from "node:os";
import { join } from "node:path";
import { ReadIdentity_, RotateIdentity_ } from "./machine-identity.mjs";

const FETCH_TIMEOUT_MS = 10_000;

/**
 * Probe whether this machine's current id can be registered under `token`'s
 * account, rotating the local identity if — and only if — the relay says the
 * id belongs to somebody else.
 *
 * The probe is READ-ONLY on the "ours" arm, and that matters: POST /v1/machines
 * is an upsert whose update branch unconditionally overwrites `metadata`
 * (a freshly sealed blob always differs) and writes `daemonState: null`. This
 * heal runs on EVERY successful device login, so a POST-based probe would
 * rewrite the relay row of an ordinary, healthy, currently-connected machine
 * into an unreadable node and wipe its daemon state on every re-login.
 *
 * So: GET first (account-scoped). 200 → the row is ours, touch nothing.
 * 404 → either free or another account's; only then POST, which either creates
 * our row (free — exactly what the machine client would do) or comes back
 * 409 MACHINE_ID_CONFLICT (someone else's — rotate and retry).
 *
 * `dataEncryptionKey` is never sent: publishing a sealed DEK derived from an
 * INHERITED machine-key would hand the previous owner's machines a live
 * decryption capability.
 *
 * @returns {Promise<{ok: true, rotated: false, machine_id: string}
 *                  |{ok: true, rotated: true, machine_id: string, rotated_from: string|null}
 *                  |{ok: false, reason: string, machine_id: string|null}>}
 */
export async function HealMachineIdentityForAccount_({
  home_dir, server_url, token, fetch_impl, metadata_for = DefaultMetadata_,
} = {}) {
  if (typeof token !== "string" || token.length === 0) {
    return { ok: false, reason: "no_token", machine_id: null };
  }
  if (typeof server_url !== "string" || server_url.length === 0) {
    return { ok: false, reason: "no_server_url", machine_id: null };
  }
  const fetch_fn = fetch_impl || fetch;
  const base = server_url.replace(/\/+$/, "").replace(/^wss:/, "https:").replace(/^ws:/, "http:");

  const current = ReadIdentity_({ home_dir });
  if (!current.machine_id || !current.machine_key) {
    // Nothing inherited to repair — the machine client will mint a fresh
    // identity on its next Start.
    return { ok: true, rotated: false, machine_id: current.machine_id ?? null };
  }

  const probe = await GetMachine_(fetch_fn, base, token, current.machine_id);
  if (probe === "ours") return { ok: true, rotated: false, machine_id: current.machine_id };
  if (probe === "error") {
    // Never rotate on an unclear signal — a transient failure must not destroy
    // a working identity.
    return { ok: false, reason: "probe_failed", machine_id: current.machine_id };
  }

  // "absent" — not visible under this account. Only now is a POST justified.
  const verdict = await PostMachine_(fetch_fn, base, token, current.machine_id, current.machine_key, metadata_for);
  if (verdict === "free" || verdict === "ours") {
    return { ok: true, rotated: false, machine_id: current.machine_id };
  }
  if (verdict === "error") {
    return { ok: false, reason: "probe_failed", machine_id: current.machine_id };
  }

  // "conflict" — the id belongs to another account. Derive a fresh identity.
  const rotated = RotateIdentity_({ home_dir, reason: "login_rebind" });
  const retry = await PostMachine_(fetch_fn, base, token, rotated.machine_id, rotated.machine_key, metadata_for);
  if (retry !== "free" && retry !== "ours") {
    // A second conflict means the fresh id is taken too — a relay-side
    // condition we must not paper over by thrashing identities.
    return {
      ok: false,
      reason: retry === "conflict" ? "conflict_after_rotation" : "register_failed_after_rotation",
      machine_id: rotated.machine_id,
    };
  }
  return {
    ok: true,
    rotated: true,
    machine_id: rotated.machine_id,
    rotated_from: rotated.rotated_from,
  };
}

// Read-only: is this id already registered under the token's account?
// → "ours" | "absent" (404 — free OR another account's) | "error"
async function GetMachine_(fetch_fn, base, token, machine_id) {
  try {
    const resp = await fetch_fn(`${base}/v1/machines/${encodeURIComponent(machine_id)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.status === 200) return "ours";
    if (resp.status === 404) return "absent";
    return "error";
  } catch {
    return "error";
  }
}

// → "free" (created — it was free) | "ours" (the relay says it already exists
//   under this account) | "conflict" (another account owns it) | "error"
async function PostMachine_(fetch_fn, base, token, machine_id, machine_key, metadata_for) {
  try {
    const resp = await fetch_fn(`${base}/v1/machines`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: machine_id,
        metadata: metadata_for(machine_key),
        // dataEncryptionKey intentionally omitted — see the doc comment.
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.status === 200 || resp.status === 201) return "free";
    if (resp.status === 409) {
      let body = null;
      try { body = await resp.json(); } catch { /* non-JSON error page */ }
      return body?.error?.code === "MACHINE_ID_CONFLICT" ? "conflict" : "ours";
    }
    return "error";
  } catch {
    return "error";
  }
}

// Metadata blob sealed with the machine key (AES-256-GCM v0 bundle —
// byte-compatible with relay-machine-client's _EncryptWithDataKey + _BuildMulti
// recipient helpers). Field shape MUST satisfy relay-app's
// MachineMetadataSchema (Zod): `happyHomeDir` is a top-level required string,
// and `cliAvailability` / `resumeSupport`, IF present, must be COMPLETE objects
// — a partial one fails safeParse and the whole machine renders as an
// unreadable id. Mirrors relay-machine-client's _BuildMachineMetadata.
function DefaultMetadata_(machine_key) {
  const platform = process.platform;
  let os_type;
  if (platform === "darwin") os_type = "mac";
  else if (platform === "win32") os_type = "win";
  else if (platform === "linux") os_type = "linux";
  else os_type = platform;
  const host = hostname();
  const now = Date.now();
  const plain = Buffer.from(JSON.stringify({
    host,
    displayName: `${host} (${os_type})`,
    homeDir: homedir(),
    happyHomeDir: process.env.SESSIONDAE_WEB_HOME_DIR || join(homedir(), ".sessionDae"),
    platform,
    happyCliVersion: "sessionDae/1.0",
    kind: "rebound-machine",
    reboundAt: new Date(now).toISOString(),
    cliAvailability: { claude: true, codex: false, gemini: false, openclaw: false, detectedAt: now },
    resumeSupport: {
      rpcAvailable: false,
      requiresSameMachine: true,
      requiresHappyAgentAuth: false,
      happyAgentAuthenticated: false,
      detectedAt: now,
    },
  }));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", machine_key, nonce);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  const bundle = Buffer.alloc(1 + 12 + ct.length + 16);
  bundle[0] = 0;
  nonce.copy(bundle, 1);
  ct.copy(bundle, 13);
  tag.copy(bundle, 13 + ct.length);
  return bundle.toString("base64");
}