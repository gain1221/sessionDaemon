// web/server/services/standby-inbound.mjs
//
// The GitLab inbound adapter (plan m3-t2, spec §4.9): observes the configured projects, turns verified
// human activity into requests and thread messages, and never lets unverified or unlisted chatter near
// the coordinator. The sweep runs it every tick (wired in standby-loader) and it self-paces to ~once a
// minute; every external call is the client's hard-timed one (m3-t1, 15 s each, plus its 429 discipline).
//
// Invariants this module upholds (each has a test):
//   * dedupe — every effect is gated by external_number_seen in the projection; re-polling the same
//     window (a crash after fetch, a reboot, a segment rollover) is idempotent because the seen-set
//     is a pure fold of the log.
//   * the cursor — planted at install time (no backfill: the bot trusts only activity from its own
//     lifetime), advanced only after a project's whole window was processed, and the window overlaps
//     2 s (GitLab timestamps are second-grained) with dedupe absorbing the overlap.
//   * author verification — a note counts as its author's words only when GitLab recorded no edit or
//     the last editor IS the author; the issue body follows the same rule. Quotes (`>` blocks and
//     email quotations) never trigger: a `@bot` inside one is the quoter's copy, not a mention.
//   * person gates — triggers must come from the owner or a trusted requester BY IMMUTABLE USER
//     NUMBER, be Developer+ IN THE PROJECT, and never the bot; barred people's notes produce no
//     events, no requirement text, no answers.
//   * commands — a comment that opens as a command line (/approve, /withdraw, /reopen, /confirm) is a
//     command attempt: it never triggers and never becomes words. This module IS its consumer (m3-t9):
//     the parser (standby-commands.mjs) verifies the note against the notice it answers, and the
//     settlement runs the authorization of the design's 权限表 (owner / approvers / the request's own
//     requester) through the approvals service and the request folds. Settlement commits first, the
//     audit batch (seen-mark + command_processed + the ack notice) second — a crash between them
//     re-offers the note, and every settlement answers idempotently.
//   * locks — a message on an existing request commits under ITS lock (a held lock is a clean skip:
//     the seen-marker rides the same batch and the next sweep re-offers); opening a request has no
//     lock to take (there is no request yet), same as the API route. The command consumer routes its
//     batches the same way.
//
// The requirement at open time = the verified issue body (when the body's verified author is a listed
// person) + the triggerer's own verified comments, labelled by provenance. A mention comment is its own
// requirement text, so the "please write the requirement in a comment" ask only covers assignment-only
// triggers. The ask and the daily-cap note ride the ordinary outbox (delivered at-least-once by m3-t4).

import { ReadBlob, WriteBlob } from "./standby-blobs.mjs";
import { NewNoticeId, NewRequestId } from "./standby-paths.mjs";
import { CancelRoundEvents, NoticeEvents } from "./standby-intents.mjs";
import { CreateGitlabClient, ReadGitlabToken_ } from "./standby-gitlab.mjs";
import { CommandVerbOf, ShortHashOf, LooksLikeCommand, OwnLines, ParseCommandNote } from "./standby-commands.mjs";
import { EscapeBlock, MarkerIds } from "./standby-outbound.mjs";
import { TERMINAL_REQUEST_STATES } from "./standby-events.mjs";

const SKEW_MS = 2_000; // overlap guard: GitLab timestamps are second-grained, the window starts earlier
const BOT_CACHE_MS = 10 * 60_000;
const DEFAULT_POLL_MS = 60_000;
const DEVELOPER_LEVEL = 30;
// Consecutive failures on the SAME issue mark before the poll steps over it (§4.13). A deterministic fault
// throws identically on every sweep, so an unbounded re-offer is a permanent tail-starvation of the whole
// project — bounded retries keep transient faults recoverable while capping the damage of a poisoned issue.
const INBOUND_ISSUE_GIVE_UP = 3;
const TERMINAL_ = (s) => TERMINAL_REQUEST_STATES.has(s);

// Bounded at the server's single-message cap: the note lives verbatim on GitLab — the local copy that
// enters the coordinator's context is capped, with a marker. Cut on a code-point boundary.
function Truncate_(s, cap_bytes) {
  const bytes = Buffer.byteLength(s, "utf8");
  if (bytes <= cap_bytes) return s;
  const marker = "\n\n…[截断 — 超过单条消息上限]";
  let out = "";
  for (const ch of s) {
    if (Buffer.byteLength(out + ch + marker, "utf8") > cap_bytes) break;
    out += ch;
  }
  return out + marker;
}

