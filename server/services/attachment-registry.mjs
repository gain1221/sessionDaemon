// web/server/services/attachment-registry.mjs
//
// Session-scoped attachment registry (spec 2026-09-23 §4.1/§4.5).
//
// {data_dir}/sessions/{sid}/attachments/manifest.json is the authoritative
// per-session attachment list; this module is its in-memory cache and the
// single mutation funnel. Every write goes through WriteManifestAtomic_
// (manifest.json.tmp + renameSync — anti-tear, same discipline as the jsonl
// torn-write lesson). Missing or corrupt manifests degrade to an empty
// registry (§7.10): the attachment subsystem must never take the session
// main path down with it.
//
// Relay sessions ("happy-" prefix — protocol-layer reserved marker, same
// literal as session-id.mjs RELAY_SID_PREFIX, deliberately not imported
// from there) get no attachment storage at all: path helpers return
// undefined and disk is never touched.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, openSync, closeSync, fsyncSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { AssertSafeSessionId } from "./session-id.mjs";

const RELAY_SID_PREFIX = "happy-";

const MANIFEST_NAME = "manifest.json";
const MANIFEST_TMP_NAME = "manifest.json.tmp";

// attachments/ 目录内注册表独占的保留名。sanitize 归一化结果命中(大小写
// 不敏感比对——mac dev 机是大小写不敏感 FS,MANIFEST.JSON 同样 clobber
// 本体)→ 定性映射为非保留名,保证上传 blob 永远写不到注册表文件上。
const RESERVED_REGISTRY_FILENAMES = new Set(
  [MANIFEST_NAME, MANIFEST_TMP_NAME].map((name) => name.toLowerCase())
);

// session_id → manifest object ({ version: 1, attachments: [...] }).
// One ctx per process in production; tests must use unique sids.
const registries = new Map();

function MakeId_() {
  return randomBytes(5).toString("hex");
}

// manifest v2(attach-overhaul §6.3):v1 = 平铺文件;v2 = 条目可携带
// relpath/root_token(文件夹上传,目录树落盘)。读兼容铁律:v1 文件读进
// 来 version 原样透传(1 就是 1),条目零丢失;NormalizeManifest_ 只做形
// 状修复,不改 version;新写(Register/Remove/Patch 展开的 next)全走
// version 2。
function MakeEmptyManifest_() {
  return { version: 2, attachments: [] };
}

// 纯路径计算,不碰盘。relay(happy- 前缀)→ undefined;不安全 sid → 抛错
// (AssertSafeSessionId,与 sessions/{sid} 树其余成员同一安全门)。
export function GetAttachmentsDir_(ctx, sid) {
  if (typeof sid === "string" && sid.startsWith(RELAY_SID_PREFIX)) return undefined;
  return join(ctx.config.data_dir, "sessions", AssertSafeSessionId(sid), "attachments");
}

// 幂等 mkdir(recursive);三条生产 Spawn 路径统一入口,禁止各处自组路径。
// relay → no-op(undefined)。必须在 PTY spawn 之前调用(CLI 对 pathNotFound
// 的 add-dir 静默跳过,spec §0)。
export function EnsureAttachmentsDir_(ctx, sid) {
  const dir = GetAttachmentsDir_(ctx, sid);
  if (dir === undefined) return undefined;
  mkdirSync(dir, { recursive: true });
  return dir;
}

// §7.10 降级:读失败/JSON 解析失败/形状损坏 → 空注册表重建。
// 条目数组中的非对象项剔除(修复式重建),有效条目保留。version 透传
// 原值(v1 读进来保持 1,不无感升级 —— 新 version 只在写路径展开时产生)。
function NormalizeManifest_(parsed) {
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.attachments)) {
    const version = Number.isInteger(parsed.version) ? parsed.version : 1;
    return { version, attachments: parsed.attachments.filter((a) => a && typeof a === "object") };
  }
  return MakeEmptyManifest_();
}

function LoadManifest_(ctx, session_id) {
  const dir = GetAttachmentsDir_(ctx, session_id);
  if (dir === undefined) return MakeEmptyManifest_();
  try {
    return NormalizeManifest_(JSON.parse(readFileSync(join(dir, MANIFEST_NAME), "utf8")));
  } catch {
    return MakeEmptyManifest_();
  }
}

