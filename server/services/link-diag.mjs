// web/server/services/link-diag.mjs
//
// Node-side stall evidence for the machine handshake (`auth.diag`, relay #6).
// Keep the legacy wall-clock maxima for old Relay builds. New link traces
// separate monotonic event-loop lateness from clock divergence and snapshot
// the observations at loss. Clock divergence is not proof of OS sleep;
// some operating systems advance the monotonic clock through suspend.
//
// Kept OUT of the machine client itself so unit tests that instantiate clients
// never inherit a live interval (same rule as relay-watchdog.mjs).

export const LINK_DIAG_TICK_MS = 1000;
export const LINK_DIAG_WINDOW_TICKS = 60;
export const LINK_DIAG_MAX_MS = 600000;

function ClampMs_(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(LINK_DIAG_MAX_MS, Math.max(0, Math.round(value)));
}

/**
 * Keep only the two integer fields `{ lag_ms, gap_ms }`, each clamped to
 * 0..600000. Returns null when the input is not usable evidence (so the
 * handshake omits `diag` entirely and stays byte-compatible with old nodes).
 */
export function NormalizeLinkDiag_(diag) {
  if (diag === null || typeof diag !== "object" || Array.isArray(diag)) return null;
  if (typeof diag.lag_ms !== "number" || !Number.isFinite(diag.lag_ms)) return null;
  if (typeof diag.gap_ms !== "number" || !Number.isFinite(diag.gap_ms)) return null;
  return { lag_ms: ClampMs_(diag.lag_ms), gap_ms: ClampMs_(diag.gap_ms) };
}

/**
 * Build the lag/gap analyzer. Nothing runs until `Start_()`; the timer, clock
 * and interval handles are injectable so tests never wait on real time.
 */
export function NewLinkDiag_({
  tick_ms = LINK_DIAG_TICK_MS,
  now = Date.now,
  monotonic_now = () => performance.now(),
  set_interval = setInterval,
  clear_interval = clearInterval,
} = {}) {
  const samples_ = []; // last LINK_DIAG_WINDOW_TICKS tick samples, oldest first
  let timer_ = null;
  let last_at_ = 0;
  let last_mono_ = 0;

  function Sample_() {
    const t = now();
    const mono = monotonic_now();
    const mono_delta = mono - last_mono_;
    const dt = t - last_at_;
    const late = ClampMs_(dt - tick_ms);
    const gap = dt >= tick_ms * 2 ? ClampMs_(dt - tick_ms) : 0;
    return { at: mono, wall_at: t, lag_ms: late, gap_ms: gap,
      loop_ms: ClampMs_(mono_delta - tick_ms),
      clock_ms: ClampMs_(Math.abs(dt - mono_delta)) };
  }

  function OnTick_() {
    const sample = Sample_();
    last_at_ = sample.wall_at;
    last_mono_ = sample.at;
    samples_.push(sample);
    if (samples_.length > LINK_DIAG_WINDOW_TICKS) samples_.shift();
  }

  return {
    Start_() {
      if (timer_ !== null) return;
      last_at_ = now();
      last_mono_ = monotonic_now();
      timer_ = set_interval(OnTick_, tick_ms);
      timer_?.unref?.();
    },
    Stop_() {
      if (timer_ !== null) {
        clear_interval(timer_);
        timer_ = null;
      }
      last_at_ = 0;
      samples_.length = 0;
    },
    Evidence_(since) {
      if (timer_ === null) return { sample: "unavailable" };
      // A transport timeout can fire before the periodic sample on wake.
      // Include the censored current tick without advancing the tick state.
      const pending = Sample_();
      const eligible = samples_.filter(s => s.at >= since);
      if (eligible.length === 0 && pending.loop_ms < tick_ms && pending.clock_ms < tick_ms) {
        return { sample: "unsampled" };
      }
      return { sample: "sampled",
        loop_ms: Math.max(pending.loop_ms, ...eligible.map(s => s.loop_ms)),
        clock_ms: Math.max(pending.clock_ms, ...eligible.map(s => s.clock_ms)) };
    },
    Read_() {
      let lag = 0;
      let gap = 0;
      for (const sample of samples_) {
        if (sample.lag_ms > lag) lag = sample.lag_ms;
        if (sample.gap_ms > gap) gap = sample.gap_ms;
      }
      return { lag_ms: lag, gap_ms: gap };
    },
  };
}

/**
 * Install the link-diag analyzer on `ctx` (idempotent). Returns the analyzer;
 * `ctx.link_diag.Read_()` is what the machine handshake reports as `diag`.
 */
export function StartLinkDiag_(ctx, opts = {}) {
  if (ctx?.link_diag) return ctx.link_diag;
  const diag = NewLinkDiag_(opts);
  diag.Start_();
  if (ctx) ctx.link_diag = diag;
  return diag;
}