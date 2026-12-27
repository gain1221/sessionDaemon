// web/server/services/client-configs-apply.mjs
//
// Apply relay-supplied client configs to each client's config root.
//
// Port of canon-cli's internal/clientconfig/apply.go + merge.go — routes
// claude-code + codex items per client (pi/skill are out of scope — see plan
// wiggly-frolicking-naur.md).
//
// For each item canon hands back:
//   1. Route by item.client via a whitelist (codex → ~/.codex/, claude-code
//      and unknown clients → ~/.claude/) and resolve
//      target = <client root>/<target_path>, rejecting path traversal.
//   2. If the file exists and is mergeable (format=json, not auth.json),
//      deep-merge server keys on top of user keys so user-added entries
//      (custom MCP servers, extra permissions) survive.
//   3. Skip if the on-disk file is already semantically equal (avoids
//      rewriting just because json.Marshal canonicalised key order).
//   4. Otherwise back the existing file up to
//      ~/.canon/backups/login-<ts>/<client>/<target_path> and write
//      the new bytes atomically (temp + fsync + rename).
//
// settings.json and auth.json get 0600; everything else gets 0644.

import { UsesPersonalCodex_ } from "./codex-preference.mjs";
import {
  existsSync,
  readFileSync,
  writeSync,
  openSync,
  closeSync,
  unlinkSync,
  renameSync,
  mkdirSync,
  fsyncSync,
  chmodSync,
} from "node:fs";
import { dirname, join, resolve, basename, isAbsolute, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { EnsureCodexProviderSkeleton_ } from "./codex-toml-edit.mjs";
import { PatchSettingsJson_ } from "./settings-file.mjs";
// 只在函数体内调用（模块顶层不读）⇒ 与 relay-config-apply 的循环 import 安全。
import { IsUserOwnedEndpoint_ } from "./relay-config-apply.mjs";

const CLAUDE_HOME_SUBDIR = ".claude";
const CODEX_HOME_SUBDIR = ".codex";
const BACKUPS_SUBDIR = "backups";
const CANON_SUBDIR = ".canon";

// Files whose body contains a LiteLLM key — they get 0600.
const KEY_FILES = new Set(["settings.json", "auth.json"]);
// Files we always overwrite verbatim instead of merging. auth.json holds
// only the LiteLLM key — merging would risk leaving an old key behind.
const FULL_REPLACE_FILES = new Set(["auth.json"]);

/**
 * 允许 server 投影**覆盖用户已有值**的键（点路径）。登录 = 凭证权威：这三键
 * 是 relay 登录要保证一致的东西（端点 + 凭证）。
 *
 * 其余一切键（含 `model` / `permissions.*` / `subagentModels` /
 * `modelDefaultEffort` / 其它 env 键）：server 值**只在用户侧缺失时填入**，
 * 绝不覆盖（spec 2026-12-15 §3.2 / P4 永不把用户配置改没）。
 */
export const SERVER_OVERRIDE_KEYS = new Set([
  "env.ANTHROPIC_BASE_URL",
  "env.ANTHROPIC_AUTH_TOKEN",
  "env.ANTHROPIC_API_KEY",
]);

/** 端点键：投影只在用户侧缺失 / 空 / 本司网关时才允许覆盖（spec §2.6）。 */
const BASE_URL_KEY_PATH = "env.ANTHROPIC_BASE_URL";

/**
 * @typedef {Object} ApplyReport
 * @property {string[]} written     - absolute paths written
 * @property {string[]} unchanged   - absolute paths left alone (semantic equal)
 * @property {string[]} backed_up   - absolute backup paths created
 * @property {{target: string, error: string}[]} errors
 */

/**
 * Apply mode (R2, semantics identical to CLI-side configApply.ts).
 * - 'first_login' (default, legacy): deep-merge with server keys on top,
 *   merge-failure falls back to overwrite. The only path allowed to overwrite
 *   a parseable local file wholesale.
 * - 'idempotent_gap_fill': only fill server projection keys that are missing
 *   or empty-string in the local copy. Never falls back to overwrite — a
 *   server-side parse failure skips the item with a warning.
 * @typedef {'first_login' | 'idempotent_gap_fill'} ApplyMode
 */

/**
 * Apply canon-supplied client configs to each client's config root
 * (codex → ~/.codex/, claude-code and unknown clients → ~/.claude/).
 *
 * @param {{items: Array<{client: string, target_path: string, format: string, content: string}>, home_dir: string, mode?: ApplyMode}} opts
 * @returns {Promise<ApplyReport>} summary of what happened. Never throws —
 *          per-item errors land in `errors` so one bad item doesn't abort
 *          the whole apply.
 */
export async function ApplyClientConfigs({ items, home_dir, mode = 'first_login' }) {
  if (!home_dir) throw new Error("ApplyClientConfigs: home_dir required");
  if (!Array.isArray(items)) throw new Error("ApplyClientConfigs: items must be an array");

  /** @type {ApplyReport} */
  const report = { written: [], unchanged: [], backed_up: [], errors: [] };
  let backup_root = ""; // lazily created on first backup

  for (const item of items) {
    try {
      if (item.client === "codex" && UsesPersonalCodex_(home_dir)) continue;
      const { root: client_root, backup_subdir } = ClientRoot_(home_dir, item.client);
      const target = ResolveTarget_(client_root, item.target_path);
      const server_bytes = Buffer.from(item.content, "utf8");

      let existing = null;
      try {
        existing = readFileSync(target);
      } catch (err) {
        if (err.code !== "ENOENT") throw err; // missing is fine, other errors bubble
      }

      // Codex config.toml is user-owned TOML — it never goes through the JSON
      // merge path. Absent file → seed the skeleton. Existing file → insert
      // ONLY missing provider wiring (additive, byte-preserving, issue #71:
      // a pre-existing config.toml, e.g. from the official Codex app, would
      // otherwise keep talking to api.openai.com forever). A user-chosen
      // provider is left alone.
      let additive_bytes = null;
      if (IsSeedOnly_(item) && existing !== null) {
        const ensured = EnsureCodexProviderSkeleton_(existing, server_bytes);
        if (!ensured.ok) {
          report.errors.push({ target: item.target_path, error: ensured.error });
          continue;
        }
        if (ensured.action !== "inserted") {
          if (ensured.warning) {
            console.warn(`[client-configs-apply] ${target}: ${ensured.warning}`);
          }
          report.unchanged.push(target);
          continue;
        }
        additive_bytes = ensured.bytes;
      }

      let new_bytes = additive_bytes || server_bytes;
      if (additive_bytes !== null || IsSeedOnly_(item)) {
        // Handled above (additive insert or first-time seed): no JSON merge.
      } else if (ShouldMerge_(item)) {
        // JSON merge 路径（两种模式）一律走统一写盘原语：跨进程锁 + 锁内重读 +
        // 定点补丁 + 无变化零写盘 + 原子写（失败重试，绝不回落非原子直写）。
        // merge 失败（server / 本地坏 JSON、坏形状）⇒ **跳过 + 告警，绝不整文件
        // 覆盖**（spec 2026-12-15 §3.2 / A8；旧实现回落 overwrite 会把用户文件
        // 整份换成 server 投影）。
        const outcome = await ApplyJsonItem_({
          item, target, server_bytes, existing, mode, home_dir, backup_subdir,
        });
        if (outcome.kind === "error") {
          report.errors.push({ target: item.target_path, error: outcome.error });
          continue;
        }
        if (outcome.kind === "unchanged") {
          report.unchanged.push(target);
          continue;
        }
        if (outcome.backup_path) report.backed_up.push(outcome.backup_path);
        report.written.push(target);
        continue;
      }

      if (new_bytes === null) continue;

      // Skip if bytes are already identical.
      if (existing !== null && Buffer.compare(existing, new_bytes) === 0) {
        report.unchanged.push(target);
        continue;
      }
      // Even when bytes differ, a deep-merge/gap-fill round-trip may have
      // only reformatted. If the parsed structures are identical, leave it alone.
      if (existing !== null && ShouldMerge_(item) && SemanticallyEqualJSON_(existing, new_bytes)) {
        report.unchanged.push(target);
        continue;
      }

      // Back up the existing file before overwriting.
      if (existing !== null) {
        if (!backup_root) {
          backup_root = CreateBackupRoot_(home_dir);
        }
        const backup_path = join(backup_root, backup_subdir, item.target_path);
        WriteFile_(backup_path, existing, 0o600);
        report.backed_up.push(backup_path);
      }

      // Write the new content. Routed through _Internal so tests can spy on
      // (and count) atomic writes without touching the real filesystem.
      const file_mode = KEY_FILES.has(basename(item.target_path)) ? 0o600 : 0o644;
      _Internal.WriteAtomic_(target, new_bytes, file_mode);
      report.written.push(target);
    } catch (err) {
      report.errors.push({
        target: item.target_path,
        error: err?.message || String(err),
      });
    }
  }

  return report;
}

// ---------------------------------------------------------------------------
// Path resolution + safety
// ---------------------------------------------------------------------------

/**
 * Per-item client routing (model-selection-card spec §5.2): canon hands back
 * items for multiple clients; codex items must land in ~/.codex/ or the codex
 * CLI will never read them. The map is a WHITELIST — item.client is external
 * input exactly like target_path, so its raw string never reaches a path.
 */
function ClientRoot_(home_dir, client) {
  if (client === "codex") {
    return { root: join(home_dir, CODEX_HOME_SUBDIR), backup_subdir: "codex" };
  }
  // claude-code and any unknown client stay on the legacy root (现状不变).
  return { root: join(home_dir, CLAUDE_HOME_SUBDIR), backup_subdir: "claude-code" };
}

/**
 * Resolve target_path under the client's config root, rejecting absolute
 * paths and traversal that escapes it. Mirrors canon-cli's
 * internal/writer/file.go resolveTarget.
 */
function ResolveTarget_(client_root, target_path) {
  if (typeof target_path !== "string" || target_path.length === 0) {
    throw new Error(`canon sync: invalid target_path (empty)`);
  }
  // isAbsolute is cross-platform: rejects "/etc/passwd" (POSIX) and
  // "C:\Users\..." (Windows). The old startsWith("/") check missed Windows
  // absolute paths (which start with "C:\" not "/").
  if (isAbsolute(target_path)) {
    throw new Error(`canon sync: refusing absolute target_path "${target_path}"`);
  }
  const cleaned = resolve(client_root, target_path);
  // After resolve, the path must still be inside client_root. Use relative()
  // to check — string startsWith fails on Windows where the separator is "\"
  // but we'd have to hardcode "/" (POSIX). relative() is cross-platform:
  // if the result is "..", starts with ".." + sep, or is absolute, the
  // target escaped client_root.
  const rel = relative(client_root, cleaned);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    throw new Error(`canon sync: refusing target_path "${target_path}" escapes client root ${client_root}`);
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// Merge logic (port of canon-cli internal/clientconfig/merge.go)
// ---------------------------------------------------------------------------

function ShouldMerge_(item) {
  if (FULL_REPLACE_FILES.has(basename(item.target_path))) return false;
  return item.format === "json" || item.format === "toml";
}

function ParseJsonObject_(bytes) {
  try {
    const parsed = JSON.parse(bytes.toString("utf8"));
    return IsPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 一个 JSON item 的合并 + 写盘（两种模式共用）。
 *
 * merge 失败（server 侧不是 JSON 对象 / 本地文件不可解析）⇒ `{kind:"error"}`
 * + `console.warn`，**用户文件字节不变** —— 绝不回落整文件覆盖（A8）。
 *
 * 写盘走 `PatchSettingsJson_`（锁 + 锁内重读 + 深度相等零写盘 + 原子写重试）。
 *
 * @returns {Promise<{kind:"written", backup_path?:string} | {kind:"unchanged"} | {kind:"error", error:string}>}
 */
async function ApplyJsonItem_({ item, target, server_bytes, existing, mode, home_dir, backup_subdir }) {
  const server_parsed = ParseJsonObject_(server_bytes);
  if (!server_parsed) {
    console.warn(`[client-configs-apply] ${target}: server content is not a JSON object — skipped, user file untouched`);
    return { kind: "error", error: "merge failed, skipped (server content is not a JSON object)" };
  }
  if (existing !== null && !IsParseableJSON_(existing)) {
    // 本地文件读不懂 ⇒ 拒绝写（spec §3.1 步骤 2）。旧实现这里回落成整文件
    // 覆盖（first_login）或"从投影修复"（idempotent），两者都会把用户文件
    // 整份换成 server 投影 —— 一份撕裂但可救的文件就这样没了。
    console.warn(`[client-configs-apply] ${target}: local file is not valid JSON — skipped, user file untouched`);
    return { kind: "error", error: "merge failed, skipped (local file is not valid JSON)" };
  }

  const patch = mode === "idempotent_gap_fill"
    ? (parsed) => GapFillMap_(server_parsed, parsed)
    : (parsed) => MergeMap_(server_parsed, parsed);

  const result = await PatchSettingsJson_({
    path: target,
    patch,
    backup: { home_dir, subdir: backup_subdir },
    default_mode: KEY_FILES.has(basename(item.target_path)) ? 0o600 : 0o644,
  });
  if (!result.ok) {
    console.warn(`[client-configs-apply] ${target}: ${result.error}`);
    return { kind: "error", error: result.error };
  }
  if (!result.written) return { kind: "unchanged" };
  return { kind: "written", ...(result.backup_path ? { backup_path: result.backup_path } : {}) };
}

/**
 * Codex `config.toml`: SEED + ADDITIVE, never wholesale (2026-11-18 / #71).
 *
 * It is TOML, so the JSON gap-fill path cannot parse it — and the fallback for
 * "existing file that doesn't parse" is a wholesale overwrite. That would
 * destroy every table a user added (extra providers, profiles, MCP servers):
 * a projection must never cost a user their config.
 *
 * Absent file → write the relay skeleton. Existing file → insert only the
 * missing provider wiring via EnsureCodexProviderSkeleton_ (byte-preserving,
 * respects a user-chosen provider). Seed-only alone left machines with a
 * pre-existing config.toml (official Codex app installs) permanently wired to
 * api.openai.com — that is issue #71.
 */
function IsSeedOnly_(item) {
  return item.client === "codex" && basename(item.target_path) === "config.toml";
}

/**
 * Recursive merge: user keys are preserved; a server key is applied **only
 * when the user side lacks it**, EXCEPT the credential / endpoint keys in
 * `SERVER_OVERRIDE_KEYS`（点路径），where the login projection is authoritative
 * and overwrites. Where both sides have a plain object at the same key,
 * recurse. A user value (including an array) at a non-whitelisted path is
 * never replaced.
 *
 * spec 2026-12-15 §3.2 / P4：server 投影不得把用户已有的正确值改没。
 */
function MergeMap_(server, user, path = []) {
  const out = {};
  for (const k of Object.keys(user)) out[k] = user[k];
  for (const k of Object.keys(server)) {
    const key_path = path.length > 0 ? `${path.join(".")}.${k}` : k;
    const sv = server[k];
    if (k in out) {
      const uv = out[k];
      if (IsPlainObject(sv) && IsPlainObject(uv)) {
        out[k] = MergeMap_(sv, uv, [...path, k]);
        continue;
      }
      if (SERVER_OVERRIDE_KEYS.has(key_path)) {
        // 端点：仅在用户侧缺失 / 空 / 本司网关时投影覆盖；用户自有端点尊重
        // 用户选择（spec 2026-12-15 §2.6）—— 与 endpoint-converge 同策略。
        // 凭证两键（ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY）仍权威覆盖。
        if (key_path === BASE_URL_KEY_PATH && IsUserOwnedEndpoint_(uv)) continue;
        out[k] = sv; // 凭证 / 端点：登录 = 权威
      }
      continue;      // 其余：用户值保留（缺失才填，见下面）
    }
    out[k] = sv;
  }
  return out;
}

function IsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Recursive gap-fill: user is the base. For each server key, if the user is
 * missing the key or has an empty-string value, fill from server. When both
 * sides have a plain object at the same key, recurse. All other user values
 * (including user-modified non-empty values) are preserved.
 */
function GapFillMap_(server, user) {
  const out = { ...user };
  for (const k of Object.keys(server)) {
    const sv = server[k];
    if (!(k in out) || out[k] === "") {
      // missing key or empty-string value -> fill from server
      out[k] = sv;
      continue;
    }
    const uv = out[k];
    if (IsPlainObject(sv) && IsPlainObject(uv)) {
      out[k] = GapFillMap_(sv, uv);
    }
    // else: user has a non-empty legal value -> preserve (keep uv)
  }
  return out;
}

function IsParseableJSON_(bytes) {
  try {
    JSON.parse(bytes.toString("utf8"));
    return true;
  } catch {
    return false;
  }
}

function SemanticallyEqualJSON_(a_bytes, b_bytes) {
  try {
    const a = JSON.parse(a_bytes.toString("utf8"));
    const b = JSON.parse(b_bytes.toString("utf8"));
    return isDeepStrictEqual(a, b);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// File I/O
// ---------------------------------------------------------------------------

function CreateBackupRoot_(home_dir) {
  const root = join(home_dir, CANON_SUBDIR, BACKUPS_SUBDIR, `login-${Date.now()}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
}

function WriteFile_(path, bytes, mode) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
  const fd = openSync(path, "w", mode);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const n = writeSync(fd, bytes, offset, bytes.length - offset);
      if (n <= 0) throw new Error(`failed to write ${path}`);
      offset += n;
    }
    try { chmodSync(path, mode); } catch { /* best effort */ }
    fsyncSync(fd);
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
}

/**
 * Atomic write: temp file in same dir + fsync + rename. Port of
 * an AtomicWriteJson helper with a configurable mode
 * (0600 for settings.json/auth.json, 0644 for others).
 */
function WriteAtomic_(target, bytes, mode) {
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "w", mode);
    let offset = 0;
    while (offset < bytes.length) {
      const n = writeSync(fd, bytes, offset, bytes.length - offset);
      if (n <= 0) throw new Error(`failed to write sync tmp file for ${target}`);
      offset += n;
    }
    try { chmodSync(tmp, mode); } catch { /* best effort */ }
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  try { closeSync(fd); } catch { /* ignore */ }

  let renamed = false;
  try {
    renameSync(tmp, target);
    renamed = true;
    try { chmodSync(target, mode); } catch { /* best effort */ }
  } catch (err) {
    if (!renamed) { try { unlinkSync(tmp); } catch { /* ignore */ } }
    throw err;
  }
}

// Test-only escape hatch.
export const _Internal = {
  ResolveTarget_,
  ShouldMerge_,
  MergeMap_,
  GapFillMap_,
  IsParseableJSON_,
  IsPlainObject,
  SemanticallyEqualJSON_,
  WriteAtomic_,
  WriteFile_,
  CreateBackupRoot_,
};
