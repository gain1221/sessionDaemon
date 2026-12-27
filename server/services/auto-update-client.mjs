// web/server/services/auto-update-client.mjs
//
// Web-side autoupdate client.
//
// Responsibilities:
//   1. Resolve the autoupdate server URL (WAN → LAN fallback, 24h cached).
//      WAN is preferred to avoid routing through VPN when both are reachable.
//   2. Hourly poll <server>/api/version/<project>.
//   3. Stage tarball under ~/.autoupdate-client/staging/<project>/.
//   4. Expose snapshot + on_staged callback for the installer to consume.
//
// Co-existence with scripts/check_update.sh:
//   - meta file is the quiescent signal; both writers produce byte-identical
//     content for the same remote_version, so an idempotent overwrite is safe.
//   - Artifact download is idempotent: if <artifact>.tar.gz already exists
//     and is > 1 KB, we trust it (CLI may have already staged).
//
// Concurrency: in-process flag `download_inflight_` prevents the hourly
// timer from racing a manual trigger inside the same sessionDae process.
// No filesystem lock — see spec §4.1.

import {
  existsSync, mkdirSync, readFileSync, writeFileSync, statSync, createWriteStream, createReadStream, rmSync,
} from "node:fs";
import { resolve } from "node:path";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { hostname } from "node:os";
import lockfile from "proper-lockfile";
import {
  BuildSnapshot_,
  ReadCurrentVersion_ as ReadCurrentVersionState_,
  ReadStagedMeta_ as ReadStagedMetaState_,
  StagedAt_ as StagedAtState_,
  CompareVersions_,
  ReadFailState_,
  ShouldSkipDueToFailures_,
} from "./auto-update-client-state.mjs";
import {
  BuildArtifactUrl_,
  BuildMetaText_,
  ExtractRemoteVersion_,
  ShouldReuseStaleArtifact_,
} from "./auto-update-client-metadata.mjs";
import {
  ComputeFileMd5_ as ComputeFileMd5Integrity_,
  FindArtifactDetail_ as FindArtifactDetailIntegrity_,
  IsArtifactStaged_ as IsArtifactStagedIntegrity_,
  VerifyDownloadedArtifact_,
} from "./auto-update-client-integrity.mjs";
import { NextCheckDelayMs_ } from "./auto-update-client-scheduler.mjs";
import { DetectMachineArch_ } from "./machine-arch.mjs";
import {
  ARTIFACT_IDLE_TIMEOUT_MS,
  AUTO_UPDATE_CONSTANTS,
  CHECK_INTERVAL_MS,
  DOWNLOAD_MAX_RETRIES,
  DOWNLOAD_RETRY_DELAY_MS,
  PROJECT_ID,
  RELAY_UPDATE_SERVER,
  SERVER_CACHE_TTL_MS,
  STARTUP_DELAY_MS,
  VERSION_FETCH_TIMEOUT_MS,
} from "./auto-update-client-constants.mjs";

export { AUTO_UPDATE_CONSTANTS };

/**
 * Whether this installation updates itself. SESSIONDAE_AUTOUPDATE=0 (exactly that string — the suite's .env) turns
 * the auto-update client and installer both off: an installation that carries changes of its own — a local build
 * with work that is not on the release channel yet — would otherwise have them silently replaced by the next
 * published version. Anything else, the variable unset included, updates.
 */
export function AutoUpdateDisabled_(env = process.env) {
  return env?.SESSIONDAE_AUTOUPDATE === "0";
}

/** Detect platform hint matching scripts/check_update.sh. */
export function ResolvePlatformHint_() {
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "mac";
  // Container detection mirrors check_update.sh.
  if (existsSync("/.dockerenv") || existsSync("/run/.containerenv")) return "container";
  try {
    const cg = readFileSync("/proc/1/cgroup", "utf-8");
    if (/docker|lxc|kubepods|containerd/.test(cg)) return "container";
  } catch { /* not linux */ }
  if (process.env.KUBERNETES_SERVICE_HOST) return "container";
  return "linux";
}

/** Parse a meta file (4 lines minimum, 6 with size+md5).
 *
 * Backward compat: 4-line meta written by older clients (or by
 * scripts/check_update.sh when the server didn't supply artifact_details)
 * still parses — expected_size = 0, expected_md5 = "". Newer 6-line meta
 * carries size + md5 so the trampoline / IsArtifactStaged can verify
 * integrity before extract.
 */
