// web/server/services/shell-state.mjs
//
// Bubble shells panel — per-session shells cache (spec 2026-10-15
// bubble-shells-entry §5.1 / §7).
//
// Source of truth: the CLI state file's `shells` / `shell_control` fields
// (sessionDae sessionStateFile.ts), fed by session-state-scanner on every
// scan where the file is readable and its cli_pid matches the session PTY.
//
// Liveness three-gate (CLAUDE.md 断线重连):
//   - authority gate: PTY exit → ForceTerminal_ flips every running entry
//     to killed and broadcasts (the CLI cannot report its own death)
//   - wall-clock bounded staleness: stale = now - updated_at > 30s, computed
//     HERE with the server's clock (same host as the CLI). The browser may
//     sit on another machine — it never compares timestamps itself
//   - whole-block replace: every broadcast and every snapshot carries the
//     full list; a missed frame self-heals on the next one
//
// Broadcast gate is independent of the scanner's nine-key status tuple:
// JSON of {shells without output_path, shell_control, stale}.
// output_path never leaves the server (shell-output reads it via
// GetOutputPath_).
//
// In-memory only. A server restart rebuilds live sessions on the next scan;
// stopped sessions simply have no shells data (derived display state — no
// session-loss surface).

import { BroadcastSession } from "../utils/broadcast.mjs";
import { MakeShellsStateMessage } from "../protocol.mjs";

export const SHELL_STALE_MS = 30_000;

const TERMINAL_ = new Set(["completed", "failed", "killed"]);

function StripPath_(e) {
  const { output_path: _drop, ...rest } = e;
  return rest;
}

function SanitizeShells_(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    if (typeof e.task_id !== "string" || e.task_id === "") continue;
    const status = TERMINAL_.has(e.status) ? e.status : "running";
    out.push({ ...e, status });
  }
  return out;
}

export function CreateShellState(ctx) {
  /** @type {Map<string, {shells: object[], shell_control: boolean, updated_at: number, stale: boolean, last_key: string|null}>} */
  const sessions_ = new Map();

  function View_(entry) {
    return {
      shells: entry.shells.map(StripPath_),
      shell_control: entry.shell_control,
      stale: entry.stale,
    };
  }

  function MaybeBroadcast_(sid, entry) {
    const view = View_(entry);
    const key = JSON.stringify(view);
    if (key === entry.last_key) return;
    entry.last_key = key;
    try {
      BroadcastSession(ctx, sid, MakeShellsStateMessage(sid, view), "shells");
    } catch {
      // never let a broadcast failure break the scan
    }
  }

  /** Feed a fresh, pid-matched state file. Old CLIs (no `shells`) → no entry. */
  function Apply_(sid, file_state, now) {
    const shells = SanitizeShells_(file_state?.shells);
    if (shells === null) return;
    const updated_at = typeof file_state.updated_at === "number" ? file_state.updated_at : now;
    let entry = sessions_.get(sid);
    if (!entry) {
      entry = { shells: [], shell_control: false, updated_at, stale: false, last_key: null };
      sessions_.set(sid, entry);
    }
    entry.shells = shells;
    entry.shell_control = file_state.shell_control === true;
    entry.updated_at = updated_at;
    entry.stale = now - updated_at > SHELL_STALE_MS;
    MaybeBroadcast_(sid, entry);
  }

  /** No usable file this scan — only the staleness clock moves. */
  function Tick_(sid, now) {
    const entry = sessions_.get(sid);
    if (!entry) return;
    entry.stale = now - entry.updated_at > SHELL_STALE_MS;
    MaybeBroadcast_(sid, entry);
  }

  /** PTY gone: nothing can still be running; kill control is gone too. */
  function ForceTerminal_(sid) {
    const entry = sessions_.get(sid);
    if (!entry) return;
    entry.shells = entry.shells.map((e) => (e.status === "running" ? { ...e, status: "killed" } : e));
    entry.shell_control = false;
    MaybeBroadcast_(sid, entry);
  }

  function Get_(sid) {
    const entry = sessions_.get(sid);
    return entry ? View_(entry) : undefined;
  }

  function GetEntry_(sid, task_id) {
    const entry = sessions_.get(sid);
    if (!entry) return undefined;
    return entry.shells.find((e) => e.task_id === task_id);
  }

  function GetOutputPath_(sid, task_id) {
    const e = GetEntry_(sid, task_id);
    return typeof e?.output_path === "string" ? e.output_path : undefined;
  }

  /** Kill gate input: { running, shell_control, stale } for one task. */
  function KillGate_(sid, task_id) {
    const entry = sessions_.get(sid);
    const e = entry?.shells.find((x) => x.task_id === task_id);
    return {
      exists: e !== undefined,
      running: e?.status === "running",
      shell_control: entry?.shell_control === true,
      stale: entry?.stale === true,
    };
  }

  function Forget_(sid) {
    sessions_.delete(sid);
  }

  return { Apply_, Tick_, ForceTerminal_, Get_, GetEntry_, GetOutputPath_, KillGate_, Forget_ };
}
