// web/server/utils/review-precheck.mjs — deterministic plan precheck: files and symbols the plan treats as existing must exist.

import { posix } from "node:path";
import { SplitSections } from "./review-regions.mjs";

// Symbols must exist in code: a name that only appears in older plans, specs or reviews proves nothing.
// Plain-word dotted names (ctx.storage) are only checked on receivers whose members are written out literally;
// ctx is this repo's AppContext, where a plan inventing a service is a known failure (issue-329).
export const DEFAULT_PRECHECK_CONFIG = {
  severity: "P1",
  max_evidence: 3,
  search_exclude: ["**/*.md", "**/docs/**"],
  strict_receivers: ["ctx"],
};

// Every cue belongs to the reference it sits next to, never to the whole line: "修改 `x.mjs`，重启时不得丢失会话" touches
// x.mjs, and "更新现有的 `ctx.storage`" claims ctx.storage exists. Members of a list share their lead-in
// ("修改 `a` 和 `b`").
//
// Plans mostly name code they are about to write, usually without saying so. A missing reference is only a wrong
// assumption when the plan claims it exists (issue-329: "the server's ctx scrollback service already has the buffer")
// or, for a file, says to change or run it. Checked against each plan's own base commit, flagging every missing name
// produced ~4.5 false blocking findings per plan.
const EXIST_CLAIM_RE = /现有|已有|已经|既有|原有|复用|沿用|\bexisting\b|\balready\b|\bcurrently\b|\breus(?:e|es|ed|ing)\b/i;
// After a name only words about the name itself count ("`x` already has the buffer"): in "`x` 复用 `y`" or
// "`x` 缺省时现有行为不变" the reuse / existing refers to what follows, and x is usually the new code.
const AFTER_EXIST_RE = /已经|已有|已存在|\balready\b|\bcurrently\b|\bstill\b|\bexists?\b/i;
const TOUCH_RE =
  /修改|改动|改造|更新|运行|执行|跑|\bmodif(?:y|ies|ied|ying)\b|\bedit(?:s|ed|ing)?\b|\bupdat(?:e|es|ed|ing)\b|\bchang(?:e|es|ed|ing)\b|\brun(?:s|ning)?\b|\bexecut(?:e|es|ed|ing)\b|\bfix(?:es|ed|ing)?\b/i;
// New code, right before ("创建 `x`", "加 `ghost_chip`", "新 prop `y`", "Write `x`"; a bare 新 not inside 更新 / 重新 /
// 最新, a bare 增 / 加 only directly in front) or right after ("— new module", "(new file)", "（新建）", "| 新文件 |").
const BEFORE_CREATE_RE =
  /新建|新增|新加|添加|增加|加入|创建|编写|(?<![更重最刷革创])新|增\s*$|加\s*$|\badd(?:s|ed|ing)?\b|\bnew\b|\bcreat(?:e|es|ed|ing)\b|\bintroduc(?:e|es|ed|ing)\b|\bwrit(?:e|es|ing)\b/i;
const AFTER_CREATE_RE =
  /^\s*(?:[—–-]+|[:：])\s*(?:(?:a|an)\s+)?(?:new\b|新)|^\s*[(（]\s*(?:new\b|新)[^)）]*[)）]|^\s*\|\s*(?:new\b|creat|add(?:ed)?\b|新)[^|]*\|/i;
