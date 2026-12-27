// web/server/services/endpoint-converge.mjs
//
// Converge the AI endpoint in the two client configs — the JS twin of what
// `env_check.sh` / `env_check.ps1` do (autoupdate repo, scripts/env_check.*).
//
// Why this exists: `sessionDae sync` and the one-click endpoint fix used to
// be independent. A machine whose settings.json still pointed at a legacy
// gateway alias would happily sync a model catalog and then talk to the wrong
// endpoint. Operators asked for "run either one, get both" — so sync calls
// this, and env_check calls sync.
//
// Scope is deliberately narrow:
//   - ~/.claude/settings.json   env.ANTHROPIC_BASE_URL
//   - ~/.codex/config.toml      [model_providers.*] base_url
//
// **No secret is ever written here.** Key/token projection belongs to
// `sessionDae login` (relay-config-apply.mjs); touching tokens from a
// model-sync path would silently rotate credentials as a side effect.
//
// Rules (kept byte-identical in intent to the shell/PowerShell twins):
//   - a value whose HOST is a known gateway alias (bifrost / litellm /
//     legacy-gateway.sessiondae.invalid) is rewritten to the canonical gateway;
//   - a value pointing anywhere else (api.openai.com, a self-hosted proxy) is
//     the user's choice and is never touched;
//   - every line other than the converged one survives byte-for-byte;
//   - a backup is taken before the first write; idempotent (no-op = no write);
//   - a file we cannot parse is reported, never rewritten.
//
// Everything returns a report object and NEVER throws — the caller decides
// what a failure means (sync treats it as warn-only).

import { UsesPersonalCodex_ } from "./codex-preference.mjs";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { _Internal as CanonSyncInternal } from "./client-configs-apply.mjs";
import { PatchSettingsJson_, ResolveWriteTarget_ } from "./settings-file.mjs";
import { DEFAULT_ANTHROPIC_BASE_URL } from "./relay-config-apply.mjs";
import {
  SplitLines_,
  StripBom_,
  EnsureCodexProviderSkeleton_,
} from "./codex-toml-edit.mjs";

/** Provider base_url gets the `/v1` suffix; the Claude env var does not. */
export const CODEX_API_BASE = `${DEFAULT_ANTHROPIC_BASE_URL}/v1`;

/** Hosts that are aliases of the company gateway (never the user's own). */
export const GATEWAY_HOSTS = Object.freeze([
  "gateway.sessiondae.invalid",
  "litellm.sessiondae.invalid",
  "legacy-gateway.sessiondae.invalid",
]);

const CLAUDE_SUBDIR = ".claude";
const SETTINGS_FILENAME = "settings.json";
const CODEX_SUBDIR = ".codex";
const CONFIG_FILENAME = "config.toml";
const PROVIDER_TABLE_KEY = "model_providers";

/**
 * Decode a file's bytes 1:1 into a JS string (Latin-1), and encode back.
 *
 * config.toml is user-authored and may carry GBK / Shift-JIS comments. The
 * default utf8 decode replaces every undecodable byte with U+FFFD, and writing
 * that back destroys them — the shell twin is byte-safe and the .ps1 twin has
 * a Latin-1 round-trip for exactly this reason. Latin-1 maps bytes 0x00-0xFF
 * to U+0000-U+00FF, so decode → line-edit → encode round-trips every byte.
 *
 * All parsing here is ASCII-only (keys, quotes, brackets), so the 1:1 mapping
 * cannot confuse the scanner.
 */
const BYTES_CHARSET = "latin1";

export function DecodeBytes_(buffer) {
  return buffer.toString(BYTES_CHARSET);
}

export function EncodeBytes_(text) {
  return Buffer.from(text, BYTES_CHARSET);
}

/**
 * The provider skeleton the relay login projection writes. Seed-only: an
 * existing config.toml is never rewritten from this, because it may carry
 * tables we do not own (extra providers, MCP servers, profiles).
 */
