// web/server/services/relay-watchdog.mjs
//
// 2026-12-10 incident: a node can be alive and serving 127.0.0.1 while its
// relay link is wedged in a state no timer recovers from (boot-time credential
// binding refused on a transient `relay_unreachable`; an auth backoff that was
// armed without scheduling the wake-up). Nobody is going to click anything on
// a user's laptop, so the link must heal itself.
//
// This is the last-resort gate: a low-frequency, unref'd interval that asks the
// machine client to self-check. The client's `EnsureConnected()` is idempotent
// and only acts when it is (a) not healthy, (b) not already retrying, and
// (c) not inside a legitimate auth backoff (in which case it arms the wake-up
// at the backoff expiry). A healthy link is untouched — no churn.
//
// Kept OUT of the machine client itself so unit tests that instantiate clients
// never inherit a live interval.

export const RELAY_WATCHDOG_INTERVAL_MS = 30_000;

/**
 * Install the relay health watchdog on `ctx` (idempotent).
 * @param {object} ctx AppContext (needs `machine_client`, gains `relay_watchdog_timer_`)
 * @param {{ interval_ms?: number, set_interval?: Function }} [opts]
 * @returns {object} the timer handle
 */
export function StartRelayWatchdog_(ctx, opts = {}) {
  const { interval_ms = RELAY_WATCHDOG_INTERVAL_MS, set_interval = setInterval } = opts;
  if (ctx?.relay_watchdog_timer_) return ctx.relay_watchdog_timer_;
  const timer = set_interval(() => {
    try { ctx?.relay_supervisor?.check(); } catch (err) {
      console.warn("[relay-watchdog] transport check failed:", err?.name);
    }
    const client = ctx?.machine_client;
    if (!client || typeof client.EnsureConnected !== "function") return;
    Promise.resolve()
      .then(() => client.EnsureConnected())
      .catch((err) => console.warn("[relay-watchdog] health check failed:", err?.message || err));
  }, interval_ms);
  timer?.unref?.();
  if (ctx) ctx.relay_watchdog_timer_ = timer;
  return timer;
}

/**
 * Cancel the watchdog (shutdown / subsystem teardown).
 * @returns {boolean} true when a timer was cleared
 */
export function StopRelayWatchdog_(ctx, opts = {}) {
  const { clear_interval = clearInterval } = opts;
  if (!ctx?.relay_watchdog_timer_) return false;
  clear_interval(ctx.relay_watchdog_timer_);
  ctx.relay_watchdog_timer_ = null;
  return true;
}
