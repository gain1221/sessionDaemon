// web/server/routes/local-document.mjs

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, parse, relative, win32 } from "node:path";

const documents = new Set(
  "txt md markdown log csv tsv json yaml yml xml toml pdf rtf doc docx xls xlsx ppt pptx odt ods odp pages numbers keynote png jpg jpeg gif webp bmp heic tif tiff mp3 wav mp4 mov html htm css ts tsx jsx py java go rs c h cpp".split(
    " "
  )
);

export function BuildOpenCommand_(platform, file) {
  if (platform === "darwin") return ["/usr/bin/open", [file]];
  if (platform === "linux") return ["xdg-open", [file]];
  if (platform === "win32")
    return [
      win32.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe"
      ),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Invoke-Item -LiteralPath $env:SESSIONDAE_DOCUMENT -ErrorAction Stop",
      ],
      { windowsHide: true, env: { ...process.env, SESSIONDAE_DOCUMENT: file } },
    ];
  return null;
}

// Both local actions require a direct same-origin request. Keep their opt-in
// headers and body limits separate so one cannot authorize the other.
async function ReadDocumentRequest_(req, header, value, limit) {
  const h = req.headers;
  if (
    !["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress) ||
    !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h.host) ||
    h.origin !== (req.socket.encrypted ? "https://" : "http://") + h.host ||
    h["x-forwarded-for"] ||
    h.forwarded ||
    h[header] !== value ||
    h["content-type"] !== "application/json"
  )
    return { status: 403 };
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) return { status: 413 };
  }
  return { body: JSON.parse(raw) };
}

function IsVisibleHomePath_(rel) {
  return !!rel && !isAbsolute(rel) && !rel.split(/[\\/]/).some((part) => part.startsWith("."));
}

export async function HandleOpenDocument(req, res, run = promisify(execFile)) {
  const reply = (status) => {
    res.writeHead(status);
    res.end();
  };
  try {
    const { status, body } = await ReadDocumentRequest_(req, "x-sessiondae-open", "document", 8192);
    if (status) return reply(status);
    const { path } = body;
    if (
      typeof path !== "string" ||
      !isAbsolute(path) ||
      /^[\\/]{2}|[\x00-\x1f]/.test(path) ||
      path.slice(2).includes(":") ||
      path.split(/[\\/]/).includes("..")
    )
      return reply(400);
    if (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(path)) return reply(400);
    const file = await realpath(path);
    const rel = relative(await realpath(homedir()), file);
    const info = await stat(file);
    if (
      !IsVisibleHomePath_(rel) ||
      !info.isFile() ||
      (process.platform !== "win32" && info.mode & 0o111) ||
      !documents.has(extname(file).slice(1).toLowerCase())
    )
      return reply(415);
    const command = BuildOpenCommand_(process.platform, file);
    if (!command) return reply(501);
    await run(...command);
    return reply(204);
  } catch (err) {
    return reply(err.code === "ENOENT" ? 404 : 422);
  }
}

// Legacy quick-answer clients still save new files in their session workspace.
export async function CreateSideDocument(workspace, name, content, home = homedir()) {
  if (
    typeof workspace !== "string" ||
    !isAbsolute(workspace) ||
    typeof name !== "string" ||
    Buffer.byteLength(name) > 230 ||
    !/^[\p{L}\p{N}_][\p{L}\p{N}_. ()（）-]*\.(txt|md|markdown|csv|tsv|log|json|yaml|yml|xml|toml|html|htm|css)$/iu.test(
      name
    ) ||
    /^(con|prn|aux|nul|com\d|lpt\d)\s*\./i.test(name) ||
    typeof content !== "string" ||
    content.includes("\0") ||
    Buffer.byteLength(content) > 1000000
  )
    throw Error("invalid document");
  const root = await realpath(home);
  const dir = await realpath(workspace);
  const rel = relative(root, dir);
  if (!IsVisibleHomePath_(rel) || /^(Desktop|桌面)([\\/]|$)/i.test(rel)) throw Error("unsupported workspace");
  const parts = parse(name);
  for (let i = 0; i < 100; i++) {
    const filename = i ? parts.name + " (" + i + ")" + parts.ext : name;
    const path = join(dir, filename);
    let handle;
    try {
      handle = await open(path, "wx", 0o600);
    } catch (error) {
      if (error.code === "EEXIST") continue;
      throw error;
    }
    try {
      await handle.writeFile(content, "utf8");
    } finally {
      await handle.close();
    }
    return { path, name: filename };
  }
  throw Error("no available filename");
}

export async function HandleSaveSideDocument(ctx, req, res) {
  const reply = (code, data = {}) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  try {
    const { status, body } = await ReadDocumentRequest_(req, "x-sessiondae-save", "side-document", 2000000);
    if (status) return reply(status);
    const { session_id, name, content } = body;
    const session = ctx.session_store.Get(session_id);
    if (!session || session.read_only === true) return reply(403);
    return reply(201, await CreateSideDocument(session.workspace, name, content));
  } catch {
    return reply(422);
  }
}
