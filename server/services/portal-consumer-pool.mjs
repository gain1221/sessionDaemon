// web/server/services/portal-consumer-pool.mjs
//
// m2t1 (MR-2 portal v2): per-user lazy RMC + node-view-consumer pool.
//
// Each portal user gets their own (RMC + consumer) pair, lazily created on
// first WS attach / machine-list fetch, and reaped after `idle_timeout_ms`
// of inactivity once `consumer.CountBrowsers()` drops to zero.
//
// Spec: §5.3 (per-user identity-scoped RMC/consumer), §5.5 (idle reclaim),
//       D4 (CountBrowsers is the authoritative liveness signal — wall-clock
//       idle timer is a soft hint, never the decision source).
//
// Contract:
//   - All public methods are never-throw (errors caught + warn).
//   - GetOrCreate(email) returns the SAME entry object across multiple
//     invocations for the same email (shared per identity across multiple
//     browsers) — the second call only refreshes `last_browser_attached_ms`.
//   - GetMachineList(email): returns nodes with the portal identity's own
//     machine_id filtered out (hide the portal identity from the user's
//     view of their own fleet). Caches for `list_cache_ttl_ms`, but a cache
//     is served only while its ID set still matches the consumer fold
//     (`delete-machine` has no invalidation channel); on refresh failure the
//     stale-cache fallback is filtered by the fold's current IDs.
//   - ReclaimIfIdle_: CountBrowsers()==0 (authoritative) AND wall-clock idle
//     timer past idle_timeout_ms → best-effort Stop both + delete. Non-zero
//     browser count refreshes `last_browser_attached_ms` and skips reclaim.
//
// IRON RULE: additive only. No edits to identity-pool / RMC / consumer.
//
// Naming: functions PascalCase, private helpers trailing `_`, locals
// snake_case (matches sibling services).

import { NewMachineSyncClient } from "./relay-machine-client.mjs";
import { NewNodeViewConsumer } from "./node-view-consumer.mjs";
import { NewNodeReplayState } from "./node-replay-state.mjs";

// I6 (refactor program 2026-12-19, contracts C2 and C9). A node's state comes
// from the relay: `registering`, `connecting`, `online`, `ready`, `offline`.
// A consumer that does not report it (older code, or a relay without I3)
// falls back to the two states the roster has always been able to tell apart.
export const NODE_STATES = ["registering", "connecting", "online", "ready", "offline"];

export function ResolveNodeState_(info) {
  return NODE_STATES.includes(info?.state) ? info.state : (info?.online === true ? "ready" : "offline");
}

// One roster entry as /api/node-list and the node-roster-update frame carry
// it, or null for a machine whose registration is not complete: it is not a
// usable node yet and stays out of the list until it is. `rtt_ms` is the
// consumer's last measurement of the relay's round trip to the node (I9);
// a node it has not measured carries no such field.
export function NodeRosterEntry_(id, info, extra = {}) {
  const state = ResolveNodeState_(info);
  if (state === "registering") return null;
  return { id, display_name: info?.display_name ?? null, online: !!info?.online,
    last_seen: info?.last_seen ?? null, ...extra, state,
    ...(Number.isFinite(info?.rtt_ms) ? { rtt_ms: info.rtt_ms } : {}) };
}

export const NODE_ROSTER_UPDATE_TYPE = "node-roster-update";
const ROSTER_CHANGE_COALESCE_MS = 150;
// One roster change leads to this many reads at most, however many reports
// arrive while they run.
const ROSTER_CHANGE_MAX_READS = 4;

// P1: idle-reap is relaxed to 30 minutes — with per-machine watermark
// persistence a rebuild is cheap, but keeping the consumer warm across
// meetings/commutes still avoids the connect churn.
export const PORTAL_CONSUMER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
// Spec 2026-11-24-login-immediate-node-visible §4.6: 30s → 3s. The cache-hit
// gate already bypasses a stale ID set, so the TTL governs how fast a field
// refresh (display_name / online) reaches the portal roster once the fold
// updates. PORTAL_LIST_CACHE_TTL_MS is the debt hook (§7 D1): if the portal
// fan-out makes the per-refresh GET /v1/machines too hot, raise it without a
// rebuild.
export const DEFAULT_LIST_CACHE_TTL_MS = 3_000;
export const LIST_CACHE_TTL_ENV = "PORTAL_LIST_CACHE_TTL_MS";
const SWEEP_TICK_MS = 60_000;
// Roster prewarm (2026-11-11-webai-ux-perf §4.2): warm the machines the user
// is most likely to click next, after each roster fetch. Top-N keeps relay
// queries bounded; the interval gate aligns with the consumer's authoritative
// refresh TTL (60s) so a user polling /api/node-list cannot amplify load.
const DEFAULT_PREWARM_MAX_MACHINES = 3;
const DEFAULT_PREWARM_SWEEP_INTERVAL_MS = 60_000;

