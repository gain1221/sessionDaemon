// web/server/services/standby-consolidate.mjs
//
// Memory consolidation (§4.10 整理, plan m3-t7): the third of the three model calls the standby service
// arranges (design 「待命服务不调模型,只安排三类模型调用」 — 协调者唤醒、线程摘要、记忆的抽取与整理).
// It runs daily (or when candidates have piled up) while idle.
//
// What consolidation may do: operations OVER ENTRY IDS ONLY — merge several standing PREFERENCES into one
// (the merged text keeps every origin's attribution), mark a preference expired, or keep it. Decisions,
// corrections and owner-confirmed project lessons are the owner's kinds — any op that touches them is
// voided (只有主人能动). The server re-checks every op against the CURRENT entries before executing
// (执行后再核对来源): an op whose source drifted since the model saw it is voided, one bad op never
// voids the others. A run cuts the next memory version (versions/<n>/ via SnapshotMemoryVersion) and
// returns DiffMemorySnapshots(prev, next) — the 差异 the next digest's summary picks up (§4.10 差异进摘要;
// the digest hook recomputes the same diff from the snapshots on disk, no extra state).
//
// Preference decay rides the "used" accounting this module also owns (§4.10 衰减, 90 days):
// MemoryUseEvents turns a wake's usage records into memory_used events; the fold re-clocks last_used
// only for context "message" (full text entered the wake's user message) or "read" (memory_read
// returned it) — an index line alone is not a use. Expired_/IndexEntries render the decay (m3-t5); a
// consolidation run offers the model the standing preferences, the unused ones describable as 标过期.
//
// The sweep's `consolidate` hook slot is the wire point (standby-sweep calls the hooks with the
// projection; the loader wires this runner there in production, m3-t9 — same slot as digest/extract).
// No request locks inside: consolidation manages GLOBAL memory, not one request's state — the runner's
// single-flight, the deterministic batch key and the per-op source re-check at commit are its
// discipline. The call rides the shared day envelope like extraction (§4.16 含整理).

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

import { BuildStepEnv } from "./long-task-isolation.mjs";
import { RunStepProcess } from "./long-task-step-runner.mjs";
import { ClassifyStepOutcome } from "./long-task-errors.mjs";
import { IsValidBlobHash, WriteBlob } from "./standby-blobs.mjs";
import {
  DiffMemorySnapshots,
  IndexEntries,
  ListMemorySnapshots,
  MEMORY_MAX_ENTRY_BYTES,
  ReadMemorySnapshot,
  SearchEntries,
  SnapshotMemoryVersion,
} from "./standby-memory.mjs";
import { ConsolidatePromptText, ConsolidateSchemaJson } from "./standby-prompts.mjs";
import { NewMemoryEntryId, LiveAgentConfig, RunnerModelNow_ } from "./standby-paths.mjs";
import { DayOfUtc_ } from "./standby-paths.mjs";


// ---- the "used" accounting (§4.10 衰减) ----------------------------------------------------------------------

/**
 * The memory_used events for one wake's usage records. A record is {entry_id, context} — context
 * "message" (the entry's full text went into the wake's user message) or "read" (memory_read returned
 * it). An "index" record is the entry appearing as an index line only — NOT a use, it yields no event
 * (只在常驻索引里占一行不算). One event per entry, the strongest context wins ("message" over "read");
 * the fold re-clocks last_used from the envelope's clock, so the events carry nothing else. Pure;
 * unknown contexts fail fast — the caller hands the wake report's records straight in.
 */
export function MemoryUseEvents(uses) {
  if (!Array.isArray(uses)) throw new Error("uses must be an array");
  const kept = new Map();
  for (const u of uses) {
    if (u == null || typeof u.entry_id !== "string" || u.entry_id === "") throw new Error("a use must carry an entry_id");
    if (u.context !== "message" && u.context !== "read" && u.context !== "index") {
      throw new Error(`unknown use context ${JSON.stringify(u.context)}`);
    }
    if (u.context === "index") continue;
    const prev = kept.get(u.entry_id);
    if (prev == null || (prev === "read" && u.context === "message")) kept.set(u.entry_id, u.context);
  }
  return [...kept.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([entry_id, context]) => ({ type: "memory_used", entry_id, context }));
}

