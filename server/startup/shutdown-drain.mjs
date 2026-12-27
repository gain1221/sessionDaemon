// web/server/startup/shutdown-drain.mjs
//
// Shutdown for the two production entries that have no session engine to
// drain: web/portal/index.mjs and web/standalone/index.mjs. Both had the same
// defect (issue #113): stop() drained for a while, the entry then waited a
// second time for http_server's close callback, and a forced exit ended the
// process when a browser socket never finished its close handshake. The wait
// below has one deadline and cuts what is left when it passes.

// The whole shutdown gets this much time, counted from the moment stop() is
// entered: whatever is still attached when it runs out is cut, and the entry
// point exits the process. stop() and the entry point share the value so there
// is one deadline, not a wait followed by a second wait.
export const SHUTDOWN_MAX_WAIT_MS = 5000;

// "Service Restart": the browser knows the server is going away on purpose
// and reconnects.
export const SHUTDOWN_CLOSE_CODE = 1012;

// How often the drain looks whether the browser sockets have left.
const DRAIN_POLL_MS = 50;

/** The deadline to use for a raw setting: a non-negative integer up to
 * `bound`, otherwise the bound. */
export function ResolveShutdownMaxWaitMs_(raw, bound = SHUTDOWN_MAX_WAIT_MS) {
  const requested = Number(raw);
  return Number.isInteger(requested) && requested >= 0
    ? Math.min(requested, bound)
    : bound;
}

/**
 * Stop everything a server owns within one deadline.
 *
 *   refuse   the listener and the upgrade path close: nothing new comes in.
 *   notify   every open browser socket is told to reconnect (SHUTDOWN_CLOSE_CODE;
 *            the client reconnects with its usual backoff).
 *   drain    the caller's stages (consumer pools, relay clients, the bridge),
 *            the open requests and the close handshakes all finish at the same
 *            time, until they are done or the deadline passes. A stage that is
 *            still running then is left behind, not waited for.
 *   reclaim  whatever is still attached is cut: a close handshake the peer
 *            never finished, a request that never ended.
 *
 * Nothing here waits for a second bound of its own. The caller owns exiting
 * the process; this only reports.
 *
 * @param {object} args
 * @param {http.Server} args.http_server
 * @param {WebSocketServer} args.wss
 * @param {{name: string, label: string, stop: () => unknown}[]} [args.stages]
 *   What the caller owns beyond the transports, each with its `stop`.
 * @param {string} args.close_reason - sent with the close code.
 * @param {number} args.max_wait_ms - the deadline, from entering this function.
 * @returns {Promise<object>} `stage` holds, per stage and for `http` and
 *   `browsers`, `done`, `failed`, `skipped` (there was nothing to stop) or
 *   `timeout`; `cut` holds how many connections had to be cut. No identity is
 *   included.
 */
