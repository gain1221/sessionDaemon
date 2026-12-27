// web/server/services/codex-model-projection.mjs
//
// Read and write the top-level `model` line of ~/.codex/config.toml — and
// nothing else in that file (model-selection-card spec §5.2). Line-level
// editing, NOT a full TOML parse: every other line survives byte-for-byte.
//
// Ports subagent-models-projection.mjs's posture (read -> decide -> backup ->
// atomic write -> {ok} return, NEVER throws) with one TOML-specific core: a
// top-region scanner that tracks multi-line-string state (`"""` / `'''`) so a
// `[table]` header or `model =` line inside another key's string is never
// mistaken for the real thing. Anything the scanner cannot canonicalize by
// whole-line edits is REFUSED for both write and delete — never a second
// model line, never a dangling continuation (铁律: a broken config.toml
// costs the user their whole codex config).
//
// WriteAtomic_ / WriteFile_ / CreateBackupRoot_ are reached through the
// CanonSyncInternal namespace object at call time (same observable seam as
// subagent-models-projection.mjs).
//
// Known approximation (documented, spec-scoped): the scanner tracks strings,
// not multi-line array continuations — a `[`-leading line inside a spanning
// array counts as a table header, same as the spec's own top-region
// definition. Parsing TOML properly is out of scope by spec.

import { UsesPersonalCodex_ } from "./codex-preference.mjs";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { MODEL_ID_MAX } from "./subagent-models-projection.mjs";
import { _Internal as CanonSyncInternal } from "./client-configs-apply.mjs";

const CODEX_SUBDIR = ".codex";
const CONFIG_FILENAME = "config.toml";

function ConfigPath_(home_dir) {
  return join(home_dir, CODEX_SUBDIR, CONFIG_FILENAME);
}

/**
 * Split content into lines that each carry their own terminator, so a
 * whole-line replace/delete/insert preserves every other byte exactly (CRLF
 * included) and deleting a final line without a trailing newline leaves the
 * preceding newline in place.
 *
 * @returns {Array<{text: string, term: string}>} term is "\n" | "\r\n" | "".
 *          Only the final entry ever carries "": the phantom part after a
 *          trailing newline and a genuinely newline-less final line both get
 *          "", so split + rejoin round-trips the bytes exactly (a phantom
 *          "\n" would double the file's final newline on every write).
 */
function SplitLines_(content) {
  const parts = content.split("\n");
  const lines = [];
  for (let i = 0; i < parts.length; i++) {
    const is_last = i === parts.length - 1;
    const text = parts[i].endsWith("\r") ? parts[i].slice(0, -1) : parts[i];
    const term = is_last ? "" : (parts[i].endsWith("\r") ? "\r\n" : "\n");
    lines.push({ text, term });
  }
  return lines;
}

/**
 * Advance the multi-line-string state machine across one line (text only, no
 * terminator). Single-line strings and comments are skipped with escape
 * awareness, so a `"""` inside "x # y" or inside a # comment does not open a
 * block, and a `[table]`-looking line inside a block is not a header.
 *
 * Closing a `"""` block is escape-aware (basic strings: `\` escapes the next
 * char), so `\"""` — an escaped quote plus two quotes — is not a closer, while
 * `\\"""` — an escaped backslash plus the real delimiter — is. `'''` blocks
 * keep the plain scan: literal strings have no escapes in TOML.
 *
 * @param {string} text
 * @param {null|'"""'|"'''"} state - block state entering this line
 * @returns {null|'"""'|"'''"} state after this line
 */
