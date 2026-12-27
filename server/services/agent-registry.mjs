// web/server/services/agent-registry.mjs
import { readFileSync, existsSync, readdirSync, lstatSync } from "node:fs";
import { resolve, basename } from "node:path";

/**
 * Normalize an atomic field: string only.
 * Arrays/objects are rejected (returned as null), NOT joined.
 * Use for fields like `model`, `description` where multi-line is nonsensical.
 */
export function ToTokenOrNull_(v) {
  if (typeof v === "string") return v.trim() || null;
  if (v == null) return null;
  return null;  // array/object: reject as malformed
}

/**
 * Normalize a multi-line text field.
 * Strings pass through trimmed, arrays are joined with newlines.
 * Use for fields like `custom-instructions` where YAML `|` produces an array.
 */
export function ToTextOrNull_(v) {
  if (typeof v === "string") return v.trim() || null;
  if (Array.isArray(v)) return v.join("\n").trim() || null;
  if (v == null) return null;
  return null;
}

/**
 * Parse YAML-ish frontmatter from a Markdown string.
 * Handles simple key: value pairs and YAML arrays (  - item).
 * Returns { frontmatter: {}, body: "" }.
 */
function ParseFrontmatter(content) {
  const lines = content.split("\n");
  if (lines[0].trim() !== "---") return { frontmatter: {}, body: content };

  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") { end = i; break; }
  }
  if (end === -1) return { frontmatter: {}, body: content };

  const fm = {};
  let current_key = null;
  let current_array = null;

  for (let i = 1; i < end; i++) {
    const line = lines[i];
    // Array item: "  - value"
    const array_match = line.match(/^\s+-\s+(.+)$/);
    if (array_match && current_key && current_array) {
      current_array.push(array_match[1].trim());
      continue;
    }
    // Key: value
    const kv_match = line.match(/^([a-zA-Z_-]+):\s*(.*)$/);
    if (kv_match) {
      // Flush previous array
      if (current_key && current_array) {
        fm[current_key] = current_array;
        current_array = null;
      }
      const key = kv_match[1].trim();
      const val = kv_match[2].trim();
      if (val === "" || val === "|") {
        // Could be start of array or multiline string
        current_key = key;
        current_array = [];
      } else {
        fm[key] = val;
        current_key = key;
        current_array = null;
      }
      continue;
    }
    // Continuation of multiline scalar (custom-instructions: |)
    // Preserve empty lines as paragraph separators.
    if (current_key && current_array) {
      current_array.push(line.trim() ? line.trimStart() : "");
    }
  }
  // Flush final
  if (current_key && current_array) {
    fm[current_key] = current_array;
  }

  const body = lines.slice(end + 1).join("\n").trim();
  return { frontmatter: fm, body };
}

/**
 * Parse a single .md agent file into an AgentDef object.
 * @param {string} file_path — absolute path to .md file
 * @param {string} scope — "user" | "project"
 * @returns {AgentDef | null}
 */
export function ParseAgentFile(file_path, scope) {
  try {
    const content = readFileSync(file_path, "utf-8");
    const { frontmatter: fm, body } = ParseFrontmatter(content);

    // Derive name: only accept non-empty string, else fallback to filename.
    const file_name = basename(file_path, ".md");
    let name = file_name;
    if (typeof fm.name === "string" && fm.name.trim()) {
      name = fm.name.trim();
    }

    const allowed_tools = Array.isArray(fm["allowed-tools"]) ? fm["allowed-tools"] : null;
    const disallowed_tools = Array.isArray(fm["disallowed-tools"]) ? fm["disallowed-tools"] : null;

    return {
      name,
      model: ToTokenOrNull_(fm.model),
      description: ToTokenOrNull_(fm.description),
      allowed_tools,
      disallowed_tools,
      custom_instructions: ToTextOrNull_(fm["custom-instructions"]),
      body: body || null,
      source: file_path,
      scope,
    };
  } catch (err) {
    console.warn(`[agent-registry] Skipped ${file_path}: ${err.message}`);
    return null;
  }
}

/**
 * Scan directories for .md agent files.
 * Later directories override earlier ones (same agent name).
 * @param {Array<{dir: string, scope: string}>} sources — ordered list of { dir, scope }
 * @returns {AgentDef[]}
 */
export function ScanAgents(sources) {
  /** @type {Map<string, AgentDef>} name → agent (last write wins) */
  const agents = new Map();

  for (const { dir, scope } of sources) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch (err) {
      console.warn(`[agent-registry] Skipped dir ${dir}: ${err.message}`);
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".md")) continue;
      const file_path = resolve(dir, entry);
      const agent = ParseAgentFile(file_path, scope);
      if (agent) {
        agents.set(agent.name, agent);
      }
    }
  }

  return Array.from(agents.values());
}

/**
 * User-level agent directories scanned by the cache. Later entries override
 * earlier ones (same agent name) — mirrors RefreshUserAgents' source order.
 * Shared with AgentWatcher so the watch set can never drift from the scan set.
 * @param {AppContext} ctx
 * @returns {string[]}
 */
export function UserAgentDirs(ctx) {
  const homes = [resolve(ctx.config.home_dir)];
  if (ctx.config.effective_home && resolve(ctx.config.effective_home) !== homes[0]) {
    homes.push(resolve(ctx.config.effective_home));
  }
  return homes.map((h) => resolve(h, ".claude", "agents"));
}

