// web/server/services/standby-digest.mjs
//
// The idle thread digester (spec §4.12, plan m2-t6): the class of model calls that FOLDS the thread while
// nothing is happening — never on a wake's critical path. One plain-text `sessionDae -p` call, NO tools, a
// fixed system prompt (DigestPromptText, byte-stable for eval replays), an input that is ALWAYS the previous
// digest plus the coordinator-and-system lines since it (persons' words never enter — the server pins them
// verbatim beside the digest (§4.12 人说的话与关键内容钉住)).
//
// The disciplines mirror the wakes loop's:
//   * 空闲时 — the runner refuses to run while a wake is in flight (`idle_gate`); one digest call at a time
//     (单飞行), so the agent never runs two model calls concurrently.
//   * 锁里只读投影、只写事件 — phase 1 reads the STRUCTURED unpaid list under the request's lock and
//     releases it; blobs are read and the model runs OUTSIDE every lock; phase 3 re-checks the version and
//     the state under the lock and commits thread_digest_recorded (idempotent batch key — a replay skips).
//   * 兜底不靠模型 — every run's failure (timeout, API error, garbage output, fs faults) returns a benign
//     report and records NOTHING: the composer's recent-N fallback carries the thread (§4.12 摘要调用失败时
//     组装退回「最近若干条原文 + 截断标记」). The digest can never lose the original — it is a cache.
//   * 共享预算 — the digest's cost rides the event and rolls into the agent's own day envelope (§4.16
//     协调者每天 30 美元含线程摘要): one counter, one gate, no free-spending path.
//
// Due is a PURE function of the projection (§4.12 超过 20 条或约 8000 token): the uncovered coordinator
// lines (after the current digest's covers_position) crossing either threshold schedule this request. The
// runner picks the fattest backlog first, one request per RunOne — the cadence (sweep_interval_ms, like the
// wakes loop) spreads the rest.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BuildStepEnv } from "./long-task-isolation.mjs";
import { RunStepProcess } from "./long-task-step-runner.mjs";
import { LiveAgentConfig, RunnerModelNow_ } from "./standby-paths.mjs";
import { DayOfUtc_ } from "./standby-paths.mjs";
import { ClassifyStepOutcome } from "./long-task-errors.mjs";
import { TERMINAL_REQUEST_STATES } from "./standby-events.mjs";
import { WriteBlob } from "./standby-blobs.mjs";
import { DigestPromptText } from "./standby-prompts.mjs";
import { GreaterPosition } from "./standby-state.mjs";

const TERMINAL = (s) => TERMINAL_REQUEST_STATES.has(s);

// The kinds the digest folds (§4.12 只压缩协调者的话与系统事件) — the thread's person/owner messages are
// pinned verbatim and NEVER read here. Keep this set and the composer's UnpinnedEntries_ the same pair: the
// digest's covers must advance exactly over the entries the composer would otherwise show verbatim.
const DIGESTED_KINDS = new Set(["coordinator_reply", "clarification_asked"]);

const OF_ENTRY = (e) => (e.kind === "clarification_asked" ? e.question : e.text);

// The uncovered coordinator entries — the same comparison shape the composer's AfterPosition_ uses, so the
// two sides agree byte for byte on what "still undigested" means (nothing covers it yet → everything; an
// entry without a position is not provably after the digest → it stays out of BOTH sides).
const Uncovered_ = (r) => {
  const covers = r.digest?.covers_position ?? null;
  return (r.thread ?? []).filter(
    (e) => DIGESTED_KINDS.has(e.kind) && (covers == null ? true : e.position != null && GreaterPosition(e.position, covers)),
  );
};

// One entry's rough byte cost (§4.12's crude estimate, same 4-chars rule the composer's tiers use): the
// blob's size by METADATA when the seam is available — a due scan never reads content.
const CharCost_ = (e, blob_size) => {
  const h = OF_ENTRY(e);
  if (typeof h !== "string" || h === "") return 0;
  const n = blob_size != null ? blob_size(h) : null;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
};

/**
 * The digester's due set — a pure function of the projection (+ config, + the blob-size seam): every OPEN
 * request whose uncovered coordinator lines pass a §4.12 threshold. Items are {request_id, version,
 * covers_position, uncovered, uncovered_chars}, the fattest backlog first.
 */
