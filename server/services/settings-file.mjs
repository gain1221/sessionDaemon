// web/server/services/settings-file.mjs
//
// 服务端统一写盘原语（spec 2026-12-15-settings-write-discipline-design §3.1
// §3.4 §3.5）。任何对 ~/.claude/settings.json（及同形的 JSON 配置）的写入都走
// 这里：
//
//   1. 取锁     <target>.lock，O_EXCL，契约见 §3.4（与 sessionDae CLI 侧逐字一致）
//   2. 锁内重读  从磁盘重新读字节 + 解析 —— 锁外读到的快照可能已被并发写者改过
//   3. 定点补丁  patch(parsed) → next；其余键（含未知键）原样保留
//   4. 无变化不写 next 与磁盘 parsed 深度相等 ⇒ 零写盘（P1）
//   5. 原子写   tmp + fsync + rename，保留原 mode（不存在时 0600）
//   6. 放锁
//
// 铁律（事故 2026-12-15 的直接来源）：
//   - 原子写失败 ⇒ 重试 ATOMIC_RETRY_MAX 次（ATOMIC_RETRY_MS 退避）⇒ 仍失败则
//     **返回错误，绝不回落非原子直写**（非原子直写 = 撕裂写 + NUL 尾）。
//   - 坏 JSON / 根不是对象 / env 不是对象 ⇒ **拒绝写，原字节不动**；绝不"重建
//     默认配置"覆盖（那会丢用户的 projects/onboarding/未知键）。
//   - 锁取不到 ⇒ 放弃写，绝不放宽为无锁写。
//
// NEVER throws：所有对外函数把失败降级成 { ok:false, error }（服务端既有约定）。
// 对外函数是 async（锁等待 / 原子写退避都是 await，绝不阻塞事件循环）。