/**
 * Cheap fingerprint of the user-level agent files on disk: per directory, the
 * sorted (name, mtimeMs, ctimeMs, inode, size) records of every *.md file. Used to decide
 * whether ctx.agent_cache is stale after an EXTERNAL write (config pull,
 * manual edit, registry install) without rescanning on every request.
 * Never throws — unreadable dirs/files become sentinel tokens.
 * @param {AppContext} ctx
 * @returns {string}
 */
export function ComputeAgentSignature(ctx) {
  if (!ctx.config || !ctx.config.home_dir) return "";
  const parts = [];
  for (const dir of UserAgentDirs(ctx)) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      parts.push(`${dir}|<missing>`);
      continue;
    }
    const files = [];
    for (const name of entries.sort()) {
      if (!name.endsWith(".md")) continue;
      try {
        const st = lstatSync(resolve(dir, name));
        if (!st.isFile()) continue;
        files.push(`${name}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}:${st.size}`);
      } catch {
        files.push(`${name}:<unreadable>`);
      }
    }
    parts.push(`${dir}|${files.join(",")}`);
  }
  return parts.join(";");
}

/**
 * Get merged agent list (user-level cached + optional project-level on-demand).
 * @param {AppContext} ctx
 * @param {string} [workspace] — optional workspace path for project-level scan
 * @returns {AgentDef[]}
 */
export function GetAgentList(ctx, workspace) {
  // Ensure user-level cache is populated, and self-heal when an out-of-process
  // writer (external tool / manual edit) changed the agents dir since
  // the last scan. A cache seeded without a signature (test fixtures) is
  // treated as externally managed — never invalidated.
  if (!ctx.agent_cache) {
    RefreshUserAgents(ctx);
  } else if (ctx.agent_cache_signature != null
    && ComputeAgentSignature(ctx) !== ctx.agent_cache_signature) {
    RefreshUserAgents(ctx);
  }

  const user_agents = ctx.agent_cache || [];

  if (!workspace) {
    return [...user_agents];
  }

  // Project-level agents (scanned on-demand, not cached).
  const project_dir = resolve(workspace, ".claude", "agents");
  const project_agents = ScanAgents([{ dir: project_dir, scope: "project" }]);

  // Merge: project overrides user (by name).
  const merged = new Map();
  for (const a of user_agents) merged.set(a.name, a);
  for (const a of project_agents) merged.set(a.name, a);
  return Array.from(merged.values());
}

/**
 * Get a single agent by name.
 * @param {AppContext} ctx
 * @param {string} name
 * @param {string} [workspace]
 * @returns {AgentDef | null}
 */
export function GetAgent(ctx, name, workspace) {
  const agents = GetAgentList(ctx, workspace);
  return agents.find((a) => a.name === name) || null;
}

/**
 * Read the raw .md source content for an agent by name.
 * Reuses GetAgent (user + project merge) to locate the agent, then reads
 * its source file verbatim. Returns null if the agent isn't found OR its
 * source file is missing on disk (e.g. deleted between scan and request).
 *
 * Used by the GET /api/agent-file endpoint, which powers the sidebar
 * "👁 preview" button — the client shows the file content read-only.
 *
 * @param {AppContext} ctx
 * @param {string} name
 * @param {string} [workspace]
 * @returns {{ name: string, source: string, raw: string } | null}
 */
export function ReadAgentRaw(ctx, name, workspace) {
  const agent = GetAgent(ctx, name, workspace);
  if (!agent || !agent.source) return null;
  // Reject symlinks: readFileSync follows them, so a planted symlink in
  // ~/.claude/agents/ could otherwise read any file the server uid can
  // read. Mirrors IsFileNoSymlink_ in session-utils.mjs. existsSync alone
  // is not enough — it returns true for symlinks pointing anywhere.
  try {
    const st = lstatSync(agent.source);
    if (!st.isFile() || st.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  try {
    const raw = readFileSync(agent.source, "utf-8");
    return { name: agent.name, source: agent.source, raw };
  } catch (err) {
    console.warn(`[agent-registry] ReadAgentRaw failed for ${agent.source}: ${err.message}`);
    return null;
  }
}

/**
 * Refresh user-level agent cache.
 * Scans ~/.claude/agents/ (and SESSIONDAE_HOME/.claude/agents/ if different).
 * @param {AppContext} ctx
 * @returns {number} — count of agents found
 */
export function RefreshUserAgents(ctx) {
  const sources = UserAgentDirs(ctx).map((dir) => ({ dir, scope: "user" }));

  // Signature is captured BEFORE the scan: a write landing mid-scan then makes
  // the stored signature stale (the next GET rescans, self-healing) instead of
  // newer-than-cache, which would hide the change if the watcher also missed it.
  const signature = ComputeAgentSignature(ctx);
  ctx.agent_cache = ScanAgents(sources);
  ctx.agent_cache_signature = signature;
  return ctx.agent_cache.length;
}

/**
 * Projection: AgentDef (9 fields, server-internal) → wire shape (7 fields).
 * Shared by /api/agents HTTP route (routes/api.mjs) + list-agents RPC handler
 * (relay-machine-client.mjs switch case). Avoids projection drift between
 * the two paths (spec §3.3 + bug 修复系统层 铁律).
 *
 * body defaults to "", allowed_tools / disallowed_tools default to null
 * (matches original inline projection in /api/agents route). custom_instructions
 * / source stay server-internal — never on the wire.
 */
export function BuildAgentSummary(a) {
  return {
    name: a.name,
    model: a.model,
    description: a.description,
    scope: a.scope,
    body: a.body ?? "",
    allowed_tools: a.allowed_tools ?? null,
    disallowed_tools: a.disallowed_tools ?? null,
  };
}
