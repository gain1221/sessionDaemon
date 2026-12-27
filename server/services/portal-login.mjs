// web/server/services/portal-login.mjs
//
// Portal first-login device registration (spec §5.1): register ONE viewer
// machine identity under the USER's own relay account, then hand the
// nine-field credential set to the identity pool (caller encrypts it).
//
// Why this exists: a portal viewer needs its own relay machine identity
// (machine_id + DEK + nacl box keypair), registered under the user's bearer
// token, so cross-node session access can rewrap to this viewer's publicKey.
// We reuse RMC's crypto helpers verbatim — no duplicated crypto.

import { createRequire } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";

import { EncryptMachineField_ } from "./relay-machine-client.mjs";

const require_ = createRequire(import.meta.url);
let _nacl = null;
function Nacl_() {
  if (!_nacl) _nacl = require_("tweetnacl");
  return _nacl;
}

const FETCH_TIMEOUT_MS = 15000; // mirrors RMC FETCH_TIMEOUT_MS

// Normalize relay server URL: wss→https, ws→http, trailing slash trimmed.
// Mirrors relay-machine-client's server-url normalization for symmetric
// behavior on both registration paths.
export function NormalizeServerUrl_(server_url) {
  if (typeof server_url !== "string" || server_url.length === 0) return server_url;
  let u = server_url;
  if (u.startsWith("wss://")) u = "https://" + u.slice("wss://".length);
  else if (u.startsWith("ws://")) u = "http://" + u.slice("ws://".length);
  // trim trailing slash(es) — pathname joins below add their own.
  while (u.length > 1 && u.endsWith("/")) u = u.slice(0, -1);
  return u;
}

function RequireNonEmptyString_(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`invalid_input: ${name} must be a non-empty string`);
  }
}

// Generate + register a fresh portal viewer identity.
//
// Returns the plain identity object (identity-pool blob payload):
//   { email, account_id, machine_id, relay_device_token,
//     machine_key_b64, access_public_key_b64, access_secret_key_b64,
//     created_at_ms, last_login_ms }
//
// Throws Error on any registration failure (caller maps to 502-ish response).
// Never logs token / machine_key / secretKey in plaintext (email is OK).
export async function CreatePortalIdentity_({
  email,
  account_id,
  token,
  server_url,
  fetch_impl,
  hostname,
  now_ms = Date.now(),
}) {
  // 0. input validation (fail fast — caller returns 500 / 4xx)
  RequireNonEmptyString_(email, "email");
  RequireNonEmptyString_(account_id, "account_id");
  RequireNonEmptyString_(token, "token");
  RequireNonEmptyString_(server_url, "server_url");

  const fetchFn = typeof fetch_impl === "function" ? fetch_impl : fetch;
  const host = (typeof hostname === "string" && hostname.length > 0) ? hostname : "portal-viewer";
  const base = NormalizeServerUrl_(server_url);

  // 1. generate identity primitives
  //    - machine_id: randomUUID (matches RMC _LoadOrCreateMachineId format)
  //    - machine_key: 32B DEK (matches RMC _LoadOrCreateMachineKey format)
  //    - access keypair: nacl box.keyPair (matches RMC _LoadOrCreateAccessKey)
  const machine_id = randomUUID();
  const machine_key = randomBytes(32);
  const nacl = Nacl_();
  const { publicKey, secretKey } = nacl.box.keyPair();
  const publicKeyB64 = Buffer.from(publicKey).toString("base64");
  const secretKeyB64 = Buffer.from(secretKey).toString("base64");
  const machine_key_b64 = machine_key.toString("base64");

  // 2. POST /v1/machines
  //    metadata = EncryptMachineField_(JSON { host, kind:"portal-viewer" }, machine_key)
  //    dataEncryptionKey is intentionally omitted: the portal viewer identity
  //    has no sealed DEK envelope to publish — nobody needs to rewrap to this
  //    machine via the relay's dataEncryptionKey path. The relay schema is
  //    nullish-friendly for this field (verified in RMC _RegisterMachine).
  const metadata = EncryptMachineField_(
    Buffer.from(JSON.stringify({ host, kind: "portal-viewer" })),
    machine_key,
  );
  const machineBody = {
    id: machine_id,
    metadata,
    // dataEncryptionKey: deliberately absent
  };
  const machineResp = await fetchFn(`${base}/v1/machines`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(machineBody),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  // 200/201 = freshly registered; 409 = already registered (idempotent relogin)
  // — both OK to proceed to publicKey.
  if (machineResp.status !== 200 && machineResp.status !== 201 && machineResp.status !== 409) {
    throw new Error(`machine_register_failed_${machineResp.status}`);
  }

  // 3. POST /v1/machines/:id/public-key
  const pkResp = await fetchFn(
    `${base}/v1/machines/${encodeURIComponent(machine_id)}/public-key`,
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ publicKey: publicKeyB64 }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    },
  );
  // 200/201 = freshly registered; OK.
  if (pkResp.status === 200 || pkResp.status === 201) {
    // fall through to return
  } else if (pkResp.status === 409) {
    // RMC's 409 path issues a GET to disambiguate same-key (idempotent OK)
    // vs different-key (substitution — refuse). Portal first-login is a fresh
    // identity with a fresh keypair: a 409 means SOMETHING else is registered
    // for this machine_id, which should never happen on a fresh UUID.
    // Conservative path: refuse. Caller surfaces as login failure.
    throw new Error(`public_key_register_failed_409`);
  } else {
    throw new Error(`public_key_register_failed_${pkResp.status}`);
  }

  // 3b. PUT /v1/account/public-keys — durable recipient (non-fatal).
  // The machine-scoped publicKey above dies with the machine row (relay
  // machine retention retires idle machines after MACHINE_RETENTION_DAYS);
  // the account-level key never does, and daemons seal their DEKs to the
  // union of both sets. Without it a viewer whose row was retired could
  // never unseal again ("webai looks like a brand-new account").
  const account_key = await RegisterAccountPublicKey_({
    publicKey: publicKeyB64,
    token,
    server_url,
    fetch_impl: fetchFn,
  });
  if (account_key !== "ok") {
    console.warn(`[portal-login] account public-key register: ${account_key}`);
  }

  // 4. return the nine-field plain identity (pool encrypts it)
  return {
    email,
    account_id,
    machine_id,
    relay_device_token: token,
    machine_key_b64,
    access_public_key_b64: publicKeyB64,
    access_secret_key_b64: secretKeyB64,
    created_at_ms: now_ms,
    last_login_ms: now_ms,
  };
}

