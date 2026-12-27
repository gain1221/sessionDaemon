// web/server/routes/browse.mjs

import { HandleOpenDocument, HandleSaveSideDocument } from "./local-document.mjs";
import { mkdir, lstat } from "node:fs/promises";
import { ReadJsonBodyDrain } from "../utils/json-body.mjs";
import { existsSync, readdirSync } from "node:fs";
import { resolve, dirname, join, isAbsolute } from "node:path";
import { HandleWorkspaceFiles } from "../services/workspace-files.mjs";
import { ResolveDefaultWorkspaceRoot } from "../services/session-utils.mjs";

export async function CreateProjectFolder(body) {
  const {parent,name} = body ?? {};
  if (typeof parent !== "string" || !isAbsolute(parent) || typeof name !== "string" ||
      !name.trim() || name.length > 100 || /[\\/\x00-\x1f]/.test(name) || /^\.{1,2}$/.test(name.trim()))
    throw new Error("Invalid project path");
  const path = join(parent,name.trim());
  try { await mkdir(path); }
  catch (err) {
    if (err.code !== "EEXIST" || !(await lstat(path)).isDirectory()) throw err;
  }
  return path;
}

const BROWSE_IGNORE = new Set([
  "node_modules", ".git", ".svn", ".hg", "__pycache__",
  ".next", ".nuxt", "dist", "build", ".cache",
  "vendor", "target", ".tox", ".venv", "venv",
]);

/**
 * Register browse routes with a Router instance.
 * @param {Router} router
 * @param {AppContext} ctx
 * @param {HistoryScanner} history_scanner
 */
export function RegisterBrowseRoutes(router, ctx, history_scanner) {
  router.post("/api/project-folder", (req,res) => {
    const reply = (status,body) => {
      res.writeHead(status,{"Content-Type":"application/json"});
      res.end(JSON.stringify(body));
    };
    if (req.gate_auth?.ok === false) return reply(403,{error:"禁止访问"});
    ReadJsonBodyDrain(req,res,16000,async body=>{
      try { reply(200,{path:await CreateProjectFolder(body)}); }
      catch { reply(400,{error:"无法创建项目，请检查父目录、文件夹名称和写入权限"}); }
    });
  });
  router.post("/api/side-document", (req, res) => HandleSaveSideDocument(ctx, req, res));
  router.post("/api/local-document", (req, res) => HandleOpenDocument(req, res));
  router.get("/api/workspace-files", (req, res) => HandleWorkspaceFiles(ctx, req, res));
  router.get("/api/workspace-files/chunk", (req, res) => HandleWorkspaceFiles(ctx, req, res, true));
  router.get("/api/browse-dir", (req, res) => HandleBrowseDir(ctx, req, res));
  router.get("/api/browse-history", (req, res) => HandleBrowseHistory(ctx, req, res, history_scanner));
}

/**
 * GET /api/browse-dir?path=xxx
 * Browse directories on the server filesystem for workspace selection.
 */
export function HandleBrowseDir(ctx, req, res) {
  const query = req.query || Object.fromEntries(new URL(req.url, "http://localhost").searchParams);
  // Effective default = configured workspace root (if it exists) else factory workspace cwd.
  const resolved_root = ResolveDefaultWorkspaceRoot(ctx);
  const raw_path = query.path || resolved_root;
  const target = resolve(raw_path);

  // 仅要求绝对路径。不再限制必须在 effective_home 下:
  // 容器场景下 /root 与 /home/caros 共存,jail 限制会让用户卡死。
  // 安全模型保持与 PTY 启动一致:能访问 Web UI 的用户即被信任。
  // 用 isAbsolute() 而非 startsWith(sep): Windows 绝对路径是 C:\...,
  // 不以 sep (\) 开头, startsWith 判断会误拒所有 Windows 路径。
  if (!isAbsolute(target)) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Path must be absolute" }));
    return;
  }

  if (!existsSync(target)) {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Directory not found" }));
    return;
  }

  try {
    const entries = readdirSync(target, { withFileTypes: true });
    const dirs = entries
      .filter((e) => {
        if (!e.isDirectory()) return false;
        if (e.name.startsWith(".")) return false;
        if (BROWSE_IGNORE.has(e.name)) return false;
        return true;
      })
      .map((e) => ({ name: e.name, path: join(target, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const parent = dirname(target);
    // configured_root = the raw user setting ("" if unset); resolved_root = what
    // a new empty-workspace session will actually use. The client renders the
    // default from resolved_root and warns when configured != resolved (the
    // configured dir is currently unavailable). default_workspace_root is kept
    // as a back-compat alias = resolved_root for clients predating these fields.
    const configured_root = ctx.ui_prefs?.Get?.().workspace?.default_root ?? "";
    // Server-resolved session-store root: where this web instance writes
    // per-session data ({id}/raw.log etc.). Exposed so the new-session form can
    // show the real path instead of a hard-coded per-platform template — it
    // differs across platforms/hosts and the browser may be remote.
    const session_data_root = ctx.config?.data_dir
      ? resolve(ctx.config.data_dir, "sessions")
      : null;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      current: target,
      parent: parent !== target ? parent : null,
      dirs,
      default_workspace_root: resolved_root,
      configured_root,
      resolved_root,
      session_data_root,
    }));
  } catch (err) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Cannot read directory: " + err.message }));
  }
}

/**
 * GET /api/browse-history?path=xxx
 * Scan for CLI conversation history associated with the given directory.
 * Returns session metadata for each JSONL conversation found.
 */
export async function HandleBrowseHistory(ctx, req, res, history_scanner) {
  const query = req.query || Object.fromEntries(new URL(req.url, "http://localhost").searchParams);
  const raw_path = query.path;
  if (!raw_path) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Missing path parameter" }));
    return;
  }

  const target = resolve(raw_path);

  // 与 HandleBrowseDir 保持一致:仅要求绝对路径。
  if (!isAbsolute(target)) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Path must be absolute" }));
    return;
  }

  try {
    // Only pass active session IDs (not deleted_ids) — the user is explicitly
    // browsing history and should be able to recover previously deleted sessions.
    const active_ids = new Set(ctx.session_store.List().map((s) => s.id));
    const sessions = await history_scanner.ScanDirectory(target, active_ids, ctx.config.data_dir);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ sessions }));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Scan failed: " + err.message }));
  }
}