// Not existing or being removed: says nothing about whether it exists now, but the plan still touches it (routing).
const ABSENT_RE =
  /不存在|陈旧|删|移除|去掉|does(?:n't| not) exist|no longer|\bstale\b|\babsent\b|\bmissing\b|\bremov(?:e|es|ed|ing)\b|\bdelet(?:e|es|ed|ing)\b|\bdrop(?:s|ped|ping)?\b/i;
// Hands off: neither relied on nor touched ("不改动：`x`", "不允许跑 `package-all.sh`", "| `x` | unchanged |").
const HANDS_OFF_RE = /不改动|不修改|不要改|不动|禁止|不允许|不得|\bunchanged\b|\buntouched\b|\bnever\b|\bdo not\b|\bdon't\b|\bmust not\b/i;
const TABLE_HANDS_OFF_RE = /^\s*\|\s*(?:不改动|不动|不变|unchanged|untouched|no change)[^|]*\|/i;
const TABLE_TOUCH_RE = /^\s*\|\s*(?:modif|edit|updat|chang|修改|改动|改|更新)[^|]*\|/i;
const CONNECTOR_RE = /^\s*(?:[,，、/+&]|和|及|与|或|以及|and|or)\s*$/i;
// Windows stop at clause punctuation; a colon does not end a lead-in ("**不改动**：`x`", "- Create: `x`").
const CLAUSE_RE = /[，。；、;,.(（)）|]/;
const NEAR_CHARS = 20;

function Before_(text) {
  return text.split(CLAUSE_RE).at(-1).slice(-NEAR_CHARS);
}

function After_(text) {
  return text.split(CLAUSE_RE)[0].slice(0, NEAR_CHARS);
}

function Cues_(raw_before, raw_after, prev) {
  if (prev && CONNECTOR_RE.test(raw_before)) return prev;
  const before = Before_(raw_before);
  const after = After_(raw_after);
  const Near = (re) => re.test(before) || re.test(after);
  const cues = {
    hands_off: Near(HANDS_OFF_RE) || TABLE_HANDS_OFF_RE.test(raw_after),
    created: BEFORE_CREATE_RE.test(before) || AFTER_CREATE_RE.test(raw_after),
    absent: Near(ABSENT_RE),
    exist: EXIST_CLAIM_RE.test(before) || AFTER_EXIST_RE.test(after),
    touch: TOUCH_RE.test(before) || TABLE_TOUCH_RE.test(raw_after),
  };
  // A list that runs on after a separator ("新增 `A`、`B` 冲突策略、`C`") keeps announcing new names; only that
  // cue carries over, so a list never turns a name into a claim it does not make itself.
  const silent = !cues.hands_off && !cues.created && !cues.absent && !cues.exist && !cues.touch;
  if (silent && prev?.created && /[、,，]\s*$/.test(raw_before)) cues.created = true;
  return cues;
}
// Plans routinely name test files they are about to write; a missing one is not a feasibility problem.
const TEST_PATH_RE = /(^|\/)(__tests__|tests?|e2e|spec)\/|\.(test|spec)\.[a-z]+$/i;
const KNOWN_EXT_RE = /\.(?:m?js|cjs|ts|tsx|jsx|json|md|sh|ps1|py|go|rs|ya?ml|toml|css|html|sql|bats|txt|vbs|bat|cmd)$/i;
// A bare data-file name (owner.json, sessions.json) is runtime state in a home or install directory, not source.
const DATA_EXT_RE = /\.(?:json|jsonl|log|txt|lock|pid|db|sqlite)$/i;
const PATH_RE = /^[\w@.-]+(?:\/[\w@.-]+)*\/?$/;
const SYMBOL_RE = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*$/;
const ACRONYM_RE = /^[A-Z0-9]{2,5}$/;
const DECLARE_RE = /\b(?:function|class|const|let|var|def|interface|type|enum)\s+([A-Za-z_][\w]*)/g;
const LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity", "this", "async", "await", "return", "typeof", "void"]);
// Receivers that always exist; a dotted name starting with one is not a claim about this repository.
const GLOBALS = new Set([
  "console",
  "Math",
  "JSON",
  "process",
  "Object",
  "Array",
  "Promise",
  "Number",
  "String",
  "Date",
  "Symbol",
  "Reflect",
  "Intl",
  "Buffer",
  "path",
  "fs",
  "os",
  "crypto",
  "window",
  "document",
  "navigator",
  "globalThis",
  "module",
  "exports",
  "this",
  "super",
]);
const HOST_TLD_RE = /^(?:ai|com|net|org|io|cn|dev|app|co|cloud)$/;

// A segment a plan could get wrong: camelCase / PascalCase inner capitals or snake_case. Plain words (env, warn, ai)
// prove nothing either way and would only make the search slow.
function Distinctive_(seg) {
  return seg.length >= 4 && (/[A-Z]/.test(seg.slice(1)) || seg.includes("_"));
}

function ClassifySpan_(raw) {
  let s = raw.trim().replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, "");
  if (!s || /\s/.test(s) || /[<>*{}$~\\|"'`,;=]/.test(s) || /^[-/]/.test(s) || s.includes("://") || /^[A-Za-z]:/.test(s)) return null;
  s = s.replace(/^(?:\.{1,2}\/)+/, "");
  if (/^\.[A-Za-z0-9]+$/.test(s)) return null;
  if ((s.includes("/") || KNOWN_EXT_RE.test(s)) && PATH_RE.test(s)) {
    const trailing = s.endsWith("/");
    const p = posix.normalize(s);
    if (p === "." || p.startsWith("../") || p === "..") return null;
    return { kind: "path", text: trailing && !p.endsWith("/") ? `${p}/` : p };
  }
  const sym = s.replace(/\([^()]*\)$/, "");
  if (!SYMBOL_RE.test(sym) || LITERALS.has(sym) || ACRONYM_RE.test(sym) || sym.length < 3) return null;
  const segs = sym.split(".");
  if (segs.some((seg) => seg.length < 2)) return null;
  if (segs.length > 1) {
    if (GLOBALS.has(segs[0]) || HOST_TLD_RE.test(segs.at(-1))) return null;
    // Plain-word parts (ctx.storage.append) can only be looked up as the whole dotted text.
    if (!segs.some(Distinctive_)) return { kind: "symbol", text: sym, strict: true };
  }
  // Plain lowercase words in backticks are usually field names or prose, not something to look up.
  const codeish = /[A-Z]/.test(sym.slice(1)) || /[_.]/.test(sym) || sym !== s;
  return codeish ? { kind: "symbol", text: sym } : null;
}

export function ExtractPlanRefs(plan_text) {
  const refs = new Map();
  const declared = new Set();
  const created_paths = new Set();
  for (const s of SplitSections(plan_text)) {
    let fence = null;
    for (const line of s.text.split("\n")) {
      const f = line.match(/^\s*(`{3,}|~{3,})/);
      if (f) {
        if (!fence) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
        continue;
      }
      if (fence) {
        for (const m of line.matchAll(DECLARE_RE)) declared.add(m[1]);
        continue;
      }
      const matches = [...line.matchAll(/`([^`\n]+)`/g)];
      let prev = null;
      matches.forEach((m, i) => {
        const prev_end = i > 0 ? matches[i - 1].index + matches[i - 1][0].length : 0;
        const next_start = i + 1 < matches.length ? matches[i + 1].index : line.length;
        // A span that is not a reference (`npm test`) still leads a list: "跑 `npm test` 和 `x.sh`".
        const cues = Cues_(line.slice(prev_end, m.index), line.slice(m.index + m[0].length, next_start), prev);
        prev = cues;
        const r = ClassifySpan_(m[1]);
        if (!r || cues.hands_off) return;
        if (cues.created) {
          declared.add(r.text);
          if (r.kind === "path") created_paths.add(r.text);
          return;
        }
        const key = `${r.kind}:${r.text}`;
        const e = refs.get(key) ?? { ...r, section: s.path, lines: [], checkable: false, claims_exist: false, claims_touch: false };
        if (!e.lines.includes(line.trim())) e.lines.push(line.trim());
        const checkable = !cues.absent;
        e.checkable ||= checkable;
        e.claims_exist ||= checkable && cues.exist;
        e.claims_touch ||= checkable && cues.touch;
        refs.set(key, e);
      });
    }
  }
  // Only the whole name counts as declared: a fenced `const storage = ctx.storage` declares storage, not ctx.storage.
  const IsDeclared = (r) =>
    declared.has(r.text) || (r.kind === "path" && [...declared].some((d) => d.endsWith(`/${r.text}`) || r.text.endsWith(`/${d}`)));
  return { refs: [...refs.values()].filter((r) => !IsDeclared(r)), declared, created_paths: [...created_paths] };
}

// True when a tracked file equals the reference, ends with it, or lives under it (directory references).
export function PathExists(files, p) {
  const q = p.endsWith("/") ? p.slice(0, -1) : p;
  return files.some((f) => f === q || f.endsWith(`/${q}`) || f.startsWith(`${q}/`) || f.includes(`/${q}/`));
}

/**
 * files: repository file list (null = unavailable); opaque_dirs: submodules that are not checked out;
 * search(needles, { exclude }) → Set of needles found in code, or null when the search failed;
 * ignored(paths) → Set of paths git ignores (runtime/build output), or null when that check failed.
 * Only certain, claimed misses become findings: the plan says the reference exists (or, for a file, changes or runs
 * it), and it is missing from a fully searched repository / a path anchored in the checked-out tree. Other misses are
 * listed — likely_new (unclaimed, probably code the plan adds), uncertain, unchecked — never guessed into the ledger.
 * Returns a normalized review (see review-import.mjs ImportNormalized), so it can join a decide round.
 */
export function PrecheckPlan(
  plan_text,
  { files = null, opaque_dirs = [], search = null, ignored = null, stage = "plan", config = {} } = {},
) {
  const cfg = { ...DEFAULT_PRECHECK_CONFIG, ...config };
  const receivers = new Set(cfg.strict_receivers);
  // Only references the plan relies on are checked; plain-word dotted names on other receivers (entry.background
  // in a style table) are not literal code.
  const refs = ExtractPlanRefs(plan_text).refs.filter((r) => r.checkable && (!r.strict || receivers.has(r.text.split(".")[0])));
  const warnings = [];
  const outcome = new Map();
  const InOpaque = (p) => opaque_dirs.some((d) => p === d || p.startsWith(`${d}/`));
  const top = files ? new Set(files.map((f) => f.split("/")[0])) : null;
  const partial = opaque_dirs.length > 0;
  const Claimed = (r) => r.claims_exist || (r.kind === "path" && r.claims_touch);

  const symbols = refs.filter((r) => r.kind === "symbol");
  const needles = new Set(symbols.flatMap((r) => [r.text, ...(r.strict ? [] : r.text.split(".").filter(Distinctive_))]));
  const found = symbols.length && search ? search([...needles], { exclude: cfg.search_exclude }) : null;
  // A needle that only occurs inside a longer needle is still present wherever that one is.
  const Has = (s) => found.has(s) || [...found].some((x) => x.includes(s));
  // A dotted name counts as present when written out in full, or when each distinctive part exists (obj.Method).
  const Present = (r) => {
    if (Has(r.text)) return true;
    if (r.strict || !r.text.includes(".")) return false;
    return r.text.split(".").filter(Distinctive_).every(Has);
  };
  let paths = 0;
  for (const r of refs) {
    if (r.kind === "symbol") {
      // Strict receivers (ctx) are this repository's own objects, so unsearched submodules cannot hold their members.
      if (!found) outcome.set(r, "unchecked");
      else if (!Present(r)) outcome.set(r, !Claimed(r) ? "likely_new" : partial && !r.strict ? "uncertain" : "missing");
      continue;
    }
    if (TEST_PATH_RE.test(r.text)) continue;
    if (!r.text.includes("/") && DATA_EXT_RE.test(r.text)) continue;
    // Without an extension or trailing slash, only a path under a real top-level entry is a path (not "and/or").
    if (top && !KNOWN_EXT_RE.test(r.text) && !r.text.endsWith("/") && !top.has(r.text.split("/")[0])) continue;
    paths += 1;
    if (!files || InOpaque(r.text)) outcome.set(r, "unchecked");
    else if (PathExists(files, r.text)) continue;
    // Only a path rooted in the checked-out tree is known to be wrong; a bare or submodule-relative one may live elsewhere.
    else if (top.has(r.text.split("/")[0]) && r.text.includes("/")) outcome.set(r, "anchored");
    else outcome.set(r, Claimed(r) ? "uncertain" : "likely_new");
  }

  const anchored = refs.filter((r) => outcome.get(r) === "anchored");
  if (anchored.length) {
    const hit = ignored ? ignored(anchored.map((r) => r.text)) : new Set();
    if (!hit) warnings.push("ignore check unavailable; missing paths reported as uncertain");
    for (const r of anchored) {
      outcome.set(r, hit?.has(r.text) ? "ignored" : !Claimed(r) ? "likely_new" : !hit ? "uncertain" : "missing");
    }
  }
  // ctx.foo.Get adds nothing once ctx.foo itself is missing.
  for (const r of symbols) {
    const o = outcome.get(r);
    if (["missing", "uncertain", "likely_new"].includes(o) && symbols.some((x) => x !== r && outcome.get(x) === o && r.text.startsWith(`${x.text}.`))) {
      outcome.delete(r);
    }
  }
  if (!files && paths > 0) warnings.push("file list unavailable; paths not checked");
  if (symbols.length && !found) warnings.push("symbol search unavailable; symbols not checked");
  if (partial) {
    warnings.push(
      `not checked out, so not searched: ${opaque_dirs.join(", ")}; missing symbols are uncertain (run with --repo at a checkout with submodules for a full check)`,
    );
  }

  const Pick = (o) => refs.filter((r) => outcome.get(r) === o);
  const findings = Pick("missing").map((r) => ({
    severity: cfg.severity,
    category: "feasibility",
    title: r.kind === "path" ? `Plan references a file that does not exist: ${r.text}` : `Plan references an unknown symbol: ${r.text}`,
    anchor: { kind: "doc", section: r.section },
    failure_scenario:
      r.kind === "path"
        ? `The plan treats ${r.text} as an existing file, but no file in the repository matches it; the step that depends on it cannot be carried out as written.`
        : `The plan treats ${r.text} as existing code, but it occurs nowhere in the repository; the step that calls or changes it rests on a wrong assumption.`,
    evidence: r.lines.slice(0, cfg.max_evidence),
    confidence: 100,
    reviewers: ["precheck"],
    fingerprint: `precheck:${r.kind}:${r.text}`,
  }));
  const Brief = (r) => ({ kind: r.kind, text: r.text, section: r.section, line: r.lines[0] });
  return {
    status: "ok",
    stage,
    findings,
    verifications: [],
    precheck: {
      checked: { paths, symbols: symbols.length },
      missing: Pick("missing").map((r) => r.text),
      likely_new: Pick("likely_new").map(Brief),
      uncertain: Pick("uncertain").map(Brief),
      unchecked: Pick("unchecked").map((r) => r.text),
      ignored: Pick("ignored").map((r) => r.text),
      warnings,
    },
  };
}
