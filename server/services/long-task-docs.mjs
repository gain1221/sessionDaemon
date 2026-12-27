// web/server/services/long-task-docs.mjs
//
// The task's documents (spec §4.5): the contract and the plan, as the write and fix steps leave them in the scratch
// HOME's out/ — parsed, checked deterministically (the contract precheck: every AC says how it is verified, a command
// uses only the port the driver hands it), and the plan's units read off. Also the converter from ce-doc-review's
// non-interactive text to the gate's plan-review format (spec §4.8): the skill prints a fixed template, not JSON.
// Every parser here fails closed — what a document or a review says in a form the parser does not read is never
// dropped quietly: an AC, a unit or a verification line it cannot place becomes a precheck finding (the writer fixes
// the form); a review line it cannot place makes the review unreadable, which the gate retries (rule 2b). A review the
// driver cannot read is never a clean one.

const CONTRACT_SECTIONS = Object.freeze(["目标", "验收标准", "非目标", "约束"]);
// A command reaches a server it starts on the port the driver allocated (spec §4.2), never a fixed local one: that
// could be the user's own instance.
export const PORT_VAR = "LONG_TASK_PORT";
const LOCAL_HOST = String.raw`(?:localhost|127(?:\.\d{1,3}){1,3}|0\.0\.0\.0|\[::1?\]|::1)`;
// A fixed local port, however a command spells it: host:port (127.1:3000 too), `nc -z localhost 3000`, `--port 3000`,
// `PORT=3000` (LONG_TASK_PORT=3000 included: that overrides the allocated one).
const FIXED_PORT_RES = Object.freeze([
  new RegExp(String.raw`(?<![\w.-])${LOCAL_HOST}:(\d{1,5})(?!\d)`, "i"),
  new RegExp(String.raw`(?<![\w.-])${LOCAL_HOST}\s+(\d{1,5})(?![\w.])`, "i"),
  /--port(?:=|\s+)(\d{1,5})(?!\d)/i,
  /(?<![\w])[A-Z_]*PORT=(\d{1,5})(?!\d)/,
]);
const LOCAL_HOST_RE = new RegExp(String.raw`(?<![\w.-])${LOCAL_HOST}(?![\w-])`, "i");
const AC_ID_RE = /\bAC-\d+\b/g;

export class DocError extends Error {}

function Lines_(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
}

// A markdown heading: its depth and its text.
function Heading_(line) {
  const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
  return m ? { depth: m[1].length, text: m[2] } : null;
}

