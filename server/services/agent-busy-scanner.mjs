// web/server/services/agent-busy-scanner.mjs
//
// Subagent guard (spec 2026-06-08 §5/§8): periodically scans
// ~/.claude/agent-busy/ for live proper-lockfile locks. A live lock means a
// sessionDae CLI has one or more subagents/forks running, even if the main PTY
// shows idle. The installer ORs HasActive() into any_agent_busy so auto-install
// never interrupts background agent work.
//
// fail-CLOSED: any "don't know" → treat as busy. If the scanner can't run
// (dir unwritable), HasActive() returns true forever and we alert ops.

import {
  readFileSync, readdirSync, mkdirSync, rmSync, unlinkSync, statSync, existsSync,
} from "node:fs";
import { resolve } from "node:path";
import { execSync } from "node:child_process";
import os from "node:os";
import lockfile from "proper-lockfile";

const SCAN_INTERVAL_MS = 10_000;
const LOCK_STALE_MS = 120_000;
const AGENT_BUSY_DIRNAME = "agent-busy";
// Sentinel files are tiny JSON blobs (boot_id + a few fields). A reasonable
// well-formed sentinel is well under 1KB; cap at 4KB to defend against
// either a buggy CLI dumping pages of JSON, an attacker dropping a giant
// file in the shared dir, or random binary garbage that JSON.parse would
// otherwise read fully into memory before failing.
const SENTINEL_MAX_BYTES = 4 * 1024;

/**
 * @param {object} ctx — AppContext (uses ctx.config.effective_home, ctx.wss)
 * @param {object} [hooks]
 * @param {(msg: object) => void} [hooks.broadcast]
 */
