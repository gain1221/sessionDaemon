// web/server/services/standby-egress-text.mjs
//
// The TEXT half of the egress (split out of standby-gitlab-egress.mjs, review 811 #14: that file
// carried six kinds of job in one 771-line file — the pure string rules moved here, where they are
// testable without any git, token or client): the neutralization (§6.3), the markers the reader
// re-finds things by, the stale-delivery-claim dropping, and the builders that assemble the issue /
// MR / follow-up texts in the owner's name. Pure functions of their arguments — no I/O, no secrets.
//
// Every text written in the owner's name goes through the same three doors (the egress file's head
// note is the contract; this file is where it is enforced): Clean_ (standby-dispatch.mjs) strips
// HTML comments and invisible characters, Defuse_ breaks @mentions and closing keywords, and
// EscapeBlock (standby-outbound.mjs) escapes every line start so no quick action (/merge) ever runs.

import { Clean_ } from "./standby-dispatch.mjs";
import { EscapeBlock } from "./standby-outbound.mjs";

const MAX_COMMITS_LISTED = 50;
const OID_RE = /^[0-9a-f]{40,64}$/;

// ---- neutralization (§6.3) -------------------------------------------------------------------------------------------

// @handle anywhere that GitLab would read as a mention (not an e-mail's @) → ＠handle (U+FF20, the fullwidth at
// sign): visible, and never a mention, whatever markdown surrounds it — a code span is no defence (review fix: a
// line-start escape broke the span, an existing span was closed early by the wrap). The HTML entity forms of "@"
// decode to a mention in the rendered text, so they go the same way.
const MENTION_RE = /(^|[^A-Za-z0-9_])@(?=[A-Za-z0-9_])/g;
const AT_ENTITY_RE = /&(?:#0*64|#x0*40|commat);/gi;
// GitLab's closing pattern: a keyword, an optional colon, whitespace, an optional "issue"/"issues", then a reference
// (#12, group/p#12, an issue URL, a JIRA-style KEY-12). Any such keyword is backticked, which breaks the pattern; a
// keyword NOT followed by a reference ("Fix the button") is left alone.
const CLOSING_KEYWORD = String.raw`\b(close[sd]?|closing|fix(?:e[sd]|ing)?|resolve[sd]?|resolving|implement(?:s|ed|ing)?)`;
const CLOSING_TAIL = String.raw`:?\s+(?:issues?\s+)?(?:[A-Za-z0-9_./-]*#\d|https?:\/\/\S*\/issues\/\d|[A-Z][A-Z0-9_]+-\d)`;
const CLOSING_RE = new RegExp(CLOSING_KEYWORD + "(?=" + CLOSING_TAIL + ")", "gi");
const CLOSING_FULL_RE = new RegExp(CLOSING_KEYWORD + CLOSING_TAIL, "i");
/** Would this text close an issue on merge (GitLab's closing pattern)? — checked on the worker's commit messages. */
export const HasClosingReference = (text) => CLOSING_FULL_RE.test(String(text ?? ""));

function Defuse_(text) {
  return text
    .replace(AT_ENTITY_RE, "＠")
    .replace(MENTION_RE, (_m, pre) => pre + "＠")
    .replace(CLOSING_RE, (k) => "`" + k + "`");
  // No HTML comment reaches here: Clean_ strips them until none is left (an unterminated one to the end of the text),
  // so nothing hidden — and no forged marker — survives into the owner's text.
}

/** A block written in the owner's name: cleaned, defused, every line start escaped. */
export function NeutralizeBlock(text) {
  return EscapeBlock(Defuse_(Clean_(String(text ?? "")).text));
}

/** One line (a title): cleaned, newlines collapsed, defused, capped. */
export function NeutralizeInline(text, cap = 200) {
  const one = Clean_(String(text ?? "")).text.replace(/\s+/g, " ").trim();
  return Defuse_(one).slice(0, cap);
}

/**
 * The sha of EXACTLY `ref` in `git ls-remote` output, or null (review fix: ls-remote matches by suffix — a branch
 * named "a/refs/heads/sa/x" also answers for "refs/heads/sa/x").
 */
export function ExactRefSha(stdout, ref) {
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const [sha, name] = line.split("\t");
    if (name != null && name.trim() === ref && OID_RE.test(sha.trim())) return sha.trim();
  }
  return null;
}

export const WorkItemMarker = (work_item_id) => `<!-- sa:wi=${work_item_id} -->`;

const FOOTER = (work_item_id) => [
  "",
  "---",
  `由 sessionDae 个人助手代为开启（工作项 \`${work_item_id}\`）。合并与否由你决定。`,
  WorkItemMarker(work_item_id),
].join("\n");