function AdvanceMultilineState_(text, state) {
  if (state !== null) {
    if (state === "'''") {
      const close = text.indexOf(state);               // literal block: `\` is plain content
      if (close === -1) return state;                  // block spans past this line
      return AdvanceMultilineState_(text.slice(close + 3), null);  // closed; scan remainder as code
    }
    let i = 0;                                         // basic block: skip `\`-escape pairs
    while (i < text.length) {
      if (text[i] === "\\") { i += 2; continue; }
      if (text.startsWith('"""', i)) {
        return AdvanceMultilineState_(text.slice(i + 3), null);  // closed; scan remainder as code
      }
      i++;
    }
    return state;                                      // block spans past this line
  }
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "#") return null;                       // comment runs to EOL
    if (ch === '"') {
      if (text.slice(i, i + 3) === '"""') return '"""';// block opens; rest of line is block content
      i++;                                             // single-line basic string: skip to unescaped close
      while (i < text.length) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === '"') { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === "'") {
      if (text.slice(i, i + 3) === "'''") return "'''";
      i++;                                             // literal string: no escapes in TOML
      while (i < text.length && text[i] !== "'") i++;
      i++;
      continue;
    }
    i++;
  }
  return null;
}

/**
 * Classify the value of a top-region `model =` line.
 *
 * @param {string} text - line text without terminator (matched /^\s*model\s*=/)
 * @returns {{form: "double"|"single"|"bare"|"multiline", value: string}}
 *   double/single: value is the raw text between the quotes ("" when the
 *     quote never closes on this line — not extractable, still replaceable).
 *   bare: text after `=`, trailing `# comment` stripped, trimmed.
 *   multiline: value opens with """ or ''' — value "", never extractable,
 *     never safely editable (refused by WriteCodexModel_).
 */
function ParseModelLine_(text) {
  const m = /^(\s*)model\s*=\s*(.*)$/.exec(text);
  const rest = m ? m[2] : "";
  if (rest.startsWith('"""') || rest.startsWith("'''")) return { form: "multiline", value: "" };
  if (rest.startsWith('"')) {
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === "\\") { i++; continue; }
      if (rest[i] === '"') return { form: "double", value: rest.slice(1, i) };
    }
    return { form: "double", value: "" };              // unterminated — not extractable
  }
  if (rest.startsWith("'")) {
    const close = rest.indexOf("'", 1);
    if (close === -1) return { form: "single", value: "" };
    return { form: "single", value: rest.slice(1, close) };
  }
  const hash = rest.indexOf("#");                      // bare value: # outside strings starts a comment
  return { form: "bare", value: (hash === -1 ? rest : rest.slice(0, hash)).trim() };
}

/**
 * Scan the top-level region: everything before the first real `[table]`
 * header, where "real" means: not inside a `"""`/`'''` block (spec §5.2).
 *
 * @returns {{
 *   model_line: {index:number, text:string, form:string, value:string}|null,
 *   model_line_count: number,      // >1 → duplicate top-level keys → refuse writes
 *   multiline_unclosed: boolean,   // a block opened in the top region never closed → refuse writes
 * }}
 */
function ScanTopRegion_(content) {
  const lines = SplitLines_(content);
  let state = null;
  let model_line = null;
  let model_line_count = 0;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].text;
    if (state !== null) {                              // inside a block: not a header, not a candidate
      state = AdvanceMultilineState_(text, state);
      continue;
    }
    if (/^\s*\[/.test(text)) break;                    // first real table header ends the top region
    if (/^\s*model\s*=/.test(text)) {
      model_line_count++;
      if (model_line === null) {
        const parsed = ParseModelLine_(text);
        model_line = { index: i, text, form: parsed.form, value: parsed.value };
      }
    }
    state = AdvanceMultilineState_(text, null);        // this line may open a block for later lines
  }
  return { model_line, model_line_count, multiline_unclosed: state !== null };
}

/**
 * Current top-level model from ~/.codex/config.toml (spec §5.2 ReadCodexModel_).
 * File absent / no top-level model line / unextractable shape → "".
 * NEVER throws — read errors (EACCES / EISDIR / …) degrade to {ok:false, error}.
 *
 * @returns {{ok:true, model:string, config_path:string}|{ok:false, error:string, config_path:string}}
 */
