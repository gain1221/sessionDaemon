// web/server/services/listen-error.mjs
//
// 绑定期致命错误 + 未监听不注册 relay（spec 2026-12-08-shared-node-identity-isolation §4.5）。
//
// issue #73 的第二根因：`listen()` 抛 EADDRINUSE 被 shutdown.mjs 的 uncaughtException
// 兜底吞掉（"process kept alive"）→ 进程活着、systemd 显示 running、还照常向 relay
// 注册 —— 一个「在线但本地 HTTP 已死」的半死节点。共享机器上端口被别人占是常态，
// 这条必须致命。
//
// 铁律边界：绑定期（`ctx.http_listening !== true`）本进程还没有活着的 PTY
// （boot respawn 在 listen 之后），退出不丢任何会话；监听之后仍保持既有的
// kept-alive 语义（保护活着的 PTY 会话）。

import net from "node:net";

const BIND_HINTS_ = {
  EADDRINUSE: "端口被占用（可能是同机其他用户的实例），用 .env 的 PORT 换一个端口",
  EACCES: "无权限绑定该地址/端口，检查 SESSIONDAE_BIND 与端口",
  EADDRNOTAVAIL: "绑定地址不可用，检查 SESSIONDAE_BIND",
};

/**
 * 识别绑定期错误并给出可操作指引。
 * @returns {{ fatal: boolean, code: string|null, hint: string|null }}
 */
export function ClassifyListenError_(err) {
  const code = typeof err?.code === "string" ? err.code : null;
  const hint = code != null ? BIND_HINTS_[code] ?? null : null;
  return { fatal: hint != null, code, hint };
}

/**
 * 给 http/net server 挂 'error' 处理器：
 *   - 尚未 listening（绑定期）→ `on_fatal(message)`（生产：打印 + process.exit(1)）
 *   - 已 listening（运行期）→ 只 log，绝不致命（保护活着的 PTY 会话）
 *
 * 没有这个 handler 时，EventEmitter 未处理的 'error' 会直接崩进程；有了它，
 * 绑定期失败变成**受控**的致命退出（带可操作信息），而不是被 uncaughtException
 * 兜底静默吞掉。
 */
export function AttachListenErrorHandler_(server, {
  port,
  host,
  on_fatal,
  logger = console,
  find_free_port = FindFreePort_,
  probe_timeout_ms = 800,
}) {
  server.on("error", (err) => {
    if (server.listening === true) {
      logger.error(`[server] runtime server error (kept alive): ${err?.message || err}`);
      return;
    }
    const { code, hint } = ClassifyListenError_(err);
    const base_message = [
      `[server] FATAL: 无法监听 ${host}:${port} (${code ?? err?.message ?? "unknown"})`,
      hint ?? "绑定期失败，进程无法服务",
    ].join(" — ");

    // 建议一个空闲端口（spec §3.2/§4.5：可操作信息里带建议端口）。探测是异步的，
    // 但绑定期没有东西在服务，等它几百毫秒没问题；超时兜底保证绝不挂住进程。
    let settled = false;
    const fire = (message) => {
      if (settled) return;
      settled = true;
      try {
        on_fatal?.(message);
      } catch {
        logger.error(`[server] on_fatal handler threw: ${err?.message || err}`);
      }
    };
    const timer = setTimeout(() => fire(base_message), probe_timeout_ms);
    timer.unref?.();
    Promise.resolve()
      .then(() => find_free_port({ host }))
      .then((free_port) => {
        clearTimeout(timer);
        fire(free_port != null
          ? `${base_message}；建议改用 PORT=${free_port}`
          : base_message);
      })
      .catch(() => {
        clearTimeout(timer);
        fire(base_message);
      });
  });
}

/**
 * 探测一个当前空闲的端口（bind 0 → 读回端口 → 立即关闭）。仅用于**建议**：
 * 结果在被打印到终端之间可能被别人抢走，所以措辞是「建议」而不是保证。
 * @returns {Promise<number|null>} 探测失败返回 null。
 */
export function FindFreePort_({ host = "127.0.0.1", create_server } = {}) {
  return new Promise((resolve) => {
    let srv;
    try {
      srv = create_server ? create_server() : net.createServer();
    } catch {
      resolve(null);
      return;
    }
    srv.once("error", () => resolve(null));
    try {
      srv.listen(0, host, () => {
        const address = srv.address();
        const free_port = address && typeof address === "object" && Number.isFinite(address.port)
          ? address.port
          : null;
        srv.close(() => resolve(free_port));
      });
    } catch {
      resolve(null);
    }
  });
}

/** relay machine client / device-auth 轮询的启动门闩：没监听就不注册。 */
export function ShouldStartRelay_(ctx) {
  return ctx?.http_listening === true;
}

/**
 * uncaughtException 是否应当致命退出。
 *
 * 未监听（绑定期 / 启动期）→ 退出：进程无法服务，留着只会变成「半死节点」。
 * 已监听 → 保持存活：铁律是任何改动不能导致用户会话丢失，杀进程会带走所有 PTY。
 */
export function ShouldExitOnUncaught_({ ctx } = {}) {
  return ctx?.http_listening !== true;
}
