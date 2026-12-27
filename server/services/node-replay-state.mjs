// web/server/services/node-replay-state.mjs
//
// Per-identity / per-machine node-event replay watermark store (P1 spec §4.4).
//
// The node-view consumer rebuilds a machine's fold by replaying the relay's
// /v1/node-events stream. Persisting the highest FOLDED seq per machine makes a
// rebuilt consumer (idle-reap / portal restart) replay only the delta instead
// of the account's full history.
//
// Contract:
//   - Get(machine_id) → non-negative integer, 0 when unknown.
//   - Set(machine_id, seq) → monotone per machine: a lower/equal seq is
//     ignored. Callers advance the cursor only AFTER a fold applied.
//   - Flush() → best-effort atomic write; Stop() → flush + clear timer.
//   - NEVER throws. Missing home / corrupt file / write failure degrade to an
//     in-memory map for the rest of the process lifetime.
//   - No session/account content is ever written — only numeric seqs.
//
// File format: {"version":1,"machines":{"<machineId>":<seq>},"updated_at":<ms>}
// Portal path: <home>/.sessionDae/portal/replay-state/<sha256(email)>.json
// Standalone:  <home>/.sessionDae/node-replay-state.json

import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const NODE_REPLAY_STATE_VERSION = 1;
export const NODE_REPLAY_FLUSH_INTERVAL_MS = 5000;

const OWNER_ONLY_FILE_MODE = 0o600;
const OWNER_ONLY_DIR_MODE = 0o700;

export function ReplayStatePath_({ home_dir, identity_key = null } = {}) {
  if (typeof home_dir !== "string" || home_dir.length === 0) return null;
  if (identity_key != null && String(identity_key).length > 0) {
    const hash = createHash("sha256").update(String(identity_key)).digest("hex");
    return join(home_dir, ".sessionDae", "portal", "replay-state", hash + ".json");
  }
  return join(home_dir, ".sessionDae", "node-replay-state.json");
}

function NormalizeSeq_(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function NewMemoryReplayState({ initial = null } = {}) {
  const machines_ = new Map();
  if (initial && typeof initial === "object" && !Array.isArray(initial)) {
    for (const [machine_id, seq] of Object.entries(initial)) {
      if (typeof machine_id === "string" && machine_id.length > 0) {
        machines_.set(machine_id, NormalizeSeq_(seq));
      }
    }
  }
  return {
    Get(machine_id) {
      return (typeof machine_id === "string" && machines_.get(machine_id)) || 0;
    },
    Set(machine_id, seq) {
      if (typeof machine_id !== "string" || machine_id.length === 0) return;
      const next = NormalizeSeq_(seq);
      if (next <= (machines_.get(machine_id) || 0)) return;
      machines_.set(machine_id, next);
    },
    Flush() {},
    Stop() {},
    _TestState() {
      return {
        path: null,
        machines: Object.fromEntries(machines_),
        dirty: false,
        degraded: true,
      };
    },
  };
}

// Atomic write mirroring portal-identity-pool.mjs AtomicWriteBlob_: tmp file in
// the same dir → fsync → rename, owner-only modes. Throws on failure (callers
// degrade to memory).
function AtomicWriteFile_(path, text) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  try { chmodSync(dir, OWNER_ONLY_DIR_MODE); } catch { /* best effort */ }
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "w", OWNER_ONLY_FILE_MODE);
    const buf = Buffer.from(text, "utf8");
    let off = 0;
    while (off < buf.length) {
      const n = writeSync(fd, buf, off, buf.length - off);
      if (n <= 0) throw new Error("node-replay-state: write failed");
      off += n;
    }
    try { chmodSync(tmp, OWNER_ONLY_FILE_MODE); } catch { /* best effort */ }
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* best effort */ } }
    try { unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
  try { closeSync(fd); } catch { /* best effort */ }
  try {
    renameSync(tmp, path);
    try { chmodSync(path, OWNER_ONLY_FILE_MODE); } catch { /* best effort */ }
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
}

export function NewNodeReplayState({
  home_dir,
  identity_key = null,
  flush_interval_ms = NODE_REPLAY_FLUSH_INTERVAL_MS,
} = {}) {
  const path_ = ReplayStatePath_({ home_dir, identity_key });
  if (path_ === null) return NewMemoryReplayState();

  const machines_ = new Map();
  let loaded_ = false;
  let dirty_ = false;
  let degraded_ = false;
  let timer_ = null;

  function WarnOnce_(message, err) {
    try {
      console.warn(`[node-replay-state] ${message}:`, err?.message || err);
    } catch { /* never throw from logging */ }
  }

  function Load_() {
    if (loaded_) return;
    loaded_ = true;
    try {
      if (!existsSync(path_)) return;
      const raw = JSON.parse(readFileSync(path_, "utf8"));
      if (!raw || raw.version !== NODE_REPLAY_STATE_VERSION) {
        WarnOnce_(`unsupported state file version, starting empty (${path_})`, raw?.version);
        return;
      }
      if (!raw.machines || typeof raw.machines !== "object" || Array.isArray(raw.machines)) {
        WarnOnce_(`malformed state file, starting empty (${path_})`, "machines");
        return;
      }
      for (const [machine_id, seq] of Object.entries(raw.machines)) {
        if (typeof machine_id !== "string" || machine_id.length === 0) continue;
        machines_.set(machine_id, NormalizeSeq_(seq));
      }
    } catch (err) {
      WarnOnce_(`load failed, starting empty (${path_})`, err);
    }
  }

  function ClearTimer_() {
    if (timer_ !== null) {
      clearTimeout(timer_);
      timer_ = null;
    }
  }

  function ArmFlush_() {
    if (degraded_ || timer_ !== null) return;
    timer_ = setTimeout(() => {
      timer_ = null;
      Flush();
    }, flush_interval_ms);
    timer_.unref?.();
  }

  function Flush() {
    ClearTimer_();
    if (!dirty_ || degraded_) return;
    try {
      AtomicWriteFile_(
        path_,
        JSON.stringify({
          version: NODE_REPLAY_STATE_VERSION,
          machines: Object.fromEntries(machines_),
          updated_at: Date.now(),
        }),
      );
      dirty_ = false;
    } catch (err) {
      // Degrade for the rest of the session — replay still works from memory,
      // the next rebuild simply replays more than strictly necessary.
      degraded_ = true;
      dirty_ = false;
      WarnOnce_(`write failed, degrading to memory (${path_})`, err);
    }
  }

  Load_();

  return {
    Get(machine_id) {
      if (typeof machine_id !== "string") return 0;
      return machines_.get(machine_id) || 0;
    },
    Set(machine_id, seq) {
      if (typeof machine_id !== "string" || machine_id.length === 0) return;
      const next = NormalizeSeq_(seq);
      if (next <= (machines_.get(machine_id) || 0)) return;
      machines_.set(machine_id, next);
      dirty_ = true;
      ArmFlush_();
    },
    Flush,
    Stop() {
      Flush();
    },
    _TestState() {
      return {
        path: path_,
        machines: Object.fromEntries(machines_),
        dirty: dirty_,
        degraded: degraded_,
      };
    },
  };
}