// web/server/services/long-task-integrity.mjs
//
// The driver's files must not change behind its back (spec §4.3). Code the driver does not control runs with full
// permissions on the same machine — a step's agent, and the task's own code that checks, acceptance, commits and
// delivery execute (its tests, its git hooks) — so every executor call runs inside a guard:
//   - opening it copies each owned file into the guard dir (or notes it absent) and persists the guard, open;
//   - while it is open, the driver announces each append of its own in the guard (batch key and events) before
//     writing it, and refreshes the copy after — so after a crash, a log grown by exactly the announced batch grew by
//     the driver's hand, and anything else did not;
//   - after the call, and after a crash once whatever the call left running is stopped, each file is compared with
//     its copy. A changed file is noted in the guard first and put back after — the changed version kept aside, the
//     copy written back atomically — so a driver that dies while repairing still knows on the next Tick.
// What is not a regular file (a directory, a FIFO) is moved aside unread: reading a FIFO would block the server.
// Frozen docs also keep a backup taken when they froze, checked before each call.

import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RenameRetrying } from "./long-task-lock.mjs";

export function Sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function Sha256File(file) {
  return Sha256(readFileSync(file));
}

// "file", "absent" or "other", without following a link and without reading.
export function FileKind(file) {
  try {
    return lstatSync(file).isFile() ? "file" : "other";
  } catch (e) {
    if (e.code === "ENOENT") return "absent";
    throw e;
  }
}

function Stamp_(now) {
  return now().replace(/[:.]/g, "-");
}

function WriteAtomic_(file, bytes) {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, bytes);
  RenameRetrying(tmp, file);
}

// Keeps what is at `file` aside before it is replaced or removed; returns where it went, or null if nothing was
// there. A regular file is copied when it is about to be replaced (the replacement is atomic, so the path never goes
// missing) and moved otherwise; anything else is moved, unread.
function SetAside_(file, now, { replacing }) {
  const kind = FileKind(file);
  if (kind === "absent") return null;
  const aside = `${file}.tampered-${Stamp_(now)}-${randomBytes(2).toString("hex")}`;
  if (kind === "file" && replacing) copyFileSync(file, aside);
  else RenameRetrying(file, aside);
  return aside;
}

// --- frozen docs ---

// A doc that has not frozen yet has nothing to check against.
export function FrozenDocOk(file, sha256) {
  if (!sha256) return true;
  return FileKind(file) === "file" && Sha256File(file) === sha256;
}

export function FrozenBackup(file) {
  return `${file}.frozen`;
}

// Keeps a copy of each frozen doc whose live file is intact.
export function EnsureFrozenBackups(docs) {
  for (const { file, sha256 } of docs) {
    if (!sha256 || !FrozenDocOk(file, sha256)) continue;
    const backup = FrozenBackup(file);
    if (!FrozenDocOk(backup, sha256)) WriteAtomic_(backup, readFileSync(file));
  }
}

// Restores a frozen doc from its backup when the backup is intact. Returns true if the live file is intact afterwards.
export function RestoreFrozen(file, sha256, now = () => new Date().toISOString()) {
  if (FrozenDocOk(file, sha256)) return true;
  const backup = FrozenBackup(file);
  if (!FrozenDocOk(backup, sha256)) return false;
  SetAside_(file, now, { replacing: true });
  WriteAtomic_(file, readFileSync(backup));
  return true;
}

// --- the guard ---

const GUARD_FILE = "guard.json";
const CopyPath_ = (dir, name) => join(dir, `${name}.copy`);

export function ReadGuard(dir) {
  const file = join(dir, GUARD_FILE);
  if (FileKind(file) !== "file") return null;
  try {
    const g = JSON.parse(readFileSync(file, "utf8"));
    return g && typeof g === "object" && !Array.isArray(g) ? g : null;
  } catch {
    return null;
  }
}

export function UpdateGuard(dir, guard, patch) {
  Object.assign(guard, patch);
  WriteAtomic_(join(dir, GUARD_FILE), JSON.stringify(guard));
  return guard;
}

function Snapshot_(dir, name, file) {
  if (FileKind(file) !== "file") return { exists: false };
  const bytes = readFileSync(file);
  WriteAtomic_(CopyPath_(dir, name), bytes);
  return { exists: true, sha256: Sha256(bytes) };
}

// Opens a guard over `owned` ({ name: path }) for one executor call. `exempt` names the files that call may change
// itself: the gate writes the ledger, freezing writes the doc it freezes.
export function OpenGuard(dir, owned, { id, action, exempt = [] }) {
  mkdirSync(dir, { recursive: true });
  const files = {};
  for (const [name, file] of Object.entries(owned)) files[name] = Snapshot_(dir, name, file);
  return UpdateGuard(dir, {}, { id, action, open: true, exempt, files, pending: null, repaired: [], proc: null });
}

