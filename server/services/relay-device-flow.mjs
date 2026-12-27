// web/server/services/relay-device-flow.mjs
// Relay-owned device flow client for headless sessionDae nodes.

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const RELAY_DEVICE_SERVER_URL = (process.env.SESSIONDAE_RELAY_BASE_URL || "https://relay.sessiondae.invalid:11002").replace(/\/+$/, "");
const DEFAULT_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEVICE_SCOPES = ["machine", "session", "config", "relay"];
const FETCH_TIMEOUT_MS = 30000;
const SSE_MAX_RETRIES = 5;
const SSE_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000];

function DefaultFetch_() { return globalThis.fetch; }

function JsonHeaders_() {
  return { "Content-Type": "application/json" };
}

async function SafeText_(resp) {
  try { return await resp.text(); } catch { return ""; }
}

// v3 (2026-11-01): relay /code now signs a local login session instead of
// forwarding canon's device flow. Response shape:
//   {session_id, device_code, client_secret, expires_in}
// No verification_uri / user_code / interval (spec §4.4 — no compat shims;
// the relay never returns those fields again).

export async function StartRelayDeviceFlow({ server_url, fetch_impl, client_origin, delivery } = {}) {
  const fetch_ = fetch_impl || DefaultFetch_();
  const base = (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  const body = { client_type: "headless" };
  // Browser-node v2 (spec 2026-11-17 §4.2): the deployment's public origin is
  // forwarded so relay can deliver the feishu callback back to THIS app as a
  // top-level 302 (`/ ?login=ok`) instead of rendering the postMessage HTML
  // inside an iframe. Absent → relay keeps the legacy iframe behaviour
  // byte-for-byte (old deployments / local dev unaffected).
  if (typeof client_origin === "string" && client_origin.length > 0) {
    body.client_origin = client_origin;
  }
  // Review R2: only a TOP-LEVEL completion may be redirected back to the app.
  // The iframe flow must keep relay's postMessage page, otherwise the callback
  // replaces the iframe body with a second copy of the app.
  if (delivery === "top") body.delivery = "top";
  const resp = await fetch_(`${base}/v1/auth/relay/device/code`, {
    method: "POST",
    headers: JsonHeaders_(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!resp.ok) {
    throw new Error(`relay device /code failed: ${resp.status} ${await SafeText_(resp)}`);
  }
  const data = await resp.json();
  if (
    !data ||
    typeof data.session_id !== "string" ||
    typeof data.device_code !== "string" ||
    typeof data.client_secret !== "string"
  ) {
    throw new Error("relay device /code malformed response");
  }
  return {
    session_id: data.session_id,
    device_code: data.device_code,
    client_secret: data.client_secret,
    expires_in: Number.isFinite(data.expires_in) ? data.expires_in : 600,
  };
}

// The browser-facing entry for a device-flow session (2026-11-06): relay
// hosts the device login page at GET /device/login. `sessionDae login`
// runs on headless nodes and the operator opens the link on ANOTHER device,
// so the URL must be a public relay origin — the node's localhost / LAN IP
// is unreachable there (containers especially). The page completes the SAME
// session (session_id), so the CLI's SSE /wait below receives the
// device_token and the CLI exits on its own.
const RELAY_DEVICE_LOGIN_PATH = "/device/login";

export function BuildRelayDeviceLoginUrl_({ server_url, session_id } = {}) {
  const base = (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  return `${base}${RELAY_DEVICE_LOGIN_PATH}?session_id=${encodeURIComponent(String(session_id ?? ""))}`;
}

// v3 (2026-11-01, t-o4 spec §4): relay now signs a local login session; the
// same session_id drives both the browser authorize URL and the SSE polling
// (headless variant device_token). Old verification_uri/user_code params are
// retired (spec §4.4 — no compat shims). The recorded login_url comes from
// BuildRelayDeviceLoginUrl_ (relay-hosted device login page).
export function LogPendingVerification({ home_dir, login_url, session_id } = {}) {
  const dir = join(home_dir || homedir(), ".sessionDae");
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
  const line = `[${new Date().toISOString()}] login_url=${login_url || ""} session_id=${session_id || ""}\n`;
  try { writeFileSync(join(dir, "relay-device-pending.log"), line, { mode: 0o600 }); } catch {}
  if (login_url) {
    try {
      process.stderr.write(`[relay-device-flow] open this URL to authorize this node: ${login_url}\n`);
    } catch {}
  }
}

// Open a long-lived SSE subscription to relay-server's device-flow wait
// endpoint and return a handle with three pieces:
//   - opened: Promise<void> — resolves on the first EventSource "open" event
//     (i.e., the subscription is established). Rejects if a terminal event
//     fires before open (defensive — shouldn't happen per EventSource spec)
//     or if the subscription is closed before open.
//   - terminal: Promise<RelayDeviceResult> — resolves on complete / expired /
//     denied / error / close. Result shape mirrors SubscribeRelayDeviceFlow:
//     {status:"complete", device_token, account_id, user, scopes, expires_at}
//     or {status:"expired"|"denied"|"error", error?}.
//   - close(): void — force-settles the subscription with
//     {status:"error", error:"subscription closed by caller"}.
//
// Why this shape (spec 2026-07-25-relay-device-flow-sse-design §"Suggested
// approach (b)"): the browser /api/auth/device/start handler must prove the
// node-side SSE subscription is ESTABLISHED (EventSource "open" event fired)
// before returning device_code to the browser — otherwise the browser could
// subscribe first and lock the complete event variant to browser (no
// device_token for the node). The handle lets the caller `await opened`
// (fast, ms) and then fire-and-forget the terminal handler.
//
// BackoffMs is an optional override for tests; production uses SSE_BACKOFF_MS.
export function OpenRelayDeviceSubscription({
  server_url,
  device_code,
  EventSourceImpl,
  BackoffMs,
} = {}) {
  if (typeof device_code !== "string" || device_code.length === 0) {
    return MakeErrorHandle_("device_code required");
  }
  const base = (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  const ES = EventSourceImpl || globalThis.EventSource;
  if (typeof ES !== "function") {
    return MakeErrorHandle_("EventSource not available — Node 22+ required or npm i eventsource");
  }
  const backoff_table = Array.isArray(BackoffMs) && BackoffMs.length > 0 ? BackoffMs : SSE_BACKOFF_MS;
  const url = `${base}/v1/auth/relay/device/wait/${encodeURIComponent(device_code)}?client_type=headless`;

  let attempt = 0;
  let settled = false;
  let sawTerminal = false;
  let es = null;
  let retryTimer = null;
  let openedResolve, openedReject;
  let terminalResolve;
  let openedSettled = false;

  const opened = new Promise((resolve, reject) => { openedResolve = resolve; openedReject = reject; });
  // Pre-attach a no-op catch so a terminal firing before any caller awaits
  // `opened` (e.g., a background subscription that never gets awaited after
  // /device/start returns) doesn't surface as an unhandledRejection. Callers
  // that DO await `opened` still see the rejection propagate — each consumer
  // of a rejected Promise receives the rejection independently; the no-op
  // catch only marks the rejection as "handled" for unhandledRejection
  // accounting, it doesn't suppress other consumers' handlers.
  opened.catch(() => {});
  const terminal = new Promise((resolve) => { terminalResolve = resolve; });

  function Finish_(result) {
    if (settled) return;
    settled = true;
    try { es?.close(); } catch {}
    if (retryTimer) clearTimeout(retryTimer);
    // If `opened` is still pending, settle it now so callers awaiting it
    // don't hang. On complete (terminal before open, defensive) resolve;
    // on any other terminal, reject so /device/start's `await handle.opened`
    // surfaces a 502 instead of returning a stale device_code to the browser.
    if (!openedSettled) {
      openedSettled = true;
      if (result.status === "complete") {
        openedResolve();
      } else {
        openedReject(new Error(result.error || `device flow ended: ${result.status}`));
      }
    }
    terminalResolve(result);
  }

  function Open_() {
    try {
      es = new ES(url, { withCredentials: false });
    } catch (err) {
      Finish_({ status: "error", error: `EventSource construction failed: ${err?.message || err}` });
      return;
    }
    es.addEventListener("open", () => {
      if (!openedSettled) {
        openedSettled = true;
        openedResolve();
      }
    });
    es.addEventListener("complete", (e) => {
      sawTerminal = true;
      try {
        const data = JSON.parse(e?.data || "{}");
        const device_token = typeof data.device_token === "string" ? data.device_token : null;
        if (!device_token) {
          Finish_({ status: "error", error: "complete without device_token" });
          return;
        }
        Finish_({
          status: "complete",
          device_token,
          account_id: data.account?.id || null,
          user: data.account || null,
          scopes: DEVICE_SCOPES,
          expires_at: Date.now() + DEFAULT_TOKEN_TTL_SECONDS * 1000,
        });
      } catch (err) {
        Finish_({ status: "error", error: `parse complete: ${err?.message || err}` });
      }
    });
    es.addEventListener("expired", () => {
      sawTerminal = true;
      Finish_({ status: "expired" });
    });
    es.addEventListener("denied", () => {
      sawTerminal = true;
      Finish_({ status: "denied" });
    });
    es.addEventListener("error", (e) => {
      if (settled) return;
      // Server-sent error event (with data) is fatal — relay-server has no
      // state for this device_code, retrying is pointless.
      if (e?.data) {
        Finish_({ status: "error", error: e.data });
        return;
      }
      // No data on error event → connection drop (network blip, relay-server
      // restart, etc.). Retry unless we've seen a terminal or exhausted.
      if (sawTerminal) {
        // Defense-in-depth: terminal handler should have settled. If not,
        // don't retry — surface the post-terminal connection loss.
        Finish_({ status: "error", error: "SSE connection lost after terminal" });
        return;
      }
      if (attempt >= SSE_MAX_RETRIES) {
        Finish_({ status: "error", error: `SSE connection failed after ${SSE_MAX_RETRIES} retries` });
        return;
      }
      const backoff = backoff_table[attempt] ?? backoff_table[backoff_table.length - 1];
      attempt += 1;
      try { es?.close(); } catch {}
      retryTimer = setTimeout(Open_, backoff);
    });
  }

  Open_();

  return {
    opened,
    terminal,
    close() {
      Finish_({ status: "error", error: "subscription closed by caller" });
    },
  };
}

// Construct an error handle for synchronous validation failures (bad inputs,
// no EventSource impl). The handle shape matches OpenRelayDeviceSubscription's
// so callers can uniformly await `opened` / `terminal`.
//
// `opened` is rejected and pre-attached with a no-op catch so it doesn't
// surface as an unhandled rejection if the caller never awaits it (e.g.
// SubscribeRelayDeviceFlow only awaits `terminal`). Callers that DO await
// `opened` (e.g. /device/start's try/catch) still see the rejection
// propagate — the no-op catch marks the rejection as "handled" for
// unhandledRejection accounting but does not prevent other branches
// (await) from seeing it.
function MakeErrorHandle_(error_message) {
  const opened = Promise.reject(new Error(error_message));
  opened.catch(() => {});
  return {
    opened,
    terminal: Promise.resolve({ status: "error", error: error_message }),
    close() {},
  };
}

// Legacy adapter: SubscribeRelayDeviceFlow returns a Promise<RelayDeviceResult>
// that resolves on the first terminal event. Equivalent to
// `OpenRelayDeviceSubscription(opts).terminal`. Kept for the CLI ensure/rebind
// path (RunDeviceFlowOnce_) and existing tests; new callers should use
// OpenRelayDeviceSubscription directly so they can await `opened` separately.
export async function SubscribeRelayDeviceFlow(opts) {
  const handle = OpenRelayDeviceSubscription(opts);
  // Legacy callers only await the terminal result — swallow `opened`
  // rejections so a terminal-fires-before-open scenario doesn't surface as
  // an unhandled rejection on the discarded `opened` branch.
  handle.opened.catch(() => {});
  return handle.terminal;
}

export const _Internal = {
  DEVICE_SCOPES,
  DEFAULT_TOKEN_TTL_SECONDS,
  SSE_MAX_RETRIES,
  SSE_BACKOFF_MS,
  OpenRelayDeviceSubscription,
  MakeErrorHandle_,
};
