// web/server/services/long-task-step-runner.mjs
//
// Starts one step process (spec §4.8): `sessionDae -p --verbose --output-format stream-json`, with the task's
// isolation (§4.2) and the prompt on stdin — a single argument is capped at 128 KiB on Linux, and nothing about the
// state dir appears on the command line. The process leads a group of its own, and its environment carries the call's
// tag; when the driver's wall clock runs out, and when the step ends, everything of the call is stopped
// (long-task-procs.mjs) — a step that ended does not get to leave a server running. The session is kept, in the
// scratch config dir: it is the step's own record, and what a resumable channel would build on (§4.8, B).
// RunCommand runs the task's other commands (checks, acceptance probes, init) the same way.

import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { ProcessStartTime } from "./long-task-lock.mjs";
import { StopGroup, StopCall, KILL_GRACE_MS } from "./long-task-procs.mjs";

export { KILL_GRACE_MS };
const STDOUT_TAIL_BYTES = 64 * 1024;
const STDERR_TAIL_BYTES = 8 * 1024;
// After the process exited and everything of the call is stopped, how long its pipes may stay open. Something that
// escaped both the group and the tag (it cleared its environment) can hold them forever; the run does not wait on it.
const PIPE_GRACE_MS = 3000;

// A process that never started: its command is not on the PATH, or its working directory does not exist.
export class SpawnError extends Error {
  constructor(message, { cwd_missing = false } = {}) {
    super(message);
    this.cwd_missing = cwd_missing;
  }
}

function SpawnError_(e, cwd) {
  // Node names the command when the directory is what is missing: say which.
  const cwd_missing = typeof cwd === "string" && !existsSync(cwd);
  return new SpawnError(cwd_missing ? `the working directory ${cwd} does not exist` : e?.message ?? String(e), { cwd_missing });
}

// Not --bare: it leaves a call Bash, Read and Edit only, and the review skills dispatch their reviewers as subagents.
// What --bare kept out stays out (spec §4.2): no settings but the call's own `settings` file and the machine's managed
// ones — not the clone's, whose env could re-point the model the task pinned —, no MCP server; the settings file turns
// hooks off, and the environment memory (long-task-isolation.mjs).
export function BuildStepArgs({ plugin_dirs = [], settings = null, add_dirs = [], contract_file = null, max_turns = null, max_budget_usd = null, model = null }) {
  const args = ["-p", "--verbose", "--output-format", "stream-json", "--dangerously-skip-permissions", "--setting-sources", "", "--strict-mcp-config"];
  for (const dir of plugin_dirs) args.push("--plugin-dir", dir);
  if (settings) args.push("--settings", settings);
  for (const dir of add_dirs) args.push("--add-dir", dir);
  if (contract_file) args.push("--append-system-prompt-file", contract_file);
  if (max_turns != null) args.push("--max-turns", String(max_turns));
  if (max_budget_usd != null) args.push("--max-budget-usd", String(max_budget_usd));
  if (model) args.push("--model", model);
  return args;
}

function Tail_(s, max) {
  return s.length > max ? s.slice(s.length - max) : s;
}

// ---- Windows batch-file commands ---------------------------------------------------------------------
//
// A direct CreateProcess on a .cmd/.bat is EINVAL on modern Node (18.20+); batch files run through the
// command interpreter. A configured cli_path on Windows is often exactly that — an npm-installed CLI IS
// a .cmd shim — so the runner routes batch commands through ComSpec with the standard `/d /s /c` form.
// The command line is pre-quoted per cmd's own rules and passed VERBATIM (Node joins it untouched): the
// leading command quoted, each argument quoted exactly when it carries whitespace or a quote, inner
// quotes doubled, and a trailing backslash doubled so it never escapes the closing quote. (The same
// approach cross-spawn documents; `%VAR%` inside the line still expands — accepted, as there.)
const CmdQuote_ = (s) => {
  s = String(s);
  if (s === "") return '""';
  if (!/[\s"]/.test(s)) return s;
  return `"${s.split('"').join('""').replace(/\\+$/, (m) => m + m)}"`;
};
const BatchInvocation_ = (command, args) => ({
  command: process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe",
  args: ["/d", "/s", "/c", CmdQuote_(command) + (args.length > 0 ? ` ${args.map(CmdQuote_).join(" ")}` : "")],
});

// The machinery both runners share: a process group of its own, the call stopped as a whole when the wall clock runs
// out, when the Tick is cut short (`signal`: a stop or a cancel) or when the process ends, pipes closed once nothing of
// the call is left. `on_out` sees stdout as it comes. Resolves { exit_code, signal, killed_by_driver, aborted,
// group_gone, stderr_tail }.
function Spawn_({ command, args, env, cwd, input, wall_ms, on_process, on_out, grace_ms, signal: abort = null }) {
  return new Promise((resolve, reject) => {
    const batch = process.platform === "win32" && /\.(cmd|bat)$/i.test(command) ? BatchInvocation_(command, args) : null;
    const child = spawn(batch?.command ?? command, batch?.args ?? args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(batch != null ? { windowsVerbatimArguments: true } : { detached: process.platform !== "win32" }),
    });
    const pgid = child.pid;
    const call = env?.LONG_TASK_CALL ?? null;
    let stderr = "";
    let killed_by_driver = false;
    let stopping = null;
    let failed = null;
    let settled = false;
    let timer = null;
    let pipe_timer = null;
    let aborted = false;
    // Cut short by the Tick (a stop or a cancel): the call ends now, whatever it was doing.
    const OnAbort = () => {
      aborted = true;
      Stop();
    };
    const Stop = () => (stopping ??= pgid == null ? Promise.resolve(true) : (async () => {
      const group_gone = await StopGroup(pgid, { grace_ms });
      // What left the group (setsid, a daemonizing tool) still carries the call's tag.
      if (call) await StopCall({ call, grace_ms });
      return group_gone;
    })());
    const Settle = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(pipe_timer);
      abort?.removeEventListener("abort", OnAbort);
      fn();
    };

    child.on("error", (e) => {
      failed ??= e;
      // It never started: there is nothing to wait for.
      if (pgid == null) Settle(() => reject(SpawnError_(e, cwd)));
    });
    // Decoded as a stream: a character split across two reads stays whole.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", on_out);
    child.stderr.on("data", (s) => {
      stderr = Tail_(stderr + s, STDERR_TAIL_BYTES);
    });
    // A process that exits early closes its stdin: that is its business, not an error of ours.
    child.stdin.on("error", () => {});

    if (pgid != null) {
      try {
        on_process?.({ pid: child.pid, pgid, start_time: ProcessStartTime(child.pid) });
      } catch (e) {
        failed = e;
        Stop();
      }
      if (!failed) child.stdin.end(input);
    }
    timer = setTimeout(() => {
      killed_by_driver = true;
      Stop();
    }, wall_ms);
    timer.unref?.();
    if (abort?.aborted) OnAbort();
    else abort?.addEventListener("abort", OnAbort, { once: true });
    // What the process leaves running when it ends goes with it. If something escaped everything and holds the
    // pipes, they are closed on our side after a grace period.
    child.on("exit", () => {
      Stop().then(() => {
        pipe_timer = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }, PIPE_GRACE_MS);
        pipe_timer.unref?.();
      });
    });
    child.on("close", async (exit_code, signal) => {
      const group_gone = await Stop();
      Settle(() => (failed ? reject(failed) : resolve({ exit_code, signal, killed_by_driver, aborted, group_gone, stderr_tail: stderr })));
    });
  });
}

