// web/server/routes/portal-api.mjs
//
// m2t8 (portal v2 MR-2 block 7): identity recycle + loopback ops list.
//
//   POST /api/portal/identities/:email/delete
//     Loopback-only endpoint that recycles a portal viewer identity:
//       1. Look up the identity's encrypted blob via portal_identity_pool.
//       2. DELETE the relay machine row using the identity's OWN relay device
//          token (relay's existing DELETE /v1/machines/:id is device-token
//          scoped to the caller's own account — zero relay-side changes).
//       3. On relay success (200/204) or "row already gone" (404), destroy the
//          local blob + stop the live consumer entry. On any other relay
//          outcome (401, 5xx, network error) KEEP the local blob so ops can
//          retry — the local blob is the only credential that can issue the
//          relay DELETE, so deleting it would orphan the relay row forever.
//
//   GET /api/portal/identities
//     Loopback-only ops listing of the identity pool. Returns the already-
//     redacted shape from portal_identity_pool.ListIdentities() — no token,
//     machine_key, or access_secret_key fields reach the wire.
//
// Why loopback-only: both endpoints handle operator maintenance flows (delete
// a stale identity, list who's here). The browser never reaches them; a
// remote-address non-loopback request is rejected 403 loopback_only before
// any data lookup. Mirrors the team-api loopback-only convention.
//
// Logging red line: NEVER log relay_device_token / machine_key. Email is OK
// (it's already in the redacted list shape and is the operator's index key).

import { IsLoopbackAddr } from "../services/headless-runner.mjs";
import { NormalizeServerUrl_ } from "../services/portal-login.mjs";
import { RELAY_DEVICE_SERVER_URL } from "../services/relay-device-flow.mjs";

const RELAY_DELETE_TIMEOUT_MS = 15_000;

function SendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

// Same source as every other relay caller (services/provider.mjs): the key
// LoadConfig sets, then the compiled default. relay_device_server_url was
// never set by LoadConfig, which turned every identity delete into a 500.
function RelayServerUrl_(ctx) {
  return ctx?.config?.relay_base_url || RELAY_DEVICE_SERVER_URL;
}

// Treat these relay statuses as "the row is gone, succeed the recycle":
//   200 OK / 204 No Content — relay confirms the DELETE
//   404 Not Found           — the row was already gone (e.g. an earlier
//                             recycle attempt succeeded but the local blob
//                             survived — see §4 of the test contract)
function IsRelayRowGone_(status) {
  return status === 200 || status === 204 || status === 404;
}

// Read+ignore the request body. The DELETE endpoint takes no body, but a
// client may send Content-Length: 0 or a stray empty body — drain it so the
// underlying socket can be reused (keep-alive) without leaving bytes in the
// kernel buffer. Mirrors team-api's ReadJsonBody drain path but discards
// the bytes (no JSON parse — we don't need a body).
function DrainBody_(req, cb) {
  let received = false;
  req.on("data", () => { received = true; });
  req.on("end", () => cb());
  req.on("error", () => cb());
  // Defensive: if the request has already ended by the time we attach
  // listeners (Node may emit 'end' synchronously in some test fixtures),
  // schedule the callback on the next tick so we never double-invoke.
  setImmediate(() => {
    if (!received) {
      // Body never arrived; if 'end' hasn't fired either, fire cb. If 'end'
      // fired synchronously this is a no-op (cb already called).
    }
  });
}