// 惰性加载:首次访问某会话注册表时读盘并缓存(§4.1 服务重启重建)。
// 内存缓存之外磁盘 manifest 为真相源;ClearRegistry / 全新模块实例都会
// 触发重新读盘。
export function GetRegistry(ctx, session_id) {
  let manifest = registries.get(session_id);
  if (manifest === undefined) {
    manifest = LoadManifest_(ctx, session_id);
    registries.set(session_id, manifest);
  }
  return manifest;
}

// #filename → @"<attachments_dir>/<filename>"(一律带引号,修含空格路径
// 在 CLI at-mention 解析处断裂的 root bug,spec §4.5)。未命中原样保留。
// 入口即经 GetRegistry 惰性加载 —— 重启后首条含 #token 输入直接命中,
// 不依赖悬浮窗是否打开过/GET 是否发生过。
//
// v2 目录 token(attach-overhaul §6.3,Y5 优先级):先精确文件 token,后
// root_token+"/" 目录 token(`#data/` → @"<dir>/<root>",不带尾斜杠,与
// 文件注入同形 —— CLI processAtMentionedFiles 原生支持目录)。root 集合
// 从条目 root_token 字段派生;v1-only manifest 无 roots → 目录 token 原
// 样保留。
export function ExpandRefs(ctx, session_id, text) {
  if (typeof text !== "string" || !text.includes("#")) return text;
  const manifest = GetRegistry(ctx, session_id);
  if (manifest.attachments.length === 0) return text;
  const dir = GetAttachmentsDir_(ctx, session_id);
  if (dir === undefined) return text;
  const known = new Set(manifest.attachments.filter((a) => !a.relpath).map((a) => a.filename));
  const roots = new Set(
    manifest.attachments.filter((a) => typeof a.root_token === "string" && a.root_token.length > 0).map((a) => a.root_token),
  );
  return text.replace(/#([^\s#]+)/g, (token, filename) => {
    if (known.has(filename)) return `@"${dir}/${filename}"`;
    if (filename.endsWith("/") && roots.has(filename.slice(0, -1))) {
      return `@"${dir}/${filename.slice(0, -1)}"`;
    }
    return token;
  });
}

// 全部写路径唯一入口:tmp 写入 → fsync → rename 覆盖(原子,防撕裂)。
// fsync 在 rename 前把数据推到稳定存储:否则崩溃窗口里 rename 可能先于
// 数据块落盘生效,manifest.json 只剩空文件(登记条目全丢)。
function WriteManifestAtomic_(dir, manifest) {
  const tmp_path = join(dir, MANIFEST_TMP_NAME);
  const fd = openSync(tmp_path, "w");
  try {
    writeFileSync(fd, JSON.stringify(manifest));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp_path, join(dir, MANIFEST_NAME));
}

function SaveManifest_(ctx, sid, manifest) {
  const dir = EnsureAttachmentsDir_(ctx, sid);
  if (dir === undefined) return; // relay:仅内存,磁盘零接触
  WriteManifestAtomic_(dir, manifest);
}

// finalize 登记(§4.2)。id 为服务端生成(§4.1):entry 缺 id 时补 10 hex。
// 返回落盘后的 entry(含生成 id)。
// 写序不变量:先构建 next → SaveManifest_(原子写)成功 → 才提交内存缓存。
// persist 失败(ENOSPC/EACCES 等)时缓存保持上次落盘真相 —— 不留幻影
// 条目(幻影会被 ExpandRefs 持续展开、被后续一次成功写静默补盘)。
export function RegisterAttachment_(ctx, sid, entry) {
  const manifest = GetRegistry(ctx, sid);
  entry.id ||= MakeId_();
  // 新写全走 version 2(v1 读入透传原值,只在写路径展开时升级)。
  const next = { ...manifest, version: 2, attachments: [...manifest.attachments, entry] };
  SaveManifest_(ctx, sid, next);
  manifest.attachments = next.attachments;
  return entry;
}

// 删 manifest 条目 + 原子写(§4.3;本体/缩略图的磁盘删除由 upload 服务做,
// 此处只管注册表)。返回是否真删到(DELETE 端点 404 判定用);未命中时
// 零写盘。与 RegisterAttachment_ 同一写序不变量:先原子写,成功后才提交
// 缓存(persist 失败不留幻影删除)。
export function RemoveAttachment_(ctx, sid, id) {
  const manifest = GetRegistry(ctx, sid);
  const next = manifest.attachments.filter((a) => a.id !== id);
  if (next.length === manifest.attachments.length) return false;
  SaveManifest_(ctx, sid, { ...manifest, attachments: next });
  manifest.attachments = next;
  return true;
}

