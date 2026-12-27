// web/server/services/ui-prefs-store.mjs
//
// UI preferences store — persists user-visible UI state (sidebar collapse
// state, sidebar width, ...) to ui-prefs.json under data_dir (typically
// ~/.sessionDae).
//
// Single source of truth for UI prefs.  Survives server restart and
// sessionDae reinstall because data_dir lives outside the install root.
//
// Schema is intentionally extensible — additive keys can be added by future
// callers without a migration step; DeepMerge_ tolerates missing/extra keys.

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve, isAbsolute, basename } from "node:path";
import { createHash } from "node:crypto";
import { WatchWithFallback } from "./resilient-watch.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeUiPrefsChangedMessage } from "../protocol.mjs";

const PREFS_FILE = "ui-prefs.json";
const SAVE_DEBOUNCE_MS = 500;
// §3.2 / §3.3 pending patch 队列 cap:超过则 drop oldest(已应用到 prefs_,
// 仅影响 reconcile 重放)。与 MAX_AGENT_ORDER_LEN 同款 DOS-via-disk 防御。
const MAX_PENDING_PATCHES = 256;
// §3.6 chokidar 事件防抖窗口:burst 写盘合并成一次 reload(team-watcher 同款 200ms)。
const WATCHER_DEBOUNCE_MS = 200;
const SIDEBAR_WIDTH_MIN = 200;
const SIDEBAR_WIDTH_MAX = 500;
const SIDEBAR_WIDTH_DEFAULT = 260;
// Defensive cap: real usage is dozens of agents at most. The cap exists to
// stop a malicious or buggy WS client from forcing the server to persist an
// unbounded list to disk (DOS-via-disk).
const MAX_AGENT_ORDER_LEN = 1024;
// §3 cap: mirrors the client's MAX_SKILL_BAR_LEN. Real usage is a handful of
// pinned commands; the cap stops a malicious/buggy WS client from forcing an
// unbounded list to disk (DOS-via-disk, same defense as MAX_AGENT_ORDER_LEN).
const MAX_SKILL_BAR_LEN = 64;
// v2 §3 ⑦ caps for skill_bar.texts (custom text pins): count cap mirrors
// MAX_SKILL_BAR_LEN (DOS-via-disk defense); per-item length cap drops
// oversized snippets (NOT truncated — silent truncation would change what the
// user's chip injects).
const MAX_SKILL_TEXTS = 64;
const MAX_SKILL_TEXT_CHARS = 64;
// Spec 2026-11-12 §4.1: stored cap for the manually-picked workspace list.
// Mirrors the client lib/workspace-paths.ts constant (DOS-via-disk defense,
// same discipline as MAX_SKILL_BAR_LEN).
export const MAX_RECENT_WORKSPACES = 20;
// Prefs schema version for one-time migrations.
//   v1 (2026-11-08): sidebar Agents defaults collapsed; pre-v1 files flip once.
//   v2 (2026-11-08): UI default flips to light — every pre-v2 file is reset to
//                    the default theme once. (2026-11-11: the default is now
//                    the blue palette; the retired dark/light ids normalise
//                    through the theme whitelist, not through this version.)
const UI_PREFS_SCHEMA_VERSION = 2;
// Theme id whitelist (spec 2026-11-11 §4.9). The client registry owns the
// canonical id list (web/client/src/theme-registry.ts THEME_IDS); the server
// keeps its own copy because it cannot import browser code. A client contract
// test pins the two lists in sync. Unknown ids — including the retired
// "dark" / "light" — normalise to the default ("blue").
const ALLOWED_THEME_IDS = Object.freeze(["blue", "teal", "warm", "cryo", "one-dark"]);

function Defaults_() {
  return {
    ui_version: UI_PREFS_SCHEMA_VERSION,
    theme: "blue",
    sidebar: {
      collapsed: { active: false, history: false, agents: true, teams: false },
      width: SIDEBAR_WIDTH_DEFAULT,
      agent_order: [],
      view: "status",
    },
    workspace: { default_root: "", recent: [] },
    skill_bar: { order: [], texts: [], auto_hide: false },
  };
}

/** Version read from the RAW parsed file (not the merged object — defaults
 *  already carry the current version, which would mask a legacy file). */
function RawSchemaVersion_(parsed) {
  return IsPlainObject(parsed)
    && typeof parsed.ui_version === "number"
    && Number.isFinite(parsed.ui_version)
    && parsed.ui_version >= 1
    ? Math.floor(parsed.ui_version)
    : 0;
}