// M4 (design §3.2): the note a follow-up's re-delivery leaves on the MR — what changed, in the owner's name, neutralized
// like every text the egress writes. Its marker names the delivered head, so a crash between posting and the ledger
// finds the note again instead of posting it twice; the M3 reader reads any sa: marker as the assistant's own.
export const FollowUpMarker = (work_item_id, head_sha) => `<!-- sa:wi=${work_item_id}:head=${head_sha} -->`;
const FOLLOW_UP_SOURCES = { person: "按评论", ci: "为修复流水线", approved: "经你批准" };

// M4 (real test): a session's summary is written BEFORE the delivery and often states its own delivery status ("已本地
// 提交 5380087，未推送", "未建 MR") — published on the MR after the push, that reads as a contradiction. Such clauses
// (split on Chinese/English clause punctuation) are dropped; nothing else of the summary changes. The session prompt
// asks for no status in the first place (standby-workitems) — this is the second layer.
const STALE_DELIVERY_RE = /(未|没有|尚未|并未|不)(推送|push|建\s*MR|开\s*MR|创建\s*MR|提\s*MR)|本地提交|已在本地提交|已提交到本地|committed locally|not (yet )?pushed|no MR (yet|was opened)/i;
export function DropStaleDeliveryClaims(text) {
  const s = String(text ?? "");
  const parts = s.split(/(?<=[。；;！!？?\n])|(?<=，)|(?<=,\s)|(?<=\.\s)/);
  const kept = [];
  let dropped = false;
  for (const p of parts) {
    if (STALE_DELIVERY_RE.test(p)) { dropped = true; continue; }
    // Where a clause went away between two English words, keep them apart ("tests; Verified", never "tests;Verified").
    if (dropped && kept.length > 0 && /[;.!?]$/.test(kept[kept.length - 1]) && /^[A-Za-z]/.test(p)) kept.push(" ");
    kept.push(p);
    dropped = false;
  }
  return kept.join("").replace(/[，,]\s*([。；;\n]|$)/g, "$1").replace(/^\s*[，,]\s*/, "").trim();
}

export function BuildFollowUpNote({ wi, report, commits, head_sha }) {
  const lines = [`${FOLLOW_UP_SOURCES[wi.follow_up?.source] ?? ""}接着修改，新的提交已推送到本分支。`];
  if (report?.summary) lines.push("", NeutralizeBlock(DropStaleDeliveryClaims(report.summary)));
  if (commits.length > 0) {
    lines.push("", "新增提交：", ...commits.slice(0, MAX_COMMITS_LISTED).map((c) => `- \`${c.sha.slice(0, 12)}\` ${NeutralizeInline(c.subject, 200)}`));
  }
  lines.push("", "---", `由 sessionDae 个人助手代为发表（工作项 \`${wi.work_item_id}\`）。`, FollowUpMarker(wi.work_item_id, head_sha));
  return lines.join("\n");
}

export function BuildIssueText({ wi, brief, request_title }) {
  return {
    title: NeutralizeInline(wi.title, 200),
    description: [
      `来自需求「${NeutralizeInline(request_title, 200)}」。`,
      "",
      NeutralizeBlock(brief),
      FOOTER(wi.work_item_id),
    ].join("\n"),
  };
}

export function BuildMrText({ wi, report, commits, issue_iid, request_title }) {
  const lines = [`来自需求「${NeutralizeInline(request_title, 200)}」的工作项：${NeutralizeInline(wi.title, 200)}`];
  if (report?.summary) lines.push("", NeutralizeBlock(DropStaleDeliveryClaims(report.summary)));
  if (Array.isArray(report?.needs_owner) && report.needs_owner.length > 0) {
    lines.push("", "需要你决定：", ...report.needs_owner.map((x) => `- ${NeutralizeInline(x, 300)}`));
  }
  if (commits.length > 0) {
    lines.push("", "提交：", ...commits.slice(0, MAX_COMMITS_LISTED).map((c) => `- \`${c.sha.slice(0, 12)}\` ${NeutralizeInline(c.subject, 200)}`));
    if (commits.length > MAX_COMMITS_LISTED) lines.push(`- ……共 ${commits.length} 个提交`);
  }
  // The ONE closing reference: the issue this same plan item opened.
  if (issue_iid != null) lines.push("", `Closes #${issue_iid}`);
  lines.push(FOOTER(wi.work_item_id));
  return { title: NeutralizeInline(wi.mr_title ?? wi.title, 200), description: lines.join("\n") };
}
