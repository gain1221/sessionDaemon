// web/server/services/run-registry.mjs
//
// In-memory run registry (spec docs/superpowers/specs/
// 2026-10-14-interrupt-stop-button-design.md §6.1). One entry per session:
//
//   owner          `${boot_nonce}:${gen}` — this server boot + the CLI
//                  process generation. A new CLI process (new process_nonce
//                  on a live OSC frame) bumps gen; a retired nonce can never
//                  be re-bound, so late frames of a dead process are inert.
//   cli            last ACCEPTED CLI run tuple {run_rev, status, turn,
//                  submission_ids} — ordered by run_rev only (never by
//                  arrival time / mtime / channel).
//   pending        semantic submissions the server wrote but no CLI turn has
//                  claimed yet (submission_id → text).
//   aliases        submission_id → turn_id, established ONLY when an accepted
//                  CLI tuple lists that exact submission id.
//   intents        interrupt intents (intent_id → fixed target + result).
//   seq            OSC 9996 run-control seq (monotonic per owner; seeded from
//                  the clock so a reconnecting CLI never sees a regression).
//   run_version    bumps on every accepted run / pending / alias change —
//                  lets clients order projections (incl. optimistic overlay).
//
// Never persisted: nothing here is written into session_store. Server restart
// = empty registry, rebuilt from the next live frames.

import { randomBytes } from "node:crypto";
import { IsWin32_ } from "./win32-gate.mjs";

const MAX_SUBMITTED = 64;
const MAX_INTENTS = 64;
export const INTENT_TTL_MS = 60_000;
/** A pending submission no CLI turn claimed within this window is dropped
 *  (spec §6.1: pending ends on no_turn / rejected / owner change / timeout). */
export const PENDING_TTL_MS = 30_000;