export const CODEX_SKELETON = [
  'model_provider = "sessionDae"',
  "",
  "[model_providers.sessionDae]",
  'name = "sessionDae"',
  `base_url = "${CODEX_API_BASE}"`,
  'wire_api = "responses"',
  "requires_openai_auth = true",
  "",
].join("\n");

/** @returns {string} the lowercase host of an absolute URL, or "" */
export function GatewayHost_(url) {
  if (typeof url !== "string") return "";
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]+)/.exec(url);
  if (!m) return "";
  return m[1].replace(/:\d+$/, "").toLowerCase();
}

/** True when the URL points at one of the company gateway aliases. */
export function IsGatewayUrl_(url) {
  const host = GatewayHost_(url);
  return host !== "" && GATEWAY_HOSTS.includes(host);
}


/**
 * Resolve a config path that may be a symlink (chezmoi / stow / dotfiles).
 *
 * WriteAtomic_ renames over the link, which would silently turn a managed
 * symlink into a regular file — the user's dotfiles repo stops tracking it and
 * their next `chezmoi apply` fights us. Writing THROUGH the link (to its
 * target) is what the shell twin does.
 *
 * Single implementation lives in settings-file.mjs (the JSON write primitive
 * needs the same posture); re-exported here for the TOML legs and existing
 * callers.
 */
export { ResolveWriteTarget_ };

// ---------------------------------------------------------------------------
// ~/.claude/settings.json
// ---------------------------------------------------------------------------

/**
 * @returns {Promise<{ok:true, action:"present"|"created"|"rewritten"|"skipped", value:string,
 *            path:string, backup_path?:string}
 *          |{ok:false, error:string, path:string}>}
 */
export async function ConvergeClaudeEndpoint_(home_dir) {
  const hd = home_dir || homedir();
  const path = join(hd, CLAUDE_SUBDIR, SETTINGS_FILENAME);
  const expected = DEFAULT_ANTHROPIC_BASE_URL;
  try {
    if (!existsSync(path)) {
      // Creating a settings.json out of nothing is a LOGIN-side action (the
      // relay projection seeds a complete file, token included). Doing it here
      // would mean `sessionDae sync` on a not-logged-in machine quietly
      // manufactures a half-configured settings.json with no credential —
      // worse than having none, because the health gates then see a file.
      return { ok: true, action: "skipped", path, reason: "no settings.json — run `sessionDae login` to create one" };
    }
    const raw = readFileSync(path);
    let parsed;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      return { ok: false, error: "settings.json is not valid JSON — NOT touching it", path };
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "settings.json root is not a JSON object — NOT touching it", path };
    }
    const env = parsed.env;
    if (env !== undefined && (typeof env !== "object" || Array.isArray(env))) {
      // env: null 也算坏形状（spec 2026-12-15 §3.1 步骤 2）—— 不重建覆盖。
      return { ok: false, error: "settings.json env is not an object — NOT touching it", path };
    }
    const current = env && typeof env === "object" ? env.ANTHROPIC_BASE_URL : undefined;
    if (typeof current === "string" && current === expected) {
      return { ok: true, action: "present", value: current, path };
    }
    // MISSING · empty · a legacy gateway alias all converge; a custom
    // third-party endpoint is the operator's own choice and stays untouched.
    if (typeof current === "string" && current !== "" && !IsGatewayUrl_(current)) {
      return { ok: true, action: "skipped", value: current, path };
    }
    // 写盘走统一原语（spec 2026-12-15 §3.1）：跨进程锁 + 锁内重读 + 深度相等
    // 零写盘 + 原子写（失败重试，绝不回落非原子直写）+ 符号链接写穿。
    // 整对象重序列化（而非手术式改文本）是有意的：键顺序由展开保留、其它值不动、
    // 缩进归一到 2 空格 —— 手术式文本编辑才是毁 settings 文件的来源。
    /** 锁内重判的结果（预读在锁外，可能已过期）。 */
    let reroll = null;
    const result = await PatchSettingsJson_({
      path,
      backup: { home_dir: hd, subdir: "claude-code" },
      patch: (current_parsed) => {
        // 锁内重判一次：并发写者若刚把端点换成用户自己的第三方网关（或已经等于
        // expected），那不是我们该改的东西 ⇒ 本次不写（P4 永不把用户配置改没）。
        const current_env = current_parsed.env && typeof current_parsed.env === "object"
          ? current_parsed.env : {};
        const current_value = current_env.ANTHROPIC_BASE_URL;
        if (typeof current_value === "string" && current_value === expected) {
          reroll = { action: "present", value: current_value };
          return null;
        }
        if (typeof current_value === "string" && current_value !== "" && !IsGatewayUrl_(current_value)) {
          reroll = { action: "skipped", value: current_value };
          return null;
        }
        const next_env = { ...current_env };
        next_env.ANTHROPIC_BASE_URL = expected;
        return { ...current_parsed, env: next_env };
      },
    });
    if (!result.ok) {
      return { ok: false, error: `${result.error} — settings.json NOT touched`, path };
    }
    if (!result.written) {
      // 锁内重判 ⇒ 用锁内看到的值如实回报，不谎称「已归一」。
      if (reroll) return { ok: true, action: reroll.action, value: reroll.value, path };
      return { ok: true, action: "present", value: expected, path };
    }
    return {
      ok: true,
      action: "rewritten",
      value: expected,
      path,
      ...(result.backup_path ? { backup_path: result.backup_path } : {}),
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), path };
  }
}