export async function DrainServer_({
  http_server,
  wss,
  stages = [],
  close_reason,
  max_wait_ms,
  now = Date.now,
  warn = console.warn,
}) {
  const started_ms = now();
  const deadline_ms = started_ms + max_wait_ms;
  const stage = { http: "skipped", browsers: "skipped" };
  const cut = { ws: 0, ws_failed: 0, http: null };
  let notified = 0;

  // Refuse. wss.close() also removes the upgrade listener, so an upgrade that
  // is already being checked is answered 503 instead of becoming a client.
  try { wss?.close?.(); } catch (e) {
    warn("[shutdown] wss.close failed:", e?.message || e);
  }
  try { http_server?.close?.(); } catch (e) {
    warn("[shutdown] http_server.close failed:", e?.message || e);
  }
  const refused_ms = now();

  // Notify. A socket that is already closing is not told again.
  for (const ws of wss?.clients ?? []) {
    if (ws.readyState !== 1) continue;
    try { ws.close(SHUTDOWN_CLOSE_CODE, close_reason); notified++; } catch {}
  }
  const notified_ms = now();

  // Drain, all stages at once.
  const work = [];
  for (const item of stages) {
    stage[item.name] = "skipped";
    if (typeof item?.stop !== "function") continue;
    work.push(Settle_(stage, item.name, item.label, Promise.resolve().then(item.stop), warn));
  }
  if (http_server && typeof http_server.once === "function") {
    stage.http = "pending";
    work.push(HttpServerClosed_(http_server).then(() => { stage.http = "done"; }));
  }
  if (wss?.clients) {
    stage.browsers = "pending";
    work.push(BrowsersLeft_(wss, deadline_ms, now).then(() => { stage.browsers = "done"; }));
  }
  if (work.length > 0) await WaitUntil_(Promise.all(work), deadline_ms, now);
  for (const name of Object.keys(stage)) {
    if (stage[name] === "pending") stage[name] = "timeout";
  }
  // A stage that timed out may still settle while the leftovers are cut below;
  // the record keeps how each stage stood at the deadline.
  const outcome = { ...stage };
  const drained_ms = now();

  // Reclaim. The count is taken first: cutting the browser sockets below
  // also removes their connections from the HTTP server's count. The browser
  // sockets go first so each one gets its close event; closeAllConnections()
  // then takes the rest, the HTTP requests that never ended.
  cut.http = await CountConnections_(http_server);
  for (const ws of wss?.clients ?? []) {
    if (ws.readyState === 3 || typeof ws.terminate !== "function") continue;
    try { ws.terminate(); cut.ws++; } catch { cut.ws_failed++; }
  }
  if (cut.http > 0 && typeof http_server?.closeAllConnections === "function") {
    try { http_server.closeAllConnections(); } catch (e) {
      warn("[shutdown] http_server.closeAllConnections failed:", e?.message || e);
    }
  }
  const reclaimed_ms = now();

  const unfinished = Object.keys(outcome).filter((name) => outcome[name] === "timeout");
  return {
    deadline_ms: max_wait_ms,
    elapsed_ms: reclaimed_ms - started_ms,
    refuse_ms: refused_ms - started_ms,
    notify_ms: notified_ms - refused_ms,
    drain_ms: drained_ms - notified_ms,
    reclaim_ms: reclaimed_ms - drained_ms,
    stage: outcome,
    notified,
    cut,
    timed_out: unfinished.length > 0,
    unfinished,
  };
}

/** `promise`'s outcome, recorded in `stage[name]`; never rejects. */
function Settle_(stage, name, label, promise, warn) {
  stage[name] = "pending";
  return Promise.resolve(promise).then(
    () => { stage[name] = "done"; },
    (e) => {
      stage[name] = "failed";
      warn(`[shutdown] ${label} failed:`, e?.message || e);
    },
  );
}

/** Resolves when the HTTP server has closed: the listener is gone and every
 * connection has ended. A server that was never listening closes at once. */
function HttpServerClosed_(http_server) {
  return new Promise((resolve) => { http_server.once("close", resolve); });
}

/** Resolves when no browser socket is left, or gives up at `deadline_ms`
 * (the caller records that as a timeout). */
function BrowsersLeft_(wss, deadline_ms, now) {
  return new Promise((resolve) => {
    const left = () => wss.clients?.size ?? 0;
    if (left() === 0) { resolve(); return; }
    const timer = setInterval(() => {
      if (left() === 0 || now() >= deadline_ms) { clearInterval(timer); resolve(); }
    }, DRAIN_POLL_MS);
  });
}

/** Waits until `promise` settles or the deadline passes on `now()`, whichever
 * comes first. Resolves true when `promise` settled.
 *
 * The clock has the last word: a timer can fire just before the time it was
 * asked for (the event loop times timers from the start of its iteration), and
 * a deadline that ends early gives the stragglers less than they were promised.
 * The bound on the rounds keeps a clock that never advances from looping. */
