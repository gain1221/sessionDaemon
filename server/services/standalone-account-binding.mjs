// web/server/services/standalone-account-binding.mjs
//
// Standalone browser-node single-account binding (spec 2026-10-25 §4.2).
// A standalone instance is a view-only remote-control surface for ONE Canon
// account; it binds to the first account that completes a device-flow login.
// A later login from a different account is rejected 403 `account_bound` with
// a message naming the manual reset path (delete relay-device.json AND
// owner.json, then restart). Non-standalone servers are never gated.
//
// Portal mode (`config.portal === true`): the instance has NO instance-level
// owner. Each user's binding lives in the identity pool keyed by account, and
// the login flow alone decides whether a given account may enroll. The
// instance-level single-account guard is bypassed — a single shared instance
// may serve multiple Canon accounts.
//
// The binding source is the stored relay device credential's `account_id` —
// the same value the login funnel writes on every successful login, so
// "bound account" and "stored credential" can never drift apart.

import { RelayDeviceCredentialStore } from "./relay-device-credential-store.mjs";

export const ACCOUNT_BOUND = "account_bound";

// → { ok: true } | { ok: false, status: 403, error: "account_bound", message }
//
// Rules (spec §4.2 单账号绑定):
//   - non-standalone (config.standalone !== true): always ok
//   - portal (config.portal === true): always ok — per-user binding lives in
//     the identity pool, the instance has no owner to conflict with
//   - unusable home_dir / incoming account id: ok — nothing comparable, and
//     the funnel never writes a login from this state that could create a
//     NEW binding conflict
//   - no existing binding (missing/unreadable credential or null
//     account_id): ok — the first login becomes the binding via the funnel's
//     credential write
//   - existing binding === incoming: ok (re-login of the bound account)
//   - existing binding !== incoming: reject; the message names BOTH reset
//     files with the concrete home path
export function CheckStandaloneAccountBinding_({ config, home_dir, incoming_account_id } = {}) {
  if (config?.standalone !== true) return { ok: true };
  if (config?.portal === true) return { ok: true }; // portal: per-user binding lives in the identity pool, no instance-level owner
  if (typeof home_dir !== "string" || home_dir.length === 0) return { ok: true };
  if (typeof incoming_account_id !== "string" || incoming_account_id.length === 0) return { ok: true };
  const read = new RelayDeviceCredentialStore(home_dir).Read();
  const bound_account_id = read.ok && typeof read.account_id === "string" ? read.account_id : null;
  if (bound_account_id === null || bound_account_id === incoming_account_id) return { ok: true };
  return {
    ok: false,
    status: 403,
    error: ACCOUNT_BOUND,
    message: `此实例已绑定其他账号;重置需删除 ${home_dir}/.sessionDae/relay-device.json 与 owner.json 后重启`,
  };
}