// ---------------------------------------------------------------------------
// ~/.codex/config.toml
// ---------------------------------------------------------------------------

/**
 * Rewrite gateway `base_url` lines inside [model_providers.*] tables.
 *
 * Line-level, not a TOML parser (same posture as codex-model-projection.mjs):
 * it tracks table headers, `"""` / `'''` blocks and top-level array depth so a
 * `base_url` inside a string or an array element is never mistaken for a
 * provider URL. Anything it cannot read confidently is passed through.
 *
 * @returns {{lines:Array<{text:string,term:string}>, changes:Array<{from:string,to:string}>}}
 */
export function RewriteCodexBaseUrls_(content) {
  const lines = SplitLines_(content);
  const changes = [];
  let ml = "";            // "" | '"""' | "'''"
  let in_prov = false;
  let depth = 0;

  const BracketDelta_ = (text) => {
    let d = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "#") break;
      if (ch === '"' || ch === "'") {
        const q = ch; i++;
        while (i < text.length) {
          if (q === '"' && text[i] === "\\") { i += 1; }
          else if (text[i] === q) break;
          i++;
        }
        continue;
      }
      if (ch === "[") d++;
      else if (ch === "]") d--;
    }
    return d;
  };

  const AdvanceMl_ = (text, state) => {
    if (state !== "") {
      if (state === "'''") {
        const close = text.indexOf("'''");
        // A literal block that CLOSES on this line: keep scanning the rest, so
        // an inline `y = '''a'''` does not leave the scanner thinking every
        // later line is still string content.
        return close === -1 ? state : AdvanceMl_(text.slice(close + 3), "");
      }
      let i = 0;
      while (i < text.length) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text.startsWith('"""', i)) return AdvanceMl_(text.slice(i + 3), "");
        i++;
      }
      return state;
    }
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "#") return "";
      if (ch === '"') {
        // Opens a block; the remainder of THIS line is block content that may
        // close it again (inline triple-quote) — recurse rather than return.
        if (text.startsWith('"""', i)) return AdvanceMl_(text.slice(i + 3), '"""');
        i++;
        while (i < text.length) {
          if (text[i] === "\\") { i += 2; continue; }
          if (text[i] === '"') { i++; break; }
          i++;
        }
        continue;
      }
      if (ch === "'") {
        if (text.startsWith("'''", i)) return "'''";
        i++;
        while (i < text.length && text[i] !== "'") i++;
        i++;
        continue;
      }
      i++;
    }
    return "";
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const ln = lines[idx];
    const text = ln.text;

    if (ml !== "") { ml = AdvanceMl_(text, ml); continue; }

    if (depth > 0) { depth = Math.max(0, depth + BracketDelta_(text)); continue; }

    if (/^\s*\[/.test(text)) {
      const hdr = text.replace(/#.*$/, "");
      const key = hdr.replace(/^\s*\[\[?\s*/, "").replace(/\s*\]\]?\s*$/, "");
      const seg = key.split(/\s*\./)[0].trim().replace(/^["']|["']$/g, "");
      in_prov = seg === PROVIDER_TABLE_KEY;
      ml = AdvanceMl_(text, "");
      continue;
    }

    if (in_prov && /^\s*base_url\s*=/.test(text)) {
      const indent = /^\s*/.exec(text)[0];
      let rest = text.replace(/^[^=]*=\s*/, "");
      let value = "";
      let tail = "";
      const q = rest[0];
      if (q === '"' || q === "'") {
        const body = rest.slice(1);
        const close = body.indexOf(q);
        if (close >= 0) { value = body.slice(0, close); tail = body.slice(close + 1); }
      } else if (rest !== "") {
        const hash = rest.indexOf("#");
        value = (hash === -1 ? rest : rest.slice(0, hash)).trim();
        tail = hash === -1 ? "" : rest.slice(hash);
      }
      if (value !== "" && value !== CODEX_API_BASE && IsGatewayUrl_(value)) {
        const c = tail.indexOf("#");
        const comment = c >= 0 ? ` ${tail.slice(c)}` : "";
        lines[idx] = { text: `${indent}base_url = "${CODEX_API_BASE}"${comment}`, term: ln.term };
        changes.push({ from: value, to: CODEX_API_BASE });
      }
      ml = AdvanceMl_(text, "");
      continue;
    }

    ml = AdvanceMl_(text, "");
    depth = Math.max(0, depth + BracketDelta_(text));
  }
  return { lines, changes, open_string: ml !== "" };
}

/**
 * @returns {{ok:true, action:"present"|"seeded"|"rewritten"|"skipped", path:string,
 *            changes?:Array<{from:string,to:string}>, provider_inserted?:boolean,
 *            warning?:string, backup_path?:string}
 *          |{ok:false, error:string, path:string}}
 */
export function ConvergeCodexEndpoint_(home_dir) {
  const hd = home_dir || homedir();
  const dir = join(hd, CODEX_SUBDIR);
  const path = join(dir, CONFIG_FILENAME);
  try {
    if (UsesPersonalCodex_(hd)) return { ok: true, action: "skipped", reason: "personal", path };
    // No ~/.codex at all = codex is not installed. Creating the directory
    // would be inventing state the user never asked for.
    if (!existsSync(dir)) {
      return { ok: true, action: "skipped", path };
    }
    // Seed when there is no config at all. An EXISTING file is never
    // overwritten; missing provider wiring is inserted additively below
    // (issue #71: machines with a pre-existing ~/.codex/config.toml never
    // received the seed and silently talked to api.openai.com).
    if (!existsSync(path) || statSync(path).size === 0) {
      const need_backup = existsSync(path);
      const backup_path = need_backup ? CreateBackup_(path, hd, "codex", readFileSync(path)) : "";
      if (need_backup && !backup_path) {
        return { ok: false, error: "cannot create a backup — config.toml NOT touched", path };
      }
      CanonSyncInternal.WriteAtomic_(path, EncodeBytes_(CODEX_SKELETON), 0o644);
      return { ok: true, action: "seeded", path, ...(backup_path ? { backup_path } : {}) };
    }

    const raw = DecodeBytes_(readFileSync(path));
    const { bom, body } = StripBom_(raw);
    const { lines, changes, open_string } = RewriteCodexBaseUrls_(body);
    let next_body = lines.map((l) => l.text + l.term).join("");

    // Provider wiring is ADDITIVE. A config.toml written by the official Codex
    // app (or customized by the user) predates our projection, and the login
    // path is seed-only — without this insert those machines never reach the
    // company gateway. Only missing lines are added; user bytes are kept and a
    // user-chosen provider is left alone (skipped-custom-provider).
    let provider_inserted = false;
    let warning;
    if (open_string) {
      // A config.toml with an unterminated multi-line string is not something
      // we can reason about line-by-line. Leaving it alone is right; saying so
      // is what stops "why didn't it fix my endpoint?" later.
      warning = "config.toml has an unterminated multi-line string — left untouched; fix the file by hand";
    } else {
      const ensured = EnsureCodexProviderSkeleton_(
        EncodeBytes_(next_body),
        Buffer.from(CODEX_SKELETON, "utf8"),
      );
      if (!ensured.ok) {
        return { ok: false, error: `${ensured.error} — config.toml NOT touched`, path };
      }
      if (ensured.action === "inserted") {
        next_body = DecodeBytes_(ensured.bytes);
        provider_inserted = true;
      } else if (ensured.warning) {
        warning = ensured.warning;
      }
    }

    if (changes.length === 0 && !provider_inserted) {
      return { ok: true, action: "present", path, ...(warning ? { warning } : {}) };
    }
    const resolved = ResolveWriteTarget_(path);
    if (!resolved.ok) return { ok: false, error: `${resolved.error} — config.toml NOT touched`, path };
    const backup_path = CreateBackup_(resolved.target, hd, "codex", readFileSync(resolved.target));
    if (!backup_path) {
      return { ok: false, error: "cannot create a backup — config.toml NOT touched", path };
    }
    const next = bom + next_body;
    // Preserve the file's own mode: config.toml can carry provider/MCP env.
    let mode = 0o644;
    try { mode = statSync(resolved.target).mode & 0o777; } catch { /* default */ }
    CanonSyncInternal.WriteAtomic_(resolved.target, EncodeBytes_(next), mode);
    return {
      ok: true,
      action: "rewritten",
      path,
      changes,
      ...(provider_inserted ? { provider_inserted: true } : {}),
      ...(warning ? { warning } : {}),
      ...(backup_path ? { backup_path } : {}),
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), path };
  }
}

// ---------------------------------------------------------------------------
// Combined
// ---------------------------------------------------------------------------

/**
 * Copy `path` into ~/.canon/backups/login-<ts>/<subdir>/<basename>.
 *
 * Routed through _Internal.WriteFile_ (not copyFileSync) for two reasons: it
 * mkdirs the parent — CreateBackupRoot_ only creates the timestamped root, so
 * a raw copyfile into <root>/<subdir>/ throws ENOENT — and it is the same
 * helper every other writer in this codebase backs up through, so the byte
 * handling (mode, atomicity) is identical.
 *
 * Returns "" on failure: a failed backup must not abort the convergence, but
 * callers surface its absence via the missing backup_path field.
 */
function CreateBackup_(path, home_dir, subdir, bytes) {
  try {
    const root = CanonSyncInternal.CreateBackupRoot_(home_dir);
    const dest = join(root, subdir, basename(path));
    CanonSyncInternal.WriteFile_(dest, bytes, 0o600);
    return dest;
  } catch {
    return "";
  }
}

/**
 * Converge both client configs. Report-shaped, NEVER throws.
 *
 * @returns {Promise<{ok:boolean, claude:object, codex:object, warnings:string[], errors:string[]}>}
 */
export async function ConvergeEndpoints_({ home_dir } = {}) {
  const claude = await ConvergeClaudeEndpoint_(home_dir);
  const codex = ConvergeCodexEndpoint_(home_dir);
  const warnings = [];
  const errors = [];
  if (!claude.ok) errors.push(`settings.json: ${claude.error}`);
  if (!codex.ok) errors.push(`config.toml: ${codex.error}`);
  return { ok: errors.length === 0, claude, codex, warnings, errors };
}