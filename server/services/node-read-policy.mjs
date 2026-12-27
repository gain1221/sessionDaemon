// Per-consumer (one authenticated identity), never a cross-account response cache.
// Issue #116: judging a node absent and deciding it is back use one standard,
// so a node that answers between the old 2 s and 5 s is no longer judged dead
// and brought back in a loop.
export const LIVENESS_MS = 5000;
const budget = new Map([
  ["/api/health", LIVENESS_MS],
  ["/api/agents", 5000],
  ["/api/relay/canon/models", 5000],
  ["/api/providers", 5000],
  ["/api/ui-prefs", 5000],
  ["/api/sessions", 5000],
]);
// Fixed vocabulary only. Never put a URL or its query into telemetry.
export function ReadGroup(method, path) {
  if (!ReadBudget(method, path)) return null;
  switch (path.split("?")[0]) {
    case "/api/agents": return "agents";
    case "/api/relay/canon/models": return "models";
    case "/api/health": return "health";
    default: return "other";
  }
}
export function ReadBudget(method, path) {
  return method === "GET" && typeof path === "string" ? budget.get(path.split("?")[0]) : undefined;
}
const unavailable = () => ({ ok: false, code: "not_available", error: "node_unavailable" });
const expired = () => ({ ok: false, code: "timeout", error: "timeout" });
const dispatch_expired = Symbol("dispatch expired");

// Deadline belongs to a waiter. Expiring it must not cancel another reader.
export function Within(work, ms, fallback, signal) {
  if (ms <= 0 || signal?.aborted) {
    // The caller may already have started this shared operation.
    Promise.resolve(work).catch(() => {});
    return Promise.resolve(fallback);
  }
  return new Promise((resolve, reject) => {
    const stop = () => {
      cleanup();
      resolve(fallback);
    };
    const timer = setTimeout(stop, Math.ceil(ms));
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
    signal?.addEventListener("abort", stop, { once: true });
    Promise.resolve(work).then(
      (r) => {
        cleanup();
        resolve(r);
      },
      (e) => {
        cleanup();
        reject(e);
      },
    );
  });
}

// A missing RPC target is definitive. A sent liveness read that outlives its
// budget is weaker evidence and needs confirmation before imposing back-off.
function UnreachableCause_(path, result) {
  if (result.code === "not_available") return "not_available";
  // not_sent: the budget was spent before the request left (a slow key
  // lookup) — the node was never asked.
  return result.code === "timeout" && !result.not_sent && path.split("?")[0] === "/api/health"
    ? "health_timeout"
    : null;
}

// Whether a read got as far as the node. One that did not (the budget was
// spent before it left, the relay was not there, the key was not to be had)
// says nothing about the node, and does not use a back-off step.
function AskedNode_(result) {
  return !result.not_sent && result.code !== "lookup_unavailable" && result.error !== "no_dek" && result.error !== "encrypt_failed";
}

const LIVENESS_PATH = "/api/health";
// The next scheduled health probe normally runs after 10 seconds.
const HEALTH_CONFIRMATION_MS = 20000;
// The budget of the liveness read that decides a recovery. It is the same
// standard as the one that decides a node is not answering (issue #116), so
// the two verdicts cannot disagree about a slow node.
export const LIVENESS_RECOVERY_MS = LIVENESS_MS;