// Runs one step process to its end. `on_process` gets { pid, pgid, start_time } as soon as it exists; if it throws
// (the driver lost its lock, say), the process is stopped and the run rejects with that error. `texts`: the main
// thread's messages as text, in order — the last MAIN_TEXTS of them, each to MAIN_TEXT_BYTES —, since the CLI's result
// is only the last one, and a review's result may sit in one before it (long-task-step-exec.mjs).
const MAIN_TEXTS = 40;
const MAIN_TEXT_BYTES = 1024 * 1024;
export async function RunStepProcess({ command, args_prefix = [], args, env, cwd, prompt, wall_ms, on_process, stream_file = null, grace_ms = KILL_GRACE_MS, signal = null, on_event = null }) {
  const raw = stream_file ? createWriteStream(stream_file) : null;
  let buf = "";
  let stdout_tail = "";
  let result = null;
  let api_error = null;
  let session_id = null;
  let model = null;
  const texts = [];
  const OnOut = (s) => {
    raw?.write(s);
    stdout_tail = Tail_(stdout_tail + s, STDOUT_TAIL_BYTES);
    buf += s;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (on_event != null) {
        try { on_event(m); } catch { /* 观测回调（如回复流式抽取）失败不影响解析 */ }
      }
      if (m?.type === "system" && m.subtype === "init") {
        session_id = m.session_id ?? session_id;
        model = m.model ?? model;
      } else if (m?.type === "assistant" && !m.parent_tool_use_id) {
        // Only the main thread's last word counts: a run that recovered from an error is not an error.
        api_error = m.error ?? null;
        // One message may come as several events, one per content block, under one id.
        const text = (Array.isArray(m.message?.content) ? m.message.content : []).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n");
        const id = m.message?.id ?? null;
        const last = texts.at(-1);
        if (last && id !== null && last.id === id) {
          if (text) last.text = `${last.text}${last.text ? "\n" : ""}${text}`.slice(0, MAIN_TEXT_BYTES);
        } else {
          texts.push({ id, text: text.slice(0, MAIN_TEXT_BYTES) });
          if (texts.length > MAIN_TEXTS) texts.shift();
        }
      } else if (m?.type === "result") {
        result = m;
      }
    }
  };
  try {
    const r = await Spawn_({ command, args: [...args_prefix, ...args], env, cwd, input: prompt, wall_ms, on_process, on_out: OnOut, grace_ms, signal });
    return {
      ...r,
      result,
      api_error,
      session_id,
      model,
      texts: texts.map((t) => t.text).filter((t) => t.trim()),
      cost_usd: typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null,
      stdout_tail,
    };
  } finally {
    if (raw) await new Promise((res) => raw.end(res));
  }
}

// Runs a task command — a check, an acceptance probe, an init command — the way a step runs. Output is kept up to
// `max_bytes`. A command that never started ran and failed: it resolves with exit_code null (never a success) and
// `spawn_error` saying why, for the caller to judge like any failure — not as a crash of the driver.
export async function RunCommand({ command, args = [], env, cwd, wall_ms, on_process, input = "", max_bytes = 64 * 1024 * 1024, grace_ms = KILL_GRACE_MS, signal = null }) {
  let stdout = "";
  let r;
  try {
    r = await Spawn_({
      command,
      args,
      env,
      cwd,
      input,
      wall_ms,
      on_process,
      on_out: (s) => {
        if (stdout.length < max_bytes) stdout += s;
      },
      grace_ms,
      signal,
    });
  } catch (e) {
    if (!(e instanceof SpawnError)) throw e;
    return { exit_code: null, signal: null, killed_by_driver: false, aborted: false, group_gone: true, stderr_tail: e.message, stdout: "", spawn_error: e.message, cwd_missing: e.cwd_missing };
  }
  return { ...r, stdout };
}
