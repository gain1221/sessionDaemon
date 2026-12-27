// web/server/services/submit-frame.mjs
//
// Server half of the atomic submit frame (spec
// docs/superpowers/specs/2026-12-11-input-delivery-guarantee-design.md §4.1,
// revised by 2026-12-13-atomic-submit-frame-v2-conpty-design.md).
//
// The frame is the byte-level contract with the CLI's `parse-keypress` frame
// scanner (free-code `src/state/atomicSubmitFrame.ts`) — BOTH sides must
// produce/consume exactly this shape, so every constant lives here and is
// asserted against the golden vectors in __tests__/submit-frame.test.mjs:
//
//   v1   \x1b[200~ <<FCW1;seq;len;crc;submission_id>> payload \x1b[201~
//   v2   \x1f <<FCW2;seq;len;crc;submission_id>> payload
//
// The server sends v2 to a CLI that advertises `atomic_submit=2` and v1 only
// to a CLI that advertises `atomic_submit=1` on a platform whose terminal
// driver keeps bracketed paste intact (see pty-submit.mjs).
//
// Why v2 has no terminal envelope:
//   - Windows ConPTY STRIPS `\x1b[200~` / `\x1b[201~` from PTY input
//     (measured 2026-12-13 on a production node). A v1 frame therefore
//     reached the CLI as bare typed text and every submit failed there. No
//     escape sequence can be relied on to cross a terminal driver.
//   - `\x1f` (US) is a C0 control — the class of byte console paths pass
//     through (the Enter key is one) — and it is not a character a user
//     types, so the CLI can tell a frame from a `<` on the input row.
//   - The header is all-printable ASCII (no NUL, no control bytes); fields
//     are `;`-separated and the header ends at `>>`.
//   - `len` (UTF-16 code units) + `crc` (FNV-1a 32 over the UTF-8 bytes)
//     make the frame self-delimiting: the CLI slices the payload out of the
//     RAW string by `len`, so an embedded `\x1b[200~` / `\x1b[201~` / bare OSC
//     start inside the payload is just data (L5 / L7 closed). v2 has no end
//     marker at all.
//
// Nothing here touches the PTY: this module only turns (seq, submission_id,
// text) into the exact bytes to write.

/** v1: standard bracketed-paste opener — the frame's start marker. */
export const FRAME_START = "\x1b[200~";
/** v1: standard bracketed-paste closer — tail check only, never the delimiter. */
export const FRAME_END = "\x1b[201~";
/** v1 magic. */
export const FRAME_MAGIC = "<<FCW1;";
/** v2: the US control character that opens the frame. */
export const FRAME_V2_SENTINEL = "\x1f";
/** v2 magic. */
export const FRAME_MAGIC_V2 = "<<FCW2;";
/** v2 opener: sentinel + magic. */
export const FRAME_PREFIX_V2 = FRAME_V2_SENTINEL + FRAME_MAGIC_V2;
/**
 * Every byte sequence that opens a frame: `{ version, prefix, magic, tail }`.
 * `prefix` is what the scanner looks for, `magic` the header's leading token
 * and `tail` the marker that must follow the payload (v1 only).
 */
export const FRAME_OPENERS = Object.freeze([
  Object.freeze({ version: 1, prefix: FRAME_START + FRAME_MAGIC, magic: FRAME_MAGIC, tail: FRAME_END }),
  Object.freeze({ version: 2, prefix: FRAME_PREFIX_V2, magic: FRAME_MAGIC_V2, tail: "" }),
]);
/** Header terminator. */
export const FRAME_HEADER_END = ">>";
/** Field separator inside the header. */
export const FRAME_FIELD_SEP = ";";

/**
 * Parse a frame header at the START of `raw` by the same rules the CLI's
 * `ParseFrameHeader_` applies. Pure; returns null for any malformed header.
 */
export function ParseFrameHeader_(raw, magic = FRAME_MAGIC) {
  if (!raw.startsWith(magic)) return null;
  const end = raw.indexOf(FRAME_HEADER_END, magic.length);
  if (end < 0) return null;
  const fields = raw.slice(magic.length, end).split(FRAME_FIELD_SEP);
  if (fields.length !== 4) return null;
  const [seq_raw, len_raw, crc_raw, submission_id] = fields;
  if (!/^\d+$/.test(seq_raw) || !/^\d+$/.test(len_raw)) return null;
  if (!/^[0-9a-fA-F]{8}$/.test(crc_raw)) return null;
  if (submission_id.length === 0 || /[<>]/.test(submission_id)) return null;
  const seq = Number(seq_raw);
  const len = Number(len_raw);
  if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(len)) return null;
  return { seq, len, crc: crc_raw.toLowerCase(), submission_id, header_len: end + FRAME_HEADER_END.length };
}

