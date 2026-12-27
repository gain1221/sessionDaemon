// web/server/utils/review-regions.mjs — map review anchors across revisions via unified diffs and markdown sections.

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const C_ESCAPES = Object.freeze({ a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 });

// A path as git prints it: C-quoted ("a/\346\225\260.mjs") when it has a byte git escapes — a quote, a backslash, a
// control character, or (core.quotePath, on by default) any byte of a non-ASCII name. Decoded to the file's name, so
// a finding naming the file as it is named lands in it.
export function UnquoteGitPath(s) {
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  const chars = Array.from(s.slice(1, -1));
  const bytes = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c !== "\\") {
      bytes.push(...Buffer.from(c, "utf8"));
      continue;
    }
    let oct = "";
    while (oct.length < 3 && /^[0-7]$/.test(chars[i + 1 + oct.length] ?? "")) oct += chars[i + 1 + oct.length];
    if (oct) {
      bytes.push(parseInt(oct, 8) & 255);
      i += oct.length;
    } else if (chars[i + 1] !== undefined && Object.hasOwn(C_ESCAPES, chars[i + 1])) {
      bytes.push(C_ESCAPES[chars[i + 1]]);
      i += 1;
    } else {
      bytes.push(92);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function StripDiffPath_(raw) {
  let p = raw.trim();
  if (p.startsWith('"')) {
    p = UnquoteGitPath(p);
  } else {
    const tab = p.indexOf("\t");
    if (tab >= 0) p = p.slice(0, tab);
  }
  if (p === "/dev/null") return null;
  if (p.startsWith("a/") || p.startsWith("b/")) return p.slice(2);
  return p;
}

// `diff --git a/x b/y`, either side C-quoted ("a/…"). Unquoted names with spaces split at the first " b/"; the ---
// and +++ lines that follow, when there are any, say exactly.
const DIFF_GIT_RE = /^diff --git (?:("a\/(?:[^"\\]|\\.)*")|a\/(.+?)) (?:("b\/(?:[^"\\]|\\.)*")|b\/(.+))$/;

function DiffGitPaths_(line) {
  const m = DIFF_GIT_RE.exec(line);
  if (!m) return null;
  return { old_path: m[1] ? UnquoteGitPath(m[1]).slice(2) : m[2], new_path: m[3] ? UnquoteGitPath(m[3]).slice(2) : m[4] };
}

export function ParseUnifiedDiff(text) {
  const files = [];
  let cur = null;
  let hunk = null;
  const StartFile = () => {
    cur = { old_path: null, new_path: null, hunks: [], saw_old_header: false };
    files.push(cur);
    hunk = null;
  };
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (hunk && (hunk.old_left > 0 || hunk.new_left > 0)) {
      if (line.startsWith("\\")) continue;
      const t = line[0];
      if (t === " " || line === "") {
        hunk.ops += " ";
        hunk.old_left--;
        hunk.new_left--;
        continue;
      }
      if (t === "-") {
        hunk.ops += "-";
        hunk.old_left--;
        continue;
      }
      if (t === "+") {
        hunk.ops += "+";
        hunk.new_left--;
        continue;
      }
      hunk = null;
    }
    if (line.startsWith("\\")) continue;
    if (line.startsWith("diff --git ")) {
      StartFile();
      const m = DiffGitPaths_(line);
      if (m) {
        cur.old_path = m.old_path;
        cur.new_path = m.new_path;
      }
      continue;
    }
    if (line.startsWith("rename from ")) {
      if (!cur) StartFile();
      cur.old_path = UnquoteGitPath(line.slice("rename from ".length).trim());
      continue;
    }
    if (line.startsWith("rename to ")) {
      if (!cur) StartFile();
      cur.new_path = UnquoteGitPath(line.slice("rename to ".length).trim());
      continue;
    }
    if (line.startsWith("--- ")) {
      if (!cur || cur.hunks.length > 0 || cur.saw_old_header) StartFile();
      cur.old_path = StripDiffPath_(line.slice(4));
      cur.saw_old_header = true;
      continue;
    }
    if (line.startsWith("+++ ")) {
      if (!cur) StartFile();
      cur.new_path = StripDiffPath_(line.slice(4));
      continue;
    }
    const m = HUNK_RE.exec(line);
    if (m && cur) {
      const old_lines = m[2] === undefined ? 1 : Number(m[2]);
      const new_lines = m[4] === undefined ? 1 : Number(m[4]);
      hunk = {
        old_start: Number(m[1]),
        old_lines,
        new_start: Number(m[3]),
        new_lines,
        ops: "",
        old_left: old_lines,
        new_left: new_lines,
      };
      cur.hunks.push(hunk);
    }
  }
  return files.map((f) => ({
    old_path: f.old_path,
    new_path: f.new_path,
    hunks: f.hunks.map(({ old_start, old_lines, new_start, new_lines, ops }) => ({
      old_start,
      old_lines,
      new_start,
      new_lines,
      ops,
    })),
  }));
}