function SameIds_(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function TrimMap_(map, max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

/**
 * Normalize one raw observation (OSC params or state-file JSON). Returns null
 * for legacy / malformed input — those never touch the registry.
 */
export function NormalizeRunObservation(raw) {
  if (!raw || typeof raw !== "object") return null;
  const nonce = raw.process_nonce;
  if (typeof nonce !== "string" || !/^[0-9a-f]{8,64}$/.test(nonce)) return null;
  const rev = typeof raw.run_rev === "number" ? raw.run_rev : Number.parseInt(raw.run_rev, 10);
  if (!Number.isSafeInteger(rev) || rev < 0) return null;
  if (raw.status !== "idle" && raw.status !== "running") return null;
  const turn = typeof raw.turn === "string" ? raw.turn : "";
  let ids = raw.submission_ids;
  if (typeof ids === "string") {
    try { ids = JSON.parse(Buffer.from(ids, "base64").toString("utf8")); } catch { return null; }
  }
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) return null;
  const pid = typeof raw.cli_pid === "number" ? raw.cli_pid : Number.parseInt(raw.cli_pid, 10);
  const flag = (v) => v === true || v === "1";
  const raw_atomic = raw.atomic_submit;
  const atomic_frame_version =
    raw_atomic === 2 || raw_atomic === "2" ? 2 : flag(raw_atomic) ? 1 : 0;
  return {
    process_nonce: nonce,
    cli_pid: Number.isFinite(pid) ? pid : null,
    run_rev: rev,
    status: raw.status,
    turn,
    submission_ids: ids,
    semantic_interrupt: flag(raw.semantic_interrupt),
    semantic_submit: flag(raw.semantic_submit),
    // Atomic submit frame capability (spec 2026-12-11-input-delivery-guarantee
    // §4.2): advertised on the OUTPUT-direction OSC 9998 / state file, which
    // ConPTY does not filter — so win32 can observe it too. Absent on every
    // older CLI, and an unobserved cap means "legacy path", never "send a
    // frame an old CLI would type into its input row".
    // The advertised value IS the frame version this CLI parses ("1" = the
    // bracketed-paste frame, "2" = the US-sentinel frame). A value this server
    // does not know is treated as the oldest format, never as the newest.
    atomic_submit: atomic_frame_version > 0,
    atomic_frame_version,
  };
}

export function CreateRunRegistry({ now = Date.now, boot_nonce = randomBytes(6).toString("hex") } = {}) {
  /** @type {Map<string, any>} */
  const sessions_ = new Map();

  function Fresh_(gen, backend, retired) {
    return {
      gen,
      backend,
      nonce: null,
      pid: null,
      retired,
      cli: null,
      caps: { semantic_interrupt: false, semantic_submit: false, atomic_submit: false, atomic_frame_version: 0 },
      // Set once a v2 frame went unacknowledged twice: the cap stays untrusted
      // until a new CLI process binds (Rebind_ starts from Fresh_).
      atomic_revoked_reason: null,
      run_version: 0,
      pending: new Map(),
      submitted: new Map(),
      aliases: new Map(),
      intents: new Map(),
      seq: now(),
    };
  }

  function Ensure_(sid) {
    let s = sessions_.get(sid);
    if (!s) {
      s = Fresh_(1, null, new Set());
      sessions_.set(sid, s);
    }
    return s;
  }

  function PrunePending_(s) {
    const t = now();
    let dropped = false;
    for (const [id, p] of s.pending) {
      if (t - p.created_at > PENDING_TTL_MS) {
        s.pending.delete(id);
        dropped = true;
      }
    }
    if (dropped) s.run_version++;
  }

  function HasPending(sid) {
    const s = sessions_.get(sid);
    if (!s) return false;
    PrunePending_(s);
    return s.pending.size > 0;
  }

  function OwnerOf_(s) {
    return `${boot_nonce}:${s.gen}`;
  }

  /** New CLI process for this session: new owner, everything else dropped. */
  function Rebind_(sid, s, nonce, pid) {
    const retired = s.retired;
    if (s.nonce) retired.add(s.nonce);
    const next = Fresh_(s.gen + 1, s.backend, retired);
    next.nonce = nonce;
    next.pid = pid;
    next.run_version = s.run_version + 1;
    sessions_.set(sid, next);
    return next;
  }

  function SetBackend(sid, backend) {
    Ensure_(sid).backend = backend ?? null;
  }

  function Forget(sid) {
    sessions_.delete(sid);
  }

  function Owner(sid) {
    return OwnerOf_(Ensure_(sid));
  }

  /**
   * Feed one observation. source "osc" (live PTY frame) may bind a new
   * process nonce; source "file" (state file) may only match the bound one.
   */
  function ObserveCli(sid, raw, source) {
    const obs = NormalizeRunObservation(raw);
    if (!obs) return { accepted: false, changed: false };
    let s = Ensure_(sid);
    let changed = false;
    if (s.nonce !== obs.process_nonce) {
      if (source !== "osc" || s.retired.has(obs.process_nonce)) {
        return { accepted: false, changed: false };
      }
      s = Rebind_(sid, s, obs.process_nonce, obs.cli_pid);
      changed = true;
    }
    if (source === "osc") {
      // A cap is the CLI's CLAIM. After it has been revoked for this process the
      // CLI may keep advertising it; the claim no longer counts.
      const atomic_submit = obs.atomic_submit && s.atomic_revoked_reason === null;
      const atomic_frame_version = atomic_submit ? obs.atomic_frame_version : 0;
      if (s.caps.semantic_interrupt !== obs.semantic_interrupt
        || s.caps.semantic_submit !== obs.semantic_submit
        || s.caps.atomic_submit !== atomic_submit
        || s.caps.atomic_frame_version !== atomic_frame_version) {
        s.caps = {
          semantic_interrupt: obs.semantic_interrupt,
          semantic_submit: obs.semantic_submit,
          atomic_submit,
          atomic_frame_version,
        };
        s.run_version++;
        changed = true;
      }
    }
    const cur = s.cli;
    if (cur && obs.run_rev < cur.run_rev) return { accepted: false, changed };
    if (cur && obs.run_rev === cur.run_rev) {
      const same = cur.status === obs.status && cur.turn === obs.turn && SameIds_(cur.submission_ids, obs.submission_ids);
      if (!same) {
        console.warn(`[run-registry] ${sid}: conflicting tuples at run_rev ${obs.run_rev} (${source}) — rejected`);
        return { accepted: false, changed };
      }
      return { accepted: true, changed };
    }
    s.cli = { run_rev: obs.run_rev, status: obs.status, turn: obs.turn, submission_ids: [...obs.submission_ids] };
    for (const id of obs.submission_ids) {
      if (s.pending.has(id) || s.submitted.has(id)) {
        s.pending.delete(id);
        s.aliases.set(id, obs.turn);
      }
    }
    TrimMap_(s.aliases, MAX_SUBMITTED);
    s.run_version++;
    return { accepted: true, changed: true };
  }

  /** Accepted CLI status, or null when no new-protocol tuple is known. */
  function CliStatus(sid) {
    return sessions_.get(sid)?.cli?.status ?? null;
  }

  function HasBoundProcess(sid) {
    return !!sessions_.get(sid)?.nonce;
  }

  /** Read-only: the bound CLI process nonce (null when none). */
  function BoundNonce(sid) {
    return sessions_.get(sid)?.nonce ?? null;
  }

  function Caps(sid) {
    const s = Ensure_(sid);
    return { ...s.caps, atomic_revoked_reason: s.atomic_revoked_reason };
  }

  /**
   * Stop trusting this CLI process's atomic-submit capability. Called when an
   * atomic frame went unacknowledged twice: whatever the cause, this transport
   * is not delivering on this node, and every further submit through it would
   * fail the same way. The other capabilities are unaffected and a new CLI
   * process starts trusted again.
   *
   * @returns {boolean} true when this call revoked a trusted capability
   */
  function RevokeAtomic_(sid, reason) {
    const s = Ensure_(sid);
    if (s.atomic_revoked_reason !== null) return false;
    s.atomic_revoked_reason = reason;
    if (s.caps.atomic_submit) {
      s.caps = { ...s.caps, atomic_submit: false, atomic_frame_version: 0 };
      s.run_version++;
    }
    return true;
  }

  function RegisterSubmission(sid, submission_id, text) {
    const s = Ensure_(sid);
    const prior = s.submitted.get(submission_id);
    if (prior !== undefined) return prior === text ? "duplicate" : "conflict";
    s.submitted.set(submission_id, text);
    TrimMap_(s.submitted, MAX_SUBMITTED);
    s.pending.set(submission_id, { created_at: now() });
    s.run_version++;
    return "new";
  }

  /** Resolve a client run id: exact turn, explicit alias, or pending. */
  function ResolveTarget(sid, run_id) {
    const s = Ensure_(sid);
    PrunePending_(s);
    if (typeof run_id !== "string" || run_id === "") return { kind: "unknown" };
    if (run_id.startsWith("pending:")) {
      const sub = run_id.slice("pending:".length);
      if (s.aliases.has(sub)) return { kind: "turn", turn_id: s.aliases.get(sub) };
      if (s.pending.has(sub)) return { kind: "pending", submission_id: sub };
      return { kind: "unknown" };
    }
    return { kind: "turn", turn_id: run_id };
  }

  /**
   * Read-only twin of ResolveTarget (2026-10-27 watchdog F3): no Ensure_
   * (never creates a session row) and no PrunePending_ (never bumps
   * run_version) — liveness probes must not mutate registry state or emit
   * spurious run-version churn to snapshot consumers. Unpruned expired
   * pendings read as `pending`, which is the same non-claim answer the
   * pruned path would give; `turn` (the only claiming kind) is never pruned.
   */
  function PeekTarget(sid, run_id) {
    const s = sessions_.get(sid);
    if (!s) return { kind: "unknown" };
    if (typeof run_id !== "string" || run_id === "") return { kind: "unknown" };
    if (run_id.startsWith("pending:")) {
      const sub = run_id.slice("pending:".length);
      if (s.aliases.has(sub)) return { kind: "turn", turn_id: s.aliases.get(sub) };
      if (s.pending.has(sub)) return { kind: "pending", submission_id: sub };
      return { kind: "unknown" };
    }
    return { kind: "turn", turn_id: run_id };
  }

  function PruneIntents_(s) {
    const t = now();
    for (const [id, it] of s.intents) {
      if (t - it.created_at > INTENT_TTL_MS) s.intents.delete(id);
    }
    TrimMap_(s.intents, MAX_INTENTS);
  }

  /**
   * Get-or-create the intent. The target is fixed at creation: a re-sent
   * intent with a different run_id keeps its ORIGINAL target.
   */
  function BeginIntent(sid, intent_id, run_id) {
    const s = Ensure_(sid);
    PruneIntents_(s);
    const existing = s.intents.get(intent_id);
    if (existing) return { intent: existing, is_new: false };
    const intent = {
      intent_id,
      run_id,
      target: ResolveTarget(sid, run_id),
      result: null,
      turn_id: null,
      created_at: now(),
    };
    s.intents.set(intent_id, intent);
    return { intent, is_new: true };
  }

  function GetIntent(sid, intent_id) {
    return sessions_.get(sid)?.intents.get(intent_id) ?? null;
  }

  function FinishIntent(sid, intent_id, result, turn_id = null) {
    const it = GetIntent(sid, intent_id);
    if (!it || it.result !== null) return it;
    it.result = result;
    if (turn_id) it.turn_id = turn_id;
    return it;
  }

  /**
   * CLI run_control result (live OSC 9997). Returns intents that reached a
   * final result because of it.
   */
  function OnRunControl(sid, rc) {
    const s = sessions_.get(sid);
    if (!s || !rc || rc.process_nonce !== s.nonce) return [];
    const done = [];
    if (rc.op === "interrupt" && typeof rc.intent_id === "string") {
      const it = FinishIntent(sid, rc.intent_id, rc.result, rc.turn_id);
      if (it && it.result === rc.result) done.push(it);
    } else if (rc.op === "submit" && typeof rc.submission_id === "string") {
      if (s.pending.delete(rc.submission_id)) s.run_version++;
      const mapped = rc.result === "no_turn" ? "not_running" : "rejected";
      for (const it of s.intents.values()) {
        if (it.result === null && it.target.kind === "pending" && it.target.submission_id === rc.submission_id) {
          it.result = mapped;
          done.push(it);
        }
      }
    }
    return done;
  }

  function NextSeq(sid) {
    const s = Ensure_(sid);
    s.seq += 1;
    return s.seq;
  }

  function InterruptMode(sid) {
    const s = Ensure_(sid);
    // win32 门禁(spec §3.2): semantic interrupt 的 9996 输入帧同样被 ConPTY
    // 丢弃 —— 广播 legacy 让客户端走 raw 键中断(pi 后端同款先例)。
    // 门放在 Ensure_ 之后: 当前两处调用方(Projection :322 先 Ensure_,
    // HandleInterrupt 经 Owner() :174 已 Ensure_)行为与放前面逐字节一致;
    // 放后面对假想的未来新调用方更安全(不裸读未建会话)。
    if (IsWin32_()) return "legacy";
    if (s.backend === "pi") return "legacy";
    if (s.caps.semantic_interrupt) return "semantic";
    return "unknown";
  }

  /** Wire projection (status broadcasts, snapshot, session-list). */
  function Projection(sid) {
    const s = Ensure_(sid);
    PrunePending_(s);
    const turn = s.cli?.turn || null;
    const run_aliases = [];
    for (const [sub, t] of s.aliases) {
      if (t === turn) run_aliases.push({ pending_id: `pending:${sub}`, submission_id: sub, turn_id: t });
    }
    return {
      run_owner: OwnerOf_(s),
      run_version: s.run_version,
      run_id: turn,
      run_aliases,
      pending_submission_ids: [...s.pending.keys()],
      interrupt_mode: InterruptMode(sid),
    };
  }

  return {
    boot_nonce,
    SetBackend,
    Forget,
    Owner,
    ObserveCli,
    CliStatus,
    HasBoundProcess,
    RevokeAtomic_,
    BoundNonce,
    HasPending,
    Caps,
    RegisterSubmission,
    ResolveTarget,
    PeekTarget,
    BeginIntent,
    GetIntent,
    FinishIntent,
    OnRunControl,
    NextSeq,
    InterruptMode,
    Projection,
  };
}
