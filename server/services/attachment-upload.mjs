// web/server/services/attachment-upload.mjs
//
// 附件分片上传/端点服务(spec 2026-09-23 §4.2/§4.3/§7.1/§7.2/§7.4/§7.15)。
//
// - POST /api/upload/chunk:body 为 octet-stream 原始字节,单片硬上限
//   MAX_CHUNK_BYTES(16MB = 2×目标片 8MB,总大小无上限 §7.2);offset 三语义
//   (== 追加 / < 覆写对齐,幂等 / > GAP 400 禁稀疏洞);finalize 显式
//   (finalize=1)或隐式(offset+body.length==total_bytes)触发,kind 显式
//   分流主文件/缩略图两套收尾。
// - finalize 同步段约束(§7.8 Y4):去重/反查→rename→认领/patch→登记→
//   原子写在单一同步段内完成,body 缓冲完毕后零 await —— Node 单线程的
//   串行性只在关键段无 await 间隙时成立,否则同名并发 finalize 交错、后
//   rename 静默覆盖先 rename。本模块全量零 await(body 缓冲走事件回调)。
// - R4 幂等:kind=file finalize 命中已登记 upload_id → 原样返回既有条目,
//   零副作用(丢包后整片重试/零长度确认探测都收敛到这一条);GET status
//   对已 finalize 的 upload_id 反查 manifest 报 received==size(≠0),防
//   客户端把「已完成」误判成「从未开始」而全量重传。
// - kind=thumb:不进 manifest、无 added 广播(防悬浮窗伪附件行)。主文件
//   已 finalize → .thumbs/ 落位 + PatchAttachment_ 置 has_thumb;主文件上
//   传中 → .thumbs/.pending/ 暂存、主文件收尾认领;主文件已消亡 → 404,
//   thumb 自身 .part 原地留 TTL。
// - 错误码契约(§3a,修 D6):SendError_ 第 4 参可选稳定码 ——
//   INVALID_PARAMS / RELAY_DISABLED / SESSION_NOT_FOUND /
//   CHUNK_TOO_LARGE / GAP / SIZE_MISMATCH / ATTACHMENT_NOT_FOUND。
//   body 只增 code 字段,error 仍首位(旧客户端读 error 不受影响,向后
//   兼容);500 兜底两处无码(客户端按 5xx 全瞬态处理,码不改变行为)。
// - 墓碑守卫(§3b,修 D5):chunk body 是异步 buffer 的,入口 guard 只
//   覆盖请求到达时刻;'end' 到达时重查会话 —— 已删会话丢弃已 buffer
//   的 body 回 404 SESSION_NOT_FOUND,绝不进写盘链(其 EnsureAttachments
//   Dir_/mkdirSync 会把已删除的 sessions/{sid}/attachments/ 整树复活,
//   破坏「目录生命周期 = 会话生命周期」)。重查位于全部落盘点之前,
//   一处补齐覆盖 chunk/finalize/thumb 全部写路径。
// - orphan TTL 清扫:wall-clock mtime 判据(防抖铁律:不看任何 status 字
//   段),只扫 .partial/*.part 与 .thumbs/.pending/*.thumb;成品文件与
//   .thumbs/ 成品绝不被碰。三触发器:启动 + 10min 周期 + finalize/404
//   收尾时同会话增量扫(SweepSessionOrphans_,只碰本会话两目录)。