// "## 验收标准" or "## 约束（铁律、…）" → the section's leading name.
function SectionName_(text) {
  return text.replace(/[*_`]/g, "").replace(/[（(].*$/, "").trim();
}

// What a line says without its heading marks, list marker or leading bold: "- **AC-2** 空数组" → "AC-2 空数组".
function Bare_(line) {
  return line
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^(\*\*|__)(.+?)\1/, "$2")
    .trim();
}

const VERIFY_RE = /^(?:验证|verif(?:y|ication))\s*[:：]\s*(test|probe|manual)\b\s*(.*)$/i;
// The rules the driver applies itself. A pattern is a JS regex literal (an escaped slash inside it stays).
const MATCHES_RE = /(?:输出匹配|output matches)\s*\/((?:\\\/|[^/])+)\/([dgimsuyv]*)/i;
const CONTAINS_RE = /(?:输出(?:中)?包含|output contains)\s*[“"「`]([^”"」`]+)[”"」`]/i;
const EXIT_RE = /(?:退出码|exit(?:\s*code)?)\s*(?:为|是|=|:|：|is)?\s*(\d+)/i;

// `验证: test \`cmd\`，期望退出码 0` → { type, command, expect }. What the driver judges by itself: an exit code, the
// output containing a string, the output matching a pattern. Whatever the expectation says beyond those is said in
// words, and then the whole expectation also goes to a model (spec §4.6): no clause is dropped.
export function ParseVerification(raw) {
  const line = String(raw).trim();
  const m = VERIFY_RE.exec(line);
  if (!m) return null;
  const type = m[1].toLowerCase();
  const rest = m[2].trim();
  if (type === "manual") return { type, command: null, expect: { describe: rest || null }, raw: line };
  const cmd = /`([^`]+)`/.exec(rest);
  const after = cmd ? rest.slice(cmd.index + cmd[0].length) : rest;
  const ex = /(?:期望|expect(?:ed|s)?)\s*[:：]?\s*(.*)$/i.exec(after);
  const said = (ex ? ex[1] : after.replace(/^[\s，,；;:：]+/, "")).trim().replace(/[。.]$/, "");
  let left = said;
  // Delimited rules first: a pattern or a string may itself contain words like "退出码 1".
  const Take = (re) => {
    const x = re.exec(left);
    if (x) left = left.slice(0, x.index) + " " + left.slice(x.index + x[0].length);
    return x;
  };
  const matches = Take(MATCHES_RE);
  const contains = Take(CONTAINS_RE);
  const exit = Take(EXIT_RE);
  const expect = {};
  if (exit) expect.exit = Number(exit[1]);
  if (contains) expect.contains = contains[1];
  if (matches) {
    expect.matches = matches[1];
    if (matches[2]) expect.flags = matches[2];
  }
  const residue = left.replace(/\b(?:and|also|then)\b/gi, "").replace(/[\s，,；;。.、和与且并及]+/g, "");
  if (residue) expect.describe = said;
  else if (!exit && !contains && !matches && type === "test") expect.exit = 0;
  return { type, command: cmd ? cmd[1].trim() : null, expect, raw: line };
}

// The contract as the template of spec §4.5 lays it out: its sections, and each AC with its verification. An AC is a
// line of 验收标准 that starts with its ID — a list item, numbered or not, bold or not, or a sub-heading; a
// verification line belongs to the AC above it. What the parser could not place comes back too: the IDs the section
// names that are no AC of it (`unparsed`), and verification lines with no AC above them (`orphans`).
export function ParseContract(text) {
  const sections = new Set();
  const acs = [];
  const orphans = [];
  const mentioned = new Set();
  let section = null;
  let depth = 0;
  let ac = null;
  for (const line of Lines_(text)) {
    const h = Heading_(line);
    // Inside 验收标准 a deeper heading groups or names ACs; it does not end the section.
    if (h && h.depth >= 2 && !(section === "验收标准" && h.depth > depth)) {
      section = SectionName_(h.text);
      depth = h.depth;
      sections.add(section);
      ac = null;
      continue;
    }
    if (section !== "验收标准") continue;
    for (const x of line.matchAll(AC_ID_RE)) mentioned.add(x[0]);
    const bare = Bare_(line);
    if (!bare) continue;
    const head = /^(AC-\d+)\b[\s:：.、)\]】]*(.*)$/.exec(bare);
    if (head) {
      ac = { id: head[1], text: head[2].trim(), verification: null, verification_lines: [] };
      acs.push(ac);
      continue;
    }
    if (/^(?:验证|verif)/i.test(bare)) {
      if (!ac) {
        orphans.push(bare);
        continue;
      }
      ac.verification_lines.push(bare);
      ac.verification ??= ParseVerification(bare);
    }
  }
  const parsed = new Set(acs.map((a) => a.id));
  return { sections, acs, orphans, unparsed: [...mentioned].filter((id) => !parsed.has(id)) };
}

function Finding_(rule, id, severity, title, evidence, failure_scenario, section = "验收标准") {
  return {
    severity,
    category: "feasibility",
    title,
    anchor: { kind: "doc", section },
    claim: title,
    failure_scenario,
    evidence: [evidence],
    reviewers: ["long-task-precheck"],
    confidence: 100,
    trace: id && /^AC-\d+$/.test(id) ? [id] : [],
    fingerprint: `${rule}:${id ?? "-"}`,
  };
}

// The fixed local port a command names, or null.
function FixedPort_(command) {
  for (const re of FIXED_PORT_RES) {
    const m = re.exec(command);
    if (m) return m[1];
  }
  return null;
}

// The contract precheck (spec §4.5): deterministic, before any reviewer reads the contract, and again on the text
// that freezes. Normalized findings, with fingerprints so a re-raise is the same finding; blocking ones send the
// contract back to be fixed.
export function ContractPrecheck(text) {
  const { sections, acs, orphans, unparsed } = ParseContract(text);
  const out = [];
  for (const name of CONTRACT_SECTIONS) {
    if (!sections.has(name)) out.push(Finding_("contract-section", name, "P1", `契约缺少「${name}」一节`, `没有 ## ${name}`, `模板要求的「${name}」不在契约里，后续阶段无从依据。`, name));
  }
  if (acs.length === 0) out.push(Finding_("contract-no-ac", null, "P1", "契约没有任何验收标准", "## 验收标准 下没有 AC-n", "没有验收标准，任务无法判断何时完成。"));
  for (const id of unparsed) {
    out.push(Finding_("contract-unparsed-ac", id, "P1", `验收标准里的 ${id} 不是按格式写的一条标准`, id, `${id} 要单独成行、以编号开头（- ${id} <可观察的结果>），否则验收不会运行它。`));
  }
  for (const line of orphans) {
    out.push(Finding_("contract-orphan-verify", line.slice(0, 60), "P1", "有一条验证不属于任何验收标准", line, "验证要写在它所验证的那条 AC 下面，否则驱动层不知道它验证什么。"));
  }
  const seen = new Set();
  for (const ac of acs) {
    if (seen.has(ac.id)) out.push(Finding_("contract-dup-ac", ac.id, "P1", `${ac.id} 出现了不止一次`, ac.id, "同一编号指两条标准，验收与追溯都会错位。"));
    seen.add(ac.id);
    const v = ac.verification;
    if (ac.verification_lines.length > 1) {
      out.push(Finding_("contract-multi-verify", ac.id, "P1", `${ac.id} 写了不止一条验证`, ac.verification_lines.join(" / "), "每条验收标准只能有一种验证方式；要验证多件事，拆成多条 AC。"));
    }
    if (!v) {
      out.push(ac.verification_lines.length
        ? Finding_("contract-bad-verify", ac.id, "P1", `${ac.id} 的验证写法认不出`, ac.verification_lines[0], "验证要写成「验证: test|probe|manual …」，否则无法验收。")
        : Finding_("contract-no-verify", ac.id, "P1", `${ac.id} 没有写验证方式`, `${ac.id} ${ac.text}`, "每条验收标准必须写 test / probe / manual 之一，否则无法验收。"));
      continue;
    }
    if ((v.type === "test" || v.type === "probe") && !v.command) {
      out.push(Finding_("contract-no-command", ac.id, "P1", `${ac.id} 的 ${v.type} 没有命令`, v.raw, "test / probe 要给出反引号括起的命令，驱动层才能执行。"));
    }
    if (v.command) {
      const port = FixedPort_(v.command);
      if (port) {
        out.push(Finding_("contract-fixed-port", ac.id, "P1", `${ac.id} 的命令连到了固定的本机端口 ${port}`, v.raw, `命令要用驱动层分配的端口（环境变量 ${PORT_VAR}），固定端口可能正是用户自己的实例。`));
      } else if (v.type === "probe" && LOCAL_HOST_RE.test(v.command) && !v.command.includes(PORT_VAR)) {
        out.push(Finding_("contract-probe-no-port", ac.id, "P1", `${ac.id} 的探针连本机却没用 ${PORT_VAR}`, v.raw, `探针连的是本机上的服务，只能经由环境变量 ${PORT_VAR} 给出的端口。`));
      }
    }
    if (v.expect?.matches != null) {
      try {
        new RegExp(v.expect.matches, v.expect.flags ?? "");
      } catch (e) {
        out.push(Finding_("contract-bad-pattern", ac.id, "P1", `${ac.id} 的期望里的正则写错了`, v.raw, `正则不合法（${e.message}），验收时只能判为不满足。`));
      }
    }
  }
  return out;
}

// "## U-1 <title>", "## U1. <title>", "### **U-2** <title>", "## [U-3] <title>" → U-n.
const UNIT_HEAD_RE = /^[[【]?(?:\*\*|__)?U-?(\d+)\b(?:\*\*|__)?[\]】]?[\s.:：、)-]*(.*)$/;
// A heading that names a unit in some other form ("单元 3", "Unit 3"): not read as a unit, so reported, not dropped.
const UNIT_MENTION_RE = /(?:\bU-?\d+\b|\bunit\s*-?\s*\d+\b|单元\s*-?\s*\d+)/i;

