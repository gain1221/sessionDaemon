// sessionDae/cli/src/tools/bash.mjs
//
// Bash 工具：在会话工作目录执行 shell 命令（Windows 优先 Git Bash），支持超时、
// Ctrl-C 中断（结束子进程树）与输出上限；同时提供命令只读判定（用于权限策略）。

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const OUTPUT_LIMIT_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;

export function DetectShell_({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== "win32") return { kind: "bash", file: env.SHELL || "/bin/bash" };
  const explicit = env.SESSIONDAE_BASH || "";
  if (explicit && exists(explicit)) return { kind: "bash", file: explicit };
  const local = env.LOCALAPPDATA || "";
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    "C:\\Git\\bin\\bash.exe",
    local ? join(local, "Programs", "Git", "bin", "bash.exe") : "",
  ];
  for (const c of candidates) {
    if (c && exists(c)) return { kind: "bash", file: c };
  }
  const path_val = env.PATH || env.Path || "";
  for (const dir of String(path_val).split(";")) {
    const d = dir.trim();
    if (!d || /windowsapps/i.test(d)) continue;
    const p = join(d, "bash.exe");
    if (exists(p)) return { kind: "bash", file: p };
  }
  return { kind: "cmd", file: env.ComSpec || "cmd.exe" };
}

export function KillChildTree_(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      return;
    } catch { /* fall through */ }
  }
  try { child.kill("SIGKILL"); } catch { /* ignore */ }
}

const READ_ONLY_CMDS = new Set([
  "ls", "cat", "head", "tail", "less", "more", "wc", "stat", "file", "strings", "jq", "awk", "cut", "sort", "uniq", "tr",
  "find", "grep", "rg", "ag", "ack", "locate", "which", "whereis", "pwd", "tree", "du", "echo", "printf", "true", "false", ":",
]);

const GIT_READ_ONLY_SUBCMDS = new Set([
  "status", "diff", "log", "show", "rev-parse", "ls-files", "blame", "grep", "describe", "shortlog", "reflog", "cat-file",
]);
const GIT_BRANCH_DANGEROUS = /^(?:-[dDmMcCfF]|--delete|--move|--copy|--force|--set-upstream-to|--unset-upstream|--edit-description)\b/;
const GIT_TAG_DANGEROUS = /^(?:-[adfmsu]|--delete|--annotate|--force|--sign|--message)\b/;
const GIT_REMOTE_DANGEROUS = /^(?:add|remove|rm|rename|set-url|set-head|set-branches|prune|update)\b/;

