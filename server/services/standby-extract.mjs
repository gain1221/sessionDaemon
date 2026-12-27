// web/server/services/standby-extract.mjs
//
// The idle memory extractor (spec §4.10 写路径, plan m3-t6): the class of model calls that MINES the
// thread for long-term memory while nothing is happening — never on a wake's critical path. One
// plain-text `sessionDae -p` call per SPEAKER, NO tools, a fixed system prompt (ExtractionPromptText,
// byte-stable for eval replays), an input that is ONLY that speaker's own words since their last
// extraction — quotation lines and everything else from other people removed, with the offsets the
// verbatim copy needs retained server-side.
//
// The division of trust (§4.10 防投毒), end to end:
//   * the call proposes {type, message, range, text?} — for decisions/corrections ONLY a message number
//     and a character range (never a text: the SERVER copies those characters from the person's own
//     message, and the call cannot attribute — the speaker is stamped server-side, the prompt never
//     names identity);
//   * the server vets every candidate against the words shown: the range must sit inside one message's
//     shown text and span no removed quotation (an original-span that jumps over dropped quote lines
//     covers someone else's words → the candidate goes to quarantine, §4.10 来自外部内容的候选进隔离区);
//     decisions/corrections pass only on the OWNER's run; preferences pass on anyone's own run; secrets
//     and control characters are filtered out entirely (§4.10 同 Copilot);
//   * vetted candidates ride memory_entry_added (confirmed false — the owner's edits and the rollback
//     can delete or restore them, m3-t5), quarantined ones ride memory_quarantined, and the fold's
//     per-speaker cursor advances on memory_extraction_run WHATEVER the call proposed — a garbage
//     proposal advances the cursor like an empty one (the increment was offered, the next run's
//     increment starts after it).
//
// The disciplines mirror the digester's (m2-t6):
//   * 空闲时 — the runner refuses to run while a wake is in flight (`idle_gate`); one call at a time.
//   * 锁里只读投影 — phase 1 re-derives the speaker's increment under the request's lock; blobs are read
//     and the model runs OUTSIDE every lock; phase 3 appends ONE batch (memory entry logs are global, the
//     batch key `extract:<request>:<speaker>:<through>` makes a crash replay a no-op, and a source
//     dedupe keeps a post-crash retry from double-writing an entry that already landed).
//   * 兜底不靠模型 — every TRANSIENT failure class (timeout, API error, garbage output, fs faults) returns
//     a benign report and records NOTHING: the cursor holds, the next scan re-offers the same increment.
//     The one exception is a message blob that will not read: that failure is deterministic (a retry reads
//     the same null), so the message is skipped, its hash rides memory_extraction_run's `unreadable`, and
//     the cursor passes it — otherwise this request's extraction wedges forever and, being biggest-backlog
//     first in the due set, starves every other request's.
//   * 共享预算 — the call's cost rides memory_extraction_run and rolls into the agent's own day envelope
//     (§4.16 含记忆的抽取、整理): one counter, one gate, no free-spending path.
//
// The candidates and their dispositions land in proposed.jsonl (m3-t5's helper) as two-line pairs —
// the raw proposal first (durable even if the writes below crash), the vet's disposition second — and
// quarantine.jsonl carries the quarantined candidates for the owner's review.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BuildStepEnv } from "./long-task-isolation.mjs";
import { RunStepProcess } from "./long-task-step-runner.mjs";
import { ClassifyStepOutcome } from "./long-task-errors.mjs";
import { TERMINAL_REQUEST_STATES } from "./standby-events.mjs";
import { WriteBlob } from "./standby-blobs.mjs";
import { AppendMemoryLedger, MEMORY_MAX_ENTRY_BYTES } from "./standby-memory.mjs";
import { ExtractionPromptText, ExtractionSchemaJson } from "./standby-prompts.mjs";
import { GreaterPosition } from "./standby-state.mjs";
import { NewMemoryEntryId, AuthorIsOwner_, LiveAgentConfig, RunnerModelNow_ } from "./standby-paths.mjs";
import { DayOfUtc_ } from "./standby-paths.mjs";

const TERMINAL = (s) => TERMINAL_REQUEST_STATES.has(s);

// ---- quotation removal + the verbatim offset map ----------------------------------------------------------