export function DigestDueItems(p, cfg, { blob_size = null } = {}) {
  const count_cap = cfg.digest?.unpinned_entries_threshold ?? 20;
  const tokens_cap = cfg.digest?.unpinned_tokens_threshold ?? 8_000;
  const items = [];
  for (const r of Object.values(p.requests ?? {})) {
    if (TERMINAL(r.state)) continue;
    const uncovered = Uncovered_(r);
    let chars = 0;
    for (const e of uncovered) chars += CharCost_(e, blob_size);
    const over_count = uncovered.length > count_cap;
    const over_tokens = chars > tokens_cap * 4; // Tokens_ = ceil(chars/4), so >8000 tokens ⟺ >32000 chars
    if (!over_count && !over_tokens) continue;
    items.push({
      request_id: r.request_id,
      version: r.digest?.version ?? 0,
      covers_position: r.digest?.covers_position ?? null,
      uncovered: uncovered.length,
      uncovered_chars: chars,
    });
  }
  items.sort((a, b) => b.uncovered_chars - a.uncovered_chars || b.uncovered - a.uncovered);
  return items;
}

/**
 * The digester call's words (pure): a byte-stable system prompt (§4.12's fixed prompt, eval replays compare
 * like for like) and an input that is ONLY the previous digest plus the lines since it. `entries` are
 * [{kind, at, text}] — CALLERS have already decided which entries get in (the DIGESTED_KINDS pair, after the
 * covers); this function renders them and never adds anything.
 */
export function AssembleDigestMessage({ prev_digest = null, entries = [], prompt = DigestPromptText(), now = null }) {
  const lines = [];
  if (typeof now === "string" && now !== "") lines.push(`Now: ${now}`);
  lines.push("The previous digest of this request's thread:");
  lines.push(prev_digest != null && prev_digest.trim() !== "" ? prev_digest : "(none — this is the first digest for this request)");
  lines.push("");
  lines.push("The coordinator's and system's lines since then, oldest first — fold them in:");
  entries.forEach((e, i) => {
    const kind = e.kind === "clarification_asked" ? "a clarification the coordinator asked" : "a coordinator reply";
    lines.push(`${i + 1}. [${e.at ?? "no timestamp"}] ${kind}:`);
    lines.push(String(e.text ?? "(the entry text is unreadable)"));
    lines.push("");
  });
  return { system_prompt: prompt, user_message: lines.join("\n") };
}


/**
 * The per-agent digester. `locks`/`log`/`projection`/`paths`/`cfg` are the shared runtime; `agent_config`
 * gives the model's fallback and the process's call mark. `run` is RunStepProcess (tests: a scripted fake);
 * `read_blob`/`blob_size` are the same seams the composer takes (tests: counting witnesses — every blob the
 * digester read is charged, so the tests can prove persons' words are never read). `idle_gate` keeps the
 * agent to ONE model call at a time: false while a wake is in flight, and the wake's own scheduling waits
 * for the digest the same way (§4.5 单循环 spreads to the digester).
 *
 * Returns {RunOne, Start, Stop}. RunOne returns one of:
 *   {deferred: "wake-in-flight"|"budget"|"nothing-due"|"stale"} — no work this pass
 *   {request_id, status: "digested", version, recorded: "recorded"|"replayed"} — folded in
 *   {request_id, status: "aborted"|"failed", reason?} — a benign miss; nothing recorded (兜底不靠模型)
 */
