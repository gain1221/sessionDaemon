// web/server/utils/review-ledger.mjs — append-only review finding ledger (JSONL events + replay projection).

import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  truncateSync,
} from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { IsMoreSevere } from "./review-finding.mjs";

export const TERMINAL_STATUSES = new Set(["verified", "rejected", "deferred"]);
export const SNAPSHOT_FORMAT = "review-ledger-snapshot/v1";
const RESERVED_KEYS = ["seq", "batch", "i", "of", "ts"];

export class LedgerCorruptError extends Error {
  constructor(message, line) {
    super(message);
    this.name = "LedgerCorruptError";
    this.line = line;
  }
}

export function Sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

function Union_(a, b) {
  return [...new Set([...(a ?? []), ...(b ?? [])])];
}

// Every line the writer emits starts with this, followed by the event's seq and a comma.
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

// Can this unparseable last line be an append cut short? The writer emits each event as one JSON object that starts
// with {"seq":<next seq>, and ends with its own newline, so a cut leaves a proper prefix of such a line: it is cut
// inside LINE_START, or names the next seq (in full, or cut inside the number), and its object never closes. Some
// file systems show the blocks a power cut lost as zeros, so zeros may follow the prefix — and may be all that ate
// the line's newline: the sync that makes an event usable happens after its newline, so a whole object whose newline
// the zeros replaced was never acted on either, and is torn the same. Such a line must be a whole event of the
// current writer (batch a string, i and of integers, ts a string); anything else — zeros inside the line, another
// seq, a closed object with something after it, junk after the close, another file passed as --ledger — is damage.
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

// Every event records the size of its batch ("of"), so a write cut off between two lines is visible. A write cut off
// inside a line leaves a prefix of an event line with no newline after it: the writer ends every line with one, so an
// unfinished line can only be the very last thing in the file. Such a torn batch can only be the last one, and since
// every command syncs the ledger before it returns, nobody acted on it; reading leaves it out (`torn`). Anything else
// that does not parse is damage. Ledgers written before "of" existed have no sizes and read as complete, so a cut line
// right after one of their batches cannot be told apart from damage either.
export function ParseLedgerText(text) {
  const events = [];
  const batches = new Set();
  const seen = new Set();
  const sizes = new Map();
  const lines = String(text ?? "").split("\n");
  let cut_line = null;
  for (let n = 0; n < lines.length; n++) {
    const last = n === lines.length - 1;
    // A text that ends with its newline splits into one empty string after it; blank space anywhere else (a lone
    // carriage return included) is damage, and appending after it would bury it inside the ledger.
    if (lines[n] === "" && last) continue;
    const raw = lines[n].replace(/\r$/, "");
    if (raw.trim() === "") throw new LedgerCorruptError(`blank line ${n + 1}`, n + 1);
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      if (last && CutOff_(raw, events.length + 1) && (events.length === 0 || Number.isInteger(events.at(-1).of))) {
        cut_line = n + 1;
        break;
      }
      throw new LedgerCorruptError(`unparseable line ${n + 1}`, n + 1);
    }
    if (ev.seq !== events.length + 1) {
      throw new LedgerCorruptError(`line ${n + 1}: expected seq ${events.length + 1}, got ${ev.seq}`, n + 1);
    }
    const key = `${ev.batch}#${ev.i}`;
    if (seen.has(key)) throw new LedgerCorruptError(`line ${n + 1}: duplicate event ${key}`, n + 1);
    seen.add(key);
    batches.add(ev.batch);
    if (Number.isInteger(ev.of)) {
      const s = sizes.get(ev.batch) ?? { of: ev.of, count: 0, first_seq: ev.seq };
      s.count += 1;
      sizes.set(ev.batch, s);
    }
    events.push(ev);
  }
  let torn = null;
  for (const [batch, s] of sizes) {
    if (s.count === s.of) continue;
    // A write cut short leaves fewer lines than its batch said, never more.
    if (s.count > s.of) throw new LedgerCorruptError(`batch ${batch} has ${s.count} events, more than its ${s.of}`, s.first_seq);
    if (s.first_seq + s.count - 1 !== events.length) {
      throw new LedgerCorruptError(`incomplete batch ${batch} is followed by later events`, s.first_seq);
    }
    torn = { batch, first_seq: s.first_seq, count: s.count, of: s.of, cut_line };
  }
  // A cut line after complete batches is the first line of a batch whose name was cut off with it.
  if (!torn && cut_line) torn = { batch: null, first_seq: events.length + 1, count: 0, of: null, cut_line };
  if (torn) {
    events.length = torn.first_seq - 1;
    batches.delete(torn.batch);
  }
  return { events, last_seq: events.length, batches, torn };
}

