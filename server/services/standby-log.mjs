// web/server/services/standby-log.mjs
//
// The standby agent's event log (spec §4.3): append-only segments 000001.jsonl … under <agent>/events/, rolled over
// at 4 MB or on a month boundary. It is the source of truth — board, threads, approvals, outbox, working memory are
// its projection. Single writer: the standby service (the local CLI goes through delivery or holds the lock).
//
// The envelope is the review ledger's (seq / batch / i / of / ts), but the appender is NOT review-ledger's
// AppendBatch: a long-running log cannot re-read and re-parse the whole file on every append (it would stall the
// PTYs in the same process, spec §3). Instead the appender holds in memory the current segment's tail seq, the
// batch-key set and the byte length the file should have, and checks the length before every append. A mismatch
// (another process wrote, or the previous append failed half-way) is repaired by cutting the file back to the end of
// what the appender knows it wrote — the cut part is copied aside first — and only when the extra bytes are
// removable (complete batches, or a torn tail the !420 rule recognizes); anything else, and a file that came up
// SHORT (durable data vanished), faults the agent. Repeated write failures surface as ordinary throws; persisting
// them as fault.json and the「重建中」 re-fold state arrives with milestone 2 — in M1 a throwing agent is skipped
// at load (standby-loader.mjs logs its reason) and the next restart retries it.
//
// Startup follows !420's rules (ported here, not waiting for its merge): a last line that looks like the beginning
// of the next event — or zero fill a power cut left behind — is a torn write: cut it and keep a copy; anything else
// is damage → fault. Batch-key dedupe spans segments (the spec's dedupe scope is snapshot keys + every segment's
// keys), so the key set carries across rollovers in memory and is seeded at open from the caller's known keys.

import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  chmodSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  truncateSync,
} from "node:fs";
import { dirname } from "node:path";
import { ParseLedgerText, LedgerCorruptError } from "../utils/review-ledger.mjs";
import { CheckStandbyEvent } from "./standby-events.mjs";

export class StandbyLogError extends Error {}
export class StandbyLogFault extends StandbyLogError {
  constructor(message) {
    super(message);
    this.name = "StandbyLogFault";
  }
}

// Segment envelope: seq restarts at 1 per segment, so a global position is segment + seq (spec §4.3).
export const SEGMENT_MAX_BYTES = 4 * 1024 * 1024;

const SEGMENT_RE = /^\d{6}\.jsonl$/;
const TornName_ = (file, now) => `${file}.torn-${now().replace(/[:.]/g, "-")}`;

// Every line this writer emits starts with this, followed by the event's seq and a comma (!420).
const LINE_START = '{"seq":';

// Where the top-level JSON object in s closes, or -1 (strings and their escapes skipped).
function ObjectClose_(s) {
  let depth = 0;
  let in_string = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (in_string) {
      if (c === "\\") i++;
      else if (c === '"') in_string = false;
    } else if (c === '"') {
      in_string = true;
    } else if (c === "{" || c === "[") {
      depth++;
    } else if ((c === "}" || c === "]") && --depth === 0) {
      return i;
    }
  }
  return -1;
}

// Can this unparseable last line be an append cut short? A proper prefix of the line the writer would write next:
// cut inside LINE_START, or the next seq in full or cut inside the number, and the object never closes; zeros may
// follow the prefix (a power cut's zero fill) — and may be all that ate the line's newline, in which case the whole
// object before them was never acted on either and is torn the same. Such a line must be a whole event of this
// writer (batch a string, i and of integers, ts a string); anything else is damage. (!420, ported. Unlike the
// review ledger there is no pre-"of" history here — the appender has always written "of" — so the ambiguous
// old-format case of !420 cannot arise.)
function CutOff_(raw, next_seq) {
  const head = raw.replace(/\0+$/, "");
  if (head.includes("\0")) return false;
  if (head.length <= LINE_START.length) return LINE_START.startsWith(head);
  if (!head.startsWith(LINE_START)) return false;
  const rest = head.slice(LINE_START.length);
  const digits = /^\d*/.exec(rest)[0];
  const seq = String(next_seq);
  if (digits.length === rest.length) return seq.startsWith(digits);
  if (digits !== seq || rest[digits.length] !== ",") return false;
  const close = ObjectClose_(head);
  if (close < 0) return true;
  if (close !== head.length - 1) return false;
  try {
    const ev = JSON.parse(head);
    return typeof ev.batch === "string" && Number.isInteger(ev.i) && Number.isInteger(ev.of) && typeof ev.ts === "string";
  } catch {
    return false;
  }
}

