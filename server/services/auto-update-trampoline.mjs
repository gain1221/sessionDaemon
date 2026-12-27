// web/server/services/auto-update-trampoline.mjs
//
// Standalone install runner. Run by a node binary copied to /tmp; runs
// AFTER sessionDae has exited. NEVER import from web/server/... — this
// file must work even after services/ is wiped by install.sh.
//
// Argv: [trampoline.mjs, /tmp/.../state.json]
// state.json keys (validated): tarball_path, project_staging, parent_pid,
//   port, home_dir, version, state_dir, tmp_dir, project_id.
// Optional: expected_size (number), expected_md5 (32-char hex). When
//   present, the trampoline rejects tarballs whose bytes don't match —
//   prevents the 0.0.71-style death spiral where a truncated artifact
//   stayed on disk forever because tar failed and we never cleaned up.

import { spawnSync } from "node:child_process";
import {
  readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync, statSync,
  createReadStream,
} from "node:fs";
import { resolve, normalize, sep, dirname, basename, isAbsolute } from "node:path";
import { createHash } from "node:crypto";

const PARENT_EXIT_TIMEOUT_MS = 30_000;
const POLL_MS = 250;

export function ValidateState_(s) {
  if (!s || typeof s !== "object") return { ok: false, why: "not-object" };
  for (const k of [
    "tarball_path", "project_staging", "parent_pid", "port",
    "home_dir", "version", "state_dir", "tmp_dir", "project_id",
  ]) {
    if (s[k] == null) return { ok: false, why: `missing-${k}` };
  }
  if (typeof s.parent_pid !== "number" || s.parent_pid <= 0) return { ok: false, why: "bad-parent_pid" };
  if (typeof s.port !== "number" || s.port <= 0) return { ok: false, why: "bad-port" };
  if (typeof s.home_dir !== "string" || !isAbsolute(s.home_dir) || s.home_dir.split(sep).includes("..")) return { ok: false, why: "bad-home_dir" };
  if (typeof s.state_dir !== "string" || !isAbsolute(s.state_dir) || s.state_dir.split(sep).includes("..")) return { ok: false, why: "bad-state_dir" };
  return { ok: true };
}

/** Defense-in-depth: tarball_path must canonicalize to a child of project_staging. */
export function ValidateTarballPathInsideStaging_(tarball_path, project_staging) {
  try {
    const t = normalize(tarball_path);
    const p = normalize(project_staging);
    const p_with_sep = p.endsWith(sep) ? p : p + sep;
    return t.startsWith(p_with_sep);
  } catch { return false; }
}

export function ProcessExited_(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch { return true; }
}

export async function WaitForCondition_(check, { timeout_ms, poll_ms }) {
  const deadline = Date.now() + timeout_ms;
  while (Date.now() < deadline) {
    let val;
    try { val = await check(); } catch { val = false; }
    if (val) return true;
    await new Promise((r) => setTimeout(r, poll_ms));
  }
  return false;
}

function AppendLog_(state_dir, line) {
  try {
    mkdirSync(state_dir, { recursive: true });
    const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
    writeFileSync(resolve(state_dir, "update.log"), `[${stamp}] ${line}\n`, { flag: "a" });
  } catch { /* ignore */ }
}

/** Stream md5 of *path*. Resolves to "" on read failure (not throw — the
 *  caller treats empty as "could not verify" and proceeds).
 *
 *  SYNC WITH `auto-update-client.mjs :: ComputeFileMd5_`. Duplicated on
 *  purpose: this module gets copied to /tmp by the spawn step in
 *  auto-update-installer.mjs and runs after install.sh has wiped
 *  web/server/services/ — so importing from a sibling module is not an
 *  option. Keep both implementations byte-equivalent (same hash algo,
 *  same "" on error) so the post-download check (client) and the
 *  pre-extract check (here) never disagree on the same file.
 */
export function ComputeMd5_(path) {
  return new Promise((resolve_) => {
    try {
      const h = createHash("md5");
      const s = createReadStream(path);
      s.on("data", (c) => h.update(c));
      s.on("end", () => resolve_(h.digest("hex")));
      s.on("error", () => resolve_(""));
    } catch { resolve_(""); }
  });
}

/** Wipe the staged tarball and meta file so the next autoupdate tick
 *  starts from a clean state instead of looping on the same bad file.
 *  Called when the tarball is missing/wrong-size/wrong-md5 OR when tar
 *  -xzf fails (which both mean the bytes on disk are unusable). */
export function CleanupStaging_(state_dir, project_staging, tarball_path, project_id) {
  try { rmSync(tarball_path, { force: true }); } catch {}
  try { rmSync(resolve(project_staging, "meta"), { force: true }); } catch {}
  AppendLog_(state_dir, `[${project_id}] trampoline cleaned staged artifact + meta`);
}

