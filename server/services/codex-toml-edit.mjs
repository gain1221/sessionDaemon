// web/server/services/codex-toml-edit.mjs
//
// Byte-preserving line editing for ~/.codex/config.toml.
//
// The codex CLI owns this file and users customize it (extra providers,
// profiles, MCP servers). Projections must therefore be ADDITIVE — seed when
// absent, insert only the missing provider wiring when present, never rewrite
// a user's bytes. Byte fidelity matters in practice: configs carry GBK
// comments and CRLF line endings, so decode/encode goes through latin1
// (1:1 for 0x00-0xFF) exactly like endpoint-converge.mjs does.
//
// The scanner keeps the same posture as RewriteCodexBaseUrls_ and
// codex-model-projection.mjs: line-level, multi-line-string aware,
// array-depth aware — and it refuses to guess when a string never closes.

export const CODEX_PROVIDER_TABLE = "model_providers";

/** @returns {string} 1:1 byte view (latin1) */
export function DecodeBytes_(buffer) {
  return buffer.toString("latin1");
}

/** @returns {Buffer} 1:1 byte view (latin1) */
export function EncodeBytes_(text) {
  return Buffer.from(text, "latin1");
}

/** Split content into lines that each carry their own terminator. */
export function SplitLines_(content) {
  const parts = content.split("\n");
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const is_last = i === parts.length - 1;
    const text = parts[i].endsWith("\r") ? parts[i].slice(0, -1) : parts[i];
    let term = "";
    if (!is_last) term = parts[i].endsWith("\r") ? "\r\n" : "\n";
    out.push({ text, term });
  }
  return out;
}

// A UTF-8 BOM decodes to different strings depending on the decode path:
// "\uFEFF" when the bytes were decoded as UTF-8, "ï»¿" when they went through
// the latin1 byte view used everywhere in this module (0xEF 0xBB 0xBF).
const BOM_TEXTS = ["\uFEFF", "\u00EF\u00BB\u00BF"];

export function StripBom_(content) {
  for (const bom of BOM_TEXTS) {
    if (content.startsWith(bom)) return { bom, body: content.slice(bom.length) };
  }
  return { bom: "", body: content };
}

/**
 * Advance the multi-line-string state machine over one line.
 * `state` is "", '"""' or "'''".
 */