// Byte length of the first k lines, newlines included (!420). Counted on bytes: a newline byte never occurs inside
// a multi-byte UTF-8 character, so the cut lands right after the last complete event whatever the file holds.
// Walk the ORIGINAL bytes against the parsed events' exact serializations (§一.3): every line is the
// event's JSON with an optional \r (a foreign writer's CRLF) and a REQUIRED \n, except the last line,
// whose terminator a half-written append may have torn off — and a CRLF tear can split BETWEEN the \r
// and the \n, leaving a lone "\r" the earlier size-diff guard could never classify (review finding: it
// rethrew and the agent never booted). The walk measures the file's own truth: CR endings count in the
// length (no re-fault on later appends), a torn tail reports {torn:true}, and everything else is a
// fault. The caller repairs a torn tail once by appending "\n" — after a lone "\r" that completes the
// CRLF, so a reparse sees whole lines either way.
function OpenLength_(bytes, events) {
  let off = 0;
  for (let i = 0; i < events.length; i++) {
    const want = Buffer.from(JSON.stringify(events[i]), "utf8");
    if (bytes.length < off + want.length || !bytes.subarray(off, off + want.length).equals(want)) {
      throw new StandbyLogFault(`segment line ${i + 1} differs from its serialized event`);
    }
    off += want.length;
    if (i === events.length - 1) {
      if (off === bytes.length) return { torn: true, at: off }; // the last line lost every newline
      if (bytes[off] === 0x0a) {
        if (bytes.length === off + 1) return { torn: false, at: bytes.length }; // "\n" — complete
        throw new StandbyLogFault("bytes after the final line");
      }
      if (bytes[off] === 0x0d) {
        if (bytes.length === off + 1) return { torn: true, at: bytes.length }; // lone "\r" — a torn CRLF
        if (bytes.length === off + 2 && bytes[off + 1] === 0x0a) return { torn: false, at: bytes.length }; // "\r\n"
        throw new StandbyLogFault("bytes after the final line");
      }
      throw new StandbyLogFault("unrecognized byte after the final line");
    }
    if (bytes[off] === 0x0a) { off += 1; continue; }
    if (bytes[off] === 0x0d && bytes[off + 1] === 0x0a) { off += 2; continue; }
    throw new StandbyLogFault(`line ${i + 1} has no newline`);
  }
  return { torn: false, at: 0 }; // events.length === 0 — the caller never reaches this
}

// The byte offset just past `count` lines and their terminators (1-based count; callers pass
// torn.line - 1 and parsed.torn.first_seq - 1 — seqs are contiguous and 1-based, so a seq count IS the
// line count). Walks the bytes like OpenLength_ so a \r\n terminator counts as its two bytes: the
// truncate can never cut a \r in half. A file that ends mid-line yields its own length — keep what
// there is.
function LineEndOffset_(bytes, count) {
  let off = 0;
  for (let i = 0; i < count; i++) {
    for (;;) {
      if (off >= bytes.length) return off;
      if (bytes[off] === 0x0a) { off += 1; break; }
      if (bytes[off] === 0x0d && bytes[off + 1] === 0x0a) { off += 2; break; }
      off += 1;
    }
  }
  return off;
}