/**
 * One finished wake's usage records, shaped straight off its report: the compose's `memory_used` (full
 * text into the wake's user message, context "message") plus the staged read ledger's memory_read and
 * memory_search hits (the entries the wake actually saw, context "read"). Malformed records — a
 * non-string id, an unknown tool — are DROPPED, never an error: a malformed report fails the wake
 * (§4.6), it must never fault the outcome recording. Pure.
 */
export function WakeMemoryUses(report) {
  const uses = [];
  if (Array.isArray(report?.memory_used)) {
    for (const id of report.memory_used) {
      if (typeof id === "string" && id !== "") uses.push({ entry_id: id, context: "message" });
    }
  }
  if (Array.isArray(report?.reads)) {
    for (const rd of report.reads) {
      if (rd?.tool !== "memory_read" && rd?.tool !== "memory_search") continue;
      if (!Array.isArray(rd.entry_ids)) continue;
      for (const id of rd.entry_ids) {
        if (typeof id === "string" && id !== "") uses.push({ entry_id: id, context: "read" });
      }
    }
  }
  return MemoryUseEvents(uses);
}

// ---- the due scan -----------------------------------------------------------------------------------------------

/**
 * The standing preference records consolidation manages — the live index's preference rows, newest touch
 * first (m3-t5's IndexEntries contract: not deleted/rejected, not time-decayed or flagged expired).
 */
export function ConsolidatablePreferences(entries, now_ms) {
  return IndexEntries(entries, now_ms).filter((e) => e.type === "preference");
}

/**
 * The due scan (§4.10 每天一次,或候选攒够时): at most one global item. Due when standing preferences
 * exist AND (a) memory was never consolidated, (b) a new UTC day rolled since the last run, or (c) the
 * standing count grew by at least min_candidates past the last run's post-op anchor (candidates piled
 * up). Pure over the projection + wall clock; the runner's fingerprint batch key keeps re-runs
 * idempotent. min_candidates falls back to cfg.memory.consolidate_min_candidates' default — the runner
 * passes the configured value through.
 */
export function ConsolidateDueItems(p, now_ms, min_candidates = 4) {
  const prefs = ConsolidatablePreferences(p?.memory?.entries ?? {}, now_ms);
  if (prefs.length === 0) return null;
  const anchor = p.memory?.consolidated_at;
  if (anchor == null) return { reason: "never consolidated", prefs: prefs.length };
  const anchor_ms = Date.parse(anchor);
  let reason = null;
  if (Number.isNaN(anchor_ms) || DayOfUtc_(now_ms) !== DayOfUtc_(anchor_ms)) {
    reason = "a new day";
  } else {
    const since = p.memory?.consolidated_standing;
    if (Number.isInteger(since) && prefs.length - since >= min_candidates) reason = "candidates piled up";
  }
  if (reason == null) return null;
  return { reason, prefs: prefs.length };
}

// ---- the model's window ------------------------------------------------------------------------------------------

/**
 * The message the consolidation call sees: numbered standing preference rows — full text for the entries
 * the caller read, slim rows (id + provenance + last use, no text) for the rest. The numbering is what
 * the model answers with; slim rows are expirable/keepable but never merge sources (the vet enforces).
 * Same shape as AssembleExtractionMessage: {system_prompt, user_message}.
 */