/**
 * The extraction input's quote removal, WITH the offsets the verbatim copy needs (§4.10 文字由服务端
 * 原样复制). The line rules are the repo's one implementation of 引文不算 (standby-commands' OwnLines
 * and the context composer's quoted fence): a blockquote (`>` after leading whitespace) and an
 * email-quotation separator (`On ... wrote:`) are NOT the author's words. A blockquote drops its own
 * line; an email separator drops itself AND everything after — it opens the quoted tail, so no stretch
 * of own words comes after it (OwnLines achieves the same strictness by disqualifying the whole text on
 * the separator's removal; the strip maps that outcome onto the offsets — after the separator there is
 * nothing to copy). `stripped[i]` is `original[map[i]]`: kept lines ride their exact characters AND
 * their exact line endings, dropped lines contribute nothing — so within a kept stretch the map
 * advances by 1, and across a dropped line it JUMPS. That jump is the signal the vet reads: a range
 * whose map crosses a jump covers quoted words and is refused (the junction case, §4.10
 * 主人自己写的、非引文的部分).
 */
export function StripQuoted(text) {
  const src = String(text ?? "");
  let stripped = "";
  const map = [];
  let at = 0;
  while (at < src.length) {
    const nl = src.indexOf("\n", at);
    const end = nl === -1 ? src.length : nl;
    const line = src.slice(at, end);
    // The check runs on the same shape OwnLines sees (split(/\r?\n/) drops the \r, the leading
    // whitespace strip is identical): a quote decision here can never drift from the command parser's.
    const check = line.replace(/\r+$/, "").replace(/^[ \t]*/, "");
    if (check.startsWith(">")) {
      at = nl === -1 ? src.length : nl + 1; // dropped whole — its line ending too
      continue;
    }
    if (/^On .+wrote:$/i.test(check)) return { stripped, map }; // the quoted tail starts here — stop
    const kept_end = nl === -1 ? end : nl + 1; // the kept stretch carries the exact ending
    for (let i = at; i < kept_end; i++) {
      stripped += src[i];
      map.push(i);
    }
    at = kept_end;
  }
  return { stripped, map };
}

// ---- the filters (§4.10 过滤掉像密钥与含模型控制符的条目, 同 Copilot) ------------------------------------

// FORMAT patterns only — a decision legitimately ABOUT keys ("never commit api keys") must survive; a
// key-SHAPED value must not. PEM private keys plus the well-known token families.
const SECRET_PATTERNS = [
  /-{5}BEGIN [A-Z0-9 ]+PRIVATE KEY-{5}/,
  /\bghp_[A-Za-z0-9]{30,}/,
  /\b(?:sk-ant-|sk-)[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}/, // JWT shape
];
export function LooksLikeSecret(text) {
  const s = String(text ?? "");
  return SECRET_PATTERNS.some((re) => re.test(s));
}

// C0 controls except \t \n \r, plus DEL — the class that can steer a reader (ANSI escapes, bidi
// overrides, NUL). Newlines are natural in a decision; these never are.
export function ContainsControlChars(text) {
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(String(text ?? ""));
}

// ---- the due set (pure) ------------------------------------------------------------------------------------

/**
 * The extractor's due set — a pure function of the projection: every OPEN request's per-speaker
 * increments, i.e. the person_message entries (their own channel-vetted words; relayed 转述 messages
 * never spawn memory, §4.10 API 来的话) whose position sits past that speaker's extraction cursor.
 * Items are {request_id, speaker, count} — the BIGGEST backlog first; the actual increment is
 * re-derived under the request's lock at run time, never trusted from here.
 */
export function ExtractDueItems(p) {
  const items = [];
  for (const r of Object.values(p.requests ?? {})) {
    if (TERMINAL(r.state)) continue;
    const by = new Map();
    for (const e of r.thread ?? []) {
      if (e.kind !== "person_message" || e.relayed === true || e.position == null) continue;
      if (typeof e.text !== "string" || e.text === "") continue;
      const key = String(e.author);
      const prev = r.memory_extracted?.[key] ?? null;
      if (prev != null && !GreaterPosition(e.position, prev)) continue;
      by.set(key, (by.get(key) ?? 0) + 1);
    }
    for (const [speaker, count] of by) items.push({ request_id: r.request_id, speaker, count });
  }
  items.sort((a, b) => b.count - a.count || String(a.request_id).localeCompare(String(b.request_id)));
  return items;
}

// ---- the call's words (pure, byte-stable) -------------------------------------------------------------------

/**
 * The extractor call's input (pure): the ONE speaker's shown messages, numbered 1..N oldest first —
 * ALREADY stripped by the caller (this function renders, never decides). The speaker is not named:
 * the vet stamps provenance, the model never learns it (防投毒).
 */