// liveness(id, valid, deadline, mark_sent): dispatches the liveness read for `id` and
// returns the promise of its result, in the shape `dispatch` returns.
// Without it a read that finds the back-off over is itself the attempt (the
// behaviour before issue #115). recovery_ms is the recovery read's budget, or
// a function giving it at the time the read sets out.
export function NewReadPolicy({
  now = () => performance.now(), onChange = () => {}, liveness = null, recovery_ms = LIVENESS_RECOVERY_MS,
} = {}) {
  const machines = new Map();
  function clearHealthMiss(state) {
    clearTimeout(state?.health_miss?.timer);
    if (state) state.health_miss = null;
  }
  function deleteIfIdle(id, state) {
    if (!state.failures && !state.health_miss && !state.pending.size && state.probe_waiters === 0 && machines.get(id) === state) {
      machines.delete(id);
    }
  }
  function reset(id) {
    if (id === undefined) {
      for (const state of machines.values()) clearHealthMiss(state);
      machines.clear();
    } else {
      clearHealthMiss(machines.get(id));
      machines.delete(id);
    }
  }
  function suspend(id) {
    // The transport recovered, not necessarily the target. Let one read
    // through immediately; writes stay blocked until a real target ACK.
    reset(id);
    machines.set(id, { failures: 1, retryAt: 0, pending: new Map(), probe: null, probe_waiters: 0, revision: 0, health_miss: null });
  }
  function wake(id) {
    const state = machines.get(id);
    if (!state) return;
    state.retryAt = 0;
    clearHealthMiss(state);
    deleteIfIdle(id, state);
  }
  function offline(id) {
    return !!machines.get(id)?.failures;
  }
  async function join(flight, deadline, signal) {
    flight.waiters++;
    try {
      return await Within(flight.promise, deadline - now(), expired(), signal);
    } finally {
      flight.waiters--;
    }
  }
  async function read(id, path, dispatch, deadline, signal) {
    if (deadline <= now() || signal?.aborted) return expired();
    let state = machines.get(id);
    if (!state) {
      state = { failures: 0, retryAt: 0, pending: new Map(), probe: null, probe_waiters: 0, revision: 0, health_miss: null };
      machines.set(id, state);
    }
    const existing = state.pending.get(path);
    // A flight that has already used the path's budget has nothing left to
    // give: an answer that comes now is late for everyone, and a read that
    // joins it only waits out its own budget to time out as well (issue
    // #115). Such a flight is not joined; the read goes on to be refused by
    // the back-off, or to be the next attempt.
    if (existing && now() - existing.started_at < (budget.get(path.split("?")[0]) ?? Infinity)) {
      return join(existing, deadline, signal);
    }
    if (state.pending.size >= 32) return { ok: false, code: "lookup_unavailable", error: "busy" };
    if (state.failures && state.retryAt > now()) return unavailable();
    const is_liveness = path.split("?")[0] === LIVENESS_PATH;
    if (state.failures && !state.probe && !is_liveness && liveness) {
      // The back-off is over. One liveness read decides recovery for every
      // read that arrives now; the others wait for its verdict instead of
      // each setting out on its own (issue #115). A read that went itself
      // and ran out of time would leave no record — only the liveness read's
      // deadline does — so the back-off would never grow.
      const recovery = typeof recovery_ms === "function" ? recovery_ms() : recovery_ms;
      const probe_deadline = now() + recovery;
      void read(id, LIVENESS_PATH, (valid, mark_sent) => liveness(id, valid, probe_deadline, mark_sent), probe_deadline).catch(() => {});
      if (!state.probe) return unavailable();
    }
    if (state.probe) {
      // Counted, so that a probe that succeeds keeps this state for the
      // reads waiting on it: the first to continue would otherwise find the
      // state gone, make a fresh one, and every other read would then take
      // its own state for a replaced one and give up.
      state.probe_waiters++;
      let result;
      try {
        // A read waits for the probe no longer than the time a healthy node
        // takes to answer; past that it is refused, not left to run out its
        // own budget (issue #115).
        result = await Within(state.probe, Math.min(deadline, state.probe_decided_by ?? deadline) - now(), expired(), signal);
      } finally {
        state.probe_waiters--;
      }
      if (!result.ok) {
        // The liveness read ran out of time: that is the node's verdict,
        // not a deadline of this read.
        if (result.code === "timeout" && deadline > now() && !signal?.aborted) return unavailable();
        // Any other failure of the recovery read refuses this read with a code of its own.
        return result.code ? result : unavailable();
      }
      if (machines.has(id) && state !== machines.get(id)) return expired();
      // Answered, but not with a healthy reply (a draining node): the
      // back-off stands, and this read is refused rather than setting out
      // on a probe of its own.
      if (state.failures) return unavailable();
      return read(id, path, dispatch, deadline, signal);
    }
    const revision = state.revision;
    // A liveness read that sets out while the node is behind the back-off is
    // a recovery read: its outcome decides the node's standing.
    const is_probe = state.failures > 0 && is_liveness;
    const flight = { waiters: 0, promise: null, started_at: now(), sent: false };
    const current = () => machines.get(id) === state && state.pending.get(path) === flight;
    const valid = () => current() && deadline > now() && flight.waiters > 0;
    const fail = (cause) => {
      clearHealthMiss(state);
      state.revision++;
      state.retryAt = now() + [2000, 5000, 10000, 30000][Math.min(3, state.failures++)];
      if (state.failures === 1) onChange(id, true, cause);
    };
    const recordFailure = (cause) => {
      if (cause !== "health_timeout" || state.failures) {
        fail(cause);
        return;
      }
      const at = now();
      const previous = state.health_miss;
      if (previous && at - previous.at < HEALTH_CONFIRMATION_MS) {
        // An overlapping or joined read cannot confirm the first miss.
        if (flight.started_at >= previous.at) fail(cause);
        return;
      }
      clearHealthMiss(state);
      const timer = setTimeout(() => {
        state.health_miss = null;
        deleteIfIdle(id, state);
      }, HEALTH_CONFIRMATION_MS);
      timer.unref?.();
      state.health_miss = { at, timer };
    };
    const op = (async () => {
      // Register the first waiter before dispatch can call valid().
      await Promise.resolve();
      if (!valid()) return expired();
      let result;
      try {
        result = await Within(dispatch(valid, () => { flight.sent = true; }), deadline - now(), dispatch_expired);
        if (result === dispatch_expired) result = { ...expired(), not_sent: !flight.sent };
      } catch (e) {
        result = { ok: false, code: "node_api_failed", error: "node_api_failed" };
      }
      if (!current()) return expired();
      const cause = UnreachableCause_(path, result);
      if (!valid()) {
        if (revision === state.revision && cause) recordFailure(cause);
        return expired();
      }
      if (result.ok) {
        // A draining process can still ACK health with HTTP 503. Preserve
        // its response but keep the write barrier until a healthy reply.
        if (state.failures && is_liveness && result.result?.status !== 200) {
          if (is_probe && revision === state.revision) fail("draining");
          return result;
        }
        const recovered = state.failures > 0;
        clearHealthMiss(state);
        state.failures = 0;
        state.revision++;
        if (recovered) onChange(id, false, "recovered");
      } else if (revision === state.revision && cause) {
        recordFailure(cause);
      } else if (is_probe && revision === state.revision && state.failures && AskedNode_(result)) {
        // A recovery read that neither recovered the node nor found it
        // absent has used its step: the next attempt waits for the next
        // one, and reads that arrive before it are refused (issue #115).
        fail("probe_failed");
      }
      return result;
    })().finally(() => {
      // A read that stopped waiting on this flight may have started another
      // for the same path; that one stays.
      if (state.pending.get(path) === flight) state.pending.delete(path);
      if (state.probe === op) state.probe = null;
      deleteIfIdle(id, state);
    });
    flight.promise = op;
    state.pending.set(path, flight);
    // When the answer is the verdict on the node, the time by which a healthy
    // node has answered is what a waiting read allows it.
    if (state.failures) {
      state.probe = op;
      state.probe_decided_by = flight.started_at + budget.get(LIVENESS_PATH);
    }
    return join(flight, deadline, signal);
  }
  return { read, reset, wake, offline, suspend };
}
