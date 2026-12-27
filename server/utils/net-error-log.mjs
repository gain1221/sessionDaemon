// web/server/utils/net-error-log.mjs
//
// Relay 链路日志降噪（issue #90 / tracking #79）。relay HTTP 调用（create
// session / post messages / register / patch title / rewrap / account keys /
// config poll …）在重试回路上逐次 console.warn(e.message)，而 Node undici 的
// `TypeError: fetch failed` 只有这一句 message（真实原因在 e.cause.code 里）；
// 重试间隔 1s/2s/20s/60s 反复打，一周可刷上万行淹没真正错误。
//
// 统一 helper（同一处收口，不在各调用点手写限频/字符串匹配）：
//   - FormatNetError_(e): fetch 异常压成 `fetch failed (ECONNREFUSED)` 这类
//     可读原因（e.cause.code / AggregateError.errors[0].code）；非 fetch 异常
//     等价于 `e?.message || e`。纯函数，never-throw。
//   - IsTransientNetStatus_(status): 429 / 5xx = 可预期瞬时（重试可自愈）；
//     其余 4xx = 真实失败。用于决定走限频还是立即输出。
//   - NewThrottledLog_({ window_ms, now, emit, max_keys }): 按 key 的墙钟限频聚合
//     （wall-clock，不是 status —— 项目铁律 #6）。窗口内首条立即输出，其余只
//     累计；窗口到期后的下一条末尾带 ` (+N suppressed)` 并清零。emit 永不 throw
//     （发射侧永不连累主路径 —— 断线重连铁律）。slots_ Map 有容量上限
//     （max_keys，默认 256）：满时先清过期槽位，仍满按 last_warn_at 最旧淘汰，
//     防未来动态 key 导致 Map 无界增长（#90 review follow-up）。
//
// 限频只影响 console.warn 输出，不影响任何数据面 / 重试 / 状态机行为。
// 真实失败（4xx 等确定性错误）调用方仍应直接 console.warn，不进限频窗口。

/** 从 fetch 异常（含 cause 链）里提取可读网络原因；取不到返回 ''。never-throw。 */
export function DescribeNetError_(e) {
  try {
    if (!e || typeof e !== "object") return "";
    const cause = e.cause;
    if (!cause || typeof cause !== "object") return "";
    if (typeof cause.code === "string" && cause.code) return cause.code;
    // undici 的 AggregateError（happy-eyeballs 双栈失败）: 每条子错误带 code。
    if (Array.isArray(cause.errors)) {
      for (const sub of cause.errors) {
        if (sub && typeof sub.code === "string" && sub.code) return sub.code;
      }
    }
    if (typeof cause.message === "string" && cause.message) return cause.message;
    return "";
  } catch {
    return "";
  }
}

/** 异常 → 一行可读文本 `fetch failed (ECONNREFUSED)` / `fetch failed`。never-throw。 */
export function FormatNetError_(e) {
  try {
    const msg = typeof e?.message === "string" ? e.message : String(e ?? "");
    const cause = DescribeNetError_(e);
    return cause ? `${msg} (${cause})` : msg;
  } catch {
    return String(e ?? "");
  }
}

/** 429 / 5xx 是可预期瞬时错误（重试可自愈）；其余 4xx/未定义是真实失败。 */
export function IsTransientNetStatus_(status) {
  return status === 429 || (typeof status === "number" && status >= 500 && status < 600);
}

export const DEFAULT_NET_WARN_WINDOW_MS = 60_000;
export const DEFAULT_NET_WARN_MAX_KEYS = 256;

/**
 * 按 key 的墙钟限频聚合日志器。
 *
 * @param {{ window_ms?: number, now?: () => number, emit?: (line: string) => void, max_keys?: number }} [opts]
 * @returns {{ Warn_(key: string, line: string): boolean, Reset_(): void }}
 *   Warn_ 返回 true 表示本次真的输出了日志（便于测试/可观测性）。
 */
export function NewThrottledLog_(opts = {}) {
  const window_ms = Number.isFinite(opts.window_ms) && opts.window_ms > 0
    ? opts.window_ms
    : DEFAULT_NET_WARN_WINDOW_MS;
  const max_keys = Number.isFinite(opts.max_keys) && Math.floor(opts.max_keys) >= 1
    ? Math.floor(opts.max_keys)
    : DEFAULT_NET_WARN_MAX_KEYS;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const emit = typeof opts.emit === "function" ? opts.emit : (line) => console.warn(line);
  // key → { last_warn_at: number, suppressed: number }
  const slots_ = new Map();

  // 上限策略：slots_.size 永不超过 max_keys（防未来动态 key 无界增长）。
  // 插入新 key 前若已满：先清过期槽位（墙钟判定），仍满则淘汰 last_warn_at 最旧
  // 的一个（O(n) 遍历，max_keys 默认 256 可接受）。新 key 尚未入表，不会被淘汰；
  // 被淘汰 key 的 suppressed 计数随槽位一起丢弃，再 warn 时按全新槽位处理。
  // 任何异常都被 Warn_ 外层 try/catch 吞掉（never-throw），代价是该条日志丢弃。
  function MakeRoom_(t) {
    if (slots_.size < max_keys) return;
    for (const [k, s] of slots_) {
      if (s.last_warn_at !== null && t - s.last_warn_at >= window_ms) slots_.delete(k);
    }
    if (slots_.size < max_keys) return;
    let oldest_key = null;
    let oldest_at = Infinity;
    for (const [k, s] of slots_) {
      const at = s.last_warn_at === null ? -Infinity : s.last_warn_at;
      if (at < oldest_at) {
        oldest_at = at;
        oldest_key = k;
      }
    }
    if (oldest_key !== null) slots_.delete(oldest_key);
  }

  function Warn_(key, line) {
    try {
      const k = typeof key === "string" && key ? key : "_";
      const t = now();
      let slot = slots_.get(k);
      if (!slot) {
        MakeRoom_(t);
        slot = { last_warn_at: null, suppressed: 0 };
        slots_.set(k, slot);
      }
      if (slot.last_warn_at === null || t - slot.last_warn_at >= window_ms) {
        const suppressed = slot.suppressed;
        slot.last_warn_at = t;
        slot.suppressed = 0;
        // 首次窗口立即输出；窗口到期后的下一条在末尾补齐上次窗口被压掉的计数
        // （后缀式保留行首 `[module]` 前缀，日志 grep/前缀聚合不受影响）。
        const tail = suppressed > 0 ? ` (+${suppressed} suppressed)` : "";
        try { emit(`${line}${tail}`); } catch { /* emit must never throw */ }
        return true;
      }
      slot.suppressed += 1;
      return false;
    } catch {
      return false;
    }
  }

  return {
    Warn_,
    Reset_() { slots_.clear(); },
  };
}