// web/server/services/workspace-files.mjs

// Only the node's live tool results or a trusted server-side producer can register
// a file. The HTTP surface accepts an opaque id, never a client-supplied path.
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DetectContainer_ } from "./bind-host.mjs";
import { IsSafeSessionId } from "./session-id.mjs";

const IN_CONTAINER = DetectContainer_();
const CHUNK_BYTES = 256 * 1024;
const OUTPUT_DIR = ".sessionDae-outputs";
const MIME = new Map([
  [".txt", "text/plain"],
  [".pdf", "application/pdf"],
  [".md", "text/markdown"],
  [".markdown", "text/markdown"],
  [".csv", "text/csv"],
  [".tsv", "text/tab-separated-values"],
  [".log", "text/x-log"],
  [".json", "application/json"],
  [".yaml", "application/yaml"],
  [".yml", "application/yaml"],
  [".xml", "application/xml"],
  [".toml", "application/toml"],
  [".html", "text/html"],
  [".htm", "text/html"],
  [".css", "text/css"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".cjs", "text/javascript"],
  [".ts", "text/typescript"],
  [".jsx", "text/jsx"],
  [".tsx", "text/tsx"],
  [".py", "text/x-python"],
  [".java", "text/x-java"],
  [".go", "text/x-go"],
  [".rs", "text/x-rust"],
  [".c", "text/x-c"],
  [".h", "text/x-c"],
  [".cpp", "text/x-c++"],
  [".hpp", "text/x-c++"],
  [".cc", "text/x-c++"],
  [".sh", "text/x-shellscript"],
  [".sql", "application/sql"],
  [".vue", "text/x-vue"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".bmp", "image/bmp"],
  [".avif", "image/avif"],
  [".svg", "image/svg+xml"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".mp4", "video/mp4"],
  [".mov", "video/quicktime"],
  [".webm", "video/webm"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".doc", "application/msword"],
  [".xls", "application/vnd.ms-excel"],
  [".ppt", "application/vnd.ms-powerpoint"],
  [".rtf", "application/rtf"],
  [".odt", "application/vnd.oasis.opendocument.text"],
  [".ods", "application/vnd.oasis.opendocument.spreadsheet"],
  [".odp", "application/vnd.oasis.opendocument.presentation"],
  [".pages", "application/vnd.apple.pages"],
  [".numbers", "application/vnd.apple.numbers"],
  [".keynote", "application/vnd.apple.keynote"],
  [".heic", "image/heic"],
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
  [".zip", "application/zip"],
]);
const pending = new WeakMap();

export function CanOpenLocalDocuments() {
  const ssh = process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY;
  return !IN_CONTAINER && !ssh &&
    (process.platform !== "linux" || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY));
}

class FileError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function Denied_() {
  throw new FileError(403, "forbidden");
}
function Changed_() {
  throw new FileError(409, "file_changed");
}

function Source_(ctx, sid) {
  if (!IsSafeSessionId(sid) || !ctx.config?.data_dir) Denied_();
  const session = ctx.session_store?.Get(sid);
  if (!session || session.workspace_missing || !session.workspace || !isAbsolute(session.workspace))
    Denied_();
  return {
    sid,
    workspace: resolve(session.workspace),
    root: realpathSync.native(session.workspace),
    manifest: join(ctx.config.data_dir, "sessions", sid, "workspace-files.json"),
  };
}

function Inside_(root, path) {
  const rel = relative(root, path);
  return rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

// Resolve against the session workspace, including the CLI's Windows junction.
// Resolve no symlinks below the authorized root. In particular a symlink cannot
// select another session's exports, even within a shared project.
function Target_(ctx, source, raw) {
  if (typeof raw !== "string" || !MIME.has(extname(raw).toLowerCase())) Denied_();
  const { sid, root, workspace } = source;
  const absolute = resolve(workspace, raw);
  const cwd = resolve(ctx.config.data_dir, "session-cwd", sid);
  let path = absolute;
  if (Inside_(workspace, absolute)) path = resolve(root, relative(workspace, absolute));
  else if (Inside_(cwd, absolute) && realpathSync.native(cwd) === root)
    path = resolve(root, relative(cwd, absolute));
  if (!Inside_(root, path)) {
    // Only an explicit, visible Desktop output. Never enumerate the Desktop.
    if (!CanOpenLocalDocuments() || !isAbsolute(raw) || raw !== path ||
        dirname(path) !== join(homedir(), "Desktop") || basename(path).startsWith(".")) Denied_();
    return path;
  }
  const parts = relative(root, path).split(sep);
  if (parts[0].toLowerCase() === OUTPUT_DIR && parts[1] !== sid) Denied_();
  return path;
}

function Fingerprint_(stat) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) Denied_();
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(":");
}