/**
 * Apply pending schema migrations to `DeepMerge_(Defaults_(), parsed)`.
 * v1: pre-`ui_version` files had the Agents section expanded — collapse it once.
 * v2: every pre-v2 file is reset to the default theme exactly once — even an
 *     explicit dark choice made before the light-default release. The version
 *     key makes this single-shot; post-v2 theme choices persist. Since
 *     2026-11-11 the default is the blue palette and the theme whitelist
 *     normalises the retired dark/light ids to it on every read.
 */
function MigratePrefs_(parsed, merged) {
  const raw_version = RawSchemaVersion_(parsed);
  if (raw_version < 1 && IsPlainObject(merged.sidebar) && IsPlainObject(merged.sidebar.collapsed)) {
    merged.sidebar.collapsed.agents = true;
  }
  if (raw_version < 2) merged.theme = "blue";
  merged.ui_version = Math.max(UI_PREFS_SCHEMA_VERSION, raw_version);
  return merged;
}

/**
 * True for plain {} objects; rejects null, arrays, primitives, functions.
 * Exported so HTTP route and WS handler reuse the same predicate as the
 * store — single source of truth (spec §6.8).
 */
export function IsPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Deep-merge `patch` onto `base`. Plain objects merge; everything else replaces. */
function DeepMerge_(base, patch) {
  if (!IsPlainObject(patch)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    // Prototype-pollution guard: JSON.parse('{"__proto__":{...}}') yields an
    // object with __proto__ as an own enumerable property. Plain assignment
    // (`out[k] = v`) would then trigger the __proto__ setter and mutate
    // Object.prototype globally. Same risk for `constructor` / `prototype`.
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (IsPlainObject(v) && IsPlainObject(base[k])) {
      out[k] = DeepMerge_(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** sha256(buffer) → hex 字符串。Buffer 输入避免 utf-8 双转换(spec §3.4 不变量 5)。 */
function Sha256Hex_(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function ClampWidth_(w) {
  if (typeof w !== "number" || !Number.isFinite(w)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(w)));
}

/**
 * Structural normalization for the configurable default workspace root.
 * Validates SHAPE only — never checks existence (a temporarily-unavailable
 * mount or not-yet-created dir must survive). Existence is checked at
 * resolve-time by ResolveDefaultWorkspaceRoot (session-utils.mjs).
 *
 *   - non-string / empty / relative path → ""  (use factory default)
 *   - contains NUL or control chars      → ""  (structurally illegal; would
 *                                          throw in any downstream fs call —
 *                                          defense-in-depth single source)
 *   - absolute path                      → resolve() result (folds "..",
 *                                          strips trailing "/"; resolve("/")
 *                                          stays "/" — never hand-strip the
 *                                          trailing slash or root collapses)
 *
 * NOTE: absoluteness is tested on the ORIGINAL trimmed string via isAbsolute,
 * NOT on resolve()'s output — resolve() makes every relative path absolute and
 * would mask it (spec §7.1 requires relative→""). "~" is NOT expanded; the UI
 * only ever supplies absolute real paths.
 */
function NormalizeDefaultRoot_(value) {
  if (typeof value !== "string") return "";
  if (/[\x00-\x1f]/.test(value)) return "";
  const trimmed = value.trim();
  if (!trimmed || !isAbsolute(trimmed)) return "";
  return resolve(trimmed);
}

/** Absolute-path detector mirrored from the client lib/workspace-paths.ts
 *  (POSIX `/`, Windows drive `X:/` / `X:\`, UNC `\\`). Platform-independent:
 *  the persisted list may carry paths from another platform than this server. */
function IsAbsoluteWorkspacePath_(value) {
  return value.startsWith("/")
    || /^[A-Za-z]:[\\/]/.test(value)
    || value.startsWith("\\\\");
}

/** Structural path normalization mirrored from the client
 *  NormaliseWorkspacePath_: trim + strip trailing separators while keeping
 *  filesystem roots ("/", "C:\"). No resolve()/existence check — the client
 *  cannot mirror path.resolve, and the picker only stores display paths. */
function NormalizeWorkspacePath_(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  // Gate runs AFTER trim so leading/trailing control whitespace matches the
  // client mirror (client trims first, then checks) — embedded controls stay
  // rejected (trim never removes \x00).
  if (!trimmed || /[\x00-\x1f]/.test(trimmed)) return "";
  if (!IsAbsoluteWorkspacePath_(trimmed)) return "";
  let end = trimmed.length;
  while (end > 1 && (trimmed[end - 1] === "/" || trimmed[end - 1] === "\\")) {
    // Windows drive root: "C:\" — the separator is the root itself.
    if (end - 1 === 2 && trimmed[1] === ":") break;
    end--;
  }
  const stripped = trimmed.slice(0, end);
  // Re-check after stripping: "\\\\" collapses to "\", which is no longer an
  // absolute path — the client mirror drops it, so do we.
  return IsAbsoluteWorkspacePath_(stripped) ? stripped : "";
}

/**
 * Spec 2026-11-12 §4.2 — mirror of client lib/workspace-paths.ts:
 *   ① non-array → []
 *   ② drop non-plain-object items / non-string / empty / relative paths /
 *      control-character paths
 *   ③ normalize trailing separators (keep roots)
 *   ④ used_at must be a finite number > 0 else 0
 *   ⑤ dedupe by normalized path keeping the greatest used_at (ties: first)
 *   ⑥ sort used_at desc, path asc (deterministic byte order)
 *   ⑦ cap MAX_RECENT_WORKSPACES
 * The two implementations must stay byte-identical in output — the client
 * PrefsEqual guard depends on it.
 */
export function NormalizeRecentWorkspaces_(value) {
  if (!Array.isArray(value)) return [];
  const by_path = new Map();
  for (const item of value) {
    if (!IsPlainObject(item)) continue;
    const path = NormalizeWorkspacePath_(item.path);
    if (!path) continue;
    const used_at = typeof item.used_at === "number"
      && Number.isFinite(item.used_at)
      && item.used_at > 0
      ? item.used_at
      : 0;
    const prev = by_path.get(path);
    if (!prev || used_at > prev.used_at) by_path.set(path, { path, used_at });
  }
  const out = [...by_path.values()].sort((a, b) => {
    if (b.used_at !== a.used_at) return b.used_at - a.used_at;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return out.slice(0, MAX_RECENT_WORKSPACES);
}

/**
 * Validate sidebar.agent_order: must be an array of unique non-empty strings.
 * Non-arrays / non-strings / duplicates / empty strings are dropped.
 * Order preservation matters — this is a user-visible sequence, not a set.
 */
function NormalizeAgentOrder_(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    if (item.length === 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= MAX_AGENT_ORDER_LEN) break;
  }
  return out;
}

/**
 * Sidebar view preference (spec 2026-12-23 §4.1): "project" is preserved,
 * everything else (missing / unknown / non-string) normalises to "status".
 * Mirrored by the client's ui-prefs-store so PrefsEqual stays byte-identical.
 */
function NormalizeSidebarView_(value) {
  return value === "project" ? "project" : "status";
}

/**
 * §3 归一化规则(编号顺序执行,剥前导 / 在去重之前):
 *  ①非数组→[] ②非字符串丢弃 ③剥前导 / ④空串丢弃(③→④ 使 "/" 剥成 "" 后被丢)
 *  ⑤重复丢弃(保序,剥斜杠后比较 —— ["/plan","plan"] → ["plan"])
 *  ⑥cap MAX_SKILL_BAR_LEN。
 *  勿按 NormalizeAgentOrder_ 字面顺序镜像(它是 type→empty→dedup→push→cap,
 *  无剥斜杠步,机械照抄会漏 ③④ 的先后约束)。
 */
function NormalizeSkillBarOrder_(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const bare = item.startsWith("/") ? item.slice(1) : item;
    if (bare.length === 0) continue;
    if (seen.has(bare)) continue;
    seen.add(bare);
    out.push(bare);
    if (out.length >= MAX_SKILL_BAR_LEN) break;
  }
  return out;
}

/**
 * v2 skill_bar.texts 归一化(编号顺序执行,trim 在去重之前):
 *  ①非数组→[] ②非字符串丢弃 ③trim ④trim 后空串丢弃
 *  ⑤重复丢弃(保序,trim 后比较 —— ["merged ","merged"] → ["merged"])
 *  ⑥单条长度 >MAX_SKILL_TEXT_CHARS 丢弃(不截断)⑦cap MAX_SKILL_TEXTS。
 *  与 NormalizeSkillBarOrder_ 的关键差异:不剥前导 /(文本钉存什么注入什么,
 *  "/plan" 是合法文本钉)、加 trim、加单条长度 cap —— 勿字面镜像。
 */
function NormalizeSkillTexts_(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    if (seen.has(trimmed)) continue;
    if (trimmed.length > MAX_SKILL_TEXT_CHARS) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_SKILL_TEXTS) break;
  }
  return out;
}

/** skill_bar.auto_hide 归一化(spec 2026-10-19 §3.5.3):仅 `value === true`
 *  通过,其他(false / undefined / 非布尔) → false。与 client 同款
 *  (web/client/src/stores/ui-prefs-store.ts:NormalizeSkillBarAutoHide),
 *  无 throw / 无 log —— 静默丢不合法值。 */
function NormalizeSkillBarAutoHide_(value) {
  return value === true;
}

export class UiPrefsStore {
  constructor(ctx, data_dir) {
    this.ctx_ = ctx;                                  // §3.2:用于 Broadcast(ctx, msg)
    this.data_dir_ = data_dir;
    this.file_path_ = join(data_dir, PREFS_FILE);
    this.prefs_ = Defaults_();
    this.save_timer_ = null;
    // §3.2 新字段:
    this.pending_patches_ = [];                       // Update patch 深拷贝队列
    this.last_known_hash_ = null;                     // sha256(盘上字节)hex;null=文件不存在
    this.watcher_ = null;                             // chokidar.FSWatcher
    this.watcher_timer_ = null;                       // WATCHER_DEBOUNCE_MS 防抖 timer
    this.self_write_in_flight_ = false;               // 自写抑制 belt(spec §3.6.4)
    this.Load_();
  }

  /** Returns a deep clone of current prefs (callers cannot mutate the store). */
  Get() {
    return JSON.parse(JSON.stringify(this.prefs_));
  }

  /**
   * Merge `patch` into prefs and schedule async write.
   * Silently ignores non-object input.  Always re-normalises sidebar.width
   * so a stale client's out-of-range value is clamped before persistence.
   *
   * §3.3 pending_patches_ 累积器:patch 深拷贝入队,供 ReconcileAndWrite_
   * 在带外写入检测后按序重放(覆盖外部写入 + UI 顺序变更不丢失)。队列
   * 超 MAX_PENDING_PATCHES 时 drop oldest —— 被 cap 丢掉的 patch 必须已
   * 在本次 Update 同步 DeepMerge 进 prefs_(下方两行已先入队再 DeepMerge),
   * 故丢弃只影响 reconcile 重放,不影响内存态真相源。
   */
  Update(patch) {
    if (!IsPlainObject(patch)) return;
    // §3.3: 深拷贝入队,防调用方后续突变 patch 影响队列快照
    this.pending_patches_.push(JSON.parse(JSON.stringify(patch)));
    if (this.pending_patches_.length > MAX_PENDING_PATCHES) {
      this.pending_patches_.shift();                  // drop oldest(已应用到 prefs_,仅影响 reconcile 重放)
    }
    const merged = DeepMerge_(this.prefs_, patch);
    this.prefs_ = this.NormalizeAll_(merged);
    this.Save_();
  }

  /** Sync flush — call from shutdown.mjs before process exits.
   *  §3.4:走 ReconcileAndWrite_(true) 同步路径 —— 写盘前对账外部写入,
   *  避免停机覆盖外部写入;sync 分支无插入,整队清空安全。 */
  Flush() {
    if (this.save_timer_) {
      clearTimeout(this.save_timer_);
      this.save_timer_ = null;
    }
    this.ReconcileAndWrite_(true);
  }

  // --- private ---

  Load_() {
    try {
      if (!existsSync(this.file_path_)) {
        this.last_known_hash_ = null;                 // 文件不存在:hash = null
        return;
      }
      const raw = readFileSync(this.file_path_);      // Buffer,不传 'utf-8'(spec §3.4 不变量 5)
      const parsed = JSON.parse(raw.toString("utf-8"));
      if (IsPlainObject(parsed)) {
        this.prefs_ = this.NormalizeAll_(MigratePrefs_(parsed, DeepMerge_(Defaults_(), parsed)));
        this.last_known_hash_ = Sha256Hex_(raw);      // §3.2:成功路径写 hash(基于盘上字节)
      } else {
        this.last_known_hash_ = null;                 // 非 plain object 视同损坏
      }
    } catch (err) {
      console.warn(`[ui-prefs] Load failed (using defaults): ${err.message}`);
      this.prefs_ = Defaults_();
      this.last_known_hash_ = null;                   // catch 路径(JSON.parse 失败等):hash = null
    }
  }

  /**
   * 集中 normalize 链(spec §3.8):Load_/Update_/ReconcileAndWrite_/ReloadFromExternalChange_
   * 全部调本方法,消除三处重复。原 Load_/Update_ inline 块逐字搬入,normalize 顺序不变
   * (sidebar → workspace → skill_bar;§5.1.1 round-5:即使 patch 省略 workspace 键,
   * 仍会归一化 this.prefs_ 里残留的非法 default_root 值,因归一化作用于 merged 全量)。
   */
  NormalizeAll_(merged) {
    merged.ui_version = Number.isFinite(merged.ui_version) && merged.ui_version >= 1
      ? Math.floor(merged.ui_version)
      : UI_PREFS_SCHEMA_VERSION;
    merged.theme = ALLOWED_THEME_IDS.includes(merged.theme) ? merged.theme : "blue";
    if (IsPlainObject(merged.sidebar)) {
      merged.sidebar.width = ClampWidth_(merged.sidebar.width);
      merged.sidebar.agent_order = NormalizeAgentOrder_(merged.sidebar.agent_order);
      merged.sidebar.view = NormalizeSidebarView_(merged.sidebar.view);
    }
    if (IsPlainObject(merged.workspace)) {
      merged.workspace.default_root = NormalizeDefaultRoot_(merged.workspace.default_root);
      merged.workspace.recent = NormalizeRecentWorkspaces_(merged.workspace.recent);
    }
    if (IsPlainObject(merged.skill_bar)) {
      merged.skill_bar.order = NormalizeSkillBarOrder_(merged.skill_bar.order);
      merged.skill_bar.texts = NormalizeSkillTexts_(merged.skill_bar.texts);
      merged.skill_bar.auto_hide = NormalizeSkillBarAutoHide_(merged.skill_bar.auto_hide);
    }
    return merged;
  }

  Save_() {
    if (this.save_timer_) return;
    this.save_timer_ = setTimeout(() => {
      this.save_timer_ = null;
      this.ReconcileAndWrite_(false);                 // §3.4 异步路径 + 带外写入对账
    }, SAVE_DEBOUNCE_MS);
  }

  /**
   * §3.5 把损坏的 ui-prefs.json rename 成 .corrupt-<ts>,同 _BackupCorrupt。rename 失败也不抛 —— 下次 ReconcileAndWrite_ 写盘会
   * 直接覆盖,死循环风险为零(reconcile 路径里 disk_prefs === null 时不动
   * prefs_,落到 §3.4 step 6 用内存态重建新文件)。
   */
  BackupCorrupt_() {
    const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
    const backup = `${this.file_path_}.corrupt-${ts}`;
    try {
      renameSync(this.file_path_, backup);
      console.warn(`[ui-prefs] corrupt ui-prefs.json backed up to ${basename(backup)}; ` +
        `keeping in-memory state — next save will write a fresh file.`);
    } catch (err) {
      console.warn(`[ui-prefs] corrupt backup failed (${err.message}); next save will overwrite.`);
    }
  }

  /**
   * §3.4 单源写盘:写盘前读盘对账带外写入。
   *
   * 同步分支(sync=true):writeFileSync 期间无插入,整队清空安全;
   * 异步分支(sync=false):写盘前同步捕获 written_pending + 置 self_write_in_flight_=true,
   * .then 里按落盘快照条数 splice(0, written_pending) + 回写 hash + 清 flag;
   * .catch 也清 flag(失败不卡后续 watcher 自写抑制)。
   *
   * external_change 检测(disk_hash !== last_known_hash_):把 pending_patches_
   * 按序 DeepMerge 到 disk_prefs 上 —— 外部写入 + UI 顺序变更都不丢失。
   * 解析失败/非 plain object → BackupCorrupt_() rename 走损坏文件,disk_prefs
   * 保持 null → 不动 prefs_,落到 step 6 用内存态重建新文件。
   */
  ReconcileAndWrite_(sync) {
    try {
      mkdirSync(this.data_dir_, { recursive: true });

      // 1. 读盘字节 + hash;文件不存在 → disk_raw=null, disk_hash=null
      let disk_raw = null;
      let disk_hash = null;
      if (existsSync(this.file_path_)) {
        try {
          disk_raw = readFileSync(this.file_path_);   // Buffer(spec §3.4 不变量 5)
          disk_hash = Sha256Hex_(disk_raw);
        } catch (err) {
          // §3.4 / §4.8: 读失败 → 跳过对账,照写内存态
          console.warn(`[ui-prefs] disk read skipped during reconcile: ${err.message}`);
        }
      }

      // 2. 带外写入检测:null hash 与任何 hash 都不等(文件刚被删/创建也算外部变更)
      const external_change = disk_hash !== null && disk_hash !== this.last_known_hash_;

      if (external_change) {
        // 3. 解析盘上;失败 → BackupCorrupt_ + 跳过(disk_prefs 保持 null,不动 prefs_)
        let disk_prefs = null;
        try {
          const parsed = JSON.parse(disk_raw.toString("utf-8"));
          if (IsPlainObject(parsed)) disk_prefs = MigratePrefs_(parsed, DeepMerge_(Defaults_(), parsed));
          else throw new Error("external ui-prefs.json is not a plain object");
        } catch (err) {
          // §3.5 / §4.7: 损坏文件 rename 走,内存态保留,下面用内存态重建新文件
          console.warn(`[ui-prefs] external content corrupt, keeping in-memory: ${err.message}`);
          this.BackupCorrupt_();
        }
        if (disk_prefs !== null) {
          // 4. pending_patches_ 按序 DeepMerge 到 disk 上(覆盖外部写入 + UI 顺序变更不丢)
          let merged = disk_prefs;
          for (const patch of this.pending_patches_) {
            merged = DeepMerge_(merged, patch);
          }
          // 5. 归一化 + 应用到 prefs_
          this.prefs_ = this.NormalizeAll_(merged);
        }
        // disk_prefs === null:不动 prefs_,落到下面用内存态重建文件
      }

      // 6. 写盘(写盘路径必写)
      const json = JSON.stringify(this.prefs_, null, 2);
      if (sync) {
        writeFileSync(this.file_path_, json, "utf-8");
        // sync fast path:writeFileSync 期间无插入,整队清空安全
        this.last_known_hash_ = Sha256Hex_(Buffer.from(json, "utf-8"));
        this.pending_patches_ = [];
      } else {
        // 异步:写盘前同步捕获快照条数 + 置位(防 watcher 在 .then 之前误读外部写入)
        const written_pending = this.pending_patches_.length;
        this.self_write_in_flight_ = true;
        writeFile(this.file_path_, json, "utf-8").then(() => {
          this.last_known_hash_ = Sha256Hex_(Buffer.from(json, "utf-8"));
          // 按落盘快照条数 splice:writeFile 在途期间新到的留队
          this.pending_patches_.splice(0, written_pending);
          this.self_write_in_flight_ = false;
        }).catch((err) => {
          this.self_write_in_flight_ = false;
          console.error(`[ui-prefs] async save error: ${err.message}`);
        });
        return;  // 异步分支提前返回,hash 由 .then 回写
      }
    } catch (err) {
      console.error(`[ui-prefs] ReconcileAndWrite_ error: ${err.message}`);
    }
  }

  /**
   * §3.6 启动 chokidar 监听 ui-prefs.json 单文件,带外写入触发 200ms 防抖合并
   * 后 ReloadFromExternalChange_ 复用对账前半段(读盘 + hash 比对 + BackupCorrupt_
   * 降级 + pending 重放 + 广播 UI_PREFS_CHANGED)。team-watcher 同款配置。
   *
   * 调用窗口:spec §3.7.1 明确接受 ctx.wss 在构造后但 listen 前的未完全初始化窗口
   * —— 广播段有 ctx_.wss 守卫兜底(wss 为 undefined 时跳过广播,等下次外部写入)。
   */
  StartWatcher() {
    if (this.watcher_) return;
    this.watcher_ = WatchWithFallback(this.file_path_, {
      persistent: true,
      ignoreInitial: true,
      // 防本模块自己写的 .corrupt-<ts> 备份被 FSEvents 父目录事件冒泡误处理。
      // 我们的时间戳格式为 YYYYMMDD-HHMMSS(含连字符),不能照抄 team-watcher
      // 的 /\.corrupt-\d+$/ —— 那要求 corrupt- 后立刻是纯数字,我们的 ts
      // 含非数字,会被反向匹配漏过。用前缀匹配 /\.corrupt-/ 全覆盖。
      ignored: /\.corrupt-/,
      awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 10 },
    });
    const handler = (path) => this.OnWatchEvent_(path);
    this.watcher_.on("change", handler);
    this.watcher_.on("add", handler);
    this.watcher_.on("error", (err) => {
      console.warn(`[ui-prefs] watcher error: ${err.message}`);
    });
  }

  /**
   * 幂等停止 watcher:清防抖 timer + await close + 置 null。
   * shutdown.mjs fire-and-forget 调用(不 await),5s forced exit 兜底。
   */
  async StopWatcher() {
    if (this.watcher_timer_) {
      clearTimeout(this.watcher_timer_);
      this.watcher_timer_ = null;
    }
    const w = this.watcher_;
    if (!w) return;
    this.watcher_ = null;
    try { await w.close(); } catch { /* ignore */ }
  }

  /**
   * chokidar change/add 事件防抖入口:WATCHER_DEBOUNCE_MS(200ms)内多次事件合并
   * 成一次 ReloadFromExternalChange_ 调用。计划 #2 计时器写锁存但 mode 消费原值的
   * 死状态教训:用 return(不是 if-set-then-let-fall-through)防止 burst 期间多次
   * setTimeout 排队 —— 每次只在 timer 空时新建一次,reload 后 timer 清空可再触发。
   */
  OnWatchEvent_(_path) {
    if (this.watcher_timer_) return;                  // 200ms 防抖合并 burst
    this.watcher_timer_ = setTimeout(() => {
      this.watcher_timer_ = null;
      this.ReloadFromExternalChange_();
    }, WATCHER_DEBOUNCE_MS);
  }

  /**
   * §3.6 / §4.1-§4.9 带外写入对账 + 广播。自写抑制双门:
   *   - belt: self_write_in_flight_(异步写盘在途吞,主抑制仍是 hash 比对)
   *   - 主门: disk_hash === last_known_hash_(我们自己的写盘已回写 hash)
   *
   * 不变量:hash 基于 Buffer(盘上字节),不是 JSON.stringify(prefs_)—— normalize
   * 后的 prefs_ 与盘上字节顺序可能不一致,用 stringify 会永久误判外部写入。
   *
   * pending_patches_ 不清:外部 patch 已并入 prefs_ 但未落盘,保留下次写盘成功
   * splice 时取出(spec §3.6.3 不变量 4)。
   */
  ReloadFromExternalChange_() {
    try {
      // §3.6.4 belt:异步写盘在途一律吞,主抑制仍是 hash 比对
      if (this.self_write_in_flight_) return;
      if (!existsSync(this.file_path_)) return;      // §4.6 文件被删
      const disk_raw = readFileSync(this.file_path_);
      const disk_hash = Sha256Hex_(disk_raw);

      // 自写抑制:hash 相等 = 我们自己写的 → 跳过
      if (disk_hash === this.last_known_hash_) return;

      // 带外变更 detected → 复用对账前半段
      let disk_prefs = null;
      try {
        const parsed = JSON.parse(disk_raw.toString("utf-8"));
        if (IsPlainObject(parsed)) disk_prefs = MigratePrefs_(parsed, DeepMerge_(Defaults_(), parsed));
        else throw new Error("external ui-prefs.json is not a plain object");
      } catch {
        // §3.5 / §4.7: parse 失败 → BackupCorrupt_ + return(不动内存、不广播)
        this.BackupCorrupt_();
        return;
      }
      let merged = disk_prefs;
      for (const patch of this.pending_patches_) merged = DeepMerge_(merged, patch);
      this.prefs_ = this.NormalizeAll_(merged);
      this.last_known_hash_ = disk_hash;              // 不写盘,这里手动回写
      // pending 不清:patch 已并入 prefs_ 但未落盘;保留下次写盘成功 splice

      // 广播(team-watcher BroadcastNow_ 同款)
      if (this.ctx_ && this.ctx_.wss) {
        Broadcast(this.ctx_, MakeUiPrefsChangedMessage(this.Get()));
      }
    } catch (err) {
      console.warn(`[ui-prefs] ReloadFromExternalChange_ failed: ${err.message}`);
    }
  }
}
