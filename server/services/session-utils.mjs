// web/server/services/session-utils.mjs
import { existsSync, mkdirSync, rmSync, readlinkSync, unlinkSync, symlinkSync, readdirSync, statSync, lstatSync, copyFileSync, renameSync } from "node:fs";
import { resolve, isAbsolute, dirname, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { BuildProviderEnv, GetProvider, InjectsessionDaePort_, InjectLocalToken_ } from "./provider.mjs";
import { IsResumableTranscript_ } from "./transcript-validator.mjs";
import { ApplySessionContextLimit } from "./session-context-limit.mjs";
import { AssertSafeSessionId } from "./session-id.mjs";
import { EnsureAttachmentsDir_, GetAttachmentsDir_ } from "./attachment-registry.mjs";
import { IsolatedSpawnInputs } from "./session-isolation.mjs";

/**
 * Validate a workspace path. Requires an ABSOLUTE path; returns the resolved
 * (".."-folded) absolute path, or null if missing / relative / non-string.
 *
 * Jail-open (§5.3): no longer restricted to ctx.config.effective_home. The
 * configurable default workspace and the container's /root vs /home/caros
 * split make a single-home jail unworkable, and the browse routes already
 * dropped it (browse.mjs). Trust model: anyone who can reach the Web UI is
 * trusted with the server's filesystem (same as the PTY they can spawn).
 *
 * ctx is retained for signature stability — 14 call sites pass it — but is no
 * longer read here. Keep the single-source-of-truth comment below: any future
 * tightening (symlink resolution, drive-letter handling) belongs here.
 */
export function ValidateWorkspace(ctx, workspace) {
  if (!workspace || typeof workspace !== "string") return null;
  if (!isAbsolute(workspace)) return null;
  return resolve(workspace);
}

/**
 * Resolve the effective default workspace root for new sessions and the Browse
 * default landing dir (§5.2). Single source of truth shared by
 * ws/session-handlers (create) and routes/browse.
 *
 *   - ui_prefs workspace.default_root is a non-empty string AND resolves to an
 *     existing directory → use it.
 *   - otherwise (unset / missing / not-a-dir / stat throws) → factory default
 *     = resolve(ctx.config.factory_workspace_cwd || ctx.config.effective_home).
 *
 * Existence is checked HERE, at resolve-time — NOT in the prefs store. A
 * temporarily-unavailable configured dir (unmounted volume, not-yet-created)
 * silently falls back without erasing the saved configuration.
 */
export function ResolveDefaultWorkspaceRoot(ctx) {
  const configured = ctx.ui_prefs?.Get?.().workspace?.default_root;
  if (typeof configured === "string" && configured) {
    const resolved = resolve(configured);
    try {
      if (statSync(resolved).isDirectory()) return resolved;
    } catch { /* not a usable dir — fall through to factory default */ }
  }
  return resolve(ctx.config.factory_workspace_cwd || ctx.config.effective_home);
}

/**
 * Get or create the per-session symlink directory for conversation isolation.
 */
export function GetSessionCwd_(ctx, session_id, workspace) {
  AssertSafeSessionId(session_id);
  // An isolated work-item session created with isolation.cwd = "workspace" (2026-12-11, the sandbox verification) runs
  // IN its clone: the clone is unique to its work item (no transcript collision to avoid), and the per-session link
  // lives under the server's data dir — which the session's OS sandbox may not read, so its shell fell back to HOME.
  // Rows without the flag (every earlier session) keep their link: their transcripts are keyed by it.
  let row = null;
  try { row = ctx?.session_store?.Get?.(session_id) ?? null; } catch { row = null; }
  if (row?.isolation?.cwd === "workspace" && typeof workspace === "string" && workspace !== "") return resolve(workspace);
  const session_cwd_dir = resolve(ctx.config.data_dir, "session-cwd");
  const link_path = resolve(session_cwd_dir, session_id);

  // If symlink exists and points to the correct workspace, reuse it.
  if (existsSync(link_path)) {
    try {
      const target = readlinkSync(link_path);
      if (resolve(target) === resolve(workspace)) {
        return link_path;
      }
      // Points to a different workspace — remove and re-create.
      unlinkSync(link_path);
    } catch {
      // Not a symlink or unreadable — remove and re-create.
      try { rmSync(link_path, { force: true }); } catch { /* ignore */ }
    }
  }

  mkdirSync(session_cwd_dir, { recursive: true });
  // 第三参数 'junction':Windows 用 NTFS junction(目录链接,不需要管理员权限);
  // macOS/Linux 上该参数被忽略,创建普通 symlink,行为不变。
  symlinkSync(workspace, link_path, "junction");
  return link_path;
}

/**
 * Known CLI backend ids. The WS-layer session-create path and the RPC
 * spawn_session closure (index.mjs) both sanitize client input through this
 * whitelist so a crafted payload can't land an arbitrary string on the
 * session row / PTY cmdline. Add new backends here AND in SessionStore when
 * one ships (current: sessionDae, pi).
 */
export const KNOWN_BACKEND_IDS = new Set(["sessionDae", "pi"]);

/**
 * Coerce a client-supplied cli_backend_id to a known value. Unknown /
 * non-string input downgrades safely to "sessionDae" — the historical default.
 *
 * Shared by:
 *   - ws/session-handlers.mjs HandleSessionCreate (web browser WS path)
 *   - index.mjs spawn_session closure (RPC path, relay-app → relay-machine-client)
 * Keeping the helper in one place prevents the two paths from drifting apart
 * when a new backend is added.
 */
export function ResolveBackendId_(raw) {
  return typeof raw === "string" && KNOWN_BACKEND_IDS.has(raw) ? raw : "sessionDae";
}

// Aligns with CLI sessionStoragePortable.ts MAX_SANITIZED_LENGTH.
const MAX_SANITIZED_LENGTH = 200;

/**
 * The path string the CLI will actually use as its project-dir key.
 *
 * The web server unconditionally injects SESSIONDAE_NO_RESOLVE_CWD=1
 * (services/child-env.mjs), so the CLI skips realpathSync and derives its
 * project dir from the RAW process.cwd() string
 * (sessionDae/src/bootstrap/state.ts getInitialState). What that raw string is
 * differs by platform:
 *
 *   - POSIX: getcwd(3) returns a realpath → the symlinked session-cwd resolves
 *     to the real workspace → key == workspace.
 *   - Windows: GetCurrentDirectoryW returns the junction path verbatim → key ==
 *     the per-session session-cwd junction.
 *
 * Writing a transcript under the wrong key makes `--resume <id>` fail with
 * "No conversation found" on Windows (issue #69). Every write/heal/snapshot
 * decision must go through this function so the two sides can never diverge.
 *
 * @param {string} session_cwd — GetSessionCwd_ result (per-session junction/symlink)
 * @param {string} workspace — real workspace path
 * @param {string} [platform] — injectable for tests
 * @returns {string} the authoritative CLI key path
 */
export function CliTranscriptKeyPath_(session_cwd, workspace, platform = process.platform) {
  // win32: GetCurrentDirectoryW hands the CLI the junction verbatim, so the raw
  // session_cwd IS the key (GetSessionCwd_ already built it with resolve()).
  // POSIX: getcwd(3) is always canonical — no trailing slash, no "." / ".." —
  // so normalize HERE, in the single source of truth. Normalizing only at some
  // call sites is how a persisted "/ws/" ends up sanitized as "-ws-" instead of
  // the CLI's "-ws": the probe misses the transcript and the mirror refuses to
  // snapshot it. Every caller gets the canonical string by construction.
  return platform === "win32" ? session_cwd : resolve(workspace);
}

/**
 * Order path candidates so the CLI-authoritative key comes first, deduped on
 * the resolved path. Lookup helpers (FindOwnTranscript_ etc.) stay permissive —
 * they answer "does a transcript exist?" — but must prefer the file the CLI is
 * actually reading.
 */
export function OrderCandidatesByCliKey_(candidates, session_cwd, workspace, platform = process.platform) {
  const key = CliTranscriptKeyPath_(session_cwd, workspace, platform);
  const out = [];
  const seen = new Set();
  for (const candidate of [key, ...candidates]) {
    if (!candidate || typeof candidate !== "string") continue;
    const resolved = resolve(candidate);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(candidate);
  }
  return out;
}

/**
 * Compute the sanitized prefix used to locate a CLI project dir.
 * Mirrors CLI's sanitizePath but stops at truncation — no hash is appended.
 * The CLI's hash uses Bun.hash, which we cannot match from Node.
 */
export function SanitizedPrefix_(path_str) {
  const sanitized = path_str.replace(/[^a-zA-Z0-9]/g, "-");
  return sanitized.length <= MAX_SANITIZED_LENGTH
    ? sanitized
    : sanitized.slice(0, MAX_SANITIZED_LENGTH);
}

/**
 * Locate the CLI's encoded project dir without computing its hash.
 *   - Short path: prefix equals the full dir name → exact match.
 *   - Long path: prefix + "-<hash>" → first startsWith match.
 * Returns absolute path to the dir, or null if not found.
 * Sync (readdirSync) to preserve LazyRespawn's sync signature.
 */
function IsDirectoryNoSymlink_(p) {
  try {
    const st = lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function IsFileNoSymlink_(p) {
  try {
    const st = lstatSync(p);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Locate the CLI's encoded project dir for `path_str`.
 *
 * The CLI appends a hash suffix ONLY when the sanitized name exceeds
 * MAX_SANITIZED_LENGTH (sessionStoragePortable.ts sanitizePath), so:
 *   - short name → the dir name is deterministically EQUAL to the sanitized
 *     name; a `prefix-` hit is a DIFFERENT (longer) path, never this one.
 *   - long name  → the dir name is `prefix-<hash>`; prefix matching is the only
 *     way to find it without reproducing Bun.hash.
 *
 * Treating short names as prefix-matchable is what let the Windows workspace
 * key collide with a sibling session's junction dir and made a fresh session
 * pick `--continue` (spec §3.2.1, drift d-1).
 */
export function FindCliProjectDir_(projects_root, path_str) {
  const prefix = SanitizedPrefix_(path_str);
  const truncated = path_str.replace(/[^a-zA-Z0-9]/g, "-").length > prefix.length;
  try {
    const entries = readdirSync(projects_root);
    const exact = resolve(projects_root, prefix);
    if (entries.includes(prefix) && IsDirectoryNoSymlink_(exact)) return exact;
    if (!truncated) return null;  // short name: exact match is the ONLY match
    const match = entries.find((e) => e.startsWith(prefix + "-") && IsDirectoryNoSymlink_(resolve(projects_root, e)));
    return match ? resolve(projects_root, match) : null;
  } catch {
    return null;  // missing projects_root → no history
  }
}

/**
 * Check if a CLI conversation JSONL file exists for a given session UUID.
 * Tries the given path_str across every projects_root base (typically canonical and
 * legacy overlay project roots), using prefix-scan to find dirs whose hash suffix differs
 * from what Node can compute.
 *
 * NOTE: This function only checks ONE path encoding. Callers needing to try
 * both the session-cwd symlink and the real workspace must invoke it twice
 * (see LazyRespawn for the canonical pattern).
 */
export function HasCliConversation_(session_id, path_str, projects_roots) {
  for (const base of projects_roots) {
    const dir = FindCliProjectDir_(base, path_str);
    if (dir && IsFileNoSymlink_(resolve(dir, `${session_id}.jsonl`))) return true;
  }
  return false;
}

// Mirrors history-scanner.mjs UUID_RE — CLI conversation files are <uuid>.jsonl.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Count DISTINCT CLI conversation UUIDs reachable from the given path encodings
 * across the given project roots (§5.7). LazyRespawn uses this to decide whether
 * a bare --continue is safe: ONLY when exactly one conversation lives in the
 * resolved project dir. With >1, --continue would resume whichever is "most
 * recent in cwd" — possibly a SIBLING session's. With 0, there is nothing to
 * continue.
 *
 * Dedups project dirs (symlink-target == workspace, collapsed bases) and dedups
 * UUIDs across dirs so the same file reached two ways counts once.
 */
export function CountCliConversations_(path_candidates, projects_roots) {
  const project_dirs = new Set();
  for (const base of projects_roots) {
    for (const path_str of path_candidates) {
      const dir = FindCliProjectDir_(base, path_str);
      if (dir) project_dirs.add(dir);
    }
  }
  const uuids = new Set();
  for (const dir of project_dirs) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;  // unreadable dir contributes nothing
    }
    for (const e of entries) {
      if (!e.endsWith(".jsonl")) continue;
      const stem = e.slice(0, -6);
      if (UUID_RE.test(stem) && IsFileNoSymlink_(resolve(dir, e))) uuids.add(stem);
    }
  }
  return uuids.size;
}

/**
 * Absolute path of THIS session's already-existing <id>.jsonl, trying every
 * (base × path encoding) pair, or null. Shared by the D1 capture trigger and
 * the D3 heal step. Read-only.
 *
 * @param {string[]} path_candidates  e.g. [session_cwd, resolve(workspace)]
 * @param {string[]} projects_roots   project base dirs
 * @param {string}   session_id
 */
export function FindOwnTranscript_(path_candidates, projects_roots, session_id) {
  for (const base of projects_roots) {
    for (const path_str of path_candidates) {
      const dir = FindCliProjectDir_(base, path_str);
      if (!dir) continue;
      const jsonl = resolve(dir, `${session_id}.jsonl`);
      if (IsFileNoSymlink_(jsonl)) return jsonl;
    }
  }
  return null;
}

export function FindResumableOwnTranscript_(path_candidates, projects_roots, session_id) {
  for (const base of projects_roots) {
    for (const path_str of path_candidates) {
      const dir = FindCliProjectDir_(base, path_str);
      if (!dir) continue;
      const jsonl = resolve(dir, `${session_id}.jsonl`);
      if (IsFileNoSymlink_(jsonl) && IsResumableTranscript_(jsonl)) return jsonl;
    }
  }
  return null;
}

/** The CLI's own projects root — the only WRITE root (legacy dirs are read-only). */
export function CanonicalProjectRoot_(ctx) {
  return resolve(ctx?.config?.projects_dir || (ctx?.config?.claude_config_dir
    ? resolve(ctx.config.claude_config_dir, "projects")
    : resolve(ctx.config.effective_home, ".claude", "projects")));
}

export function ProjectLookupRoots_(ctx) {
  const roots = [];
  const add = (p) => {
    if (!p || typeof p !== "string") return;
    const r = resolve(p);
    if (!roots.includes(r)) roots.push(r);
  };

  add(CanonicalProjectRoot_(ctx));
  for (const legacy of ctx?.config?.legacy_projects_roots || []) add(legacy);
  return roots;
}

export function WritableProjectRoots_(ctx) {
  return [CanonicalProjectRoot_(ctx)];
}

function IsInside_(root, path_str) {
  const rel = relative(resolve(root), resolve(path_str));
  return rel === "" || (!rel.startsWith("..") && !rel.includes(":"));
}

function LegacySessionCwdCandidates_(ctx, session_id) {
  AssertSafeSessionId(session_id);
  const out = [];
  for (const legacy_data_dir of ctx?.config?.legacy_data_dirs || []) {
    if (!legacy_data_dir || typeof legacy_data_dir !== "string") continue;
    const candidate = resolve(legacy_data_dir, "session-cwd", session_id);
    if (!IsInside_(legacy_data_dir, candidate)) continue;
    if (!existsSync(candidate)) continue;
    out.push(candidate);
  }
  return out;
}

export function CopyTranscriptToCanonical_(src, dst) {
  if (resolve(src) === resolve(dst)) return true;
  mkdirSync(dirname(dst), { recursive: true });
  const tmp = `${dst}.copy-tmp.${process.pid}`;
  try {
    copyFileSync(src, tmp);
    renameSync(tmp, dst);
    return true;
  } catch {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    return false;
  }
}

/**
 * D3 heal, key-aware. Make sure the transcript the CLI will actually READ is
 * present and resumable:
 *
 *   1. CLI-key path already resumable → nothing to do.
 *   2. Some lookup candidate holds a resumable transcript → copy it onto the
 *      CLI-key path (atomic temp+rename; the source is never touched). This is
 *      the Windows存量 fix for issue #69: a transcript previously written to
 *      the workspace key gets moved onto the junction key on first activation.
 *   3. Otherwise restore from the transcript mirror.
 *
 * Returns { path, migrated } — path is the CLI-key path (null when it cannot be
 * reconstructed, e.g. a >200-char key needing an unguessable Bun.hash). Never
 * throws: a failure logs and reports migrated=false so the caller's resume
 * decision degrades exactly as before.
 *
 * Non-authoritative key files are NEVER deleted — rollback and old-checkout
 * compatibility both depend on the "only ever add" data contract.
 *
 * @param {object} ctx
 * @param {string} session_id
 * @param {string[]} candidates — lookup encodings (session_cwd, legacy, workspace)
 * @param {string[]} bases — project roots (canonical first)
 * @param {{platform?: string, session_cwd: string, workspace: string}} opts
 */
export function HealTranscriptAtCliKey_(ctx, session_id, candidates, bases, opts = {}) {
  const { platform = process.platform, session_cwd, workspace } = opts;
  const cli_key = CliTranscriptKeyPath_(session_cwd, workspace, platform);
  const target = CanonicalTranscriptPath_(cli_key, bases, session_id);
  if (!target) {
    console.warn(`[transcript-key] cannot reconstruct CLI key for ${session_id} (${cli_key.length} chars); heal skipped`);
    return { path: null, migrated: false };
  }
  try {
    if (IsFileNoSymlink_(target) && IsResumableTranscript_(target)) {
      return { path: target, migrated: false };
    }
    const source = FindResumableOwnTranscript_(candidates, bases, session_id);
    if (source && resolve(source) !== resolve(target)) {
      if (CopyTranscriptToCanonical_(source, target) && IsResumableTranscript_(target)) {
        console.log(`[recovery] session ${session_id}: migrated transcript ${source} → ${target} (CLI key)`);
        try { ctx.transcript_mirror?.SnapshotIfValid_?.(session_id, target); } catch { /* best-effort */ }
        return { path: target, migrated: true };
      }
      console.warn(`[recovery] session ${session_id}: transcript migration to CLI key failed`);
      return { path: target, migrated: false };
    }
    if (source) return { path: target, migrated: false }; // already the same file
    try { ctx.transcript_mirror?.RestoreFromMirror_?.(session_id, target); } catch { /* best-effort */ }
    return { path: target, migrated: false };
  } catch (err) {
    console.warn(`[transcript-mirror] heal ${session_id} failed: ${err.message}`);
    return { path: target, migrated: false };
  }
}

/**
 * Where THIS session's <id>.jsonl SHOULD live, per the CLI's own key rules.
 *
 * Takes ONE authoritative path (see CliTranscriptKeyPath_) — never a candidate
 * list. An earlier version scanned candidates in reverse and fell back to the
 * workspace encoding, which is exactly what made imported sessions unresumable
 * on Windows (issue #69). A wrong-key fallback is worse than an explicit null:
 * callers must surface the failure rather than silently write where the CLI
 * will never look.
 *
 *   1. If an encoded project dir already exists (exact or prefix+hash match),
 *      return <dir>/<id>.jsonl.
 *   2. Else RECONSTRUCT the dir the CLI will create on its next spawn —
 *      sanitizePath(authoritative_path) under the canonical root — so heal works
 *      even when the whole <slug>/ dir was deleted.
 *
 * Returns null only when reconstruction is non-deterministic: the CLI appends
 * an unguessable Bun.hash to sanitized names exceeding MAX_SANITIZED_LENGTH,
 * which Node cannot reproduce.
 */
export function CanonicalTranscriptPath_(authoritative_path, projects_roots, session_id) {
  const canonical_base = projects_roots[0];
  if (!canonical_base || !authoritative_path) return null;
  const dir = FindCliProjectDir_(canonical_base, authoritative_path);
  if (dir) return resolve(dir, `${session_id}.jsonl`);
  const sanitized = authoritative_path.replace(/[^a-zA-Z0-9]/g, "-");
  if (sanitized.length <= MAX_SANITIZED_LENGTH) {
    return resolve(canonical_base, sanitized, `${session_id}.jsonl`);
  }
  return null;
}

/**
 * Remove CLI conversation files for a deleted session.
 * Iterates dual bases (canonical and legacy overlay project roots) and uses prefix-scan to
 * locate dirs whose hash suffix Web cannot recompute. Also removes the
 * per-session cwd symlink itself.
 *
 * @param projects_roots — optional override (used by tests); production
 *                         derives from ctx.config.
 */
export function CleanupCliConversations_(ctx, session_id, workspace, projects_roots) {
  const session_cwd_dir = resolve(ctx.config.data_dir, "session-cwd");
  const session_cwd_path = resolve(session_cwd_dir, session_id);

  // Two path encodings to try: real workspace + session-specific symlink.
  // Normalize the stored workspace first — a non-canonical "/ws/" sanitizes to
  // "-ws-" and would silently miss the CLI's "-ws" dir, leaving an orphaned
  // transcript behind on delete (the one place cleanup must not miss).
  const path_candidates = [resolve(workspace)];
  if (existsSync(session_cwd_path)) path_candidates.push(session_cwd_path);

  const bases = projects_roots || WritableProjectRoots_(ctx);

  // Dedup project dirs: the real workspace and the session-cwd symlink can map
  // to the SAME CLI project dir (symlink target == workspace), and two bases
  // can collapse to one. Collect a Set so we touch each dir once.
  const project_dirs = new Set();
  for (const base of bases) {
    for (const path_str of path_candidates) {
      const dir = FindCliProjectDir_(base, path_str);
      if (dir) project_dirs.add(dir);
    }
  }

  // §5.9 iron rule: with a SHARED default cwd, sibling sessions keep their
  // <uuid>.jsonl in the SAME project dir. Delete ONLY this session's file —
  // never rmSync the dir (that would wipe siblings' recoverable conversations).
  const corrupt_prefix = `${session_id}.jsonl.corrupt-`;
  for (const project_dir of project_dirs) {
    const jsonl = resolve(project_dir, `${session_id}.jsonl`);
    if (IsFileNoSymlink_(jsonl)) {
      try {
        unlinkSync(jsonl);
        console.log(`[server] Cleaned CLI conversation file: ${jsonl}`);
      } catch (err) {
        console.error(`[server] Failed to clean CLI conversation file: ${err.message}`);
      }
    }
    // Also sweep this session's D3 restore evidence (<id>.jsonl.corrupt-<ts>.<n>).
    // These are written by TranscriptMirror.RestoreFromMirror_ into the CLI
    // project dir, are session-private (prefixed with this session's id), and
    // are NOT touched by the web-side mirror teardown — so without this they
    // leak forever. Prefix-scoped so a sibling's evidence is never removed.
    let entries;
    try { entries = readdirSync(project_dir); } catch { entries = []; }
    for (const e of entries) {
      if (!e.startsWith(corrupt_prefix)) continue;
      try {
        unlinkSync(resolve(project_dir, e));
        console.log(`[server] Cleaned CLI transcript evidence: ${resolve(project_dir, e)}`);
      } catch (err) {
        console.error(`[server] Failed to clean transcript evidence: ${err.message}`);
      }
    }
  }

  // The per-session cwd symlink IS session-private — safe to remove.
  if (existsSync(session_cwd_path)) {
    try {
      unlinkSync(session_cwd_path);
    } catch (err) {
      console.error(`[server] Failed to clean session cwd symlink: ${err.message}`);
    }
  }
}

/**
 * Strip terminal query/response sequences from snapshot replay data.
 *
 * Ink spinner frames are filtered at render time inside
 * services/session-snapshot.mjs RenderForClient.
 */
export function StripTerminalNoise(data) {
  return data
    // --- Queries (prevent xterm from generating responses) ---
    .replace(/\x1b\[c/g, "")                  // DA1 request
    .replace(/\x1b\[>[0-9]*q/g, "")           // XTVERSION / primary DA query
    .replace(/\x1b\[\?1004[hl]/g, "")         // Focus event enable/disable
    // --- Kitty keyboard protocol (all forms) ---
    // Defensive cleanup: xterm.js v6 ignores these (no handler registered),
    // but stripping keeps replay data clean and prevents issues if a future
    // xterm.js version adds Kitty keyboard protocol support.
    .replace(/\x1b\[>[0-9;]*u/g, "")          // Kitty push mode (CSI > flags u)
    .replace(/\x1b\[=[0-9;:]*u/g, "")         // Kitty set mode  (CSI = flags;mode u)
    .replace(/\x1b\[<u/g, "")                 // Kitty pop mode  (CSI < u)
    .replace(/\x1b\[\?u/g, "")                // Kitty query mode (CSI ? u)
    // --- Responses (meaningless on replay) ---
    .replace(/\x1b\[\?[0-9;]*c/g, "")         // DA1 responses
    .replace(/\x1b\[>[0-9;]*c/g, "")          // DA2 responses
    .replace(/\x1b\[[OI]/g, "")               // Focus events
    .replace(/\x1bP[^\x1b]*\x1b\\/g, "");     // DCS responses
}

/**
 * D0(b): should this parked session be auto-respawned at boot?
 *
 * Called ONLY for IDs already collected in `was_active_ids` — i.e. sessions
 * that WERE active before the restart and have since been reset to
 * {status:"stopped", pid:null}. So the "was active" fact is encoded by
 * membership in that list, NOT by the live status (which we just overwrote to
 * "stopped"). The status must therefore NOT be re-checked here — doing so would
 * reject every candidate, silently turning auto-respawn into a no-op.
 *
 * Eligible ⇔ the record still exists (not deleted between collection and the
 * respawn loop) AND no PTY is already attached (pid null). The pid guard makes
 * the loop idempotent against a user who manually restarted the session in the
 * race window between http_server.listen() and this loop — never double-spawn.
 *
 * Each eligible session is then routed through LazyRespawn's D3 heal step.
 */
export function RespawnEligible_(session) {
  return !!session && !session.pid;
}

/**
 * A respawn that could not start the session: said out loud, and the row says "stopped" (never left "running"
 * without a process — SessionStore.Update's terminal-state invariant clears the pending-schedules badge with it).
 * The one failure handling of LazyRespawn, on its direct path and on the one deferred behind a stop.
 */
function RespawnFailed_(ctx, session_id, err) {
  console.error(`[server] Failed to respawn session ${session_id}:`, err?.message ?? err);
  try {
    ctx.session_store.Update(session_id, { status: "stopped" });
  } catch (e) {
    console.warn(`[server] Failed to record the failed respawn of session ${session_id}: ${e?.message ?? e}`);
  }
}

/**
 * Respawn a PTY for a persisted session (cold/lazy restore).
 * @param {Function} on_data — HandlePtyData callback
 * @param {Function} on_exit — HandlePtyExit callback
 */
export function LazyRespawn(ctx, session_id, session, on_data, on_exit) {
  // Imported read-only sessions (spec 2026-11-11 §4.8) have no resumable CLI
  // conversation (Codex) and must never spawn a PTY. Single choke point: every
  // respawn caller (activation, model/provider switch, boot recovery) flows
  // through here, so one guard covers them all. Return BEFORE touching the
  // workspace — a respawn must not mkdir a project directory either.
  if (session?.read_only === true) {
    console.warn(`[respawn] refusing read-only session ${session_id}`);
    return;
  }
  // The session's stop is still running (PtyManager.Kill of a Windows work-item / WSL session ends the old CLI off
  // the event loop — on the Linux side by session id): a respawn started now is killed by that stop, so it waits.
  // The row is read again after the wait: gone (deleted), stopped again (a Kill asked for after this respawn), or
  // already respawned (another caller) — then there is nothing to do here.
  const stopping = ctx.pty_manager?.Stopping?.(session_id) ?? null;
  if (stopping != null) {
    const kills_seen = stopping.kills;
    stopping.done.then(() => {
      // Deferred, no caller left to throw to: a respawn that fails HERE (outside the spawn's own try below — the
      // workspace, the provider environment, the transcript lookup) is handled as that one is (review 810 #35), not
      // left as an unhandled rejection with the session showing no PTY and no end.
      try {
        const fresh = ctx.session_store.Get(session_id);
        if (!fresh || stopping.kills !== kills_seen || ctx.pty_manager.IsAlive(session_id)) return;
        LazyRespawn(ctx, session_id, fresh, on_data, on_exit);
      } catch (err) {
        RespawnFailed_(ctx, session_id, err);
      }
    }, (e) => RespawnFailed_(ctx, session_id, e));
    return;
  }
  // Normalize ONCE, up front. The CLI derives its project-dir key from the cwd
  // string the OS hands it (always canonical), so a persisted workspace like
  // "/ws/" or "/ws/./" would sanitize to a DIFFERENT project-dir name ("-ws-")
  // than the CLI's ("-ws") — the probe then misses the on-disk transcript and
  // the session silently reopens blank. Resolving here keeps heal, probe and
  // snapshot on exactly the CLI's string (the import side already normalizes).
  const workspace = resolve(session.workspace);
  if (!existsSync(workspace)) {
    mkdirSync(workspace, { recursive: true });
  }

  // Ensure the SessionStorage append fd is open for this session before
  // the respawned PTY starts emitting data. EnsureSession is idempotent
  // and runs the integrity-trim on the existing raw.log so a partial
  // trailing ANSI escape from a prior crash is removed before append.
  if (ctx.session_storage) {
    try { ctx.session_storage.EnsureSession(session_id); }
    catch (err) { console.warn(`[session-storage] EnsureSession ${session_id} failed: ${err.message}`); }
  }
  if (!ctx.pty_parser.GetState(session_id)) {
    ApplySessionContextLimit(ctx, session_id, { reset_parser: true });
  }

  const provider = GetProvider(ctx, session.features.provider);
  const provider_env = BuildProviderEnv(ctx, provider);
  // Iron rule: a pi session must respawn under pi, never sessionDae. Read the
  // backend off the persisted session row so a kill-9 + reboot round-trip
  // keeps driving the right CLI (RED#2 in the P1 review).
  const backend = session.cli_backend_id || "sessionDae";
  // Spec 2026-11-02 webai-mock-page §5.2: respawn is a spawn point too —
  // without this the marker is lost and the CLI's MockPageTool unregisters.
  InjectsessionDaePort_(ctx, provider_env, backend);
  // Login gate (spec 2026-12-10 loopback-local-token §3.1): respawn is a spawn
  // point too — without the instance local token every loopback call of the
  // respawned CLI (dispatch / team / mock_page) 401s at the gate. Children keep
  // it as well; only the dispatch token below is stripped for them.
  InjectLocalToken_(ctx, provider_env, backend);

  // Dispatch-orchestration (spec 2026-11-07 §4.4): respawn is a spawn point
  // too — re-inject the session's PERSISTED dispatch token so a respawned
  // CLI keeps its loopback auth across server restarts. Children (rows with
  // parent_session_id) never get one (F7). Raw-row read: Get strips secrets.
  if (backend === "sessionDae") {
    if (session.parent_session_id) {
      delete provider_env.SESSIONDAE_DISPATCH_TOKEN;
    } else {
      let token = ctx.session_store.GetDispatchToken_?.(session_id);
      if (!token && ctx.goals?.eligible(session)) {
        token = randomUUID();
        ctx.session_store.Update(session_id, { dispatch_token: token });
      }
      if (typeof token === "string" && token) {
        provider_env.SESSIONDAE_DISPATCH_TOKEN = token;
        if (ctx.goals?.eligible(session)) provider_env.SESSIONDAE_GOAL_SESSION = session_id;
      }
    }
  }

  // Use per-session symlink as PTY cwd to isolate CLI conversation storage.
  // pi buckets by process cwd and has no transcript-symlink mechanism, so
  // Spawn ignores this for pi (it drives cwd from add_dir_workspace below).
  const session_cwd = GetSessionCwd_(ctx, session_id, workspace);

  // Detect whether THIS session has its own anchored conversation. Try both
  // encodings (session-cwd symlink and real workspace) against canonical and
  // legacy overlay project roots.
  const bases = ProjectLookupRoots_(ctx);

  // D3 heal: before deciding the resume strategy, make sure our own transcript
  // on disk is valid. If it exists but is a stub/corrupt, or was deleted while
  // a valid mirror snapshot exists, restore it. Guarded — a missing mirror or
  // a healthy transcript makes this a no-op (zero regression for the common
  // path). See spec §4.4. pi sessions store transcripts under
  // ~/.pi/agent/sessions/, not sessionDae's ~/.claude/projects/, so the heal is
  // sessionDae-only (for pi it would probe a layout that doesn't exist).
  if (backend === "sessionDae" && ctx.transcript_mirror) {
    // Authoritative (CLI-key) encoding first so every lookup below prefers the
    // file the CLI is actually reading, then legacy/workspace fallbacks.
    const candidates = OrderCandidatesByCliKey_(
      [session_cwd, ...LegacySessionCwdCandidates_(ctx, session_id), resolve(workspace)],
      session_cwd,
      workspace,
    );
    // The CLI reads/writes under ITS key (Windows: the session-cwd junction —
    // see CliTranscriptKeyPath_), so the heal target must use the same key.
    HealTranscriptAtCliKey_(ctx, session_id, candidates, bases, { session_cwd, workspace });
  }

  // Resume strategy — iron rule §5.7 (never resume the WRONG conversation in a
  // shared cwd). Branch by backend because the two CLIs have different session
  // storage layouts and resume semantics.
  let continue_session = false;
  let resume_session_id = undefined;
  if (backend === "pi") {
    // pi anchors sessions by exact UUID via --session-id <uuid> (creates if
    // absent). The sessionDae probes below are meaningless for pi (they scan
    // ~/.claude/projects/), so skip them and always re-anchor on the session
    // id. BuildPiArgs_ turns (continue_session=true, session_id=<uuid>) into
    // --session-id <uuid>.
    continue_session = true;
    resume_session_id = session_id;
  } else {
    const resume_bases = WritableProjectRoots_(ctx);
    // Probe EXACTLY the CLI's own query surface — one key, no extra encodings.
    // The CLI resolves --resume / --continue / --session-id exclusively against
    // getProjectDir(getOriginalCwd()) (main.tsx:1297/3220/3772 every one of
    // them), so any candidate the CLI would not look at can only make us pick
    // a flag the CLI then fails on: a stale workspace-key copy on Windows makes
    // us choose --resume/--continue, and the CLI exits 1 with "No conversation
    // found" — the very symptom of issue #69. Heal has already moved any
    // resumable transcript onto this key, so "strict" loses nothing.
    const cli_key = CliTranscriptKeyPath_(session_cwd, workspace);
    const has_own_conversation = HasCliConversation_(session_id, cli_key, resume_bases);
    //   own <id>.jsonl exists           → --resume <id>      (precise; always safe)
    //   else exactly 1 convo in the dir → --continue         (unambiguous legacy)
    //   else (0 or >1 convos)           → --session-id <id>  (anchor fresh; never
    //                                       hijack a sibling via "most recent")
    if (has_own_conversation) {
      continue_session = true;
      resume_session_id = session_id;
    } else {
      const convo_count = CountCliConversations_([cli_key], bases);
      // Imported rows carry a session id the CLI has never seen (spec
      // 2026-12-11 §4.2): bare --continue would attach them to the single
      // sibling conversation in the dir — someone else's chat. Anchor fresh.
      if (convo_count === 1 && !session?.imported_from) {
        continue_session = true;
        console.log(`[server] Session ${session_id}: single legacy conversation in cwd → --continue`);
      } else {
        resume_session_id = session_id;
        console.log(`[server] Session ${session_id}: ${convo_count} conversations in cwd → anchoring fresh with --session-id`);
      }
    }
  }

  try {
    // Spec §10.4 / §8.5 — LazyRespawn must transparently propagate
    // session.agent_def_json back into Spawn opts so a kill -9 + reboot
    // cycle preserves inline agent injection. Without this, sessions that
    // had their .md file deleted between Step A persist and the reboot
    // would silently fall back to --agent <name> and fail to load.
    // cli_backend_id is forwarded so pi respawns under pi (RED#2).
    //
    // R1 (attachment-upload spec §4.1): mkdir the attachments dir BEFORE
    // Spawn — the CLI silently skips a missing --add-dir target. Idempotent;
    // relay sids no-op (registry returns undefined → no --add-dir).
    EnsureAttachmentsDir_(ctx, session_id);
    // An isolated session (personal-assistant M2 §5.3) respawns isolated — the row decides, never the caller.
    // Inside the try: a malformed isolation record fails this respawn (stopped), never spawns un-isolated.
    const iso = IsolatedSpawnInputs(ctx, session, provider_env, { canonical_projects_root: () => CanonicalProjectRoot_(ctx) });
    // Pre-REPL gates are now CLI-native (sessionDae !50, 2026-10-10 spec §3.4):
    // no server-side seeding on the LazyRespawn path either.
    const { pid } = ctx.pty_manager.Spawn(
      session_id,
      {
        workspace: session_cwd,
        add_dir_workspace: workspace,
        features: session.features,
        side_session: !!session.side_parent_id,
        provider_env: iso.provider_env,
        ...(iso.isolation != null ? { isolation: iso.isolation } : {}),
        cli_backend_id: backend,
        continue_session,
        session_id: resume_session_id,
        agent: session.agent || null,
        agent_def_json: session.agent_def_json || null,
        attachments_dir: GetAttachmentsDir_(ctx, session_id),
      },
      (data) => on_data(ctx, session_id, data),
      (exit_code) => on_exit(ctx, session_id, exit_code),
    );
    ctx.session_store.Update(session_id, { status: "idle", pid, exit_code: null });
  } catch (err) {
    RespawnFailed_(ctx, session_id, err);
  }
}