// The ledger text without a torn tail (lines are numbered by seq, so the cut is a line count).
function IntactText_(text, torn) {
  if (!torn) return text;
  const keep = String(text).split("\n").slice(0, torn.first_seq - 1);
  return keep.length ? `${keep.join("\n")}\n` : "";
}

export function ReadLedger(file) {
  if (!existsSync(file)) return { events: [], last_seq: 0, batches: new Set(), torn: null };
  return ParseLedgerText(readFileSync(file, "utf8"));
}

function Stamp_(now) {
  return now().replace(/[:.]/g, "-");
}

// Byte length of the first k lines, newlines included. Counted on the bytes: a newline byte never occurs inside a
// multi-byte UTF-8 character, so the cut lands right after the last complete event whatever the file holds.
function LinesEnd_(bytes, k) {
  let end = 0;
  for (let i = 0; i < k; i++) {
    const at = bytes.indexOf(0x0a, end);
    if (at < 0) throw new LedgerCorruptError(`line ${i + 1} has no newline`, i + 1);
    end = at + 1;
  }
  return end;
}

// fsync. Windows only flushes through a handle that may write, so the file is opened for writing.
function SyncFile_(file) {
  const fd = openSync(file, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// A new file's name lives in its directory, which needs its own sync on POSIX. Some platforms cannot sync a directory
// at all (Windows cannot even open one); those failures are tolerated. A real I/O error is not: swallowing it would
// make the sync silently do nothing exactly where it matters.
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

// A command that finds its batch already written prints that result again; the run that wrote it may have been
// killed before it synced, so sync before the driver acts on the repeat — the directory too, in case that run is
// also the one that created the ledger and never synced its new name.
export function SyncLedger(file) {
  if (!existsSync(file)) return;
  SyncFile_(file);
  SyncDir_(dirname(file));
}

// Appends and syncs before the command returns, so whatever a driver acts on is on disk already: a batch that a crash
// or power cut leaves unfinished was never acted on, and the next write may drop it. The directory is synced too: a
// previous run killed before its own sync may have created this file, and this append must not return "durable"
// while that new name could still be lost.
function AppendDurably_(file, text) {
  const fd = openSync(file, "a");
  try {
    appendFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  SyncDir_(dirname(file));
}

// The copy of a file about to be cut, synced first: the cut must not reach the disk before the copy does.
function CopyAside_(file, backup) {
  copyFileSync(file, backup);
  SyncFile_(backup);
  SyncDir_(dirname(backup));
}

// Single writer: the caller must hold the stage lock (dev-cycle tick_lock) while appending. Complete events are never
// rewritten; the only change to written bytes is cutting off a torn tail, copied aside first. Cutting instead of
// rewriting the intact part means a crash midway leaves the old file or the shorter one, never fewer complete events,
// and unlike replacing the file it is not blocked by a reader such as `tail -f` on Windows (a program that holds the
// ledger without sharing write access, or maps it, still makes the cut fail and the command exit, file unchanged).
export function AppendBatch(file, batch, events, now = () => new Date().toISOString()) {
  for (const e of events) {
    for (const k of RESERVED_KEYS) if (k in e) throw new Error(`event must not set reserved key "${k}"`);
  }
  const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  const text = bytes.toString("utf8");
  const cur = ParseLedgerText(text);
  if (cur.batches.has(batch)) {
    SyncLedger(file);
    return { appended: 0, skipped: true, last_seq: cur.last_seq };
  }
  if (events.length === 0) {
    // Nothing to append, but the command still returns a conclusion derived from this file: the run that wrote its
    // last batch may have been killed before it synced, same as the skip path above.
    SyncLedger(file);
    return { appended: 0, skipped: false, last_seq: cur.last_seq };
  }
  mkdirSync(dirname(file), { recursive: true });
  let torn_backup = null;
  if (cur.torn) {
    torn_backup = `${file}.torn-${Stamp_(now)}`;
    CopyAside_(file, torn_backup);
    truncateSync(file, LinesEnd_(bytes, cur.torn.first_seq - 1));
  }
  const ts = now();
  let seq = cur.last_seq;
  const of = events.length;
  const out = events.map((e, i) => JSON.stringify({ seq: ++seq, batch, i, of, ts, ...e })).join("\n") + "\n";
  // A last line without its newline would swallow the next event.
  const lead = !cur.torn && text && !text.endsWith("\n") ? "\n" : "";
  AppendDurably_(file, lead + out);
  return {
    appended: events.length,
    skipped: false,
    last_seq: seq,
    repaired_torn_tail: Boolean(cur.torn),
    ...(torn_backup ? { torn_backup } : {}),
  };
}

export function EmptyProjection() {
  return { last_seq: 0, findings: {}, suppressed: [], decisions: [], next_index: {}, applied_diffs: new Set() };
}

function IndexOf_(id) {
  const m = /-(\d+)$/.exec(String(id ?? ""));
  return m ? Number(m[1]) : 0;
}

// A merged or re-raised report can only make a finding more serious, whatever order the reports arrive in.
function Escalate_(f, ev) {
  if (ev.severity && IsMoreSevere(ev.severity, f.severity)) {
    f.severity = ev.severity;
    if (ev.category) f.category = ev.category;
  }
  if (ev.non_blocking === false) f.non_blocking = false;
  if (ev.iron_law === true) f.iron_law = true;
}

// A report from a deterministic check carries its fingerprint onto the finding it merged into, so the check's later
// reports of the same thing match it exactly (and reopen it if it was marked fixed).
function AdoptFingerprint_(f, ev) {
  if (ev.fingerprint && !f.fingerprint) f.fingerprint = ev.fingerprint;
}

export function ApplyEvent(p, ev) {
  const f = ev.id ? p.findings[ev.id] : null;
  switch (ev.type) {
    case "finding_opened": {
      const fd = ev.finding;
      const status = fd.status ?? "open";
      p.findings[fd.id] = {
        ...fd,
        status,
        round_opened: ev.round,
        round_closed: TERMINAL_STATUSES.has(status) ? ev.round : null,
        verified_round: null,
        reopen_count: 0,
        aliases: [],
        history: [{ seq: ev.seq, round: ev.round, to: status, by: ev.by ?? "reviewer", rule: ev.rule ?? null }],
      };
      p.next_index[fd.stage] = Math.max(p.next_index[fd.stage] ?? 0, IndexOf_(fd.id));
      break;
    }
    case "finding_merged":
      if (f) {
        f.reviewers = Union_(f.reviewers, ev.reviewers);
        f.evidence = Union_(f.evidence, ev.evidence);
        f.merge_count = (f.merge_count ?? 0) + 1;
        Escalate_(f, ev);
        AdoptFingerprint_(f, ev);
      }
      break;
    case "finding_suppressed":
      p.suppressed.push({
        seq: ev.seq,
        stage: ev.stage,
        round: ev.round,
        matched_id: ev.matched_id,
        rule: ev.rule,
        title: ev.finding?.title ?? null,
      });
      break;
    case "finding_status":
      if (f) {
        f.status = ev.to;
        if (ev.to === "verified") {
          f.verified_round = ev.round;
          f.verified_basis = ev.basis ?? "reviewer";
        }
        if (ev.test_ref) f.test_ref = ev.test_ref;
        if (ev.waiver) f.waiver = ev.waiver;
        if (ev.to === "reopened") f.reopen_count += 1;
        Escalate_(f, ev);
        AdoptFingerprint_(f, ev);
        f.round_closed = TERMINAL_STATUSES.has(ev.to) ? ev.round : null;
        f.needs_human = false;
        if (ev.evidence) f.evidence = Union_(f.evidence, ev.evidence);
        // summary/evidence stay on the entry so the next round can see which fixes failed and why.
        f.history.push({
          seq: ev.seq,
          round: ev.round,
          to: ev.to,
          by: ev.by ?? null,
          rule: ev.rule ?? null,
          reason: ev.reason ?? null,
          ...(ev.actor ? { actor: ev.actor } : {}),
          ...(ev.summary ? { summary: ev.summary } : {}),
          ...(ev.evidence ? { evidence: ev.evidence } : {}),
        });
      }
      break;
    case "finding_flagged":
      if (f) Object.assign(f, ev.flags ?? {});
      break;
    case "anchor_rebound":
      if (f) {
        f.aliases.push(ev.from);
        f.anchor = ev.to;
      }
      break;
    case "round_diff_applied":
      p.applied_diffs.add(`${ev.stage}:${ev.round}:${ev.diff_sha}`);
      break;
    case "decision":
      p.decisions.push({
        seq: ev.seq,
        batch: ev.batch,
        stage: ev.stage,
        round: ev.round,
        decision: ev.decision,
        reason: ev.reason,
        decision_id: ev.decision_id,
        next_round: ev.next_round ?? null,
        blocking_ids: ev.blocking_ids ?? [],
        defer_ids: ev.defer_ids ?? [],
        by: ev.by ?? "gate",
        actor: ev.actor ?? null,
        note: ev.note ?? null,
        grants: ev.grants ?? null,
        review_status: ev.review_status ?? null,
        best_ref: ev.best_ref ?? null,
        fix_outside_targets: ev.fix_outside_targets ?? null,
      });
      break;
    default:
      break;
  }
  if (typeof ev.seq === "number") p.last_seq = ev.seq;
  return p;
}

export function Project(events) {
  const p = EmptyProjection();
  for (const ev of events) ApplyEvent(p, ev);
  return p;
}

export function StageFindings(p, stage) {
  return Object.values(p.findings).filter((f) => f.stage === stage);
}

export function NextFindingId(p, stage, offset = 0) {
  return `${stage}-${(p.next_index[stage] ?? 0) + offset + 1}`;
}

export function StageDecisions(p, stage) {
  return p.decisions.filter((d) => d.stage === stage);
}

// Which round the next review must be for; a stage that ended (PASS*, ESCALATE, CANCELLED) reports the decision that ended it.
export function ExpectedRound(p, stage) {
  const last = StageDecisions(p, stage).at(-1);
  if (!last) return { expected: 1 };
  if (last.decision === "RETRY") return { expected: last.round };
  if (last.decision === "CONTINUE") return { expected: last.next_round };
  return { terminal: last };
}

// Extra rounds / minutes / dollars granted by human rulings in this stage.
export function StageGrants(p, stage) {
  const g = { rounds: 0, wall_min: 0, cost_usd: 0 };
  for (const d of StageDecisions(p, stage)) {
    for (const k of Object.keys(g)) g[k] += Number(d.grants?.[k] ?? 0);
  }
  return g;
}

// seq of the latest human stage ruling; retry and oscillation counters restart after it.
export function LastHumanSeq(p, stage) {
  return StageDecisions(p, stage).filter((d) => d.by === "human").at(-1)?.seq ?? 0;
}

// A snapshot carries only complete batches; a torn tail would be repaired on the next write anyway.
export function ExportSnapshot(file) {
  const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
  const parsed = ParseLedgerText(raw);
  const text = IntactText_(raw, parsed.torn);
  return { format: SNAPSHOT_FORMAT, last_seq: parsed.last_seq, sha256: Sha256(text), text };
}

// The local ledger is the primary copy; a snapshot only fills it in when it is missing or behind. A local ledger with
// a torn or broken tail is repaired from the snapshot only when the snapshot extends its intact part, and the broken
// file is kept next to it; otherwise it is left alone and reported, never silently accepted. Restoring cuts the local
// file back to its intact part and appends the rest of the snapshot, so complete local events are never rewritten.
export function ImportSnapshot(file, snapshot, { now = () => new Date().toISOString() } = {}) {
  const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  const local = bytes.toString("utf8");
  let intact = local;
  let intact_lines = null;
  let local_corrupt = false;
  try {
    const parsed = ParseLedgerText(local);
    if (parsed.torn) {
      local_corrupt = true;
      intact = IntactText_(local, parsed.torn);
      intact_lines = parsed.torn.first_seq - 1;
    }
  } catch (e) {
    if (!(e instanceof LedgerCorruptError)) throw e;
    local_corrupt = true;
    intact_lines = Math.max(0, e.line - 1);
    const lines = local.split("\n").slice(0, intact_lines);
    intact = lines.length ? `${lines.join("\n")}\n` : "";
  }
  // Every path below that returns without writing still reports a conclusion derived from the local file, so sync it
  // the way an append would: the run that wrote its last batch may have been killed before it synced.
  const Keep = (result) => {
    if (local) SyncLedger(file);
    return result;
  };
  let valid = snapshot?.format === SNAPSHOT_FORMAT && typeof snapshot.text === "string" && Sha256(snapshot.text) === snapshot.sha256;
  if (valid) {
    // An export carries only complete batches; a snapshot with a torn tail did not come from one.
    try {
      valid = ParseLedgerText(snapshot.text).torn === null;
    } catch {
      valid = false;
    }
  }
  if (!valid) {
    if (local) return Keep({ action: "kept_local", warning: local_corrupt ? "local_corrupt" : "snapshot_invalid" });
    throw new LedgerCorruptError("snapshot invalid and no local ledger", 0);
  }
  if (local === snapshot.text) return Keep({ action: "unchanged" });
  if (local === "" || snapshot.text.startsWith(intact)) {
    mkdirSync(dirname(file), { recursive: true });
    let backup = null;
    if (local_corrupt) {
      backup = `${file}.corrupt-${Stamp_(now)}`;
      CopyAside_(file, backup);
      truncateSync(file, LinesEnd_(bytes, intact_lines));
    }
    AppendDurably_(file, snapshot.text.slice(intact.length));
    return local_corrupt ? { action: "restored", warning: "local_corrupt_replaced", backup } : { action: "restored" };
  }
  if (local_corrupt) return Keep({ action: "kept_local", warning: "local_corrupt" });
  if (local.startsWith(snapshot.text)) return Keep({ action: "kept_local" });
  return Keep({ action: "kept_local", warning: "diverged" });
}
