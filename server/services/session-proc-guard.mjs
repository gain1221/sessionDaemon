// web/server/services/session-proc-guard.mjs
//
// D2 spawn 守卫：拉起 CLI 前清扫「同一个 session 已经存活的 CLI 进程」。
//
// 背景（s44 200G swap 事故 / issue !72）：PtyManager.Spawn 只查内存 ptys_ map，
// 上个 server 实例留下的孤儿 CLI 完全不可见；boot auto-respawn 每次重启给同一
// session 再拉一个 --resume，3 个月叠加出 36 个同 session 进程。
//
// 匹配规则：argv 中 --resume / --session-id 的下一个 token，剥掉 relay 的
// `happy-` 前缀后与目标 session id 相等。comm 先过滤（sessionDae / pi），
// 避免每次 spawn 全量读 /proc/*/cmdline。
//
// 杀法：SIGKILL（实测 CLI 捕获 SIGTERM 但不退出，宽限等于白等且留双写窗口）。
// 仅当真的杀到了进程才做有界同步等待，常规路径（无旧进程）不阻塞事件循环。

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { StripRelaySidPrefixForCli } from "./session-id.mjs";

const DEFAULT_WAIT_MS = 1000;
const POLL_MS = 20;
const COMM_ALLOWLIST = new Set(["sessionDae", "pi"]);

/**
 * 找出 argv 指向该 session 的存活 CLI 进程。
 * @param {string} session_id — web session id（可带 `happy-` 前缀）
 * @param {{proc_root?: string}} [opts]
 * @returns {{pid:number, ppid:number, state:string, comm:string, argv:string[]}[]}
 */
export function FindSessionProcs_(session_id, opts = {}) {
  const proc_root = opts.proc_root || "/proc";
  const want = StripRelaySidPrefixForCli(session_id);
  if (!want) return [];
  let entries;
  try { entries = readdirSync(proc_root); } catch { return []; } // 非 Linux / 不可读

  const out = [];
  for (const name of entries) {
    if (!/^[0-9]+$/.test(name)) continue;
    const pid = parseInt(name, 10);
    let stat;
    try { stat = readFileSync(join(proc_root, name, "stat"), "utf8"); }
    catch { continue; } // ESRCH/ENOENT：扫描途中进程消失
    const last_paren = stat.lastIndexOf(")");
    if (last_paren < 0) continue;
    const comm = stat.slice(stat.indexOf("(") + 1, last_paren);
    if (!COMM_ALLOWLIST.has(comm)) continue;
    // fields after comm: state(0) ppid(1) pgrp(2) session(3) ...
    const fields = stat.slice(last_paren + 2).trim().split(/\s+/);
    const state = fields[0];
    const ppid = parseInt(fields[1], 10) || 0;
    if (state === "Z") continue; // 僵尸不可杀也无意义
    let argv = [];
    try {
      argv = readFileSync(join(proc_root, name, "cmdline"), "utf8").split("\0").filter(Boolean);
    } catch { continue; }
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      let token = null;
      if (arg === "--resume" || arg === "--session-id") {
        if (i + 1 >= argv.length) break; // 末尾无值：不可能是目标
        token = argv[i + 1];
      } else if (arg.startsWith("--resume=")) {
        token = arg.slice("--resume=".length);
      } else if (arg.startsWith("--session-id=")) {
        token = arg.slice("--session-id=".length);
      } else {
        continue;
      }
      if (StripRelaySidPrefixForCli(token) !== want) continue;
      out.push({ pid, ppid, state, comm, argv });
      break;
    }
  }
  return out;
}

/**
 * SIGKILL 该 session 的所有存活 CLI 进程，并在有界时间内等它们消失。
 * @param {string} session_id
 * @param {{proc_root?: string, wait_ms?: number, kill?: Function, sleep?: Function}} [opts]
 * @returns {{killed:number[], timed_out:boolean}}
 */
export function KillStaleSessionProcs_(session_id, opts = {}) {
  const proc_root = opts.proc_root || "/proc";
  const wait_ms = opts.wait_ms ?? DEFAULT_WAIT_MS;
  const kill = opts.kill || process.kill;
  const sleep = opts.sleep || SleepSync_;

  const procs = FindSessionProcs_(session_id, { proc_root });
  if (procs.length === 0) return { killed: [], timed_out: false }; // 无命中 → 不等待

  const killed = [];
  for (const p of procs) {
    try {
      kill(p.pid, "SIGKILL");
      killed.push(p.pid);
    } catch (e) {
      // ESRCH = 扫描与 kill 之间已经死了，正常；其它错误记 warn 但绝不抛
      // —— 守卫是防御层，不能阻断会话启动。
      if (e?.code !== "ESRCH") {
        console.warn(`[session-proc-guard] SIGKILL ${p.pid} failed: ${e?.message}`);
      }
    }
  }
  if (killed.length === 0) return { killed, timed_out: false };

  // 没有 SharedArrayBuffer 就无法有界同步等待：退化为「杀完立即返回」，绝不
  // 忙等（spec §6.3）。注入 sleep 的调用方（单测）不受此限制。
  if (!opts.sleep && typeof SharedArrayBuffer === "undefined") {
    console.warn("[session-proc-guard] SharedArrayBuffer unavailable — 不等待，直接返回");
    return { killed, timed_out: false };
  }

  const start = Date.now();
  let alive = killed.filter((pid) => existsSync(join(proc_root, String(pid))));
  while (alive.length > 0 && Date.now() - start < wait_ms) {
    sleep(POLL_MS);
    alive = alive.filter((pid) => existsSync(join(proc_root, String(pid))));
  }
  return { killed, timed_out: alive.length > 0 };
}

/** 有界同步睡眠（spawn 路径专用）。SharedArrayBuffer 不可用 → 直接返回。 */
function SleepSync_(ms) {
  if (typeof SharedArrayBuffer === "undefined") return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