import {
  constants, copyFileSync, closeSync,
  createReadStream,
  existsSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { hashChunk, contentOf } from "./attachment-content.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeAttachmentUpdateMessage } from "../protocol.mjs";
import { ReadJsonBodyDestroy } from "../utils/json-body.mjs";
import {
  DedupeFilename_,
  DedupeRelPath_,
  EnsureAttachmentsDir_,
  GetAttachmentsDir_,
  GetRegistry,
  PatchAttachment_,
  RegisterAttachment_,
  RejectRelayAttachments_,
  RemoveAttachment_,
  ResolveAttachmentFile_,
  SanitizeFilename_,
  SanitizeRelPath_,
} from "./attachment-registry.mjs";
import { AssertSafeSessionId } from "./session-id.mjs";

// 单片硬上限:2×目标片,超限 413 + destroy(§4.2)。
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
// orphan 分片 TTL(wall-clock ms;判据 statSync().mtimeMs,§7.4)。
export const ATTACHMENT_ORPHAN_TTL_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
// .partial/ 文件名载体:upload_id 直接拼路径,白名单防路径注入(§4.2)。
const UPLOAD_ID_RE = /^[a-z0-9-]{8,64}$/;
const MAX_DELETE_BODY_BYTES = 64 * 1024;

function SendJson_(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function SendError_(res, status, message, code) {
  SendJson_(res, status, { error: message, ...(code ? { code } : {}) });
}

// 5 个附件端点统一入口守卫(集中错误映射,§7.1/§7.9):sid 安全性(400)
// → relay guard(400)→ 会话存在性(404)。relay 判定在前:happy- 会话无
// 论存在与否一律 400。返回 true 表示已应答、调用方应立即 return。
// 稳定码(§3a):INVALID_PARAMS / RELAY_DISABLED / SESSION_NOT_FOUND。
function GuardEndpoint_(ctx, sid, res) {
  try {
    AssertSafeSessionId(sid);
  } catch {
    SendError_(res, 400, "Invalid session id", "INVALID_PARAMS");
    return true;
  }
  try {
    RejectRelayAttachments_(sid);
  } catch (err) {
    SendError_(res, err.status || 400, err.message, "RELAY_DISABLED");
    return true;
  }
  if (ctx.session_store.Get(sid) == null) {
    SendError_(res, 404, "session not found", "SESSION_NOT_FOUND");
    return true;
  }
  return false;
}

// upload_id 反查 manifest(§4.2 R4 幂等锚 + §7.15 late-thumb 反查锚)。
function FindByUploadId_(ctx, sid, upload_id) {
  const hit = GetRegistry(ctx, sid).attachments.find((a) => a.upload_id === upload_id || a.reused_uploads?.includes(upload_id));
  return hit === undefined ? null : hit;
}

// 分片协议不上传 content_type(§4.2 query 面没有该参数);is_image 与
// Content-Type 由扩展名推导。只映射位图格式 —— svg 等可含脚本的类型不进
// image/* 映射(直接 GET 端点会以 manifest Content-Type 内联回给同源浏览
// 器,image/svg+xml 是存储型 XSS 面),按 octet-stream 回退 + is_image
// false 走类型图标。
const IMAGE_MIME_BY_EXT_ = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["bmp", "image/bmp"],
  ["avif", "image/avif"],
]);

function DetectContentType_(stored_filename) {
  const ext = extname(stored_filename).slice(1).toLowerCase();
  const mime = IMAGE_MIME_BY_EXT_.get(ext);
  return mime === undefined
    ? { content_type: "application/octet-stream", is_image: false }
    : { content_type: mime, is_image: true };
}

// ---- POST /api/upload/chunk(分片写入 + finalize,§4.2) ----

function ParseChunkQuery_(url) {
  const q = url.searchParams;
  const session_id = q.get("session_id");
  if (session_id == null || session_id === "") return { error: "session_id required" };
  const upload_id = q.get("upload_id");
  if (upload_id == null || !UPLOAD_ID_RE.test(upload_id)) return { error: "invalid upload_id" };
  const kind = q.get("kind") ?? "file";
  if (kind !== "file" && kind !== "thumb") return { error: "invalid kind" };
  const for_upload_id = q.get("for_upload_id");
  if (kind === "thumb" && (for_upload_id == null || !UPLOAD_ID_RE.test(for_upload_id))) {
    return { error: "for_upload_id required for kind=thumb" };
  }
  const filename = q.get("filename");
  if (kind === "file" && (filename == null || filename === "")) {
    return { error: "filename required" };
  }
  const total_bytes_raw = q.get("total_bytes");
  if (total_bytes_raw == null) return { error: "total_bytes required" };
  const total_bytes = Number(total_bytes_raw);
  if (!Number.isInteger(total_bytes) || total_bytes < 1) return { error: "invalid total_bytes" };
  const offset_raw = q.get("offset");
  if (offset_raw == null) return { error: "offset required" };
  const offset = Number(offset_raw);
  if (!Number.isInteger(offset) || offset < 0) return { error: "invalid offset" };
  if (offset > total_bytes) return { error: "offset beyond total_bytes" };
  // ---- attach-overhaul §6.3(MR-D):文件夹上传三元组 ----
  // relpath:文件在文件夹内的相对路径(kind=file 专属;thumb 无)。
  // root:文件夹共享 upload_root(白名单同 upload_id,防路径注入)。
  // root_token:文件夹根注入名(#token 载体,登记进 manifest)。
  const relpath_raw = q.get("relpath");
  const root = q.get("root");
  const root_token = q.get("root_token");
  if (root != null && root !== "" && !UPLOAD_ID_RE.test(root)) return { error: "invalid root" };
  let relpath = null;
  if (kind === "file" && relpath_raw != null && relpath_raw !== "") {
    try {
      relpath = SanitizeRelPath_(relpath_raw);
    } catch {
      return { error: "invalid relpath" };
    }
    if (relpath === null) return { error: "invalid relpath" };
  }
  let sanitized_root_token = null;
  if (root_token != null && root_token !== "") {
    sanitized_root_token = SanitizeFilename_(root_token);
  }
  return {
    query: {
      session_id,
      upload_id,
      kind,
      for_upload_id,
      filename,
      total_bytes,
      offset,
      relpath,
      upload_root: root != null && root !== "" ? root : null,
      root_token: sanitized_root_token,
      finalize: q.get("finalize") === "1",
    },
  };
}

