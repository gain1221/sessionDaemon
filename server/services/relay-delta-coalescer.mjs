// web/server/services/relay-delta-coalescer.mjs
//
// Stateful cross-flush coalescer for assistant_message streaming fragments
// (spec 2026-11-07-relay-write-amplification-log-noise-design §4.1).
//
// Why: the relay mirror stores ONE row per wire record. The pure per-flush
// coalescer (_CoalesceDeltas in relay-machine-client.mjs) can only merge
// fragments that land in the same 16ms flush; a streaming response that spans
// many flushes still produces one DB row per fragment. This coalescer holds
// the open (message_id, key) run for a bounded window and emits ONE merged
// record, cutting relay/DB writes without touching the local PTY render path.
//
// Window: 60ms default (spec 2026-11-12-webai-stream-smooth §4.1 — lowered
// from 300ms so the webai/portal mirror refresh follows the provider delta
// cadence instead of being capped at ~3.3 records/s; env-tunable via
// SESSIONDAE_RELAY_DELTA_COALESCE_MS).
//
// Purity/ordering contract:
//   - Push(events) returns events that are ready to encode NOW, in input order.
//   - A held run is poured into the ready list before any non-mergeable event,
//     so wire order is never inverted.
//   - The window is a throttle measured from the FIRST fragment of the run
//     (not a debounce): a continuous stream emits once per window.
//   - Stop() discards the held run (matches _StopSession's "best-effort, do
//     not flush" semantics; raw.log retains all bytes locally).

export const DEFAULT_DELTA_COALESCE_MS = 60;
export const DEFAULT_DELTA_COALESCE_MAX_BYTES = 8192;

// Defensive numeric parsing: env strings / bad deps values fall back to the
// default rather than disabling the coalescer or arming a 0ms hot loop.
function PositiveNumber_(raw, fallback) {
  const n = typeof raw === "number" ? raw : Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function IsMergeableDelta_(event) {
  if (event?.type !== "assistant_message") return null;
  const content = event?.content;
  if (content === null || typeof content !== "object") return null;
  const keys = Object.keys(content);
  if (keys.length !== 1) return null;
  const key = keys[0];
  if (key !== "text" && key !== "thinking") return null;
  const value = content[key];
  if (typeof value !== "string" || value.length === 0) return null;
  if (typeof event.message_id !== "string" || event.message_id.length === 0) return null;
  if (event.status !== "streaming") return null;
  return key;
}

export function NewRelayDeltaCoalescer({
  window_ms,
  max_bytes,
  on_emit,
  setTimeoutImpl,
  clearTimeoutImpl,
} = {}) {
  const window_ms_ = PositiveNumber_(window_ms, DEFAULT_DELTA_COALESCE_MS);
  const max_bytes_ = PositiveNumber_(max_bytes, DEFAULT_DELTA_COALESCE_MAX_BYTES);
  const set_timer_ = setTimeoutImpl ?? setTimeout;
  const clear_timer_ = clearTimeoutImpl ?? clearTimeout;

  let open_event_ = null; // envelope of the run's first fragment
  let open_key_ = null;
  let open_value_ = "";
  let timer_ = null;
  let stopped_ = false;

  function SafeEmit_(events) {
    if (events.length === 0) return;
    try {
      on_emit?.(events);
    } catch {
      // Emission is best-effort on the PTY hot path — never throw upward.
    }
  }

  function Disarm_() {
    if (timer_ !== null) {
      clear_timer_(timer_);
      timer_ = null;
    }
  }

  function FlushRun_() {
    if (open_event_ === null) return [];
    const merged = { ...open_event_, content: { [open_key_]: open_value_ } };
    open_event_ = null;
    open_key_ = null;
    open_value_ = "";
    Disarm_();
    return [merged];
  }

  function Arm_() {
    if (timer_ !== null) return;
    timer_ = set_timer_(() => {
      timer_ = null;
      SafeEmit_(FlushRun_());
    }, window_ms_);
    timer_?.unref?.();
  }

  function Push(events) {
    const ready = [];
    if (stopped_ || !Array.isArray(events)) return ready;
    for (const event of events) {
      // Explicit drop of zero-information deltas (mirrors _CoalesceDeltas
      // rule 1): an empty text/thinking fragment carries nothing and must not
      // break the open run.
      if (
        event?.type === "assistant_message" &&
        event?.content &&
        typeof event.content === "object" &&
        (event.content.text === "" || event.content.thinking === "") &&
        Object.keys(event.content).length === 1
      ) {
        continue;
      }
      const key = IsMergeableDelta_(event);
      if (key === null) {
        ready.push(...FlushRun_());
        ready.push(event);
        continue;
      }
      if (open_event_ !== null && open_key_ === key && open_event_.message_id === event.message_id) {
        open_value_ += event.content[key];
        if (Buffer.byteLength(open_value_) >= max_bytes_) {
          ready.push(...FlushRun_());
        }
        continue;
      }
      ready.push(...FlushRun_());
      open_event_ = event;
      open_key_ = key;
      open_value_ = event.content[key];
      Arm_();
      if (Buffer.byteLength(open_value_) >= max_bytes_) {
        ready.push(...FlushRun_());
      }
    }
    return ready;
  }

  function HasHeld() {
    return open_event_ !== null;
  }

  function FlushHeld() {
    return FlushRun_();
  }

  function Stop() {
    stopped_ = true;
    Disarm_();
    open_event_ = null;
    open_key_ = null;
    open_value_ = "";
  }

  return { Push, HasHeld, FlushHeld, Stop };
}