// 单条 patch(§4.2 thumb 收尾的 has_thumb 置位):变更条目 + 单次原子写,
// sync 段零 await。不做 Remove+Register 组合 —— 两步写非事务,中间态条目
// 短暂消失会被并发读(ExpandRefs / GET 对账)观察到;patch 是单次原子替换,
// 无中间态。与 Register/Remove 同一写序不变量:先原子写成功,后提交内存
// 缓存。写是无条件强制写(WriteManifestAtomic_ 无 dirty-check,靠新对象
// 构建 + 全量序列化保证落盘内容与缓存一致)。未命中 id → null(零写盘)。
// 返回 patch 后的 entry(新对象,非原地变异 —— 原地变异会留下多个指向同一
// 条目的引用半更新态)。
export function PatchAttachment_(ctx, sid, id, patch) {
  const manifest = GetRegistry(ctx, sid);
  const index = manifest.attachments.findIndex((a) => a.id === id);
  if (index === -1) return null;
  const updated = { ...manifest.attachments[index], ...patch };
  const next = {
    ...manifest,
    attachments: manifest.attachments.map((a) => (a.id === id ? updated : a)),
  };
  SaveManifest_(ctx, sid, next);
  manifest.attachments = next.attachments;
  return updated;
}

// 内存缓存清空(会话删除挂点,与旧 ClearRefs 同构;磁盘随 sessions/{sid}
// 整树 rmSync 由 SessionStorage.DeleteSession 带走)。幂等。
export function ClearRegistry(session_id) {
  registries.delete(session_id);
}

// id → { file_path, entry } | null。id 寻址,拒绝路径寻址(§7.11):
// resolve 后必须落在 attachments 目录内,否则 null。不做磁盘存在性检查
// (流式回读时自然暴露)。
// attach-overhaul §6.3:relpath 条目寻址 <dir>/<root>/<relpath>;relpath
// 段在写入时已 sanitize(无 ..、无分隔符内注入),此处对盘上 manifest 仍
// 做同款前缀断言 —— manifest 伪造的 relpath/root 逃逸面在此拒绝。
export function ResolveAttachmentFile_(ctx, sid, id) {
  const dir = GetAttachmentsDir_(ctx, sid);
  if (dir === undefined) return null;
  const manifest = GetRegistry(ctx, sid);
  const entry = manifest.attachments.find((a) => a.id === id && typeof a.filename === "string");
  if (entry === undefined) return null;
  const root = resolve(dir);
  let file_path;
  if (typeof entry.relpath === "string" && entry.relpath.length > 0) {
    const root_seg = typeof entry.root === "string" && entry.root.length > 0 ? entry.root : null;
    if (root_seg === null) return null;
    file_path = resolve(join(dir, root_seg, entry.relpath));
  } else {
    file_path = resolve(join(dir, entry.filename));
  }
  // 逃逸拒绝,含 file_path === root(filename 为 ""/"." 时 resolve 出目录
  // 本身):前缀断言单独足够拒绝两者,不需要 dir-equals-root 例外。
  if (!file_path.startsWith(root + sep)) return null;
  return { file_path, entry };
}

// 保留名映射(确定性):归一化结果命中注册表保留名 → 首个扩展名点前插
// _file(manifest.json → manifest_file.json)。与磁盘上已有文件的碰撞交
// 给 DedupeFilename_ 处理(它跑在映射输出上,拿 manifest 现状对账)。
function AvoidReservedFilename_(name) {
  let current = name;
  while (RESERVED_REGISTRY_FILENAMES.has(current.toLowerCase())) {
    const dot = current.indexOf(".");
    current = dot > 0 ? current.slice(0, dot) + "_file" + current.slice(dot) : current + "_file";
  }
  return current;
}