export function HandleUploadChunk(ctx, req, res) {
  let query;
  try {
    const parsed = ParseChunkQuery_(new URL(req.url, "http://localhost"));
    if (parsed.error !== undefined) {
      SendError_(res, 400, parsed.error, "INVALID_PARAMS");
      return;
    }
    query = parsed.query;
  } catch {
    SendError_(res, 400, "invalid request url", "INVALID_PARAMS");
    return;
  }
  if (GuardEndpoint_(ctx, query.session_id, res)) return;

  // body 缓冲:单片内存上界(§4.2;修旧 upload.mjs 全量内存缓冲的同类根
  // 因),超限 413 + destroy。缓冲完毕后进入纯同步段(无异步间隙)。
  const chunks = [];
  let buffered = 0;
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    buffered += chunk.length;
    if (buffered > MAX_CHUNK_BYTES) {
      aborted = true;
      // 延迟断连:立即 req.destroy() 会把 413 状态行一起 RST,客户端只看
      // 到网络错误而非 413。先注册 finish 监听再应答(同步 finish 的 mock
      // 才收得到事件),应答 flush 完(finish)才断;finish 不来(对端不
      // 读)由兜底 timer 断。unref 不阻止进程退出。
      const destroy_fallback = setTimeout(() => req.destroy(), 500);
      if (destroy_fallback != null && typeof destroy_fallback.unref === "function") {
        destroy_fallback.unref();
      }
      res.once("finish", () => {
        clearTimeout(destroy_fallback);
        req.destroy();
      });
      SendError_(res, 413, "chunk exceeds single-chunk limit", "CHUNK_TOO_LARGE");
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (aborted) return;
    // 墓碑守卫(修 D5,§3b):入口 guard 只覆盖请求到达时刻,body 是异
    // 步 buffer 的 —— 'end' 到达时重查会话。已删会话 → 丢弃已 buffer
    // 的 body 回 404,绝不进 WriteChunkAndFinalize_:其后 WritePart
    // Chunk_/FinalizeFile_/FinalizeThumb_ 的 EnsureAttachmentsDir_/
    // mkdirSync 会把已删除的 sessions/{sid}/attachments/ 整树复活(破坏
    // 「目录生命周期 = 会话生命周期」)。重查位于全部落盘点之前,一处
    // 补齐覆盖 chunk/finalize/thumb 全部写路径。
    if (ctx.session_store.Get(query.session_id) == null) {
      SendError_(res, 404, "session not found", "SESSION_NOT_FOUND");
      return;
    }
    try {
      const body = Buffer.concat(chunks);
      if (query.offset + body.length > query.total_bytes) {
        SendError_(res, 400, "offset + chunk length beyond total_bytes", "INVALID_PARAMS");
        return;
      }
      WriteChunkAndFinalize_(ctx, query, body, res);
    } catch (err) {
      console.error("[attachment-upload] chunk error:", err);
      if (!res.headersSent) SendError_(res, 500, "upload failed");
    }
  });
  req.on("error", () => {
    aborted = true;
  });
}

// relpath 跨片一致性(attach-overhaul §6.3 定论):服务端不存 per-upload
// 状态,首片把 sanitized relpath 写进 .partial/<upload_id>.meta 伴文件;
// 后续片读 meta 对账,不一致 → 400 INVALID_PARAMS(响亮拒绝,绝不落错位
// 字节)。meta 缺失(旧客户端/首片无 relpath)→ 视为无 relpath;新片带
// relpath 且 meta 缺失 → 首片语义,写 meta。meta 与 .part 同生命周期:
// finalize 后删;orphan 清扫同扫 *.meta(TTL 判据同 .part)。
function CheckAndRecordRelPathMeta_(ctx, q, res) {
  if (q.relpath == null) return true; // 旧客户端路径:无 relpath,零新状态
  const partial_dir = join(EnsureAttachmentsDir_(ctx, q.session_id), ".partial");
  const meta_path = join(partial_dir, q.upload_id + ".meta");
  let recorded = null;
  if (existsSync(meta_path)) {
    try {
      recorded = JSON.parse(readFileSync(meta_path, "utf8")).relpath;
    } catch {
      recorded = null; // 损坏 meta:视为无记录,重建(修复式)
    }
  }
  if (recorded !== null && recorded !== q.relpath) {
    SendError_(res, 400, "relpath mismatch for upload_id", "INVALID_PARAMS");
    return false;
  }
  if (recorded === null) {
    mkdirSync(partial_dir, { recursive: true });
    writeFileSync(meta_path, JSON.stringify({ relpath: q.relpath }));
  }
  return true;
}