export function ReadCodexModel_(home_dir) {
  const config_path = ConfigPath_(home_dir);
  try {
    if (!existsSync(config_path)) return { ok: true, model: "", config_path };
    const content = readFileSync(config_path).toString("utf8");
    const scan = ScanTopRegion_(content);
    return { ok: true, model: scan.model_line ? scan.model_line.value : "", config_path };
  } catch (err) {
    return { ok: false, error: `failed to read ${config_path}: ${err?.message || err}`, config_path };
  }
}

// ---------------------------------------------------------------------------
// Write path (spec §5.2 WriteCodexModel_ + §5.1 validation)
// ---------------------------------------------------------------------------

/**
 * Characters that can never appear in a value we write as `model = "<v>"`:
 * quotes/#/backslash break out of the quoted form; control chars (everything
 * below 0x20 except tab, plus DEL) break the line form. Shared by validation
 * and the write-side defense-in-depth guard.
 */
function HasTomlUnsafeChars_(value) {
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (ch === '"' || ch === "'" || ch === "#" || ch === "\\") return true;
    if (code <= 0x08) return true;                    // U+0000-U+0008
    if (code >= 0x0a && code <= 0x1f) return true;    // U+000A-U+001F (tab U+0009 allowed)
    if (code === 0x7f) return true;                   // DEL
  }
  return false;
}

/**
 * POST /api/codex-model body validation (spec §5.1): model must be a string,
 * trimmed, ≤ MODEL_ID_MAX, and free of TOML-breaking characters.
 * @returns {{ok:true, model:string}|{ok:false, error:string}}
 */
export function ValidateCodexModel_(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "body must be an object: { model: string }" };
  }
  if (typeof payload.model !== "string") {
    return { ok: false, error: "model must be a string model id" };
  }
  const model = payload.model.trim();
  if (model.length > MODEL_ID_MAX) {
    return { ok: false, error: `model id exceeds ${MODEL_ID_MAX} characters` };
  }
  if (HasTomlUnsafeChars_(model)) {
    return { ok: false, error: "model id must not contain quotes, #, backslash, or control characters" };
  }
  return { ok: true, model };
}

/**
 * Write (or delete, model === "") the top-level model line of
 * ~/.codex/config.toml (spec §5.2). Whole-line edits only; every other line
 * survives byte-for-byte. NEVER throws.
 *
 * Precondition: model is a string (already trimmed by the caller); the type
 * and unsafe-char guards run again here as defense in depth — a non-string
 * or unsafe value from a direct caller is refused, never stringified into
 * the file.
 *
 * @returns {{ok:true, model:string, config_path:string, backup_path?:string}
 *          |{ok:false, error:string, config_path:string}}
 */
export function WriteCodexModel_(home_dir, model) {
  const config_path = ConfigPath_(home_dir);
  try {
    if (UsesPersonalCodex_(home_dir)) return { ok: false, error: "个人订阅模式下请在 Codex 中选择模型", config_path };
    if (typeof model !== "string") {
      return { ok: false, error: "model must be a string model id", config_path };
    }
    if (model && HasTomlUnsafeChars_(model)) {
      return { ok: false, error: "model id contains characters that cannot be written into TOML safely", config_path };
    }
    let raw = null;
    if (existsSync(config_path)) raw = readFileSync(config_path);

    if (raw === null) {
      // File absent: create with just the model line (WriteAtomic_ mkdirs ~/.codex),
      // or no-op when there is nothing to delete.
      if (!model) return { ok: true, model: "", config_path };
      CanonSyncInternal.WriteAtomic_(config_path, Buffer.from(`model = "${model}"\n`, "utf8"), 0o644);
      return { ok: true, model, config_path };
    }

    const content = raw.toString("utf8");
    const scan = ScanTopRegion_(content);

    // Refuse weird shapes for BOTH write and delete (spec §5.2): a multi-line
    // model value, an unclosed multi-line string at the top-region boundary,
    // or duplicate top-level model keys — none can be canonicalized by
    // whole-line edits without leaving residue (never a second model line,
    // never a dangling continuation).
    if (scan.model_line?.form === "multiline" || scan.multiline_unclosed || scan.model_line_count > 1) {
      return {
        ok: false,
        error: "config.toml top-level model line is not safely editable (multi-line value / unclosed string / duplicate key); edit the file by hand",
        config_path,
      };
    }

    const lines = SplitLines_(content);
    let backup_path;
    const BackupOnce_ = () => {
      const backup_root = CanonSyncInternal.CreateBackupRoot_(home_dir);
      backup_path = join(backup_root, "codex", CONFIG_FILENAME);
      CanonSyncInternal.WriteFile_(backup_path, raw, 0o644);
    };

    if (model === "") {
      if (!scan.model_line) return { ok: true, model: "", config_path };   // nothing to delete
      BackupOnce_();
      lines.splice(scan.model_line.index, 1);                              // whole line incl. its terminator
    } else if (scan.model_line) {
      BackupOnce_();
      lines[scan.model_line.index] = { text: `model = "${model}"`, term: lines[scan.model_line.index].term };
    } else {
      BackupOnce_();
      const term = lines.length > 0 && lines[0].term ? lines[0].term : "\n";
      lines.unshift({ text: `model = "${model}"`, term });                  // insert as the new first line
    }

    CanonSyncInternal.WriteAtomic_(config_path,
      Buffer.from(lines.map((l) => l.text + l.term).join(""), "utf8"), 0o644);
    return { ok: true, model, config_path, ...(backup_path ? { backup_path } : {}) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), config_path };
  }
}

