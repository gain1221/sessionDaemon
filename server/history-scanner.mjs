// web/server/history-scanner.mjs

/**
 * Scans ~/.claude/projects/ for sessionDae workspace sessions that exist
 * in the CLI's conversation storage but are not yet in the web session store.
 * Imports them as historical (stopped) sessions.
 */

import { readdirSync, statSync, existsSync, readlinkSync, lstatSync } from "node:fs";
import { resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { IsResumableTranscript_ } from "./services/transcript-validator.mjs";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { IsPiSessionFile_, ParsePiSessionHeader_, ExtractPiName_ } from "./history-scanner-pi.mjs";

// Regex to extract workspace UUID from project dir name.
// Handles both sessionDae-workspace and sessionDae_workspace patterns.
const WORKSPACE_UUID_RE = /sessionDae[-_]workspace-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function IsDirectoryNoSymlink_(path) {
  try {
    const st = lstatSync(path);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function FileStatNoSymlink_(path) {
  try {
    const st = lstatSync(path);
    return st.isFile() && !st.isSymbolicLink() ? st : null;
  } catch {
    return null;
  }
}

/**
 * Detect whether a session's cwd is under the OS temp directory.
 * Sessions created while running pi/sessionDae tests (or build scripts) land
 * in TMPDIR (e.g. /var/folders/.../T/pi-... on macOS, /tmp/... on Linux) and
 * should never surface as historical sessions in the web UI. Resolves the
 * real path to see through macOS' /var -> /private/var symlink so the prefix
 * match still holds after path normalization.
 */
function IsTempDirCwd_(cwd) {
  if (!cwd || typeof cwd !== "string") return false;
  try {
    const tmp = resolve(tmpdir());
    const resolved = resolve(cwd);
    if (resolved === tmp) return true;
    const prefix = tmp.endsWith(sep) ? tmp : tmp + sep;
    return resolved.startsWith(prefix);
  } catch {
    return false;
  }
}

export class HistoryScanner {
  /**
   * @param {string|string[]} claude_dirs — path(s) to ~/.claude (supports multiple for container
   *   environments where homedir() and EFFECTIVE_HOME differ)
   * @param {string} workspace_root — path to ~/sessionDae_workspace
   * @param {string|null} pi_sessions_root — optional path to ~/.pi/agent/sessions.
   *   When null, pi scan is skipped entirely (zero-regression default).
   */
  constructor(claude_dirs, workspace_root, pi_sessions_root = null) {
    this.claude_dirs_ = Array.isArray(claude_dirs) ? claude_dirs : [claude_dirs];
    this.workspace_root_ = workspace_root;
    this.pi_sessions_root_ = pi_sessions_root || null;
  }

  /**
   * Scan for historical sessions not yet in the web session store.
   * Two-pass scan:
   *   1. ~/.claude/projects/ for JSONL conversation records (has chat history)
   *   2. ~/sessionDae_workspace/ for UUID subdirs without conversation records
   *
   * @param {Set<string>} existing_ids — session IDs already in the store (including deleted)
   * @returns {Promise<Array>} — session objects to import, sorted by last_active_at desc
   */
  async Scan(existing_ids) {
    const found_ids = new Set();
    const tasks = [];
    const seen_project_ids = new Set();

    // Pass 1: scan ~/.claude/projects/ for conversation JSONL files.
    // Iterate all claude_dirs to handle container environments where HOME and
    // EFFECTIVE_HOME differ (e.g. HOME=/root but EFFECTIVE_HOME=/home/caros).
    for (const claude_dir of this.claude_dirs_) {
      const projects_dir = resolve(claude_dir, "projects");
      if (!existsSync(projects_dir)) continue;
      try {
        const dirs = readdirSync(projects_dir);
        for (const dir of dirs) {
          const match = dir.match(WORKSPACE_UUID_RE);
          if (!match) continue;
          const uuid = match[1];
          if (existing_ids.has(uuid) || seen_project_ids.has(uuid)) continue;
          const project_path = resolve(projects_dir, dir);
          if (!IsDirectoryNoSymlink_(project_path)) continue;
          const session = await this.ScanProject_(uuid, project_path);
          if (!session) continue;
          seen_project_ids.add(uuid);
          found_ids.add(uuid);
          tasks.push(Promise.resolve(session));
        }
      } catch {
        // projects dir unreadable, continue
      }
    }

    // Pass 2: scan ~/sessionDae_workspace/ for UUID subdirs not covered by pass 1.
    if (existsSync(this.workspace_root_)) {
      try {
        const entries = readdirSync(this.workspace_root_);
        for (const name of entries) {
          if (!UUID_RE.test(name)) continue;
          if (existing_ids.has(name) || found_ids.has(name)) continue;
          const workspace_path = resolve(this.workspace_root_, name);
          try {
            if (!statSync(workspace_path).isDirectory()) continue;
          } catch {
            continue;
          }
          tasks.push(this.ScanWorkspaceDir_(name, workspace_path));
        }
      } catch {
        // workspace root unreadable
      }
    }

    const results = await Promise.allSettled(tasks);
    const sessions = results
      .filter((r) => r.status === "fulfilled" && r.value !== null)
      .map((r) => r.value);

    // Pass 3: optional pi session boot import. Awaited AFTER allSettled because
    // PiScan_ returns an array of sessions; pushing it into `tasks` would nest
    // (existing `.map((r) => r.value)` treats r.value as a single element).
    // Each pi session carries explicit cli_backend_id:"pi" (IRON RULE — Import()
    // backfill would default null/undefined to "sessionDae" and misroute resume).
    //
    // Wrapped in try/catch so a pi-scan failure CANNOT strand the sessionDae
    // sessions already assembled in `sessions` — pi isolation by construction,
    // not just by audit. A thrown error here is logged and swallowed; sessionDae
    // import proceeds regardless.
    if (this.pi_sessions_root_) {
      try {
        const pi_sessions = await this.PiScan_(existing_ids);
        for (const s of pi_sessions) {
          // Cross-backend UUID collision is negligible (UUIDv7 + separate
          // namespaces), and SessionStore.Import is idempotent on id —
          // re-importing an id already in sessions_ is a no-op. found_ids is
          // updated for belt-and-suspenders dedup at the scanner level.
          sessions.push(s);
          found_ids.add(s.id);
        }
      } catch (err) {
        console.error("[history-scanner] pi scan failed, continuing with sessionDae only:", err?.message || err);
      }
    }

    // Sort by last_active_at descending (most recent first).
    sessions.sort((a, b) => b.last_active_at - a.last_active_at);
    return sessions;
  }

  /**
   * Scan a single project directory for conversation data.
   * @returns {Promise<object|null>}
   */
  async ScanProject_(workspace_uuid, project_path) {
    let entries;
    try {
      entries = readdirSync(project_path);
    } catch {
      return null;
    }

    // Find JSONL conversation files (top-level only, skip subagents/).
    const jsonl_files = [];
    for (const f of entries) {
      if (!f.endsWith(".jsonl")) continue;
      const full_path = resolve(project_path, f);
      const stat = FileStatNoSymlink_(full_path);
      if (stat && IsResumableTranscript_(full_path)) {
        jsonl_files.push({ path: full_path, mtime_ms: stat.mtimeMs });
      }
    }

    if (jsonl_files.length === 0) return null;

    // Use the most recent JSONL file.
    jsonl_files.sort((a, b) => b.mtime_ms - a.mtime_ms);
    const latest = jsonl_files[0];

    // Extract first user message as session name.
    const first_prompt = await this.ExtractFirstPrompt_(latest.path);
    const session_name = first_prompt
      ? first_prompt.substring(0, 50) + (first_prompt.length > 50 ? "..." : "")
      : `session-${workspace_uuid.substring(0, 8)}`;

    const workspace_path = resolve(this.workspace_root_, workspace_uuid);

    return {
      id: workspace_uuid,
      name: session_name,
      name_source: "user",
      workspace: workspace_path,
      status: "stopped",
      pid: null,
      created_at: latest.mtime_ms,
      last_active_at: latest.mtime_ms,
      stopped_at: latest.mtime_ms,
      cost_usd: 0,
      context_tokens: 0,
      context_limit: 200000,
      features: {
        bypass_permissions: true,
        model: "",
        thinking: "enabled",
        effort: "high",
        provider: "",
      },
    };
  }

  /**
   * Create a session entry from a workspace directory that has no JSONL record.
   * Uses the directory mtime as the timestamp.
   * @returns {Promise<object|null>}
   */
  async ScanWorkspaceDir_(workspace_uuid, workspace_path) {
    let mtime_ms;
    try {
      mtime_ms = statSync(workspace_path).mtimeMs;
    } catch {
      return null;
    }

    return {
      id: workspace_uuid,
      name: `session-${workspace_uuid.substring(0, 8)}`,
      name_source: "user",
      workspace: workspace_path,
      status: "stopped",
      pid: null,
      created_at: mtime_ms,
      last_active_at: mtime_ms,
      stopped_at: mtime_ms,
      cost_usd: 0,
      context_tokens: 0,
      context_limit: 200000,
      features: {
        bypass_permissions: true,
        model: "",
        thinking: "enabled",
        effort: "high",
        provider: "",
      },
    };
  }

  /**
   * Scan for historical sessions associated with a specific directory.
   *
   * Uses prefix matching: selecting ~/ws/github finds all sessions from
   * ~/ws/github/project-a, ~/ws/github/project-b, etc.
   *
   * Each result carries the decoded real workspace path (not the selected
   * directory) so that --resume can locate the correct JSONL file.
   *
   * Unlike Scan(), this method does NOT skip deleted_ids — the user is
   * explicitly browsing history to recover sessions they may have removed.
   *
   * @param {string} dir_path — absolute directory path to scan under
   * @param {Set<string>} active_ids — session IDs currently in the store (for already_imported flag)
   * @param {string} data_dir — path to ~/.sessionDae (for session-cwd symlink lookup)
   * @returns {Promise<Array<{id, name, workspace, last_active_at, already_imported}>>}
   */
  async ScanDirectory(dir_path, active_ids, data_dir) {
    const results = [];
    const seen_ids = new Set();

    const sanitize = (p) => p.replace(/[^a-zA-Z0-9]/g, "-");
    const dir_prefix = sanitize(resolve(dir_path));

    // Build a map: session-cwd symlink encoded name → symlink target (real workspace).
    // Used both for prefix matching and for decoding workspace paths.
    const symlink_map = new Map(); // encoded_name → real_workspace
    if (data_dir) {
      const cwd_dir = resolve(data_dir, "session-cwd");
      if (existsSync(cwd_dir)) {
        try {
          for (const entry of readdirSync(cwd_dir)) {
            const link_path = resolve(cwd_dir, entry);
            try {
              const target = resolve(readlinkSync(link_path));
              symlink_map.set(sanitize(link_path), target);
            } catch { /* skip */ }
          }
        } catch { /* skip */ }
      }
    }

    for (const claude_dir of this.claude_dirs_) {
      const projects_dir = resolve(claude_dir, "projects");
      if (!existsSync(projects_dir)) continue;

      let all_project_dirs;
      try { all_project_dirs = readdirSync(projects_dir); } catch { continue; }

      for (const proj_name of all_project_dirs) {
        // --- Prefix match: does this project dir encode a path under dir_path? ---
        // Direct match: the project dir encodes the real workspace path.
        const direct_match = proj_name === dir_prefix
          || proj_name.startsWith(dir_prefix + "-");

        // Session-cwd match: the project dir encodes a session-cwd symlink
        // whose target is under dir_path.
        let symlink_workspace = null;
        if (!direct_match) {
          for (const [encoded, target] of symlink_map) {
            if (proj_name === encoded || proj_name.startsWith(encoded + "-")) {
              const resolved_dir = resolve(dir_path);
              if (target === resolved_dir || target.startsWith(resolved_dir + sep)) {
                symlink_workspace = target;
                break;
              }
            }
          }
          if (!symlink_workspace) continue;
        }

        const project_path = resolve(projects_dir, proj_name);
        if (!IsDirectoryNoSymlink_(project_path)) continue;

        // --- Decode workspace path ---
        // Priority: symlink target > filesystem backtracking > selected dir fallback.
        let workspace;
        if (symlink_workspace) {
          workspace = symlink_workspace;
        } else {
          // Special case: sessionDae_workspace-UUID pattern — the workspace root
          // uses underscore but encoding turns it to hyphen, so backtracking
          // can't distinguish.  Use the known workspace root directly.
          const ws_match = proj_name.match(WORKSPACE_UUID_RE);
          if (ws_match) {
            workspace = resolve(this.workspace_root_, ws_match[1]);
          } else {
            // General case: try to reconstruct by backtracking through the filesystem.
            workspace = this.DecodeSanitizedPath_(proj_name) || resolve(dir_path);
          }
        }

        let entries;
        try { entries = readdirSync(project_path); } catch { continue; }

        for (const f of entries) {
          if (!f.endsWith(".jsonl")) continue;
          const session_id = f.replace(/\.jsonl$/, "");
          if (!UUID_RE.test(session_id)) continue;
          if (seen_ids.has(session_id)) continue;
          seen_ids.add(session_id);

          const full_path = resolve(project_path, f);
          const stat = FileStatNoSymlink_(full_path);
          if (!stat || !IsResumableTranscript_(full_path)) continue;
          const mtime_ms = stat.mtimeMs;

          const first_prompt = await this.ExtractFirstPrompt_(full_path);
          const name = first_prompt
            ? first_prompt.substring(0, 50) + (first_prompt.length > 50 ? "..." : "")
            : `session-${session_id.substring(0, 8)}`;

          results.push({
            id: session_id,
            name,
            workspace,
            last_active_at: mtime_ms,
            already_imported: active_ids.has(session_id),
          });
        }
      }
    }

    // pi pass: sessions whose header.cwd is under dir_path. Read-only.
    // pi header.cwd is the exact real path (advantage over sessionDae's
    // sanitized-dir encoding), so no path-sanitizer backtracking is needed.
    if (this.pi_sessions_root_) {
      try {
        const pi_results = await this.ScanDirectoryPi_(resolve(dir_path), active_ids);
        for (const r of pi_results) results.push(r);
      } catch (err) {
        console.error("[history-scanner] ScanDirectory pi pass failed:", err?.message || err);
      }
    }

    results.sort((a, b) => b.last_active_at - a.last_active_at);
    return results;
  }

  /**
   * Reverse the CLI's sanitizePath encoding by backtracking through the
   * filesystem.  Returns the real path or null if reconstruction fails.
   *
   * Algorithm: split the encoded name by '-', then greedily try joining
   * consecutive parts as a single directory segment (to handle names with
   * hyphens/dots/underscores).  At each step, verify the candidate path
   * exists on disk.  Final result is validated by re-encoding.
   */
  DecodeSanitizedPath_(encoded) {
    const sanitize = (p) => p.replace(/[^a-zA-Z0-9]/g, "-");
    const parts = encoded.split("-").filter(Boolean);
    if (parts.length === 0) return null;

    // Cap recursion depth to prevent combinatorial explosion on very long
    // encoded names.  Real paths rarely exceed 15 segments.
    const MAX_DEPTH = 20;

    const backtrack = (idx, current, depth) => {
      if (depth > MAX_DEPTH) return null;
      if (idx >= parts.length) {
        return sanitize(current) === encoded ? current : null;
      }
      let segment = "";
      for (let i = idx; i < parts.length; i++) {
        segment += (i > idx ? "-" : "") + parts[i];
        const candidate = current + "/" + segment;
        try {
          if (existsSync(candidate)) {
            const result = backtrack(i + 1, candidate, depth + 1);
            if (result) return result;
          }
        } catch { /* skip */ }
      }
      return null;
    };

    return backtrack(0, "", 0);
  }

  /**
   * Read through a JSONL file and extract the text of the first user message.
   * Reads line-by-line to avoid loading the entire file into memory.
   * @returns {Promise<string>}
   */
  ExtractFirstPrompt_(jsonl_path) {
    return new Promise((resolve_p) => {
      const stream = createReadStream(jsonl_path, { encoding: "utf-8" });
      const rl = createInterface({ input: stream });
      let found = false;

      rl.on("line", (line) => {
        if (found) return;
        try {
          const obj = JSON.parse(line);
          if (obj.type !== "user") return;

          found = true;
          const msg = obj.message || {};
          let content = msg.content || "";

          if (Array.isArray(content)) {
            for (const c of content) {
              if (c && c.type === "text" && c.text) {
                content = c.text;
                break;
              }
            }
          }

          resolve_p(typeof content === "string" ? content.trim() : "");
          rl.close();
          stream.destroy();
        } catch {
          // malformed line, skip
        }
      });

      rl.on("close", () => {
        if (!found) resolve_p("");
      });

      rl.on("error", () => resolve_p(""));
      stream.on("error", () => resolve_p(""));
    });
  }

  /**
   * Scan ~/.pi/agent/sessions/ for pi CLI session JSONL files.
   * Read-only. Returns session objects with explicit cli_backend_id:"pi".
   * Each --<sanitized-cwd>-- subdir holds <ISO>_<uuidv7>.jsonl files;
   * we read the header line + up to 200 lines for name extraction.
   *
   * @param {Set<string>} existing_ids — session IDs already in the store (for dedup)
   * @returns {Promise<Array<object>>}
   */
  async PiScan_(existing_ids) {
    if (!this.pi_sessions_root_) return [];
    if (!existsSync(this.pi_sessions_root_)) return [];
    const found = [];
    const seen = new Set();
    let cwd_dirs;
    try { cwd_dirs = readdirSync(this.pi_sessions_root_); } catch { return []; }
    for (const cwd_dir of cwd_dirs) {
      const cwd_path = resolve(this.pi_sessions_root_, cwd_dir);
      if (!IsDirectoryNoSymlink_(cwd_path)) continue;
      let files;
      try { files = readdirSync(cwd_path); } catch { continue; }
      for (const f of files) {
        if (!IsPiSessionFile_(f)) continue;
        const full_path = resolve(cwd_path, f);
        const stat = FileStatNoSymlink_(full_path);
        if (!stat) continue;
        const session = await this.ParsePiSessionFile_(full_path, stat.mtimeMs);
        if (!session) continue;
        // Skip sessions whose cwd is under the OS temp directory — these are
        // test/build-script residue (e.g. /var/folders/.../T/pi-...) and must
        // never appear as historical sessions in the web UI.
        if (IsTempDirCwd_(session.workspace)) continue;
        if (existing_ids.has(session.id) || seen.has(session.id)) continue;
        seen.add(session.id);
        found.push(session);
      }
    }
    return found;
  }

  /**
   * Scan pi session dirs for files whose header.cwd is under `target`.
   * Read-only. Returns ScanDirectory-shaped entries with explicit cli_backend_id:"pi".
   *
   * @param {string} target — absolute resolved path to scan under
   * @param {Set<string>} active_ids — session IDs already in the store
   * @returns {Promise<Array<{id,name,workspace,last_active_at,already_imported,cli_backend_id}>>}
   */
  async ScanDirectoryPi_(target, active_ids) {
    if (!this.pi_sessions_root_ || !existsSync(this.pi_sessions_root_)) return [];
    const found = [];
    const seen = new Set();
    let cwd_dirs;
    try { cwd_dirs = readdirSync(this.pi_sessions_root_); } catch { return []; }
    for (const cwd_dir of cwd_dirs) {
      const cwd_path = resolve(this.pi_sessions_root_, cwd_dir);
      if (!IsDirectoryNoSymlink_(cwd_path)) continue;
      let files;
      try { files = readdirSync(cwd_path); } catch { continue; }
      for (const f of files) {
        if (!IsPiSessionFile_(f)) continue;
        const full_path = resolve(cwd_path, f);
        const stat = FileStatNoSymlink_(full_path);
        if (!stat) continue;
        let session;
        try { session = await this.ParsePiSessionFile_(full_path, stat.mtimeMs); }
        catch { continue; }                      // single-file failure: skip, don't abort
        if (!session) continue;
        if (seen.has(session.id)) continue;
        seen.add(session.id);
        // Skip temp-dir sessions (test/build residue). Guards both the
        // session's cwd and the browse target, since ScanDirectoryPi_ is also
        // reachable when the user happens to point at a tmpdir path.
        if (IsTempDirCwd_(session.workspace) || IsTempDirCwd_(target)) continue;
        // Prefix match on the REAL cwd path (pi's advantage vs sessionDae).
        if (session.workspace !== target
            && !session.workspace.startsWith(target + sep)) continue;
        found.push({
          id: session.id,
          name: session.name,
          workspace: session.workspace,
          last_active_at: session.last_active_at,
          already_imported: active_ids.has(session.id),
          cli_backend_id: "pi",
        });
      }
    }
    return found;
  }

  /**
   * Parse a single pi session JSONL file into a session object.
   * Streams the first line (header) + up to 200 subsequent lines for name
   * extraction. Returns null on any parse error or missing/invalid header.
   *
   * @param {string} file_path — absolute path to <ISO>_<uuidv7>.jsonl
   * @param {number} mtime_ms — file mtime in milliseconds (from lstat)
   * @returns {Promise<object|null>}
   */
  ParsePiSessionFile_(file_path, mtime_ms) {
    return new Promise((resolve_p) => {
      const stream = createReadStream(file_path, { encoding: "utf-8" });
      const rl = createInterface({ input: stream });
      let header = null;
      const entries = [];
      let line_count = 0;
      const MAX_LINES = 200;
      rl.on("line", (line) => {
        if (line_count === 0) {
          header = ParsePiSessionHeader_(line);
        } else if (header && entries.length < MAX_LINES) {
          try { entries.push(JSON.parse(line)); } catch { /* skip malformed */ }
        }
        line_count += 1;
        if (line_count > MAX_LINES) {
          rl.close();
          stream.destroy();
        }
      });
      rl.on("close", () => {
        if (!header) { resolve_p(null); return; }
        const ts_ms = Date.parse(header.timestamp);
        const name = ExtractPiName_(entries, header.id);
        resolve_p({
          id: header.id,
          name,
          name_source: "user",
          workspace: header.cwd,
          status: "stopped",
          pid: null,
          created_at: Number.isFinite(ts_ms) ? ts_ms : mtime_ms,
          last_active_at: mtime_ms,
          stopped_at: mtime_ms,
          cost_usd: 0,
          context_tokens: 0,
          context_limit: 200000,
          // IRON RULE: must be explicit — Import() backfill would default
          // null/undefined to "sessionDae" and misroute resume.
          cli_backend_id: "pi",
          features: {
            bypass_permissions: false,
            thinking: "enabled",
            model: "",
            effort: "",
            provider: "",
          },
        });
      });
      rl.on("error", () => resolve_p(null));
      stream.on("error", () => resolve_p(null));
    });
  }
}
