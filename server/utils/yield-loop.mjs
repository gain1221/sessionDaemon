// web/server/utils/yield-loop.mjs
//
// spec 2026-11-18 §4.1 —— 让出事件循环的原语。
//
// 单事件循环架构下，同步长任务（快照装配 / 同步 SQLite 读 / 同步 fsync）
// 会把所有会话一起冻住。分片执行的前提是片间能真正把控制权还给事件循环：
// 本模块只做「把续体排进调度器」这一件事，不携带任何业务语义。
//
// 默认 setImmediate（check 阶段，优先于 timers；不引入毫秒级延迟，也不与
// 既有 16ms/200ms 定时器竞争）。测试通过 SetYieldSchedulerForTest_ 注入
// 确定性调度器计数/排序，禁止真实定时器 sleep。

let scheduler_ = (cb) => setImmediate(cb);

const DefaultScheduler_ = (cb) => setImmediate(cb);

/**
 * 让出一次事件循环。await 后恢复执行时，其他已排队的 I/O / WS 消息
 * 已获得一次处理机会。
 * @returns {Promise<void>}
 */
export function YieldLoop_() {
  return new Promise((resolve) => scheduler_(resolve));
}

/**
 * 测试专用调度器注入面（生产调用方永不传）。传 null/undefined 恢复默认。
 * @param {((cb: () => void) => void) | null | undefined} fn
 * @returns {((cb: () => void) => void)} 前一个调度器（供 afterEach 恢复）
 */
export function SetYieldSchedulerForTest_(fn) {
  const prev = scheduler_;
  scheduler_ = typeof fn === "function" ? fn : DefaultScheduler_;
  return prev;
}