// ---------------------------------------------------------------------------
// Top-level `model_catalog_json` (sessionDae sync spec §5.4)
// ---------------------------------------------------------------------------
//
// codex reads its catalog ONLY from the file this key names; without the key
// it silently falls back to the bundled catalog, making any synced
// model-catalog.json invisible. Same line-level posture as `model` above:
// top-region scan, whole-line edits, weird shapes refused, every other byte
// preserved.

const CATALOG_JSON_KEY = "model_catalog_json";

// A quoted key (`"model_catalog_json" = ...`) is the same TOML key as the bare
// spelling. Missing it would insert a duplicate key, which codex refuses
// outright (`duplicate key`) — fatal to the whole config.
const CATALOG_JSON_KEY_RE = /^\s*(?:"model_catalog_json"|'model_catalog_json'|model_catalog_json)\s*=/;
// A table header is `[name]` / `[[name]]` where name is a dotted key whose
// segments may each be bare (`a_b-c`), basic-quoted (`"my work"`) or
// literal-quoted ('x'). (A bracket token alone is ambiguous — `["a"]` is both a
// valid header and a valid array element — so table-vs-array is decided by the
// array-depth tracker in the scanner, not by this regex.)
const TABLE_HEADER_SEGMENT = String.raw`(?:"[^"]*"|'[^']*'|[A-Za-z_][\w-]*)`;
const TABLE_HEADER_RE = new RegExp(
  String.raw`^\s*\[\[?\s*${TABLE_HEADER_SEGMENT}(?:\s*\.\s*${TABLE_HEADER_SEGMENT})*\s*\]\]?\s*(?:#.*)?$`,
);

/**
 * Count the `[` / `]` bracket pairs OUTSIDE strings and comments on one line,
 * for the top-level array-depth tracker. A line whose brackets net to zero and
 * which opens no new array leaves depth unchanged.
 * @returns {number} net depth change (may be negative)
 */