function Inspect_(path) {
  const stat = lstatSync(path, { bigint: true });
  const stamp = Fingerprint_(stat);
  if (realpathSync.native(path) !== path) Denied_();
  return { stamp, size: Number(stat.size) };
}

// Revalidate the open descriptor AND the name before returning any bytes.
// O_NONBLOCK also avoids hanging on a FIFO swapped in after the lstat.
async function WithFile_(ctx, record, consume) {
  const { file, root, stamp } = record;
  function CheckPath_() {
    const source = Source_(ctx, file.sessionId);
    if (source.root !== root || Target_(ctx, source, file.path) !== file.path) Denied_();
    if (Inspect_(file.path).stamp !== stamp) Changed_();
  }
  CheckPath_();
  const fd = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (Fingerprint_(await fd.stat({ bigint: true })) !== stamp) Changed_();
    const result = await consume(fd);
    if (Fingerprint_(await fd.stat({ bigint: true })) !== stamp) Changed_();
    CheckPath_();
    return result;
  } finally {
    await fd.close();
  }
}

async function Records_(source) {
  try {
    const entries = JSON.parse(await readFile(source.manifest, "utf8"));
    return entries.filter((entry) => entry?.root === source.root && entry.file?.sessionId === source.sid);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

async function Persist_(ctx, source, record) {
  const { file } = record;
  try {
    file.sha256 = await WithFile_(ctx, record, async (fd) => {
    const hash = createHash("sha256");
    for await (const bytes of fd.createReadStream({ autoClose: false, highWaterMark: CHUNK_BYTES })) {
      hash.update(bytes);
    }
    return hash.digest("hex");
  });
  } catch (error) {
    // macOS may grant the writer Desktop access but deny the web service.
    // Retain only the content of a confirmed, complete small TXT write.
    if (!["EPERM","EACCES"].includes(error.code) || !record.snapshot) throw error;
    file.sha256 = createHash("sha256").update(record.snapshot).digest("hex");
  }
  const rows = await Records_(source);
  const previous = rows.find((row) => row.file.path === file.path);
  if (previous) file.id = previous.file.id;
  const next = rows.filter((row) => row.file.path !== file.path);
  next.push(record);
  const tmp = source.manifest + "." + randomUUID() + ".tmp";
  await mkdir(dirname(source.manifest), { recursive: true, mode: 0o700 });
  try {
    await writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    if (Source_(ctx, source.sid).root !== source.root) Denied_();
    await rename(tmp, source.manifest);
  } finally {
    await unlink(tmp).catch(() => {});
  }
  return file;
}

// Capture identity immediately when the tool completes. Hash asynchronously and
// serialize manifest writes per session so parallel tool results cannot clobber
// each other. Both read routes wait for already-observed results to settle.
export async function RegisterWorkspaceFile(ctx, sid, raw_path, message_id, tool_use_id, writtenText) {
  const source = Source_(ctx, sid);
  const path = Target_(ctx, source, raw_path);
  const { size, stamp } = Inspect_(path);
  const file = {
    id: randomUUID(),
    name: basename(path),
    path,
    size,
    version: randomUUID(),
    mime: MIME.get(extname(path).toLowerCase()),
    sessionId: sid,
    toolUseId: tool_use_id,
    toolKey: tool_use_id ? "tool:" + tool_use_id : undefined,
    messageId: typeof message_id === "string" ? message_id : undefined,
  };
  if (!pending.has(ctx)) pending.set(ctx, new Map());
  const writes = pending.get(ctx);
  const prior = writes.get(sid) ?? Promise.resolve();
  const snapshot = !Inside_(source.root,path) && file.mime === "text/plain" &&
    typeof writtenText === "string" && size <= CHUNK_BYTES && Buffer.byteLength(writtenText) === size
      ? writtenText : undefined;
  const task = prior.then(() => Persist_(ctx, source, { file, root: source.root, stamp, snapshot }));
  const barrier = task.catch(() => {});
  writes.set(sid, barrier);
  try {
    return await task;
  } finally {
    if (writes.get(sid) === barrier) writes.delete(sid);
  }
}

function Snapshot_(source, target) {
  const files = new Map();
  try {
    if (target) return files.set(target, Inspect_(target).stamp);
    const dir = join(source.root, OUTPUT_DIR, source.sid);
    if (realpathSync.native(dir) !== dir) Denied_();
    for (const name of readdirSync(dir)) {
      // Directory diffs cannot distinguish helper scripts from deliverables.
      // Source files require an explicit tool target.
      const mime = MIME.get(extname(name).toLowerCase());
      if (!mime || /^(text\/x-|text\/(java|type)script|text\/[jt]sx)/.test(mime)) continue;
      const path = join(dir, name);
      try {
        files.set(path, Inspect_(path).stamp);
      } catch {
        /* not a regular output */
      }
    }
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  return files;
}

// Track explicit output operands only. Never scan the project or use a
// filename from assistant prose, tool stdout, or a replay as authority.
function ScriptTargets_(ctx, source, command) {
  const paths = new Set();
  const outputs = /(?:(?<![2>])>>?\s*|\btee\s+(?:-a\s+)?|(?:^|\s)(?:-o\s+|--output[= ])|\b(?:open|Canvas|save|savefig|saveas|write_text|write_bytes|writeFileSync|writeFile|Path|PdfWriter|to_csv|to_excel|to_json|output|imwrite|Document|Workbook|ExcelWriter)\s*\(\s*|\b(?:out|output|file_?path|filename|(?:pdf|docx|xlsx|pptx|image|output|out)_path)\s*=\s*)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|<>()'"]+))/gim;
  // Recognize literal pathlib joins without evaluating the script.
  const script = command.slice(0,65536);
  const cwd = /^\s*cwd\s*=\s*Path\.cwd\(\)\s*$/m.test(script);
  const normalized = script.replace(/(\b(?:out|output|file_?path|filename|\w+_path)\s*=\s*)(cwd|Path\.cwd\(\)|Path\(["']\.["']\))\s*\/\s*(?=["'])/g,
    (all,prefix,base)=>base==="cwd" && !cwd ? all : prefix);
  for (const match of normalized.matchAll(outputs)) {
    const raw = match[1] ?? match[2] ?? match[3];
    if (!raw || /[$`*?\\]/.test(raw) || raw.split("/").some(part=>part.startsWith(".") && part!==".")) continue;
    try {
      const path = Target_(ctx,source,raw);
      if (Inside_(source.root,path)) paths.add(path);
    } catch { /* unsupported output */ }
    if (paths.size >= 16) break;
  }
  return [...paths];
}

function CallSnapshot_(source, call) {
  if (!call.targets) return Snapshot_(source,call.path);
  const result = new Map();
  for (const path of call.targets) {
    for (const [name,stamp] of Snapshot_(source,path)) result.set(name,stamp);
  }
  return result;
}

function Succeeded_(event) {
  const result = event.content.tool_result;
  // Current OSC emitters omit is_error. Also recognize their error wrappers.
  return (
    !event.content.is_error &&
    !event.metadata?.is_error &&
    !event.is_error &&
    !["error", "failed", "cancelled", "interrupted"].includes(event.status) &&
    typeof result === "string" &&
    !/<tool_use_error>|<error>|^Exit code [1-9]\d*\b/im.test(result)
  );
}

// Called only by the live tap. Keep correlation state on that PTY's entry, so
// teardown discards unfinished calls and historical replays cannot grant access.
export function ObserveWorkspaceTool_(ctx, sid, entry, event) {
  const { tool_name, tool_args, tool_use_id } = event.content ?? {};
  if (typeof tool_use_id !== "string" || !tool_use_id || !ctx.config?.data_dir) return;
  const key = JSON.stringify([event.agent_id, tool_use_id]);
  if (event.type === "tool_call") {
    if (!["Write", "Edit", "MultiEdit", "Bash"].includes(tool_name)) return;
    const source = Source_(ctx, sid);
    const calls = (entry.workspace_calls_ ??= new Map());
    if (calls.has(key)) return;
    const call = { root: source.root, message_id: event.message_id ?? event.id };
    if (tool_name === "Bash") {
      const command = tool_args?.command;
      if (typeof command !== "string") return;
      if (!command.replaceAll("\\", "/").includes(OUTPUT_DIR + "/" + sid)) {
        call.targets = ScriptTargets_(ctx,source,command);
        if (!call.targets.length) return;
      }
    } else {
      call.path = Target_(ctx, source, tool_args?.file_path);
      if (tool_name === "Write" && !Inside_(source.root,call.path) &&
          typeof tool_args.content === "string" && tool_args.content.length <= CHUNK_BYTES)
        call.writtenText = tool_args.content;
    }
    // A directory diff cannot attribute overlapping scripts to a single
    // successful call. Fail closed even when the failed result arrives first.
    const dir = join(source.root, OUTPUT_DIR, sid);
    for (const other of calls.values()) {
      const left = other.targets ?? (other.path ? [other.path] : null);
      const right = call.targets ?? (call.path ? [call.path] : null);
      const overlap = left && right ? left.some(path => right.includes(path))
        : (left ?? right)?.some(path => dirname(path) === dir) ?? true;
      if (overlap) {
        other.ambiguous = call.ambiguous = true;
      }
    }
    call.before = CallSnapshot_(source, call);
    if (calls.size >= 128) calls.delete(calls.keys().next().value);
    calls.set(key, call);
    return;
  }
  const call = entry.workspace_calls_?.get(key);
  if (!call) return;
  entry.workspace_calls_.delete(key);
  if (call.ambiguous || !Succeeded_(event)) return;
  const source = Source_(ctx, sid);
  if (source.root !== call.root) return;
  for (const [path, stamp] of CallSnapshot_(source, call)) {
    if (call.before.get(path) === stamp) continue;
    RegisterWorkspaceFile(ctx, sid, path, call.message_id, tool_use_id, call.writtenText).catch(() => {});
  }
}

function ParseInteger_(raw) {
  if (!/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw new FileError(400, "invalid_range");
  return Number(raw);
}

// A desktop output remains bound to its original workspace and session.
function VisibleToRequest_(source, file, req) {
  if (Inside_(source.root, file.path)) return true;
  const h = req.headers;
  return req.gate_auth?.ok === true && ["local", "cookie"].includes(req.gate_auth.mode) &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress) &&
    !h.forwarded && !h["x-forwarded-for"] && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h.host);
}

async function ReadChunk_(ctx, rows, query) {
  const record = rows.find((row) => row.file.id === query.id);
  if (!record || !query.id) Denied_();
  const { version, size } = record.file;
  if (!query.version || query.version !== version) Changed_();
  const offset = ParseInteger_(query.offset);
  const length = ParseInteger_(query.length);
  if (length < 1 || length > CHUNK_BYTES || offset > size) throw new FileError(416, "invalid_range");
  return WithFile_(ctx, record, async (fd) => {
    const buffer = Buffer.alloc(Math.min(length, size - offset));
    let n = 0;
    while (n < buffer.length) {
      const { bytesRead } = await fd.read(buffer, n, buffer.length - n, offset + n);
      if (bytesRead === 0) Changed_();
      n += bytesRead;
    }
    return { offset, b64: buffer.toString("base64"), version, total: size };
  }).catch(error => {
    const source = Source_(ctx, record.file.sessionId);
    const path = record.file.path;
    if (!["EPERM","EACCES"].includes(error.code) || !record.snapshot ||
        Inside_(source.root,path) || Target_(ctx, source, path) !== path ||
        Inspect_(path).stamp !== record.stamp ||
        createHash("sha256").update(record.snapshot).digest("hex") !== record.file.sha256) throw error;
    const bytes = Buffer.from(record.snapshot).subarray(offset,offset+length);
    return { offset, b64: bytes.toString("base64"), version:record.file.version,total:size };
  });
}

export async function HandleWorkspaceFiles(ctx, req, res, chunk = false) {
  function Reply_(status, body) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
    res.end(JSON.stringify(body));
  }
  try {
    if (req.gate_auth?.ok === false) Denied_();
    const sid = req.query.session_id;
    await pending.get(ctx)?.get(sid);
    const source = Source_(ctx, sid);
    const rows = (await Records_(source)).filter(({ file }) => VisibleToRequest_(source, file, req));
    if (chunk) return Reply_(200, await ReadChunk_(ctx, rows, req.query));
    if (Source_(ctx, sid).root !== source.root) Denied_();
    const files = [];
    for (const { file, stamp } of rows) {
      try {
        const path = Target_(ctx, source, file.path);
        if (path === file.path && Inspect_(path).stamp === stamp) files.push(file);
      } catch {
        /* inaccessible, deleted or replaced */
      }
    }
    return Reply_(200, { files, localOpen: CanOpenLocalDocuments() });
  } catch (err) {
    if (err instanceof FileError) return Reply_(err.status, { error: err.message });
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return Reply_(410, { error: "file_unavailable" });
    return Reply_(403, { error: "forbidden" });
  }
}
