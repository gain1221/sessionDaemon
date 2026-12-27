// web/server/services/archive-history-reader.mjs
//
// I12 (2026-12-19 refactor program §4.3 C6, §5): read a session's archive
// from the relay and decrypt it, for the history pages webai answers while
// the node is away.
//
// What this module does NOT do: cut pages (archive-history-page.mjs), or
// choose between the node and the archive (node-view-consumer.mjs). Every
// relay answer becomes one of four results, and nothing here ever throws.
//
//   page       the manifest and up to 16 decrypted chunks
//   no_session the relay has no archive for this session under this account
//   incomplete an archive exists but its manifest is not complete
//   unavailable cold storage is not configured, the relay predates the
//              interface, the credential is refused, the network failed, or
//              a chunk did not decrypt / is not in the format this reads
//
// Each decrypted chunk is `{ n, rows, max_seq }`: `rows` are the archive's
// own row records (`{ s, t, r }`: the session db seq, the table, the row's
// columns) and `max_seq` the highest seq among them. Decrypted content is
// not kept here; only refusals are remembered for a while, so a page that
// cannot be answered is not asked for again at once. The page module keeps
// what it loaded.

import { DecryptNodeEventContent_ } from "./node-view-decrypt.mjs";
import { ARCHIVE_FORMAT_VERSION, ARCHIVE_WIRE_VERSION, Sha256Hex_ } from "./session-archive-chunker.mjs";

// The browser waits 10 s for a history reply (session-history-store
// HISTORY_TIMEOUT_MS); a read has to leave room for assembling the page.
export const ARCHIVE_READ_TIMEOUT_MS = 6_000;
export const ARCHIVE_REFUSAL_COOLDOWN_MS = 60_000;
// A session's archive appears once the node has uploaded it, and an archive
// the node is still writing becomes complete a moment later. Those two
// answers change by themselves, so they are held only briefly; otherwise a
// history page stays refused for a minute after the archive became readable.
export const ARCHIVE_PENDING_COOLDOWN_MS = 3_000;
// The most the interface returns per request.
export const ARCHIVE_READ_LIMIT = 16;
// `before_seq` is required; this asks for the newest chunks whatever the
// archive holds (the schema caps the field at 2^31-1).
export const ARCHIVE_NEWEST_BEFORE_SEQ = 2147483647;
// Refusals remembered per (machine, session); the oldest go first.
const REFUSAL_MAX = 128;