// Env knob parsing for the prewarm bounds (spec §4.2): unset / blank /
// non-numeric / negative → fallback. Zero is a legitimate value (0 machines =
// effectively disabled; 0 ms = sweep on every roster fetch, tests only).
function EnvInt_(raw, fallback) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function NewPortalConsumerPool({ ctx, identity_pool, deps = {} }) {
  if (!identity_pool || typeof identity_pool.GetIdentity !== "function") {
    throw new Error("PortalConsumerPool: identity_pool with GetIdentity required");
  }

  const machine_client_factory_ = deps.machine_client_factory || (({ ctx, deps }) =>
    NewMachineSyncClient({ ctx, deps }));
  const consumer_factory_ = deps.consumer_factory || (({ ctx, deps }) =>
    NewNodeViewConsumer({ ctx, deps }));
  const idle_timeout_ms_ = deps.idle_timeout_ms ?? PORTAL_CONSUMER_IDLE_TIMEOUT_MS;
  const list_cache_ttl_ms_ = deps.list_cache_ttl_ms
    ?? EnvInt_(process.env[LIST_CACHE_TTL_ENV], DEFAULT_LIST_CACHE_TTL_MS);
  // Prewarm kill-switches / bounds (spec §4.2). Env is read once at pool
  // construction (restart to change), same lifecycle as the WSS deflate flag.
  // deps overrides win (test seam); otherwise PORTAL_PREWARM_MAX_MACHINES /
  // PORTAL_PREWARM_SWEEP_INTERVAL_MS tune top-N and the per-consumer sweep
  // interval without a rebuild — the spec §9 post-launch tuning story.
  const prewarm_enabled_ = deps.prewarm_enabled ?? (process.env.PORTAL_PREWARM !== "0");
  const prewarm_max_machines_ = deps.prewarm_max_machines ??
    EnvInt_(process.env.PORTAL_PREWARM_MAX_MACHINES, DEFAULT_PREWARM_MAX_MACHINES);
  const prewarm_sweep_interval_ms_ = deps.prewarm_sweep_interval_ms ??
    EnvInt_(process.env.PORTAL_PREWARM_SWEEP_INTERVAL_MS, DEFAULT_PREWARM_SWEEP_INTERVAL_MS);
  // P1: one replay watermark store per identity (sha256(email) filename, no
  // email on disk). Missing home_dir → memory store (tests / misconfig).
  // An explicit deps.consumer_deps.replay_state still wins (spread order).
  const replay_state_factory_ = deps.replay_state_factory || (({ email }) =>
    NewNodeReplayState({
      home_dir: ctx?.config?.effective_home,
      identity_key: email,
    }));

  // email → entry
  // entry: {
  //   email, identity (plain from pool), rmc, consumer,
  //   machine_list_cache: { at_ms, nodes } | null,
  //   last_browser_attached_ms (wall-clock, refreshed by GetOrCreate/TouchIdle
  //     AND by ReclaimIfIdle_ when CountBrowsers > 0)
  // }
  const entries_ = new Map();
  let sweep_timer_ = null;

  // Convert a plain identity (from PortalIdentityPool.GetIdentity) into the
  // identity four-tuple consumed by NewMachineSyncClient/NewNodeViewConsumer
  // (m1t6 spec §A). All Buffer fields decoded once here so factories see the
  // same shape they would under the disk path.
  function BuildIdentityDeps_(plain) {
    return {
      token: plain.relay_device_token,
      machine_id: plain.machine_id,
      machine_key: Buffer.from(plain.machine_key_b64, "base64"),
      access_keypair: {
        publicKey: Buffer.from(plain.access_public_key_b64, "base64"),
        secretKey: Buffer.from(plain.access_secret_key_b64, "base64"),
      },
    };
  }

  // One sample per visible online roster entry, not one per request/tab.
  // Read only existing, current roster proofs. Never fetch or prewarm here.
  function VersionSummary(now = Date.now()) {
    const counts = { older: 0, recovery: 0, newer: 0, unknown: 0 };
    for (const { consumer, machine_list_cache: cache } of entries_.values()) {
      if (!cache || cache.stale || now < cache.at_ms || now - cache.at_ms > 60000 ||
          !consumer.IsRosterCurrent?.(cache.proof)) continue;
      for (const node of cache.nodes) {
        if (!node.online) continue;
        const group = consumer.VersionGroup?.(node.id);
        counts[Object.hasOwn(counts, group) ? group : "unknown"]++;
      }
    }
    return counts;
  }

  function ScheduleSweep_() {
    if (sweep_timer_) return;
    const tick_ms = Math.min(idle_timeout_ms_, SWEEP_TICK_MS);
    sweep_timer_ = setInterval(() => {
      if (ctx?.config?.portal && process.env.SESSIONDAE_LINK_METRICS !== "0") {
        try {
          console.info("[roster-versions]", JSON.stringify({utc:new Date().toISOString(), online:VersionSummary()}));
        } catch { /* telemetry must not affect idle reclamation */ }
      }
      // Snapshot emails — ReclaimIfIdle_ may delete during iteration.
      const emails = [...entries_.keys()];
      for (const email of emails) {
        // ReclaimIfIdle_ is async — a try/catch here only catches sync
        // throws, so a rejected promise would escape as an unhandled
        // rejection. Mirror the agent-busy-scanner.mjs / node-view-consumer
        // idiom and attach a .catch to route async rejections to warn.
        ReclaimIfIdle_(email).catch((e) => {
          console.warn("[portal-consumer-pool] sweep ReclaimIfIdle_ rejected:", e?.message || e);
        });
      }
    }, tick_ms);
    // unref so the timer doesn't keep the event loop alive — mirrors the
    // pattern in pty-lifecycle.mjs / session-store.mjs.
    try { sweep_timer_.unref?.(); } catch {}
  }

  async function GetOrCreate(email) {
    const existing = entries_.get(email);
    if (existing) {
      existing.last_browser_attached_ms = Date.now();
      await existing.ready;
      return entries_.get(email) === existing ? existing : null;
    }

    const plain = identity_pool.GetIdentity(email);
    if (!plain) return null;

    const identity_deps = BuildIdentityDeps_(plain);
    const rmc = machine_client_factory_({
      ctx,
      deps: { identity: identity_deps, ...(deps.machine_client_deps ?? {}) },
    });
    const consumer = consumer_factory_({
      ctx,
      deps: {
        identity: identity_deps,
        replay_state: replay_state_factory_({ email }),
        ...(deps.consumer_deps ?? {}),
      },
    });

    const entry = {
      email,
      identity: plain,
      rmc,
      consumer,
      machine_list_cache: null,
      last_browser_attached_ms: Date.now(),
      // Roster-prewarm sweep clock (spec §4.2) — wall-clock, per consumer.
      last_prewarm_sweep_ms: 0,
    };
    entries_.set(email, entry);
    // Contract C9: the consumer reports roster changes (OnRosterChange, an
    // optional method — absent on a consumer that predates it). Each report
    // makes the cached list stale and is pushed to this user's browsers.
    if (typeof consumer?.OnRosterChange === "function") {
      try { entry.unsubscribe_roster = consumer.OnRosterChange(() => OnRosterChanged_(email, entry)); }
      catch (e) { console.warn(`[portal-consumer-pool] OnRosterChange failed for ${email}:`, e?.message || e); }
    }

    // Concurrent HTTP / WS callers must not refresh with a half-started
    // consumer (in particular, before its credential has been installed).
    entry.ready = (async () => {
      try { await rmc?.Start?.(); } catch (e) {
        console.warn("[portal-consumer-pool] rmc.Start failed", e?.name);
      }
      if (entries_.get(email) !== entry) return;
      try { await consumer?.Start?.(); } catch (e) {
        console.warn("[portal-consumer-pool] consumer.Start failed", e?.name);
      }
    })();
    await entry.ready;
    if (entries_.get(email) !== entry) return null;
    ScheduleSweep_();
    return entry;
  }

  function TouchIdle(email) {
    const entry = entries_.get(email);
    if (entry) entry.last_browser_attached_ms = Date.now();
  }

  function SetsEqual_(a, b) {
    if (a.size !== b.size) return false;
    for (const item of a) {
      if (!b.has(item)) return false;
    }
    return true;
  }

  // Sync fold read for the ID-set gate. Returns null (not {}) when the read
  // fails so callers can tell "no machines" apart from "unknown": treating a
  // failed read as an empty fleet would invalidate every cache entry.
  function ReadMachineStatus_(entry, email) {
    try {
      if (typeof entry.consumer?.GetMachineStatus === "function") {
        return entry.consumer.GetMachineStatus() ?? null;
      }
      return null;
    } catch (e) {
      console.warn(`[portal-consumer-pool] GetMachineStatus failed for ${email}:`, e?.message || e);
      return null;
    }
  }

  // The nodes below exclude the portal identity's own machine, so the gate
  // compares like with like: cached node IDs never contain self either.
  function VisibleMachineIds_(status_map, self_machine_id) {
    const ids = new Set();
    for (const mid of Object.keys(status_map)) {
      if (mid !== self_machine_id) ids.add(mid);
    }
    return ids;
  }

  // Roster prewarm sweep (2026-11-11-webai-ux-perf §4.2): after a roster fetch,
  // warm the online-first / most-recently-seen top-N machines in the background
  // so the user's next click attaches to an already-folded consumer whose first
  // snapshot carries the full session list. Fire-and-forget by contract: any
  // failure here must never affect the /api/node-list response.
  function MaybePrewarmRoster_(entry, nodes) {
    try {
      if (!prewarm_enabled_) return;
      if (!Array.isArray(nodes) || nodes.length === 0) return;
      const now = Date.now();
      if (now - (entry.last_prewarm_sweep_ms || 0) < prewarm_sweep_interval_ms_) return;
      entry.last_prewarm_sweep_ms = now;
      const sorted = [...nodes].sort((a, b) =>
        (Number(!!b?.online) - Number(!!a?.online)) ||
        ((Number(b?.last_seen) || 0) - (Number(a?.last_seen) || 0)));
      const machine_ids = sorted.slice(0, prewarm_max_machines_).map((n) => n?.id).filter(Boolean);
      if (machine_ids.length === 0) return;
      entry.consumer?.PrewarmMachines?.(machine_ids);
    } catch {}
  }

  async function GetMachineList(email) {
    return (await GetRoster(email))?.nodes ?? null;
  }

  async function GetRoster(email, { force = false } = {}) {
    const entry = await GetOrCreate(email);
    if (!entry || entries_.get(email) !== entry) return null;
    const pending = entry.roster_flight;
    if (pending && (!force || pending.force)) return pending.promise;
    const flight = { force };
    flight.promise = (async () => {
      if (pending) await pending.promise;
      if (entries_.get(email) !== entry) return null;
      return ReadRoster_(entry, force);
    })().finally(() => { if (entry.roster_flight === flight) entry.roster_flight = null; });
    entry.roster_flight = flight;
    return flight.promise;
  }

  async function ReadRoster_(entry, force) {
    const { email, consumer, identity, machine_list_cache: cache } = entry;
    const current = ReadMachineStatus_(entry, email);
    const age = cache ? Date.now() - cache.at_ms : null;
    const proofCurrent = proof => !consumer.IsRosterCurrent || consumer.IsRosterCurrent(proof);
    if (!force && cache && !cache.stale && current && age >= 0 && age < list_cache_ttl_ms_ &&
        proofCurrent(cache.proof) && SetsEqual_(cache.foldIds, VisibleMachineIds_(current, identity.machine_id))) {
      MaybePrewarmRoster_(entry, cache.nodes);
      return { nodes: cache.nodes, state: "cached", age, consumer, push: RosterPushAvailable_(entry) };
    }
    let proof;
    try {
      proof = await consumer.RefreshMachines({ force });
    } catch { proof = { ok: false }; }
    if (entries_.get(email) !== entry) return null;
    const status = ReadMachineStatus_(entry, email);
    // No proof, no authorization. In particular, a void refresh is not
    // success, even when the event fold happens to contain this machine.
    const ids = new Set(Array.isArray(proof?.visibleIds) ? proof.visibleIds : []);
    const trusted = status && proof?.ok === true && Array.isArray(proof.visibleIds) && proofCurrent(proof);
    const nodes = [];
    for (const [mid, info] of Object.entries(status ?? {})) {
      if (mid === identity.machine_id || !ids.has(mid)) continue;
      const node = NodeRosterEntry_(mid, info, { is_self: false });
      if (node) nodes.push(node);
    }
    if (!trusted) {
      if (cache) cache.stale = true;
      const fallback = cache ? cache.nodes.filter(n => !status || Object.hasOwn(status, n.id)) : [];
      return { nodes: fallback, state: cache ? "stale" : "unknown", age, reason: proof?.reason };
    }
    for (const node of nodes) ctx?.node_retry?.allow(email, node.id);
    entry.machine_list_cache = { at_ms: Date.now(), nodes, proof, foldIds: VisibleMachineIds_(status, identity.machine_id) };
    entry.last_fresh_nodes = JSON.stringify(nodes);
    if (!force) MaybePrewarmRoster_(entry, nodes);
    return { nodes, state: "fresh", age: 0, consumer, push: RosterPushAvailable_(entry) };
  }

  // Whether a roster change can reach this user's browsers: the consumer
  // reports them, this pool is subscribed, and at least one browser of this
  // user is attached to the consumer right now (a node list page through
  // RegisterRosterBrowserWs, or a browser viewing a node). /api/node-list
  // passes it on so a browser only slows its poll while a push will arrive.
  function RosterPushAvailable_(entry) {
    return typeof entry?.unsubscribe_roster === "function"
      && typeof entry?.consumer?.SendToBrowsers === "function"
      && typeof entry?.consumer?.CountBrowsers === "function"
      && entry.consumer.CountBrowsers() > 0;
  }

  // Whether the list /api/node-list answers now differs from `nodes`, judged
  // from the fold and the proof of the cache that produced them, without a
  // read. A machine that entered or left the fold needs a read to learn
  // whether it is authorized, so that counts as a difference.
  function ListChangedSince_(entry, email, nodes, cache) {
    if (!cache || !Array.isArray(nodes)) return true;
    const { consumer, identity } = entry;
    const proofCurrent = proof => !consumer.IsRosterCurrent || consumer.IsRosterCurrent(proof);
    if (!proofCurrent(cache.proof)) return true;
    const status = ReadMachineStatus_(entry, email);
    if (!status) return true;
    const ids = new Set(Array.isArray(cache.proof?.visibleIds) ? cache.proof.visibleIds : []);
    const current = [];
    for (const [mid, info] of Object.entries(status)) {
      if (mid === identity.machine_id || !ids.has(mid)) continue;
      const node = NodeRosterEntry_(mid, info, { is_self: false });
      if (node) current.push(node);
    }
    if (JSON.stringify(current) !== JSON.stringify(nodes)) return true;
    return !SetsEqual_(cache.foldIds, VisibleMachineIds_(status, identity.machine_id));
  }

  // A roster change for one identity: when the list /api/node-list answers
  // now differs from what this user's browsers last received, read the list
  // again through the normal path (so the authorization proof is fresh) and
  // push it to them.
  //
  // A change that leaves the list as it is (a machine's row carrying no
  // envelope while its key is at hand does this on every load) is not read:
  // the consumer reports a change one tick after it applied it, so the report
  // of a read arrives after the read has taken its list, and reading again on
  // it reads forever (2026-12-20: 125 requests a second to the relay).
  //
  // A report that arrives while a read is running is kept, not dropped: once
  // that read has taken its list, a later report describes a change the list
  // does not have, so the list is read once more and pushed again. The number
  // of reads per report is bounded.
  async function OnRosterChanged_(email, entry) {
    if (entries_.get(email) !== entry) return;
    const running = entry.roster_change_flight;
    if (running) {
      running.pending = true;
      return;
    }
    const run = { pending: false };
    entry.roster_change_flight = run;
    // A short delay coalesces a burst of reports (a roster refresh reports
    // several machines at once) into one read.
    (async () => {
      await new Promise((resolve) => setTimeout(resolve, ROSTER_CHANGE_COALESCE_MS));
      for (let reads = 0; reads < ROSTER_CHANGE_MAX_READS; reads++) {
        if (entries_.get(email) !== entry) return;
        run.pending = false;
        const cache = entry.machine_list_cache;
        if (!ListChangedSince_(entry, email, cache?.nodes, cache)) return;
        // The cached list is the one that was found not to have the change.
        if (cache) cache.stale = true;
        const before = entry.last_fresh_nodes;
        const roster = await GetRoster(email);
        if (entries_.get(email) !== entry || roster?.state !== "fresh") return;
        if (JSON.stringify(roster.nodes) !== before) {
          if (typeof entry.consumer?.SendToBrowsers === "function") {
            try { entry.consumer.SendToBrowsers({ type: NODE_ROSTER_UPDATE_TYPE, nodes: roster.nodes }); }
            catch (e) { console.warn(`[portal-consumer-pool] roster push failed for ${email}:`, e?.message || e); }
          }
        }
        if (!run.pending) return;
      }
    })().catch((e) => {
      console.warn(`[portal-consumer-pool] roster refresh after change failed for ${email}:`, e?.message || e);
    }).finally(() => { if (entry.roster_change_flight === run) entry.roster_change_flight = null; });
  }

  async function ReclaimIfIdle_(email, now_ms = Date.now()) {
    const entry = entries_.get(email);
    if (!entry) return;

    const idle = now_ms - entry.last_browser_attached_ms;
    if (idle < idle_timeout_ms_) return;

    // Authoritative liveness gate: a non-zero browser count means a viewer
    // is attached right now, regardless of the wall-clock timer. Refresh
    // the timer and skip reclaim — D4.
    let browser_count = 0;
    try {
      browser_count = typeof entry.consumer?.CountBrowsers === "function"
        ? entry.consumer.CountBrowsers() || 0
        : 0;
    } catch (e) {
      console.warn(`[portal-consumer-pool] CountBrowsers failed for ${email}:`, e?.message || e);
    }
    if (browser_count > 0) {
      entry.last_browser_attached_ms = now_ms;
      return;
    }

    // Idle + zero viewers: best-effort Stop both, then delete.
    entries_.delete(email);
    try { entry.unsubscribe_roster?.(); } catch {}
    try { await entry.rmc?.Stop?.(); } catch (e) {
      console.warn(`[portal-consumer-pool] rmc.Stop failed for ${email}:`, e?.message || e);
    }
    try { await entry.consumer?.Stop?.(); } catch (e) {
      console.warn(`[portal-consumer-pool] consumer.Stop failed for ${email}:`, e?.message || e);
    }
  }

  // m2t8: per-email forced removal — used by the recycle endpoint to stop a
  // single identity's live consumer + RMC pair (the relay DELETE has succeeded
  // or the relay row is already gone) and drop the entry from the pool. Unlike
  // ReclaimIfIdle_, this is unconditional — the caller already decided the
  // identity must go. Mirrors ReclaimIfIdle_'s never-throw Stop pattern so a
  // stuck consumer cannot poison the recycle pipeline.
  async function Remove(email) {
    const entry = entries_.get(email);
    if (!entry) return false;
    entries_.delete(email);
    try { entry.unsubscribe_roster?.(); } catch {}
    try { await entry.rmc?.Stop?.(); } catch (e) {
      console.warn(`[portal-consumer-pool] rmc.Stop failed during Remove (${email}):`, e?.message || e);
    }
    try { await entry.consumer?.Stop?.(); } catch (e) {
      console.warn(`[portal-consumer-pool] consumer.Stop failed during Remove (${email}):`, e?.message || e);
    }
    return true;
  }

  async function StopAll() {
    if (sweep_timer_) {
      clearInterval(sweep_timer_);
      sweep_timer_ = null;
    }
    const entries = [...entries_.values()];
    entries_.clear();
    for (const entry of entries) { try { entry.unsubscribe_roster?.(); } catch {} }
    // Concurrent stop — each is never-throw, so Promise.allSettled is the
    // safe gather; we just log any rejections.
    const results = await Promise.allSettled(entries.map(async (entry) => {
      try { await entry.rmc?.Stop?.(); } catch (e) {
        console.warn(`[portal-consumer-pool] rmc.Stop failed during StopAll (${entry.email}):`, e?.message || e);
      }
      try { await entry.consumer?.Stop?.(); } catch (e) {
        console.warn(`[portal-consumer-pool] consumer.Stop failed during StopAll (${entry.email}):`, e?.message || e);
      }
    }));
    for (const r of results) {
      if (r.status === "rejected") {
        console.warn("[portal-consumer-pool] StopAll task rejected:", r.reason?.message || r.reason);
      }
    }
  }

  function List() {
    return [...entries_.keys()];
  }

  return {
    GetOrCreate,
    TouchIdle,
    GetMachineList,
    GetRoster,
    ReclaimIfIdle_,
    VersionSummary,
    Remove,
    StopAll,
    List,
    _EntriesForTest: () => entries_,
  };
}