function Parseable_(raw) {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

// The !420 torn-line rule, rebuilt on top of main's ParseLedgerText (which throws instead of classifying): the
// corrupt line must be the file's very last physical line — the last split element, so nothing follows it, not even
// its newline — and must not parse, and must look like the writer's next line cut short. Every other throw of the
// parser (a blank line inside, a wrong seq, a duplicate, a parseable line in the wrong place) is damage.
function TornLineOf_(text, e) {
  if (!(e instanceof LedgerCorruptError)) return null;
  const lines = text.split("\n");
  if (e.line !== lines.length) return null;
  const raw = (lines[e.line - 1] ?? "").replace(/\r$/, "");
  if (Parseable_(raw)) return null;
  return CutOff_(raw, e.line) ? { line: e.line, raw } : null;
}

// fsync a file; Windows only flushes through a handle that may write.
function SyncFile_(file) {
  const fd = openSync(file, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// fsync a directory; unsupported on some platforms (Windows cannot open one) — tolerated, real I/O errors are not.
function SyncDir_(dir) {
  const UNSUPPORTED = new Set(["EPERM", "EACCES", "EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
  let fd = null;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch (e) {
    if (!UNSUPPORTED.has(e?.code)) throw e;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

// A copy of a file about to be cut is synced first: the cut must not reach the disk before the copy does.
function CopyAside_(file, backup) {
  copyFileSync(file, backup);
  SyncFile_(backup);
  SyncDir_(dirname(backup));
}

// Parse one segment, cutting a torn tail (per the rule above) and keeping a copy of what gets cut. Damage —
// anything the rule does not recognize — is a fault, for the caller to write into fault.json. `backup: false`
// only reads (fold paths must not modify closed segments).
function ReadSegment_(file, { backup = true, now } = {}) {
  const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  const text = bytes.toString("utf8");
  let parsed;
  try {
    parsed = ParseLedgerText(text);
  } catch (e) {
    const torn = TornLineOf_(text, e);
    if (!torn) throw new StandbyLogFault(`${file}: ${e.message}`);
    if (!backup) {
      const keep = text.split("\n").slice(0, torn.line - 1);
      const intact = keep.length ? `${keep.join("\n")}\n` : "";
      return { parsed: ParseLedgerText(intact), cut: text.slice(intact.length) };
    }
    CopyAside_(file, TornName_(file, now ?? (() => new Date().toISOString())));
    truncateSync(file, LineEndOffset_(bytes, torn.line - 1));
    const intact = text.split("\n").slice(0, torn.line - 1).join("\n") + (torn.line > 1 ? "\n" : "");
    return { parsed: ParseLedgerText(intact), cut: text.slice(intact.length) };
  }
  if (parsed.torn) {
    const keep = text.split("\n").slice(0, parsed.torn.first_seq - 1);
    const intact = keep.length ? `${keep.join("\n")}\n` : "";
    if (!backup) return { parsed: ParseLedgerText(intact), cut: text.slice(intact.length) };
    CopyAside_(file, TornName_(file, now ?? (() => new Date().toISOString())));
    truncateSync(file, LineEndOffset_(bytes, parsed.torn.first_seq - 1));
    return { parsed: ParseLedgerText(intact), cut: text.slice(intact.length) };
  }
  return { parsed, cut: "" };
}

// The highest existing segment number under events/ (0 when none). A name the appender does not understand is a
// fault: it must not write beside a file it cannot account for. Torn-tail backups live beside the segments.
function FindLastSegment_(dir) {
  let max = 0;
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (e.code === "ENOENT") return 0;
    throw e;
  }
  for (const name of names) {
    if (name.includes(".torn-") || name.startsWith(".")) continue;
    if (!SEGMENT_RE.test(name)) throw new StandbyLogFault(`${dir}: unexpected file ${name}`);
    max = Math.max(max, Number(name.slice(0, 6)));
  }
  return max;
}

const MonthOf_ = (ts) => String(ts).slice(0, 7);

/**
 * Open (or re-open) the appender for one agent. `paths` is an AgentPaths result. `known_keys` seeds the batch-key
 * dedupe across segments (the spec's scope: the last valid snapshot's keys plus every segment's since — the caller
 * supplies them; keys appended this process extend the set, and it carries across rollovers).
 */
export function OpenStandbyLog(paths, {
  now = () => new Date().toISOString(),
  rollover_bytes = SEGMENT_MAX_BYTES,
  known_keys = [],
} = {}) {
  // The log holds message bodies and requirement text: owner-only (review: the project's own discipline —
// the CLI writes its files 0600 — not the process umask).
  mkdirSync(paths.events_dir, { recursive: true, mode: 0o700 });
  // `mode` only applies at creation: a tree written by an earlier build (or standby-cli's own init) keeps
  // its old 0755 without this (review M5: hardened on existing dirs too, best effort on platforms without modes).
  try { chmodSync(paths.events_dir, 0o700); } catch { /* best effort */ }
  let segment = FindLastSegment_(paths.events_dir) || 1;
  let file = paths.events(segment);
  const opening = ReadSegment_(file, { now });
  // Dedupe spans segments (the spec's scope: snapshot keys + every segment's), so every older segment's batch
  // keys seed the set too — not just the current one. The opened-entity ids are seeded in the SAME walk: one
  // segment pass, one missing-middle-segment fault (round-2 review: a second walk with the identical throw
  // left the batch-key fault untested — a revert to `continue` hid behind the other loop's throw).
  let batches = new Set(known_keys);
  // Opened-entity ids, for the pre-write duplicate gate above: seeded from every segment exactly like the
  // batch-key set (dedupe spans segments). A crash between append and the next boot re-seeds from the file.
  const opened_approvals = new Set();
  const opened_requests = new Set();
  // M2: plan and work-item ids (same 24-bit mint; review fix).
  const opened_plans = new Set();
  const opened_work_items = new Set();
  // The same gate for the two id spaces the fold used to let overwrite silently (review MINOR): a 24-bit
  // mint collision must be refused BEFORE the write, or the fold's map entry is replaced under a live intent/
  // notice. Seeded from every segment like the others. An intent id may be re-recorded once its previous
  // incarnation reached a terminal state — that is the fold's own re-arm (§4.4 MAJOR-4: reconcile records a
  // FRESH cancel round under the same derived id after the old round's answer was refused), not a collision.
  const TERMINAL_INTENT_STATES = new Set(["done", "dropped"]);
  const recorded_intents = new Set();
  const intent_states = new Map(); // id -> last recorded state (intent_recorded → pending, then intent_state)
  const scheduled_notices = new Set();
  for (let s = 1; s <= segment; s++) {
    const f = paths.events(s);
    if (!existsSync(f)) {
      // A missing middle segment is history loss, not a gap to skip (M1 never prunes segments).
      if (s < segment) throw new StandbyLogFault(`segment ${s} is missing while ${segment} exists — history lost`);
      continue;
    }
    const parsed = s === segment ? opening.parsed : ReadSegment_(f, { backup: false }).parsed;
    for (const k of parsed.batches) batches.add(k);
    for (const e of parsed.events) {
      if (e.type === "approval_opened") opened_approvals.add(e.approval_id);
      if (e.type === "request_opened") opened_requests.add(e.request_id);
      if (e.type === "plan_proposed") {
        opened_plans.add(e.plan_id);
        for (const it of e.items ?? []) opened_work_items.add(it.work_item_id);
      }
      if (e.type === "intent_recorded") {
        recorded_intents.add(e.intent_id);
        intent_states.set(e.intent_id, "pending");
      }
      if (e.type === "intent_state") intent_states.set(e.intent_id, e.to);
      if (e.type === "outbox_scheduled") scheduled_notices.add(e.notice_id);
    }
  }
  let tail_seq = opening.parsed.last_seq;
  // `length` is the on-disk byte size the appender expects, measured from the ORIGINAL bytes against
  // the parsed events (never a re-serialization plus an assumed trailing newline, §一.3): the appender
  // always writes a \n per line, CR endings a foreign writer left count too, and a torn final newline
  // — missing, or a CRLF split after its \r — is repaired here ONCE so no later append's stat gate can
  // fault on a phantom one-byte deficit the file can never grow out of.
  let length = 0;
  if (opening.parsed.events.length) {
    const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
    const measured = OpenLength_(bytes, opening.parsed.events);
    if (measured.torn) {
      // Complete lines, only the final newline missing: put it back once, synced — appending after a
      // lone "\r" completes the CRLF, so the repaired file parses whole either way.
      const fd = openSync(file, "a");
      try {
        appendFileSync(fd, "\n");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      SyncDir_(dirname(file));
      length = measured.at + 1;
    } else {
      length = measured.at;
    }
  }
  // The segment's month is its last event's month; an empty segment adopts the month of its first append.
  let month = opening.parsed.events.length ? MonthOf_(opening.parsed.events.at(-1).ts) : null;
  let faulted = null;
  // Set by the service's Stop past its drain cap: the in-flight tick may outlive the stop, and once the
  // agent lock is released a late append would write beside a holder that has already repaired the
  // segment (truncating this writer's bytes away). Fenced, every append is a no-op — the shutdown-time
  // equivalent of the wake's Fence (§4.14).
  let fenced = false;

  function Faulted() {
    return faulted;
  }

  function Fault_(message) {
    faulted = { message, at: now() };
    throw new StandbyLogFault(message);
  }

  // The file no longer matches what the appender last wrote. Cut it back to the appender's own known end, keeping a
  // copy of everything beyond — but only when the extra bytes are removable: complete batches, or a torn tail the
  // !420 rule recognizes. A file that came up short has lost durable data; a tail that is neither complete nor
  // recognized is damage. Both fault; neither is ever silently absorbed.
  function RepairToKnown_(bytes) {
    if (bytes.length < length) Fault_(`${file}: ${bytes.length} bytes, expected at least ${length}`);
    if (bytes.length === length) return null;
    const text = bytes.toString("utf8");
    let removable;
    try {
      ParseLedgerText(text);
      removable = true;
    } catch (e) {
      removable = TornLineOf_(text, e) !== null;
    }
    if (!removable) Fault_(`${file}: bytes beyond the appender's end are neither complete batches nor a torn tail`);
    const backup = TornName_(file, now);
    CopyAside_(file, backup);
    truncateSync(file, length);
    return { backup };
  }

  /**
   * Append a batch. `batch` is the idempotency key (the spec's dedupe scope spans segments). `events` are raw event
   * objects — validated by standby-events before they get here. Returns the global position of the last appended
   * event; a replayed key returns the position it already holds.
   */
  function Append(batch, events) {
    if (fenced) return { segment, seq: tail_seq, appended: 0, skipped: true, events: [] };
    if (faulted) throw new StandbyLogFault(`appender is in fault: ${faulted.message}`);
    if (typeof batch !== "string" || batch === "") throw new StandbyLogError("batch key required");
    if (!Array.isArray(events)) throw new StandbyLogError("events must be a list");
    if (events.length === 0) return { segment, seq: tail_seq, appended: 0, skipped: false, events: [] };
    // The schema gate runs here too, not only at the caller: an unvalidated event must never reach the file.
    for (const e of events) CheckStandbyEvent(e);
    if (batches.has(batch)) return { segment, seq: tail_seq, appended: 0, skipped: true, events: [] };
    // Entity opens are write-gated, not just fold-gated: a duplicate approval_opened (an id mint collision —
    // randomBytes(3) is only 24 bits per day) that reaches the file poisons the log DURABLY — the fold throws
    // on replay at every boot. The same minter-then-commit window exists for requests. Rejecting before the
    // write keeps the log clean; the minter's batch lands nowhere and its caller sees the throw (a dropped
    // fs write fault surfaces the same way).
    for (const e of events) {
      if (e.type === "approval_opened" && opened_approvals.has(e.approval_id)) {
        throw new StandbyLogError(`approval opened twice: ${e.approval_id}`);
      }
      // M2 review fix: plan and work-item ids are minted the same way (day + 24 random bits) — a collision must be
      // refused BEFORE the write, never discovered by a fold that then fails at every boot.
      if (e.type === "plan_proposed") {
        if (opened_plans.has(e.plan_id)) throw new StandbyLogError(`duplicate plan_proposed for ${e.plan_id} (an id mint collision?) — refusing the batch`);
        const ids = (e.items ?? []).map((it) => it.work_item_id);
        if (new Set(ids).size !== ids.length || ids.some((id) => opened_work_items.has(id))) {
          throw new StandbyLogError(`duplicate work item id in plan ${e.plan_id} (an id mint collision?) — refusing the batch`);
        }
      }
      if (e.type === "request_opened" && opened_requests.has(e.request_id)) {
        throw new StandbyLogError(`request opened twice: ${e.request_id}`);
      }
      if (e.type === "intent_recorded" && recorded_intents.has(e.intent_id) && !TERMINAL_INTENT_STATES.has(intent_states.get(e.intent_id))) {
        throw new StandbyLogError(`intent recorded twice: ${e.intent_id}`);
      }
      if (e.type === "outbox_scheduled" && scheduled_notices.has(e.notice_id)) {
        throw new StandbyLogError(`notice scheduled twice: ${e.notice_id}`);
      }
    }
    // The length check reads the directory entry, not the file (§4.3 追加时不再整份读文件): the bytes were
    // only ever fed to the comparison — a segment near the rollover ceiling paid a full read per append.
    // Only a mismatch reads the contents, for the repair that needs them; a repaired file's truncation
    // leaves it at the appender's own known end, which the next append's stat re-verifies.
    let repaired = null;
    const size = existsSync(file) ? statSync(file).size : 0;
    if (size !== length) {
      repaired = RepairToKnown_(existsSync(file) ? readFileSync(file) : Buffer.alloc(0));
    }
    const ts = now();
    const of = events.length;
    const out_bytes_estimate = events.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e), "utf8") + 80, 0);
    // Roll over BEFORE composing: seq restarts at 1 in the new segment, and a batch never spans segments.
    // The estimate bounds the envelope's own bytes (seq/batch/i/of/ts); only full, or the month turned.
    if (length > 0 && (length + out_bytes_estimate > rollover_bytes || (month !== null && MonthOf_(ts) !== month))) {
      const next = segment + 1;
      const next_file = paths.events(next);
      if (existsSync(next_file)) Fault_(`${next_file} already exists`);
      segment = next;
      file = next_file;
      tail_seq = 0;
      length = 0;
      // The key set is NOT cleared: dedupe spans segments (spec §4.3).
    }
    // The enveloped list is handed back to the caller: the fold reads ts/seq/batch from the envelope, so an
    // incremental projection can only be fed what was actually written — not the raw events it passed in.
    const out_events = events.map((e, i) => ({ seq: tail_seq + 1 + i, batch, i, of, ts, ...e }));
    const out = out_events.map((e) => `${JSON.stringify(e)}\n`).join("");
    const out_bytes = Buffer.byteLength(out, "utf8");
    const fd = openSync(file, "a", 0o600);
    try { chmodSync(file, 0o600); } catch { /* best effort on platforms without modes */ }
    try {
      appendFileSync(fd, out);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    SyncDir_(dirname(file));
    tail_seq += events.length;
    length += out_bytes;
    month = MonthOf_(ts);
    batches.add(batch);
    for (const e of out_events) {
      if (e.type === "approval_opened") opened_approvals.add(e.approval_id);
      if (e.type === "request_opened") opened_requests.add(e.request_id);
      if (e.type === "plan_proposed") {
        opened_plans.add(e.plan_id);
        for (const it of e.items ?? []) opened_work_items.add(it.work_item_id);
      }
      if (e.type === "intent_recorded") {
        recorded_intents.add(e.intent_id);
        intent_states.set(e.intent_id, "pending"); // the fold's own shape: a fresh record is pending
      }
      if (e.type === "intent_state") intent_states.set(e.intent_id, e.to);
      if (e.type === "outbox_scheduled") scheduled_notices.add(e.notice_id);
    }
    return {
      segment,
      seq: tail_seq,
      appended: events.length,
      skipped: false,
      events: out_events,
      ...(repaired ? { repaired } : {}),
    };
  }

  /**
   * Every complete event of every segment, oldest first, with its global position (segment + seq). The from-scratch
   * fold path — the running service folds incrementally. Reading never modifies a segment: a torn tail is returned
   * cut, and the cut is only written when that segment is the appender's current one (done at open).
   */
  function ReadAll() {
    const out = [];
    const last = FindLastSegment_(paths.events_dir) || segment;
    for (let s = 1; s <= last; s++) {
      const f = paths.events(s);
      if (!existsSync(f)) {
        // A missing middle segment is history loss, not a gap to skip (M1 never prunes segments).
        if (s < last) throw new StandbyLogFault(`segment ${s} is missing while ${last} exists — history lost`);
        continue;
      }
      const { parsed } = ReadSegment_(f, { backup: false });
      for (const ev of parsed.events) out.push({ ...ev, segment: s });
    }
    return out;
  }

  return {
    Append,
    ReadAll,
    Faulted,
    /** No more appends from this process (the service stopped with work still in flight). */
    Fence() {
      fenced = true;
    },
    EnterFault(message) {
      if (!faulted) faulted = { message, at: now() };
    },
    Info() {
      return { segment, file, tail_seq, length, month, batches: [...batches] };
    },
  };
}