export function AssembleExtractionMessage({ entries = [], prompt = ExtractionPromptText(), now = null }) {
  const lines = [];
  if (typeof now === "string" && now !== "") lines.push(`Now: ${now}`);
  lines.push(`A person's own messages from a request thread, oldest first — quotation lines are already removed:`);
  entries.forEach((e, i) => {
    lines.push(`[${i + 1}] ${e.text}`);
    lines.push("");
  });
  return { system_prompt: prompt, user_message: lines.join("\n") };
}

// The structured summary's read shape — the SAME split the coordinator's SummaryOf_ pins (the enforced
// ending lands in the result message's structured_output field): {candidates: [...]}. `result` is
// `out.result` — the closing run result, never the final text. Anything else is no summary.
export function ExtractionSummaryOf_(result) {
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
  if (v == null || !Array.isArray(v.candidates)) return null;
  return v;
}

// ---- the vet (§4.10 服务端逐条核对来源与类型) ----------------------------------------------------------------

const EXTRACTABLE_KINDS = new Set(["decision", "correction", "preference"]);
const Num_ = (v) => Number.isInteger(v);

/**
 * Every candidate against the words actually shown. `entries` are the shown window in order:
 * {n, request_id, position, hash, original, stripped, map}. Returns
 *   written     — {id, kind, text, source} to blob and record as memory_entry_added
 *   quarantined — {id, kind, message, range, reason, span} for quarantine + the ledger
 *   dropped     — {id, kind, reason} (secrets, control chars, bad shapes — filtered out, §4.10)
 * where `id` is minted via make_id(index) (tests: a deterministic script) and `text` for
 * decisions/corrections is the EXACT copy of the person's characters (原样复制), never the model's words.
 */
// Where a model's quote sits in one shown message (review fix, 2026-12-14): EVERY occurrence is tried and the first
// that does not span a dropped quotation wins (a clean later one beats an earlier junction); a quote written with
// "\n" also matches a message kept with "\r\n". When every occurrence spans a quotation, the first is returned and
// RangeOf_ quarantines it as it does a range. null = not in the message verbatim. Pure.
export function QuoteSpan_(entry, quote) {
  const text = entry?.stripped ?? "";
  if (typeof quote !== "string" || quote === "") return null;
  const forms = [quote];
  if (text.includes("\r\n") && quote.includes("\n") && !quote.includes("\r\n")) forms.push(quote.replace(/\n/g, "\r\n"));
  let first = null;
  for (const q of forms) {
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
      const span = [at, at + q.length];
      if (first == null) first = span;
      if (!SpansJunction_(entry, span)) return span;
    }
  }
  return first;
}

function SpansJunction_(entry, [s, e]) {
  for (let i = s; i < e - 1; i++) if (entry.map[i + 1] !== entry.map[i] + 1) return true;
  return false;
}