// filename 是 token 载体(sanitize 不变量:无空格/无 #/无路径分隔符/无引
// 号/无前导点,§4.1),display_name 才是用户原名 —— 中文名存活(修 §1.1
// 现状 `[^a-zA-Z0-9._-]→_` 毁名)。NFC → 去控制符 → 语法字符逐个→_ →
// 空白折叠为单个 _ → 去前导点 → 截 120 → 保留名映射 → 空则
// "attachment"。
export function SanitizeFilename_(display_name) {
  let name = typeof display_name === "string" ? display_name.normalize("NFC") : "";
  name = name.replace(/[\u0000-\u001F\u007F]/g, "");
  name = name.replace(/[\\/:*?"<>|#]/g, "_");
  name = name.replace(/\s+/g, "_");
  name = name.replace(/^\.+/, "");
  name = name.slice(0, 120);
  name = AvoidReservedFilename_(name);
  return name.length > 0 ? name : "attachment";
}

// 同会话同名 → `${base}_${n}${ext}`,n 从 2 起最小可用(单调、可读,替换
// 现状 Date.now() 后缀)。查 manifest 现有 filename。
export function DedupeFilename_(ctx, sid, filename) {
  const existing = new Set(GetRegistry(ctx, sid).attachments.map((a) => a.filename));
  if (!existing.has(filename)) return filename;
  const dot = filename.lastIndexOf(".");
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}${ext}`;
    if (!existing.has(candidate)) return candidate;
  }
}

// relpath 条目去重(attach-overhaul §6.3 定论):dedupe 域 =「同 relpath
// 精确碰撞才改名」,跨目录同名不互踩。stored 末段冲突时对末段做 _2 改
// 名,relpath 前缀目录保持不变。非 relpath 条目不参与 relpath 域(flat
// 文件与树文件同名共存是合法形态:两张网不同寻址面)。
export function DedupeRelPath_(ctx, sid, relpath, root) {
  const segments = relpath.split("/");
  const leaf = segments.pop();
  const prefix = segments.length > 0 ? segments.join("/") + "/" : "";
  const existing = new Set(
    GetRegistry(ctx, sid)
      .attachments.filter((a) => typeof a.relpath === "string" && (!root || root === a.root))
      .map((a) => a.relpath),
  );
  if (!existing.has(prefix + leaf)) return prefix + leaf;
  const dot = leaf.lastIndexOf(".");
  const base = dot > 0 ? leaf.slice(0, dot) : leaf;
  const ext = dot > 0 ? leaf.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${prefix}${base}_${n}${ext}`;
    if (!existing.has(candidate)) return candidate;
  }
}

// relay guard(§7.1):5 个附件端点入口统一调用(集中错误映射,不 inline
// 散落)。happy- 前缀 → throw,err.status = 400。
export function RejectRelayAttachments_(sid) {
  if (typeof sid === "string" && sid.startsWith(RELAY_SID_PREFIX)) {
    const err = new Error("attachments disabled for relay sessions");
    err.status = 400;
    throw err;
  }
}

// ---- relpath sanitize(attach-overhaul §6.3,MR-D) ----
//
// 文件夹上传的 relpath 是客户端任意字符串,落盘前必须收敛为安全的相对
// 路径。规则:剥绝对路径(前导 /、Windows 盘符)、丢弃 ".." 段(而非整
// 串拒绝 —— 深度计数在清洗后做)、空段(//)压平、每段过 SanitizeFilename_
// 同款清洗、深度 ≤16、每名 ≤255 字节。结果 null = 不可用(空/全非法段)。
//
// 返回值恒为「目录内相对路径」:调用方 join 到某根目录后,段内已无 ..
// 与分隔符内注入面(SanitizeFilename_ 逐段消灭 \\ / : 等语法字符)。
export const RELPATH_MAX_DEPTH = 16;
export const RELPATH_MAX_NAME_BYTES = 255;

export function SanitizeRelPath_(relpath) {
  if (typeof relpath !== "string" || relpath.length === 0) return null;
  let raw = relpath.normalize("NFC");
  // 剥绝对路径:前导 /(含多个)与 Windows 盘符(C:\... / \\server\...)。
  raw = raw.replace(/^\/+/, "");
  raw = raw.replace(/^[A-Za-z]:[\\/]/, "");
  // Windows 反斜杠分隔符归一为 /(段内再由 SanitizeFilename_ 兜底清洗)。
  raw = raw.replace(/\\/g, "/");
  const segments_in = raw.split("/").filter((s) => s.length > 0 && s !== "." && s !== "..");
  if (segments_in.length === 0) return null;
  if (segments_in.length > RELPATH_MAX_DEPTH) {
    const err = new Error("relpath depth exceeds limit");
    err.status = 400;
    err.code = "INVALID_PARAMS";
    throw err;
  }
  const segments = [];
  for (const segment of segments_in) {
    const cleaned = SanitizeFilename_(segment);
    if (Buffer.byteLength(cleaned, "utf8") > RELPATH_MAX_NAME_BYTES) {
      const err = new Error("relpath name exceeds 255 bytes");
      err.status = 400;
      err.code = "INVALID_PARAMS";
      throw err;
    }
    segments.push(cleaned);
  }
  const joined = segments.join("/");
  return joined.length > 0 ? joined : null;
}