async function WaitUntil_(promise, deadline_ms, now) {
  let settled = false;
  const done = promise.then(() => { settled = true; }, () => { settled = true; });
  for (let rounds = 0; !settled && now() < deadline_ms && rounds < 100; rounds++) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, deadline_ms - now());
      done.then(() => { clearTimeout(timer); resolve(); });
    });
  }
  return settled;
}

/** Connections still attached to the HTTP server; null when it cannot tell. */
function CountConnections_(http_server) {
  return new Promise((resolve) => {
    if (typeof http_server?.getConnections !== "function") { resolve(null); return; }
    http_server.getConnections((error, count) => resolve(error ? null : count));
  });
}

/**
 * Handle SIGINT / SIGTERM for an entry whose `built.stop()` is bounded by
 * DrainServer_: print the record stop() returns, then exit.
 *
 * Exit status 0 means stop() returned, whether or not it had to cut leftover
 * connections. Status 1 is reserved for what must be looked into: stop()
 * threw, or it had not returned by `max_wait_ms` plus `grace_ms` — a stage
 * that is not bounded. SIGINT and SIGTERM behave the same so supervisor /
 * docker stop work identically.
 *
 * @param {object} args
 * @param {object} args.built - has `stop()`.
 * @param {string} args.label - the entry's log prefix, e.g. "portal".
 * @param {number} args.max_wait_ms - the same deadline stop() uses.
 * @param {number} args.grace_ms - time given to stop() past its deadline.
 * @returns {(signal: string) => Promise<void>} the handler, for tests.
 */
export function RegisterBoundedShutdown_({ built, label, max_wait_ms, grace_ms, exit = process.exit }) {
  let shutting_down = false;
  async function Shutdown(signal) {
    if (shutting_down) return;
    shutting_down = true;
    console.log(`[${label}] ${signal} received, shutting down...`);
    const last_resort_ms = max_wait_ms + grace_ms;
    const last_resort = setTimeout(() => {
      console.error(`[${label}] Forced exit after timeout: stop() had not returned ${last_resort_ms}ms after the signal (deadline ${max_wait_ms}ms)`);
      exit(1);
    }, last_resort_ms);
    let report = null;
    try { report = await built?.stop?.(); } catch (e) {
      console.error(`[${label}] stop() failed:`, e?.message || e);
    }
    // The last resort is kept until the process is on its way out: a record
    // that cannot be described must not leave the process running.
    let status = report ? 0 : 1;
    try {
      console.log(DescribeShutdown_(label, signal, report));
    } catch (e) {
      console.error(`[${label}] the shutdown record could not be printed:`, e?.message || e);
      status = 1;
    }
    exit(status);
    clearTimeout(last_resort);
  }
  process.on("SIGINT", () => Shutdown("SIGINT"));
  process.on("SIGTERM", () => Shutdown("SIGTERM"));
  process.on("uncaughtException", (err) => {
    console.error(`[${label}] Uncaught exception (process kept alive):`, err);
  });
  process.on("unhandledRejection", (reason) => {
    console.error(`[${label}] Unhandled rejection (process kept alive):`, reason);
  });
  return Shutdown;
}

/** One line per shutdown: how long each stage took, how each stage ended
 * (done / failed / skipped / timeout) and how many connections were cut.
 * Durations and counts only — no identity. */
export function DescribeShutdown_(label, signal, report) {
  if (!report) return `[${label}] ${signal} shutdown: stop() returned no record`;
  const stages = Object.entries(report.stage)
    .map(([name, state]) => `${name}=${state}`)
    .join(" ");
  const { deadline_ms, elapsed_ms, refuse_ms, notify_ms, drain_ms, reclaim_ms, cut } = report;
  return `[${label}] ${signal} shutdown: deadline=${deadline_ms}ms elapsed=${elapsed_ms}ms `
    + `refuse=${refuse_ms}ms notify=${notify_ms}ms drain=${drain_ms}ms reclaim=${reclaim_ms}ms ${stages}; `
    + `cut ws=${cut.ws} http=${cut.http ?? "unknown"}`;
}