export function VetExtractionResult({ candidates, is_owner, entries, make_id = null }) {
  const mint = make_id ?? (() => NewMemoryEntryId());
  const by_n = new Map(entries.map((e) => [e.n, e]));
  const out = { written: [], quarantined: [], dropped: [] };
  const drop = (id, kind, reason) => out.dropped.push({ id, kind, reason });
  const N = entries.length;

  // The range discipline shared by the verbatim kinds: [s, e) inside the message's SHOWN text, the map
  // contiguous (no removed quotation between the copied characters), and the copied span non-empty.
  const RangeOf_ = (c, entry, id, kind) => {
    const range = Array.isArray(c.range) ? c.range : null;
    if (range == null || range.length !== 2 || !Num_(range[0]) || !Num_(range[1])) {
      drop(id, kind, `a ${kind} must carry its message range [start, end)`);
      return null;
    }
    const [s, e] = range;
    if (s < 0 || e <= s || e > entry.stripped.length) {
      drop(id, kind, `the range is outside message ${entry.n}`);
      return null;
    }
    for (let i = s; i < e - 1; i++) {
      if (entry.map[i + 1] !== entry.map[i] + 1) {
        const span = entry.original.slice(entry.map[s], entry.map[e - 1] + 1);
        out.quarantined.push({ id, kind, message: entry.n, range, reason: "the range spans a quotation", span });
        return null;
      }
    }
    const copy = entry.original.slice(entry.map[s], entry.map[e - 1] + 1);
    if (copy.trim() === "") {
      drop(id, kind, `the range copies nothing`);
      return null;
    }
    return copy;
  };

  const FilterText_ = (text, id, kind) => {
    if (Buffer.byteLength(text, "utf8") > MEMORY_MAX_ENTRY_BYTES) {
      drop(id, kind, "over the memory entry cap");
      return false;
    }
    if (LooksLikeSecret(text)) {
      drop(id, kind, "looks like a secret");
      return false;
    }
    if (ContainsControlChars(text)) {
      drop(id, kind, "contains control characters");
      return false;
    }
    return true;
  };

  candidates.forEach((c, ci) => {
    const kind = c?.type;
    const id = mint(ci) ?? NewMemoryEntryId();
    if (!EXTRACTABLE_KINDS.has(kind)) {
      drop(id, kind, `not an extractable kind: ${JSON.stringify(kind)?.slice(0, 60)}`);
      return;
    }
    const single = Num_(c?.message) && c.message >= 1 ? c.message : null;
    const many = Array.isArray(c?.message) && c.message.length > 0 && c.message.every((x) => Num_(x) && x >= 1) ? c.message : null;

    if (kind === "decision" || kind === "correction") {
      if (single == null || single > N) {
        drop(id, kind, `a ${kind} must name one of the ${N} messages shown`);
        return;
      }
      if (is_owner !== true) {
        drop(id, kind, `${kind}s are the owner's own words only`);
        return;
      }
      // Which characters: the model's QUOTE, located by the server in the shown message; only a candidate with no
      // quote at all falls back to its range. A real model cannot count characters — glm-5.4 put a 31-character
      // Chinese message's decision at [2, 34] (s53, 2026-12-14) — but copies words well. A quote NOT found verbatim
      // (a paraphrase) drops the candidate (review fix): its range is the unreliable part, and the owner's
      // characters at a miscounted range would be stored as a decision they never stated. Either way the entry
      // stores the server's copy of the person's own characters (RangeOf_: quotation spans quarantined as before);
      // the model's text itself is never stored. (Dropping every candidate that carried text — the earlier rule —
      // lost every decision a real model made.)
      const entry = by_n.get(single);
      const quote = typeof c.text === "string" ? c.text.trim() : "";
      let span = null;
      if (quote.length > 0) {
        span = QuoteSpan_(entry, quote);
        if (span == null) {
          drop(id, kind, `the ${kind}'s quote is not the person's words verbatim`);
          return;
        }
      }
      const copy = RangeOf_(span != null ? { ...c, range: span } : c, entry, id, kind);
      if (copy == null) return;
      if (!FilterText_(copy, id, kind)) return;
      out.written.push({
        id,
        kind,
        text: copy,
        source: { request_id: entry.request_id, message: entry.n, range: span ?? c.range, position: entry.position },
      });
      return;
    }

    // preference — anyone's own words; the text is the model's summary (stored, fenced model-note).
    const nums = many ?? (single != null ? [single] : null);
    if (nums == null || nums.some((x) => x > N)) {
      drop(id, kind, `a preference must name the messages it rests on (1..${N})`);
      return;
    }
    const text = c?.text;
    if (typeof text !== "string" || text.trim() === "") {
      drop(id, kind, "a preference needs its summary in text");
      return;
    }
    if (!FilterText_(text, id, kind)) return;
    let source = { request_id: entries[0].request_id, message: nums, position: entries[0].position };
    if (c.range != null) {
      if (single == null) {
        drop(id, kind, "a preference range needs a single message");
        return;
      }
      const entry = by_n.get(single);
      if (entry == null) {
        drop(id, kind, "a preference range must reference a message shown");
        return;
      }
      // The claimed basis traces like a verbatim range — spanning a quotation quarantines it.
      const copy = RangeOf_(c, entry, id, kind);
      if (copy == null) return;
      source = { request_id: entry.request_id, message: single, range: c.range, position: entry.position };
    }
    out.written.push({ id, kind, text, source });
  });
  return out;
}

// ---- the runner ---------------------------------------------------------------------------------------------


/**
 * The per-agent extractor. The seams match the digester's (m2-t6): `locks`/`log`/`projection`/`paths`/
 * `cfg` are the shared runtime; `agent_config` gives the owner's identity (the decisions gate) and the
 * model's fallback; `run` is RunStepProcess (tests: a scripted fake); `read_blob` reads the person
 * messages; `idle_gate` keeps the agent to ONE model call at a time; `schema` (ExtractionSchemaJson) is
 * the stable --json-schema contract. `make_id` mints candidate ids (tests: deterministic).
 *
 * Returns {RunOne, Start, Stop}. RunOne returns one of:
 *   {deferred: "wake-in-flight"|"budget"|"nothing-due"|"stale"} — no work this pass
 *   {request_id, speaker, status: "extracted", offered, shown, written, duplicates, quarantined,
 *    dropped, recorded}
 *   {status: "aborted"|"failed", reason?} — a benign miss; nothing recorded (兜底不靠模型)
 */
