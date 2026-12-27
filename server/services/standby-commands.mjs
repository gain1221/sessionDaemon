// web/server/services/standby-commands.mjs
//
// The GitLab channel's comment commands (plan m3-t3, spec §4.9): the ONLY way a comment on an issue can
// move an approval, withdraw or reopen a request, or confirm a memory candidate. A command is a fixed
// one-line text a gate-passing person posts as a reply in the discussion of one of the server's own
// notices; the notice's short hash links the two, and both sides of that link must be intact.
//
// Grammar (the notice text taught by m3-t4's renderer; strict, lowercase, whole-comment — nothing else
// on the line, nothing around it):
//
//   /approve  <hash> <choice> [<json>]   decide an approval (params JSON is one object; a grant's amount,
//                                        a ruling's checked issue numbers — service-generated choices)
//   /withdraw <hash>                     withdraw my own request (the notice names it)
//   /reopen   <hash>                     reopen my own request
//   /confirm  <hash> <choice>            decide a confirm-memory approval (确认 / discard)
//
// These verbs are not GitLab quick actions on issues (`/approve` is MR-only there; the others are no-ops),
// so GitLab never executes them itself — the service does, and only through the consumer (m3-t9) that
// holds the same person gates as the inbound (m3-t2).
//
// Every rule here is a YES-only gate. Anything unverifiable is NO (safe default): an unedited command
// alone proves nothing, the notice it points at must itself be unedited and byte-identical to what the
// sender recorded.
//
// The wire-format contract with the sender (m3-t4) lives here: `ShortHashOf` is what the sender prints,
// and `outbox_delivered.text_hash` (added by the sender when it lands — schema Opt) is what this module
// compares the posted comment's CURRENT text against. No renderer is imported: the record of what was
// SENT is the truth, not a re-render.

import { Sha256 } from "./standby-blobs.mjs";

export const SHORT_HASH_LEN = 8;

// The lead letters of a notice's body hash (a sha256 hex string) — the token a command must quote.
export function ShortHashOf(body_hash) {
  return String(body_hash ?? "").slice(0, SHORT_HASH_LEN);
}

const HASH_TOKEN = new RegExp(`^[0-9a-f]{${SHORT_HASH_LEN}}$`);
const CHOICE_TOKEN = /^[A-Za-z0-9._:-]+$/;
// Whole-comment shape, one trim: the four verbs, a short hash, then family extras. The tail after the
// choice is captured whole — one JSON object or a rejection (bad-params-json).
const COMMAND_RE =
  /^\/(approve|withdraw|reopen|confirm)[\t ]+([0-9a-f]{8})(?:[\t ]+([A-Za-z0-9._:-]+))?(?:[\t ]+(.+))?$/;
// The looser verb-prefix shape: anything that OPENS as a command is a command attempt — never words —
// whatever the rest of the line turned out to be (a hash-less /approve, a sentence, a typo'd token).
const SHAPED_RE = /^\/(approve|withdraw|reopen|confirm)(?=[\t ]|$)/;

// The channel's own-words rule (§4.9, shared with the inbound's mention detection): lines that begin a
// blockquote or an email-quotation separator are NOT the author's words — the quoter's copy of someone
// else's text. Returns the surviving lines (interior leading whitespace preserved).
export function OwnLines(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.replace(/^[ \t]*/, "");
      if (t.startsWith(">")) return false;
      if (/^On .+wrote:$/i.test(t)) return false;
      return true;
    });
}

// Shape only — the comment OPENS like a command line (any hash, any choice): used by the inbound to
// keep command attempts out of the word paths, and by this module to say WHY a note was rejected
// (a comment that tried to be a command is never anyone's words, valid or not).
export function LooksLikeCommand(text) {
  return SHAPED_RE.test(String(text ?? "").trim());
}

// The leading verb of a command attempt, even when the rest of the line is malformed — the consumer's
// (m3-t9) audit row names the family a rejection belonged to. Null when not command-shaped.
export function CommandVerbOf(text) {
  const m = SHAPED_RE.exec(String(text ?? "").trim());
  return m != null ? m[1] : null;
}

function Reject_(shaped, reason) {
  return { ok: false, shaped, reason };
}