// Trampoline failure-state file name. MUST match the constant in
// web/server/services/auto-update-client-state.mjs (FAIL_STATE_FILE_NAME).
// This file is duplicated here because the trampoline runs as a standalone
// binary after install.sh has wiped services/ — it cannot import the module.
const FAIL_STATE_FILE_NAME = "trampoline_fail";

/**
 * Record the trampoline outcome so the client-side circuit breaker can
 * decide whether to re-stage this version. exit 0 clears the breaker;
 * exit 6 (tar failure) / 7 (no install.sh) increment it; other exits are
 * left untouched (the client treats them as "don't burn the breaker").
 *
 * Format: two lines — `<version>\n<count>\n`. Keeping the persistence logic
 * inline (vs. calling RecordTrampolineOutcome_) because the trampoline
 * cannot import the client-state module after install wipes services/.
 *
 * SYNC WITH: auto-update-client-state.mjs :: RecordTrampolineOutcome_.
 * If you change the file format or exit-code policy, update both.
 */
export function RecordTrampolineOutcome_(state_dir, version, exit_code) {
  if (!state_dir || !version) return;
  try {
    const path = resolve(state_dir, FAIL_STATE_FILE_NAME);
    const FAIL_EXITS = new Set([6, 7]);
    let prev_version = null;
    let prev_count = 0;
    try {
      const prev = readFileSync(path, "utf-8").split("\n");
      prev_version = (prev[0] || "").trim() || null;
      const parsed = parseInt((prev[1] || "0").trim(), 10);
      prev_count = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch { /* missing/corrupt → treat as zero state */ }

    let next_version = prev_version;
    let next_count = prev_count;
    if (exit_code === 0) {
      next_version = version;
      next_count = 0;
    } else if (FAIL_EXITS.has(exit_code)) {
      if (prev_version !== version) {
        next_version = version;
        next_count = 1;
      } else {
        next_count = prev_count + 1;
      }
    } else {
      // exit 8 (install-logic) / unknown → leave state alone.
      return;
    }
    writeFileSync(path, `${next_version}\n${next_count}\n`);
  } catch { /* best-effort; never throw from exit-path state write */ }
}

export function NormalizeVersionFile_(state_dir, project_id) {
  const version_path = resolve(state_dir, `${project_id}.version`);
  try {
    const raw = readFileSync(version_path, "utf-8");
    const first = raw.split("\n")[0].trim();
    if (first && raw.trimEnd() !== first) {
      writeFileSync(version_path, `${first}\n`);
    }
  } catch { /* missing version file is fine */ }
}

/** Best-effort recursive remove of the trampoline tmp dir. Used by every
 *  non-success exit path so a missed cleanup never leaks ~116 MB to /tmp.
 *  Defense-in-depth: only deletes paths whose basename matches the
 *  `sessionDae-update-` prefix (the pattern produced by mkdtempSync), so a
 *  miswired caller cannot rmSync /etc, $HOME, etc.
 *  Tolerates null/undefined/missing paths — exit handlers must not throw. */
export function CleanupTmpDir_(tmp_dir) {
  if (!tmp_dir || typeof tmp_dir !== "string") return;
  const name = basename(tmp_dir);
  if (!/^sessionDae-update-/.test(name)) return;
  try { rmSync(tmp_dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function Run_(state_path) {
  // tmp_fallback: when state.json is unreadable / unparseable / invalid, we
  // never get s.tmp_dir — but the trampoline tmp dir is always the parent
  // of state_path (auto-update-installer.mjs writes state.json into it).
  // dirname(state_path) gives us the right cleanup target without parsing.
  const tmp_fallback = (() => { try { return dirname(state_path); } catch { return null; } })();

  let raw;
  try { raw = readFileSync(state_path, "utf-8"); }
  catch (err) {
    console.error(`[trampoline] cannot read state: ${err.message}`);
    CleanupTmpDir_(tmp_fallback);
    process.exit(2); return;
  }
  let s;
  try { s = JSON.parse(raw); }
  catch (err) {
    console.error(`[trampoline] bad state json: ${err.message}`);
    CleanupTmpDir_(tmp_fallback);
    process.exit(2); return;
  }

  const v = ValidateState_(s);
  if (!v.ok) {
    console.error(`[trampoline] state invalid: ${v.why}`);
    CleanupTmpDir_(s.tmp_dir || tmp_fallback);
    process.exit(2); return;
  }
  if (!ValidateTarballPathInsideStaging_(s.tarball_path, s.project_staging)) {
    AppendLog_(s.state_dir, `[${s.project_id}] trampoline rejected tarball outside staging: ${s.tarball_path}`);
    CleanupTmpDir_(s.tmp_dir);
    process.exit(2); return;
  }

  NormalizeVersionFile_(s.state_dir, s.project_id);
  AppendLog_(s.state_dir, `[${s.project_id}] trampoline starting (pid=${process.pid}, target=${s.version})`);

  // 1. Wait for parent to exit (bounded).
  const parent_gone = await WaitForCondition_(() => ProcessExited_(s.parent_pid), {
    timeout_ms: PARENT_EXIT_TIMEOUT_MS, poll_ms: POLL_MS,
  });
  if (!parent_gone) {
    AppendLog_(s.state_dir, `[${s.project_id}] trampoline aborted: parent ${s.parent_pid} did not exit in ${PARENT_EXIT_TIMEOUT_MS}ms`);
    CleanupTmpDir_(s.tmp_dir);
    process.exit(3); return;
  }

  // NOTE: deliberately no "wait for port free" step. With LaunchAgent
  // KeepAlive=true (macOS) / systemd Restart=always (Linux) / supervisor
  // autorestart (container), the supervisor will respawn sessionDae on the
  // same port within seconds of parent exit. That respawned instance is what
  // install.sh has to tear down — port-free wait would always time out and
  // abort the install. install.sh's stop_existing_service() already does
  // launchctl bootout / systemctl stop / supervisor shutdown + pkill -f as
  // its first step, so we trust it to handle the port handoff.

  // 2. Verify tarball: exists, big enough, and (when available) matches
  //    expected size + md5. The exact size + md5 check is what prevents
  //    the 0.0.71-style death spiral: a truncated tarball could pass the
  //    >1KB heuristic, fail tar -xzf, and stay on disk forever because
  //    we never cleaned up. Now any of those three failure modes wipes
  //    the staging dir so the next tick re-downloads.
  try {
    const st = statSync(s.tarball_path);
    if (!st.isFile() || st.size < 1024) throw new Error(`tarball too small: ${st.size}`);
    if (typeof s.expected_size === "number" && s.expected_size > 0
        && st.size !== s.expected_size) {
      throw new Error(`size mismatch: got ${st.size}, expected ${s.expected_size}`);
    }
    if (typeof s.expected_md5 === "string" && /^[0-9a-f]{32}$/i.test(s.expected_md5)) {
      const actual = await ComputeMd5_(s.tarball_path);
      if (actual.toLowerCase() !== s.expected_md5.toLowerCase()) {
        throw new Error(`md5 mismatch: got ${actual}, expected ${s.expected_md5}`);
      }
    }
  } catch (err) {
    AppendLog_(s.state_dir, `[${s.project_id}] trampoline tarball missing/invalid: ${err.message}`);
    CleanupStaging_(s.state_dir, s.project_staging, s.tarball_path, s.project_id);
    CleanupTmpDir_(s.tmp_dir);
    process.exit(5); return;
  }

  // 3. Extract to a fresh tmp dir (sibling of trampoline tmp).
  const is_win = process.platform === "win32";
  const extract = mkdtempSync(resolve(s.tmp_dir, "extract-"));
  let extract_ok = false;
  // windowsHide on EVERY child spawn (spec 2026-10-22 §4.4.2): this process
  // runs console-less (the parent spawned it with CREATE_NO_WINDOW), so a
  // console app spawned with stdio:"inherit" gets a fresh VISIBLE console on
  // Windows. Closing it delivers CTRL_C_EVENT → the install chain dies with
  // 0xC000013A (#22 incident). No-op on non-Windows (tar/bash unaffected).
  if (is_win && s.tarball_path.endsWith(".zip")) {
    // Windows .zip: use PowerShell Expand-Archive (available on all Win10+).
    const ps = spawnSync("powershell.exe", [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
      `Expand-Archive -LiteralPath '${s.tarball_path.replace(/'/g, "''")}' -DestinationPath '${extract.replace(/'/g, "''")}' -Force`,
    ], { stdio: "inherit", windowsHide: true });
    extract_ok = ps.status === 0;
  } else {
    // Unix .tar.gz or Windows .tar.gz fallback.
    const tar = spawnSync("tar", ["-xzf", s.tarball_path, "-C", extract], { stdio: "inherit", windowsHide: true });
    extract_ok = tar.status === 0;
  }
  if (!extract_ok) {
    AppendLog_(s.state_dir, `[${s.project_id}] trampoline extract failed`);
    try { rmSync(extract, { recursive: true, force: true }); } catch {}
    CleanupStaging_(s.state_dir, s.project_staging, s.tarball_path, s.project_id);
    RecordTrampolineOutcome_(s.state_dir, s.version, 6);
    CleanupTmpDir_(s.tmp_dir);
    process.exit(6); return;
  }

  // Find installer — install.ps1 (Windows) or install.sh (Unix).
  // The archive top-level is sessionDae-<ver>-<plat>/.
  const installer_candidates = is_win ? ["install.ps1", "install.sh"] : ["install.sh"];
  let install_script = null;
  try {
    const { readdirSync } = await import("node:fs");
    for (const child of readdirSync(extract)) {
      for (const name of installer_candidates) {
        const cand = resolve(extract, child, name);
        if (existsSync(cand)) { install_script = cand; break; }
      }
      if (install_script) break;
    }
  } catch { /* fall through */ }
  if (!install_script) {
    AppendLog_(s.state_dir, `[${s.project_id}] trampoline no installer in archive`);
    try { rmSync(extract, { recursive: true, force: true }); } catch {}
    CleanupStaging_(s.state_dir, s.project_staging, s.tarball_path, s.project_id);
    RecordTrampolineOutcome_(s.state_dir, s.version, 7);
    CleanupTmpDir_(s.tmp_dir);
    process.exit(7); return;
  }

  // 4. Run installer from inside its extracted dir.
  const installer_dir = resolve(install_script, "..");
  // AUTOUPDATE_CONTEXT=trampoline (spec 2026-11-09 §3.5): install.sh's
  // wait_for_idle gate only engages for the shell-driven pipeline
  // (AUTOUPDATE_CONTEXT=1). This path runs AFTER sessionDae exited — the
  // server-side pre-exit gate already decided, and probing /api/busy here
  // could defer forever on a half-started port owner. The distinct value
  // keeps the gate skipped while making the shell log truthful ("in-server
  // updater", not "manual install").
  const inst_env = {
    ...process.env,
    SESSIONDAE_HOME: s.home_dir,
    AUTOUPDATE_CONTEXT: "trampoline",
  };
  // The supervisor can already have restarted the old server. Claim this
  // verified artifact before running an installer that can kill that server
  // (or this process). A failed or interrupted install must never schedule
  // another automatic shutdown for the same bytes. Keep manual retry available.
  const attempt = resolve(s.state_dir, "installer_attempt.json");
  try {
    writeFileSync(attempt, JSON.stringify({
      version: s.version, artifact: basename(s.tarball_path), md5: s.expected_md5 || "",
    }), { mode: 0o600 });
  } catch (err) {
    AppendLog_(s.state_dir, `[${s.project_id}] unable to record installer attempt: ${err.code}`);
  }
  let inst_result;
  if (install_script.endsWith(".ps1")) {
    // Windows: run install.ps1 via PowerShell.
    inst_result = spawnSync("powershell.exe", [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", install_script,
    ], { cwd: installer_dir, stdio: "inherit", env: inst_env, windowsHide: true });
  } else {
    inst_result = spawnSync("bash", [install_script], { cwd: installer_dir, stdio: "inherit", env: inst_env, windowsHide: true });
  }
  if (inst_result.status !== 0) {
    AppendLog_(s.state_dir, `[${s.project_id}] trampoline installer failed: status=${inst_result.status}`);
    try { rmSync(extract, { recursive: true, force: true }); } catch {}
    // Deliberately NO CleanupStaging_ here: the archive bytes are good (md5
    // matched, extraction succeeded, installer exists) — the failure is inside the
    // installer logic. Keep the bytes for an explicit retry.
    CleanupTmpDir_(s.tmp_dir);
    process.exit(8); return;
  }

  // 5. Success — record version, clean up staging + tmp.
  try { writeFileSync(resolve(s.state_dir, `${s.project_id}.version`), `${s.version}\n`); } catch {}
  try { rmSync(s.project_staging, { recursive: true, force: true }); } catch {}
  try { rmSync(extract, { recursive: true, force: true }); } catch {}
  // Clear any lingering breaker for this version so a future regression
  // doesn't get suppressed by a stale failure count.
  RecordTrampolineOutcome_(s.state_dir, s.version, 0);
  try { rmSync(attempt, { force: true }); } catch {}
  CleanupTmpDir_(s.tmp_dir);
  AppendLog_(s.state_dir, `[${s.project_id}] trampoline updated to ${s.version}`);
  process.exit(0);
}

// Entry point — only runs when executed directly with a state.json arg.
// The .test.mjs file imports this module and runs it under node --test, where
// argv[2] is unset, so this branch is skipped.
if (process.argv[2] && !process.argv[1].endsWith(".test.mjs")) {
  Run_(process.argv[2]).catch((err) => {
    console.error(`[trampoline] fatal: ${err && err.message}`);
    try { CleanupTmpDir_(dirname(process.argv[2])); } catch {}
    process.exit(1);
  });
}