export function AssembleConsolidateMessage({ entries = [], prompt = ConsolidatePromptText(), now = null }) {
  const full = [];
  const slim = [];
  let n = 0;
  for (const e of entries ?? []) {
    if (e == null || typeof e.entry_id !== "string" || e.entry_id === "") throw new Error("a consolidation row must carry an entry_id");
    n += 1;
    const used = typeof e.last_used === "string" ? e.last_used.slice(0, 10) : null;
    const line = `${n}. ${e.entry_id} — 说话人 ${String(e.speaker ?? "?")}${used != null ? `,上次用到: ${used}` : ",从未被用到"}`;
    if (typeof e.text === "string" && e.text !== "") {
      full.push(`${line}\n${e.text}`);
    } else {
      slim.push(line);
    }
  }
  const lines = [];
  if (typeof now === "string" && now !== "") lines.push(`时间: ${now}`);
  lines.push(
    "以下是长期记忆里当前的偏好条目。你只能对下面的条目编号下操作(merge / expire / keep);决定、更正与主人确认过的项目经验不在列表里,永远不要动它们。",
  );
  if (full.length > 0) {
    lines.push("附全文的条目:");
    for (const f of full) lines.push(f, "");
  }
  if (slim.length > 0) {
    lines.push("只列编号、未附全文的条目 —— 可以标过期或保留,不能作为合并的来源:");
    lines.push(slim.join("\n"));
  }
  lines.push("没事要改就回答空的 ops 列表。");
  return { system_prompt: prompt, user_message: lines.join("\n") };
}

/**
 * The structured summary's read shape (mirrors ExtractionSummaryOf_): {ops: [...]}. `result` is
 * out.result's structured_output; anything else is no summary — the runner treats it as a failed call.
 */
export function ConsolidationSummaryOf_(result) {
  const raw = result?.structured_output;
  let v = null;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  } else if (raw != null && typeof raw === "object") {
    v = raw;
  }
  if (v == null || !Array.isArray(v.ops)) return null;
  return v;
}

// ---- the vet (§4.10 服务端执行这些操作后再逐条核对来源,不符的操作作废) -------------------------------------

// The owner's kinds: consolidation may never touch them — only the owner changes or retires them
// (API or channel commands). Everything else the model could name must still be a standing preference.
const OWNER_KINDS_ = new Set(["decision", "correction"]);

/**
 * Each proposed op against the CURRENT entries. `snapshot` is the id → record map the model judged
 * ({content_hash, type, expire, deleted, confirmed} at prompt build); `entries` is the same shape NOW;
 * `allowed_merge` names the entries whose full text was actually shown (a Set of ids, or an object with
 * id → true) — merge may only name those. Returns {valid, voided, claimed} where voided carries the op
 * and the reason; one voided op never voids another, and a batch may not claim one id twice.
 */
