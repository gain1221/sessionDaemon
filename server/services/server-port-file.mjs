// web/server/services/server-port-file.mjs
//
// spec 2026-12-10-port-busy-headless-fallback §4.3：回退模式下服务监听随机内部
// 端口，login CLI（独立进程）必须能知道**本实例**的实际端口，否则 nudge 只会
// 打到配置端口上别人的实例，登录后节点依旧无声。
//
// 真相是 http_server.address()；本文件只是它的持久化副本。因此：
//   - 缺失/损坏一律 null（fail closed，绝不猜测、绝不重新生成）；
//   - 消费者（nudge）还必须用 /api/instance 核对 machine_id 前缀 —— 文件可能是
//     崩溃残留，端口可能已被别的进程复用。
// 0600 + 原子写（tmp+fsync+rename），与 local-token / machine-identity 同形态。

import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { HappyDir_ } from "./machine-identity.mjs";

const OWNER_ONLY_MODE = 0o600;

export function ServerPortFilePath_(home_dir) {
  return join(HappyDir_(home_dir), "server-port");
}

function AtomicWrite_(path, str) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "w", OWNER_ONLY_MODE);
    const buf = Buffer.from(str, "utf8");
    let off = 0;
    while (off < buf.length) {
      const n = writeSync(fd, buf, off, buf.length - off);
      if (n <= 0) throw new Error("server-port: write failed");
      off += n;
    }
    try { chmodSync(tmp, OWNER_ONLY_MODE); } catch { /* best effort */ }
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
  try { closeSync(fd); } catch {}
  try {
    renameSync(tmp, path);
    try { chmodSync(path, OWNER_ONLY_MODE); } catch { /* best effort */ }
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

/**
 * 写入实际监听端口。启动路径上的调用必须 best-effort：写失败只意味着 login
 * 的即时 nudge 退化到 30s 兜底注册，不能拖垮 boot。
 * @returns {boolean} true = 已落盘
 */
export function WriteServerPortFile_({ home_dir, port, host, machine_id, now_ms = Date.now() } = {}) {
  try {
    if (typeof home_dir !== "string" || home_dir.length === 0) return false;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
    if (typeof machine_id !== "string" || machine_id.length === 0) return false;
    const payload = {
      port,
      host: typeof host === "string" ? host : "127.0.0.1",
      machine_id,
      written_at_ms: now_ms,
    };
    AtomicWrite_(ServerPortFilePath_(home_dir), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取实际监听端口。
 * @returns {{port:number, host:string, machine_id:string, written_at_ms:number} | null}
 */
export function ReadServerPortFile_(home_dir) {
  try {
    const path = ServerPortFilePath_(home_dir);
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (!Number.isInteger(parsed.port) || parsed.port <= 0 || parsed.port > 65535) return null;
    if (typeof parsed.machine_id !== "string" || parsed.machine_id.length === 0) return null;
    return {
      port: parsed.port,
      host: typeof parsed.host === "string" ? parsed.host : "127.0.0.1",
      machine_id: parsed.machine_id,
      written_at_ms: Number.isFinite(parsed.written_at_ms) ? parsed.written_at_ms : 0,
    };
  } catch {
    return null;
  }
}

/** 关停清理（尽力）。@returns {boolean} true = 确实删掉了文件 */
export function RemoveServerPortFile_(home_dir) {
  try {
    const path = ServerPortFilePath_(home_dir);
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}