// Exact old→new line mapping; null when the old line was removed or rewritten.
export function MapLine(file_diff, line) {
  let offset = 0;
  for (const h of file_diff.hunks) {
    if (h.old_lines === 0) {
      if (line <= h.old_start) return line + offset;
      offset += h.new_lines;
      continue;
    }
    if (line < h.old_start) return line + offset;
    const old_end = h.old_start + h.old_lines - 1;
    if (line <= old_end) {
      let o = h.old_start;
      let n = h.new_start;
      for (const op of h.ops) {
        if (op === " ") {
          if (o === line) return n;
          o++;
          n++;
        } else if (op === "-") {
          if (o === line) return null;
          o++;
        } else {
          n++;
        }
      }
      return null;
    }
    offset += h.new_lines - h.old_lines;
  }
  return line + offset;
}

function ContainingHunk_(file_diff, line) {
  return file_diff.hunks.find(
    (h) => h.old_lines > 0 && line >= h.old_start && line <= h.old_start + h.old_lines - 1,
  );
}

export function MapCodeAnchor(diffs, anchor) {
  const d = diffs.find((x) => x.old_path === anchor.file);
  if (!d) return { anchor, moved: false, deleted: false, approx: false };
  if (!d.new_path) return { anchor, moved: false, deleted: true, approx: false };
  const old_end = anchor.end ?? anchor.start;
  let approx = false;
  const Resolve = (line) => {
    const exact = MapLine(d, line);
    if (exact != null) return { start: exact, end: exact };
    approx = true;
    const h = ContainingHunk_(d, line);
    if (!h) return null;
    return { start: h.new_start, end: h.new_start + Math.max(h.new_lines, 1) - 1 };
  };
  const s = Resolve(anchor.start);
  const e = Resolve(old_end);
  if (!s && !e) return { anchor, moved: false, deleted: true, approx };
  const start = Math.min((s ?? e).start, (e ?? s).start);
  const end = Math.max((s ?? e).end, (e ?? s).end);
  const next = { kind: "code", file: d.new_path, start, end };
  const moved = next.file !== anchor.file || next.start !== anchor.start || next.end !== old_end;
  return { anchor: next, moved, deleted: false, approx };
}

export function ChangedCodeRegions(diffs) {
  const regions = [];
  for (const d of diffs) {
    if (!d.new_path) continue;
    for (const h of d.hunks) {
      let n = h.new_start;
      let run_start = null;
      let run_end = null;
      const Flush = () => {
        if (run_start != null) regions.push({ kind: "code", file: d.new_path, start: run_start, end: run_end });
        run_start = null;
        run_end = null;
      };
      for (const op of h.ops) {
        if (op === "+") {
          if (run_start == null) run_start = n;
          run_end = n;
          n++;
        } else if (op === "-") {
          const at = Math.max(n, 1);
          if (run_start == null) run_start = at;
          run_end = Math.max(run_end ?? at, at);
        } else {
          Flush();
          n++;
        }
      }
      Flush();
    }
  }
  return regions;
}

const UNIT_LIST_SEP = String.raw`\s*(?:,|、|&|and|or|和|及)\s*`;
const UNIT_LIST_RE = new RegExp(String.raw`\b(?:implementation\s+)?units?\s*(\d+(?:${UNIT_LIST_SEP}\d+)*)\b`, "g");
const UNIT_RANGE_RE = /\b([a-z]{1,4})(\d+)\s*(?:-|–|—|~|to|至|到)\s*(?:\1)?(\d+)\b/g;
const MAX_RANGE = 50;