export function ParseMeta_(text) {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length < 4) return null;
  const [remote_version, artifact_name, project_label, server, size_str, md5_str] = lines;
  if (!remote_version || !artifact_name) return null;
  // Reject meta files whose artifact_name could traverse out of staging when
  // resolve()'d — same threat as IsSafeArtifactName_ in PickArtifact_, but
  // catches it on the read path too (a stale meta from a prior compromised
  // session, or a hand-edited meta).
  if (!IsSafeArtifactName_(artifact_name)) return null;
  const expected_size = Number.isFinite(parseInt(size_str, 10)) && parseInt(size_str, 10) > 0
    ? parseInt(size_str, 10) : 0;
  const expected_md5 = typeof md5_str === "string" && /^[0-9a-f]{32}$/i.test(md5_str)
    ? md5_str.toLowerCase() : "";
  return { remote_version, artifact_name, project_label, server, expected_size, expected_md5 };
}

/** Stream-compute md5 of a file. Returns hex digest, or "" on read failure.
 *
 *  SYNC WITH `auto-update-trampoline.mjs :: ComputeMd5_`. The trampoline
 *  cannot import from this file — it runs after install.sh has wiped
 *  services/, so it carries its own copy. If you change the algorithm
 *  here (e.g. switch to sha256), update the trampoline in lockstep or
 *  the post-download check (here) and pre-extract check (there) will
 *  disagree and good downloads will be rejected during install.
 */
export function ComputeFileMd5_(path) {
  return ComputeFileMd5Integrity_(path);
}

/** Pick the {size, md5} entry for *name* out of an artifact_details list.
 *  Returns nulls when the server didn't supply details (old API). */
export function FindArtifactDetail_(artifact_details, name) {
  return FindArtifactDetailIntegrity_(artifact_details, name);
}

/** Reject artifact names that could escape project_staging when passed to
 *  resolve()/rmSync(). The server is trusted-ish (corporate LAN), but the
 *  /api/version response is JSON over HTTP — a compromised or buggy server
 *  could send "../../etc/passwd" and we'd happily resolve() it relative to
 *  staging and then rmSync() the result. Only allow conservative filename
 *  characters; reject anything with separators, parents, or controls. */
export function IsSafeArtifactName_(name) {
  if (typeof name !== "string" || name.length === 0 || name.length > 255) return false;
  if (name === "." || name === "..") return false;
  // Reject path separators, NUL, newlines, leading dot (hidden / dotfile sidecars).
  if (/[\/\\\0\r\n]/.test(name)) return false;
  if (name.startsWith(".")) return false;
  // Belt-and-suspenders: explicit ".." substring catches obfuscated attempts.
  if (name.includes("..")) return false;
  return true;
}

/** Pick a platform-matching artifact from an /api/version response.
 *
 *  `machine_arch` is the MACHINE's architecture, not the running process's
 *  (issue #74): under Rosetta an x64 node runs on arm64 hardware and
 *  process.arch would pin the client to macos-x64 forever. Defaults to
 *  DetectMachineArch_() — injectable for tests, evaluated lazily per call.
 */
export function PickArtifact_(artifacts, hint, machine_arch = DetectMachineArch_()) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) return null;
  // Strip any unsafe names BEFORE matching so a hostile server can't push
  // us toward picking a traversal payload by listing it first.
  artifacts = artifacts.filter(IsSafeArtifactName_);
  if (artifacts.length === 0) return null;
  const machine = String(machine_arch || "").toLowerCase();
  const arch_exclude =
    machine === "x64" || machine === "ia32" ? ["arm64", "aarch64"]
    : machine === "arm64" ? ["amd64", "x86_64", "x64"]
    : [];
  const platform_aliases =
    hint === "mac" ? ["mac", "darwin", "macos", "osx"]
    : hint === "windows" ? ["win"]
    : hint === "container" ? ["container"]
    : ["linux", "ubuntu"];
  // Token-exact matching, NOT substring: "darwin" contains the substring
  // "win", so once the intel-mac darwin-x64 tarball joined the registry
  // (1.0.79), win32 clients picked it instead of win-x64.zip and the
  // trampoline extract failed on its symlinks until the circuit breaker
  // gave up on the version (incident 2026-10-27). Names split on [-._];
  // a platform/arch segment must EQUAL an alias token.
  const name_tokens = (a) => a.toLowerCase().split(/[-._]/);
  const cand = artifacts.filter((a) => platform_aliases.some((k) => name_tokens(a).includes(k)));
  if (arch_exclude.length) {
    const filtered = cand.filter((a) => !arch_exclude.some((k) => name_tokens(a).includes(k)));
    if (filtered.length) return filtered[0];
    // Strict: no matching-architecture artifact → null (skip this update +
    // log), never silently install the wrong arch (issue #74). Exception:
    // Windows publishes only win-x64 and ARM Windows emulates it, so the
    // lenient fallback stays for that platform.
    if (hint === "windows") return cand[0] || null;
    return null;
  }
  return cand[0] || null;
}

function IsLoopbackHttpServer_(server) {
  try {
    const u = new URL(server);
    if (u.protocol !== "http:") return false;
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1" || u.hostname === "[::1]";
  } catch { return false; }
}

function IsAllowedMetadataServer_(server) {
  if (typeof server !== "string" || !server) return false;
  if (server.startsWith("https://")) return true;
  return IsLoopbackHttpServer_(server);
}

