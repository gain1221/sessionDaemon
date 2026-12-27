// web/server/services/session-archive-relay.mjs
//
// I11 节点会话历史归档：C6 归档接口的 HTTP 客户端。
//
//   PUT /v1/sessions/:sid/archive/chunks/:n        上传第 n 块（密文）
//   PUT /v1/sessions/:sid/archive/manifest         写入清单
//   GET /v2/sessions?limit=&cursor=                 会话列表（只用于把本地会话号
//                                                  对到 relay 会话号）
//
// 请求体与错误码依照 W6 的接口说明（/tmp/fc-wave2/W6-archive-contract.md，
// 对应 relay 分支 feature/i10-cold-storage-archive）。鉴权复用节点已有的
// relay 设备凭证。每个请求都有超时。结果分类：
//
//   ok             成功，`body` 是响应 JSON
//   unsupported    relay 没有归档接口（旧 relay 的 404），或没有配置冷存储
//                  （503 ARCHIVE_DISABLED）—— 调用方停用整个服务，稍后再试
//   session_gone   404 SESSION_NOT_FOUND：relay 上这个会话已不存在，不再重试
//   auth           401 / 403
//   retry          可以重试的失败：网络错误、超时、408/429、冷存储暂不可用、
//                  上传期间这一块被另一次上传替换（409 ARCHIVE_CONFLICT）
//   resend         relay 缺少前面的块或登记不全（CHUNKS_MISSING /
//                  CHUNK_OUT_OF_ORDER）—— 退避后从本机记录的位置重传
//   rejected       其余 4xx：请求本身有问题，不要原样重试
//
// 任何路径都不向调用方抛异常。
//
// Spec: docs/superpowers/specs/2026-12-19-node-relay-webai-refactor-program-design.md §4.3 C6、§4.4
// Contract: W6 archive API notes (relay branch feature/i10-cold-storage-archive)
// Plan: docs/superpowers/plans/2026-12-19-i11-node-archive-upload.md (t-3)

import { ARCHIVE_WIRE_VERSION } from "./session-archive-chunker.mjs";
// Retry-After parsing is shared with the session drain path (1-60 s, whole
// seconds); re-exported here because this module's callers/tests use it.
import { ParseRetryAfterMs_ } from "./relay-session-client.mjs";
export { ParseRetryAfterMs_ };

export const ARCHIVE_HTTP_TIMEOUT_MS = 30000;
const LIST_PAGE_LIMIT = 200;

/**
 * Map an HTTP status plus the relay's error code to an outcome. `status` 0 is
 * used for "no request was made". `retry_after_ms` (already parsed, or null)
 * rides along on retryable outcomes only.
 */
export function ClassifyArchiveOutcome_(status, code, retry_after_ms = null) {
  if (status >= 200 && status < 300) return { ok: true, status };
  let kind;
  if (status === 404) kind = code === "SESSION_NOT_FOUND" ? "session_gone" : "unsupported";
  else if (status === 503 && code === "ARCHIVE_DISABLED") kind = "unsupported";
  else if (status === 401 || status === 403) kind = "auth";
  else if (status === 409 && code === "ARCHIVE_CONFLICT") kind = "retry";
  else if (status === 400 && (code === "CHUNKS_MISSING" || code === "CHUNK_OUT_OF_ORDER")) kind = "resend";
  else if (status === 0 || status === 408 || status === 429 || status >= 500) kind = "retry";
  else kind = "rejected";
  const outcome = { ok: false, kind, status, code: code ?? null };
  if (kind === "retry" && Number.isInteger(retry_after_ms) && retry_after_ms > 0) {
    outcome.retry_after_ms = retry_after_ms;
  }
  return outcome;
}

export function NewArchiveRelayClient_({ base_url, get_token, fetch_impl, timeout_ms = ARCHIVE_HTTP_TIMEOUT_MS }) {
  const base = String(base_url || "").replace(/^(wss|ws):/, (m) => (m === "wss:" ? "https:" : "http:")).replace(/\/+$/, "");
  const fetch_ = fetch_impl ?? ((...args) => fetch(...args));

  // One request with auth + timeout. `resp` is null when no request was made
  // (no token) or the transport failed.
  async function Send_(method, path, body) {
    let token;
    try {
      token = await get_token();
    } catch {
      token = null;
    }
    if (typeof token !== "string" || token.length === 0) {
      return { result: { ok: false, kind: "no_token", status: 0, code: null }, resp: null };
    }
    const headers = { Authorization: `Bearer ${token}` };
    const init = { method, headers, signal: AbortSignal.timeout(timeout_ms) };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    try {
      const resp = await fetch_(base + path, init);
      let json = null;
      try { json = await resp.json(); } catch { /* not JSON */ }
      const retry_after = typeof resp.headers?.get === "function" ? resp.headers.get("retry-after") : null;
      const result = ClassifyArchiveOutcome_(resp.status, json?.error?.code ?? null, ParseRetryAfterMs_(retry_after));
      if (result.ok) result.body = json;
      return { result, resp };
    } catch {
      return { result: { ok: false, kind: "retry", status: 0, code: null }, resp: null };
    }
  }

  async function Request_(method, path, body) {
    return (await Send_(method, path, body)).result;
  }

  return {
    /** `PUT /v1/sessions/:sid/archive/chunks/:n` — `n` starts at 0. */
    PutChunk({ sid, n, digest, first_seq, last_seq, data_b64 }) {
      return Request_("PUT", `/v1/sessions/${encodeURIComponent(sid)}/archive/chunks/${n}`, {
        v: ARCHIVE_WIRE_VERSION,
        digest,
        first_seq,
        last_seq,
        data: data_b64,
      });
    },
    PutManifest({ sid, manifest }) {
      return Request_("PUT", `/v1/sessions/${encodeURIComponent(sid)}/archive/manifest`, manifest);
    },
    async ListSessionPage({ cursor } = {}) {
      const query = cursor ? `limit=${LIST_PAGE_LIMIT}&cursor=${encodeURIComponent(cursor)}` : `limit=${LIST_PAGE_LIMIT}`;
      const result = await Request_("GET", `/v2/sessions?${query}`);
      if (!result.ok) return result;
      const data = result.body;
      return {
        ok: true,
        sessions: Array.isArray(data?.sessions) ? data.sessions : [],
        next_cursor: typeof data?.nextCursor === "string" ? data.nextCursor : null,
      };
    },
  };
}