// Plan units: headings (any depth from 2) that start with a unit ID, each naming the ACs it serves on an "AC:" line.
// A deeper heading inside a unit belongs to it. Headings that name a unit some other way come back as `unparsed`.
export function ParsePlan(text) {
  const units = [];
  const unparsed = [];
  let unit = null;
  for (const line of Lines_(text)) {
    const h = Heading_(line);
    if (h) {
      const head = h.depth >= 2 ? UNIT_HEAD_RE.exec(h.text.trim()) : null;
      if (head) {
        unit = { id: `U-${Number(head[1])}`, title: head[2].replace(/(\*\*|__)+$/, "").trim(), acs: [], depth: h.depth, lines: [line] };
        units.push(unit);
        continue;
      }
      if (unit && h.depth > unit.depth) {
        unit.lines.push(line);
        continue;
      }
      unit = null;
      if (h.depth >= 2 && UNIT_MENTION_RE.test(h.text)) unparsed.push(h.text.trim());
      continue;
    }
    if (!unit) continue;
    unit.lines.push(line);
    const refs = /^AC\s*[:：]\s*(.+)$/i.exec(Bare_(line));
    if (refs) for (const m of refs[1].matchAll(AC_ID_RE)) if (!unit.acs.includes(m[0])) unit.acs.push(m[0]);
  }
  return { units: units.map(({ lines, depth, ...u }) => ({ ...u, text: lines.join("\n").trim() })), unparsed };
}