function FetchJson_(url, timeout_ms) {
  return new Promise((resolve_, reject_) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject_(err); else resolve_(val);
    };
    try {
      const u = new URL(url);
      const request = RequestForUrl_(url);
      const req = request({
        hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80), path: u.pathname + u.search,
        method: "GET", timeout: timeout_ms,
      }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try { finish(null, JSON.parse(Buffer.concat(chunks).toString("utf-8"))); }
          catch (e) { finish(e); }
        });
      });
      req.on("timeout", () => { req.destroy(); finish(new Error("timeout")); });
      req.on("error", finish);
      req.end();
    } catch (e) { finish(e); }
  });
}

const DOWNLOAD_PART_COUNT = 4;
const DOWNLOAD_PROGRESS_INTERVAL_MS = 500;
const DOWNLOAD_MIN_MULTIRANGE_BYTES = 4 * 1024 * 1024;
// Cross-process download lock staleness. A download can take a few minutes
// for a 142 MB tarball on a slow link; 10 min is well above that while still
// recovering if the holder process crashed mid-download (lock left behind).
const DOWNLOAD_LOCK_STALE_MS = 10 * 60_000;

/** Pick the right request() for an http(s) url. */
function RequestForUrl_(url) {
  return new URL(url).protocol === "https:" ? httpsRequest : httpRequest;
}

/** Strip the query string from any url inside *text*.
 *
 * A presigned backup link is a bearer credential until it expires, and error
 * strings from the http stack can embed the full url. Logs and the failure
 * reason shown in the UI must never carry the signature.
 */
