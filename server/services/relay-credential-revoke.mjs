// web/server/services/relay-credential-revoke.mjs
//
// 所有权转移后吊销原 owner 的设备凭证（目标架构 5.8 规则 4 的补充项）。
// relay 已有 POST /v1/auth/relay/device/logout：用设备凭证做 Bearer，只吊销这一枚。
// 容器被拷贝后两个容器带着同一枚凭证，新用户登录后原凭证必须失效。
//
// 本模块不抛异常：吊销失败只返回原因，由调用方记日志，不影响转移结果。

export const RELAY_DEVICE_LOGOUT_PATH = "/v1/auth/relay/device/logout";
export const REVOKE_TIMEOUT_MS = 5000;

/**
 * @returns {Promise<{ok: true, status: number}|{ok: false, reason: string}>}
 */
export async function RevokeRelayDeviceCredential_({
  server_url,
  token,
  fetch_impl = globalThis.fetch,
  timeout_ms = REVOKE_TIMEOUT_MS,
} = {}) {
  if (typeof token !== "string" || token === "") return { ok: false, reason: "no_credential" };
  try {
    const response = await fetch_impl(`${String(server_url).replace(/\/+$/, "")}${RELAY_DEVICE_LOGOUT_PATH}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeout_ms),
    });
    if (response.ok || response.status === 401) {
      // 401：relay 已经不认这枚凭证，要达到的状态已经成立。
      return { ok: true, status: response.status };
    }
    return { ok: false, reason: `http_${response.status}` };
  } catch (err) {
    return { ok: false, reason: err?.message || "network_error" };
  }
}
