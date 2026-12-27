// web/server/services/standby-outbound.mjs
//
// The GitLab channel's outbound half (plan m3-t4, spec §4.8/§4.9): renders outbox notices into issue
// comments and posts them at-least-once. Nothing here is reachable from user code paths except through
// the intent executor's channel seam — a send failure demotes the notify intent (backoff retry, backlog
// visible), never a throw into the sweep.
//
// Rendering (§4.8): the server-built lines (approval ids, options, bindings, short hashes, the command
// hint) are written verbatim — none of it is model text, and the bindings/options are compact JSON, which
// JSON.stringify guarantees carries no raw newline, so it cannot become a slash-command line. Everything
// else (coordinator proposal, recommendation, promise text, handoff reports, stale reasons) is treated as
// hostile text: HTML comments and Unicode format characters stripped (the dispatch's Clean_), then each
// line a block — lines whose first non-blank character is a GitLab hazard (/, >, @, #, -, *, +, `, ~, [)
// get a "\" prefix, because GitLab executes a line-leading slash command with the commenting account's
// privileges and nothing the docs promise blocks it. Numbered lists are NOT escaped: the harmless
// renumber at render is accepted and on record. The comment is truncated at a byte cap with the footer
// marker reserved, so the marker survives truncation.
//
// Delivery is at-least-once with a pre-check (§4.9): the comment's footer hides
// `<!-- sb-notices:id1,id2 -->` for every notice id it carries. Before posting, the sender folds the
// issue's notes and treats any bot comment carrying this notice's id as "already posted" (a crash
// between post and record), returning that note's external ref and the hash of its current text — the
// record the command verifier (standby-commands) later compares. Merged comments carry the ids of all
// rows they absorbed, so each row's own notify intent resolves the same way, no cross-row bookkeeping.
//
// Digest merging (§4.9): immediate notices post right away and pull along every pending digest row on
// the same issue (同一帖顺带); a digest row posts once its merge window (cfg.notify.digest_merge_ms,
// default 2h, anchored on the row's scheduled_at) opens, or an immediate sibling is pending — the
// triggering row absorbs every pending digest row of the same posting target. A digest whose window is
// still closed and has no immediate sibling answers {deferred:true} — a neutral answer, not a failure:
// the executor demotes the intent without an outbox_failed row.
//
// Channel health (§4.9): an auth refusal (401 — token revoked) is unhealthy on the first sight; two
// consecutive non-auth failures are unhealthy too; a success clears both. 403 is NOT auth here: GitLab
// answers 403 for a token that lacks the scope/membership, and the request may succeed after the project
// or its membership changes — it rides the ordinary failure budget instead. Only transitions write
// channel_state — the channel owns its own Commit_ (log.Append + projection.Apply), exactly like the
// sweep's handlers. The healthy flag flips in the projection, so GET /api/standby and the service log
// surface it; the undelivered outbox rows surface as backlog.
//
// Bot dedication (§4.9): the service's account must be a dedicated bot — never the owner's, an
// approver's, or a trusted requester's own account. VerifyBotDedicated is the pure comparator (user ids,
// the immutable handle); VerifyBotDedication is the runtime check (read the token, GET /user, compare)
// that PUT /config runs on the validated config before writing it. The local CLI runs the same check
// before init (standby-cli's caller contract, m3-t4.5).

import { ReadBlob, Sha256, WriteBlob, TruncateBytes } from "./standby-blobs.mjs";
import { ShortHashOf } from "./standby-commands.mjs";
import { Clean_ } from "./standby-dispatch.mjs";
import { CreateGitlabClient, GitlabApiError, ReadGitlabToken_ } from "./standby-gitlab.mjs";

const HOUR = 60 * 60 * 1000;
export const DEFAULT_GITLAB_BASE_URL = "https://git.sessiondae.invalid";
// The whole-comment byte cap (§4.8): a comment GitLab will hold, with the footer reserved so truncation
// cannot eat the crash-safety marker.
export const MAX_COMMENT_BYTES = 64 * 1024;

