// sessionDae/cli/src/tools/file-tools.mjs
//
// 文件工具：Read / Write / Edit / Glob / Grep。路径解析与访问边界由
// paths.mjs + permissions.mjs 处理；这里只负责实际的文件读写与检索。

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ExpandPath_, DisplayPath_ } from "./paths.mjs";

const READ_DEFAULT_LIMIT = 2000;
const READ_MAX_LIMIT = 5000;
const READ_MAX_FILE_BYTES = 8 * 1024 * 1024;
const GREP_MAX_FILE_BYTES = 2 * 1024 * 1024;
const WALK_MAX_FILES = 20_000;
const GLOB_MAX_RESULTS = 300;

function EscapeRegExpChar_(c) {
  return /[\\^$+.()|{}[\]]/.test(c) ? "\\" + c : c;
}

/** glob → RegExp（支持 **、*、?、[...]、{a,b} 展开）。 */
export function GlobToRegExp_(glob) {
  const g = String(glob || "").replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "^";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        i++;
        if (g[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "[") {
      const end = g.indexOf("]", i + 1);
      if (end > i + 1) {
        let inner = g.slice(i + 1, end);
        if (inner.startsWith("!")) inner = "^" + inner.slice(1);
        re += "[" + inner.replace(/\\/g, "\\\\") + "]";
        i = end;
      } else {
        re += "\\[";
      }
    } else if (c === "{") {
      const end = g.indexOf("}", i + 1);
      if (end > i + 1) {
        const options = g.slice(i + 1, end).split(",").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        re += `(?:${options.join("|")})`;
        i = end;
      } else {
        re += "\\{";
      }
    } else if (c === "/") {
      re += "/";
    } else {
      re += EscapeRegExpChar_(c);
    }
  }
  return new RegExp(re + "$");
}

function WalkFiles_(root, { max_files = WALK_MAX_FILES, skip_dirs = new Set([".git"]) } = {}) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (skip_dirs.has(ent.name)) continue;
        stack.push(full);
      } else if (ent.isFile()) {
        out.push(full);
        if (out.length >= max_files) return out;
      }
    }
  }
  return out;
}

function IsBinaryBuffer_(buf) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export function ExecuteReadTool_(input, opts) {
  const raw = input?.file_path ?? input?.path;
  if (typeof raw !== "string" || !raw.trim()) throw new Error("file_path 不能为空");
  const p = ExpandPath_(raw, opts.cwd);
  let st;
  try { st = statSync(p); } catch { throw new Error(`文件不存在：${p}`); }
  if (!st.isFile()) throw new Error(`不是文件：${p}`);
  if (st.size > READ_MAX_FILE_BYTES) throw new Error(`文件过大（${Math.round(st.size / 1024)}KB），无法直接读取`);
  const buf = readFileSync(p);
  if (IsBinaryBuffer_(buf)) throw new Error(`无法读取二进制文件：${p}`);
  const text = buf.toString("utf8");
  const lines = text.length === 0 ? [] : text.split(/\r?\n/);
  const offset_raw = Number.parseInt(input?.offset, 10);
  const limit_raw = Number.parseInt(input?.limit, 10);
  const offset = Number.isFinite(offset_raw) && offset_raw >= 1 ? offset_raw : 1;
  const limit = Number.isFinite(limit_raw) && limit_raw >= 1 ? Math.min(READ_MAX_LIMIT, limit_raw) : READ_DEFAULT_LIMIT;
  if (lines.length === 0) return "(空文件)";
  if (offset > lines.length) return `(文件共 ${lines.length} 行，offset=${offset} 超出范围)`;
  const end = Math.min(lines.length, offset - 1 + limit);
  const out = [];
  for (let i = offset - 1; i < end; i++) {
    out.push(`${String(i + 1).padStart(6, " ")}\t${lines[i]}`);
  }
  if (end < lines.length) {
    out.push(`…（文件共 ${lines.length} 行，已显示第 ${offset}-${end} 行；可用 offset/limit 继续读取）`);
  }
  return out.join("\n");
}

export function ExecuteWriteTool_(input, opts) {
  const raw = input?.file_path ?? input?.path;
  if (typeof raw !== "string" || !raw.trim()) throw new Error("file_path 不能为空");
  if (typeof input?.content !== "string") throw new Error("content 必须是字符串");
  const p = ExpandPath_(raw, opts.cwd);
  try {
    if (statSync(p).isDirectory()) throw new Error(`目标是目录，无法写入文件：${p}`);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, input.content, "utf8");
  const bytes = Buffer.byteLength(input.content, "utf8");
  return `已写入 ${DisplayPath_(p, opts.cwd)}（${bytes} 字节）`;
}