// 同步写入 + finalize 分发。零 await:与 FinalizeFile_/FinalizeThumb_
// 同属 body 缓冲完毕后的单一同步段(§4.2/§7.8)。
function WriteChunkAndFinalize_(ctx, q, body, res) {
  const finalize = q.finalize || q.offset + body.length === q.total_bytes;
  if (finalize && q.kind === "file") {
    // R4 幂等前置:已 finalize 的 upload_id 直接回既有条目,零副作用。必
    // 须先于写段 —— 最终片响应丢失后的整片重试/零长度确认探测到达时
    // .part 已被收尾 rename 走,若先写会撞 GAP 判定而非幂等命中。
    const existing = FindByUploadId_(ctx, q.session_id, q.upload_id);
    if (existing !== null) {
      SendJson_(res, 200, { attachment: existing, token: "#" + existing.filename });
      return;
    }
  }
  if (!CheckAndRecordRelPathMeta_(ctx, q, res)) return; // relpath 不一致:400 已应答
  const received = WritePartChunk_(ctx, q, body, res);
  if (received === null) return; // GAP:400 已应答
  if (q.kind === "file") {
    const path = join(GetAttachmentsDir_(ctx, q.session_id), ".partial", q.upload_id + ".part");
    q.sha256 = hashChunk(path, q.offset, body, received, finalize);
  }
  if (finalize) {
    if (q.kind === "thumb") FinalizeThumb_(ctx, q.session_id, q, received, res);
    else FinalizeFile_(ctx, q.session_id, q, received, res);
    return;
  }
  SendJson_(res, 200, { received });
}

// offset 三语义写入(§4.2)。返回写后 .part 字节数(权威 received);GAP
// 时应答 400 并返回 null。
function WritePartChunk_(ctx, q, body, res) {
  const partial_dir = join(EnsureAttachmentsDir_(ctx, q.session_id), ".partial");
  mkdirSync(partial_dir, { recursive: true });
  const part_path = join(partial_dir, q.upload_id + ".part");
  const exists = existsSync(part_path);
  const current = exists ? statSync(part_path).size : 0;
  if (q.offset > current) {
    // 禁止稀疏洞:客户端必须先 GET status 对齐(§4.2)
    SendError_(res, 400, "GAP: offset beyond received; query /api/upload/status first", "GAP");
    return null;
  }
  if (body.length > 0 || !exists) {
    if (exists) {
      // offset < current:truncate 到 offset 再覆写(断点重传对齐,幂等);
      // offset == current:定位写入即追加。
      const fd = openSync(part_path, "r+");
      try {
        if (q.offset < current) ftruncateSync(fd, q.offset);
        writeSync(fd, body, 0, body.length, q.offset);
      } finally {
        closeSync(fd);
      }
    } else {
      // current == 0(GAP 判定已保证 offset == 0):创建并写首片。
      const fd = openSync(part_path, "w");
      try {
        writeSync(fd, body, 0, body.length, q.offset);
      } finally {
        closeSync(fd);
      }
    }
  }
  return statSync(part_path).size;
}

// 逐级 mkdir + lstat symlink 断言(attach-overhaul §6.3,defense-in-depth):
// relpath 字符串注入面已被 SanitizeRelPath_ 断掉(`..` 段丢弃、每段过
// SanitizeFilename_);此处再保证「finalize rename 的目标树服务端自建且
// 每级非 symlink」—— 即便磁盘被外部预置 symlink 目录段,rename 也不
// 逃出 attachments 树。命中 symlink → 抛错,调用方 400 收口(.part 复
// 原不丢)。
function EnsureTreeNoSymlink_(abs_dir, segments) {
  let current = abs_dir;
  mkdirSync(current, { recursive: true });
  for (const segment of segments) {
    current = join(current, segment);
    if (existsSync(current)) {
      const st = lstatSync(current);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error("symlink or non-directory in relpath tree");
      }
    } else {
      mkdirSync(current);
    }
  }
  return current;
}

