// sessionDae/server/services/session-id.mjs
//
// 会话 ID 校验与清洗：UUID 安全性校验（IsSafeSessionId）与 relay 会话前缀剥离。

export function IsSafeSessionId(id) {
  return typeof id === "string" &&
    id.length > 0 &&
    id !== "." &&
    id !== ".." &&
    !id.includes("/") &&
    !id.includes("\\") &&
    !id.includes("\0");
}

export function AssertSafeSessionId(id, context = "session id") {
  if (!IsSafeSessionId(id)) {
    throw new Error(`Invalid ${context}: ${JSON.stringify(id)}`);
  }
  return id;
}

// Relay-server protocol marker (CLAUDE.md "session_id 前缀 happy-" 协议层保留
// 项). web-server keeps this prefix on its internal sid (session_store + POST
// /v1/sessions); strips it only at the boundary where it invokes the CLI
// subprocess — the sessionDae/pi CLI's --session-id contract requires a pure
// UUID (validated by validateUuid in sessionDae/src/utils/uuid.ts).
//
// Idempotent: stripping an already-unprefixed id returns it unchanged, so
// WS-path sids (session_store.Create randomUUID) pass through untouched.
const RELAY_SID_PREFIX = "happy-";

export function StripRelaySidPrefixForCli(session_id) {
  if (typeof session_id !== "string") return session_id;
  if (session_id.startsWith(RELAY_SID_PREFIX)) {
    return session_id.slice(RELAY_SID_PREFIX.length);
  }
  return session_id;
}