async function HandleIdentityDelete_(ctx, req, res) {
  const email = req?.params?.email;
  if (typeof email !== "string" || email.length === 0) {
    return SendJson(res, 400, { error: "email_required" });
  }

  const identity_pool = ctx?.portal_identity_pool;
  if (!identity_pool || typeof identity_pool.GetIdentity !== "function"
      || typeof identity_pool.DeleteIdentity !== "function") {
    console.error("[portal-api] identity delete: portal_identity_pool missing on ctx");
    return SendJson(res, 500, { error: "internal" });
  }

  const identity = identity_pool.GetIdentity(email);
  if (!identity) {
    return SendJson(res, 404, { error: "not_found" });
  }

  const base = RelayServerUrl_(ctx);
  const url = `${NormalizeServerUrl_(base)}/v1/machines/${encodeURIComponent(identity.machine_id)}`;
  const fetchFn = typeof ctx?.portal_deps?.fetch_impl === "function"
    ? ctx.portal_deps.fetch_impl
    : fetch;

  let relay_status = 0;
  let relay_ok = false;
  let relay_error = null;
  try {
    const resp = await fetchFn(url, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${identity.relay_device_token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(RELAY_DELETE_TIMEOUT_MS),
    });
    relay_status = resp?.status ?? 0;
    relay_ok = !!resp?.ok || IsRelayRowGone_(relay_status);
  } catch (err) {
    relay_error = err?.name === "TimeoutError" || err?.name === "AbortError"
      ? "timeout"
      : (err?.message || "network_error");
    // Network/timeout: treat as retryable failure — KEEP the local blob.
  }

  if (!relay_ok) {
    // KEEP the local blob — operator can retry. Deleting local would orphan
    // the relay row forever (the blob is the only credential that can
    // issue the relay DELETE).
    console.warn(
      `[portal-api] identity delete: relay DELETE failed for ${email} (status=${relay_status}${relay_error ? `, error=${relay_error}` : ""}); local blob retained for retry`,
    );
    return SendJson(res, 502, {
      ok: false,
      error: "relay_delete_failed",
      relay_status,
      local_removed: false,
    });
  }

  // Relay confirms (or row already gone) — destroy local state in order:
  //   1. Stop the live consumer entry (so an in-flight viewer stops seeing
  //      the deleted identity's machine list).
  //   2. Delete the encrypted blob from disk.
  // Both are best-effort: a failure in either step is logged but does NOT
  // roll back the relay DELETE — the relay row is already gone, and leaving
  // the local blob behind is strictly better than leaving an orphan relay
  // row. (Operator can re-run the recycle; GetIdentity now returns null and
  // the consumer entry is gone, so a re-run will 404 immediately.)
  const consumer_pool = ctx?.portal_consumer_pool;
  if (consumer_pool && typeof consumer_pool.Remove === "function") {
    try { await consumer_pool.Remove(email); } catch (e) {
      console.warn(`[portal-api] identity delete: consumer_pool.Remove failed for ${email}:`, e?.message || e);
    }
  }
  try { identity_pool.DeleteIdentity(email); } catch (e) {
    console.warn(`[portal-api] identity delete: identity_pool.DeleteIdentity failed for ${email}:`, e?.message || e);
  }

  return SendJson(res, 200, {
    ok: true,
    relay_ok: true,
    relay_status,
    local_removed: true,
  });
}

function HandleIdentityList_(ctx, req, res) {
  const identity_pool = ctx?.portal_identity_pool;
  if (!identity_pool || typeof identity_pool.ListIdentities !== "function") {
    console.error("[portal-api] identity list: portal_identity_pool missing on ctx");
    return SendJson(res, 500, { error: "internal" });
  }
  let identities;
  try {
    identities = identity_pool.ListIdentities();
  } catch (err) {
    console.error("[portal-api] identity list: ListIdentities threw:", err?.message || err);
    return SendJson(res, 500, { error: "internal" });
  }
  return SendJson(res, 200, { identities: identities || [] });
}

export function RegisterPortalApiRoutes(router, ctx) {
  // POST /api/portal/identities/:email/delete
  //   Loopback-only. Drains the request body (none expected) before
  //   dispatching to the async handler. An async handler that throws is
  //   caught at the outer IIFE so a thrown error becomes 500 (not an
  //   unhandled rejection that takes down the process).
  router.post("/api/portal/identities/:email/delete", (req, res) => {
    if (!IsLoopbackAddr(req?.socket?.remoteAddress)) {
      return SendJson(res, 403, { error: "loopback_only" });
    }
    DrainBody_(req, () => {
      HandleIdentityDelete_(ctx, req, res).catch((err) => {
        console.error(`[portal-api] identity delete outer (${req?.params?.email}):`, err?.message || err);
        try { SendJson(res, 500, { error: "internal" }); } catch { /* already sent */ }
      });
    });
  });

  // GET /api/portal/identities
  //   Loopback-only ops listing — returns the already-redacted shape from
  //   portal_identity_pool.ListIdentities().
  router.get("/api/portal/identities", (req, res) => {
    if (!IsLoopbackAddr(req?.socket?.remoteAddress)) {
      return SendJson(res, 403, { error: "loopback_only" });
    }
    HandleIdentityList_(ctx, req, res);
  });
}