function BracketDelta_(text) {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "#") break;                              // comment runs to EOL
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < text.length) {
        if (quote === '"' && text[i] === "\\") { i += 2; continue; }
        if (text[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    i++;
  }
  return depth;
}

/** Strip a leading UTF-8 BOM (the BOM is re-attached at write time). */
function SplitBom_(content) {
  return content.startsWith("\uFEFF") ? { bom: true, body: content.slice(1) } : { bom: false, body: content };
}

/** Value of a top-region `model_catalog_json =` line, or null. */
function ParseCatalogJsonLine_(text) {
  const m = /^\s*(?:"model_catalog_json"|'model_catalog_json'|model_catalog_json)\s*=\s*(.*)$/.exec(text);
  const rest = m ? m[1] : "";
  if (rest.startsWith('"""') || rest.startsWith("'''")) return { form: "multiline", value: "" };
  if (rest.startsWith('"')) {
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === "\\") { i++; continue; }
      if (rest[i] === '"') return { form: "double", value: rest.slice(1, i) };
    }
    return { form: "double", value: "" };
  }
  if (rest.startsWith("'")) {
    const close = rest.indexOf("'", 1);
    if (close === -1) return { form: "single", value: "" };
    return { form: "single", value: rest.slice(1, close) };
  }
  const hash = rest.indexOf("#");
  return { form: "bare", value: (hash === -1 ? rest : rest.slice(0, hash)).trim() };
}

/** Scan the top region for `model_catalog_json` occurrences. */
function ScanCatalogJsonRegion_(content) {
  const { body } = SplitBom_(content);
  const lines = SplitLines_(body);
  let state = null;
  let found = null;
  let count = 0;
  // Array-depth tracker (spec's documented approximation, now explicit): while
  // inside a top-level array a `[...]`-leading line is an ARRAY ELEMENT, not a
  // table header. We must exit the array before the top region can end —
  // otherwise a value like `matrix = [\n ["a"]\n]` hides every later key and
  // the insert creates a duplicate (fatal: codex refuses the whole config).
  let array_depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].text;
    if (state !== null) {
      state = AdvanceMultilineState_(text, state);
      continue;
    }
    if (array_depth > 0) {
      array_depth = Math.max(0, array_depth + BracketDelta_(text));
      state = AdvanceMultilineState_(text, null);
      continue;
    }
    if (TABLE_HEADER_RE.test(text)) break;            // real table header ends the top region
    if (CATALOG_JSON_KEY_RE.test(text)) {
      count++;
      if (found === null) {
        const parsed = ParseCatalogJsonLine_(text);
        found = { index: i, text, form: parsed.form, value: parsed.value };
      }
    }
    const delta = BracketDelta_(text);
    if (delta > 0) array_depth = delta;               // a value opened an array that spans lines
    state = AdvanceMultilineState_(text, null);
  }
  return { line: found, count, multiline_unclosed: state !== null };
}

/**
 * Read the top-level `model_catalog_json` value.
 * @returns {{ok: true, value: string|null, count: number, config_path: string}
 *          |{ok: false, error: string, config_path: string}}
 */
export function ReadCodexCatalogJsonLine_(home_dir) {
  const config_path = ConfigPath_(home_dir);
  try {
    if (!existsSync(config_path)) return { ok: true, value: null, count: 0, config_path };
    const content = readFileSync(config_path).toString("utf8");
    const scan = ScanCatalogJsonRegion_(content);
    return { ok: true, value: scan.line ? scan.line.value : null, count: scan.count, config_path };
  } catch (err) {
    return { ok: false, error: `failed to read ${config_path}: ${err?.message || err}`, config_path };
  }
}

/**
 * Resolve a configured value to an absolute path relative to ~/.codex
 * (codex resolves the key relative to CODEX_HOME, which is ~/.codex here).
 */
function CatalogValuePath_(home_dir, value) {
  if (isAbsolute(value)) return value;
  return join(home_dir, CODEX_SUBDIR, value);
}

/**
 * Ensure the top-level `model_catalog_json` line names our catalog.
 *
 * actions:
 *   - "present": already correct (same relative path or same absolute file)
 *   - "foreign": names a different file — left untouched on purpose
 *   - "inserted": the line was added (backup written when a file existed)
 *
 * @returns {{ok: true, action: "present"|"foreign"|"inserted", value: string|null,
 *            config_path: string, backup_path?: string, warning?: string}
 *          |{ok: false, error: string, config_path: string}}
 */