export function CreateAgentBusyScanner(ctx, hooks = {}) {
  const dir = resolve(ctx.config.effective_home, ".claude", AGENT_BUSY_DIRNAME);
  const broadcast_fn = hooks.broadcast || ((msg) => {
    if (!ctx.wss) return;
    const payload = JSON.stringify(msg);
    for (const c of ctx.wss.clients) {
      if (c.readyState === c.OPEN) c.send(payload);
    }
    try { ctx?.node_mirror_publish?.(msg, msg?.session_id ?? null); } catch {}
  });

  let timer = null;
  let disabled = false;
  let disabled_reason = null;
  let active_cached = false;
  let last_scan_at = 0;
  let boot_id_cache = null;

  function BootId_() {
    if (boot_id_cache) return boot_id_cache;
    try {
      boot_id_cache = (hooks.boot_id ?? ComputeBootId_)();
    } catch {
      // Restricted hosts can deny both sysctl and os.uptime. Never infer a reboot.
      return null;
    }
    return boot_id_cache;
  }

  function Disable_(reason) {
    if (disabled) return;
    disabled = true;
    disabled_reason = reason;
    console.warn(`[agent-busy-scanner] disabled (fail-CLOSED, HasActive→true): ${reason}`);
    try { broadcast_fn({ type: "auto-update-scanner-disabled", reason }); } catch { /* ignore */ }
  }
  function ForceDisabled_(reason) { Disable_(reason); }   // test hook

  function ForceClean_(target) {
    try { rmSync(target + ".lock", { recursive: true, force: true }); } catch (e) {
      if (e.code !== "ENOENT") console.warn(`[agent-busy-scanner] rm lock failed: ${e.message}`);
    }
    try { unlinkSync(target); } catch (e) {
      if (e.code !== "ENOENT") console.warn(`[agent-busy-scanner] unlink sentinel failed: ${e.message}`);
    }
  }

  function ScanOnce_() {
    // (async to mirror lockfile.check's promise API; resolves with active bool)
    return new Promise((resolveP) => {
      if (disabled) { active_cached = true; resolveP(true); return; }
      let entries;
      try {
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        entries = readdirSync(dir);
      } catch (e) {
        Disable_(`scan failed: ${e.message}`);
        active_cached = true; resolveP(true); return;
      }

      const sentinels = entries.filter(
        (n) => !n.endsWith(".lock") && !/\.tmp\.\d+$/.test(n),
      );
      const lock_dirs = entries.filter((n) => n.endsWith(".lock"));
      const sentinel_set = new Set(sentinels);

      const checks = [];
      let any_active = false;

      // --- 入口 A:哨兵枚举 ---
      for (const name of sentinels) {
        const target = resolve(dir, name);
        let meta;
        try {
          // Size guard: avoid reading runaway files into memory before
          // JSON.parse rejects them. Anything over SENTINEL_MAX_BYTES is
          // not a real CLI sentinel; treat it like an unreadable parse
          // (fail-CLOSED, leave on disk for ops to inspect).
          //
          // Accepted TOCTOU: a sentinel could grow between statSync and
          // readFileSync. The threat model is a shared dir on the user's
          // own machine (not network-attacker reachable), and the worst
          // case is a single large read that JSON.parse rejects — still
          // caught by the try/catch below (fail-CLOSED, sentinel
          // preserved on disk). Not worth a second statSync round-trip.
          const st = statSync(target);
          if (st.size > SENTINEL_MAX_BYTES) {
            continue;
          }
          meta = JSON.parse(readFileSync(target, "utf-8"));
        } catch {
          // fail-CLOSED:读/解析失败可能是写入中 race,跳过且不删
          continue;
        }
        const boot_id = BootId_();
        if (boot_id != null && (!meta || meta.boot_id !== boot_id)) {
          // 跨重启残留(或写坏的 boot_id)→ 强制清
          ForceClean_(target);
          continue;
        }
        checks.push(
          lockfile.check(target, { stale: LOCK_STALE_MS, realpath: false })
            .then((fresh) => { if (fresh) any_active = true; else ForceClean_(target); })
            .catch(() => {
              // fail-CLOSED: an unknown lock state means we don't know if a
              // CLI is busy. Treat as active so install pauses this round;
              // a transient EACCES recovers on the next scan, while a
              // systematic failure keeps the install gate shut (rather
              // than silently letting it through). Don't ForceClean_ —
              // never delete a sentinel we couldn't read.
              any_active = true;
            }),
        );
      }

      // --- 入口 B:孤儿 .lock/(无同名哨兵)---
      for (const lname of lock_dirs) {
        const base = lname.slice(0, -".lock".length);
        if (sentinel_set.has(base)) continue; // 由入口 A 处理
        const lpath = resolve(dir, lname);
        try {
          const age = Date.now() - statSync(lpath).mtimeMs;
          if (age > LOCK_STALE_MS) rmSync(lpath, { recursive: true, force: true });
          // else:可能是别的实例正在写哨兵的 race 窗口,放下一轮
        } catch (e) {
          if (e.code !== "ENOENT") console.warn(`[agent-busy-scanner] orphan lock: ${e.message}`);
        }
      }

      Promise.all(checks).then(() => {
        active_cached = any_active;
        last_scan_at = Date.now();
        resolveP(any_active);
      });
    });
  }

  function Start_() {
    if (timer) return;
    // 立即扫一轮(boot 时已有 lock 不丢信号),失败则 disabled。
    ScanOnce_().catch((e) => Disable_(`initial scan threw: ${e.message}`));
    timer = setInterval(() => { ScanOnce_().catch(() => {}); }, SCAN_INTERVAL_MS);
    timer.unref();
  }
  function Stop_() { if (timer) { clearInterval(timer); timer = null; } }

  function HasActive_() { return disabled ? true : active_cached; }

  return {
    Start: Start_, Stop: Stop_,
    HasActive: HasActive_,
    ScanOnce_, BootId_, ForceDisabled_,
    get disabled_() { return disabled; },
    get disabled_reason_() { return disabled_reason; },
    get last_scan_at_() { return last_scan_at; },
  };
}

function ComputeBootId_() {
  // Linux
  try {
    const v = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    if (v) return v;
  } catch { /* not linux / EACCES */ }
  // macOS: sysctl kern.boottime → "{ sec = 1717.., usec = .. }"
  try {
    const out = execSync("sysctl -n kern.boottime", { encoding: "utf8" });
    const m = out.match(/sec\s*=\s*(\d+)/);
    if (m) return `mac-boot-${m[1]}`;
  } catch { /* not mac */ }
  // fallback:精度低但稳定串
  return `fallback-${os.hostname()}-${Math.floor(Date.now() / 1000 - os.uptime())}`;
}