export function PlanUnits(text) {
  return ParsePlan(text).units.map((u) => u.id);
}

// The plan's own checks: units exist, are numbered once, are written in the form the driver reads, and each serves
// ACs the frozen contract has.
export function PlanPrecheck(plan_text, contract_text) {
  const { units, unparsed } = ParsePlan(plan_text);
  const known = new Set(ParseContract(contract_text).acs.map((a) => a.id));
  const out = [];
  if (units.length === 0) out.push(Finding_("plan-no-units", null, "P1", "计划没有任何实施单元", "没有 ## U-n 标题", "没有实施单元，实现阶段无事可做。", "实施单元"));
  for (const heading of unparsed) {
    out.push(Finding_("plan-unparsed-unit", heading.slice(0, 60), "P1", `「${heading.slice(0, 40)}」不是按格式写的实施单元`, heading, "实施单元的标题要以编号开头（## U-n 标题），否则实现阶段不会做它。", heading));
  }
  const seen = new Set();
  for (const u of units) {
    if (seen.has(u.id)) out.push(Finding_("plan-dup-unit", u.id, "P1", `${u.id} 出现了不止一次`, u.id, "同一编号指两个单元，提交与追溯都会错位。", u.id));
    seen.add(u.id);
    if (u.acs.length === 0) out.push(Finding_("plan-unit-no-ac", u.id, "P1", `${u.id} 没有引用任何 AC`, `${u.id} ${u.title}`, "每个单元要写明它服务的验收标准（AC: AC-n），否则无法追溯。", u.id));
    for (const ac of u.acs) {
      if (!known.has(ac)) out.push(Finding_("plan-unknown-ac", `${u.id}/${ac}`, "P1", `${u.id} 引用的 ${ac} 不在契约里`, `${u.id} → ${ac}`, "引用了契约里没有的标准，单元的目标无从核对。", u.id));
    }
  }
  return out;
}

export const IsBlockingPrecheck = (f) => f.severity === "P0" || f.severity === "P1";

// --- ce-doc-review mode:non-interactive → plan-review JSON ---------------------------------------------------------
// The result template (references/synthesis-and-presentation.md, "Non-interactive mode"): an opening line, buckets
// under headers that name them, entries of a fixed shape, and "Review complete" as the last line.