export function AdvanceMultilineState_(text, state) {
  if (state !== "") {
    if (state === "'''") {
      const close = text.indexOf("'''");
      // A literal block that CLOSES on this line: keep scanning the rest, so
      // an inline `y = '''a'''` does not leave the scanner thinking every
      // later line is still string content.
      return close === -1 ? state : AdvanceMultilineState_(text.slice(close + 3), "");
    }
    let i = 0;
    while (i < text.length) {
      if (text[i] === "\\") { i += 2; continue; }
      if (text.startsWith('"""', i)) return AdvanceMultilineState_(text.slice(i + 3), "");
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
      if (text.startsWith('"""', i)) return AdvanceMultilineState_(text.slice(i + 3), '"""');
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
}

/** Net bracket depth change of a line (outside strings and comments). */
export function BracketDelta_(text) {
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
}

function NormalizeTableKey_(header_text) {
  const key = header_text.replace(/^\s*\[\[?\s*/, "").replace(/\s*\]\]?\s*$/, "");
  return key
    .split(/\s*\./)
    .map((seg) => seg.trim().replace(/^["']|["']$/g, ""))
    .join(".");
}

/**
 * Walk a TOML body line by line, invoking `on_table_header(key)` for every
 * REAL table header (never one inside a multi-line string or an array). The
 * scanner is intentionally shallow: values are user data and are only
 * skipped, never interpreted.
 *
 * @returns {{open_string: boolean, first_header_index: number}}
 *   first_header_index = character offset of the first real header, or -1.
 */
export function ScanCodexToml_(body, on_table_header, on_assignment) {
  const lines = SplitLines_(body);
  let ml = "";
  let depth = 0;
  let offset = 0;
  let first_header_index = -1;

  for (const ln of lines) {
    const text = ln.text;
    if (ml !== "") {
      ml = AdvanceMultilineState_(text, ml);
    } else if (depth > 0) {
      depth = Math.max(0, depth + BracketDelta_(text));
    } else if (/^\s*\[/.test(text)) {
      if (first_header_index < 0) first_header_index = offset;
      if (on_table_header) on_table_header(NormalizeTableKey_(text.replace(/#.*$/, "")), offset);
      ml = AdvanceMultilineState_(text, "");
    } else {
      on_assignment?.(text, offset, offset + text.length + ln.term.length);
      ml = AdvanceMultilineState_(text, "");
      depth = Math.max(0, depth + BracketDelta_(text));
    }
    offset += text.length + ln.term.length;
  }
  return { open_string: ml !== "", first_header_index };
}

/** True when a real (non-string, non-array) table header matches. */
export function HasRealTableHeader_(body, predicate) {
  let found = false;
  ScanCodexToml_(body, (key) => {
    if (!found && predicate(key)) found = true;
  });
  return found;
}

/** Character offset of the first real table header, or -1. */
export function FindFirstTableHeaderIndex_(body) {
  return ScanCodexToml_(body, null).first_header_index;
}

/**
 * Read a top-level string key (`key = "value"` above the first table header).
 * Returns null when absent or when the key lives inside a table.
 */
export function TopLevelString_(body, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Both TOML string forms are legal: "basic" and 'literal'. Missing the
  // literal form would make us insert a duplicate key (invalid TOML).
  const re = new RegExp(`^[ \\t]*${escaped}[ \\t]*=[ \\t]*(?:"([^"]*)"|'([^']*)')`);
  const lines = SplitLines_(body);
  let ml = "";
  let depth = 0;
  for (const ln of lines) {
    const text = ln.text;
    if (ml !== "") { ml = AdvanceMultilineState_(text, ml); continue; }
    if (depth > 0) { depth = Math.max(0, depth + BracketDelta_(text)); continue; }
    if (/^\s*\[/.test(text)) return null;
    const m = re.exec(text);
    if (m) return m[1] !== undefined ? m[1] : m[2];
    ml = AdvanceMultilineState_(text, "");
    depth = Math.max(0, depth + BracketDelta_(text));
  }
  return null;
}

/**
 * Parse the relay/logind provider skeleton:
 *
 *   model_provider = "sessionDae"
 *
 *   [model_providers.sessionDae]
 *   name = "sessionDae"
 *   base_url = "https://gateway.sessiondae.invalid/v1"
 *   ...
 *
 * @returns {{id: string, body: string[]} | null} null = not a usable skeleton
 *   (no table = wiring `model_provider` would dangle, so callers must skip).
 */
export function ParseProviderSkeleton_(text) {
  const idm = /(?:^|\n)[ \t]*model_provider[ \t]*=[ \t]*"([A-Za-z0-9_.-]+)"/.exec(text);
  if (!idm) return null;
  const id = idm[1];
  const lines = text.split(/\r?\n/);
  const header = `[model_providers.${id}]`;
  const at = lines.findIndex((l) => l.trim() === header);
  if (at < 0) return null;
  const body = [];
  for (let i = at + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "" || t.startsWith("#")) { if (body.length) break; continue; }
    if (t.startsWith("[")) break;
    if (!/^[A-Za-z0-9_.-]+\s*=/.test(t)) break;
    body.push(t);
  }
  if (body.length === 0) return null;
  return { id, body };
}

/**
 * Ensure the company provider wiring exists in an EXISTING config.toml,
 * additively. Never rewrites user bytes; only inserts missing lines.
 *
 * Decisions (all covered by tests):
 *   - provider table already present        → present (no write)
 *   - any other [model_providers.*] table   → skipped-custom-provider
 *   - model_provider set to another id      → skipped-custom-provider
 *   - otherwise                             → inserted
 *
 * @param {Buffer} existing_bytes
 * @param {Buffer} skeleton_bytes  the relay-projected skeleton (UTF-8)
 * @returns {{ok:true, action:"present"|"inserted"|"skipped-custom-provider",
 *            bytes?:Buffer, warning?:string} | {ok:false, error:string}}
 */
export function EnsureCodexProviderSkeleton_(existing_bytes, skeleton_bytes) {
  try {
    const skeleton = ParseProviderSkeleton_(skeleton_bytes.toString("utf8"));
    if (!skeleton) {
      // Without a table, writing model_provider would point codex at a
      // provider that does not exist — worse than leaving the file alone.
      return { ok: false, error: "provider skeleton lacks model_provider/[model_providers.<id>]" };
    }

    const raw = DecodeBytes_(existing_bytes);
    const { bom, body } = StripBom_(raw);
    const nl = body.includes("\r\n") ? "\r\n" : "\n";

    const scan = ScanCodexToml_(body, null);
    if (scan.open_string) {
      return {
        ok: true,
        action: "present",
        warning: "config.toml has an unterminated multi-line string — left untouched; fix the file by hand",
      };
    }

    let has_own_table = false;
    let has_any_provider_table = false;
    ScanCodexToml_(body, (key) => {
      if (key === `model_providers.${skeleton.id}`) has_own_table = true;
      if (key.startsWith("model_providers.")) has_any_provider_table = true;
    });
    if (has_own_table) return { ok: true, action: "present" };
    if (has_any_provider_table) {
      return {
        ok: true,
        action: "skipped-custom-provider",
        warning: "config.toml already defines model provider tables — left untouched",
      };
    }

    const existing_mp = TopLevelString_(body, "model_provider");
    if (existing_mp !== null && existing_mp !== skeleton.id) {
      return {
        ok: true,
        action: "skipped-custom-provider",
        warning: `config.toml sets model_provider = "${existing_mp}" — left untouched`,
      };
    }

    let next = body;
    if (existing_mp === null) {
      const line = `model_provider = "${skeleton.id}"`;
      const idx = FindFirstTableHeaderIndex_(body);
      if (idx >= 0) {
        next = body.slice(0, idx) + line + nl + body.slice(idx);
      } else {
        if (next !== "" && !next.endsWith(nl)) next = next + nl;
        next = next + line + nl;
      }
    }
    if (next !== "" && !next.endsWith(nl)) next = next + nl;

    const table_lines = [`[model_providers.${skeleton.id}]`, ...skeleton.body];
    next = next + (next === "" ? "" : nl) + table_lines.map((l) => l + nl).join("");

    return { ok: true, action: "inserted", bytes: EncodeBytes_(bom + next) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export const _Internal = {
  NormalizeTableKey_,
  DecodeBytes_,
  EncodeBytes_,
  SplitLines_,
  StripBom_,
  AdvanceMultilineState_,
  BracketDelta_,
  ScanCodexToml_,
  HasRealTableHeader_,
  FindFirstTableHeaderIndex_,
  TopLevelString_,
  ParseProviderSkeleton_,
  EnsureCodexProviderSkeleton_,
};