function RedactUrlQuery_(text) {
  return String(text).replace(/(https?:\/\/[^\s?"']*)\?[^\s"']*/gi, "$1?<redacted>");
}

/** Probe with Range: bytes=0-0. Returns total size when the server supports
 *  range requests (206 + Content-Range), 0 otherwise. */
function ProbeRangeSupport_(url, idle_timeout_ms) {
  return new Promise((resolve_) => {
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; resolve_(v); } };
    try {
      const u = new URL(url);
      const req = RequestForUrl_(url)({
        hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search, method: "GET", timeout: idle_timeout_ms,
        headers: { Range: "bytes=0-0" },
      }, (res) => {
        res.resume();
        if (res.statusCode !== 206) { finish(0); return; }
        // Content-Range: bytes 0-0/<total>
        const cr = res.headers["content-range"] || "";
        const m = /\/(\d+)$/.exec(cr);
        finish(m ? parseInt(m[1], 10) : 0);
      });
      req.on("timeout", () => { req.destroy(); finish(0); });
      req.on("error", () => finish(0));
      req.end();
    } catch { finish(0); }
  });
}

/** Single-stream download with optional progress callback. Resumes from a
 *  partial file when the server supports Range (offset > 0 + 206). */
function DownloadFileSingleStream_(url, dest, idle_timeout_ms, on_progress, expected_size) {
  return new Promise((resolve_, reject_) => {
    let settled = false;
    const finish = (err) => { if (!settled) { settled = true; err ? reject_(err) : resolve_(); } };
    let offset = 0;
    try { offset = existsSync(dest) ? statSync(dest).size : 0; } catch { offset = 0; }
    let received = offset;
    let lastEmit = 0;
    try {
      const u = new URL(url);
      const headers = offset > 0 ? { Range: `bytes=${offset}-` } : {};
      const req = RequestForUrl_(url)({
        hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search, method: "GET", timeout: idle_timeout_ms, headers,
      }, (res) => {
        // 206 = resume OK; 200 = server ignored Range, restart from scratch.
        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume();
          finish(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const append = res.statusCode === 206 && offset > 0;
        const total = expected_size || 0;
        const f = createWriteStream(dest, append ? { flags: "a" } : {});
        res.on("data", (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (on_progress && now - lastEmit >= DOWNLOAD_PROGRESS_INTERVAL_MS) {
            lastEmit = now;
            try { on_progress({ received, total }); } catch { /* ignore */ }
          }
        });
        res.pipe(f);
        f.on("finish", () => {
          if (on_progress) { try { on_progress({ received, total }); } catch { /* ignore */ } }
          f.close(() => finish(null));
        });
        f.on("error", finish);
        res.on("error", finish);
      });
      req.on("timeout", () => { req.destroy(); finish(new Error("timeout")); });
      req.on("error", finish);
      req.end();
    } catch (e) { finish(e); }
  });
}

/** Fetch one byte-range slice into a part file. */
function DownloadRangePart_(url, dest, start, end, idle_timeout_ms) {
  const expected = end - start + 1;
  return new Promise((resolve_, reject_) => {
    let settled = false;
    const finish = (err) => { if (!settled) { settled = true; err ? reject_(err) : resolve_(); } };
    try {
      const u = new URL(url);
      const req = RequestForUrl_(url)({
        hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search, method: "GET", timeout: idle_timeout_ms,
        headers: { Range: `bytes=${start}-${end}` },
      }, (res) => {
        if (res.statusCode !== 206) { res.resume(); finish(new Error(`expected 206, got ${res.statusCode}`)); return; }
        let received = 0;
        const f = createWriteStream(dest);
        res.on("data", (c) => { received += c.length; });
        res.pipe(f);
        f.on("finish", () => {
          f.close(() => {
            // A truncated 206 (connection cut mid-slice) still fires 'finish'
            // with fewer bytes than requested. Reject so the caller cleans up
            // instead of reassembling a short, corrupt file that only later
            // fails the post-download size/md5 gate — after a partial dest has
            // already been written and left to poison the retry.
            if (received !== expected) {
              try { rmSync(dest, { force: true }); } catch { /* ignore */ }
              finish(new Error(`part truncated: got ${received}, expected ${expected} bytes`));
              return;
            }
            finish(null);
          });
        });
        f.on("error", finish);
        res.on("error", finish);
      });
      req.on("timeout", () => { req.destroy(); finish(new Error("timeout")); });
      req.on("error", finish);
      req.end();
    } catch (e) { finish(e); }
  });
}

/** Multi-range parallel download. Splits total into N slices fetched
 *  concurrently, then reassembles in order. Reports aggregated progress. */
async function DownloadFileMultiRange_(url, dest, total, idle_timeout_ms, on_progress) {
  const n = DOWNLOAD_PART_COUNT;
  const base = Math.floor(total / n);
  const parts = [];
  for (let i = 0; i < n; i++) {
    const start = i * base;
    const end = (i === n - 1) ? total - 1 : (start + base - 1);
    parts.push({ start, end, file: `${dest}.part${i}` });
  }
  // Aggregate progress by polling part-file sizes while downloads run.
  let lastEmit = 0;
  const emit = () => {
    const now = Date.now();
    if (!on_progress || now - lastEmit < DOWNLOAD_PROGRESS_INTERVAL_MS) return;
    lastEmit = now;
    let received = 0;
    for (const p of parts) { try { received += existsSync(p.file) ? statSync(p.file).size : 0; } catch { /* ignore */ } }
    try { on_progress({ received, total }); } catch { /* ignore */ }
  };
  const poll = setInterval(emit, DOWNLOAD_PROGRESS_INTERVAL_MS);
  let reassembled = false;
  try {
    // Fetch all slices concurrently; any failure rejects the whole download.
    await Promise.all(parts.map((p) => DownloadRangePart_(url, p.file, p.start, p.end, idle_timeout_ms)));
    // Reassemble in order into the final file (streaming, not buffering).
    const out = createWriteStream(dest);
    for (const p of parts) {
      await new Promise((res, rej) => {
        const inp = createReadStream(p.file);
        inp.on("error", rej);
        inp.on("end", res);
        inp.pipe(out, { end: false });
      });
    }
    await new Promise((res) => out.end(res));
    reassembled = true;
    if (on_progress) { try { on_progress({ received: total, total }); } catch { /* ignore */ } }
  } finally {
    clearInterval(poll);
    for (const p of parts) { try { rmSync(p.file, { force: true }); } catch { /* ignore */ } }
    // If reassembly did NOT complete (a part fetch failed, a part file was
    // unreadable, or the write stream errored mid-reassembly), dest holds a
    // partial file. Leave it behind and the next DownloadFile_ tick sees an
    // existing partial of the wrong size and silently resumes onto it via
    // single-stream Range -> a corrupt file that only fails the post-
    // download size/md5 gate. Drop the partial so the retry starts clean.
    if (!reassembled) { try { rmSync(dest, { force: true }); } catch { /* ignore */ } }
  }
}

function DownloadFile_(url, dest, idle_timeout_ms, on_progress, expected_size) {
  return new Promise(async (resolve_, reject_) => {
    let settled = false;
    const finish = (err) => { if (!settled) { settled = true; err ? reject_(err) : resolve_(); } };
    try {
      // Resume an existing partial file via single-stream Range: bytes=offset-
      // when one is present. Multi-range starts from scratch (it can't merge
      // with a leftover partial), so we only use it for fresh downloads.
      let existing_size = 0;
      try { existing_size = existsSync(dest) ? statSync(dest).size : 0; } catch { existing_size = 0; }
      const has_partial = existing_size > 0;
      // Multi-range is worth it only for fresh downloads of large files that
      // the server confirms support Range on. Resume + small files use the
      // single-stream path (which itself supports Range resume).
      let use_multi = false;
      let multi_total = 0;
      if (!has_partial && expected_size >= DOWNLOAD_MIN_MULTIRANGE_BYTES) {
        // We already have expected_size from artifact_details; trust it and
        // probe only to confirm the server honors Range requests.
        multi_total = expected_size;
        use_multi = (await ProbeRangeSupport_(url, idle_timeout_ms)) === multi_total;
      }
      if (use_multi) {
        await DownloadFileMultiRange_(url, dest, multi_total, idle_timeout_ms, on_progress);
        finish(null);
      } else {
        await DownloadFileSingleStream_(url, dest, idle_timeout_ms, on_progress, expected_size);
        finish(null);
      }
    } catch (e) { finish(e); }
  });
}

async function DownloadWithRetry_(url, dest, idle_timeout_ms, log, on_progress, expected_size) {
  let last_err = null;
  for (let attempt = 1; attempt <= DOWNLOAD_MAX_RETRIES; attempt++) {
    try {
      await DownloadFile_(url, dest, idle_timeout_ms, on_progress, expected_size);
      return;
    } catch (err) {
      last_err = err;
      const msg = err && err.message ? err.message : String(err);
      const retryable = /timeout|ECONN|EAI_AGAIN|ENETUNREACH|socket hang up|EPIPE/i.test(msg);
      if (!retryable || attempt === DOWNLOAD_MAX_RETRIES) throw err;
      log(`[${PROJECT_ID}] download attempt ${attempt} failed (${msg}), retrying in ${DOWNLOAD_RETRY_DELAY_MS}ms`);
      await new Promise((r) => setTimeout(r, DOWNLOAD_RETRY_DELAY_MS));
    }
  }
  throw last_err;
}

// Version-string parsing lives in server-version.mjs (single source of truth,
// spec §7). Re-exported here so auto-update-client-state.mjs's existing
// `import { ExtractInstalledVersion_ } from "./auto-update-client.mjs"` keeps
// working without touching that file.
export { ExtractInstalledVersion_ } from "./server-version.mjs";

export function CreateAutoUpdater(ctx) {
  const home = ctx.config.home_dir;
  const state_dir = resolve(home, ".autoupdate-client");
  const staging_dir = resolve(state_dir, "staging");
  const project_staging = resolve(staging_dir, PROJECT_ID);
  const version_file = resolve(state_dir, `${PROJECT_ID}.version`);
  // Only derive installed_version_file when server_dir is explicitly provided.
  // When it's missing (e.g. tests, or any caller that hasn't resolved the
  // server install path), fall back to null so ReadCurrentVersion_ uses the
  // legacy <state_dir>/<project>.version instead of resolving
  // cwd/../../VERSION — which silently walks into a sibling project's
  // dist/VERSION and reports whatever suite version happens to be there.
  // This both kills an env-dependent test failure AND stops the version
  // compare added in PR #173 from short-circuiting against an unrelated
  // suite version picked up from the working directory.
  const installed_version_file = ctx.config.server_dir
    ? resolve(ctx.config.server_dir, "..", "..", "VERSION")
    : null;
  const server_cache = resolve(state_dir, "server_url");
  const log_file = resolve(state_dir, "update.log");

  const platform_hint = ResolvePlatformHint_();
  const host = hostname();

  let timer = null;
  let download_inflight = false;
  let server_url_cached = null;
  let last_check_at = 0;
  let on_staged_cb = null;
  let on_download_start_cb = null;
  let on_download_progress_cb = null;
  let on_download_failed_cb = null;
  let recheck_after_download = false;

  function ReadCurrentVersion_() {
    return ReadCurrentVersionState_({ installed_version_file, version_file });
  }

  function ReadStagedMeta_() {
    return ReadStagedMetaState_({ project_staging });
  }

  function StagedAt_() {
    return StagedAtState_({ project_staging });
  }

  /** Is the staged artifact *name* present and intact?
   *
   *  When *expected_size* and *expected_md5* are both supplied (new server
   *  with artifact_details), the file must exist with the exact size and
   *  matching md5 — anything else (truncated download, manual tampering)
   *  returns false so the caller re-downloads. The legacy >1KB heuristic
   *  only applies when integrity metadata is unavailable.
   *
   *  Async because md5 streams the file (~100MB tarballs) — a sync
   *  readFileSync would block the Node event loop ~300–800ms per call,
   *  starving WS pings and PTY broadcasts. Only call site is CheckOnce_
   *  (timer-driven, off the request path); GetSnapshot uses
   *  ReadStagedMeta_ instead, which never hashes.
   */
  async function IsArtifactStaged_(artifact_name, expected_size = 0, expected_md5 = "") {
    return IsArtifactStagedIntegrity_({
      artifact_path: resolve(project_staging, artifact_name),
      expected_size,
      expected_md5,
    });
  }

  function AppendLog_(line) {
    try {
      mkdirSync(state_dir, { recursive: true });
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
      writeFileSync(log_file, `[${stamp}] ${line}\n`, { flag: "a" });
    } catch { /* ignore */ }
  }

  function CacheServer_(server) {
    try { mkdirSync(state_dir, { recursive: true }); writeFileSync(server_cache, `${server}\n`); } catch {}
  }

  function ResolveServer_() {
    if (process.env.AUTOUPDATE_SERVER) {
      const override = process.env.AUTOUPDATE_SERVER.trim();
      if (IsAllowedMetadataServer_(override)) return override;
      AppendLog_(`[${PROJECT_ID}] AUTOUPDATE_SERVER must be https or loopback http: ${override}`);
      return null;
    }
    if (server_url_cached) return server_url_cached;

    // Read disk cache (shared with old check_update.sh installs).
    try {
      if (existsSync(server_cache)) {
        const age = Date.now() - statSync(server_cache).mtimeMs;
        const cached = readFileSync(server_cache, "utf-8").trim();
        if (age < SERVER_CACHE_TTL_MS && cached && IsAllowedMetadataServer_(cached)) {
          server_url_cached = cached;
          return cached;
        }
      }
    } catch { /* fall through */ }

    CacheServer_(RELAY_UPDATE_SERVER);
    server_url_cached = RELAY_UPDATE_SERVER;
    return RELAY_UPDATE_SERVER;
  }

  async function CheckOnce_() {
    if (download_inflight) return;
    download_inflight = true;
    let remote_version;
    try {
      last_check_at = Date.now();
      const server = await ResolveServer_();
      if (!server) { AppendLog_(`[${PROJECT_ID}] server unreachable`); return; }
      let info;
      try {
        // cap=oss-primary tells the server this client understands the flipped
        // primary/backup shape (url = OSS presigned, backup_url = BOS). Older
        // servers ignore the unknown query param and keep the legacy shape.
        info = await FetchJson_(
          `${server}/api/version/${PROJECT_ID}?platform=${platform_hint}&cap=oss-primary`,
          VERSION_FETCH_TIMEOUT_MS,
        );
      } catch (err) {
        AppendLog_(`[${PROJECT_ID}] version fetch failed: ${err.message}`);
        return;
      }
      remote_version = ExtractRemoteVersion_(info);
      if (!remote_version) { AppendLog_(`[${PROJECT_ID}] missing version in response`); return; }
      const current = ReadCurrentVersion_();
      if (remote_version === current) return;

      // Don't downgrade: if the local install is already newer than the
      // server's advertised version, skip. (Happens when package-all.sh
      // installs a build ahead of the autoupdate server — e.g. local 0.0.113
      // vs server 0.0.112. Previously this fell through to "remote !== current"
      // and the client kept staging + running the trampoline against the
      // older tarball forever.)
      if (current) {
        const cmp = CompareVersions_(current, remote_version);
        if (cmp > 0) {
          AppendLog_(`[${PROJECT_ID}] local ${current} is newer than remote ${remote_version}; skipping`);
          return;
        }
      }

      // Circuit breaker: if the trampoline failed repeatedly for THIS
      // remote_version (corrupt tarball, bad inner layout), stop re-staging
      // until the server publishes a different version. The fail-state file
      // is keyed by remote_version, so a new server-side publish auto-resets.
      const fail_state = ReadFailState_(state_dir);
      if (ShouldSkipDueToFailures_({ remote_version, fail_state })) {
        AppendLog_(`[${PROJECT_ID}] giving up on ${remote_version} after ${fail_state.count} consecutive trampoline failures; will retry when server publishes a newer version`);
        return;
      }

      const artifact = PickArtifact_(info.artifacts || [], platform_hint);
      if (!artifact) {
        // Arch included so a missing-arm64 registry entry is diagnosable
        // instead of looking like a generic platform mismatch (issue #74).
        AppendLog_(`[${PROJECT_ID}] no artifact for platform ${platform_hint} arch ${DetectMachineArch_()}; skipping this update`);
        return;
      }

      // Pull the picked artifact's expected size + md5 out of the rich
      // artifact_details list. Old servers (pre-integrity-check) don't
      // populate this, so we get {size:0, md5:""} and fall back to legacy
      // behavior — never block updates on a missing field.
      const { size: expected_size, md5: expected_md5, url: direct_url, backup_url } =
        FindArtifactDetail_(info.artifact_details, artifact);

      // Stage meta + download artifact (idempotent).
      mkdirSync(project_staging, { recursive: true });
      // 6-line meta when server gave us size+md5 — the trampoline can
      // sanity-check before extract. 4-line legacy format otherwise so
      // older check_update.sh still parses byte-identical content.
      const meta_text = BuildMetaText_({ remote_version, artifact, server, expected_size, expected_md5 });
      const meta_path = resolve(project_staging, "meta");
      writeFileSync(meta_path, meta_text);

      const artifact_path = resolve(project_staging, artifact);
      const artifact_already_staged = await IsArtifactStaged_(artifact, expected_size, expected_md5);
      if (!artifact_already_staged) {
        // Cross-process download lock. Two server processes (e.g. a dev
        //   `node index.mjs` worktree + the LaunchAgent install) share the
        //   same ~/.autoupdate-client/staging. Without this lock their
        //   multi-range downloads raced on the same dest + .partN files:
        //   one process reassembled a complete tarball, the other's
        //   createWriteStream(dest) truncated it to 0, then a .partN the
        //   first process had already cleaned up went ENOENT — looping
        //   staged→reused→download-failed forever. The in-process
        //   download_inflight flag can't help across processes.
        // Honor a live legacy lock, but put new locks inside the writable staging area.
        if (await lockfile.check(project_staging, { realpath: false, stale: DOWNLOAD_LOCK_STALE_MS })) {
          AppendLog_(`[${PROJECT_ID}] download locked by another process; skipping`);
          return;
        }
        let release;
        try {
          mkdirSync(project_staging, { recursive: true });
          release = await lockfile.lock(project_staging, {
            lockfilePath: resolve(project_staging, ".download.lock"),
            stale: DOWNLOAD_LOCK_STALE_MS,
            realpath: false,
          });
        } catch (err) {
          if (err.code !== "ELOCKED") throw err;
          // ELOCKED → another process owns the download; skip this tick.
          // The next CheckOnce_ re-checks IsArtifactStaged_ and reuses the
          // other process's completed download.
          AppendLog_(`[${PROJECT_ID}] download locked by another process; skipping`);
          return;
        }
        try {
          // Re-check staged under the lock: the other process may have just
          // finished downloading while we waited.
          if (await IsArtifactStaged_(artifact, expected_size, expected_md5)) {
            AppendLog_(`[${PROJECT_ID}] reused existing artifact for ${remote_version}`);
            return;
          }
          const stale_without_resume = ShouldReuseStaleArtifact_(existsSync(artifact_path), expected_size, expected_md5);
          if (stale_without_resume) {
            try { rmSync(artifact_path, { force: true }); } catch { /* ignore */ }
          }
          // Notify "downloading" BEFORE the HTTP GET so the banner shows
          // "x.x.x 新版本下载中…" immediately. This is the user-visible
          // change that fixes "banner never appears".
          if (on_download_start_cb) {
            try { on_download_start_cb({ version: remote_version, current_version: current }); }
            catch (err) { console.error("[server] AutoUpdate on_download_start callback error:", err); }
          }
          // Progress callback: throttled inside DownloadFile_ (500ms). Forwards
          // {received, total} to the installer so the web UI can show %/speed.
          const on_progress = (p) => {
            if (on_download_progress_cb) {
              try { on_download_progress_cb({ version: remote_version, received: p.received, total: p.total || expected_size }); }
              catch (err) { console.error("[server] AutoUpdate on_download_progress callback error:", err); }
            }
          };
          // Source order is decided by the server: primary `url` first (OSS
          // presigned for cap=oss-primary, BOS for legacy servers), then
          // `backup_url`, then the relay cache proxy as a last resort. Each
          // source is only tried after the previous one fails — at the
          // transport level OR at the post-download size/md5 gate — so any
          // single working source completes the update.
          const sources = [];
          if (direct_url) sources.push({ url: direct_url, label: "primary" });
          if (backup_url) {
            if (backup_url !== direct_url) {
              sources.push({ url: backup_url, label: "backup" });
            } else if (direct_url) {
              AppendLog_(`[${PROJECT_ID}] backup url equals primary url; no fallback source`);
            }
          }
          const proxy_url = BuildArtifactUrl_({ server, artifact, remote_version });
          if (proxy_url && proxy_url !== direct_url && proxy_url !== backup_url) {
            sources.push({ url: proxy_url, label: "proxy" });
          }
          if (sources.length === 0) {
            AppendLog_(`[${PROJECT_ID}] no download source available for ${remote_version}`);
            if (on_download_failed_cb) {
              try { on_download_failed_cb({ version: remote_version, reason: "no download source available" }); }
              catch (cb_err) { console.error("[server] AutoUpdate on_download_failed callback error:", cb_err); }
            }
            return;
          }

          let staged = null;
          let last_err = null;
          for (const source of sources) {
            try {
              await DownloadWithRetry_(source.url, artifact_path, ARTIFACT_IDLE_TIMEOUT_MS, AppendLog_, on_progress, expected_size);
              // Post-download integrity gate: when the server told us what
              // the file should be, verify the bytes we got match. A
              // mismatch means the connection got truncated / a proxy
              // rewrote the response — drop the bad file so the next source
              // (or the next tick) re-downloads instead of looping on
              // tar-failure.
              const verification = await VerifyDownloadedArtifact_({ artifact_path, meta_path, expected_size, expected_md5 });
              if (!verification.ok) throw verification.error;
              staged = { source, verification };
              break;
            } catch (err) {
              last_err = err;
              AppendLog_(`[${PROJECT_ID}] ${source.label} source failed: ${RedactUrlQuery_(err && err.message ? err.message : String(err))}`);
              // The failed attempt may have left a partial artifact or part
              // files behind; the next source must start from a clean slate.
              try { rmSync(artifact_path, { force: true }); } catch { /* ignore */ }
              for (let i = 0; i < DOWNLOAD_PART_COUNT; i++) {
                try { rmSync(`${artifact_path}.part${i}`, { force: true }); } catch { /* ignore */ }
              }
            }
          }

          if (!staged) {
            const reason = RedactUrlQuery_(last_err && last_err.message ? last_err.message : String(last_err));
            AppendLog_(`[${PROJECT_ID}] download failed: ${reason}`);
            // Drop the partial meta so the next tick starts cleanly rather
            // than mis-believing we are still staged at this version.
            try { rmSync(meta_path, { force: true }); } catch { /* ignore */ }
            if (on_download_failed_cb) {
              try { on_download_failed_cb({ version: remote_version, reason }); }
              catch (cb_err) { console.error("[server] AutoUpdate on_download_failed callback error:", cb_err); }
            }
            return;
          }

          {
            const { source, verification } = staged;
            // VerifyDownloadedArtifact_ deletes meta on a mismatch, so a
            // fallback attempt that succeeded has to restore it.
            if (source.label !== "primary") { writeFileSync(meta_path, meta_text); }
            const via = source.label === "backup" ? ", via backup source"
              : source.label === "proxy" ? ", via proxy source" : "";
            if (verification.verified) {
              AppendLog_(`[${PROJECT_ID}] staged ${remote_version} (${artifact}, ${verification.actual_size}B, md5 ok${via})`);
            } else {
              AppendLog_(`[${PROJECT_ID}] staged ${remote_version} (${artifact}, integrity unchecked — old server${via})`);
            }
            // After a successful download, immediately re-check on next tick
            // — server may have moved forward while we were downloading.
            recheck_after_download = true;
          }
        } finally {
          await release();
        }
      } else {
        AppendLog_(`[${PROJECT_ID}] reused existing artifact for ${remote_version}`);
      }

      if (on_staged_cb) {
        try { on_staged_cb({ version: remote_version, current_version: current, staged_at: StagedAt_() }); }
        catch (err) { console.error("[server] AutoUpdate on_staged callback error:", err); }
      }
    } catch (err) {
      const reason = RedactUrlQuery_(err?.message || String(err));
      console.warn("[server] AutoUpdate check failed:", reason);
      AppendLog_(`[${PROJECT_ID}] check failed: ${reason}`);
      if (remote_version && on_download_failed_cb) {
        try { on_download_failed_cb({ version: remote_version, reason }); }
        catch (cb_err) { console.error("[server] AutoUpdate on_download_failed callback error:", cb_err); }
      }
    } finally {
      download_inflight = false;
    }
  }

  function GetSnapshot() {
    const meta = ReadStagedMeta_();
    return BuildSnapshot_({
      project_id: PROJECT_ID,
      host,
      current_version: ReadCurrentVersion_(),
      staged_meta: meta,
      staged_at: StagedAt_(),
      last_check_at,
    });
  }

  function Start() {
    if (timer) return;
    // First check fires after a short startup delay so the server can complete boot.
    timer = setTimeout(function tick() {
      CheckOnce_().finally(() => {
        // If we just completed a download, immediately re-check rather than
        // waiting another full interval. The autoupdate server may have
        // moved forward during the (potentially multi-minute) download.
        const delay_ms = NextCheckDelayMs_(recheck_after_download);
        recheck_after_download = false;
        timer = setTimeout(tick, delay_ms);
        timer.unref();
      });
    }, STARTUP_DELAY_MS);
    timer.unref();
  }

  function Stop() {
    if (timer) { clearTimeout(timer); timer = null; }
  }

  return {
    Start, Stop, GetSnapshot,
    CheckNow: CheckOnce_,
    ResolveServerForTest_: ResolveServer_,
    OnStaged: (cb) => { on_staged_cb = cb; },
    OnDownloadStart: (cb) => { on_download_start_cb = cb; },
    OnDownloadProgress: (cb) => { on_download_progress_cb = cb; },
    OnDownloadFailed: (cb) => { on_download_failed_cb = cb; },
    IsArtifactStaged_,
    ReadStagedMeta_,
    StagedAt_,
    state_dir, project_staging, version_file, log_file, platform_hint,
    PROJECT_ID,
  };
}

// Test-only escape hatch for the download primitives. Not part of the
// CreateAutoUpdater public surface; imported by the focused download tests.
export const _Internal = {
  DownloadRangePart_,
  DownloadFileMultiRange_,
  DownloadFile_,
  ProbeRangeSupport_,
  DOWNLOAD_PART_COUNT,
  DOWNLOAD_MIN_MULTIRANGE_BYTES,
};
