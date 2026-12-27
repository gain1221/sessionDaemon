// web/server/services/relay-subsystem-starter.mjs
//
// spec 2026-12-09 §4.5 (B4)：relay 子系统启动的**重入语义**，与 index.mjs 里那段
// 具体接线解耦 —— index.mjs 是进程入口（import 即起服务），内联的守卫无法被行为
// 测试覆盖，而这条不变量恰恰决定「接管后节点能不能不重启就注册」。
//
// body（`run`）返回三种结局：
//   { started: true }              machine_client 真的建出来了 → 之后一律 no-op（幂等）
//   { terminal: true }             按配置根本不该起（relay 被显式禁用）→ 之后一律 no-op
//   其它（凭证绑定被拒 / import 失败 / 抛错）= 可重入：下一次 login-nudge 必须能再跑
//     一遍，否则接管后节点永远不注册，只能重启进程（重启会踢掉所有 PTY）。
//
// 并发：同一时刻只跑一个 body，后到的调用复用同一个 promise（nudge 不会双启动）。
//
// 自愈（2026-12-10）：boot 期最常见的非终局失败是 `relay_unreachable`（开机网络
// 尚未就绪 / relay 短暂不可达）。此前这种失败会一直停在「进程活着但永不注册」，
// 只能等用户重启或重新登录 —— 用户不会做任何操作。`retry: true` 让同一个 starter
// 在非 started / 非 terminal 结局后按退避阶梯自动重跑 body，直到真的启动；成功后
// 复位阶梯并停表。终局（terminal）与 Stop() 之后不再重试。

/** 默认重试阶梯：5s → 15s → 30s → 1m → 3m → 10m（封顶）。 */
export const DEFAULT_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 180_000, 600_000];

export function CreateRelaySubsystemStarter_(run, opts = {}) {
  const {
    retry = false,
    retry_delays_ms = DEFAULT_RETRY_DELAYS_MS,
    set_timer = (fn, ms) => setTimeout(fn, ms),
    clear_timer = (timer) => clearTimeout(timer),
    on_retry = null,
  } = opts;

  let done_ = false;
  let in_flight_ = null;
  let timer_ = null;
  let attempt_ = 0;
  let stopped_ = false;

  function _ClearRetryTimer_() {
    if (timer_ !== null) {
      clear_timer(timer_);
      timer_ = null;
    }
  }

  function _ArmRetry_() {
    if (!retry || stopped_ || done_ || timer_ !== null) return;
    const idx = Math.min(attempt_, retry_delays_ms.length - 1);
    const delay_ms = retry_delays_ms[idx];
    attempt_ += 1;
    try { on_retry?.({ attempt: attempt_, delay_ms }); } catch { /* logging must never break retry */ }
    timer_ = set_timer(() => {
      timer_ = null;
      // The body is self-contained; a retry must never surface as an unhandled
      // rejection (boot callers already catch the first attempt).
      StartRelaySubsystem_().catch(() => {});
    }, delay_ms);
    timer_?.unref?.();
  }

  function StartRelaySubsystem_() {
    if (done_ || stopped_) return Promise.resolve(false);
    if (in_flight_) return in_flight_;
    const settled = (async () => {
      let outcome;
      try {
        outcome = (await run()) || {};
      } catch (err) {
        // A throw is a non-terminal failure too: keep self-healing, but still
        // propagate to the caller (boot / nudge want to log it).
        _ArmRetry_();
        throw err;
      }
      if (outcome.started === true || outcome.terminal === true) {
        done_ = true;
        attempt_ = 0;
        _ClearRetryTimer_();
      } else {
        _ArmRetry_();
      }
      return outcome.started === true;
    })();
    in_flight_ = settled.finally(() => { in_flight_ = null; });
    return in_flight_;
  }

  /** Process shutdown / teardown: cancel any pending retry permanently. */
  StartRelaySubsystem_.Stop = () => {
    stopped_ = true;
    _ClearRetryTimer_();
  };

  return StartRelaySubsystem_;
}