/**
 * PUT /v1/account/public-keys — register the identity's access publicKey at
 * the ACCOUNT level. Account-scoped keys are never swept by relay machine
 * retention (unlike the machine row's publicKey), and daemons seal their
 * machine/session DEKs to the union of account content keys and peer machine
 * keys — this is the durable recipient that keeps a portal viewer decryptable
 * after its machine row is retired. Idempotent (upsert + lastSeenAt touch).
 *
 * Non-fatal by design: a 409 (TOO_MANY_PUBLIC_KEYS cap) or transport error
 * must not fail login — the machine-scoped key still covers the row-present
 * window and the consumer self-heal retries on the next RMC Start.
 *
 * @returns {Promise<"ok"|"capped"|"failed">}
 */
export async function RegisterAccountPublicKey_({ publicKey, token, server_url, fetch_impl } = {}) {
  if (typeof publicKey !== "string" || publicKey.length === 0
      || typeof token !== "string" || token.length === 0
      || typeof server_url !== "string" || server_url.length === 0) {
    return "failed";
  }
  const fetchFn = typeof fetch_impl === "function" ? fetch_impl : fetch;
  try {
    const resp = await fetchFn(`${NormalizeServerUrl_(server_url)}/v1/account/public-keys`, {
      method: "PUT",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ publicKey }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (resp.status === 200) return "ok";
    if (resp.status === 409) return "capped";
    return "failed";
  } catch {
    return "failed";
  }
}

/**
 * Repair an EXISTING portal identity's relay-side registration (idempotent,
 * never throws). Re-login refreshes the device token but used to skip all
 * registration, so a viewer machine row retired by relay machine retention
 * stayed gone forever and the viewer could never unseal again (the portal
 * rendered zero sessions — "brand-new account"). Repairs:
 *   1. GET /v1/machines/:id — 404 → POST /v1/machines (metadata-only row; the
 *      viewer holds its DEK in memory and publishes no sealed envelope).
 *   2. machine.publicKey missing/different → POST public-key.
 *   3. PUT /v1/account/public-keys (durable, retention-proof recipient).
 *
 * @returns {Promise<{ row: "present"|"created"|"failed", public_key: "ok"|"failed", account_key: "ok"|"capped"|"failed" }>}
 */
export async function EnsurePortalIdentityRegistration_({ identity, server_url, fetch_impl } = {}) {
  const out = { row: "failed", public_key: "failed", account_key: "failed" };
  const fetchFn = typeof fetch_impl === "function" ? fetch_impl : fetch;
  const token = identity?.relay_device_token;
  const machine_id = identity?.machine_id;
  const public_key = identity?.access_public_key_b64;
  const machine_key_b64 = identity?.machine_key_b64;
  if (typeof token !== "string" || token.length === 0
      || typeof machine_id !== "string" || machine_id.length === 0
      || typeof public_key !== "string" || public_key.length === 0
      || typeof machine_key_b64 !== "string" || machine_key_b64.length === 0
      || typeof server_url !== "string" || server_url.length === 0) {
    return out;
  }
  const base = NormalizeServerUrl_(server_url);
  const auth = { Authorization: `Bearer ${token}` };
  try {
    const get_resp = await fetchFn(`${base}/v1/machines/${encodeURIComponent(machine_id)}`, {
      headers: auth,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    let row_public_key = null;
    let row_repairable = false;
    if (get_resp.ok) {
      row_public_key = (await get_resp.json())?.machine?.publicKey ?? null;
      out.row = "present";
      row_repairable = true;
    } else if (get_resp.status === 404) {
      const metadata = EncryptMachineField_(
        Buffer.from(JSON.stringify({ host: "portal-viewer", kind: "portal-viewer" })),
        Buffer.from(machine_key_b64, "base64"),
      );
      const create_resp = await fetchFn(`${base}/v1/machines`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ id: machine_id, metadata }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (create_resp.ok || create_resp.status === 409) {
        // 409 = a concurrent heal already registered the row — it exists, but
        // THIS call didn't create it. Never claim "created" for someone else's
        // write (mirrors the RMC self-heal's log/claim discipline).
        out.row = create_resp.status === 409 ? "present" : "created";
        row_repairable = true;
      } else {
        console.warn("[portal-login] identity machine row repair failed:", create_resp.status);
      }
    } else {
      console.warn("[portal-login] identity machine probe failed:", get_resp.status);
    }
    if (row_repairable && row_public_key !== public_key) {
      const pk_resp = await fetchFn(`${base}/v1/machines/${encodeURIComponent(machine_id)}/public-key`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ publicKey: public_key }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (pk_resp.status === 200 || pk_resp.status === 201) {
        out.public_key = "ok";
      } else if (pk_resp.status === 409) {
        // A different key is already stored on this row. Disambiguate with one
        // GET (same contract as RMC's _RegisterPublicKey): our key → idempotent
        // success; a foreign/unreadable key → repair failed (never claim ok).
        try {
          const reget = await fetchFn(`${base}/v1/machines/${encodeURIComponent(machine_id)}`, {
            headers: auth,
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          const stored = reget.ok ? ((await reget.json())?.machine?.publicKey ?? null) : null;
          out.public_key = stored === public_key ? "ok" : "failed";
        } catch {
          out.public_key = "failed";
        }
      } else {
        out.public_key = "failed";
      }
    } else if (row_repairable) {
      out.public_key = "ok";
    }
  } catch (e) {
    console.warn("[portal-login] identity registration ensure error:", e?.message || e);
  }
  // The account-level key is INDEPENDENT of the machine-scoped repair and is
  // the retention-proof recipient — attempt it even when the row path failed
  // (that transient-failure window is exactly what it exists to survive).
  out.account_key = await RegisterAccountPublicKey_({
    publicKey: public_key,
    token,
    server_url,
    fetch_impl: fetchFn,
  });
  return out;
}

/**
 * Login-time portal warm-up (spec 2026-11-11-portal-login-dek-warm §4.3).
 *
 * After a successful portal login, refresh this identity's consumer roster in
 * the BACKGROUND: the roster pass resolves every machine's DEK (identity-mode
 * self-heal via rewrap-key fills the ones the new viewer cannot unseal) and
 * the existing roster prewarm replays the top-3 folds. The user does not need
 * to open the UI — coming back later hits an already-warm consumer + healed
 * relay envelopes instead of waiting for each daemon's 5-minute periodic
 * rewrap.
 *
 * Fire-and-forget by contract: never throws, never affects the login response.
 * PORTAL_LOGIN_WARM=0 is a hard kill-switch (read at call time; tests inject
 * `env`). Returns { skipped: boolean, machines?: number }.
 */
export async function WarmPortalIdentity_({ ctx, email, env = process.env } = {}) {
  try {
    if (env?.PORTAL_LOGIN_WARM === "0") return { skipped: true };
    if (typeof email !== "string" || email.length === 0) return { skipped: true };
    const pool = ctx?.portal_consumer_pool;
    if (!pool || typeof pool.GetMachineList !== "function") return { skipped: true };
    const nodes = await pool.GetMachineList(email);
    const machines = Array.isArray(nodes) ? nodes.length : 0;
    console.log(`[portal-login] warm done email=${email} machines=${machines}`);
    return { skipped: false, machines };
  } catch (e) {
    console.warn("[portal-login] warm failed:", e?.message || e);
    return { skipped: false, error: e?.message || String(e) };
  }
}