import {
  openSync,
  closeSync,
  writeSync,
  readFileSync,
  unlinkSync,
  renameSync,
  linkSync,
  statSync,
  lstatSync,
  realpathSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { _Internal as CanonSyncInternal } from "./client-configs-apply.mjs";

// ---------------------------------------------------------------------------
// 契约常量（spec §3.4 —— 与 sessionDae CLI 侧必须是同一组数字，改一处必须两侧同步）
// ---------------------------------------------------------------------------

/** 锁冲突重试次数上限。 */
export const LOCK_RETRY_MAX = 40;
/** 锁冲突重试间隔（ms）。40 × 25ms ≈ 1s。 */
export const LOCK_RETRY_MS = 25;
/** 锁 stale 判定：ts 距今超过这个值 ⇒ 抢占。 */
export const LOCK_STALE_MS = 10_000;
/** 原子写失败重试次数（含首次尝试共 ATOMIC_RETRY_MAX 次）。 */
export const ATOMIC_RETRY_MAX = 10;
/** 原子写重试退避（ms）。10 × 100ms ≈ 1s —— 覆盖 Defender / 索引器 / 编辑器的
 *  典型占用时长；3×20ms（40ms）太短，严格路径也会白白丢写（spec §2.1(1)）。 */
export const ATOMIC_RETRY_MS = 100;

/** 模型 id 形状值的长度上限（与 subagent-models-projection 的 MODEL_ID_MAX 对齐）。 */
export const MODEL_ID_MAX = 512;

const LOCK_SUFFIX = ".lock";

/**
 * 异步 sleep。**等待一律走这里**（B3 / spec §2.5）：锁冲突重试最长 40×25ms ≈ 1s，
 * 同步 `Atomics.wait` 会把单进程事件循环整个卡住 ⇒ 全站所有会话的 WS/HTTP 一起
 * 卡顿。临界区内部仍然是同步 fs —— 只有「等」被 await 化。
 */
function SleepAsync_(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function IsPlainObject_(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// 跨进程锁（spec §3.4）
// ---------------------------------------------------------------------------

/**
 * O_EXCL 取锁并写入 {"pid","ts","host"}。
 * EEXIST ⇒ 返回 false（调用方判 stale / 重试）；其它错误（EACCES / ENOENT /
 * EROFS …）⇒ 抛出：锁目录不可写就是"放弃写"，绝不放宽为无锁写。
 */
function TryAcquireLock_(lock_path) {
  let fd;
  try {
    fd = openSync(lock_path, "wx");
  } catch (err) {
    if (err && err.code === "EEXIST") return false;
    throw err;
  }
  try {
    const payload = JSON.stringify({ pid: process.pid, ts: Date.now(), host: hostname() });
    writeSync(fd, payload);
  } catch {
    // payload 写失败：锁已创建但内容残缺 ⇒ 立刻放手，不留半截锁。
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(lock_path); } catch { /* ignore */ }
    throw new Error(`failed to write lock payload ${lock_path}`);
  }
  try { closeSync(fd); } catch { /* ignore */ }
  return true;
}

function ReleaseLock_(lock_path) {
  try { unlinkSync(lock_path); } catch { /* ENOENT 等忽略 */ }
}

/**
 * 测试缝隙：判定 stale 之后、取走锁文件之前调用一次（默认 null ⇒ 零开销）。
 * 抢占竞态的两进程时序只有在这里才能被精确编排（见 settings-file.test.mjs
 * 「抢占竞态」用例）。
 */
let before_preempt_hook_ = null;
function SetBeforePreemptHook_(fn) {
  before_preempt_hook_ = typeof fn === "function" ? fn : null;
}

/**
 * 测试缝隙：硬链接实现注入（默认 node:fs linkSync）。
 * FAT/exFAT/部分 SMB 不支持硬链接 ⇒ linkSync 抛 EPERM/ENOTSUP，这是 B4 的真实
 * 触发条件；`import { linkSync } from "node:fs"` 是快照绑定，测试无法从外部
 * 打补丁，所以与 SetBeforePreemptHook_ 同款开缝。
 */
let link_impl_ = linkSync;
function SetLinkImpl_(fn) {
  link_impl_ = typeof fn === "function" ? fn : linkSync;
}

/**
 * Stale 判定（spec §3.4）：ts 距今 > LOCK_STALE_MS，或（同机且 pid 进程不存在）。
 *
 * payload 读不到 / 不可解析（写者在 create 与 write 之间崩溃）⇒ 用锁文件 mtime
 * 兜底：超过 LOCK_STALE_MS 同样视作 stale，否则一个残缺锁会永久阻塞所有写者。
 * 未知 ts 的活锁（刚 create、payload 还没落盘）不会被误抢 —— 那只是微秒级窗口。
 */
function IsStaleLock_(lock_path) {
  let raw;
  try {
    raw = readFileSync(lock_path, "utf8");
  } catch {
    return false; // 锁刚被别的进程释放 ⇒ 下一轮重试即可
  }
  const now = Date.now();
  let info = null;
  try {
    info = JSON.parse(raw);
  } catch {
    info = null;
  }
  if (!IsPlainObject_(info)) {
    try {
      return now - statSync(lock_path).mtimeMs > LOCK_STALE_MS;
    } catch {
      return false;
    }
  }
  const ts = typeof info.ts === "number" ? info.ts : NaN;
  if (Number.isFinite(ts) && now - ts > LOCK_STALE_MS) return true;
  if (info.host === hostname() && typeof info.pid === "number") {
    try {
      process.kill(info.pid, 0);
    } catch (err) {
      // ESRCH = 进程不存在；EPERM = 进程活着但不属于我们（不能抢）。
      if (err && err.code === "ESRCH") return true;
    }
  }
  return false;
}

/**
 * 在 `<target>.lock` 保护下执行 fn（async）。
 *
 * 冲突重试 LOCK_RETRY_MAX 次 × LOCK_RETRY_MS；每次冲突先判 stale（stale ⇒ 抢占
 * 后立即重试）。取锁失败（含锁目录不可写）⇒ **抛错**，调用方必须放弃写，绝不
 * 无锁写。
 *
 * **只有「等」被 await 化**：锁内的 fn 可以是同步或 async，但临界区的读写必须
 * 保持同步 fs 语义（锁内重读 → 定点补丁 → 原子写）。锁在整个 fn 期间持有，
 * 包括 fn 内部 await 原子写重试退避的那段时间。
 *
 * @template T
 * @param {string} target
 * @param {() => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function WithSettingsLock_(target, fn) {
  const lock_path = `${target}${LOCK_SUFFIX}`;
  // 锁文件与目标同目录；干净机器的 ~/.claude 可能还不存在（登录投影建新文件
  // 就是这种情况）⇒ 先把父目录建出来。已存在的只读目录不会在这里报错，
  // 取锁仍会 EACCES ⇒ 放弃写。
  try {
    mkdirSync(dirname(lock_path), { recursive: true, mode: 0o755 });
  } catch (err) {
    throw new Error(`cannot create settings lock dir ${dirname(lock_path)}: ${err?.message || err}`);
  }
  let last_error = null;
  for (let attempt = 0; attempt <= LOCK_RETRY_MAX; attempt++) {
    let acquired = false;
    try {
      acquired = TryAcquireLock_(lock_path);
    } catch (err) {
      throw new Error(`cannot acquire settings lock ${lock_path}: ${err?.message || err}`);
    }
    if (acquired) {
      try {
        return await fn();
      } finally {
        ReleaseLock_(lock_path);
      }
    }
    last_error = `settings lock busy: ${lock_path}`;
    if (IsStaleLock_(lock_path)) {
      if (before_preempt_hook_) before_preempt_hook_();
      // 裸 unlink 抢占有竞态：两个竞争者都能判定 stale，其中一个会删掉另一个刚
      // O_EXCL 建的**活锁** ⇒ 两者同时持锁 ⇒ 丢更新。改成与 sessionDae CLI 侧
      // （writeDiscipline.ts WithFileLock_）同一语义：rename 原子取走（只有一个
      // 竞争者能成功）→ 复核 trash → 仍 stale 才丢弃；抢到的是活锁就 link 放回
      // （不覆盖可能已取锁的第三者），然后按「held」继续重试。
      const trash_path = `${lock_path}.stale.${process.pid}.${randomUUID()}`;
      try {
        renameSync(lock_path, trash_path);
      } catch {
        continue; // ENOENT — 别的竞争者已经把它取走了
      }
      if (IsStaleLock_(trash_path)) {
        try { unlinkSync(trash_path); } catch { /* best effort */ }
        continue; // 抢占成功 ⇒ 立即重试取锁
      }
      // 复核发现不是 stale：我们误拿了活锁 ⇒ 原样放回。
      // linkSync 是「不覆盖」语义的首选；FAT/exFAT/部分 SMB 没有硬链接 ⇒ link
      // 抛 EPERM/ENOTSUP，若被吞掉，紧接着的 unlink 会把活锁删掉且没放回 ⇒
      // 两个写者同时持锁 → 丢更新（B4）。所以非 EEXIST 失败必须 rename 兜底。
      // rename 会静默覆盖目标 ⇒ 只在目标仍空时放回；已被他人占用则放弃本次
      // 抢占（那份活锁的原主已经放手、位子被别人取走，trash 副本直接删）。
      try {
        link_impl_(trash_path, lock_path);
      } catch (err) {
        if (!(err && err.code === "EEXIST") && !existsSync(lock_path)) {
          try { renameSync(trash_path, lock_path); } catch { /* 放回失败 ⇒ 下一轮重试 */ }
        }
      }
      try { unlinkSync(trash_path); } catch { /* best effort */ }
      if (attempt < LOCK_RETRY_MAX) await SleepAsync_(LOCK_RETRY_MS);
      continue;
    }
    if (attempt < LOCK_RETRY_MAX) await SleepAsync_(LOCK_RETRY_MS);
  }
  throw new Error(last_error || `settings lock busy: ${lock_path}`);
}

