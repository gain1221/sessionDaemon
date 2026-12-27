// web/server/services/caps-retry.mjs
//
// CLI 能力探测的退避重试调度器(2026-11-25 空白会话事故)。
//
// 事故链路:服务启动时 await 的 `--version` 探测撞上机器负载,8s 自管超时 →
// `bubble:false` 被单飞缓存永久记住 → 本进程之后创建的每个会话都不盖气泡戳
// (无 storage_gen) → 快照只能靠 2MB raw 尾窗重解析 → 长会话的 9997 帧早已
// 滚出窗口 → 结构化事件为空、也无 legacy_raw 诚实态 → 对话区纯白。
//
// 修复:探测结果区分「有答案(probe_status === "ok",含确定性低于下限)」与
// 「没答案(timeout/spawn_error/bad_output/unknown)」。只有后者需要重试,且
// 重试必须真的重探 —— 每次触发前调用 InvalidateCliCaps_/InvalidatePiCaps_
// 清掉单飞缓存,否则拿回的是同一个失败 promise。
//
// 本模块只做「何时重探、结果怎么落地」的编排:探测、应用、缓存清除、定时器
// 全部依赖注入,故零真实子进程、零真实等待即可测(见 __tests__/caps-retry
// .test.mjs)。异常一律降级为 warn + 继续,永不抛出到启动链。

/**
 * 默认退避序列(毫秒):30s → 2m → 5m → 15m → 30m。
 * 首档给机器从启动风暴里缓过来,后续档位按「人不需要盯着看」的节奏排。
 * 全部重试仍在 1 小时内,避免长时间 churn。
 */
export const DEFAULT_CAPS_RETRY_DELAYS_MS = Object.freeze([30_000, 120_000, 300_000, 900_000, 1_800_000]);

function DefaultSchedule_(fn, ms) {
  const timer = setTimeout(fn, ms);
  // unref: a pending retry must never keep the process alive (launcher
  // restarts, `node --test`, container teardown all rely on exit).
  if (typeof timer?.unref === "function") timer.unref();
  return timer;
}

function DefaultCancel_(timer) {
  if (timer != null) clearTimeout(timer);
}

/**
 * Per-lane state: one lane per probed backend (sessionDae / pi). A lane whose
 * initial verdict is "ok" never schedules anything — a parsed below-minimum
 * version is a definitive answer, not a transient failure.
 */
function MakeLane_({ probe, apply, invalidate, name }, initial, shared) {
  return {
    name,
    probe,
    apply,
    invalidate,
    attempt: 0,
    timer: null,
    stopped: false,
    initial_status: initial?.probe_status ?? "unknown",
    shared,
  };
}

function ScheduleLane_(lane) {
  if (lane.stopped) return;
  const delays = lane.shared.delays;
  if (lane.attempt >= delays.length) {
    lane.stopped = true;
    lane.timer = null;
    lane.shared.error(
      `[server] ${lane.name} CLI capability still unavailable after ${delays.length} retries — `
      + "new sessions stay on the compat arm until the process restarts",
    );
    return;
  }
  const delay = delays[lane.attempt];
  lane.attempt += 1;
  lane.timer = lane.shared.schedule(() => {
    lane.timer = null;
    RunLaneAttempt_(lane);
  }, delay);
}

async function RunLaneAttempt_(lane) {
  if (lane.stopped) return;
  const { shared } = lane;
  try {
    // Invalidate BEFORE probing — the single-flight cache otherwise hands back
    // the same failed promise forever (the exact 2026-11-25 bug).
    try { lane.invalidate?.(); } catch { /* invalidate is best-effort */ }
    const caps = await lane.probe();
    // Shutdown may have stopped us while the probe was in flight (the entry
    // guard cannot see that). Re-check before touching any sink.
    if (lane.stopped) return;
    if (caps?.probe_status === "ok") {
      lane.stopped = true;
      lane.timer = null;
      let applied = true;
      try {
        lane.apply?.(caps);
      } catch (err) {
        applied = false;
        shared.warn(`[server] ${lane.name} CLI capability apply failed: ${err?.message || err}`);
      }
      // "Recovered" means the probe ANSWERED; a definitive below-minimum
      // verdict recovers the diagnosis but not the bubble arm — say which.
      const verdict = caps.bubble === true ? "recovered" : "answered (below minimum — compat arm)";
      shared.log(
        `[server] ${lane.name} CLI capability ${verdict}: `
        + `${caps.raw_version || "unknown version"} (attempt ${lane.attempt})`
        + (applied ? "" : " [apply FAILED]"),
      );
      return;
    }
    // Still no verdict → next backoff step.
    ScheduleLane_(lane);
  } catch (err) {
    shared.warn(`[server] ${lane.name} CLI capability retry failed: ${err?.message || err}`);
    ScheduleLane_(lane);
  }
}

/**
 * Start the backoff scheduler for one or more probe lanes.
 *
 * @param {object} opts
 * @param {Array<{name: string, initial?: object, probe: () => Promise<object>,
 *                apply?: (caps: object) => void, invalidate?: () => void}>} opts.probes
 *   One lane per backend. `initial` is the verdict the startup probe already
 *   produced (its `probe_status` decides whether this lane retries at all).
 * @param {(fn: Function, ms: number) => any} [opts.schedule]  default: unref'd setTimeout
 * @param {(timer: any) => void} [opts.cancel]                  default: clearTimeout
 * @param {(msg: string) => void} [opts.log]     default: console.log
 * @param {(msg: string) => void} [opts.warn]    default: console.warn
 * @param {(msg: string) => void} [opts.error]   default: console.error
 * @param {number[]} [opts.delays]               default: DEFAULT_CAPS_RETRY_DELAYS_MS
 * @returns {{stopped: boolean, lanes: object[], stop: () => void}}
 */
export function StartCapsRetry_(opts = {}) {
  const {
    probes = [],
    schedule = DefaultSchedule_,
    cancel = DefaultCancel_,
    log = (m) => console.log(m),
    warn = (m) => console.warn(m),
    error = (m) => console.error(m),
    delays = DEFAULT_CAPS_RETRY_DELAYS_MS,
  } = opts;

  const shared = { schedule, cancel, log, warn, error, delays };
  const lanes = probes.map((p) => MakeLane_(p, p.initial, shared));

  for (const lane of lanes) {
    if (lane.initial_status === "ok") {
      lane.stopped = true;    // definitive verdict — nothing to retry
      continue;
    }
    ScheduleLane_(lane);
  }

  const handle = {
    lanes,
    get stopped() { return lanes.every((l) => l.stopped); },
    stop() { StopCapsRetry_(handle); },
  };
  return handle;
}

/** Cancel every pending timer. Idempotent; null/undefined safe (shutdown hooks). */
export function StopCapsRetry_(handle) {
  if (!handle || !Array.isArray(handle.lanes)) return;
  for (const lane of handle.lanes) {
    lane.stopped = true;
    if (lane.timer != null) {
      try { lane.shared.cancel(lane.timer); } catch { /* cancel is best-effort */ }
      lane.timer = null;
    }
  }
}