// Reviewers name units in many spellings; each form below names every unit it covers, so a finding about U5 cannot
// slip out of scope because it was written "Unit 5", "units 4 and 5", "U4–U6" or "AC-3".
function SpellUnits_(s) {
  return (
    s
      .replace(UNIT_LIST_RE, (_, nums) =>
        nums
          .split(new RegExp(UNIT_LIST_SEP))
          .map((n) => `u${n}`)
          .join(" "),
      )
      .replace(UNIT_RANGE_RE, (m, prefix, a, b) => {
        const from = Number(a);
        const to = Number(b);
        if (!(to > from) || to - from > MAX_RANGE) return m;
        return Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`).join(" ");
      })
      // "AC-3" and "AC3" are one ID.
      .replace(/\b([a-z]{1,4})-(\d+)\b/g, "$1$2")
  );
}

function NormalizeSection_(s) {
  const text = String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    // Emoji decorate headings ("U5. 💬 Interactive session"); reviewers quoting the heading usually drop them.
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[`*_§]/g, "");
  return (
    SpellUnits_(text)
      // "4. 设计" and "§4 设计" name the same heading; "4.5" keeps its dot.
      .replace(/(\d)\.(?=\s|$)/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function EscapeRe_(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Containment at word edges only: "u1" is inside "u1. sidebar" but not inside "u12. sidebar".
function ContainsWord_(hay, needle) {
  return new RegExp(`(^|[^a-z0-9])${EscapeRe_(needle)}([^a-z0-9]|$)`).test(hay);
}

// Plans and specs lead headings with a unit ID (U5, KTD1, R2, AC-3), sometimes bracketed ("[U5] …"). A reviewer
// naming that ID means that heading, however the rest of the anchor is worded ("U2 Feedback auth gate").
function HeadingId_(normalized) {
  return /^[^a-z0-9]*([a-z]{1,4}\d+)(?![a-z0-9])/.exec(normalized)?.[1] ?? null;
}

// The ID as a whole word: "u5" is in "(with u4 and u5 modal entry)" and "u5-related", not in "u55" or "u15".
function MentionsId_(text, id) {
  return text.split(/[^a-z0-9]+/).includes(id);
}

// Parts of a free-text anchor ("KTD5 / U2 / U6", "§4.5; Risks"). A bare slash splits only a run of IDs
// ("KTD5/U2/U6"); "U2 POST /api/feedback/create" stays one part instead of turning a route into fake headings.
const PART_SPLIT_RE = /\s+\/\s+|\s*(?:,|;|&|、|，|；)\s*/;
const ID_RUN_RE = /^(?:[a-z]{1,4}\d+|\d+(?:\.\d+)*)(?:\/(?:[a-z]{1,4}\d+|\d+(?:\.\d+)*))+$/;

export function AnchorParts(anchor_section) {
  const parts = [];
  // Normalized before splitting, so a unit list keeps its context across commas ("units 3, 5" → "u3 u5").
  for (const raw of NormalizeSection_(anchor_section).split(PART_SPLIT_RE)) {
    const part = raw.trim();
    for (const p of ID_RUN_RE.test(part) ? part.split("/") : [part]) {
      // A single letter means nothing; a chapter number ("§4") does.
      if (p.length >= 2 || /^\d+$/.test(p)) parts.push(p);
    }
  }
  return parts;
}

function PartMatches_(part, heading, heading_id) {
  return part === heading || ContainsWord_(heading, part) || ContainsWord_(part, heading) || (heading_id != null && MentionsId_(part, heading_id));
}

// Anchor sections from reviewers are free text; an anchor matches a heading when any of its parts does.
export function SectionMatches(anchor_section, heading) {
  const h = NormalizeSection_(heading);
  if (!h) return false;
  const h_id = HeadingId_(h);
  return AnchorParts(anchor_section).some((t) => PartMatches_(t, h, h_id));
}

// Whether every part of an anchor names a heading of the document (as a path or as its own title). C7 may call a
// finding "outside the changed sections" only then: a part it cannot place — a paraphrase, or a spelling of the
// changed unit the matcher does not know — might be exactly the changed section, so the finding stays in scope.
export function AnchorFullyResolved(anchor_section, section_paths) {
  const headings = [];
  for (const path of section_paths ?? []) {
    for (const text of [path, String(path ?? "").split(" > ").at(-1)]) {
      const h = NormalizeSection_(text);
      if (h) headings.push([h, HeadingId_(h)]);
    }
  }
  const parts = AnchorParts(anchor_section);
  return parts.length > 0 && parts.every((t) => headings.some(([h, id]) => PartMatches_(t, h, id)));
}

export function SplitSections(md) {
  const sections = [{ path: "", title: "", level: 0, lines: [] }];
  const stack = [];
  let fence = null;
  for (const line of String(md ?? "").split(/\r?\n/)) {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      sections[sections.length - 1].lines.push(line);
      continue;
    }
    const h = fence ? null : line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const title = h[2].trim();
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, title });
      sections.push({ path: stack.map((s) => s.title).join(" > "), title, level, lines: [] });
      continue;
    }
    sections[sections.length - 1].lines.push(line);
  }
  return sections
    .filter((s) => s.level > 0 || s.lines.some((l) => l.trim()))
    .map((s) => ({ path: s.path, title: s.title, level: s.level, text: s.lines.join("\n") }));
}

export function ChangedSections(old_md, new_md) {
  const Norm = (s) => s.replace(/\s+/g, " ").trim();
  const before = new Map(SplitSections(old_md).map((s) => [s.path, Norm(s.text)]));
  const after = SplitSections(new_md);
  const after_paths = new Set(after.map((s) => s.path));
  const changed = [];
  for (const s of after) {
    if (!before.has(s.path) || before.get(s.path) !== Norm(s.text)) {
      changed.push({ kind: "doc", section: s.path, title: s.title });
    }
  }
  for (const path of before.keys()) {
    if (!after_paths.has(path)) changed.push({ kind: "doc", section: path, title: path.split(" > ").pop(), removed: true });
  }
  const total = new Set([...before.keys(), ...after_paths]).size;
  return { changed, ratio: total ? changed.length / total : 0, sections: after.map((s) => s.path) };
}

export function InChangedRegions(anchor, regions, tolerance = 0) {
  if (!anchor || !Array.isArray(regions)) return false;
  if (anchor.kind === "code") {
    const end = anchor.end ?? anchor.start;
    return regions.some(
      (r) => r.kind === "code" && r.file === anchor.file && r.start <= end + tolerance && r.end >= anchor.start - tolerance,
    );
  }
  if (anchor.kind === "doc") {
    return regions.some(
      (r) => r.kind === "doc" && (SectionMatches(anchor.section, r.title) || SectionMatches(anchor.section, r.section)),
    );
  }
  return false;
}