// A mention counts only on the author's own lines (§4.9: `>` blockquotes and email-quotation separators
// are other people's words — a `@bot` inside them does not trigger). The own-words rule itself is shared
// with the command parser — OwnLines in standby-commands.mjs, one implementation of 引文不算. The handle
// must END at a non-username character: `@bot` never matches `@bot2` (a mention is not a prefix).
function HasMentionActive_(body, username) {
  if (typeof username !== "string" || username === "") return false;
  const esc = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[^A-Za-z0-9_.-])@${esc}(?![A-Za-z0-9_.-])`);
  return OwnLines(String(body ?? "")).some((line) => re.test(line));
}

// The latest "assigned to @bot" system note — its author is the assigner (§4.9: the system note's author,
// not the issue's, is the person who acted). Requires the bot to still hold the issue.
function LatestAssignNote_(notes, bot) {
  let best = null;
  for (const n of notes) {
    if (!n.system || !/assigned to /i.test(n.body ?? "")) continue;
    if (bot == null || !String(n.body).includes(`@${bot.username}`)) continue;
    if (best == null || Date.parse(n.created_at) > Date.parse(best.created_at)) best = n;
  }
  return best;
}

// §4.9: unedited, or last-edited by the author. A missing editor record = never edited (the client
// passes the record through only when GitLab returned one).
function NoteVerified_(n) {
  if (n.system) return true;
  if (n.editor == null) return true;
  return n.editor.id === n.author_id;
}

export function CreateStandbyInbound({
  agent, // ValidateAgentConfig output — channel.gitlab is normalized (base_url, projects)
  caps, // the server's intake caps: { max_message_bytes, requests_per_person_per_day }
  paths, // AgentPaths
  log, // OpenStandbyLog — Append(batch, events)
  projection, // the fold — Get() / Apply()
  locks, // CreateRequestLocks — TryWithRequest
  approvals, // CreateApprovalService — Decide / DecideMemory, the command consumer's settlement surface
  make_client = null, // test seam: (base_url) => a gitlab client against a fake server
  now = () => new Date(),
  poll_every_ms = DEFAULT_POLL_MS,
} = {}) {
  if (approvals == null) throw new Error("standby inbound requires approvals (the command consumer's settlement surface)");
  const gitlab = agent?.channel?.gitlab ?? null;
  const st = { client: null, bot: null, bot_at_ms: 0, next_poll_ms: 0 };

  // The command consumer's authorization sets (§4.9 权限表, design lines 448-450): the owner decides
  // everything, the approvers decide approvals, the request's own requester withdraws/reopens theirs.
  // User ids are the immutable handle. The config normalizer emits number[] (standby-paths' ExternalIds_);
  // reading `.external_id` off these entries would silently produce an empty set (the M1 review's
  // config-shape pitfall, repeated).
  const owner_id = agent?.owner?.external_id ?? null;
  const approver_ids = new Set((agent?.approvers ?? []).filter((v) => v != null));

  function Client_() {
    if (st.client == null) {
      st.client = make_client != null
        ? make_client(gitlab.base_url)
        : CreateGitlabClient({ base_url: gitlab.base_url, token: ReadGitlabToken_(paths, agent) });
    }
    return st.client;
  }

  function Commit_(batch, events) {
    const r = log.Append(batch, events);
    if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
    return r;
  }

  // §4.3 批次键的内容辖域: the log dedupes batch keys across segments and across reboots — a snapshot
  // prunes them, keeping only the keys it believes can still replay. A key that repeats for a DIFFERENT
  // batch is a silently dropped batch (the append reports `skipped`, and no caller here acts on it), so
  // every key that can recur must name the batch's CONTENT: an equal key IS the same logical batch — the
  // one case a replay must skip. The inbound's real dedupe never relies on these keys (the marks and the
  // folded thread do, §4.3/§4.9): they only defuse the crash window where a batch landed but its caller
  // died before seeing it.
  function KeyTail_(events) {
    const ids = new Set();
    for (const e of events) {
      if (e.type === "external_number_seen" && typeof e.number === "string") ids.add(e.number);
      if (e.type === "person_message" && e.external_id != null) ids.add(String(e.external_id));
    }
    return [...ids].sort().join(",");
  }

  const seen = (project, kind, ref) => ({
    type: "external_number_seen",
    number: `p:${project}#${kind}:${ref}`,
    kind,
    at: now().toISOString(),
  });

  // A reply rides the ordinary outbox: scheduled + a notify intent, delivered at-least-once by the
  // channel's sender (m3-t4). The target (project/iid/thread) rides the notice body's JSON, and the
  // events are the SHARED NoticeEvents builder (standby-intents.mjs) — request_id stays null here, the
  // shape tolerates it by design.
  const notice_events = ({ kind, dedupe_key, body }) => NoticeEvents({
    new_notice_id: () => NewNoticeId(new Date(now())),
    paths,
    now: () => now().toISOString(),
    kind,
    urgency: "immediate",
    dedupe_key,
    body,
  });

  // A notice's posting target: the issue, threaded into the discussion of the comment it answers when
  // that comment has one (GraphQL's discussion id — the SHA, never a note id: the latter 404s on the
  // real instance). No discussion = a top-level comment; delivery still happens, only unthreaded.
  const TargetOf_ = (project, iid, discussion_id) => ({
    project,
    iid,
    ...(discussion_id != null && discussion_id !== "" ? { reply_to_discussion_id: String(discussion_id) } : {}),
  });

  // The issue body counts as its author's words only when the author is a listed person AND passes the
  // same project gate as their comments (§4.9: 名单 + Developer 及以上 — the body is no exception).
  async function BodyUsable_(client, project, full, trusted) {
    if (full.description == null || full.description.trim() === "") return false;
    if (full.author?.id == null || !trusted.has(full.author.id)) return false;
    if (full.editor != null && full.editor.id !== full.author.id) return false;
    return GatePasses_(client, project, full.author.id, trusted);
  }

  function FindRequest_(p, project, iid) {
    return Object.values(p.requests).find((r) => r.origin?.channel === "gitlab" && r.origin.project === project && r.origin.iid === iid) ?? null;
  }

  // One normalizer for calendar-day compares: the projection's opened_at is whatever the log's clock
  // produced (a Date or an ISO string), and the wall clock here is a Date — both sides go through it.
  function DayOf_(v) {
    const t = new Date(v);
    return Number.isNaN(t.getTime()) ? String(v) : t.toISOString().slice(0, 10);
  }

  function OverDailyCap_(p, person, today) {
    const mine = Object.values(p.requests).filter((r) => r.author === person && DayOf_(r.opened_at) === today).length;
    return mine >= caps.requests_per_person_per_day;
  }

  // The triggerer's own verified comments, oldest first — the full thread, not just this window: at
  // open time the requirement absorbs everything the triggerer said on the issue so far.
  async function RequireParts_(client, project, full, trigger_person, notes, trusted) {
    const parts = [];
    if (await BodyUsable_(client, project, full, trusted)) {
      parts.push(`[issue #${full.iid} 正文(@${full.author.username})]\n${Truncate_(full.description, caps.max_message_bytes)}`);
    }
    for (const n of notes) {
      if (n.system || n.author_id !== trigger_person || !NoteVerified_(n)) continue;
      if (LooksLikeCommand(n.body)) continue; // a command attempt is never words (§4.9)
      // 引文不算 (§4.9): a quoted block is other people's text — it must not enter the requirement under
      // the triggerer's name. The mention rule already reads only the own lines; the requirement text
      // follows the same rule (a comment that was nothing but a quote contributes nothing).
      const own = OwnLines(n.body ?? "").join("\n").trim();
      if (own === "") continue;
      parts.push(`[评论 #${n.id}(@${n.author_username})]\n${Truncate_(own, caps.max_message_bytes)}`);
    }
    return parts;
  }

  // One gate-passing person's role in the project (§4.9: 名单 + Developer 及以上, in one query — the
  // client caches it 10 minutes, 404 non-members included).
  async function GatePasses_(client, project, person, trusted) {
    if (!trusted.has(person)) return false;
    const role = await client.MemberRole({ project, user_id: person });
    return role != null && role >= DEVELOPER_LEVEL;
  }

  // The command gate (§4.9 权限表): approvers act through the channel only — the table lists them as
  // configured people, not as project Developers — so a listed approver passes without the role query;
  // everyone else needs the words' gate (listed + Developer+). The settlement itself still enforces
  // who may approve / confirm / withdraw / reopen.
  async function GatePassesCommand_(client, project, person, trusted) {
    if (approver_ids.has(person)) return true;
    if (!trusted.has(person)) return false;
    return GatePasses_(client, project, person, trusted);
  }

  // ---- the command consumer (m3-t9, §4.9) -----------------------------------------------------------------
  //
  // The only reader of command attempts. Candidates = the notices the bot's own comments ON THIS ISSUE
  // claim through their sb-notices markers, whose delivery record points back at that very comment: the
  // posted text is the notice's current text (the parser compares it against the sender's recorded
  // text_hash — 正文哈希与发件箱一致), and scoping by the marker is scoping by the issue (the sender
  // posts one target per comment, merges only rows of the same target). The gates are the words' gates
  // (名单 + unedited-by-others + Developer), then the parser verifies the two-sided link, then the
  // settlement acts. Settlement first, audit second: the audit batch carries the seen-mark + the
  // command_processed row + the ack notice, the settlement commits in its own batch — a crash between
  // them re-offers the note, and the settlements answer idempotently (Decide's already-*, the withdrawn
  // flag, reopen's terminal check). A busy settlement is a clean skip: nothing lands, the note re-offers.

  // Stable rejection reasons → the one-line Chinese answer posted on the thread. Parse rejections share
  // the parser's reason codes; settlement rejections use this module's own (not-approver, no-request, …).
  const REJECT_REPLIES = {
    "unknown-hash": "找不到哈希对应的已送达通知，命令未执行。请复制通知里的那一行命令原文。",
    "ambiguous-hash": "这个哈希命中多条通知，无法确定是哪一条，命令未执行。",
    "not-in-discussion": "命令必须作为通知的回复、发在通知之后，命令未执行。",
    "notice-gone": "对应的通知已不存在（可能被删除），无法核对，命令未执行。",
    "notice-edited": "对应的通知被编辑过，无法核对，命令未执行。",
    "notice-unverifiable": "对应的通知是旧格式（缺正文哈希记录），无法核对，命令未执行。",
    "notice-changed": "对应的通知与发出时不一致，无法核对，命令未执行。",
    "extra-tokens": "/withdraw 和 /reopen 只接受一个哈希，命令未执行。",
    "missing-choice": "缺少选项（如 /approve <哈希> approve），命令未执行。",
    "bad-params-json": "参数必须是一个 JSON 对象（或省略），命令未执行。",
    "not-a-command": "不是可执行的命令（语法见通知正文里的示例），未执行。",
    quoted: "命令里混入了引用或多余空行（须整行一封），命令未执行。",
    edited: "命令评论被编辑过——命令必须是未编辑的一整行，命令未执行。",
    "not-approver": "只有主人和审批人能批准——你没有权限，命令未执行。",
    "not-owner": "只有主人能确认记忆——你没有权限，命令未执行。",
    "not-owner-or-requester": "只有主人和提需求的人能撤回或重开这条需求——你没有权限，命令未执行。",
    "no-request": "绑定的需求不存在（可能已被清理），命令未执行。",
    "no-request-binding": "这条通知不绑定需求，/approve 无法执行（记忆确认请用 /confirm）。",
    "approval-gone": "对应的审批或记忆确认已不存在（可能已被撤销或处理），命令未执行。",
    "request-ended": "需求已结束，不能再撤回。",
    "bad-choice": "没有这个选项，命令未执行。",
    "bad-params": "参数与所选选项不符，命令未执行。",
    stale: "审批已过时，命令未执行。",
    unsupported: "命令未执行（结果无法识别）。",
  };

  const AckOf_ = (reason, settled) => {
    let text = REJECT_REPLIES[reason] ?? "命令未执行。";
    // Every interpolated piece below is escaped: the ack posts verbatim through Section_'s body.text branch
    // (§4.9), so anything that is not a server constant — an approval's offered choices, a request's state,
    // form-one's escalation reason — must not be able to carry markdown or a line-leading command glyph.
    if (reason === "bad-choice" && Array.isArray(settled?.offered) && settled.offered.length > 0) {
      text = `没有这个选项（可选: ${EscapeBlock(settled.offered.map((c) => String(c)).join(" / "))}），命令未执行。`;
    }
    if (reason === "request-ended" && typeof settled?.state === "string") text = `需求已结束（${EscapeBlock(settled.state)}），不能再撤回。`;
    if (reason === "stale" && typeof settled?.reason === "string" && settled.reason !== "") {
      // The producers (standby-approvals' Decide and DecideMemory) answer `{ outcome: "stale", reason }` —
      // reading `detail` here silently dropped the reason on EVERY stale ack. The reason is not always a
      // server constant either: form-one's escalation text rides it, so it is escaped as plain text before
      // it joins the reply (§4.9's rendering rule — the ack posts verbatim, through Section_'s body.text).
      text = `审批已过时（${EscapeBlock(settled.reason.slice(0, 160))}），命令未执行。`;
    }
    return text;
  };

  function Candidates_(notes, p) {
    const rows = [];
    for (const n of notes) {
      if (n.system || n.author_id !== st.bot.id) continue;
      const ids = MarkerIds(n.body);
      if (ids.length === 0) continue;
      for (const id of ids) {
        const row = p.outbox?.[id];
        if (row == null || row.delivered !== true || row.delivered_at == null) continue;
        // The delivery record must point at THIS comment — a row whose recorded post is gone from the
        // thread (deleted, or never recorded) is unverifiable here: its hash simply will not match.
        if (String(row.external_ref ?? "") !== String(n.id)) continue;
        rows.push({
          notice_id: id,
          request_id: row.request_id ?? null,
          kind: row.kind,
          short_hash: ShortHashOf(row.body_hash),
          delivered: { at: row.delivered_at, text_hash: row.text_hash ?? null },
          // The notice comment's current text, its edit record, and the discussion it lives in — the
          // parser requires the command to be a reply in exactly this discussion (§4.9).
          notice_note: { editor: n.editor ?? null, body: n.body, discussion_id: n.discussion_id ?? null },
        });
      }
    }
    return rows;
  }

  // The notice's stored body JSON (the outbox row's blob): an approval notice names its approval there.
  // Unreadable = null = the settlement answers "approval-gone", never a throw (next to the dedupe fold).
  function NoticeBody_(notice_id, p) {
    const h = p?.outbox?.[notice_id]?.body_hash;
    if (typeof h !== "string" || h === "") return null;
    try {
      const blob = ReadBlob(paths, h, { max_bytes: 64 * 1024 });
      if (blob == null || blob.truncated) return null;
      const parsed = JSON.parse(blob.text);
      return parsed != null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  // The approvals service's outcome map → the consumer's answer. `decided` and `already-*` are executed
  // (the settled machinery notifies on its own — no ack); `busy` (a held lock, nothing landed anywhere)
  // is a skip: the note must re-offer.
  function SettleAnswer_(family, settled) {
    switch (settled.outcome) {
      case "decided":
        return { result: "executed", reason: null, ack: null };
      case "busy":
        return { skip: true };
      case "missing":
        return { result: "rejected", reason: "approval-gone", ack: AckOf_("approval-gone", settled) };
      case "no-request":
        return { result: "rejected", reason: "no-request-binding", ack: AckOf_("no-request-binding", settled) };
      case "bad-choice":
        return { result: "rejected", reason: "bad-choice", ack: AckOf_("bad-choice", settled) };
      case "bad-params":
        return { result: "rejected", reason: "bad-params", ack: AckOf_("bad-params", settled) };
      case "stale":
        return { result: "rejected", reason: "stale", ack: AckOf_("stale", settled) };
      default:
        if (String(settled.outcome ?? "").startsWith("already-")) return { result: "executed", reason: "already", ack: null };
        return { result: "rejected", reason: "unsupported", ack: AckOf_("unsupported", settled) };
    }
  }

  // The settlement: what a parsed, intact command DOES. Approve/confirm go through the approvals service
  // (it holds the binding re-verify and its own lock/batch discipline); withdraw/reopen mirror the API's
  // withdraw route (withdrawn + a cancel round on a live task, under the request lock) and the reopen
  // fold (terminal-only). Returns {result, reason, ack} or {skip}. Nothing here throws for a wrong input.
  async function SettleCommand_(cmd, notice_row) {
    if (cmd.family === "approve" || cmd.family === "confirm") {
      const keeper = cmd.family === "approve" ? cmd.author === owner_id || approver_ids.has(cmd.author) : cmd.author === owner_id;
      if (!keeper) {
        const reason = cmd.family === "approve" ? "not-approver" : "not-owner";
        return { result: "rejected", reason, ack: AckOf_(reason, null) };
      }
      const approval_id = notice_row?.approval_id ?? null;
      const settled = cmd.family === "approve"
        ? await approvals.Decide(approval_id, { choice: cmd.choice, params: cmd.params, by: cmd.author })
        : approvals.DecideMemory(approval_id, { choice: cmd.choice, by: cmd.author });
      return SettleAnswer_(cmd.family, settled);
    }

    // withdraw / reopen: the notice names the request; only the owner or the request's own requester may
    // move it (the same table the API speaks).
    const p0 = projection.Get();
    const r = cmd.request_id != null ? p0.requests[cmd.request_id] ?? null : null;
    if (r == null) return { result: "rejected", reason: "no-request", ack: AckOf_("no-request", null) };
    if (cmd.author !== owner_id && cmd.author !== r.author) {
      return { result: "rejected", reason: "not-owner-or-requester", ack: AckOf_("not-owner-or-requester", null) };
    }
    const request_id = r.request_id;
    const out = await locks.TryWithRequest(request_id, () => {
      const p = projection.Get();
      const r2 = p.requests[request_id];
      if (r2 == null) return { result: "rejected", reason: "no-request", ack: AckOf_("no-request", null) };
      if (cmd.family === "withdraw") {
        if (r2.withdrawn === true) return { result: "executed", reason: "already-withdrawn", ack: null }; // the answer already ran
        if (TERMINAL_(r2.state)) {
          return { result: "rejected", reason: "request-ended", ack: AckOf_("request-ended", { state: r2.state }) };
        }
        // The API route's withdraw, verbatim (§4.4: withdrawn first, a live task's cancel round in the
        // same batch — the fold's 已结束需求 + 活任务 shape). The batch key and the round's key carry the
        // NOTE id, never the bare request id: the log dedupes batch keys forever, and a reopened request
        // withdraws again — a frozen `gitlab:withdraw:<id>` key would silently drop the second withdrawal
        // while the reply says it happened (and its cancel round would silently never record).
        const events = [{ type: "request_withdrawn", request_id, by: cmd.author }];
        if (r2.current_task != null && r2.cancel == null) {
          events.push(...CancelRoundEvents({ p, r: r2, task_id: r2.current_task.task_id, direction: "cancelled", key: `withdraw:${request_id}:${cmd.note_id}`, paths }));
        }
        Commit_(`gitlab:withdraw:${request_id}:${cmd.note_id}`, events);
        return { result: "executed", reason: null, ack: "已撤回，这条需求已取消。" };
      }
      // reopen: the fold accepts terminal states only — an already-open request is the idempotent answer.
      if (!TERMINAL_(r2.state)) return { result: "executed", reason: "already-open", ack: null };
      Commit_(`gitlab:reopen:${request_id}:${cmd.note_id}`, [ // the note scopes the batch, like the withdraw above
        { type: "request_reopened", request_id, by: cmd.author, note: `gitlab 评论 ${cmd.note_id}` },
      ]);
      return { result: "executed", reason: null, ack: "已重开，这条需求回到待处理。" };
    });
    return out ?? { skip: true }; // a held lock: nothing landed, the note re-offers next sweep
  }

  // The consumer's audit batch — under the request lock when a request is known (the same discipline the
  // messages use; a held lock is a clean skip), the log's own atomicity otherwise. The result is the
  // caller's settle signal: `undefined` = a held lock skipped the batch, nothing landed, the note re-offers.
  function CommitCommand_(request_id, batch, events) {
    if (request_id == null) return Commit_(batch, events);
    return locks.TryWithRequest(request_id, () => Commit_(batch, events));
  }

  // One issue's command phase, after the words settle. Rules (each covered by a test):
  //   * only when something here could be commanded — a request that already existed BEFORE this window,
  //     or a candidate notice. Anything else keeps the m3-t2 silence (a shaped note on a requestless,
  //     notice-less issue produces no events: it never triggered and never became words, and a request
  //     opened this same window has nothing delivered to answer yet).
  //   * the attempts move through the same gates as the words; a barred attempt keeps the legacy
  //     disposal — seen-mark on an open request, nothing on a bare issue.
  //   * a parsed command's settlement answers {skip} on a busy outcome ONLY — every other terminal answer
  //     (executed or rejected) lands the audit batch, so the note never re-offers.
  async function HandleIssueCommands_(client, project, issue, notes, from_ms, trusted, p0, existing, out) {
    const attempts = notes.filter(
      (n) => !n.system && n.author_id !== st.bot.id && Date.parse(n.created_at) >= from_ms - SKEW_MS && LooksLikeCommand(n.body),
    );
    if (attempts.length === 0) return false;
    const candidates = Candidates_(notes, p0);
    if (existing == null && candidates.length === 0) return false; // nothing to command: legacy silence
    const bot = { id: st.bot?.id ?? null, username: st.bot?.username ?? null };
    let unsettled = false;
    for (const n of attempts) {
      const num = seen(project, "message", `n:${n.id}`);
      if (p0.external_numbers.has(num.number)) continue;
      if (!NoteVerified_(n) || !(await GatePassesCommand_(client, project, n.author_id, trusted))) {
        if (existing != null) Commit_(`gitlab:${project}:${issue.iid}:cmd:${n.id}`, [num]); // legacy: silent mark
        continue;
      }
      const parsed = ParseCommandNote(n, { issue_iid: issue.iid, bot, notices: candidates });
      if (!parsed.ok) {
        const reason = parsed.shaped ? parsed.reason : "not-a-command";
        const ack = AckOf_(reason, null);
        const events = [
          num,
          {
            type: "command_processed",
            ref: `${project}#${issue.iid}:n${n.id}`,
            family: CommandVerbOf(n.body) ?? "approve",
            by: n.author_id,
            result: "rejected",
            reason,
            at: now().toISOString(),
          },
          ...notice_events({
            kind: "command_ack",
            dedupe_key: `command-ack:${project}:${issue.iid}:n${n.id}`,
            body: { text: ack, target: TargetOf_(project, issue.iid, n.discussion_id) },
          }),
        ];
        const committed = await CommitCommand_(existing?.request_id ?? null, `gitlab:${project}:${issue.iid}:cmd:${n.id}`, events);
        if (committed === undefined) unsettled = true; // a held lock: the ack batch did not land
        out.commands += 1;
        continue;
      }
      const cmd = parsed.command;
      const settled = await SettleCommand_(cmd, NoticeBody_(cmd.notice_id, p0));
      if (settled.skip) {
        unsettled = true; // busy: the note re-offers, nothing landed
        continue;
      }
      const events = [
        num,
        {
          type: "command_processed",
          ref: `${project}#${issue.iid}:n${n.id}`,
          family: cmd.family,
          by: n.author_id,
          result: settled.result,
          ...(settled.reason != null ? { reason: settled.reason } : {}),
          ...(cmd.request_id != null ? { request_id: cmd.request_id } : {}),
          at: now().toISOString(),
        },
        ...(settled.ack != null
          ? notice_events({
              kind: "command_ack",
              dedupe_key: `command-ack:${project}:${issue.iid}:n${n.id}`,
              body: { text: settled.ack, target: TargetOf_(project, issue.iid, n.discussion_id) },
            })
          : []),
      ];
      const committed = await CommitCommand_(cmd.request_id ?? existing?.request_id ?? null, `gitlab:${project}:${issue.iid}:cmd:${n.id}`, events);
      if (committed === undefined) unsettled = true; // a held lock: the audit batch did not land
      out.commands += 1;
    }
    return unsettled;
  }

  async function HandleIssue_(client, project, issue, from_ms, trusted, p, out) {
    const full = await client.Issue({ project, issue_iid: issue.iid }); // description + editor record + title
    const notes = await client.Notes({ project, issue_iid: issue.iid });
    // Captured BEFORE the words phase: the projection is the live object (Apply mutates in place), so only
    // a pre-read pins "this request existed before this window". A request opened this very window does
    // not count for the consumer — commands on it have nothing delivered to answer (the m3-t2 silence,
    // pinned by a test) and stay unmarked; the next sweep re-offers them once a notice is there.
    const pre_existing = FindRequest_(p, project, issue.iid);
    const words_held = await HandleIssueWords_(client, project, issue, full, notes, from_ms, trusted, p, out);
    const cmds_held = await HandleIssueCommands_(client, project, issue, notes, from_ms, trusted, p, pre_existing, out);
    // unsettled = a held request lock (or a busy settlement) left at least one note unprocessed this
    // window: the cursor must not pass this issue — it re-offers next poll (§4.9 「拿不到锁就跳过」).
    return { unsettled: words_held === true || cmds_held === true };
  }

  async function HandleIssueWords_(client, project, issue, full, notes, from_ms, trusted, p, out) {
    const existing = FindRequest_(p, project, issue.iid);
    const bot = st.bot;
    const events = [];

    const fresh = notes.filter((n) => Date.parse(n.created_at) >= from_ms - SKEW_MS);
    const assign_note = (full.assignees ?? []).some((a) => a.id === bot.id) ? LatestAssignNote_(notes, bot) : null;

    if (existing != null) {
      // ---- an open request: fresh verified words are messages; a fresh mention re-triggers --------
      for (const n of fresh) {
        if (n.system || n.author_id === bot.id) continue;
        const num = seen(project, "message", `n:${n.id}`);
        if (p.external_numbers.has(num.number)) continue;
        if (LooksLikeCommand(n.body)) continue; // attempts go to the consumer only (§4.9) — never messages
        if (!trusted.has(n.author_id) || !NoteVerified_(n)) { events.push(num); continue; }
        if (!(await GatePasses_(client, project, n.author_id, trusted))) { events.push(num); continue; }
        const text = Truncate_(n.body ?? "", caps.max_message_bytes);
        events.push(
          num,
          { type: "person_message", request_id: existing.request_id, author: n.author_id, text: WriteBlob(paths, text), external_id: String(n.id) },
        );
        out.messages += 1;
        if (HasMentionActive_(n.body, bot.username)) {
          events.push({ type: "trigger_fired", trigger_id: `gitlab:${project}#${issue.iid}:n${n.id}`, request_id: existing.request_id, kind: "person_message", note: text.slice(0, 120), external_ref: `n${n.id}`, at: now().toISOString() });
        }
      }
      // A fresh assignment to the bot on an open request: observed, not a message (the assigner added no
      // words — the assignment note's own body is a system sentence).
      if (assign_note != null && Date.parse(assign_note.created_at) >= from_ms - SKEW_MS) {
        const num = seen(project, "trigger", `assign:n${assign_note.id}`);
        if (!p.external_numbers.has(num.number)) events.push(num);
      }
      if (events.length === 0) return false;
      // Under the request's lock: a held lock is a clean skip — nothing landed, the markers did not land,
      // the next sweep re-offers. The key carries the batch's content (the ids it folds): `:msg` recurs
      // every window with different content, and the dedupe above is forever — a bare per-issue key would
      // drop every window after the first.
      const committed = await locks.TryWithRequest(existing.request_id, () => Commit_(`gitlab:${project}:${issue.iid}:msg:${KeyTail_(events)}`, events));
      return committed === undefined; // held: the window must not pass this batch — it re-offers next poll
    }

    // ---- no request yet: a trigger + usable words open one -----------------------------------------
    // The assignment trigger is STANDING while the bot holds the issue: it has no number until the
    // request opens (or never) — a gate that fails today may pass tomorrow (a promotion), and words
    // that arrive later must still find the trigger alive. Gate-passing words are never seen-marked
    // here: they ride the open batch or stay.
    let trigger = null; // { person, username, ref, num, at_ms }
    if (assign_note != null) {
      if (await GatePasses_(client, project, assign_note.author_id, trusted)) {
        trigger = { person: assign_note.author_id, username: assign_note.author_username, ref: `assign:n${assign_note.id}`, at_ms: Date.parse(assign_note.created_at), num: null, discussion_id: assign_note.discussion_id ?? null };
      }
    }
    for (const n of fresh) {
      if (n.system || n.author_id === bot.id) continue;
      // A comment that opens as a command is a command attempt: it never triggers and never becomes
      // words, valid or not — the command consumer (m3-t9) is the only reader (§4.9). It stays unmarked
      // here, like passing non-mentions: nothing below ever produces an event for it.
      if (LooksLikeCommand(n.body)) continue;
      // One gate check per note (trust + unedited + project role). A passing mention is a trigger
      // CANDIDATE (last mention in the window wins); passing non-mentions stay unmarked — they ride the
      // open batch as bystander messages or are never part of anything. Barred words (outside the list,
      // edited by someone else, or a person gate that failed) are decided THIS window and marked.
      const pass = trusted.has(n.author_id) && NoteVerified_(n) && (await GatePasses_(client, project, n.author_id, trusted));
      if (pass && HasMentionActive_(n.body, bot.username)) {
        trigger = { person: n.author_id, username: n.author_username, ref: `n${n.id}`, at_ms: Date.parse(n.created_at), num: seen(project, "message", `n:${n.id}`), discussion_id: n.discussion_id ?? null };
        continue;
      }
      if (!pass) {
        const num = seen(project, "message", `n:${n.id}`);
        if (!p.external_numbers.has(num.number)) events.push(num);
      }
    }
    if (trigger == null) {
      if (events.length === 0) return false;
      Commit_(`gitlab:${project}:${issue.iid}:skip:${KeyTail_(events)}`, events);
      out.skipped += events.filter((e) => e.type === "external_number_seen").length;
      return false;
    }

    const parts = await RequireParts_(client, project, full, trigger.person, notes, trusted);
    if (parts.length === 0) {
      // Assignment-only trigger, no requirement words anywhere: ask once, per issue, via the outbox.
      const num = `p:${project}#notice:ask-text:${issue.iid}`;
      if (!p.external_numbers.has(num)) {
        Commit_(`gitlab:${project}:${issue.iid}:ask`, [{ type: "external_number_seen", number: num, kind: "notice", at: now().toISOString() }, ...notice_events({
          kind: "clarify",
          dedupe_key: num,
          body: { text: `@${EscapeBlock(String(trigger.username ?? "author"))} 请在评论里写明需求，或引用正文。`, target: TargetOf_(project, issue.iid, trigger.discussion_id) },
        })]);
        out.notices += 1;
      }
      if (events.length === 0) return false;
      Commit_(`gitlab:${project}:${issue.iid}:skip:${KeyTail_(events)}`, events);
      return false;
    }

    // The daily cap (§4.16, the API route's sibling): a no is a notice, the standing trigger stays, the
    // person can come back tomorrow.
    const today = DayOf_(now());
    if (OverDailyCap_(p, trigger.person, today)) {
      const num = `p:${project}#notice:daily-cap:${issue.iid}`;
      if (!p.external_numbers.has(num)) {
        Commit_(`gitlab:${project}:${issue.iid}:cap`, [{ type: "external_number_seen", number: num, kind: "notice", at: now().toISOString() }, ...notice_events({
          kind: "daily_cap",
          dedupe_key: num,
          body: { text: `@${EscapeBlock(String(trigger.username ?? "author"))} 今天的需求已达上限（${caps.requests_per_person_per_day} 条/天），明天再来。`, target: TargetOf_(project, issue.iid, trigger.discussion_id) },
        })]);
        out.notices += 1;
      }
      if (events.length === 0) return false;
      Commit_(`gitlab:${project}:${issue.iid}:skip:${KeyTail_(events)}`, events);
      return false;
    }

    // Open. The triggerer's comments (this window or any earlier) are absorbed into the requirement —
    // their words stay theirs, see RequireParts_; everyone else's gate-passing comments become messages
    // on the brand-new request, however old, in the same batch.
    const request_id = NewRequestId(new Date(now()));
    const display_title = full.title || `issue #${issue.iid}`; // ShortText: non-empty, ≤ 500 chars
    events.push({
      type: "request_opened",
      request_id,
      title: Truncate_(display_title, 500),
      author: trigger.person,
      source: "gitlab",
      origin: { channel: "gitlab", project, iid: issue.iid, web_url: full.web_url ?? null, trigger_note_id: trigger.ref },
      requirement: WriteBlob(paths, parts.join("\n\n")),
    });
    events.push({ type: "trigger_fired", trigger_id: `gitlab:${project}#${issue.iid}:${trigger.ref}`, request_id, kind: "request_new", note: Truncate_(display_title, 500), external_ref: trigger.ref, at: now().toISOString() });
    if (trigger.num != null && !p.external_numbers.has(trigger.num.number)) events.push(trigger.num);
    for (const n of notes) {
      if (n.system || n.author_id === bot.id || n.author_id === trigger.person) continue;
      if (LooksLikeCommand(n.body)) continue; // attempts never become messages (§4.9)
      const num = seen(project, "message", `n:${n.id}`);
      if (p.external_numbers.has(num.number)) continue;
      if (!trusted.has(n.author_id) || !NoteVerified_(n)) continue;
      if (!(await GatePasses_(client, project, n.author_id, trusted))) continue;
      events.push(num, { type: "person_message", request_id, author: n.author_id, text: WriteBlob(paths, Truncate_(n.body ?? "", caps.max_message_bytes)), external_id: String(n.id) });
      out.messages += 1;
    }
    Commit_(`gitlab:${project}:${issue.iid}:open`, events);
    out.opened += 1;
    return false;
  }

  async function PollProject_(client, project, trusted, p, out) {
    const cursors = p.channel.gitlab.cursors;
    const from_ms = cursors[project] != null ? Date.parse(cursors[project]) : null;
    if (from_ms == null) {
      // First poll: plant the cursor at now — the bot's lifetime starts here, nothing historical floods in.
      Commit_(`gitlab:${project}:cursor:init`, [{ type: "inbound_cursor", project, after: now().toISOString() }]);
      return;
    }
    // GitLab's issues list default order is created_at desc — NOT the order this fold needs. Process the
    // candidates in updated_at ASCENDING order locally: the loop breaks at the first unsettled issue, so
    // every settled mark before it is ≤ that issue's updated_at and the cursor can never be pushed past a
    // skipped issue's comments (a created-later issue with an earlier bump would do exactly that).
    const candidates = (await client.IssuesRecent({ project, after: new Date(from_ms - SKEW_MS) }))
      .slice()
      .sort((a, b) => ((Date.parse(a.updated_at) || 0) - (Date.parse(b.updated_at) || 0)) || (Number(a.iid) - Number(b.iid)));
    // The cursor advances to the last FULLY SETTLED candidate's mark. A held request lock (words or a
    // command batch) and an over-busy settlement are clean skips — nothing landed, no marks — and the
    // skipped note re-offers next poll; passing it now would lose it (the next window would start past it).
    // The window stops before the unsettled issue, the later candidates wait too (they re-offer
    // idempotently, the marks and the folded thread guard them).
    let settled_hi = from_ms;
    const faults = projection.Get().inbound_faults ?? new Map();
    const pending_faults = [];
    for (const issue of candidates) {
      const t = Date.parse(issue.updated_at);
      const fault_key = `${project}\u0000${issue.iid}\u0000${issue.updated_at ?? ""}`;
      // Already past the retry budget for THIS mark: step over it without spending another read. The
      // SKEW_MS overlap keeps boundary issues inside the window for a poll or two after the cursor moves,
      // so without this check a poisoned issue would be re-read (and re-failed) forever — bounded retries
      // would turn into unbounded ones under a different name.
      if ((faults.get(fault_key)?.attempts ?? 0) >= INBOUND_ISSUE_GIVE_UP) {
        if (Number.isFinite(t) && t > settled_hi) settled_hi = t;
        continue;
      }
      let r = { unsettled: false };
      try {
        r = await HandleIssue_(client, project, issue, from_ms, trusted, projection.Get(), out);
      } catch (e) {
        // One issue's failure never kills the poll (同扫不连累). The window stays un-advanced for the whole
        // project and the issue re-offers — but a DETERMINISTIC failure (GraphQL 404, revoked permission, a
        // payload shape the client rejects) throws identically on every sweep, so a plain re-offer would
        // starve every later issue in the project forever. The tally is durable (inbound_issue_fault) and
        // past INBOUND_ISSUE_GIVE_UP the poll steps over it like a settled issue: the cursor advances, the
        // row survives as the record the owner acts on, and the next edit of the issue (a new updated_at
        // mark) starts a fresh budget. Bounded in both directions — bounded retries, bounded skip.
        // The channel-level health row is the sweep's PER-POLL report (standby-loader wires it) — a
        // per-issue failure stays here, in the summary, where one project's 403 cannot drag the channel down.
        const error = String(e?.message ?? e).slice(0, 120);
        const attempts = (faults.get(fault_key)?.attempts ?? 0) + 1;
        out.failed.push({ project, iid: issue.iid, error, attempts });
        pending_faults.push({ type: "inbound_issue_fault", project, iid: String(issue.iid), at: issue.updated_at ?? new Date(t).toISOString(), attempts, error });
        if (attempts >= INBOUND_ISSUE_GIVE_UP) {
          // Past the budget: step over it. The fault row and the cursor advance ride separate batches below,
          // but both land before the next poll reads the window — a crash between them re-faults (idempotent
          // attempt counting) rather than silently swallowing the skip.
          if (Number.isFinite(t) && t > settled_hi) settled_hi = t;
          continue; // the rest of the window is not starved by a poisoned issue
        }
        break; // still inside the retry budget: the window holds, this issue re-offers next sweep
      }
      if (r.unsettled === true) break;
      // The issue settled: its retry budget is spent, and a later window (a new edit) starts clean. Deleting
      // is safe even when no tally exists — the map is the sweep's own bookkeeping, not an audit trail (the
      // inbound_issue_fault rows are the trail).
      faults.delete(fault_key);
      if (Number.isFinite(t) && t > settled_hi) settled_hi = t;
    }
    if (pending_faults.length > 0) {
      // Tally rows ride their own batch, keyed by the marks they name: a replay of the same failed window
      // produces the same key, which is the same logical batch (the crash window, not a second attempt).
      const tail = pending_faults.map((f) => `${f.iid}@${f.at}#${f.attempts}`).join(",");
      Commit_(`gitlab:${project}:faults:${tail}`, pending_faults);
      pending_faults.length = 0;
    }
    if (settled_hi > from_ms) {
      // The settled mark rides the key: a project advances once per window — many windows across its life —
      // and the dedupe is forever. A frozen per-project `:cursor` key would advance it exactly once and
      // then silently never again, leaving the fold at the planted cursor forever.
      Commit_(`gitlab:${project}:cursor:${settled_hi}`, [{ type: "inbound_cursor", project, after: new Date(settled_hi).toISOString() }]);
    }
  }

  async function PollOnce() {
    const out = { polled: true, projects: 0, opened: 0, messages: 0, notices: 0, commands: 0, skipped: 0, failed: [] };
    if (gitlab == null || gitlab.projects.length === 0) return { ...out, polled: false };
    const now_ms = now().getTime();
    if (now_ms < st.next_poll_ms) return { ...out, polled: false };
    st.next_poll_ms = now_ms + poll_every_ms;
    const client = Client_();
    if (st.bot == null || now_ms - st.bot_at_ms >= BOT_CACHE_MS) {
      st.bot = await client.WhoAmI(); // the dedicated account (§4.9); a 401 surfaces here, the sweep reports it
      st.bot_at_ms = now_ms;
    }
    const trusted = new Set([agent.owner.external_id, ...agent.trusted_requesters].filter((v) => v != null));
    const p = projection.Get();
    for (const project of gitlab.projects) {
      out.projects += 1;
      try {
        await PollProject_(client, project, trusted, p, out);
      } catch (e) {
        out.failed.push({ project, error: String(e?.message ?? e).slice(0, 120) });
      }
    }
    return out;
  }

  return { PollOnce };
}