export function CreateStandbyExtract({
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
  prompt = ExtractionPromptText(),
  schema = ExtractionSchemaJson(),
  read_blob,
  idle_gate = () => true,
  make_id = null,
}) {
  // Wiring bugs fail FAST at build time — an extractor that silently never ran would only surface as an
  // empty memory (§4.13 的系统级排障).
  if (locks == null || locks.TryWithRequest == null) throw new Error("standby extract: locks are required");
  if (log == null || log.Append == null) throw new Error("standby extract: log is required");
  if (projection == null || projection.Get == null) throw new Error("standby extract: projection is required");
  if (paths == null) throw new Error("standby extract: paths are required");
  if (typeof cli_path !== "string" || cli_path === "") throw new Error("standby extract: cli_path is required");
  if (typeof read_blob !== "function") throw new Error("standby extract: read_blob is required");
  if (typeof schema !== "string" || schema === "") throw new Error("standby extract: schema (m3-t6) must be the JSON string");

  // The live agent config as one getter — the loader-getter-or-value rule is LiveAgentConfig's own, and the
  // model resolution over it is RunnerModelNow_'s (standby-paths): neither is this service's to repeat.
  const Agent_ = () => LiveAgentConfig(agent_config);
  const effort = cfg.coordinator?.effort ?? "low";
  const budget = cfg.wake;
  const max_messages = Number(cfg.memory?.extract_max_messages ?? 30);
  const max_bytes = Number(cfg.memory?.extract_max_bytes ?? 40 * 1024);
  // §4.9's single identity predicate (standby-paths): API-origin rows carry the owner's email, channel-origin
  // rows (gitlab) the immutable numeric user id — the vet's "decisions are the owner's own words" gate must
  // recognize both, or a GitLab-channel owner can never make a decision (speaker is the numeric id there, and
  // comparing it to the email always failed).
  const speaker_is_owner = (v) => AuthorIsOwner_(v, Agent_());
  const mint = make_id ?? (() => NewMemoryEntryId(new Date(now())));

  let in_flight = null;
  let current_abort = null;
  let timer = null;

  function PrepareHome_() {
    rmSync(paths.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    mkdirSync(join(paths.home, ".claude"), { recursive: true });
    mkdirSync(join(paths.home, "tmp"), { recursive: true });
  }

  // The shared budget gate (§4.16 含记忆的抽取): the SAME day envelope the wakes and the digest read,
  // with the rollover checked here because no wake may have run today yet.
  function BudgetExhausted_(p, now_ms) {
    return p.usage != null && p.usage.day === DayOfUtc_(now_ms)
      && (p.usage.cost_usd ?? 0) >= (cfg.coordinator?.cost_usd_per_day ?? Infinity);
  }

  // The speaker's increment as the projection holds it NOW — the one definition phase 1 and the due
  // scan share, so they can never disagree about what "unoffered" means. `cap_count` cuts the OLDEST
  // prefix; a cut-off tail stays due for the next run.
  function IncrementOf_(p, request_id, speaker, cap_count) {
    const r = p.requests?.[request_id];
    if (r == null || TERMINAL(r.state)) return null;
    const prev = r.memory_extracted?.[String(speaker)] ?? null;
    const entries = [];
    for (const e of r.thread ?? []) {
      if (entries.length >= cap_count) break;
      if (e.kind !== "person_message" || e.relayed === true || e.position == null) continue;
      if (String(e.author) !== String(speaker)) continue;
      if (prev != null && !GreaterPosition(e.position, prev)) continue;
      if (typeof e.text !== "string" || e.text === "") continue;
      entries.push({ position: e.position, hash: e.text });
    }
    return entries.length === 0 ? null : entries;
  }

  function RunOne() {
    if (in_flight != null) return in_flight;
    in_flight = (async () => {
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

        const items = ExtractDueItems(p);
        if (items.length === 0) return { deferred: "nothing-due" };
        const item = items[0];

        // Phase 1 — the STRUCTURED increment under the request's lock (锁里只读投影): the same
        // comparison the due scan made, re-read as of now. Texts come below, outside every lock.
        const snap = await locks.TryWithRequest(item.request_id, () => {
          const fresh = projection.Get();
          const entries = IncrementOf_(fresh, item.request_id, item.speaker, max_messages);
          if (entries == null) return null;
          return { request_id: item.request_id, speaker: item.speaker, entries };
        });
        if (snap == null) return { deferred: "stale" };
        if (ac.signal.aborted) return { status: "aborted", reason: "cut short by the service's stop" };

        // The window: read + strip outside every lock, oldest first, both caps cutting the prefix — the
        // cursor advances only through what was actually OFFERED, so a cut-off tail stays due. The FIRST
        // fitting message is always admitted even past the byte cap (window empty ⟺ every message was
        // all-quotation or unreadable, the cases the empty-window branch below owns) — a single huge
        // own-words message is still bounded by the intake's own size cap upstream, and skipping it would
        // mine its words never.
        //
        // An unreadable blob is SKIPPED, not a run failure: the read fails the same way on every retry, so
        // holding the cursor would re-offer this increment forever (and, biggest-backlog-first in the due
        // set, starve other requests). Its hash rides the run event's `unreadable` — the durable record the
        // owner can act on. A retried run never re-reads it: the cursor passes it.
        const window = [];
        const unreadable = [];
        let bytes = 0;
        for (const e of snap.entries) {
          const original = read_blob(e.hash);
          if (original == null) {
            unreadable.push(e.hash);
            continue;
          }
          const { stripped, map } = StripQuoted(original);
          if (stripped === "") continue; // all-quotation message: nothing to offer (the cursor passes it)
          const cost = Buffer.byteLength(stripped, "utf8") + 1;
          if (window.length >= max_messages || (window.length > 0 && bytes + cost > max_bytes)) break;
          bytes += cost;
          window.push({
            n: window.length + 1,
            request_id: snap.request_id,
            position: e.position,
            hash: e.hash,
            original,
            stripped,
            map,
          });
        }
        // The cursor passes everything considered: the last OFFERED entry, or — an all-quotation /
        // all-unreadable increment — the last examined one (quotations must never spawn candidates;
        // unreadable blobs must never hold the cursor).
        const through = window.length > 0 ? window.at(-1).position : snap.entries.at(-1).position;
        const unreadable_ev = unreadable.length > 0 ? { unreadable } : {};
        const batch_key = `extract:${snap.request_id}:${snap.speaker}:${through.segment}:${through.seq}`;
        if (window.length === 0) {
          // No own words at all — the cursor advances WITHOUT a call (spending one on quotations would
          // buy nothing); the batch is the run's whole record. Unreadable messages are named on it, so the
          // skipped words are visible without ever being offered.
          const r = log.Append(batch_key, [
            { type: "memory_extraction_run", request_id: snap.request_id, speaker: snap.speaker, through_position: through, ...unreadable_ev },
          ]);
          if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
          return {
            request_id: snap.request_id,
            speaker: snap.speaker,
            status: "extracted",
            offered: snap.entries.length,
            shown: 0,
            written: 0,
            duplicates: 0,
            quarantined: 0,
            dropped: 0,
            ...(unreadable.length > 0 ? { unreadable: unreadable.length } : {}),
            recorded: r.appended > 0 ? "recorded" : "replayed",
          };
        }

        const words = AssembleExtractionMessage({ entries: window.map((w) => ({ text: w.stripped })), prompt, now: now_iso });

        // Phase 2 — the call, outside every lock. The last prompt/stream live under the isolated HOME.
        PrepareHome_();
        call_phase = `extract:${snap.request_id}:${snap.speaker}`;
        const prompt_file = join(paths.home, ".claude", "extract-prompt.md");
        const stream_file = join(paths.home, ".claude", "extract-stream.jsonl");
        writeFileSync(prompt_file, words.system_prompt);
        const args = [
          "-p", "--verbose", "--output-format", "stream-json",
          "--setting-sources", "",
          "--no-session-persistence",
          "--system-prompt-file", prompt_file,
          "--tools", "", // NO tools, NO mcp-config: the extractor proposes, the server holds the pens (§4.10)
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
            task_id: `extract:${snap.request_id}`,
            call: `standby:${Agent_().name}:extract:${snap.request_id}`,
          }),
          cwd: paths.home, // no repository directory: the extractor never reads code (§4.6)
          prompt: words.user_message,
          wall_ms: budget.wall_ms,
          stream_file,
          signal: ac.signal,
        });
        call_out = out;
        current_abort = null;
        if (out?.aborted) {
          RecordSpend_(out, call_phase);
          return { status: "aborted", reason: "cut short by the service's stop" };
        }

        const text = (Array.isArray(out?.texts) ? out.texts : []).at(-1)?.trim() ?? "";
        const summary = ExtractionSummaryOf_(out?.result);
        const outcome = ClassifyStepOutcome({ ...out, usable: summary != null && text !== "", now_ms });
        if (outcome.class !== "ok" || summary == null) {
          RecordSpend_(out, call_phase);
          return { status: "failed", reason: String(outcome.reason ?? "no usable extraction summary").slice(0, 200) };
        }
        // The schema's maxItems is the hard bound here too — a garbage run cannot flood the ledgers.
        const candidates = summary.candidates.filter((c) => c != null && typeof c === "object").slice(0, 20);
        if (candidates.length === 0) {
          const r = log.Append(batch_key, [
            {
              type: "memory_extraction_run",
              request_id: snap.request_id,
              speaker: snap.speaker,
              through_position: through,
              ...CostOf_(out),
              ...unreadable_ev,
            },
          ]);
          if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
          return {
            request_id: snap.request_id, speaker: snap.speaker, status: "extracted",
            offered: snap.entries.length, shown: window.length,
            written: 0, duplicates: 0, quarantined: 0, dropped: 0,
            ...(unreadable.length > 0 ? { unreadable: unreadable.length } : {}),
            recorded: r.appended > 0 ? "recorded" : "replayed",
          };
        }
        const at = now();

        // The raw proposals land FIRST (durable — a crash between the call and the writes below loses
        // nothing): one line per candidate, its disposition the second line of the pair.
        const raw = candidates.map((c) => ({
          candidate_id: mint(),
          at,
          request_id: snap.request_id,
          speaker: snap.speaker,
          kind: c.type,
          ...(c.message != null ? { message: c.message } : {}),
          ...(c.range != null ? { range: c.range } : {}),
          ...(c.text != null ? { text: c.text } : {}),
        }));
        try {
          AppendMemoryLedger(paths, "proposed", raw);
        } catch {
          RecordSpend_(out, call_phase);
          return { status: "failed", reason: "the proposed ledger could not be written" };
        }

        const vetted = VetExtractionResult({
          candidates,
          speaker: snap.speaker,
          is_owner: speaker_is_owner(snap.speaker),
          entries: window,
          make_id: (i) => raw[i].candidate_id,
        });

        // The survivors: an identical candidate inside the batch (same basis AND wording) is a model
        // error — kept once; a candidate whose SOURCE a projection entry already carries is an earlier
        // attempt's write that landed before a crash — never double-write (first writer wins).
        const survivors = [];
        const dup_ids = [];
        {
          const seen = new Set();
          const fresh = projection.Get();
          for (const w of vetted.written) {
            // NOTE: source.position is part of the basis. Message numbers are WINDOW-relative — two
            // separate windows over the same request both number their messages 1..N, so without the
            // position a later window's candidate at message 1 collides with an earlier window's and
            // is silently dropped (a real preference lost). The position (offset in the request
            // thread) is the window-independent part of the source.
            const key = `${w.kind}|${String(w.source?.request_id)}|${JSON.stringify(w.source?.position ?? null)}|${JSON.stringify(w.source?.message ?? null)}|${JSON.stringify(w.source?.range ?? null)}|${w.text}`;
            if (seen.has(key)) {
              dup_ids.push(w.id);
              continue;
            }
            seen.add(key);
            const prev_same = Object.values(fresh.memory?.entries ?? {}).some(
              (e) => e != null && e.deleted !== true && e.type === w.kind && String(e.speaker) === String(snap.speaker)
                && String(e.source?.request_id) === String(w.source?.request_id)
                && JSON.stringify(e.source?.position ?? null) === JSON.stringify(w.source?.position ?? null)
                && JSON.stringify(e.source?.message ?? null) === JSON.stringify(w.source?.message ?? null)
                && JSON.stringify(e.source?.range ?? null) === JSON.stringify(w.source?.range ?? null),
            );
            if (prev_same) {
              dup_ids.push(w.id);
              continue;
            }
            survivors.push(w);
          }
        }

        // The quarantine ledger keeps the same fields as the proposals (quarantine.jsonl).
        if (vetted.quarantined.length > 0) {
          const qrecs = vetted.quarantined.map((q) => ({
            candidate_id: q.id,
            at,
            request_id: snap.request_id,
            speaker: snap.speaker,
            kind: q.kind,
            ...(q.message != null ? { message: q.message } : {}),
            ...(q.range != null ? { range: q.range } : {}),
            reason: q.reason,
            ...(q.span != null ? { span: q.span } : {}),
          }));
          try {
            AppendMemoryLedger(paths, "quarantine", qrecs);
          } catch {
            RecordSpend_(out, call_phase);
            return { status: "failed", reason: "the quarantine ledger could not be written" };
          }
        }

        // The disposition lines (each pair's second) and the blobs, pre-written before the commit — an
        // orphaned blob from a crash is inert, the same discipline as every text producer.
        const tagged = [
          ...survivors.map((x) => ({ ...x, outcome: "written" })),
          ...vetted.quarantined.map((x) => ({ ...x, outcome: "quarantined" })),
          ...vetted.dropped.map((x) => ({ ...x, outcome: "dropped" })),
          ...dup_ids.map((id) => ({ id, outcome: "duplicate" })),
        ];
        try {
          AppendMemoryLedger(paths, "proposed", tagged.map((x) => ({
            candidate_id: x.id,
            at,
            disposition: x.outcome,
            ...(x.reason != null ? { detail: x.reason } : {}),
            ...(x.outcome === "duplicate" ? { detail: "a candidate with the same basis is already recorded" } : {}),
          })));
        } catch {
          RecordSpend_(out, call_phase);
          return { status: "failed", reason: "the proposed ledger could not be written" };
        }
        const blobs = new Map();
        for (const w of survivors) {
          try {
            blobs.set(w.id, WriteBlob(paths, w.text));
          } catch {
            RecordSpend_(out, call_phase);
            return { status: "failed", reason: "an entry blob could not be written" };
          }
        }

        // Phase 3 — one batch, one key: a crash replay appends nothing (the earlier attempt's entries
        // and cursor fold are already in the projection).
        const events = survivors.map((w) => ({
          type: "memory_entry_added",
          entry_id: w.id,
          kind: w.kind,
          speaker: snap.speaker, // stamped, never taken from the model
          content_hash: blobs.get(w.id),
          source: w.source,
          confirmed: false, // auto-written, owner-visible (§4.10 自动写入、事后可见, 主人可删、可回滚)
        }));
        for (const q of vetted.quarantined) {
          events.push({
            type: "memory_quarantined",
            entry_id: q.id,
            source: {
              request_id: snap.request_id,
              ...(q.message != null ? { message: q.message } : {}),
              ...(q.range != null ? { range: q.range } : {}),
              reason: q.reason,
            },
          });
        }
        events.push({
          type: "memory_extraction_run",
          request_id: snap.request_id,
          speaker: snap.speaker,
          through_position: through,
          ...CostOf_(out),
          ...unreadable_ev,
        });

        const r = log.Append(batch_key, events);
        if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
        return {
          request_id: snap.request_id,
          speaker: snap.speaker,
          status: "extracted",
          offered: snap.entries.length,
          shown: window.length,
          written: survivors.length,
          duplicates: dup_ids.length,
          quarantined: vetted.quarantined.length,
          dropped: vetted.dropped.length,
          ...(unreadable.length > 0 ? { unreadable: unreadable.length } : {}),
          recorded: r.appended > 0 ? "recorded" : "replayed",
        };
      } catch (e) {
        // An extraction failure is its own business (兜底不靠模型): a benign report, no event, never a
        // throw into the tick — the cursor holds and the next scan re-offers the same increment. The ONE
        // thing that still lands is the call's spend: it was real money whatever threw afterwards.
        RecordSpend_(call_out, call_phase);
        return { status: "failed", reason: String(e?.message ?? e).slice(0, 200) };
      }
    })().finally(() => {
      in_flight = null;
      current_abort = null;
    });
    return in_flight;
  }

  // The call's cost, event-shaped only when it is a finite non-negative number (the digest's same rule).
  function CostOf_(out) {
    return typeof out?.cost_usd === "number" && Number.isFinite(out.cost_usd) && out.cost_usd >= 0
      ? { cost_usd: out.cost_usd }
      : {};
  }

  // A failed or aborted call still spent real tokens. The day envelope is the budget gate's ONLY input
  // (§4.16), so its spend lands as its own one-event batch — a failure has no truth event to ride, and
  // reusing the increment's success key would swallow the retry's writes. Never masks the real failure.
  function RecordSpend_(out, call) {
    const cost = CostOf_(out);
    if (typeof cost.cost_usd !== "number" || cost.cost_usd <= 0) return;
    try {
      const r = log.Append(`spend:${call}:${now()}`, [{ type: "model_spend_recorded", call, cost_usd: cost.cost_usd }]);
      if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
    } catch { /* 记账永不连累主路径 */ }
  }

  return {
    RunOne,
    /** The idle cadence the digester uses (周期扫描代替计时器): re-checks every interval when idle. */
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