// kind=file 主文件收尾(§4.2)。CRITICAL SEGMENT:纯同步段,零 await ——
// 去重/反查→rename→认领→登记→广播必须在无 await 间隙的单一同步段内完成。
// attach-overhaul §6.3(MR-D):relpath 条目落 attachments/<upload_root>/
// <deduped relpath> 目录树;relpath 缺省 → 平铺行为字节不变(v1 兼容钉)。
function FinalizeFile_(ctx, sid, q, received, res) {
  if (received !== q.total_bytes) {
    // .part 保留供续传补齐(§4.2 收尾 1 / §7.3)
    SendError_(res, 400, "SIZE_MISMATCH: received " + received + " of " + q.total_bytes + " bytes", "SIZE_MISMATCH");
    return;
  }
  // R4 幂等(WriteChunkAndFinalize_ 已前置一次;此处是文档化结构位,双保险)
  const existing = FindByUploadId_(ctx, sid, q.upload_id);
  if (existing !== null) {
    SendJson_(res, 200, { attachment: existing, token: "#" + existing.filename });
    return;
  }
  const dir = EnsureAttachmentsDir_(ctx, sid);
  const part_path = join(dir, ".partial", q.upload_id + ".part");
  const meta_path = join(dir, ".partial", q.upload_id + ".meta");
  const has_relpath = q.relpath != null;
  if (has_relpath && q.upload_root == null) {
    // relpath 必须伴随 root(文件夹共享 upload_root);无 root 的 relpath
    // 拒绝 —— 防顶层树无主散落。
    SendError_(res, 400, "relpath requires root", "INVALID_PARAMS");
    return;
  }
  // Only reuse a logical entry within this session. Directory members
  // require their own paths, even when their contents match a flat file.
  let cloneSource;
  for (const item of GetRegistry(ctx, sid).attachments) {
    if (item.size !== received) continue;
    const path = ResolveAttachmentFile_(ctx, sid, item.id)?.file_path;
    if (!path || contentOf(dir, path, item) !== q.sha256) continue;
    const sameTarget = has_relpath
      ? item.root === q.upload_root && item.relpath === q.relpath
      : !item.relpath && DetectContentType_(item.filename).content_type === DetectContentType_(q.filename).content_type;
    if (!sameTarget) {
      cloneSource = path;
      continue;
    }
    const reused = PatchAttachment_(ctx, sid, item.id, {
      reused_uploads: [...(item.reused_uploads ?? []), q.upload_id],
      sha256: q.sha256, content_mtime: statSync(path).mtimeMs,
    });
    rmSync(part_path, {force:true});
    rmSync(meta_path, {force:true});
    rmSync(join(dir, ".thumbs", ".pending", q.upload_id + ".thumb"), {force:true});
    SendJson_(res, 200, {attachment:reused, token:"#"+reused.filename});
    return;
  }
  let target_abs; // rename 目标绝对路径(成功时)
  let stored; // 存储末段(display token 载体)
  let stored_relpath = null; // dedupe 后的完整 relpath(entry 字段)
  if (has_relpath) {
    // 树落盘:dedupe 域 = relpath 精确碰撞(跨目录同名不互踩);目录树逐
    // 级 mkdir + symlink 断言;target = <root_dir>/<relpath>。
    stored_relpath = DedupeRelPath_(ctx, sid, q.relpath, q.upload_root);
    const segments = stored_relpath.split("/");
    stored = segments[segments.length - 1];
    let tree_parent;
    try {
      tree_parent = EnsureTreeNoSymlink_(join(dir, q.upload_root), segments.slice(0, -1));
    } catch {
      SendError_(res, 400, "invalid relpath tree", "INVALID_PARAMS");
      return;
    }
    target_abs = join(tree_parent, stored);
  } else {
    // sanitize 先于 dedupe:upload 路由消费映射后的存储名(保留名/语法字符
    // 已归一);display_name 在条目里保留用户原名(§4.5)
    const sanitized = SanitizeFilename_(q.filename);
    stored = DedupeFilename_(ctx, sid, sanitized);
    target_abs = join(dir, stored);
  }
  // Reflinks preserve independent edits. On unsupported filesystems
  // keep the already uploaded bytes, never create shared writable hardlinks.
  if (cloneSource) {
    try {
      copyFileSync(cloneSource, target_abs, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
      rmSync(part_path, {force:true});
    } catch { renameSync(part_path, target_abs); }
  } else renameSync(part_path, target_abs);
  // 缩略图认领:thumb 先行收尾的 .pending 暂存(§4.2 收尾 4 / §7.15)。
  // 认领兜底:.pending 缺失但 .thumbs/{stored}.thumb 在盘 → 持久化失败重
  // 试窗自愈 —— 上次 Register 抛错前 thumb 已被认领 rename 走、.part 已复
  // 原,同形重试走不到上面的认领分支;不兜底则 has_thumb 永久 false 而字
  // 节在盘。安全性:DedupeFilename_/DedupeRelPath_ 保证 stored 相对
  // manifest 现状唯一,盘上该名只可能是本 upload 的认领遗留(或同 upload
  // 的崩溃窗孤儿)。
  const pending_thumb_path = join(dir, ".thumbs", ".pending", q.upload_id + ".thumb");
  const claimed_thumb_path = join(dir, ".thumbs", stored + ".thumb");
  let has_thumb = false;
  if (existsSync(pending_thumb_path)) {
    renameSync(pending_thumb_path, claimed_thumb_path);
    has_thumb = true;
  } else if (existsSync(claimed_thumb_path)) {
    has_thumb = true;
  }
  const detected = DetectContentType_(stored);
  let entry;
  try {
    entry = RegisterAttachment_(ctx, sid, {
      upload_id: q.upload_id,
      sha256: q.sha256, content_mtime: statSync(target_abs).mtimeMs,
      filename: stored,
      display_name: q.filename,
      size: q.total_bytes,
      content_type: detected.content_type,
      is_image: detected.is_image,
      has_thumb,
      created_at: Date.now(),
      ...(has_relpath
        ? { relpath: stored_relpath, root: q.upload_root, root_token: q.root_token }
        : {}),
    });
  } catch (err) {
    // failed-entry 复用防护(t-1 R2 tracker):本次 entry 对象已被 Register
    // 内部补 id 但从未进缓存/磁盘,绝不复用 —— 重试路径重建全新对象。
    // rename 回 .part:同 upload_id 的续传/重试仍可能(.partial 复原);
    // 已认领的 .thumbs/{stored}.thumb 不回滚 —— 同形重试由上方认领兜底
    // existsSync 自愈 has_thumb;仅换名重试才留有界孤儿(§6 debt 8 同类)。
    // relpath 形态下 meta 保留(与 .part 同生命周期,同 upload 重试用)。
    renameSync(target_abs, part_path);
    throw err;
  }
  // meta 生命周期与 .part 一致:finalize 成功即删(orphan 清扫只兜中断残留)。
  if (has_relpath) rmSync(meta_path, { force: true });
  Broadcast(ctx, MakeAttachmentUpdateMessage(sid, "added", entry));
  SendJson_(res, 200, { attachment: entry, token: "#" + stored });
  // §4.2 清扫第三触发器:finalize 收尾顺手增量扫本会话 orphan(纯同步段
  // 尾部调用,不引入异步间隙;不进幂等/失败早退分支 —— R4 钉零副作用)。
  SweepSessionOrphans_(ctx, sid, Date.now());
}

// kind=thumb 缩略图收尾(§4.2/§7.15)。不进 manifest、无 added 广播 ——
// 缩略图不是附件,悬浮窗不得出现伪附件行。纯同步段,零 await。
function FinalizeThumb_(ctx, sid, q, received, res) {
  if (received !== q.total_bytes) {
    SendError_(res, 400, "SIZE_MISMATCH: received " + received + " of " + q.total_bytes + " bytes", "SIZE_MISMATCH");
    return;
  }
  const dir = EnsureAttachmentsDir_(ctx, sid);
  const thumb_part_path = join(dir, ".partial", q.upload_id + ".part");
  const main_entry = FindByUploadId_(ctx, sid, q.for_upload_id);
  if (main_entry !== null) {
    const thumbs_dir = join(dir, ".thumbs");
    mkdirSync(thumbs_dir, { recursive: true });
    // 写路径逃逸断言(镜像读路径 ResolveAttachmentFile_ 的前缀断言):有
    // 意 defense-in-depth 而非死代码 —— 触发前提是 manifest 已被磁盘级篡
    // 改,该层失守时此处仍保证 rename 不出 .thumbs 树,按 404 收口。
    const thumb_dest = join(thumbs_dir, main_entry.filename + ".thumb");
    if (!resolve(thumb_dest).startsWith(resolve(thumbs_dir) + sep)) {
      SendError_(res, 404, "attachment not found", "ATTACHMENT_NOT_FOUND");
      return;
    }
    // last-write-wins:重复 thumb 收尾同图无害(§7.15)
    renameSync(thumb_part_path, thumb_dest);
    PatchAttachment_(ctx, sid, main_entry.id, { has_thumb: true });
    SendJson_(res, 200, { received });
    return;
  }
  const main_part_path = join(dir, ".partial", q.for_upload_id + ".part");
  if (existsSync(main_part_path)) {
    // 主文件上传中:暂存,等主文件收尾第 4 步认领
    const pending_dir = join(dir, ".thumbs", ".pending");
    mkdirSync(pending_dir, { recursive: true });
    renameSync(thumb_part_path, join(pending_dir, q.for_upload_id + ".thumb"));
    SendJson_(res, 200, { received });
    return;
  }
  // 主文件已消亡(已 finalize 后被 DELETE,或从未完成):thumb 自身 .part
  // 原地留 TTL,不进 .pending —— 无主可认领(§7.15)
  SendError_(res, 404, "main file upload not found", "ATTACHMENT_NOT_FOUND");
  // §4.2 清扫第三触发器:404 收尾顺手增量扫本会话 orphan(纯同步段尾
  // 部)。触发本 404 的 thumb 自身 .part 刚写、mtime 新鲜,不会被误扫。
  SweepSessionOrphans_(ctx, sid, Date.now());
}

// ---- GET /api/upload/status(断点续传查询,§4.2) ----

export function HandleUploadStatus(ctx, req, res) {
  const url = new URL(req.url, "http://localhost");
  const sid = url.searchParams.get("session_id");
  if (sid == null || sid === "") {
    SendError_(res, 400, "session_id required", "INVALID_PARAMS");
    return;
  }
  if (GuardEndpoint_(ctx, sid, res)) return;
  const upload_id = url.searchParams.get("upload_id");
  if (upload_id == null || !UPLOAD_ID_RE.test(upload_id)) {
    SendError_(res, 400, "invalid upload_id", "INVALID_PARAMS");
    return;
  }
  // 已 finalize → 反查 manifest 报条目 size(R4:≠0,防客户端全量重传 +
  // 幂等 finalize 探测链);未 finalize → .part 现状;未知 → 0 从头传。
  // caps(additive,attach-overhaul §6.4/Q1 定论):本服务端上传能力广告,
  // 跨节点版本门的唯一权威能力信号 —— folder=true(目录树落盘)+
  // b64_passthrough=true(B 侧 b64 解码透传)。旧客户端忽略新字段。
  const entry = FindByUploadId_(ctx, sid, upload_id);
  const caps = { folder: true, b64_passthrough: true };
  if (entry !== null) {
    SendJson_(res, 200, { received: entry.size, caps });
    return;
  }
  const part_path = join(GetAttachmentsDir_(ctx, sid), ".partial", upload_id + ".part");
  const received = existsSync(part_path) ? statSync(part_path).size : 0;
  SendJson_(res, 200, { received, caps });
}

// ---- GET /api/attachments(全量注册表,对账真相源,§4.3) ----

export function HandleAttachmentsList(ctx, req, res) {
  const url = new URL(req.url, "http://localhost");
  const sid = url.searchParams.get("session_id");
  if (sid == null || sid === "") {
    SendError_(res, 400, "session_id required", "INVALID_PARAMS");
    return;
  }
  if (GuardEndpoint_(ctx, sid, res)) return;
  const entries = GetRegistry(ctx, sid).attachments;
  const sizes = new Set();
  const repeated = new Set();
  for (const item of entries) {
    if (item.relpath) continue;
    if (sizes.has(item.size)) repeated.add(item.size);
    sizes.add(item.size);
  }
  const attachments = entries.map(item => {
    if (item.relpath || !repeated.has(item.size)) return item;
    const path = ResolveAttachmentFile_(ctx, sid, item.id)?.file_path;
    const sha256 = path && contentOf(GetAttachmentsDir_(ctx, sid), path, item);
    return {...item, sha256};
  });
  SendJson_(res, 200, { attachments });
}

// ---- GET /api/attachments/file(流式回字节,§4.3) ----

export function HandleAttachmentFile(ctx, req, res) {
  const url = new URL(req.url, "http://localhost");
  const sid = url.searchParams.get("session_id");
  if (sid == null || sid === "") {
    SendError_(res, 400, "session_id required", "INVALID_PARAMS");
    return;
  }
  if (GuardEndpoint_(ctx, sid, res)) return;
  const id = url.searchParams.get("id");
  if (id == null || id === "") {
    SendError_(res, 400, "id required", "INVALID_PARAMS");
    return;
  }
  // id 寻址,拒绝路径寻址:逃逸/未知 id 在此断言(§7.11)
  const resolved = ResolveAttachmentFile_(ctx, sid, id);
  if (resolved === null) {
    SendError_(res, 404, "attachment not found", "ATTACHMENT_NOT_FOUND");
    return;
  }
  const want_thumb = url.searchParams.get("thumb") === "1";
  let file_path = resolved.file_path;
  let content_type =
    typeof resolved.entry.content_type === "string" ? resolved.entry.content_type : "application/octet-stream";
  if (want_thumb) {
    // thumb 路径用已过逃逸断言的同一 filename 组件拼接(.thumbs 前缀段),
    // 无二次注入面。缩略图恒为客户端 canvas 产出的 webp(§4.7)。
    file_path = join(GetAttachmentsDir_(ctx, sid), ".thumbs", resolved.entry.filename + ".thumb");
    content_type = "image/webp";
  }
  let size;
  try {
    size = statSync(file_path).size;
  } catch {
    SendError_(res, 404, want_thumb ? "thumbnail not found" : "attachment file not found", "ATTACHMENT_NOT_FOUND");
    return;
  }
  res.writeHead(200, { "Content-Type": content_type, "Content-Length": size });
  const stream = createReadStream(file_path);
  // 双边 error:流读失败 → 破坏 res;res 写失败(客户端断开)→ 破坏流,
  // 否则流继续读进内存。pipe 管背压(dest.write 返回 false → pause,
  // drain → resume)与 end 收口 —— 旧手写 data handler 丢弃 res.write 返
  // 回值,慢客户端会把整个文件缓冲进内存(§7.2 总大小无上限,不可接受)。
  stream.on("error", (err) => {
    console.error("[attachment-upload] file stream error:", err);
    if (typeof res.destroy === "function") res.destroy();
    else res.end();
  });
  res.on("error", (err) => {
    console.error("[attachment-upload] file response error:", err);
    if (typeof stream.destroy === "function") stream.destroy();
  });
  stream.pipe(res);
}

// ---- POST /api/attachments/delete(删条目 + 本体 + 缩略图,§4.3) ----

export function HandleAttachmentDelete(ctx, req, res) {
  ReadJsonBodyDestroy(req, res, MAX_DELETE_BODY_BYTES, (payload) => {
    try {
      HandleDeleteBody_(ctx, payload, res);
    } catch (err) {
      console.error("[attachment-upload] delete error:", err);
      if (!res.headersSent) SendError_(res, 500, "delete failed");
    }
  });
}

function HandleDeleteBody_(ctx, payload, res) {
  const sid = payload && typeof payload === "object" ? payload.session_id : undefined;
  if (sid == null || sid === "") {
    SendError_(res, 400, "session_id required", "INVALID_PARAMS");
    return;
  }
  if (GuardEndpoint_(ctx, sid, res)) return;
  const id = payload.id;
  if (id == null || id === "") {
    SendError_(res, 400, "id required", "INVALID_PARAMS");
    return;
  }
  // 先解析(拿 filename 供磁盘删除),后删注册表 —— 同一同步段无交错。
  const resolved = ResolveAttachmentFile_(ctx, sid, id);
  if (resolved === null) {
    SendError_(res, 404, "attachment not found", "ATTACHMENT_NOT_FOUND");
    return;
  }
  if (!RemoveAttachment_(ctx, sid, id)) {
    SendError_(res, 404, "attachment not found", "ATTACHMENT_NOT_FOUND");
    return;
  }
  const dir = GetAttachmentsDir_(ctx, sid);
  // force:文件缺失(收尾崩溃窗孤儿等)也按删除成功收口,幂等
  rmSync(resolved.file_path, { force: true });
  rmSync(join(dir, ".thumbs", resolved.entry.filename + ".thumb"), { force: true });
  Broadcast(ctx, MakeAttachmentUpdateMessage(sid, "removed", resolved.entry));
  SendJson_(res, 200, { ok: true });
}

// ---- orphan TTL 清扫(§4.2/§7.4) ----

// 每 ctx 一份 interval 句柄(WeakMap:ctx 回收随之回收);重复启动幂等。
const sweeper_handles = new WeakMap();

// 服务启动调一次:立即扫一遍 + 每 10min setInterval(.unref 不阻止进程退出)。
// opts.setInterval_ 测试注入。
export function StartOrphanSweeper_(ctx, opts = {}) {
  if (sweeper_handles.has(ctx)) return;
  const setInterval_ = typeof opts.setInterval_ === "function" ? opts.setInterval_ : setInterval;
  SweepOrphans_(ctx, Date.now());
  const handle = setInterval_(() => SweepOrphans_(ctx, Date.now()), SWEEP_INTERVAL_MS);
  if (handle != null && typeof handle.unref === "function") handle.unref();
  sweeper_handles.set(ctx, handle);
}

// 判据 now_ms - statSync().mtimeMs > TTL(wall-clock,§4.2)。只扫
// .partial/*.part 与 .partial/*.meta 与 .thumbs/.pending/*.thumb;
// attachments/ 成品、.thumbs/ 成品与 manifest 已登记文件绝不被碰。
export function SweepOrphans_(ctx, now_ms) {
  const sessions_root = join(ctx.config.data_dir, "sessions");
  let sids;
  try {
    sids = readdirSync(sessions_root);
  } catch {
    return; // sessions/ 不存在:无事可扫
  }
  for (const sid of sids) {
    let dir;
    try {
      dir = GetAttachmentsDir_(ctx, sid);
    } catch {
      continue; // 非法目录名(sessions/ 树外杂物):跳过
    }
    if (dir === undefined) continue; // relay 会话:无附件目录
    SweepDirOrphans_(join(dir, ".partial"), ".part", now_ms);
    SweepDirOrphans_(join(dir, ".partial"), ".meta", now_ms);
    SweepDirOrphans_(join(dir, ".thumbs", ".pending"), ".thumb", now_ms);
  }
}

function SweepDirOrphans_(dir, suffix, now_ms) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(suffix)) continue;
    const file_path = join(dir, name);
    try {
      if (now_ms - statSync(file_path).mtimeMs > ATTACHMENT_ORPHAN_TTL_MS) {
        unlinkSync(file_path);
      }
    } catch {
      // 并发删除/非普通文件:跳过该项
    }
  }
}

// 同会话增量清扫(§4.2 第三触发器):finalize / thumb-404 收尾时顺手扫,
// 不等启动/10min 周期。判据与跳过规则和全局 SweepOrphans_ 完全一致
// (wall-clock mtime > TTL;成品与 .thumbs/ 成品绝不被碰),差异只在范
// 围 —— 只碰本会话的 .partial/*.part 与 .partial/*.meta 与
// .thumbs/.pending/*.thumb,不遍历 sessions/ 树、不扫他会话。纯同步,可
// 在收尾段尾部直接调用。now_ms 显式传参(测试可注入)。
export function SweepSessionOrphans_(ctx, sid, now_ms) {
  let dir;
  try {
    dir = GetAttachmentsDir_(ctx, sid);
  } catch {
    return; // 非法 sid:入口守卫已挡,此处兜底
  }
  if (dir === undefined) return; // relay 会话:无附件目录
  SweepDirOrphans_(join(dir, ".partial"), ".part", now_ms);
  SweepDirOrphans_(join(dir, ".partial"), ".meta", now_ms);
  SweepDirOrphans_(join(dir, ".thumbs", ".pending"), ".thumb", now_ms);
}
