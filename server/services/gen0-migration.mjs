// web/server/services/gen0-migration.mjs
//
// gen-0 lazy first-open migration (spec
// docs/superpowers/specs/2026-09-18-gen0-auto-migration.md): ctx orchestration
// gates + fs (path, classify, atomic write, Update/Flush). Imports the pure
// synthesis modules (gen0-journal-synth / gen0-raw-strays) — this module is
// the ONLY one in the gen0 family that touches ctx or the filesystem.
//
// This file lands task-by-task (plan 2026-09-18-gen0-auto-migration-plan.md):
//   t-4 — GEN0_ORIGIN / StructuredLogPath_ / ClassifyExistingLog_ /
//         WriteStructuredLogAtomic_ (§5.6 上半 + H4, the writer contract
//         surface of §8.1-6);
//   t-5 (this commit) — MaybeMigrateGen0_ gates / idempotency / orphan /
//         defer + crash-safe ordering (§5.2 + §5.6 下半 + 裁决⑤/H2/H6).
//
// Design references:
//   docs/superpowers/specs/2026-09-18-gen0-auto-migration.md
//     §5.6 write + stamp + idempotency (header origin H4, crash-safe order)
//     §3 iron rule 1 (atomic writes, zero session loss) / 3 (write-then-stamp)
//     §7-5 tmp-crash residue is harmless (unique tmp name, never cleaned)
//   web/server/services/structured-storage.mjs — SessionDir_ escape-check
//     semantics mirrored here (AssertSafeSessionId + relative containment);
//     EnsureSessionLocked_ header-once behavior the writer must stay
//     compatible with (initial_size === 0 is the ONLY header-write branch)
//   web/server/session-store.mjs WriteNowSync_ (:612-657) — the sync
//     tmp→write→fsync→close→rename→dir-fsync atomic-write form ported here
//   /root/rawlog-seed-exp/synthesize.py V7 — output byte shape (header line +
//   one JSON per event + trailing "\n"), plus the origin field (H4)

import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { AssertSafeSessionId } from "./session-id.mjs";
// t-5:H2 defer 守卫 / H3 取源定位 / 合成 + strays 管线(全部既有模块复用)。
import { HasSeenStructured_ } from "./structured-tap.mjs";
import { FindResumableOwnTranscript_, GetSessionCwd_, ProjectLookupRoots_ } from "./session-utils.mjs";
import { BurstCrossCheck_, MergeStraysIntoSynth_, ParseRawTailForMigration_ } from "./gen0-raw-strays.mjs";
import { SynthesizeJournalEvents_ } from "./gen0-journal-synth.mjs";

// H4: header origin literal. Only headers WE atomically wrote carry this —
// a live StructuredStorage-created header ({v,kind,created_at} without
// origin) classifies as "orphan". Stamped gen-2 sessions never reach the
// migration predicate, so the two header populations never collide.
export const GEN0_ORIGIN = "gen0-synthesis";

/**
 * <data_dir>/sessions/<sid>/structured.log — the SAME layout StructuredStorage
 * constructs (its constructor joins the "sessions" segment internally,
 * structured-storage.mjs:68; built here independently, never touching its
 * private state). Escape check mirrors SessionDir_ (structured-storage.mjs:
 * 78-86): AssertSafeSessionId + relative-path containment.
 */
export function StructuredLogPath_(ctx, session_id) {
  AssertSafeSessionId(session_id, "gen0 StructuredLogPath_");
  const root = resolve(ctx.config.data_dir, "sessions");
  const dir = resolve(root, session_id);
  const rel = relative(root, dir);
  if (rel === "" || rel.startsWith("..") || rel.includes(":")) {
    throw new Error(`gen0: session path escapes storage root for ${JSON.stringify(session_id)}`);
  }
  return join(dir, "structured.log");
}

/**
 * H4 three-state classification: "absent" (no file) | "gen0" (header.origin
 * === GEN0_ORIGIN — the crash-window completed state) | "orphan" (exists but
 * without our origin — !186 leftover / corrupted). Read failure or an
 * unparseable first line → "orphan" (rename-aside keeps the evidence, then a
 * resynthesis is never worse than absent). Never throws.
 */