const BUCKETS = Object.freeze([
  ["applied", /^Applied\s+\d+\s+fix(?:es)?$/i],
  ["obligations", /^(?:Implementation obligations|Entailed corrections)$/i],
  ["proposed", /^Proposed fixes$/i],
  ["decisions", /^Decisions$/i],
  ["fyi", /^FYI observations$/i],
  ["residual", /^Residual concerns$/i],
  ["deferred", /^Deferred questions$/i],
]);
// The template itself appends counts and anchor hints to bucket headers ("FYI observations (anchor 50, no decision
// required) — 3:"): a header may carry an arbitrary tail after its closing punctuation. What makes it a header is the
// bucket's name up front, not what follows it.
const BUCKET_TAIL = /^(.*?)[\s]*[—–-][\s]*\d*\s*[:：.。]?\s*$/;
// The punctuation the template's structure is made of may come full-width from a model writing Chinese around it
// (glm-5.3 wrote "约束（…）— title", s53 smoke 2026-10-28): colons, parentheses and commas are read either way. Only
// where they are structure — what they enclose is kept as written.
// The lines after the buckets: counts and the peer report.
const TAIL_RE = /^(?:Dropped|Restated|Verified)\s*[:：]|^peer\.outcome\s*[:：]|^cross-model |^whole-doc\s*[:：]|^[a-z-]+\s*[:：] in-process fallback|^Review complete\s*[.。]?\s*$/i;
// A model writing prose around the template tends to close its lines as sentences: a full stop after the closing
// paren of an entry or an applied fix, after the final "Review complete" (deepseek-v4.1-flash did all three, s53
// evaluation 2026-10-29 — the review read as unreadable for a period). Sentence punctuation at the end of a line the
// template closes is read through; anything more there ("(feasibility), and the tests…") still fails closed, as that
// is narration the template does not put after a result.
const CLOSE_RE = /(^|\n)Review complete\s*[.。]?\s*$/;
// The "Section:" keyword of an entry is optional (deepseek-v4.1-flash wrote the section's name directly, s53
// evaluation 2026-10-29): the rest of the shape — the severity bracket, the "— " split, the reviewer and confidence
// paren — is what makes an entry one, and SplitSection_ still requires the section–title dash. Nothing changes for a
// line that keeps the keyword.
// The paren's reviewer slot is everything up to the confidence (same model, s53 evaluation 2026-10-30: "(adversarial，
// confidence 75；scope-guardian 独立复现同一机制)" — an attribution note the reviewer appended inside the paren, after
// the number). The note stays out of the reviewers: corroboration counts them, and a note's polarity ("independently
// reproduced" corroborates, "disagrees" refutes) is not something to guess from text — the whole note goes into the
// finding's evidence, read, not interpreted. Reviewers the template puts there (before the confidence) still count.
const ENTRY_RE = /^\[(P[0-3])\]\s*(?:Section\s*[:：]\s*)?(.+?)\s*[(（]([^()（）]+?)[,，]\s*confidence\s*[:：]?\s*(\d+)\s*(?:[;；]([^()（）]*))?[)）]\s*[.。]?\s*$/;
const FIELD_RE = /^\s+(Recommendation|Consequence if unchanged|Change|Basis)\s*[:：]\s*(.*)$/;
const APPLIED_RE = /^\s*[-*]\s*(.+?)\s*[:：]\s*(.+?)\s*[(（]([^()（）]+)[)）]\s*[.。]?\s*$/;
const BULLET_RE = /^\s*[-*+]\s+(.+)$/;
// The template's dash between a section and its title has a space on each side ("约束 — title"); so has the dash
// between a consequence and its change (em or en dash only). A dash written otherwise is read as the separator only
// when the line has no such dash: a dash with a space on one side (glm-5.3 wrote "约束（…）— title"), or a Chinese dash
// (——). A dash with no space at all is part of the text: a range (lines 1–4), an em dash inside a sentence. A spaced
// dash comes first so that one written inside a section ("实施单元——U2 — title") does not cut its unit ID off.
const SECTION_SEP = /(\s+[—–-]\s+)/;
const DASH_SEP = /(\s+[—–]\s+)/;
const LOOSE_SEP = /(\s*—{2,}\s*|\s+[—–]\s*|\s*[—–]\s+)/;
const SplitDash_ = (text, strict) => {
  const parts = text.split(strict);
  return parts.length >= 3 ? parts : text.split(LOOSE_SEP);
};
// A bare identifier the document defines: U1, U-2, R12, AC-3, KTD1.
const ID_RE = /^[A-Z]{1,4}-?\d+[a-z]?$/;