// ---- escaping (§4.8 渲染规则) -----------------------------------------------------------------------------------
//
// The characters GitLab/CommonMark give meaning to at a fresh line's start, when led by any run of
// whitespace: a slash executes the line as a quick action, `>` starts a quote, `#` a header, `-`/`*`/`+`
// a list, backtick a fence, `~`/~` [` other structures, `@` a mention. Prefixing with `\` neutralizes
// each (the render shows the raw character, except `\@` which shows the backslash too — the accepted
// price for killing the mention). Numbers are deliberately not escaped: a renumbered list at render is
// harmless and on record.
export const ESCAPE_FIRST_CHAR = /^([ \t]*)([\/>@#*+\-`~\[\]])/;

export function EscapeBlock(text) {
  return String(text ?? "")
    .split(/\r\n|\n|\r/)
    .map((line) => {
      const m = ESCAPE_FIRST_CHAR.exec(line);
      return m != null ? `${m[1]}\\${line.slice(m[1].length)}` : line;
    })
    .join("\n");
}

// Model/human text through the full pipeline: strip HTML comments + format characters (the dispatch's
// cleaner — one implementation, not two), then escape every line. Inline variants collapse newlines:
// one raw newline is all a malicious "/merge" ever needed.
const EscapeModelBlock_ = (text) => (typeof text === "string" ? EscapeBlock(Clean_(text).text) : "");
const EscapeModelInline_ = (text) => (typeof text === "string" ? Clean_(text).text.replace(/\s*\r?\n\s*/g, " ") : "");

// One line of compact JSON (§4.8: options/bindings verbatim). JSON.stringify never emits a raw newline,
// so the result cannot become a slash-command line whatever the contents.
const CompactJson_ = (v) => JSON.stringify(v ?? null);

// ---- the hidden notice ids (§4.9 渠道没有幂等键时先查) ---------------------------------------------------------

export function NoticeMarker(ids) {
  return `<!-- sb-notices:${[...new Set(ids)].sort().join(",")} -->`;
}

const MARKER_RE = /<!--\s*sb-notices:\s*([^<]*?)\s*-->/g;

export function MarkerIds(body) {
  const ids = [];
  for (const m of String(body ?? "").matchAll(MARKER_RE)) {
    for (const id of m[1].split(",")) {
      const t = id.trim();
      if (t !== "") ids.push(t);
    }
  }
  return ids;
}

// ---- bot dedication (§4.9 机器人账号必须专用) ------------------------------------------------------------------

/**
 * Pure comparator: the bot's identity (the /user answer {id, username}) against every person id the
 * agent's config names — the owner, the approvers, the trusted requesters. User ids are the immutable
 * handle (§4.9), usernames can change and are never compared. The input is the NORMALIZED config
 * (standby-paths' ValidateAgentConfig): approvers / trusted_requesters are bare number ids, owner carries
 * {email, external_id} — reading `.external_id` off a number here read `undefined` and silently passed
 * every approver (the config-shape pitfall this module and the inbound share). Returns the list of
 * conflicts (`"<role> (<id>)"`), empty when the account is a dedicated bot.
 */
export function VerifyBotDedicated(agent, bot) {
  const conflicts = [];
  const roles = [];
  if (agent?.owner?.external_id != null) roles.push(["owner", agent.owner.external_id]);
  for (const a of agent?.approvers ?? []) if (a != null) roles.push(["approver", a]);
  for (const t of agent?.trusted_requesters ?? []) if (t != null) roles.push(["requester", t]);
  if (bot?.id != null) {
    for (const [role, ext] of roles) {
      if (Number(ext) === bot.id) conflicts.push(`${role} (${ext})`);
    }
  }
  return conflicts;
}

/**
 * The runtime check PUT /config (and the local CLI, per its caller contract) runs on an agent config:
 * read the bot token the config names, ask /user who it is, compare. With no GitLab channel configured
 * there is no bot account, so there is nothing to check — ok. A token that cannot be read or an identity
 * call that fails throws (GitlabApiError); the caller maps that onto its refusal with the reason intact.
 */
export async function VerifyBotDedication({ agent, paths, make_client = null }) {
  if (agent?.channel?.gitlab == null) return { ok: true };
  const token = ReadGitlabToken_(paths, agent);
  const base_url = String(agent.channel.gitlab.base_url ?? "") !== "" ? agent.channel.gitlab.base_url : DEFAULT_GITLAB_BASE_URL;
  const client = make_client != null ? make_client({ base_url, token }) : CreateGitlabClient({ base_url, token });
  const bot = await client.WhoAmI();
  const conflicts = VerifyBotDedicated(agent, bot);
  const seen = { id: bot?.id ?? null, username: bot?.username ?? null };
  return conflicts.length === 0 ? { ok: true, bot: seen } : { ok: false, conflicts, bot: seen };
}

// ---- target resolution ------------------------------------------------------------------------------------------

// Where a notice posts: its own pre-rendered target (the inbound's clarify/daily-cap replies), else the
// request's origin (every gitlab-born request carries {project, iid}). Anything else — an api request, an
// owner_changed notice — has no postable place: the send fails, the notify intent retries at-least-once
// forever, and the backlog makes the gap visible (v1 known gap, §8).
//
// A threaded reply names the DISCUSSION (its SHA), the only id GitLab's reply route accepts — the note id
// is not addressable there (the old `reply_to_note_id` 404'd every threaded post). A target carrying only
// the legacy field is ignored rather than guessed at: the top-level post is correct and the legacy field's
// note id names nothing the reply route can use.
function TargetOf_(body, p) {
  const t = body?.target;
  if (t != null && typeof t.project === "string" && t.project !== "" && typeof t.iid === "number") {
    return { project: t.project, iid: t.iid, reply_to_discussion_id: typeof t.reply_to_discussion_id === "string" && t.reply_to_discussion_id !== "" ? t.reply_to_discussion_id : null };
  }
  const origin = p.requests[body?.request_id ?? null]?.origin;
  if (origin?.channel === "gitlab" && typeof origin.project === "string" && origin.project !== "" && typeof origin.iid === "number") {
    return { project: origin.project, iid: origin.iid, reply_to_discussion_id: null };
  }
  return null;
}

// ---- the section renderers --------------------------------------------------------------------------------------

// The reminder and the approval re-list the choices the human is answering with. Both server-built:
// options from the notice's own body (approval), from the still-open approval's record (remind).
function OptionLines_(options) {
  const lines = [];
  for (const o of Array.isArray(options) ? options : []) {
    const choice = typeof o?.choice === "string" ? o.choice : String(o?.choice ?? "");
    if (choice === "") continue;
    const rest = { ...(o ?? {}) };
    delete rest.choice;
    // `choice` rides a fresh line and the schema does not constrain its alphabet — escape it like any
    // other line-opening text, even though every producer today is a frozen server table.
    lines.push(Object.keys(rest).length > 0 ? `- ${EscapeBlock(String(choice))} \`${CompactJson_(rest)}\`` : `- ${EscapeBlock(String(choice))}`);
  }
  return lines;
}

// The coordinators' proposal through the blob store — text is stored by hash, rendered escaped. An
// unreadable blob says so in server words rather than silently vanishing (§4.8: 原样显示的只有服务端生成部分).
function BlobBlock_(ctx, hash, unreadable_label) {
  if (typeof hash !== "string" || hash === "") return null;
  try {
    const r = ReadBlob(ctx.paths, hash);
    if (r == null || r.truncated) return [unreadable_label];
    const text = EscapeModelBlock_(r.text);
    return text.trim() === "" ? null : [text];
  } catch {
    return [unreadable_label];
  }
}

function ApprovalSection_(row, hash, ctx) {
  const lines = [`**审批** \`${row.approval_id}\` (${String(row.kind ?? "approval")}) · \`${hash}\``];
  if (row.binding != null) lines.push(`绑定: \`${CompactJson_(row.binding)}\``);
  const options = Array.isArray(row.options) ? row.options : (ctx.p.approvals[row.approval_id]?.options ?? null);
  const option_lines = OptionLines_(options);
  if (option_lines.length > 0) lines.push("选项:", ...option_lines);
  const note = row.proposal?.note != null ? BlobBlock_(ctx, row.proposal.note, "（说明不可读）") : null;
  if (note != null) lines.push("协调者的说明:", "", ...note);
  const rec = EscapeModelInline_(row.proposal?.recommendation);
  if (rec !== "") lines.push(`建议: ${rec}`);
  lines.push(`请回复: \`/approve ${hash} <choice>\``);
  return lines.join("\n");
}

function ApprovalStaleSection_(row, hash) {
  const reason = EscapeModelInline_(row.reason);
  return `**审批已过时** \`${row.approval_id}\` · \`${hash}\`\n原因: ${reason === "" ? "（无说明）" : reason}`;
}

function ApprovalRemindSection_(row, hash, ctx) {
  const minutes = Math.max(1, Math.round(Number(row.waited_ms ?? 0) / 60_000));
  const lines = [`**审批提醒** \`${row.approval_id}\` · \`${hash}\``, `审批已等待 ${minutes} 分钟。`];
  const a = ctx.p.approvals[row.approval_id];
  if (a?.status === "open") {
    const option_lines = OptionLines_(a.options);
    if (option_lines.length > 0) lines.push("选项:", ...option_lines, `请回复: \`/approve ${hash} <choice>\``);
  }
  return lines.join("\n");
}

function PromiseOverdueSection_(row) {
  const due = String(row.due ?? "").trim();
  const what = EscapeModelBlock_(row.what).trim();
  const lines = [`**承诺逾期**${due !== "" ? ` · 应于 \`${due.slice(0, 60)}\`` : ""}`];
  if (what !== "") lines.push("", what);
  return lines.join("\n");
}

function DispatchedSection_(row) {
  const title = EscapeModelInline_(row.title).trim();
  return `**已派发** · 任务 \`${String(row.task_id ?? "")}\`${title !== "" ? `\n需求: ${title}` : ""}`;
}

function TaskFinishedSection_(row, ctx) {
  const lines = [`**任务已结束** · \`${String(row.task_id ?? "")}\` (${String(row.status ?? "?")})`];
  const report = row.report_hash != null ? BlobBlock_(ctx, row.report_hash, "（报告不可读）") : null;
  if (report != null) lines.push("交接报告:", "", ...report);
  return lines.join("\n");
}

function DeliveredSection_(row, requester_username) {
  const lines = [row.mr_url != null && row.mr_url !== "" ? `**已交付** · 合并请求: ${row.mr_url}` : `**已交付** · 任务 \`${String(row.task_id ?? "")}\``];
  if (row.mr_pipelines === true) {
    lines.push("> 该仓库配置了 MR 流水线：`ci.skip` 只挡分支流水线，本 MR 的流水线可能已在运行，请留意状态。");
  }
  // Same rule as the ack notices: the handle comes from the GitLab API and is posted verbatim, so it is
  // escaped like every other external string that opens a line.
  if (typeof requester_username === "string" && requester_username !== "") lines.push(`@${EscapeBlock(requester_username)} 请查收。`);
  return lines.join("\n");
}

/**
 * One notice's rendered section — a pure function of the notice row, the projection, and (for delivered)
 * the resolved requester handle. Unknown acts render losslessly instead of throwing: a generic header
 * plus the body as compact JSON — safe by construction (no raw newline), never a silent empty comment.
 */
function Section_(row, hash, ctx) {
  const act = row.body?.act ?? row.body?.kind ?? row.kind ?? "notice";
  switch (act) {
    case "approval": return ApprovalSection_(row.body, hash, ctx);
    case "approval_stale": return ApprovalStaleSection_(row.body, hash);
    case "approval_remind": return ApprovalRemindSection_(row.body, hash, ctx);
    case "promise_overdue": return PromiseOverdueSection_(row.body);
    case "dispatched": return DispatchedSection_(row.body);
    case "task_finished": return TaskFinishedSection_(row.body, ctx);
    case "delivered": return DeliveredSection_(row.body, ctx.requester_username);
  }
  // The inbound's pre-rendered notices: server-written text, posted verbatim (§4.9).
  const text = typeof row.body?.text === "string" ? row.body.text.trim() : "";
  if (text !== "") return text;
  return `**通知** · \`${hash}\`\n\`${CompactJson_(row.body)}\``;
}

// ---- the channel -------------------------------------------------------------------------------------------------

const Err_ = (e) => String(e?.message ?? e ?? "").trim().slice(0, 200);

// Truncation never splits a UTF-8 sequence — the walk lives in standby-blobs' TruncateBytes now (review 810,
// round 2: the GitLab reader carried a second private copy of the same rule, and the two caps had already
// drifted apart in every way but the algorithm).

export function CreateStandbyChannel({
  agent, // the validated agent config — channel.gitlab.token_secret / base_url, the persons' external ids
  paths,
  log,
  projection,
  cfg = null, // the service cfg — notify.digest_merge_ms
  make_client = null, // test seam: ({base_url, token}) => client; default the real GitLab client
  now = () => new Date().toISOString(),
}) {
  const merge_ms = Number(cfg?.notify?.digest_merge_ms ?? 2 * HOUR) || 2 * HOUR;

  // Append + apply, the same contract as the sweep's and the executor's: what was written is what the
  // projection folds; a replayed batch key appends nothing and applies nothing.
  function Commit_(batch, events) {
    const r = log.Append(batch, events);
    if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
    return r;
  }

  // A fresh client per send: the token is read from the secrets file at that moment, so a revocation is
  // visible on the very next attempt (§4.9 凭证吊销即时可见) — never latched at boot.
  function Client_() {
    const token = ReadGitlabToken_(paths, agent);
    const base_url = String(agent.channel?.gitlab?.base_url ?? "") !== "" ? agent.channel.gitlab.base_url : DEFAULT_GITLAB_BASE_URL;
    return (make_client ?? (({ base_url, token }) => CreateGitlabClient({ base_url, token })))({ base_url, token });
  }

  // The bot's own identity — fetched fresh on the send's own client (one GET), never cached across sends:
  // the client is rebuilt from the secrets file every time, so a rotated token can name a different
  // account, and a channel-level cache would keep attributing comments to the old bot id forever.
  // Health transitions only write events (a steady state writes nothing) — the fold's channel.gitlab row
  // gates both GET /api/standby's signal and the service log's.
  let consecutive_failures = 0;
  // The batch key is per transition, not just per millisecond: a failure and the recovery success can land
  // within one wall-clock ms, and the by-time key would make the append dedupe treat the second flip as a
  // replay of the first — the healthy event dropped, the channel stuck looking unhealthy until yet another
  // send. The counter makes every flip its own batch whatever the clock says.
  let transition_n = 0;
  function NoteHealth_(healthy, detail = null) {
    const cur = projection.Get().channel.gitlab ?? {};
    if (cur.healthy === healthy) return; // no transition, no event
    Commit_(`channel:gitlab:health:${Date.parse(now())}:${transition_n++}`, [
      { type: "channel_state", channel: "gitlab", healthy, ...(detail != null ? { detail } : {}) },
    ]);
  }

  // The one failure/success rule, shared by the SEND path and the INBOUND poll (a channel that cannot be
  // read is not a healthy channel): 401 flips first sight, anything else after two consecutive failures,
  // a success clears both. The inbound reports here only for POLL-WIDE failures (its own token/identity or
  // network); one project's or issue's failure stays in the sweep summary — a single project's 403 must
  // not drag the whole channel down, the same rule the send path applies to 403.
  function NoteFailure_(e) {
    consecutive_failures += 1;
    if (e instanceof GitlabApiError && e.code === "gitlab_auth") {
      NoteHealth_(false, `auth: ${Err_(e)}`);
      return;
    }
    if (consecutive_failures >= 2) NoteHealth_(false, Err_(e));
  }
  function NoteSuccess_() {
    consecutive_failures = 0;
    NoteHealth_(true);
  }

  // The once-marker pre-check (§4.9): every bot comment on the issue, folded for markers. id → the note
  // that carries it, so a recovered send can answer with the note's external ref AND its current text's
  // hash — the same pair the command verifier requires of a genuine delivery.
  async function PostedIds_(client, bot_id, target) {
    const notes = await client.Notes({ project: target.project, issue_iid: target.iid });
    const out = new Map();
    for (const n of notes ?? []) {
      if (n == null || n.author_id !== bot_id) continue;
      // An EDITED bot comment is no longer the record the sender wrote: whoever can edit it could plant
      // another notice's id and have the pre-check "recover" a delivery that never happened, with a text
      // hash of THEIR text — unverifiable, so its markers count for nothing (§4.9 至少一次, YES-only).
      if (n.editor != null) continue;
      for (const id of MarkerIds(n.body ?? "")) {
        if (!out.has(id)) out.set(id, { note_id: n.id, body: n.body });
      }
    }
    return out;
  }

  // One pending outbox row's parsed body, or null when the blob will not read — such a row is skipped by
  // a merge (its own intent drops it), never allowed to break another notice's post.
  function RowBody_(row) {
    try {
      const r = ReadBlob(paths, row.body_hash);
      const parsed = r == null || r.truncated ? null : JSON.parse(r.text);
      return parsed == null ? null : parsed;
    } catch {
      return null;
    }
  }

  /**
   * The merge decision, pure over the projection: which rows ride this comment. Uniform in both entry
   * points — a posting row absorbs every pending digest row with the same posting target (same project,
   * same iid, same reply thread); immediates never ride someone else's post, they post and pull. A
   * digest whose window is closed with no immediate sibling pending defers.
   */
  function MergeSet_(p, target, posted, main) {
    const reply_key = target.reply_to_discussion_id ?? null;
    const digests = [];
    let immediate_pending = false;
    for (const n of Object.values(p.outbox ?? {})) {
      if (n.delivered || posted.has(n.notice_id) || n.notice_id === main.notice_id) continue;
      const body = RowBody_(n);
      if (body == null) continue;
      const t = TargetOf_(body, p);
      if (t == null || t.project !== target.project || t.iid !== target.iid || (t.reply_to_discussion_id ?? null) !== reply_key) continue;
      if (n.urgency === "immediate") immediate_pending = true;
      else digests.push(n);
    }
    if (main.urgency !== "immediate") {
      const window_open = Date.parse(now()) >= Date.parse(main.scheduled_at ?? 0) + merge_ms;
      if (!window_open && !immediate_pending) return { deferred: true };
    }
    digests.sort((a, b) => (a.scheduled_at < b.scheduled_at ? -1 : 1));
    return { ids: [main.notice_id, ...digests.map((n) => n.notice_id)] };
  }

  /**
   * Post one notice (plus whatever the merge rule pulls along). Returns
   *   {external_ref, text_hash}  posted (or recovered from an earlier post)
   *   {deferred: true}           a digest still inside its merge window
   * and throws on any failure the executor should retry — never settles a notice on a half-result.
   */
  async function send(notice) {
    const notice_id = String(notice?.notice_id ?? "");
    const urgency = notice?.urgency ?? "digest";
    const body_hash = typeof notice?.body_hash === "string" ? notice.body_hash : "";
    let parsed;
    try {
      parsed = JSON.parse(notice?.body ?? "null");
    } catch (e) {
      throw new Error(`notice ${notice_id} body is not JSON: ${Err_(e)}`);
    }
    const p = projection.Get();
    const target = TargetOf_(parsed, p);
    if (target == null) throw new Error(`notice ${notice_id} has no postable gitlab target (${parsed?.act ?? parsed?.kind ?? notice?.kind ?? "?"})`);
    try {
      const client = Client_();
      const bot_id = (await client.WhoAmI())?.id ?? null;
      const posted = await PostedIds_(client, bot_id, target);

      const hit = posted.get(notice_id);
      if (hit != null) {
        // Already posted — a crash between the post and the outbox_delivered record, or a merge that
        // absorbed this row: answer with the existing note, never post twice (§4.9 渠道先查).
        NoteSuccess_();
        return { external_ref: String(hit.note_id), text_hash: Sha256(String(hit.body ?? "")) };
      }

      const outbox = p.outbox ?? {};
      const main_row = outbox[notice_id];
      const merge = MergeSet_(p, target, posted, {
        notice_id,
        urgency,
        scheduled_at: main_row?.scheduled_at ?? null,
      });
      if (merge.deferred) return { deferred: true }; // neutral: no post, no health effect

      // The requester handle for delivered notices — one lookup, degrading to no mention (§4.7: GitLab's
      // own todo/mail carry the signal; a fake mention is never fabricated).
      let requester_username = null;
      if ((parsed?.act ?? parsed?.kind ?? "") === "delivered") {
        const author = p.requests[parsed.request_id ?? null]?.author;
        if (author != null) {
          try {
            requester_username = (await client.User(author))?.username ?? null;
          } catch {
            requester_username = null;
          }
        }
      }

      const sections = [];
      const rendered = []; // the rows whose section actually made it into `sections` — the footer's claim list
      const rows = [{ ...main_row, body: parsed, body_hash }];
      for (const id of merge.ids.slice(1)) {
        const row = outbox[id];
        const body = RowBody_(row);
        if (body == null) continue; // its own intent drops it; it must not break this post
        rows.push({ ...row, body, body_hash: row.body_hash ?? "" });
      }
      for (const row of rows) {
        const hash = ShortHashOf(row.body_hash);
        try {
          const section = Section_(row, hash, { paths, p, requester_username }).trim();
          if (section === "") continue;
          sections.push(section);
          rendered.push(row);
        } catch {
          // One section that cannot render must not kill the comment: the generic fallback below runs
          // inside Section_ for unknown acts; this catch only swallows renderer-level faults.
          continue;
        }
      }
      if (sections.length === 0) throw new Error(`notice ${notice_id}: nothing rendered`);
      // The footer claims exactly the rows that ARE in this comment — a row skipped above (unreadable
      // body, render fault, empty render) must never be claimed, or its own pre-check would later read
      // the marker and treat the notice as delivered although its section never posted (§4.9 至少一次).
      const footer = `\n\n${NoticeMarker(rendered.map((r) => r.notice_id))}`;
      const text = TruncateBytes(sections.join("\n\n"), MAX_COMMENT_BYTES - Buffer.byteLength(footer)) + footer;
      const note_out = target.reply_to_discussion_id != null
        ? await client.ReplyToDiscussion({ project: target.project, issue_iid: target.iid, discussion_id: target.reply_to_discussion_id, body: text })
        : await client.PostNote({ project: target.project, issue_iid: target.iid, body: text });
      NoteSuccess_();
      return { external_ref: String(note_out.id), text_hash: Sha256(text) };
    } catch (e) {
      // 401 — the token was revoked (§4.9 渠道故障): unhealthy on the first sight, no grace. 403
      // (gitlab_forbidden) is a permission/scope answer, not a revocation — it counts as a normal failure.
      NoteFailure_(e);
      throw e;
    }
  }

  return {
    name: "gitlab",
    send,
    // The INBOUND poll's poll-wide outcomes (the loader wires these): same rule, same counter.
    note_read_ok: NoteSuccess_,
    note_read_failure: NoteFailure_,
  };
}
// ---- the web inbox channel (personal-assistant design §6.3, M1) ------------------------------------------------
//
// An agent with no external channel delivers to the inbox the assistant page reads: recording the notice in the
// log IS the delivery (GET /api/standby/:agent/notices renders the delivered set), so `send` has nothing to do
// on the wire and cannot fail. Same shape as the gitlab sender's answer (outbox_delivered, channel "web") — no
// external_ref, no text_hash: nothing here is ever verified as a command (the page is the command surface).
export function CreateWebInboxChannel() {
  return {
    name: "web",
    async send() {
      return {};
    },
  };
}