export function ExecuteEditTool_(input, opts) {
  const raw = input?.file_path ?? input?.path;
  if (typeof raw !== "string" || !raw.trim()) throw new Error("file_path 不能为空");
  const old_string = typeof input?.old_string === "string" ? input.old_string : "";
  const new_string = typeof input?.new_string === "string" ? input.new_string : "";
  if (!old_string) throw new Error("old_string 不能为空");
  const p = ExpandPath_(raw, opts.cwd);
  let st;
  try { st = statSync(p); } catch { throw new Error(`文件不存在：${p}`); }
  if (!st.isFile()) throw new Error(`不是文件：${p}`);
  const text = readFileSync(p, "utf8");
  const first = text.indexOf(old_string);
  if (first < 0) throw new Error(`未找到 old_string（文件：${p}）。请先用 Read 确认当前内容并带足上下文。`);
  let count = 0;
  let idx = 0;
  while ((idx = text.indexOf(old_string, idx)) >= 0) { count++; idx += old_string.length; }
  const replace_all = input?.replace_all === true;
  if (count > 1 && !replace_all) {
    throw new Error(`old_string 在文件中出现了 ${count} 次，请提供更多上下文使其唯一，或设置 replace_all=true。`);
  }
  const next = replace_all
    ? text.split(old_string).join(new_string)
    : text.slice(0, first) + new_string + text.slice(first + old_string.length);
  writeFileSync(p, next, "utf8");
  const line = text.slice(0, first).split(/\r?\n/).length;
  return `已编辑 ${DisplayPath_(p, opts.cwd)}：替换 ${replace_all ? count : 1} 处（起始第 ${line} 行）。`;
}

export function ExecuteGlobTool_(input, opts) {
  const pattern = String(input?.pattern ?? "").trim();
  if (!pattern) throw new Error("pattern 不能为空");
  const base_raw = input?.path ? ExpandPath_(input.path, opts.cwd) : opts.cwd;
  let st;
  try { st = statSync(base_raw); } catch { throw new Error(`路径不存在：${base_raw}`); }
  const base = st.isFile() ? dirname(base_raw) : base_raw;
  const re = GlobToRegExp_(pattern);
  const files = st.isFile() ? [base_raw] : WalkFiles_(base, {
    skip_dirs: new Set(pattern.includes("node_modules") ? [".git"] : [".git", "node_modules"]),
  });
  const matched = [];
  for (const f of files) {
    const rel = relative(base, f).replace(/\\/g, "/");
    if (re.test(rel) || (isAbsolute(pattern) && re.test(f.replace(/\\/g, "/")))) matched.push(f);
  }
  matched.sort();
  if (matched.length === 0) return "No files found";
  const shown = matched.slice(0, GLOB_MAX_RESULTS).map((f) => {
    const rel = relative(base, f);
    return (rel.startsWith("..") || isAbsolute(rel) ? f : rel).replace(/\\/g, "/");
  });
  return shown.join("\n") + (matched.length > GLOB_MAX_RESULTS ? `\n…（共 ${matched.length} 个，仅显示前 ${GLOB_MAX_RESULTS} 个）` : "");
}

export function ExecuteGrepTool_(input, opts) {
  const pattern = String(input?.pattern ?? "");
  if (!pattern) throw new Error("pattern 不能为空");
  let re;
  try { re = new RegExp(pattern, input?.["-i"] ? "i" : ""); } catch (err) { throw new Error(`无效的正则表达式：${err.message}`); }
  const base_raw = input?.path ? ExpandPath_(input.path, opts.cwd) : opts.cwd;
  let st;
  try { st = statSync(base_raw); } catch { throw new Error(`路径不存在：${base_raw}`); }
  const is_single = st.isFile();
  const base = is_single ? dirname(base_raw) : base_raw;
  const mode = ["content", "files_with_matches", "count"].includes(String(input?.output_mode))
    ? String(input.output_mode)
    : "content";
  const glob_re = input?.glob ? GlobToRegExp_(String(input.glob)) : null;
  const default_limit = mode === "content" ? 150 : 300;
  const max_out = Math.max(1, Math.min(1000, Math.floor(Number(input?.head_limit) || default_limit)));
  const files = is_single ? [base_raw] : WalkFiles_(base, {
    skip_dirs: new Set(String(input?.glob || "").includes("node_modules") ? [".git"] : [".git", "node_modules"]),
  });
  const content_out = [];
  const files_out = [];
  const count_out = [];
  let truncated = false;

  outer:
  for (const f of files) {
    let fst;
    try { fst = statSync(f); } catch { continue; }
    if (fst.size > GREP_MAX_FILE_BYTES) continue;
    const rel_norm = relative(base, f).replace(/\\/g, "/");
    if (glob_re && !glob_re.test(rel_norm) && !glob_re.test(basename(f))) continue;
    let buf;
    try { buf = readFileSync(f); } catch { continue; }
    if (IsBinaryBuffer_(buf)) continue;
    const text = buf.toString("utf8");
    if (!text) continue;
    const inside = !relative(opts.cwd, f).startsWith("..") && !isAbsolute(relative(opts.cwd, f));
    const display = inside ? relative(opts.cwd, f).replace(/\\/g, "/") : f;
    const file_lines = text.split(/\r?\n/);
    let file_count = 0;
    for (let i = 0; i < file_lines.length; i++) {
      if (!re.test(file_lines[i])) continue;
      // reset lastIndex if regex global flag not used (we don't set g), safe
      file_count += 1;
      if (mode === "files_with_matches") {
        files_out.push(display);
        if (files_out.length >= max_out) { truncated = true; break outer; }
        break;
      }
      if (mode === "count") continue;
      content_out.push(`${display}:${i + 1}:${file_lines[i].slice(0, 500)}`);
      if (content_out.length >= max_out) { truncated = true; break outer; }
    }
    if (mode === "count" && file_count > 0) count_out.push(`${display}:${file_count}`);
  }

  const out_lines = mode === "files_with_matches" ? files_out : mode === "count" ? count_out : content_out;
  if (out_lines.length === 0) return "No matches found";
  return out_lines.join("\n") + (truncated ? "\n…（结果已截断）" : "");
}