// Written once the call's outcome is in the log: from then on the guard is history, not a pending check.
export function CloseGuard(dir, guard) {
  return UpdateGuard(dir, guard, { open: false, pending: null });
}

function Matches_(want, file) {
  const kind = FileKind(file);
  if (!want.exists) return kind === "absent";
  return kind === "file" && Sha256File(file) === want.sha256;
}

// What a log holds beyond the guard's copy, judged against the announced batch: "landed" (exactly the batch, as the
// ledger writer lays it out), "torn" (a start of it, the last line maybe cut short: the write the crash interrupted)
// or "foreign". `first_seq` is the seq the batch's first event got.
function Announced_(extra, pending, first_seq) {
  if (!pending) return "foreign";
  const lines = extra.split("\n");
  const cut = lines.pop();
  const of = pending.events.length;
  if (lines.length > of || (cut !== "" && lines.length >= of)) return "foreign";
  for (let k = 0; k < lines.length; k++) {
    let ev;
    try {
      ev = JSON.parse(lines[k]);
    } catch {
      return "foreign";
    }
    if (!ev || typeof ev !== "object") return "foreign";
    const { seq, batch, i, of: size, ts, ...rest } = ev;
    if (seq !== first_seq + k || batch !== pending.batch || i !== k || size !== of || typeof ts !== "string") return "foreign";
    if (JSON.stringify(rest) !== JSON.stringify(pending.events[k])) return "foreign";
  }
  if (cut !== "") {
    const head = `{"seq":${first_seq + lines.length},"batch":${JSON.stringify(pending.batch)}`;
    return cut.startsWith(head) || head.startsWith(cut) ? "torn" : "foreign";
  }
  return lines.length === of ? "landed" : "torn";
}

// Puts a file back the way the guard saw it; false when that is impossible (its copy is missing or was changed too).
function PutBack_(dir, name, file, want, now) {
  if (!want.exists) {
    SetAside_(file, now, { replacing: false });
    return true;
  }
  const copy = CopyPath_(dir, name);
  if (FileKind(copy) !== "file") return false;
  const bytes = readFileSync(copy);
  if (Sha256(bytes) !== want.sha256) return false;
  SetAside_(file, now, { replacing: true });
  WriteAtomic_(file, bytes);
  return true;
}

function Lines_(bytes) {
  let n = 0;
  for (const b of bytes) if (b === 0x0a) n += 1;
  return n;
}

// Compares the owned files with the guard's copies and puts back what someone else changed (see the header). With
// `after_crash`, the log may also hold the batch the driver had announced: landed whole it is the driver's and stays;
// cut short it is dropped, as any torn write, without counting as tampering. Returns the names changed this time,
// those that could not be put back, and what became of the announced batch.
export function GuardCheck(dir, owned, guard, { now = () => new Date().toISOString(), after_crash = false } = {}) {
  const changed = [];
  let announced = "none";
  for (const [name, file] of Object.entries(owned)) {
    const want = guard.files?.[name];
    if (!want || guard.exempt?.includes(name) || Matches_(want, file)) continue;
    if (name === "events" && after_crash && guard.pending && want.exists && FileKind(file) === "file" && FileKind(CopyPath_(dir, name)) === "file") {
      const copy = readFileSync(CopyPath_(dir, name));
      const cur = readFileSync(file);
      if (Sha256(copy) === want.sha256 && cur.length > copy.length && cur.subarray(0, copy.length).equals(copy)) {
        const r = Announced_(cur.subarray(copy.length).toString("utf8"), guard.pending, Lines_(copy) + 1);
        if (r === "landed") {
          announced = r;
          continue;
        }
        if (r === "torn" && PutBack_(dir, name, file, want, now)) {
          announced = r;
          continue;
        }
      }
    }
    changed.push(name);
  }
  // Noted before anything is put back: a driver that dies in between still knows on the next Tick.
  if (changed.length > 0) UpdateGuard(dir, guard, { repaired: [...new Set([...(guard.repaired ?? []), ...changed])] });
  const unrepaired = changed.filter((name) => !PutBack_(dir, name, owned[name], guard.files[name], now));
  if (announced !== "none") {
    const files = announced === "landed" ? { ...guard.files, events: Snapshot_(dir, "events", owned.events) } : guard.files;
    UpdateGuard(dir, guard, { pending: null, files });
  }
  return { changed, unrepaired, announced };
}

// Appends a batch of the driver's own while the guard is open: whatever someone else changed meanwhile is put back
// first, the batch is announced, written, and the copy refreshed — so the copy holds nothing but the driver's writes.
export function GuardAppend(dir, owned, guard, batch, events, append, { now } = {}) {
  GuardCheck(dir, owned, guard, { now });
  UpdateGuard(dir, guard, { pending: { batch, events: JSON.parse(JSON.stringify(events)) } });
  const r = append(batch, events);
  UpdateGuard(dir, guard, { pending: null, files: { ...guard.files, events: Snapshot_(dir, "events", owned.events) } });
  return r;
}
