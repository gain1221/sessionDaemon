// web/server/services/instance-identity.mjs
//
// 「我连的到底是谁的实例」（spec 2026-12-08-shared-node-identity-isolation §4.6）。
//
// 共享机器上撞端口时，最需要的正是**登录之前**就知道对面是谁，所以这个身份块
// 是 pre-auth 可达的。它是有意的最小披露：只有 os_user / hostname /
// machine_id_prefix / version —— 不含 home 路径、邮箱、端口、session 信息。

import os from "node:os";
import { ReadIdentity_ } from "./machine-identity.mjs";

function SafeOsField_(read) {
  try {
    const value = read();
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    // os.userInfo() 在容器 / 无 passwd 条目时会抛；身份块绝不能连累请求。
    return null;
  }
}

/**
 * @param {{ home_dir?: string|null, version?: unknown,
 *           os_module?: { userInfo: () => {username?: string}, hostname: () => string },
 *           read_identity?: (opts: {home_dir?: string|null}) => {machine_id?: string|null} }} [opts]
 * @returns {{ os_user: string|null, hostname: string|null,
 *             machine_id_prefix: string|null, version: string|null }}
 */
export function BuildInstanceIdentity_({
  home_dir = null,
  version = null,
  os_module = os,
  read_identity = ReadIdentity_,
} = {}) {
  let machine_id = null;
  // home 不可解析时**绝不**回落 os.homedir()（ReadIdentity_ 自身会回落）：那会读到
  // 另一个节点的身份，正是这个端点要防的串。不可解析 = 未知 = null。
  if (typeof home_dir === "string" && home_dir.length > 0) {
    try {
      const identity = read_identity({ home_dir });
      machine_id = typeof identity?.machine_id === "string" && identity.machine_id.length > 0
        ? identity.machine_id
        : null;
    } catch {
      machine_id = null;
    }
  }

  return {
    os_user: SafeOsField_(() => os_module.userInfo().username),
    hostname: SafeOsField_(() => os_module.hostname()),
    machine_id_prefix: machine_id ? machine_id.slice(0, 8) : null,
    version: typeof version === "string" && version.length > 0 ? version : null,
  };
}