/**
 * FNV-1a 32-bit over the payload's UTF-8 bytes, as 8 lowercase hex digits.
 * offset_basis = 0x811c9dc5, prime = 0x01000193 — no new dependency, and the
 * CLI side computes the identical value (spec §4.1 黄金契约向量).
 */
export function Fnv1a32Hex_(text) {
  const bytes = Buffer.from(String(text), "utf8");
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * The ONLY text transform the submit path performs (spec §4.1 / §5.4):
 * lone surrogates → U+FFFD. UTF-8 encoding of a lone surrogate already
 * yields U+FFFD, so leaving them in would make the transmitted byte length
 * disagree with `len` / `crc` — normalize FIRST, then measure.
 */
export function NormalizeSubmitText_(text) {
  const s = String(text);
  if (typeof s.toWellFormed === "function") return s.toWellFormed();
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i] + s[i + 1];
        i += 1;
      } else {
        out += "�";
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      out += "�";
    } else {
      out += s[i];
    }
  }
  return out;
}

/**
 * Does the text carry bracketed-paste markers? The legacy (old-CLI) path
 * wraps the text in its OWN markers, and the old CLI's parse-keypress clears
 * its pasteBuffer on an embedded opener / ends the paste early on an embedded
 * closer (L5) — so such text cannot be delivered safely to an old CLI and is
 * REJECTED rather than silently corrupted (spec §4.3 / A4).
 */
export function ContainsPasteMarkers_(text) {
  const s = String(text);
  return s.includes(FRAME_START) || s.includes(FRAME_END);
}

/**
 * A submission id is safe to embed in the header when it cannot forge a field
 * boundary: non-empty, and free of the separator, the header terminator and
 * any control / escape byte. Client ids are UUIDs; relay input carries none
 * and the server mints one.
 */
export function IsSafeSubmissionId_(submission_id) {
  if (typeof submission_id !== "string" || submission_id.length === 0) return false;
  if (submission_id.includes(FRAME_FIELD_SEP)) return false;
  if (submission_id.includes(FRAME_HEADER_END)) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(submission_id);
}

/**
 * Build the atomic submit frame for one submission.
 *
 * @param {{seq: number, submission_id: string, text: string}} o
 * @returns {string|null} the exact bytes to write, or null when there is
 *   nothing to submit (empty / non-string text) — callers skip the write.
 * @throws when seq / submission_id cannot be represented in the header
 *   (a programming error; callers treat it as a rejected submit).
 */
export function BuildAtomicSubmitFrame_({ seq, submission_id, text } = {}) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new Error(`submit-frame: invalid seq ${JSON.stringify(seq)}`);
  }
  if (!IsSafeSubmissionId_(submission_id)) {
    throw new Error(`submit-frame: unsafe submission_id ${JSON.stringify(submission_id)}`);
  }
  const payload = NormalizeSubmitText_(text);
  if (payload.length === 0) return null;
  const header =
    FRAME_MAGIC +
    [seq, payload.length, Fnv1a32Hex_(payload), submission_id].join(FRAME_FIELD_SEP) +
    FRAME_HEADER_END;
  return FRAME_START + header + payload + FRAME_END;
}

/** `<seq>;<len>;<crc>;<submission_id>` — the header fields shared by both versions. */
function HeaderFields_(seq, payload, submission_id) {
  return [seq, payload.length, Fnv1a32Hex_(payload), submission_id].join(FRAME_FIELD_SEP);
}

/**
 * Build the v2 atomic submit frame for one submission: the US sentinel, the
 * header, then the payload. No terminal escape sequence, no end marker.
 *
 * @returns {string|null} the exact bytes to write, or null when there is
 *   nothing to submit.
 * @throws for the same programming errors as `BuildAtomicSubmitFrame_`.
 */
export function BuildAtomicSubmitFrameV2_({ seq, submission_id, text } = {}) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new Error(`submit-frame: invalid seq ${JSON.stringify(seq)}`);
  }
  if (!IsSafeSubmissionId_(submission_id)) {
    throw new Error(`submit-frame: unsafe submission_id ${JSON.stringify(submission_id)}`);
  }
  const payload = NormalizeSubmitText_(text);
  if (payload.length === 0) return null;
  return FRAME_PREFIX_V2 + HeaderFields_(seq, payload, submission_id) + FRAME_HEADER_END + payload;
}

/** Build the frame of a given version (1 or 2). */
export function BuildAtomicSubmitFrameOfVersion_(version, o) {
  return version === 2 ? BuildAtomicSubmitFrameV2_(o) : BuildAtomicSubmitFrame_(o);
}
