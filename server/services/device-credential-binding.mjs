// web/server/services/device-credential-binding.mjs
//
// 容器克隆身份保护（spec 2026-12-08-shared-node-identity-isolation §4.8）。
//
// 镜像/快照里残留的 `~/.sessionDae` 会带上**别人的 relay 设备凭证**。machine-id
// 撞号时 relay 返回 409、客户端轮换身份（machine-identity.mjs），但那三个文件里
// 不包含 `relay-device.json` —— 换掉 machine-id 并不能阻止继承来的 device token
// 继续上线，克隆出来的容器会注册进**别人的账号 fleet**（跨用户串）。
//
// 这里把凭证绑定到 machine-id：登录成功时把当前 machine-id 写进
// `relay-device.json`，启动时不一致就 fail closed（不注册、不改写、不删除凭证）。
//
// 存量凭证（无该字段）走**懒绑定**：只有 relay 权威确认「当前 machine-id 属于该
// 凭证的账号」时才补写，避免强制所有存量用户重登。relay 侧零改动（复用
// `GET /v1/machines`，它本来就按账号过滤）。

import { RelayDeviceCredentialStore } from "./relay-device-credential-store.mjs";
import { ReadIdentity_ } from "./machine-identity.mjs";

const RELAY_TIMEOUT_MS = 5000;

/**
 * 纯决策：凭证里的 machine_id 与当前 machine-id 的关系。
 * @returns {{ action: "ok" } | { action: "needs_relay_confirm" } | { action: "reject", reason: string }}
 */
export function DecideBinding_({ credential_machine_id, current_machine_id } = {}) {
  if (typeof current_machine_id !== "string" || current_machine_id.length === 0) {
    return { action: "reject", reason: "machine_id_unavailable" };
  }
  if (typeof credential_machine_id !== "string" || credential_machine_id.length === 0) {
    return { action: "needs_relay_confirm" };
  }
  return credential_machine_id === current_machine_id
    ? { action: "ok" }
    : { action: "reject", reason: "machine_id_mismatch" };
}

/**
 * 向 relay 确认「当前 machine-id 属于这个凭证的账号」（懒绑定用）。
 * `GET /v1/machines` 本来就按账号过滤，所以「列表里有本 machine-id」即权威确认。
 * @returns {Promise<{ ok: true }
 *                 | { ok: false, code: "relay_unreachable"|"relay_unauthorized"|"machine_not_in_account" }>}
 */
export async function ConfirmBindingWithRelay_({
  server_url,
  token,
  machine_id,
  fetch_impl = fetch,
  timeout_ms = RELAY_TIMEOUT_MS,
} = {}) {
  const base = typeof server_url === "string" ? server_url.replace(/\/+$/, "") : "";
  let resp;
  try {
    resp = await fetch_impl(`${base}/v1/machines`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeout_ms),
    });
  } catch {
    return { ok: false, code: "relay_unreachable" };
  }
  if (!resp?.ok) {
    // 401/403 = 凭证被 relay 拒绝（revoked / 换了账号）；其余（5xx / 网关）= 暂时不可达。
    // 两者都 fail closed，但操作员看到的提示不同（review B YELLOW）。
    const status = resp?.status;
    return { ok: false, code: status === 401 || status === 403 ? "relay_unauthorized" : "relay_unreachable" };
  }
  let list;
  try {
    list = await resp.json();
  } catch {
    return { ok: false, code: "relay_unreachable" };
  }
  if (!Array.isArray(list)) return { ok: false, code: "relay_unreachable" };
  return list.some((m) => m?.id === machine_id)
    ? { ok: true }
    : { ok: false, code: "machine_not_in_account" };
}

/**
 * 本机 relay 身份的指纹：machine-id + 凭证的 account_id。
 *
 * spec 2026-12-09 §4.5 (B7)：接管把盘上的凭证与机器身份都换成另一个账号，但
 * 运行中的服务不会自己察觉 —— RetryNow 遇健康 socket 直接返回、EnsureStarted
 * 遇已有 socket 直接返回。nudge 用这个指纹判断「盘上身份变了没」，变了才强制
 * 重连；同账号重登（token 轮换、account_id 不变）不 churn 活连接。
 *
 * @returns {string} `"<machine_id>|<account_id>"`（缺项为空串）
 */
export function RelayIdentityFingerprint_(home_dir) {
  const id = ReadIdentity_({ home_dir });
  const read = new RelayDeviceCredentialStore(home_dir).Read();
  return `${id.machine_id ?? ""}|${read.ok ? (read.account_id ?? "") : ""}`;
}

/**
 * boot 期校验（index.mjs 在启动 machine client / device-auth 轮询之前调用）。
 *
 * @returns {Promise<{ ok: true, reason?: "no_credential", lazily_bound?: boolean }
 *                 | { ok: false, reason: string }>}
 *   拒绝时**绝不**改写或删除凭证文件（铁律：不丢数据），只让调用方跳过 relay 注册。
 */
export async function VerifyDeviceCredentialBinding_({
  home_dir,
  server_url,
  fetch_impl = fetch,
} = {}) {
  const store = new RelayDeviceCredentialStore(home_dir);
  const read = store.Read();
  if (!read.ok) {
    // 没有凭证 / 凭证不可读：首次登录路径，不该被绑定校验挡住。
    return { ok: true, reason: "no_credential" };
  }

  const current_machine_id = ReadIdentity_({ home_dir }).machine_id;
  const decision = DecideBinding_({
    credential_machine_id: read.machine_id,
    current_machine_id,
  });

  if (decision.action === "ok") return { ok: true };
  if (decision.action === "reject") return { ok: false, reason: decision.reason };

  // needs_relay_confirm（存量凭证）：只有 relay 权威确认才补写绑定。
  const confirmed = await ConfirmBindingWithRelay_({
    server_url,
    token: read.token,
    machine_id: current_machine_id,
    fetch_impl,
  });
  if (!confirmed.ok) return { ok: false, reason: confirmed.code };

  store.Write({
    token: read.token,
    account_id: read.account_id,
    user: read.user,
    scopes: read.scopes,
    expires_at: read.expires_at,
    machine_id: current_machine_id,
  });
  return { ok: true, lazily_bound: true };
}
