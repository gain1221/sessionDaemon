// web/server/services/loop-stall.mjs
//
// 事件循环停顿取证(2026-11-08 session-dispatch 卡死事故)。
//
// 背景:web server 是单线程事件循环 —— PTY 读取、结构化事件落盘、WS 广播、
// 快照装配全在同一线程。任何一个同步长操作(死循环 / 同步 SQLite 长查询 /
// 同步大文件 IO)都会让所有会话一起冻结,而进程不崩、不产生 crash report,
// 事后完全无栈可查(本次事故 2m22s 停顿,只能靠侧证反推)。
//
// 本模块提供两件最小取证,都不改变主路径语义:
//
//   1) StartLoopStallWatchdog:1s tick,醒来时若两拍间隔超过阈值,同步打一行
//      `[loop-stall] event loop blocked ~Nms`。console.log 到文件是同步写,
//      所以停顿恢复后这行必然落盘,给出停顿时长与恢复时刻。
//   2) LoopMark_ / LoopMarkExit_ / TryLoopMark_:低频重活入口打 enter,出口打
//      exit+耗时。**卡死时磁盘上最后一条没有对应 exit 的 enter 就是元凶** ——
//      因为 enter 行在进入同步段之前就已同步写盘。
//
// 挂点选择原则(热路径零开销):只挂低频路径(快照/派发/大 chunk/大 batch),
// 不挂 per-event 或 per-16ms 的常规路径。kill-switch:SESSIONDAE_LOOP_TRACE=0
// 关闭所有 mark(看门狗本身保持开启,开销仅一个 1s 定时器)。

export const LOOP_STALL_TICK_MS = 1000;
export const LOOP_STALL_WARN_MS = 2000;
/** 只对 ≥16KB 的 PTY chunk / structured batch 打 mark —— 小 chunk 是热路径。 */
export const LOOP_MARK_MIN_BYTES = 16 * 1024;

/** mark 开关(默认开;kills-witch 不打 mark,看门狗不受影响)。 */
export function LoopTraceEnabled_(env = process.env) {
  const v = env?.SESSIONDAE_LOOP_TRACE;
  if (v === undefined || v === null || v === "") return true;
  const s = String(v).toLowerCase();
  return !(s === "0" || s === "false" || s === "off" || s === "no");
}

let enabled_cache_ = null;
function Enabled_() {
  if (enabled_cache_ === null) enabled_cache_ = LoopTraceEnabled_();
  return enabled_cache_;
}

/**
 * 全量取证开关(SESSIONDAE_LOOP_TRACE_ALL=1):把「只对大 chunk/大 batch 打点」
 * 降级为「每个 PTY chunk / 每个 structured batch 都打点」。仅在隔离复现时
 * 打开 —— 生产热路径会因此产生可观的日志量。
 */
export function LoopTraceAll_() {
  const v = process.env?.SESSIONDAE_LOOP_TRACE_ALL;
  return v === "1" || v === "true";
}

/** Test-only seam: drop the memoized env verdict so the next mark re-reads env. */
export function _ResetLoopTraceCache_() {
  enabled_cache_ = null;
}

/**
 * 心跳看门狗:检测「事件循环被同步阻塞」的停顿并在恢复后立刻落一行日志。
 * 完全自包含(不依赖 ctx),可在 boot 早期启动;所有函数可注入,便于测试。
 *
 * @param {object} [opts]
 * @param {number} [opts.tick_ms=1000]  心跳间隔
 * @param {number} [opts.warn_ms=2000]  超过该间隔视为停顿并告警
 * @param {()=>number} [opts.now_fn]    时钟注入(测试)
 * @param {Function} [opts.set_interval_fn] 调度器注入(测试)
 * @param {Function} [opts.clear_interval_fn]
 * @param {(line: string) => void} [opts.log_fn] 日志注入(测试)
 * @returns {{ Stop: () => void }}
 */
export function StartLoopStallWatchdog({
  tick_ms = LOOP_STALL_TICK_MS,
  warn_ms = LOOP_STALL_WARN_MS,
  now_fn = Date.now,
  set_interval_fn = setInterval,
  clear_interval_fn = clearInterval,
  log_fn = (line) => console.log(line),
} = {}) {
  let last = now_fn();
  const timer = set_interval_fn(() => {
    const t = now_fn();
    const lag = t - last;
    last = t;
    if (lag >= warn_ms) {
      try {
        log_fn(`[loop-stall] event loop blocked ~${lag}ms (resumed at ${new Date(t).toISOString()})`);
      } catch { /* fire-and-forget */ }
    }
  }, tick_ms);
  if (timer && typeof timer.unref === "function") timer.unref();
  return {
    Stop() {
      try { clear_interval_fn(timer); } catch { /* ignore */ }
    },
  };
}

/**
 * 进入一个可疑同步段:同步写一行 enter(卡死时它就是现场的最后一句话)。
 * @returns {number} t0 时间戳,0 表示 trace 关闭(供 LoopMarkExit_ 判断)
 */
export function LoopMark_(label, detail = "") {
  if (!Enabled_()) return 0;
  const t = Date.now();
  try {
    console.log(`[loop-mark] enter ${label}${detail ? ` ${detail}` : ""} t=${t}`);
  } catch { /* 取证永不连累主路径 */ }
  return t;
}

/** 离开可疑同步段:写 exit + 耗时。t0 为 0(trace 关闭)时 no-op。 */
export function LoopMarkExit_(label, t0, detail = "") {
  if (!Enabled_() || !t0) return;
  try {
    console.log(`[loop-mark] exit ${label}${detail ? ` ${detail}` : ""} +${Date.now() - t0}ms`);
  } catch { /* ignore */ }
}

/**
 * 同步函数取证包装:enter → fn() → finally exit。异常原样透传(铁律:
 * 取证不得改变行为)。
 */
export function TryLoopMark_(label, fn, detail = "") {
  const t0 = LoopMark_(label, detail);
  try {
    return fn();
  } finally {
    LoopMarkExit_(label, t0, detail);
  }
}