export function NewArchiveHistoryReader({
  server_url,
  get_token,
  fetch_impl = fetch,
  now = Date.now,
  request_timeout_ms = ARCHIVE_READ_TIMEOUT_MS,
  cooldown_ms = ARCHIVE_REFUSAL_COOLDOWN_MS,
  pending_cooldown_ms = ARCHIVE_PENDING_COOLDOWN_MS,
} = {}) {
  const refusal_ = new Map(); // `${scope}\0${relay_sid}` → { code, until }

  const scope_of_ = (relay_sid, scope) => `${scope ?? ""}\u0000${relay_sid}`;

  async function Get_(relay_sid, before_seq, limit, timeout_ms) {
    const base = String(server_url ?? "").replace(/\/+$/, "");
    let token;
    try { token = await get_token(); } catch { token = null; }
    if (!base || !token) return { status: 0, body: null };
    try {
      const response = await fetch_impl(
        `${base}/v1/sessions/${encodeURIComponent(relay_sid)}/archive/chunks` +
          `?before_seq=${before_seq}&limit=${limit}`,
        { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeout_ms) },
      );
      let body = null;
      try { body = await response.json(); } catch { body = null; }
      return { status: response.status, body };
    } catch {
      return { status: 0, body: null };
    }
  }

  /** One of the five results for a relay answer that is not a page. */
  function Refusal_(status, body) {
    const code = body?.error?.code;
    if (code === "SESSION_NOT_FOUND") return "no_session";
    if (code === "ARCHIVE_INCOMPLETE") return "incomplete";
    // 503 ARCHIVE_DISABLED, 401/403, a 404 with no code (a relay without the
    // route), cold storage unavailable, a corrupt chunk, any other status,
    // no answer at all.
    return "unavailable";
  }

  function ValidManifest_(manifest) {
    return manifest !== null && typeof manifest === "object" && manifest.v === ARCHIVE_WIRE_VERSION &&
      Number.isInteger(manifest.chunks) && manifest.chunks >= 0 && typeof manifest.complete === "boolean";
  }

  /** A decrypted chunk, or null when it is not what this reads (then it is not used at all). */
  function DecodeChunk_(wire, dek) {
    if (!wire || !Number.isInteger(wire.n) || wire.n < 0 || typeof wire.data !== "string") return null;
    let bytes;
    try { bytes = Buffer.from(wire.data, "base64"); } catch { return null; }
    if (bytes.length === 0) return null;
    if (typeof wire.digest === "string" && Sha256Hex_(bytes) !== wire.digest) return null;
    const plain = DecryptNodeEventContent_(wire.data, dek);
    // Only the format this reads: any other number means a row cannot be
    // placed in the session's sequence, so the chunk is not usable.
    if (!plain || plain.format !== ARCHIVE_FORMAT_VERSION || !Array.isArray(plain.rows)) return null;
    if (plain.count !== plain.rows.length) return null;
    let max_seq = 0;
    for (const row of plain.rows) {
      if (!row || !Number.isInteger(row.s) || row.s <= 0 || (row.t !== "events" && row.t !== "messages")) return null;
      const columns = row.r;
      if (!columns || typeof columns !== "object" || Array.isArray(columns) || columns.seq !== row.s) return null;
      if (max_seq < row.s) max_seq = row.s;
    }
    return { n: wire.n, rows: plain.rows, max_seq };
  }

  /**
   * The chunks with an index below `before` (the archive's newest ones when
   * `before` is ARCHIVE_NEWEST_BEFORE_SEQ), oldest first, at most `limit`.
   * `dek` is the machine's data key; `scope` tells refusals apart (the
   * machine the archive belongs to).
   */
  async function Read_(relay_sid, before, limit, { dek, scope, timeout_ms = request_timeout_ms } = {}) {
    if (typeof relay_sid !== "string" || relay_sid.length === 0 || !dek) return { ok: false, code: "unavailable" };
    const refusal_key = scope_of_(relay_sid, scope);
    const held = refusal_.get(refusal_key);
    if (held && held.until > now()) return { ok: false, code: held.code };
    const refuse = (code) => {
      refusal_.delete(refusal_key);
      const wait = code === "no_session" || code === "incomplete" ? pending_cooldown_ms : cooldown_ms;
      refusal_.set(refusal_key, { code, until: now() + wait });
      while (refusal_.size > REFUSAL_MAX) refusal_.delete(refusal_.keys().next().value);
      return { ok: false, code };
    };

    const answer = await Get_(relay_sid, before, limit, Math.max(1, timeout_ms));
    if (answer.status !== 200) return refuse(Refusal_(answer.status, answer.body));
    const body = answer.body;
    if (!ValidManifest_(body?.manifest) || !Array.isArray(body.chunks) ||
        typeof body.has_more !== "boolean" ||
        !(body.next_before_seq === null || Number.isInteger(body.next_before_seq))) {
      return refuse("unavailable");
    }
    const chunks = [];
    for (const wire of body.chunks) {
      const decoded = DecodeChunk_(wire, dek);
      // One chunk that does not decrypt or match makes the whole read
      // unusable: a page must not be cut from part of an archive.
      if (!decoded) return refuse("unavailable");
      chunks.push(decoded);
    }
    chunks.sort((a, b) => a.n - b.n);
    refusal_.delete(refusal_key);
    return { ok: true, manifest: body.manifest, chunks, has_more: body.has_more, next_before_seq: body.next_before_seq };
  }

  return { Read: Read_, CachedRefusals_: () => refusal_.size };
}