export function ClassifyExistingLog_(log_path) {
  if (!log_path || !existsSync(log_path)) return "absent";
  try {
    const fd = openSync(log_path, "r");
    try {
      const buf = Buffer.alloc(512);
      const n = readSync(fd, buf, 0, 512, 0);
      const first = buf.toString("utf8", 0, n).split("\n")[0];
      const header = JSON.parse(first);
      return header?.origin === GEN0_ORIGIN ? "gen0" : "orphan";
    } finally { closeSync(fd); }
  } catch {
    return "orphan";
  }
}

/**
 * SYNC atomic write (session-store WriteNowSync_ :612-657 form ported):
 * unique tmp → write → fsync → close → rename → best-effort dir fsync.
 * THROWS on failure — the caller (MaybeMigrateGen0_, t-5) wraps every call
 * in the outer catch that turns failure into a warn + current-state render.
 * Layout = header line + one JSON per event line + trailing "\n"
 * (synthesize.py V7 output + the origin field, H4). Handled failures unlink
 * their tmp; a hard-crash tmp residue is swept at boot by
 * services/tmp-debris-cleanup.mjs (issue #89).
 */
export function WriteStructuredLogAtomic_(log_path, events, created_at) {
  const dir = dirname(log_path);
  mkdirSync(dir, { recursive: true });
  const header = { v: 1, kind: "structured-log-header", created_at, origin: GEN0_ORIGIN };
  const lines = [JSON.stringify(header)];
  for (const e of events) lines.push(JSON.stringify(e));
  const payload = Buffer.from(lines.join("\n") + "\n", "utf8");
  const tmp = `${log_path}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  let fd;
  try {
    fd = openSync(tmp, "w", 0o644);
    let written = 0;
    while (written < payload.length) {
      const n = writeSync(fd, payload, written, payload.length - written);
      if (n <= 0) throw new Error(`gen0 write: writeSync returned ${n}`);
      written += n;
    }
    fsyncSync(fd);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} fd = undefined; }
    try { unlinkSync(tmp); } catch {}
    throw err;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
  try {
    renameSync(tmp, log_path);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
  try {
    const dfd = openSync(dir, "r");
    try { fsyncSync(dfd); } finally { closeSync(dfd); }
  } catch { /* dir fsync best-effort(部分 FS 拒绝 O_RDONLY dir fsync)*/ }
}

const MIGRATION_RAW_TAIL_BYTES = 2 * 1024 * 1024;   // 镜像 session-snapshot.mjs:42

/**
 * gen-0 lazy 首开迁移(spec §5.1-§5.6)。挂点 = MakeSnapshot 顶部、Get 之前
 * (H1 stale-copy 陷阱,t-6 挂接)。全同步零 await(Node 单线程串行化全部
 * 调用点);外层 catch 永不抛(裁决⑦:失败回现状 raw 渲染,打开不挡)。
 * deps.write_log_:崩溃序断言的测试注入(默认 WriteStructuredLogAtomic_)。
 */
export function MaybeMigrateGen0_(ctx, session_id, deps = {}) {
  const write_log_ = deps.write_log_ || WriteStructuredLogAtomic_;
  try {
    // Gate 0(D6):结构性 ctx 完整性 —— 静默 no-op(legacy 测试 ctx 形状)。
    if (!ctx?.config?.data_dir || !ctx.session_store || !ctx.session_storage) return;

    const session = ctx.session_store.Get(session_id);
    if (!session) return;
    AssertSafeSessionId(session_id, "gen0 migrate");                   // 红线 5:raw_path join 前硬校验

    // §5.2 门序 —— 静默 return(D5:switch 高频路径,门失败是常态非事件)。
    if ((session.cli_backend_id ?? "sessionDae") === "pi") return;      // §7-11
    if (session.ui_generation || session.storage_gen) return;          // gen-1/gen-2 排除(§2.6-2)
    const raw_path = join(resolve(ctx.config.data_dir), "sessions", session_id, "raw.log");
    if (!existsSync(raw_path)) return;                                 // 裁决②
    if (ctx.config.bubble_render === false || ctx.config.structured_render === false) return; // §7-9
    if (!ctx.session_store.IsBubbleCapable()) return;                  // D2,§7-10
    if (HasSeenStructured_(ctx, session_id)) {                         // H2 defer
      console.log(`[gen0-migrate] defer ${session_id} live-structured-already-emitted`);
      return;
    }

    // H3 取源:live journal → 镜像刷新 → 镜像最新份。
    const candidates = [];
    try { candidates.push(GetSessionCwd_(ctx, session_id, session.workspace)); } catch { /* 下一候选 */ }
    candidates.push(resolve(session.workspace));
    const own = FindResumableOwnTranscript_(candidates, ProjectLookupRoots_(ctx), session_id);
    if (own) {
      try { ctx.transcript_mirror?.SnapshotIfValid_(session_id, own); } catch { /* 尽力刷新 */ }
    }
    const snap_path = ctx.transcript_mirror
      ? ctx.transcript_mirror.LatestValidSnapshotPath_(session_id)
      : null;
    if (!snap_path) {
      console.warn(`[gen0-migrate] ${session_id} no-transcript-source`);   // 裁决⑦
      return;
    }

    const log_path = StructuredLogPath_(ctx, session_id);
    const classify = ClassifyExistingLog_(log_path);

    if (classify === "gen0") {
      // H4 崩溃窗口完成态:文件已是我们原子写落的 —— 只补戳。
      ctx.session_store.Update(session_id, { ui_generation: "bubble", storage_gen: "structured" });
      ctx.session_store.Flush();                                      // H6 同步消窗
      console.log(`[gen0-migrate] done ${session_id} stamps-only (origin match)`);
      return;
    }

    if (classify === "orphan") {
      renameSync(log_path, `${log_path}.orphan-${Date.now()}`);        // 证据保留(H4,§13-1)
      console.log(`[gen0-migrate] orphan ${session_id} renamed-aside, resynthesizing`);
    }

    const journal_text = readFileSync(snap_path, "utf8");
    const { events: journal_events, bad_lines } = SynthesizeJournalEvents_(journal_text, session_id);
    const raw_tail = ctx.session_storage.ReadTail(session_id, MIGRATION_RAW_TAIL_BYTES);
    const { strays, burst_assistant } = ParseRawTailForMigration_(raw_tail);
    const burst = BurstCrossCheck_(journal_events, burst_assistant);
    if (burst.total >= 1) {
      console.log(`[gen0-migrate] burst-check ${session_id} exact=${burst.exact} partial=${burst.partial} nomatch=${burst.nomatch} total=${burst.total}`);
    }
    const events = MergeStraysIntoSynth_(journal_events, strays);

    // 裁决⑤ 崩溃安全两步序:先原子写盘,后落戳 —— 两步之间崩溃 = 仍是
    // 未迁移态,下次打开走上方 "gen0" 分支自愈,零半迁移态。
    write_log_(log_path, events, CreatedAtFromSnap_(snap_path));

    ctx.session_store.Update(session_id, { ui_generation: "bubble", storage_gen: "structured" });
    ctx.session_store.Flush();                                        // H6

    const frags = events.filter((e) => e.type === "assistant_message" && e.status === "streaming").length;
    const count = (t) => events.filter((e) => e.type === t).length;
    console.log(`[gen0-migrate] done ${session_id} events=${events.length} assistant=${frags} user=${count("user_message")} tool_call=${count("tool_call")} tool_result=${count("tool_result")} strays=${strays.length} bad_lines=${bad_lines}`);
  } catch (err) {
    console.warn(`[gen0-migrate] ${session_id} failed: ${err?.message}`);   // 裁决⑦
  }
}

function CreatedAtFromSnap_(snap_path) {                              // D9
  const ts = Number(basename(snap_path).split(".")[1]);
  return Number.isFinite(ts) ? ts : Date.now();
}
