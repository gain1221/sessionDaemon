// web/server/services/standby-locks.mjs
//
// Two lock layers over one agent (spec §4.3, §4.13):
//
// - The AGENT lock is form-one's own file lock (long-task-lock.mjs) on paths.lock — one writer per agent across
//   processes (the service, the local CLI). Whoever holds it owns the log, the projection and the config.
// - The REQUEST locks are in-process async mutexes (async-mutex): one request's operations serialize against
//   each other while different requests stay concurrent (§4.13 按需求加锁). Inside a request lock, the holder
//   may only read the projection and append events — calling an external wrapper (an executor call, a wake)
//   from inside is a development-time assertion error (plan m1-t5: 锁里调用外部封装会被断言拦下), because a
//   slow outside call would hold the request hostage and the agent lock's discipline is "lock, append, unlock".
//
// The CLI's own writes go through the SAME discipline: take the agent lock (service not running → direct write
// under the lock), or drop a delivery file into cli-requests/ for the service to apply under its own lock
// (§4.3 本机命令行不直接写日志 — the service refreshes its in-memory token hash and records the events).

import { AsyncLocalStorage } from "node:async_hooks";
import { Mutex } from "async-mutex";

export class StandbyLockError extends Error {}

// The guard is per ASYNC CONTEXT, not process-wide: a request lock held by one agent (or one request)
// says nothing about a call made from another agent's executor — the old process-wide registry threw
// StandbyLockError for every other agent's external calls while ANY lock was held, failing their
// intents into backoff (review M1). AsyncLocalStorage carries the marker across awaits inside the
// lock callback and nowhere else.
const REQUEST_LOCK_CONTEXT = new AsyncLocalStorage();

const InRequestLock = () => REQUEST_LOCK_CONTEXT.getStore()?.in_request === true;

// Asserts outside a request lock — the entry points of external wrappers (m1-t6's executors, m1-t8's wakes)
// call this so the "external calls stay outside the locks" discipline cannot silently rot.
export function AssertOutsideRequestLock(where) {
  if (InRequestLock()) {
    throw new StandbyLockError(`${where} must run outside a request lock (external call inside the lock: deadlock risk, §4.13)`);
  }
}

/**
 * The per-agent lock registry: the async mutexes by request id, plus WithRequest itself. One instance per
 * service (standby-service.mjs, m1-t15); the tests build their own. Nothing global — the agent file lock above
 * is what makes cross-process safety, not this object.
 */
export function CreateRequestLocks() {
  const mutexes = new Map();
  const MutexFor_ = (id) => {
    let m = mutexes.get(id);
    if (!m) {
      m = new Mutex();
      mutexes.set(id, m);
    }
    return m;
  };
  return {
    /**
     * Run `fn` with one request serialized. `fn` receives the request id it runs under; it may read the
     * projection and append events, nothing else. While it runs, external-call entry points assert-fail
     * (AssertOutsideRequestLock) — the wake path runs OUTSIDE the lock and re-checks the projection when it
     * comes back in (§4.13). Re-entrant same-id calls queue like any other (the mutex is not re-entrant);
     * that is the correct semantics: the second operation sees the first's events.
     */
    async WithRequest(request_id, fn) {
      if (typeof request_id !== "string" || request_id === "") throw new StandbyLockError("WithRequest needs a request id");
      const release = await MutexFor_(request_id).acquire();
      try {
        return await REQUEST_LOCK_CONTEXT.run({ in_request: true }, () => fn(request_id));
      } finally {
        release();
      }
    },
    /**
     * Run `fn` with one request serialized ONLY if nobody holds it: the sweep's 「拿不到需求锁就跳过」
     * (§4.5) — a held request belongs to whoever holds it (an executor plan, a wake's record phase); the
     * item stays unmarked and the next sweep picks it up. The check and the acquire are one synchronous
     * block, so nothing can slip in between. `undefined` = skipped.
     */
    async TryWithRequest(request_id, fn) {
      if (typeof request_id !== "string" || request_id === "") throw new StandbyLockError("TryWithRequest needs a request id");
      const m = MutexFor_(request_id);
      if (m.isLocked()) return undefined;
      const release = await m.acquire(); // taken synchronously above — no await precedes it
      try {
        return await REQUEST_LOCK_CONTEXT.run({ in_request: true }, () => fn(request_id));
      } finally {
        release();
      }
    },
    /** Whether any request lock is held right now (the sweep skips held requests, §4.5). */
    Held() {
      for (const m of mutexes.values()) if (m.isLocked()) return true;
      return false;
    },
    /** Which requests have a lock held right now (diagnostics / the busy key). */
    HeldIds() {
      return [...mutexes.entries()].filter(([, m]) => m.isLocked()).map(([id]) => id);
    },
    /**
     * How many distinct request ids have ever taken a lock here (diagnostics only). A mutex is never
     * evicted — the map is bounded by real requests — which is exactly what the messages route's
     * existence gate protects: a well-formed ghost id must answer 404 BEFORE the lock, or every probe
     * mints a mutex that outlives the process's memory budget (the E finding's regression check).
     */
    MutexCount() {
      return mutexes.size;
    },
  };
}
