// sessionDae/cli/src/tools/paths.mjs
//
// 工具路径解析与访问边界：
//   - 支持 ~、Git Bash 风格 /c/...、相对 cwd 路径；
//   - 解析真实路径（处理 symlink / junction 逃逸）；
//   - 工作区边界 = cwd + --add-dir 目录。

import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export function ExpandPath_(raw, cwd, home = homedir()) {
  let p = String(raw ?? "").trim();
  if (!p) throw new Error("缺少路径参数");
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) {
    p = join(home, p.slice(1).replace(/^[\\/]+/, ""));
  }
  if (process.platform === "win32" && /^\/[A-Za-z](\/|$)/.test(p)) {
    p = p[1].toUpperCase() + ":" + (p.slice(2) || "/");
  }
  if (p.startsWith("file://")) {
    try { p = decodeURIComponent(new URL(p).pathname); } catch { /* keep raw */ }
    if (process.platform === "win32" && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
  }
  if (!isAbsolute(p)) p = resolve(cwd, p);
  return resolve(p);
}

/** 解析真实路径：不存在的文件沿最近的已存在祖先做 realpath，再拼回剩余段。 */
export function ResolveRealPath_(p) {
  const abs = resolve(p);
  if (existsSync(abs)) {
    try { return realpathSync(abs); } catch { return abs; }
  }
  const tail = [];
  let cur = abs;
  for (;;) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(cur.slice(parent.length).replace(/^[\\/]+/, ""));
    cur = parent;
    if (existsSync(cur)) {
      try {
        return resolve(realpathSync(cur), ...tail);
      } catch {
        return resolve(cur, ...tail);
      }
    }
  }
  return abs;
}

export function NormalizeRoots_(cwd, add_dirs = []) {
  const roots = [];
  const seen = new Set();
  const add = (p) => {
    if (!p) return;
    const abs = resolve(p);
    let root = abs;
    try { root = realpathSync(abs); } catch { /* keep lexical */ }
    const key = process.platform === "win32" ? root.toLowerCase() : root;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(root);
  };
  add(cwd);
  for (const d of add_dirs || []) {
    if (!d) continue;
    try { if (!statSync(d).isDirectory()) continue; } catch { continue; }
    add(d);
  }
  return roots;
}

export function IsWithinRoot_(child, root) {
  const c_rel = relative(root, child);
  if (c_rel === "") return true;
  if (c_rel.startsWith("..") || isAbsolute(c_rel)) return false;
  return !c_rel.includes(`..${sep}`);
}

export function IsWithinAnyRoot_(p, roots) {
  const real = ResolveRealPath_(p);
  const cmp = process.platform === "win32" ? (s) => s.toLowerCase() : (s) => s;
  const target = cmp(real);
  for (const root of roots || []) {
    if (IsWithinRoot_(cmp(real), cmp(root))) return true;
    // IsWithinRoot_ uses relative; case-normalized paths keep API consistent.
    const rel = relative(cmp(root), target);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return true;
  }
  return false;
}

export function IsPathInside_(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function DisplayPath_(p, cwd) {
  const real = ResolveRealPath_(p);
  const base = resolve(cwd);
  const rel = relative(base, real);
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.replace(/\\/g, "/");
  return real;
}