export function VetConsolidateResult({ result, snapshot, entries, allowed_merge = null }) {
  const out = { valid: [], voided: [], claimed: new Set() };
  const ops = Array.isArray(result?.ops) ? result.ops : [];
  const void_ = (op, reason) => out.voided.push({ op, reason: String(reason).slice(0, 200) });
  for (const raw of ops) {
    const op = raw != null && typeof raw === "object" ? raw : null;
    const word = op?.op;
    if (op == null || (word !== "merge" && word !== "expire" && word !== "keep")) {
      void_(raw, "整理只接受 merge / expire / keep");
      continue;
    }
    const unique = [];
    let ids_ok = true;
    if (!Array.isArray(op.entry_ids) || op.entry_ids.length === 0) ids_ok = false;
    else {
      const seen = new Set();
      for (const id of op.entry_ids) {
        if (typeof id !== "string" || id === "" || seen.has(id)) {
          ids_ok = false;
          break;
        }
        seen.add(id);
        unique.push(id);
      }
    }
    if (!ids_ok) {
      void_(raw, `${word} 必须带不重复的条目编号`);
      continue;
    }
    const has_text = op.text != null && op.text !== "";
    if (word === "merge" && (unique.length < 2 || !(typeof op.text === "string" && op.text !== ""))) {
      void_(raw, "merge 需要至少两个条目并写出合并文本");
      continue;
    }
    if (word === "merge" && Buffer.byteLength(op.text, "utf8") > MEMORY_MAX_ENTRY_BYTES) {
      void_(raw, "合并文本超过条目上限");
      continue;
    }
    if (word !== "merge" && has_text) {
      void_(raw, "只有 merge 带文本");
      continue;
    }
    // The per-id gates: the owner's kinds refuse every op; a non-preference refuses too; then the
    // source re-check — the entry must stand NOW exactly as the model saw it (content, expiry, not
    // deleted); then the full-text rule and the one-claim-per-batch rule.
    let failed = false;
    for (const id of unique) {
      const fresh = entries?.[id] ?? null;
      if (fresh == null) {
        void_(raw, `条目 ${id} 已不存在 —— 操作作废(来源核对)`);
        failed = true;
        continue;
      }
      if (OWNER_KINDS_.has(fresh.type) || (fresh.type === "project_lesson" && fresh.confirmed === true)) {
        void_(raw, `条目 ${id} 是${fresh.type} —— 决定、更正与确认过的项目经验只有主人能动`);
        failed = true;
        continue;
      }
      if (fresh.type !== "preference") {
        void_(raw, `条目 ${id} 不是偏好 —— 整理只对偏好编号下操作`);
        failed = true;
        continue;
      }
      if (fresh.deleted === true || fresh.rejected === true || fresh.expire === true) {
        void_(raw, `条目 ${id} 已不在索引 —— 操作作废(来源核对)`);
        failed = true;
        continue;
      }
      const saw = snapshot?.[id] ?? null;
      const same = saw != null && saw.deleted !== true
        && saw.content_hash === fresh.content_hash && saw.expire === fresh.expire;
      if (!same) {
        void_(raw, `条目 ${id} 的来源已变化 —— 操作作废(来源核对)`);
        failed = true;
        continue;
      }
      if (word === "merge" && allowed_merge != null && !(allowed_merge instanceof Set ? allowed_merge.has(id) : allowed_merge[id] === true)) {
        void_(raw, `条目 ${id} 只给了编号未附全文 —— 不能作为合并来源`);
        failed = true;
        continue;
      }
      if (out.claimed.has(id)) {
        void_(raw, `条目 ${id} 已被同批的另一条操作占用`);
        failed = true;
        continue;
      }
    }
    if (failed) continue;
    for (const id of unique) out.claimed.add(id);
    out.valid.push(word === "merge" ? { op: word, entry_ids: unique, text: op.text } : { op: word, entry_ids: unique });
  }
  return out;
}

// ---- the event batch ---------------------------------------------------------------------------------------------

/**
 * The batch for the vetted ops (§4.10 只对编号下操作): a merge writes the NEW preference first (speaker =
 * the agent — stamped, never the model's word; source = {merged_from: [...]} — the trace BACK to the
 * owner's words the merge requirement pins), then retires each original (change "merge": out of the
 * index, still retrievable, pointing at its successor); an expire writes change "expire"; a keep writes
 * nothing — the run's memory_consolidation event records the decision. The caller owns the memory_used-
 * free commit (one batch, one key) and the pre-written blobs (content_hashes, index-aligned with ops —
 * the same commit discipline as the extractor). The caller pushes memory_consolidation itself: it needs
 * the version and the post-op standing count, which only the run knows.
 */
export function ConsolidateOpEvents({ ops, by, content_hashes, mint = null }) {
  if (!Array.isArray(ops)) throw new Error("ops must be an array");
  const make = mint ?? (() => NewMemoryEntryId());
  const events = [];
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o?.op === "merge") {
      const merged_id = make();
      const hash = content_hashes?.[i] ?? null;
      if (!IsValidBlobHash(hash)) throw new Error(`merge ${i} is missing its blob hash`);
      events.push({
        type: "memory_entry_added",
        entry_id: merged_id,
        kind: "preference",
        speaker: by,
        content_hash: hash,
        source: { merged_from: [...o.entry_ids] },
        confirmed: false, // auto-written, owner-visible (§4.10 自动写入、事后可见)
      });
      for (const id of o.entry_ids) {
        events.push({ type: "memory_entry_changed", entry_id: id, by, change: "merge", merged_into: merged_id });
      }
    } else if (o?.op === "expire") {
      for (const id of o.entry_ids) {
        events.push({ type: "memory_entry_changed", entry_id: id, by, change: "expire" });
      }
    }
    // keep: no events — the decision lives in the run's memory_consolidation ops.
  }
  return events;
}