// ---------------------------------------------------------------------------
// 读
// ---------------------------------------------------------------------------

/**
 * 读 + 解析一个 JSON 配置文件。
 *
 * - 文件缺失（ENOENT）⇒ `{ ok:true, raw:null, parsed:{} }`：没有可破坏的用户
 *   字节，补丁从空对象建起（登录投影建新文件走的就是这条）。
 * - 读失败（EACCES 等）/ 坏 JSON / 根不是对象 / env 不是对象 ⇒ `{ ok:false, error }`
 *   —— 调用方一律拒绝写，原字节不动。
 *
 * @param {string} path
 * @returns {{ok:true, raw:Buffer|null, parsed:Record<string, any>} | {ok:false, error:string}}
 */
export function ReadSettingsJson_(path) {
  let raw = null;
  try {
    raw = readFileSync(path);
  } catch (err) {
    if (err && err.code === "ENOENT") return { ok: true, raw: null, parsed: {} };
    return { ok: false, error: `failed to read ${path}: ${err?.message || err}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch (err) {
    return { ok: false, error: `failed to parse ${path}: ${err?.message || err}` };
  }
  if (!IsPlainObject_(parsed)) {
    return { ok: false, error: `${path} root is not a JSON object — NOT touching it` };
  }
  if (parsed.env !== undefined && !IsPlainObject_(parsed.env)) {
    return { ok: false, error: `${path} env is not an object — NOT touching it` };
  }
  return { ok: true, raw, parsed };
}

// ---------------------------------------------------------------------------
// 写
// ---------------------------------------------------------------------------

/**
 * 解析写盘目标：符号链接写穿（不 rename 覆盖链接，chezmoi / stow 用户的 dotfiles
 * 不能被我们变成普通文件）。锁永远加在**调用方给的路径**上（CLI 侧锁同一个
 * `<target>.lock`），只有落盘走真实路径。
 *
 * @returns {{ok:true, target:string} | {ok:false, error:string}}
 */
export function ResolveWriteTarget_(path) {
  try {
    if (!lstatSync(path).isSymbolicLink()) return { ok: true, target: path };
  } catch {
    return { ok: true, target: path }; // 不存在 ⇒ 没什么可解析
  }
  try {
    const target = realpathSync(path);
    if (!existsSync(target)) return { ok: false, error: `${path} is a symlink to a missing location` };
    return { ok: true, target };
  } catch (err) {
    return { ok: false, error: `cannot resolve symlink ${path}: ${err?.message || err}` };
  }
}

/** 原文件 mode（用户可能把 settings.json 改成 0644）；不存在时用 default_mode。 */
function TargetMode_(path, default_mode = 0o600) {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return default_mode;
  }
}

/**
 * 原子写 + 有限重试。**绝不回落非原子直写**（撕裂写的直接来源）。
 * 复用 CanonSyncInternal.WriteAtomic_（tmp + fsync + rename），通过 namespace
 * 调用以保持测试的 spy 缝隙可观测。退避是 await（不得阻塞事件循环）。
 */
async function WriteAtomicRetry_(target, bytes, mode) {
  let last_error = null;
  for (let attempt = 0; attempt < ATOMIC_RETRY_MAX; attempt++) {
    try {
      CanonSyncInternal.WriteAtomic_(target, bytes, mode);
      return;
    } catch (err) {
      last_error = err;
      if (attempt < ATOMIC_RETRY_MAX - 1) await SleepAsync_(ATOMIC_RETRY_MS);
    }
  }
  throw last_error || new Error(`failed to write ${target}`);
}

function WriteBackup_(path, raw, backup) {
  const root = CanonSyncInternal.CreateBackupRoot_(backup.home_dir);
  const dest = join(root, backup.subdir || "claude-code", basename(path));
  CanonSyncInternal.WriteFile_(dest, raw, 0o600);
  return dest;
}

/**
 * 锁 → 锁内重读 → 定点补丁 → 深度相等零写盘 → 原子写 → 放锁。
 *
 * @param {object} args
 * @param {string} args.path                     目标文件（settings.json 等）
 * @param {(parsed: Record<string, any>, raw: Buffer|null) => (Record<string, any>|null)} args.patch
 *        接收磁盘当前内容的**深拷贝**；返回 next 写盘，返回 null 表示"无变化"。
 * @param {{home_dir: string, subdir?: string}} [args.backup]
 *        需要备份时给出（整块替换型写入，如登录投影）；定点补丁型不传。
 * @param {number} [args.default_mode=0o600]
 *        文件不存在时新建用的 mode（settings.json 等带凭证的文件 0600；
 *        其它 JSON 配置可传 0644）。文件已存在时一律保留原 mode。
 * @returns {Promise<{ok:true, written:boolean, path:string, backup_path?:string} | {ok:false, error:string, path:string}>}
 */
export async function PatchSettingsJson_({ path, patch, backup, default_mode } = {}) {
  if (typeof path !== "string" || path === "") {
    return { ok: false, error: "PatchSettingsJson_: path required", path: String(path) };
  }
  if (typeof patch !== "function") {
    return { ok: false, error: "PatchSettingsJson_: patch must be a function", path };
  }
  try {
    return await WithSettingsLock_(path, async () => {
      // 锁内重读：锁外读到的快照可能已被并发写者改过。
      const read = ReadSettingsJson_(path);
      if (!read.ok) return { ok: false, error: read.error, path };

      const next = patch(structuredClone(read.parsed), read.raw);
      if (next === null || next === undefined) return { ok: true, written: false, path };
      if (!IsPlainObject_(next)) {
        return { ok: false, error: "PatchSettingsJson_: patch must return a plain object or null", path };
      }
      // 无变化不写（P1）：补丁结果与磁盘内容深度相等 ⇒ 零写盘。
      if (isDeepStrictEqual(next, read.parsed)) return { ok: true, written: false, path };

      const resolved = ResolveWriteTarget_(path);
      if (!resolved.ok) return { ok: false, error: `${resolved.error} — NOT touched`, path };

      let backup_path;
      if (backup && read.raw !== null) {
        try {
          backup_path = WriteBackup_(path, read.raw, backup);
        } catch (err) {
          // 备份失败 ⇒ 不写（settings.json 是每个 CLI 会话启动都读的文件）。
          return { ok: false, error: `cannot create a backup — NOT touched: ${err?.message || err}`, path };
        }
      }

      const bytes = Buffer.from(JSON.stringify(next, null, 2) + "\n", "utf8");
      await WriteAtomicRetry_(resolved.target, bytes, TargetMode_(path, default_mode));
      return {
        ok: true,
        written: true,
        path,
        ...(backup_path ? { backup_path } : {}),
      };
    });
  } catch (err) {
    return { ok: false, error: err?.message || String(err), path };
  }
}

// ---------------------------------------------------------------------------
// 值校验（spec §3.5 —— 只作用于"模型 id 形状"的键）
// ---------------------------------------------------------------------------

/**
 * 字符串里是否含控制字符（ANSI 残渣 / 粘贴脏数据 / NUL）。
 * 只用于"模型 id 形状"的键，见 IsModelIdValue_ 的范围说明。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function HasControlChar_(value) {
  return typeof value === "string" && /[\u0000-\u001F\u007F]/.test(value);
}

/**
 * 模型 id 形状校验：string / trim 后非空 / ≤ MODEL_ID_MAX / 无控制字符。
 *
 * 只用于 `model` / `subagentModels.*` / `modelDefaultEffort` 的键与值 / 四个模型
 * env twin。**不要**对 settings.json 的其它键做字符集校验 —— `env` 其它值、
 * `statusLine.command`、`hooks` 的合法值可能含换行等控制字符。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function IsModelIdValue_(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed === "") return false;
  if (trimmed.length > MODEL_ID_MAX) return false;
  return !HasControlChar_(trimmed);
}

export const _Internal = {
  TryAcquireLock_,
  IsStaleLock_,
  ResolveWriteTarget_,
  TargetMode_,
  WriteAtomicRetry_,
  SetBeforePreemptHook_,
  SetLinkImpl_,
};