export function EnsureCodexCatalogJsonLine_(home_dir, value) {
  const config_path = ConfigPath_(home_dir);
  try {
    if (UsesPersonalCodex_(home_dir)) return { ok: true, action: "skipped", value: null };
    if (typeof value !== "string" || value.trim() === "") {
      return { ok: false, error: "model_catalog_json value must be a non-empty string", config_path };
    }
    const trimmed = value.trim();
    if (HasTomlUnsafeChars_(trimmed)) {
      return { ok: false, error: "model_catalog_json value contains characters that cannot be written into TOML safely", config_path };
    }

    let raw = null;
    if (existsSync(config_path)) raw = readFileSync(config_path);

    if (raw === null) {
      // No config at all: create it with just this line. codex needs a
      // provider block to be usable, but writing one here would guess at
      // wiring the sync does not own — the missing-config case is reported.
      CanonSyncInternal.WriteAtomic_(config_path, Buffer.from(`${CATALOG_JSON_KEY} = "${trimmed}"\n`, "utf8"), 0o644);
      return { ok: true, action: "inserted", value: trimmed, config_path, backup_path: null };
    }

    const content = raw.toString("utf8");
    const scan = ScanCatalogJsonRegion_(content);

    if (scan.multiline_unclosed || scan.count > 1 || scan.line?.form === "multiline") {
      return {
        ok: false,
        error: "config.toml top-level model_catalog_json is not safely editable (multi-line value / unclosed string / duplicate key); edit the file by hand",
        config_path,
      };
    }

    if (scan.line) {
      const current = scan.line.value;
      const same_file = current !== "" && (
        current === trimmed
        || (isAbsolute(current) && isAbsolute(trimmed) && current === trimmed)
        || resolve(CatalogValuePath_(home_dir, current)) === resolve(CatalogValuePath_(home_dir, trimmed))
      );
      if (same_file) {
        return { ok: true, action: "present", value: current, config_path };
      }
      return {
        ok: true,
        action: "foreign",
        value: current,
        config_path,
        warning: `config.toml model_catalog_json points at ${current || "(empty)"} — left untouched; codex will not read ${trimmed}`,
      };
    }

    // Insert before the top-level `model =` line when present, else as the
    // first line. Both keep the key inside the top region.
    //
    // The file's own mode is preserved (config.toml can carry provider/MCP env
    // and is 0600 on hosts that care) — never loosen it to 0644 on a one-line
    // insert. A BOM, if present, is carried over as the first byte rather than
    // being pushed to line 2 (which would make the file unparseable).
    const { bom, body } = SplitBom_(content);
    const lines = SplitLines_(body);
    const model_scan = ScanTopRegion_(body);
    const insert_at = model_scan.model_line ? model_scan.model_line.index : 0;
    const term = lines.length > 0 && lines[0].term ? lines[0].term : "\n";
    let source_mode = 0o644;
    try { source_mode = statSync(config_path).mode & 0o777; } catch { /* default */ }

    const backup_root = CanonSyncInternal.CreateBackupRoot_(home_dir);
    const backup_path = join(backup_root, "codex", CONFIG_FILENAME);
    CanonSyncInternal.WriteFile_(backup_path, raw, source_mode);

    lines.splice(insert_at, 0, { text: `${CATALOG_JSON_KEY} = "${trimmed}"`, term });
    // A trailing-newline-less file that gains a line before the last keeps its
    // shape; the inserted line always carries the file's own terminator.
    const next_body = lines.map((l) => l.text + l.term).join("");
    CanonSyncInternal.WriteAtomic_(config_path,
      Buffer.from((bom ? "\uFEFF" : "") + next_body, "utf8"), source_mode);
    return { ok: true, action: "inserted", value: trimmed, config_path, backup_path };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), config_path };
  }
}

// Test-only escape hatch (mirrors canon-sync-apply.mjs _Internal pattern).
export const _Internal = {
  ConfigPath_,
  SplitLines_,
  AdvanceMultilineState_,
  ParseModelLine_,
  ScanTopRegion_,
  HasTomlUnsafeChars_,
  ParseCatalogJsonLine_,
  ScanCatalogJsonRegion_,
};