/** 只读命令判定（权限策略用；宁可保守）：禁止重定向、命令替换、反引号与写操作。 */
export function IsReadOnlyBashCommand_(command) {
  const cmd = String(command || "").trim();
  if (!cmd) return false;
  if (/[>`]|\$\(|`/.test(cmd)) return false;
  const segments = cmd.split(/\|\||&&|[;|\n]/).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    // 命令内的重定向/替换已由整体检查拒绝；这里逐段检查命令名与危险参数。
    const tokens = seg.split(/\s+/).filter(Boolean);
    let idx = 0;
    // 跳过前置环境变量赋值（FOO=bar cmd ...），但变量值中的替换已在上方拒绝
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++;
    if (idx >= tokens.length) return false;
    const bin = tokens[idx].replace(/^.*[\\/]/, "").toLowerCase();
    const rest = tokens.slice(idx + 1);
    if (bin === "env") {
      // env 后跟命令时递归检查剩余命令
      if (rest.length === 0) continue;
      return IsReadOnlyBashCommand_(rest.join(" "));
    }
    if (bin === "git") {
      const sub = (rest.find((t) => !t.startsWith("-")) || "").replace(/^-.*/, "");
      if (GIT_READ_ONLY_SUBCMDS.has(sub)) continue;
      if (sub === "branch") {
        if (rest.slice(1).some((t) => GIT_BRANCH_DANGEROUS.test(t))) return false;
        continue;
      }
      if (sub === "tag") {
        if (rest.slice(1).some((t) => GIT_TAG_DANGEROUS.test(t))) return false;
        continue;
      }
      if (sub === "remote") {
        const action = rest.slice(1).find((t) => !t.startsWith("-")) || "";
        if (action && GIT_REMOTE_DANGEROUS.test(action)) return false;
        continue;
      }
      return false;
    }
    if (!READ_ONLY_CMDS.has(bin)) return false;
    if (bin === "find" && rest.some((t) => ["-exec", "-execdir", "-delete", "-ok", "-okdir", "-fprint", "-fls"].includes(t))) return false;
    if (bin === "awk" && rest.some((t) => /system\s*\(|print[^;]*>|\|&/.test(t))) return false;
    if (bin === "sed" && rest.some((t) => /^-[^\s]*i/.test(t))) return false;
  }
  return true;
}

function AppendLimited_(state, chunk) {
  if (state.size >= OUTPUT_LIMIT_BYTES) {
    state.truncated = true;
    return;
  }
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
  const room = OUTPUT_LIMIT_BYTES - state.size;
  if (buf.length > room) {
    state.parts.push(buf.subarray(0, room));
    state.size += room;
    state.truncated = true;
  } else {
    state.parts.push(buf);
    state.size += buf.length;
  }
}

export async function ExecuteBashTool_(input, opts = {}) {
  const command = String(input?.command ?? "");
  if (!command.trim()) throw new Error("command 不能为空");
  const timeout_ms = Math.min(MAX_TIMEOUT_MS, Math.max(1000, Number(input?.timeout) || DEFAULT_TIMEOUT_MS));
  const shell = opts.shell || DetectShell_();
  const args = shell.kind === "bash" ? ["-c", command] : ["/d", "/s", "/c", command];
  const cwd = opts.cwd || process.cwd();
  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timer = null;
    let child;
    const stdout = { parts: [], size: 0, truncated: false };
    const stderr = { parts: [], size: 0, truncated: false };
    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (opts.signal) {
        try { opts.signal.removeEventListener("abort", onAbort); } catch { /* ignore */ }
      }
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => {
      KillChildTree_(child);
      const err = new Error("aborted");
      err.name = "AbortError";
      finish(rejectPromise, err);
    };
    try {
      child = spawn(shell.file, args, {
        cwd,
        env: opts.env || process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      opts.on_child?.(child);
    } catch (err) {
      finish(rejectPromise, err);
      return;
    }
    child.stdout?.on("data", (chunk) => AppendLimited_(stdout, chunk));
    child.stderr?.on("data", (chunk) => AppendLimited_(stderr, chunk));
    if (opts.signal) {
      if (opts.signal.aborted) { onAbort(); return; }
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    timer = setTimeout(() => {
      KillChildTree_(child);
      finish(rejectPromise, new Error(`命令执行超时（超过 ${timeout_ms}ms）`));
    }, timeout_ms);
    timer.unref?.();
    child.on("error", (err) => {
      finish(rejectPromise, new Error(`无法启动 shell：${err?.message || err}`));
    });
    child.on("close", (code, signal) => {
      const out_text = Buffer.concat(stdout.parts).toString("utf8");
      const err_text = Buffer.concat(stderr.parts).toString("utf8");
      const chunks = [];
      if (out_text) chunks.push(out_text.replace(/\s+$/, ""));
      if (err_text) chunks.push((out_text ? "\n[stderr]\n" : "") + err_text.replace(/\s+$/, ""));
      if (stdout.truncated || stderr.truncated) chunks.push("\n…（输出过长，已截断）");
      if (code !== 0 && code !== null) chunks.push(`\n[Exit code: ${code}]`);
      if (signal) chunks.push(`\n[Signal: ${signal}]`);
      finish(resolvePromise, chunks.join("") || "(no output)");
    });
  });
}