// ---- the runner ---------------------------------------------------------------------------------------------------

/**
 * The consolidation runner — the same shape and disciplines as CreateStandbyExtract (idle gate, shared
 * day-envelope budget, single-flight, deterministic batch key, model call outside every lock, blobs
 * pre-written, one commit; Start/Stop for a bounded cadence). No request locks: the memory is global,
 * and the per-op source re-check at commit is the consistency mechanism instead.
 */
export function CreateStandbyConsolidate({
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
  prompt = ConsolidatePromptText(),
  schema = ConsolidateSchemaJson(),
  read_blob,
  idle_gate = () => true,
  make_id = null,
}) {
  // Wiring bugs fail FAST at build time — a consolidator that silently never ran would only surface as
  // a memory that never consolidates (§4.13 的系统级排障).
  if (log == null || log.Append == null) throw new Error("standby consolidate: log is required");
  if (projection == null || projection.Get == null) throw new Error("standby consolidate: projection is required");
  if (cfg == null) throw new Error("standby consolidate: cfg is required");
  if (paths == null) throw new Error("standby consolidate: paths are required");
  if (typeof cli_path !== "string" || cli_path === "") throw new Error("standby consolidate: cli_path is required");
  if (typeof read_blob !== "function") throw new Error("standby consolidate: read_blob is required");
  if (typeof schema !== "string" || schema === "") throw new Error("standby consolidate: schema must be the JSON string");

  // The live agent config as one getter — the loader-getter-or-value rule is LiveAgentConfig's own, and the
  // model resolution over it is RunnerModelNow_'s (standby-paths): neither is this service's to repeat.
  const Agent_ = () => LiveAgentConfig(agent_config);
  const effort = cfg.coordinator?.effort ?? "low";
  const budget = cfg.wake;
  const min_candidates = Number(cfg.memory?.consolidate_min_candidates ?? 4);
  const max_full_text = Number(cfg.memory?.consolidate_max_entries ?? 24);
  // The owner email that stamps every op's `by` is resolved at CALL time (OpOwnerEmail_ below — the config is
  // live: owner_changed can replace the owner while this service lives, and the model and the call name are
  // already resolved per call; review 810 round 2). What stays here is the startup fast-fail on a config
  // without one — a misconfiguration the constructor rejects, not a per-run surprise.
  if (typeof Agent_()?.owner?.email !== "string" || Agent_()?.owner?.email === "") {
    throw new Error("standby consolidate: the agent's owner email is required (it stamps every op's by)");
  }
  // The email the ops are stamped with, read at the moment they are built — live, never frozen at
  // construction (an owner_changed mid-life would otherwise leave every later op attributed to the
  // previous owner). Missing here is a failed run (RunOne's catch reports it), never an op stamped null.
  const OpOwnerEmail_ = () => {
    const email = Agent_()?.owner?.email ?? null;
    if (typeof email !== "string" || email === "") {
      throw new Error("standby consolidate: the agent's owner email is required (it stamps every op's by)");
    }
    return email;
  };
  const mint = make_id ?? (() => NewMemoryEntryId(new Date(now())));

  let in_flight = null;
  let current_abort = null;
  let timer = null;

  function PrepareHome_() {
    rmSync(paths.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    mkdirSync(join(paths.home, ".claude"), { recursive: true });
    mkdirSync(join(paths.home, "tmp"), { recursive: true });
  }

  // The shared budget gate (§4.16 含整理): the SAME day envelope the wakes, the digest and the
  // extraction read — consolidation is the third spender on the coordinator's daily envelope.
  function BudgetExhausted_(p, now_ms) {
    return p.usage != null && p.usage.day === DayOfUtc_(now_ms)
      && (p.usage.cost_usd ?? 0) >= (cfg.coordinator?.cost_usd_per_day ?? Infinity);
  }

  // The standing set the model judges: the first max_full_text readable rows carry their full text, the
  // rest are slim rows. The snapshot pins what the model saw — the vet's source re-check compares against it.
  function Window_(p, now_ms) {
    const prefs = ConsolidatablePreferences(p.memory?.entries ?? {}, now_ms);
    const snapshot = {};
    const rows = [];
    const full_text = new Set();
    const unreadable = [];
    for (const e of prefs) {
      snapshot[e.entry_id] = {
        content_hash: e.content_hash,
        type: e.type,
        expire: e.expire === true,
        deleted: e.deleted === true,
        confirmed: e.confirmed === true,
      };
      const with_text = rows.length < max_full_text;
      // Slim rows never fetch their blob — a run must not fail because a row it did not even send is
      // unreadable; only the full-text window touches the blobs. An unreadable blob INSIDE the window
      // degrades that row to slim (id + provenance) instead of failing the run: a torn or missing blob
      // is deterministic, so a fail-closed window would re-read it every day and never consolidate
      // anything again. The model may keep or expire a slim row but never merges from text it did not
      // see (VetConsolidateResult's allowed_merge is full_text), and the run event names what was skipped.
      const text = with_text ? read_blob(e.content_hash) : null;
      if (text == null) {
        if (with_text) unreadable.push(e.entry_id);
        rows.push({ n: rows.length + 1, entry_id: e.entry_id, speaker: e.speaker, last_used: e.last_used ?? null });
        continue;
      }
      rows.push({ n: rows.length + 1, entry_id: e.entry_id, speaker: e.speaker, last_used: e.last_used ?? null, text });
      full_text.add(e.entry_id);
    }
    return { prefs, snapshot, rows, full_text, unreadable };
  }

  // The call's cost, event-shaped only when it is a finite non-negative number (the digest's same rule).
  function CostOf_(out) {
    return typeof out?.cost_usd === "number" && Number.isFinite(out.cost_usd) && out.cost_usd >= 0
      ? { cost_usd: out.cost_usd }
      : {};
  }

  // A failed or aborted call still spent real tokens. The day envelope is the budget gate's ONLY input
  // (§4.16), so its spend lands as its own one-event batch — a failure has no memory_consolidation event
  // to ride (writing one would anchor the due scan on a failed day), and the key must not collide with
  // the fingerprint batch key. Never masks the real failure.
  function RecordSpend_(out) {
    const cost = CostOf_(out);
    if (typeof cost.cost_usd !== "number" || cost.cost_usd <= 0) return;
    try {
      const call = "consolidate";
      const r = log.Append(`spend:${call}:${now()}`, [{ type: "model_spend_recorded", call, cost_usd: cost.cost_usd }]);
      if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
    } catch { /* 记账永不连累主路径 */ }
  }

  function RunOne() {
    if (in_flight != null) return in_flight;
    in_flight = (async () => {
      const ac = new AbortController();
      current_abort = ac;
      // The call's result outlives the try block for the failure paths: whatever went wrong AFTER the
      // spawn, the tokens are already spent and must land in the day envelope (RecordSpend_ below).
      let call_out = null;
      try {
        if (!idle_gate()) return { deferred: "wake-in-flight" };
        const now_iso = now();
        const now_ms = Date.parse(now_iso);
        const p = projection.Get();
        if (BudgetExhausted_(p, now_ms)) return { deferred: "budget" };

        const due = ConsolidateDueItems(p, now_ms, min_candidates);
        if (due == null) return { deferred: "nothing-due" };

        // Phase 1 — the snapshot and the texts, read here (single-flight + fingerprint key are the
        // gates; the request locks do not apply to global memory). Text is read OUTSIDE every lock the
        // same as the extractor — the model call below is the only thing a blob read precedes.
        const cut = Window_(p, now_ms);
        if (ac.signal.aborted) return { status: "aborted", reason: "cut short by the service's stop" };

        // The same standing set → the same batch key: a crash re-run replays to nothing, and a same-day
        // set that grew (new extractions) gets its own second run via the candidate trigger.
        const fingerprint = createHash("sha256")
          .update(cut.prefs.map((e) => `${e.entry_id}:${e.content_hash}`).join("\n"))
          .digest("hex")
          .slice(0, 16);
        const batch_key = `consolidate:${DayOfUtc_(now_ms)}:${fingerprint}`;

        const words = AssembleConsolidateMessage({ entries: cut.rows, prompt, now: now_iso });

        // Phase 2 — the call, outside every lock. The last prompt/stream live under the isolated HOME.
        PrepareHome_();
        const prompt_file = join(paths.home, ".claude", "consolidate-prompt.md");
        const stream_file = join(paths.home, ".claude", "consolidate-stream.jsonl");
        writeFileSync(prompt_file, words.system_prompt);
        const args = [
          "-p", "--verbose", "--output-format", "stream-json",
          "--setting-sources", "",
          "--no-session-persistence",
          "--system-prompt-file", prompt_file,
          "--tools", "", // NO tools, NO mcp-config: the consolidator proposes, the server holds the pens (§4.10)
          "--json-schema", schema,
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
            task_id: "consolidate",
            call: `standby:${Agent_().name}:consolidate`,
          }),
          cwd: paths.home, // no repository directory: the consolidator never reads code (§4.6)
          prompt: words.user_message,
          wall_ms: budget.wall_ms,
          stream_file,
          signal: ac.signal,
        });
        call_out = out;
        current_abort = null;
        if (out?.aborted) {
          RecordSpend_(out);
          return { status: "aborted", reason: "cut short by the service's stop" };
        }

        const summary = ConsolidationSummaryOf_(out?.result);
        const text = (Array.isArray(out?.texts) ? out.texts : []).at(-1)?.trim() ?? "";
        const outcome = ClassifyStepOutcome({ ...out, usable: summary != null && text !== "", now_ms });
        if (outcome.class !== "ok" || summary == null) {
          RecordSpend_(out);
          return { status: "failed", reason: String(outcome.reason ?? "no usable consolidation summary").slice(0, 200) };
        }
        // The schema's maxItems is the hard bound here too — a garbage run cannot flood the batch.
        const proposed = summary.ops.filter((o) => o != null && typeof o === "object").slice(0, 40);

        // The vet against the CURRENT entries: every op re-checked against its source after the call,
        // one bad op voided, the rest execute. `rejected` rides the map: the owner can reject an entry
        // while the call is in flight, and the vet's "已不在索引" gate must see it — a map without the
        // flag made that check dead.
        const fresh_p = projection.Get();
        const entries = {};
        for (const [id, e] of Object.entries(fresh_p.memory?.entries ?? {})) {
          entries[id] = {
            content_hash: e.content_hash,
            type: e.type,
            expire: e.expire === true,
            deleted: e.deleted === true,
            rejected: e.rejected === true,
            confirmed: e.confirmed === true,
          };
        }
        const vetted = VetConsolidateResult({ result: { ops: proposed }, snapshot: cut.snapshot, entries, allowed_merge: cut.full_text });

        // A merge's text lands in a blob BEFORE the commit (an orphaned blob from a crash is inert —
        // the same discipline as every text producer).
        const content_hashes = new Array(vetted.valid.length).fill(null);
        for (let i = 0; i < vetted.valid.length; i++) {
          const o = vetted.valid[i];
          if (o.op !== "merge") continue;
          try {
            content_hashes[i] = WriteBlob(paths, o.text);
          } catch {
            RecordSpend_(out);
            return { status: "failed", reason: "a merged entry blob could not be written" };
          }
        }
        const events = vetted.valid.length > 0
          ? ConsolidateOpEvents({ ops: vetted.valid, by: OpOwnerEmail_(), content_hashes, mint })
          : []; // an all-voided (or empty) answer: the anchor event below is the whole batch

        // The version — strictly NEW on disk, never a rewrite of a cut version (a rollback may have
        // moved p.memory.version backwards; the disk is the truth). Only merge/expire MOVED entries,
        // so only they advance the version; a keep-only (or ops-less) run records the CURRENT version:
        // it is an anchor, not a cut.
        const moved_entries = vetted.valid.some((o) => o.op === "merge" || o.op === "expire");
        const disk_versions = ListMemorySnapshots(paths);
        const disk_max = disk_versions.length > 0 ? Math.max(...disk_versions) : 0;
        const current_version = Number.isInteger(p.memory?.version) && p.memory.version >= 1 ? p.memory.version : Math.max(disk_max, 1);
        const version = moved_entries ? disk_max + 1 : current_version;

        // The post-op standing count — the due scan's growth anchor; deterministic from the ops.
        let standing_after = cut.prefs.length;
        for (const o of vetted.valid) {
          if (o.op === "merge") standing_after -= o.entry_ids.length - 1;
          if (o.op === "expire") standing_after -= o.entry_ids.length;
        }

        events.push({
          type: "memory_consolidation",
          ops: vetted.valid,
          version,
          standing: standing_after,
          ...(cut.unreadable.length > 0 ? { unreadable: cut.unreadable } : {}),
          ...CostOf_(out),
        });

        // Phase 3 — one batch, one key: a crash replay appends nothing (the earlier attempt's entries
        // and anchors are already in the projection).
        const r = log.Append(batch_key, events);
        if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));

        // The version cut + the diff for the next digest (§4.10 差异进摘要 — the digest hook recomputes
        // the same pair from the snapshots on disk). Only a run that moved entries cuts a version; a cut
        // failure degrades the report, never the commit — the events above are the truth.
        let snapshot_cut = false;
        let diff = null;
        let cut_error = null;
        if (moved_entries) {
          try {
            SnapshotMemoryVersion(paths, {
              version,
              at: now_iso,
              // The SEARCH set, never the raw entry map (SnapshotMemoryVersion's contract): an entry the
              // owner deleted or rejected before this cut is not part of the version — otherwise a later
              // rollback to it would resurrect content that was already gone when the version was taken.
              entries: SearchEntries(projection.Get().memory?.entries ?? {}),
              resolve_text: read_blob,
            });
            snapshot_cut = true;
            const prev_v = ListMemorySnapshots(paths).filter((v) => v < version).at(-1) ?? null;
            diff = DiffMemorySnapshots(
              prev_v != null ? ReadMemorySnapshot(paths, prev_v) : null,
              ReadMemorySnapshot(paths, version),
            );
          } catch (err) {
            cut_error = String(err?.message ?? err).slice(0, 200);
          }
        }

        return {
          status: "consolidated",
          version,
          seen: cut.prefs.length,
          merged: vetted.valid.filter((o) => o.op === "merge").length,
          expired: vetted.valid.filter((o) => o.op === "expire").length,
          kept: vetted.valid.filter((o) => o.op === "keep").length,
          voided: vetted.voided.map((v) => ({ op: v.op?.op ?? null, reason: v.reason })),
          ...(diff != null ? { diff } : {}),
          snapshot_cut,
          ...(cut_error != null ? { cut_error } : {}),
          recorded: r.appended > 0 ? "recorded" : "replayed",
        };
      } catch (e) {
        // A consolidation failure is its own business (兜底不靠模型): a benign report, no event, never
        // a throw into the tick — the anchor holds and the next scan re-offers the same set. The ONE
        // thing that still lands is the call's spend: it was real money whatever threw afterwards.
        RecordSpend_(call_out);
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
    /** The idle cadence (周期扫描代替计时器): re-checks every interval when idle. */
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