// A header line, however it is decorated ("**Decisions (requires user judgment):**", "### Decisions"), → its bucket,
// or null. A header is the bucket's name and at most a parenthetical: "Decisions about caching" is not one.
function Bucket_(line) {
  const Unbold = (s) => s.replace(/^(\*\*|__)(.*)\1$/, "$2").trim();
  // The header's closing colon may come as a sentence's full stop instead (same class as the entries' periods), and the
  // template itself may append a paren and a count after it ("FYI observations (anchor 50, no decision required) —
  // 3:"): strip the count first, so the paren becomes the trailing part it is, then the paren.
  const base = Unbold(Unbold(line.trim().replace(/^#{1,6}\s+/, "")).replace(/[:：.。]\s*$/, ""));
  const no_tail = BUCKET_TAIL.exec(base.trim())?.[1].trim() ?? base.trim();
  const text = Unbold(no_tail.replace(/\s*[(（][^()（）]*[)）]$/, "")).trim();
  return BUCKETS.find(([, re]) => re.test(text))?.[0] ?? null;
}

// "Section: <section> — <title>". The template writes an identifier's section with its handle ("U1 — Establish profile
// and revision contracts", references/subagent-template.md), so a section that starts with a bare identifier runs to
// the second dash; any other section ends at the first. The handle stays in the section: in the title it would make
// different findings of one unit look alike to the gate's identity rules.
function SplitSection_(body) {
  const parts = SplitDash_(body, SECTION_SEP);
  if (parts.length < 3) return null;
  const n = ID_RE.test(parts[0].trim()) && parts.length >= 5 ? 3 : 1;
  return { section: parts.slice(0, n).join("").trim(), title: parts.slice(n + 1).join("").trim() };
}

// The reviewer field of an entry: "coherence" or "adversarial-document + coherence".
function Reviewers_(s) {
  return s.split(/[+,，]/).map((x) => x.trim()).filter(Boolean).join("+");
}

// The skill's result block within one message. A model may narrate before it, and may fence it ("```", "~~~") and
// narrate after the fence too (glm-5.3 did both, s53 smoke 2026-10-28): prose outside the block is not the review's
// result — a plain list summing up its reviewers included. Anything else outside it fails closed (an independent
// review found each of these read as a clean review): a line the template reads as structure — an `[P1]` entry or a
// bucket header, outside any code the narration quotes (FindingLine_) — and a second result block that says something
// else. The block starts at an opening line at the start of a line — one indented is a quote inside a finding —, the
// last one; inside a fence it ends where that fence closes, otherwise at the end of the message, and either way it must
// close with "Review complete" right there, or it did not finish. null without an opening line.
const OPEN_RE = /^Document review complete\b/i;
const FENCE_RE = /^(`{3,}|~{3,})(.*)$/;

// The fenced spans of a message: [open line, close line] pairs; an unclosed fence runs to the end. A fence closes with
// a line of the same character, at least as long, and nothing else (CommonMark). Also how a code review's JSON is
// found in its message (long-task-step-exec.mjs ParseJsonResult).
export function FencedSpans(lines) {
  const spans = [];
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE_RE.exec(lines[i].trim());
    if (!m) continue;
    const close = new RegExp(`^\\${m[1][0]}{${m[1].length},}$`);
    let j = i + 1;
    while (j < lines.length && !close.test(lines[j].trim())) j++;
    spans.push([i, j]);
    i = j;
  }
  return spans;
}

// The fence a line sits in, if any.
const SpanOf_ = (spans, i) => spans.find(([o, c]) => o < i && i < c) ?? null;

function Block_(lines, start, spans) {
  return lines.slice(start, SpanOf_(spans, start)?.[1] ?? lines.length).join("\n").trim();
}

// An earlier result block, for comparing with the last: to its fence's close, or — unfenced — to its own closing line.
// null when it never closes.
function EarlierBlock_(lines, start, spans) {
  if (SpanOf_(spans, start)) {
    const b = Block_(lines, start, spans);
    return CLOSE_RE.test(b) ? b : null;
  }
  const close = lines.findIndex((l, i) => i > start && /^Review complete\s*[.。]?\s*$/.test(l));
  return close < 0 ? null : lines.slice(start, close + 1).join("\n").trim();
}

export function DocReviewBlock(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").trim().split("\n");
  const spans = FencedSpans(lines);
  const starts = lines.flatMap((l, i) => (OPEN_RE.test(l) ? [i] : []));
  if (starts.length === 0) return null;
  const start = starts.at(-1);
  const block = Block_(lines, start, spans);
  for (const s of starts.slice(0, -1)) {
    const other = EarlierBlock_(lines, s, spans);
    if (other !== null && other !== block) throw new DocError("more than one result block, and they differ");
  }
  // Outside the blocks — but not in code the narration quotes, nor on fence lines.
  const inside = new Set();
  for (const s of starts) {
    const b = s === start ? block : EarlierBlock_(lines, s, spans);
    if (b !== null) for (let i = s; i < s + b.split("\n").length; i++) inside.add(i);
  }
  const stray = FindingLine_(lines, spans, inside, SpanOf_(spans, start));
  if (stray) throw new DocError(`a finding outside the result block: ${stray}`);
  return block;
}

// The first line among `lines` that the template reads as structure — an entry (`[P1] …`, bulleted or not) or a
// bucket header (`Decisions:`) — but not in `skip`, not in code the message quotes (any fence but `own`, the result
// block's), not a fence line. null when there is none. Outside a bucket a plain bullet is no finding but prose: a model
// summing up its reviewers in a list ("- feasibility: no findings", deepseek-v4.1-flash, s53 evaluation 2026-10-29)
// would otherwise make a whole review unreadable.
function FindingLine_(lines, spans, skip = new Set(), own = null) {
  for (let i = 0; i < lines.length; i++) {
    if (skip.has(i)) continue;
    const span = SpanOf_(spans, i);
    if ((span && span !== own) || spans.some(([o, c]) => i === o || i === c)) continue;
    if (/^\s*(?:[-*+]\s+)?\[P[0-3]\]/.test(lines[i]) || Bucket_(lines[i])) return lines[i].trim().slice(0, 120);
  }
  return null;
}

// A review's main-thread messages, in order. The CLI returns the last one, but it need not be the result: when
// reviewers the skill ran in the background finish after it answered, the model replies to their notices (s53
// evaluation, 2026-10-29: a plan review was read as unusable, the result one message earlier). The result is the last
// message that holds an opening line; every message after it must be prose — a finding there is neither read as part
// of the result nor dropped: unreadable.
export function ConvertDocReviewMessages(texts) {
  const at = texts.findLastIndex((t) => Lines_(t).some((l) => OPEN_RE.test(l)));
  if (at < 0) return ConvertDocReview(texts.at(-1) ?? "");
  for (const later of texts.slice(at + 1)) {
    const lines = Lines_(later);
    const stray = FindingLine_(lines, FencedSpans(lines));
    if (stray) throw new DocError(`a finding after the result: ${stray}`);
  }
  return ConvertDocReview(texts[at]);
}

// Parses the skill's result block. Every line that could carry a finding must be read: an entry line, a bullet or an
// obligation in a place the template does not put one — under a header the parser does not know, say — makes the
// result unreadable, as does a result without its closing "Review complete" (it did not finish).
export function ConvertDocReview(text) {
  const body = DocReviewBlock(text);
  if (body == null) throw new DocError("not a ce-doc-review non-interactive result (no opening line)");
  if (!CLOSE_RE.test(body)) throw new DocError('the review did not finish (no closing "Review complete")');
  const findings = [];
  const residual = [];
  let bucket = null;
  let entry = null;
  let field = null;
  let group = null;
  const Unreadable = (what, line) => new DocError(`${what}: ${line.trim().slice(0, 120)}`);
  for (const line of body.split("\n").slice(1)) {
    if (!line.trim()) continue;
    const b = Bucket_(line);
    if (b) {
      bucket = b;
      entry = null;
      field = null;
      group = null;
      continue;
    }
    if (TAIL_RE.test(line.trim())) {
      bucket = null;
      continue;
    }
    if (bucket === null) {
      // Outside every bucket the parser knows, a finding-shaped line has lost its bucket: unreadable, not dropped.
      if (/^\s*\[P[0-3]\]/.test(line) || BULLET_RE.test(line)) throw Unreadable("a finding outside any section the converter knows", line);
      continue;
    }
    if (bucket === "proposed" || bucket === "decisions" || bucket === "fyi") {
      const e = ENTRY_RE.exec(line.trim());
      if (e) {
        const split = SplitSection_(e[2]);
        if (!split) throw Unreadable(`an entry without "Section: <section> — <title>" in ${bucket}`, line);
        entry = {
          reviewer: Reviewers_(e[3]),
          title: split.title,
          severity: e[1],
          section: split.section || group || "",
          why_it_matters: "",
          autofix_class: bucket === "fyi" ? "advisory" : bucket === "decisions" ? "manual" : "gated_auto",
          confidence: Number(e[4]),
          evidence: [],
          applied: false,
        };
        // An attribution note the reviewer wrote inside the paren, after the confidence ("; scope-guardian independently
        // reproduced the same mechanism", s53 evaluation 2026-10-30): read into the evidence — its polarity is not for
        // this parser to guess, so it counts as neither corroboration nor refutation.
        if (e[5]) entry.evidence.push(e[5].trim());
        findings.push(entry);
        field = null;
        continue;
      }
      const f = FIELD_RE.exec(line);
      if (f && entry) {
        if (f[1] === "Consequence if unchanged") entry.why_it_matters = f[2].trim();
        if (f[1] === "Basis" && f[2].trim()) entry.evidence.push(f[2].trim());
        if (f[1] === "Change" && f[2].trim() && f[2].trim().toLowerCase() !== "none") entry.suggested_fix = f[2].trim();
        if (f[1] === "Recommendation") entry.recommendation = f[2].trim();
        field = f[1];
        continue;
      }
      // A field's text wrapped onto the next line, deeper in: it joins that field.
      if (entry && field && /^\s{2,}\S/.test(line) && !BULLET_RE.test(line)) {
        const more = line.trim();
        const ev = entry.evidence;
        if (field === "Consequence if unchanged") entry.why_it_matters = `${entry.why_it_matters} ${more}`.trim();
        else if (field === "Basis" && ev.length) ev[ev.length - 1] += ` ${more}`;
        else if (field === "Basis") ev.push(more);
        else if (field === "Change" && entry.suggested_fix) entry.suggested_fix += ` ${more}`;
        continue;
      }
      // Many FYI observations are listed compactly, one consequence per bullet: advisory, never blocking.
      const fyi = bucket === "fyi" ? BULLET_RE.exec(line) : null;
      if (fyi) {
        residual.push(fyi[1].trim());
        continue;
      }
      // A model narrates around the template by writing prose at column 0 between the entries (deepseek-v4.1-flash, s53
      // evaluations 2026-10-30: a lead-in sentence before the first entry, a group label naming what the entries below
      // are about). The template's own obligation buckets already carry such labels, so the shape is known: a column-0
      // line that is not an entry, a field, a continuation or an FYI bullet is a group label for the entries that
      // follow — kept in the record (residual), never read as a finding's content. What keeps failing closed is
      // entry-shaped: a line that opens with a severity bracket or a bullet is a finding the converter could not read,
      // wherever it sits, and a line deeper than column 0 that is none of the above is still unreadable.
      if (!/^\s/.test(line) && !/^\[?P[0-3]\b/.test(line.trim()) && !BULLET_RE.test(line)) {
        group = line.trim();
        entry = null;
        field = null;
        residual.push(`[group] ${group}`);
        continue;
      }
      throw Unreadable(`an unreadable line in ${bucket}`, line);
    }
    if (bucket === "applied") {
      const a = APPLIED_RE.exec(line);
      if (!a) throw Unreadable("an unreadable applied fix", line);
      findings.push({ reviewer: Reviewers_(a[3]), title: a[2], severity: "P3", section: a[1], why_it_matters: a[2], autofix_class: "safe_auto", confidence: 100, evidence: [], applied: true });
      continue;
    }
    if (bucket === "obligations") {
      const item = BULLET_RE.exec(line);
      if (item) {
        const sep = SplitDash_(item[1], DASH_SEP);
        const parts = sep.length >= 3 ? [null, sep[0], sep.slice(2).join("")] : null;
        if (parts && (!parts[1].trim() || !parts[2].trim())) throw Unreadable('an obligation without "<consequence> — <change>"', line);
        // A bullet with no separator dash at all still carries both halves in its text (deepseek-v4.1-flash wrote the
        // change after the consequence's final period, s53 evaluation 2026-10-29): read it whole rather than guess a
        // split — the fix step takes the line either way, and a mis-split would name the wrong half the change. A dash
        // with an empty side is still malformed: one half is missing, not unreadable.
        const whole = parts ? null : item[1].trim();
        const consequence = parts ? parts[1].trim() : whole;
        const change = parts ? parts[2].trim() : whole;
        // The template gives an obligation no level, and nobody confirms it in this mode: a correction the document
        // already entails blocks until a fix applies it — a missing level fails closed (P1), never reads as minor.
        findings.push({ reviewer: "obligation", title: consequence, severity: "P1", section: group ?? "", why_it_matters: consequence, suggested_fix: change, autofix_class: "gated_auto", confidence: 100, evidence: [], applied: false });
      } else if (!/^\s/.test(line)) {
        // The template's own shape here: a label the bullets below belong to, their section (kept there, not in the
        // record — it is structure, not narration).
        group = line.trim();
      } else {
        throw Unreadable("an unreadable obligation", line);
      }
      continue;
    }
    // Residual concerns and deferred questions: free text for the record, a line wrapped onto the next joining it.
    const r = BULLET_RE.exec(line);
    if (r) residual.push(r[1].trim());
    else if (residual.length) residual[residual.length - 1] += ` ${line.trim()}`;
  }
  // An entry with neither consequence nor basis still counts: C1 downgrades it for want of evidence, which is the
  // gate's call, not this parser's.
  for (const f of findings) if (!f.evidence.length && f.section) f.evidence.push(`§ ${f.section}`);
  return { completed: true, findings, residual_risks: residual, source: "ce-doc-review mode:non-interactive" };
}