/**
 * One comment against the commands of every notice delivered to ITS issue.
 *
 *   note       — the normalized comment (m3-t1's NormalizeGraphqlNote_ shape): { id, system?, body,
 *                author_id, author_username, created_at, discussion_id, editor? }
 *   ctx        — { issue_iid, bot: {id, username}, notices, }
 *                `notices`: the candidate notices on this issue, newest-safe subset already resolved by
 *                the caller from the projection + delivered records:
 *                  { notice_id, request_id, kind, short_hash, delivered: { at, text_hash } | null,
 *                    notice_note: { editor, body, discussion_id } | null }   — notice_note is the notice's
 *                CURRENT text (null when the caller could not fetch it — deleted notices included:
 *                unverifiable is NO).
 *
 * Returns { ok:true, command } or { ok:false, shaped, reason }. Reasons are stable strings the consumer
 * can answer on the thread with; `shaped` tells the inbound the note was a command attempt (never words).
 */
export function ParseCommandNote(note, ctx) {
  const text = typeof note?.body === "string" ? note.body : "";
  const trimmed = text.trim();
  const own = OwnLines(text);
  const own_text = own.join("\n").trim();
  const shaped = LooksLikeCommand(text);

  if (note?.system) return Reject_(false, "system-note");
  if (note?.author_id === ctx.bot.id) return Reject_(shaped, "bot-author"); // the bot's own notices contain the grammar
  if (note?.editor != null) return Reject_(shaped, "edited"); // a command must be unedited — stricter than author verification
  if (own_text === "") return Reject_(false, "not-a-command");
  if (own_text !== trimmed) return Reject_(shaped, "quoted"); // quotes (or stray whitespace) disqualify: 引文不算

  const m = COMMAND_RE.exec(trimmed);
  if (m == null) return Reject_(shaped, "not-a-command"); // shaped carries the attempt — still never words
  const [, verb, hash] = m;

  // The short hash resolves to exactly ONE delivered notice on this issue — undelivered notices cannot
  // be commanded (nobody saw them), and an ambiguous prefix is a NO.
  const found = ctx.notices.filter((n) => n.short_hash === hash && n.delivered != null);
  if (found.length === 0) return Reject_(true, "unknown-hash");
  if (found.length > 1) return Reject_(true, "ambiguous-hash");
  const notice = found[0];

  // The notice must still exist before its thread can be joined — a deleted notice is its own NO.
  const cur = notice.notice_note;
  if (cur == null) return Reject_(true, "notice-gone");

  // Reply in the notice's discussion (GitLab issue notes are flat, so the discussion is operational):
  // the command must live in the SAME discussion the notice opened — membership, not timing. A comment
  // elsewhere on the issue answers nothing even when it is newer (and "after the delivery" alone let a
  // third party answer a notice with a command the requester never saw in their thread); a command whose
  // discussion cannot be established on either side is unverifiable — NO.
  if (
    note?.discussion_id == null ||
    cur.discussion_id == null ||
    String(note.discussion_id) !== String(cur.discussion_id)
  ) {
    return Reject_(true, "not-in-discussion");
  }

  // The notice itself must be intact: unedited and byte-identical to what the sender recorded
  // (text_hash rides outbox_delivered once m3-t4 posts; absent = nothing to compare = NO).
  if (cur.editor != null) return Reject_(true, "notice-edited");
  if (notice.delivered.text_hash == null) return Reject_(true, "notice-unverifiable");
  if (Sha256(cur.body) !== notice.delivered.text_hash) return Reject_(true, "notice-changed");

  if (verb === "withdraw" || verb === "reopen") {
    if (m[3] != null || m[4] != null) return Reject_(true, "extra-tokens"); // their grammar is hash-only
    return {
      ok: true,
      command: {
        family: verb,
        notice_id: notice.notice_id,
        request_id: notice.request_id,
        hash,
        note_id: note.id,
        author: note.author_id,
        author_username: note.author_username,
      },
    };
  }

  const choice = m[3];
  if (choice == null || !CHOICE_TOKEN.test(choice)) return Reject_(true, "missing-choice");
  let params = null;
  if (m[4] != null) {
    try {
      params = JSON.parse(m[4]);
    } catch {
      return Reject_(true, "bad-params-json");
    }
    if (typeof params !== "object" || params === null || Array.isArray(params)) return Reject_(true, "bad-params-json");
  }
  return {
    ok: true,
    command: {
      family: verb === "approve" ? "approve" : "confirm",
      notice_id: notice.notice_id,
      request_id: notice.request_id,
      hash,
      choice,
      params,
      note_id: note.id,
      author: note.author_id,
      author_username: note.author_username,
    },
  };
}