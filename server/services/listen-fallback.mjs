// web/server/services/listen-fallback.mjs
//
// spec 2026-12-10-port-busy-headless-fallback §4.1：共享机器（十几人共用一台
// Linux 服务器）上配置端口（默认 3000）被其他 uid 的实例占用是常态。2026-12-08
// 的「EADDRINUSE 致命退出」把这类机器变成了「login 之后永远不在 webai」的节点
// —— 进程死了，没有人向 relay 注册。
//
// 语义：EADDRINUSE 且允许回退 → 改绑 127.0.0.1:0（内核分配随机 loopback 端口，
// 不对外、不与他人争抢），服务完整运行、照常注册 relay，用户纯靠 webai 访问。
// 其余绑定错误（EACCES / EADDRNOTAVAIL / 回退本身失败）原样传给调用方，由调用方
// 沿用既有的致命路径（带建议端口的可操作信息）。
//
// 为什么仍监听一个内部端口（而不是纯内存派发）：团队工具等 agent 侧能力依赖
// `SESSIONDAE_WEB_PORT` 指向的真实 HTTP 端点；relay 桥 node-api-request 取的是
// http_server.address() 的实际绑定端口，随机端口对它天然透明（spec §3 方案 A）。

/**
 * 在 `server` 上监听；端口被占用时（可选）回退到随机 loopback 端口。
 *
 * 每次尝试前移除既有 "error" 监听：调用方（index.mjs）之后还会挂运行期的
 * kept-alive 处理器，绑定期若两套监听并存，EADDRINUSE 会同时触发回退与致命
 * 退出（spec §4.2 的双触发陷阱）。
 *
 * @param {import("node:net").Server} server
 * @param {{configured_port:number, host:string, fallback_host?:string,
 *          allow_fallback?:boolean, logger?:Console}} opts
 * @returns {Promise<{ok:true, port:number, host:string, fallback:boolean}
 *                  | {ok:false, error:Error}>} 永不抛。
 */
export function ListenWithFallback_(server, {
  configured_port,
  host,
  fallback_host = "127.0.0.1",
  allow_fallback = true,
  logger = console,
} = {}) {
  const attempt = (port, bind_host) => new Promise((resolve) => {
    // 每次尝试只保留自己的 error 监听（见上方双触发注释）。
    server.removeAllListeners("error");
    const on_listening = () => {
      server.removeListener("error", on_error);
      resolve({ ok: true, port: server.address()?.port ?? port });
    };
    const on_error = (err) => {
      server.removeListener("listening", on_listening);
      resolve({ ok: false, error: err });
    };
    server.once("listening", on_listening);
    server.once("error", on_error);
    try {
      server.listen(port, bind_host);
    } catch (err) {
      server.removeListener("listening", on_listening);
      server.removeListener("error", on_error);
      resolve({ ok: false, error: err });
    }
  });

  return (async () => {
    const first = await attempt(configured_port, host);
    if (first.ok) return { ok: true, port: first.port, host, fallback: false };

    const err = first.error;
    if (err?.code !== "EADDRINUSE" || allow_fallback !== true) {
      return { ok: false, error: err };
    }

    try {
      logger.warn(
        `[server] WARN: 端口 ${configured_port} 被占用（可能是同机其他用户的实例），` +
        `已改用内部随机端口 ${fallback_host} —— 本机 UI 不保证可用，请通过 webai 访问该节点`,
      );
    } catch { /* logging must never break the fallback */ }

    const second = await attempt(0, fallback_host);
    if (!second.ok) return { ok: false, error: second.error };
    try {
      logger.warn(`[server] 内部端口（实际）= ${second.port}，仅本机环回可达`);
    } catch { /* never throw */ }
    return { ok: true, port: second.port, host: fallback_host, fallback: true };
  })();
}