export function CreateStandbyDigest({
  locks,
  log,
  projection,
  cfg,
  paths,
  agent_config,
  cli_path,
  cli_prefix = [],
  provider_env = () => ({}),
  base_env = process.env,
  run = RunStepProcess,
  now = () => new Date().toISOString(),
  platform = process.platform,
  prompt = DigestPromptText(),
  read_blob,
  blob_size = null,
  idle_gate = () => true,
}) {
  // Wiring bugs fail FAST, at build time — a digest path that silently never ran would only surface as
  // growing threads (§4.13 的系统级排障).
  if (locks == null || locks.TryWithRequest == null) throw new Error("standby digest: locks are required");
  if (log == null || log.Append == null) throw new Error("standby digest: log is required");
  if (projection == null || projection.Get == null) throw new Error("standby digest: projection is required");
  if (paths == null) throw new Error("standby digest: paths are required");
  if (typeof cli_path !== "string" || cli_path === "") throw new Error("standby digest: cli_path is required");
  if (typeof read_blob !== "function") throw new Error("standby digest: read_blob is required");

  // The live agent config as one getter — the loader-getter-or-value rule is LiveAgentConfig's own, and the
  // model resolution over it is RunnerModelNow_'s (standby-paths): neither is this service's to repeat.
  const Agent_ = () => LiveAgentConfig(agent_config);
  const effort = cfg.coordinator?.effort ?? "low";
  const budget = cfg.wake;

  let in_flight = null;
  let current_abort = null;
  let timer = null;

  // The isolated HOME, rebuilt before every call (§4.6's envelope, shared with the coordinator — the idle
  // gate means they never overlap): the digester gets no settings file, no soul, nothing a previous call wrote.
  function PrepareHome_() {
    rmSync(paths.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    mkdirSync(join(paths.home, ".claude"), { recursive: true });
    mkdirSync(join(paths.home, "tmp"), { recursive: true });
  }

  // The shared budget gate (§4.16 含线程摘要): reads the SAME day envelope the wakes gate reads — with the
  // day rollover checked here, because no wake may have run today yet to fold it.
  function BudgetExhausted_(p, now_ms) {
    return p.usage != null && p.usage.day === DayOfUtc_(now_ms)
      && (p.usage.cost_usd ?? 0) >= (cfg.coordinator?.cost_usd_per_day ?? Infinity);
  }

  // A failed or aborted call still spent real tokens. The day envelope is the budget gate's ONLY input
  // (§4.16), so its spend lands as its own one-event batch — a failure has no thread_digest_recorded to
  // ride, and the key must not collide with the version batch key. Never masks the real failure.
  function RecordSpend_(out, call) {
    const c = out?.cost_usd;
    if (typeof c !== "number" || !Number.isFinite(c) || c <= 0) return;
    try {
      const r = log.Append(`spend:${call}:${now()}`, [{ type: "model_spend_recorded", call, cost_usd: c }]);
      if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
    } catch { /* 记账永不连累主路径 */ }
  }

  function RunOne() {
    if (in_flight != null) return in_flight;
    in_flight = (async () => {
      // The abort controller exists BEFORE the first await: a Stop that lands this early must still cut the
      // run short — a pre-flight path (locks, blob reads) that outlives the service's stop is a leaked
      // model call. The guard below then skips the spawn on a signal that is already aborted.
      const ac = new AbortController();
      current_abort = ac;
      // The call's result outlives the try block for the failure paths: whatever went wrong AFTER the
      // spawn, the tokens are already spent and must land in the day envelope (RecordSpend_ below).
      let call_out = null;
      let call_phase = null;
      try {
        if (!idle_gate()) return { deferred: "wake-in-flight" };
        const now_iso = now();
        const now_ms = Date.parse(now_iso);
        const p = projection.Get();
        if (BudgetExhausted_(p, now_ms)) return { deferred: "budget" };

        const items = DigestDueItems(p, cfg, { blob_size });
        if (items.length === 0) return { deferred: "nothing-due" };
        const item = items[0];

        // Phase 1 — the STRUCTURED snapshot under the request's lock, no blob reads inside (锁里只读投影、只写
        // 事件): entries ride as hashes + positions; the texts come below, outside every lock.
        const snap = await locks.TryWithRequest(item.request_id, () => {
          const fresh = projection.Get();
          const r = fresh.requests[item.request_id];
          if (r == null || TERMINAL(r.state)) return null; // gone since the scan
          if ((r.digest?.version ?? 0) !== item.version) return null; // another digest already folded
          const covers = r.digest?.covers_position ?? null;
          const entries = (r.thread ?? [])
            .filter((e) => DIGESTED_KINDS.has(e.kind) && (covers == null ? true : e.position != null && GreaterPosition(e.position, covers)))
            .filter((e) => e.position != null)
            .map((e) => ({ kind: e.kind, at: e.ts, position: e.position, hash: OF_ENTRY(e) }));
          if (entries.length === 0) return null;
          return {
            version: item.version,
            prev_hash: r.digest?.hash ?? null,
            entries,
            covers_position: entries.at(-1).position, // the thread is append-ordered: the last is the highest
          };
        });
        if (snap == null) return { deferred: "stale" };
        if (ac.signal.aborted) {
          return { request_id: item.request_id, status: "aborted", reason: "cut short by the service's stop" };
        }

        const prev_digest = snap.prev_hash != null ? read_blob(snap.prev_hash) : null;
        const entries = snap.entries.map((e) => {
          const text = typeof e.hash === "string" && e.hash !== "" ? read_blob(e.hash) : null;
          return { kind: e.kind, at: e.at, text: text ?? "(the entry text is unreadable)" };
        });
        const words = AssembleDigestMessage({ prev_digest, entries, prompt, now: now_iso });

        // Phase 2 — the call, outside every lock (it runs for minutes; the sweep must keep serving). The
        // last prompt/stream live under the isolated HOME — one digester at a time, the next run overwrites.
        PrepareHome_();
        const prompt_file = join(paths.home, ".claude", "digest-prompt.md");
        const stream_file = join(paths.home, ".claude", "digest-stream.jsonl");
        writeFileSync(prompt_file, words.system_prompt);
        call_phase = `digest:${item.request_id}`;
        const args = [
          "-p", "--verbose", "--output-format", "stream-json",
          "--setting-sources", "",
          "--no-session-persistence",
          "--system-prompt-file", prompt_file,
          "--tools", "", // NO tools, NO mcp-config: the digester gets plain text and answers with plain text (§4.12)
          "--max-turns", String(budget.max_rounds),
          "--max-budget-usd", String(budget.max_cost_usd),
        ];
        const out = await run({
          command: cli_path,
          args_prefix: cli_prefix,
          args,
          env: BuildStepEnv({
            home: paths.home,
            provider_env: provider_env(),
            model: RunnerModelNow_(cfg, agent_config),
            effort,
            base_env,
            platform,
            task_id: `digest:${item.request_id}`,
            call: `standby:${Agent_().name}:digest:${item.request_id}`,
          }),
          cwd: paths.home, // no repository directory: the digester never reads code (§4.6)
          prompt: words.user_message,
          wall_ms: budget.wall_ms,
          stream_file,
          signal: ac.signal,
        });
        call_out = out;
        current_abort = null;
        if (out?.aborted) {
          RecordSpend_(out, call_phase);
          return { request_id: item.request_id, status: "aborted", reason: "cut short by the service's stop" };
        }

        const text = (Array.isArray(out?.texts) ? out.texts : []).at(-1)?.trim() ?? "";
        const outcome = ClassifyStepOutcome({ ...out, usable: text !== "", now_ms });
        if (outcome.class !== "ok") {
          RecordSpend_(out, call_phase);
          return { request_id: item.request_id, status: "failed", reason: String(outcome.reason ?? "no usable digest text").slice(0, 200) };
        }
        let hash = null;
        try { hash = WriteBlob(paths, text); } catch { hash = null; } // 发射侧永不连累主路径: an fs fault drops the digest, never the loop
        if (hash == null) {
          RecordSpend_(out, call_phase);
          return { request_id: item.request_id, status: "failed", reason: "the digest blob could not be written" };
        }

        // Phase 3 — record under the lock, re-checked: the same state and the same digest version the call
        // was made for (a crash-reboot's earlier digest or a raced record would otherwise double-merge).
        const version = snap.version + 1;
        const recorded = await locks.TryWithRequest(item.request_id, () => {
          const fresh = projection.Get();
          const r = fresh.requests[item.request_id];
          if (r == null || TERMINAL(r.state)) return "gone";
          if ((r.digest?.version ?? 0) !== snap.version) return "stale-version";
          const res = log.Append(`digest:${item.request_id}:v${version}`, [
            {
              type: "thread_digest_recorded",
              request_id: item.request_id,
              digest: hash,
              version,
              covers_position: snap.covers_position,
              ...(typeof out?.cost_usd === "number" && Number.isFinite(out.cost_usd) && out.cost_usd >= 0 ? { cost_usd: out.cost_usd } : {}),
            },
          ]);
          if (res.appended > 0) projection.Apply(res.events.map((e) => ({ ...e, segment: res.segment })));
          return res.appended > 0 ? "recorded" : "replayed";
        });
        if (recorded !== "recorded" && recorded !== "replayed") {
          RecordSpend_(out, call_phase);
          return { request_id: item.request_id, status: "failed", reason: recorded };
        }
        return { request_id: item.request_id, status: "digested", version, recorded };
      } catch (e) {
        // A digest failure is its own business (兜底不靠模型): a benign report, no event, never a throw
        // into the tick — 一条摘要失败永不连累调度. The ONE thing that still lands is the call's spend.
        RecordSpend_(call_out, call_phase);
        return { status: "failed", reason: String(e?.message ?? e).slice(0, 200) };
      }
    })().finally(() => {
      in_flight = null;
      current_abort = null;
    });
    return in_flight;
  }

  return {
    RunOne,
    /** The same cadence the wakes loop uses (§4.5 周期扫描代替计时器): re-checks every interval when idle. */
    Start(interval_ms = cfg.sweep_interval_ms) {
      if (timer != null) return timer;
      timer = setInterval(() => {
        if (idle_gate() && in_flight == null) RunOne();
      }, interval_ms);
      if (typeof timer.unref === "function") timer.unref();
      return timer;
    },
    /** Stop the cadence and cut the in-flight call short (the service's bounded stop, §4.14). */
    Stop() {
      if (timer != null) {
        clearInterval(timer);
        timer = null;
      }
      current_abort?.abort();
    },
  };
}