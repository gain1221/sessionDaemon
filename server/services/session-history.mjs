// web/server/services/session-history.mjs
//
// Server-side read chain for the bubble-arm history backfill — single-
// source edition (2026-09-17 spec §5.5): storage_gen-stamped sessions
// persist to structured.log ONLY, so this service answers every
// history-request from that one file. The client hits the top of its
// transcript and asks for progressively older structured events; each
// request returns one page — at most 8000 events / 512KB serialized (H5,
// symmetric to the snapshot attach caps), chrono order — until the file
// head (the session's true beginning) or an honest defensive terminal.
//
// Cursor semantics (H3, spec §3 iron rule 3): a cursor is an opaque,
// server-issued token encoding a STORAGE POSITION — never event-id
// monotonicity (ids are randomUUIDs). Two generations (MR③ t-c6, §7.5/§7.6):
//   - v3 `{v:3, off}` (file mode, CURSOR_VERSION): `off` = the byte offset
//     of the already-served boundary line start; the next page is everything
//     strictly before it. Per H3c every non-terminal page's reply cursor
//     encodes THAT page's scan-bottom zero-open line's start, so a served
//     page can never be re-read. v2 (any line byte anchor) decodes for
//     legacy 纵深防御; the v1 shape ({v:1, src, off, anchor_id}, the deleted
//     dual-source chain's token) is foreign and drops silently (H3).
//   - v4 `{v:4, seq}` (DB keyset mode): `seq` = the served page's oldest F1
//     slot on the session's single monotonic seq space — same H3c guarantee
//     (issued position stays valid; the counter never rehands a value).
//     v4 emission retired (MR④ t-4); in-flight v4 tokens decode and page
//     through the same-value (seq,seq) pair shim (§5-18).
//   - v5 `{v:5, main_seq, agent_seq}` (DB keyset dual-key, MR④ t-4): the
//     served page's per-class floors — a null key means that class is
//     exhausted (seq predicates on NULL are always false, the same 恒空界
//     the SQL takes); reached_begin pages never emit a token, so both keys
//     are never null together.
// Generation interplay (§7.6, both directions honest, zero silent loss):
// v3/v2 on a db_ready session → 'anchor-not-found' terminal (byte offsets
// are meaningless to the DB — the client re-bootstraps, never silently
// stranded); v4/v5 on a file read (degrading/migrating) → silent drop (v1/
// unknown-version semantics reused — the client re-bootstraps and the next
// bootstrap re-anchors on whichever arm serves).
// Tokens are unsigned by design and carry NO content validation
// or self-healing: the retention file is append-only and never truncated
// (H2 / §3.4), so an issued offset stays valid for the file's lifetime —
// the worst a stale or forged token can do is re-serve one page or reach
// an honest terminal for that one session, never data loss.
//
// Gates (§5.5): kill-switch (bubble_history = the backfill-answer switch
// only — retention itself is gated by the stamp elsewhere) → session
// exists → storage_gen stamp. Unstamped sessions are never served (their
// past may be raw-only); the stamp is backend-agnostic — a pi session
// stamped through the same Create single-point (pi bubble arm, out-3) is
// served identically. MR③ t-c6 inserts the DB read gate after the
// stamp gate: DbGate_ (the t-c5 snapshot chain, kill-switch → db_ready →
// Open_) passes → the DB keyset arm answers; any miss or in-branch failure
// → the file arm below VERBATIM (读降级 = 今天行为,读不被迁移/降级阻塞).
// MR③ t-c7 adds the lazy-migration trigger at the same gate: a migration-
// pending disk shape (stocked structured.log, no ready DB) spawns the shared
// per-session worker — THIS read still takes the file arm; the next read
// after the migration commit goes DB (§6.1 三触发,裁决 6).
// Defensive terminals, both honest (no events,
// no cursor, no fabricated begin marker, a reason string):
//   - "log-missing"      the retention file is absent/unreadable — a
//                        stamped session's file should always exist
//                        (§5.5 防御分支 1); with the DB source also
//                        missing this is the single exit both arms share
//                        (台账 #12 — 客户端零新分支);
//   - "anchor-not-found" the anchor id is not in this retention — the
//                        residual path is a client holding a LIVE event as
//                        anchor after a retention Append failure (ENOSPC,
//                        §5.5 防御分支 2); the shard-rooted anchor miss was
//                        closed by FindLineOffsetById_'s dual key (R1, t-3);
//                        DB-side reuse: three-source miss (§7.5) and the
//                        v3/v2-on-db_ready generation cell (§7.6 格 2).
//
// reached_begin truthfulness (Y2): only a page that covers every data line
// before its anchor may claim it — hit_head from the storage layer, or a
// degenerate headerless file whose page reaches byte 0 (next_offset 0 is
// never cursor-encodable, DecodeCursor_ rejects off ≤ 0); the byte-0 event
// itself is always served, never dropped to dodge an unencodable cursor —
// the precedent is the deleted chain's byte-0 special case. An empty page
// is head-synonymous: under the single source there is no "empty page
// advancing" middle state — the window-doubling machinery died with the
// chain that needed it.
//
// Design references:
//   docs/superpowers/specs/2026-09-17-bubble-structured-only-storage-design.md
//     §5.5 (single-source chain + gates + reason set) / §8.1.6 (test matrix)
//     / H3 / H3c (cursors) / H5 (page caps) / R1 (dual-key anchor, t-3)
//     / Y2 (byte-0 page + off ≤ 0 rejection)
//   docs/superpowers/specs/2026-09-16-bubble-history-backfill-design.md
//     §3 iron rules 3 and 5 (storage-position cursors, verbatim events)
//   web/server/services/structured-storage.mjs — the retention primitives:
//     FindLineOffsetById_ (dual-key anchor lookup) / ReadPageBefore_
//     (page + next_offset + hit_head) / HasLogFile_ (§5.5 discrimination)

import { Buffer } from "node:buffer";
import { MakeHistoryReplyMessage } from "../protocol.mjs";
import { CollectBackward_ } from "./structured-fold.mjs";
import { DbGate_ } from "./session-snapshot.mjs";
import { AGENT_PAGE_BOOTSTRAP } from "./session-db.mjs";

// §5.4 消息粒度分页(2026-09-18 spec):K = 范围内去重 message 数的收集
// 停止线 —— 触到后下探继续到零开放行(§5.5);页内容量由 K + 波 overrun
// 决定(裁决①:v2 的 16MB bound 与 K=50 的 ~15MB/页冲突,字节参数降级为
// advisory,验收数学回到 K)。
const HISTORY_PAGE_MAX_MESSAGES = 50;
// advisory(裁决①):页扫描成本告警,只 warn 不改变语义 —— 零开放需求
// 优先,波 overrun 可继续超出。16MB ≈ K=50 顺序页的典型扫描量。
// 页级无折叠字节停止线:§5.4 表 + 裁决①明文「页内容量由 K + 波 overrun
// 决定,验收数学回到 K」——若并立一条字节线,马拉松密度(~300KB/消息
// raw)下 512KB ≈ 1.7 条消息/页,«≤~25 页」验收被击穿。字节停止线仅
// 存在于快照侧(§5.3 表 SNAPSHOT_MAX_FOLDED_BYTES,收集行数小得多)。
const HISTORY_PAGE_SCAN_ADVISORY_BYTES = 16 * 1024 * 1024;
// §5.4 cursor v:3:{v:3, off} —— off = 零开放行行首字节锚(H3c 收窄:
// 非「最老完整消息首片段行」—— 零开放行与最老收录内容之间可能夹 verbatim
// 行,锚消息头会把它们重复下发给下一页)。v2(任意行字节锚)兼容解码;
// v1 tokens(src/anchor_id-bearing)foreign and drop silently(H3 不变)。
const CURSOR_VERSION = 3;
// base64url alphabet, unpadded — anything else is a foreign token.
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Encode a cursor — a storage position — as an opaque base64url token.
 * Unsigned by design: the retention file is append-only (H2), so the offset
 * is stable for the file's lifetime; the worst a forged token can do is
 * re-serve one page or reach an honest terminal, never lose data.
 * MR④ t-4(§3.2.1):`main_seq`+`agent_seq` 在场 → v5 DB keyset 双键
 * `{v: 5, main_seq, agent_seq}`(MR④ t-6 起主链页 main-only:main_seq = 已服
 * 主槽页 floor,agent_seq 恒 null —— ND-3,旧 token 非空 agent 键解码后
 * 忽略);MR④ t-7(§4.4):`f1`+`ev` 在场 → v6 per-agent 双轴 keyset
 * `{v: 6, f1, ev}`(f1/ev = 该 agent 两轴页 floor,键 null = 该轴已尽);
 * 缺省 → 文件模式 v3(字节偏移)原样 —— 各世代同函数、按载荷域分形。
 * v4 发射臂退役(t-c6 中间态);v4 仍解码(同 main_seq 单游标续读,
 * §5-18 无损)。
 */
export function MakeCursorToken_({ off, main_seq, agent_seq, f1, ev }) {
  if (main_seq !== undefined && agent_seq !== undefined) {
    // v5 DB keyset 双键(§3.2.1 页路径):键可为 null = 该类已尽(谓词取恒空界,
    // seq >= / seq < 对 NULL 恒假);至少一键非 null 由调用方保证(双桶皆空 →
    // reached_begin → cursor:null,不发 token)。
    return Buffer.from(JSON.stringify({ v: 5, main_seq, agent_seq }), "utf8")
      .toString("base64url");
  }
  if (f1 !== undefined && ev !== undefined) {
    // v6 per-agent 双轴 keyset(§4.4 agent 续翻):f1/ev = 该 agent 两轴页
    // floor;键可为 null = 该轴已尽(轴尽标记);双轴皆尽 → reached_begin →
    // cursor:null,不发 token(至少一键非 null 由调用方保证,v5 同式)。
    return Buffer.from(JSON.stringify({ v: 6, f1, ev }), "utf8")
      .toString("base64url");
  }
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, off }), "utf8")
    .toString("base64url");
}

/**
 * Decode a cursor token. Structural validation is total: any failure —
 * non-base64url input, non-JSON payload, wrong version, a non-positive-
 * integer offset/seq — returns null. v6 (per-agent 双轴 keyset f1/ev)
 * decodes with the same per-key null-or-positive-integer discipline as
 * v5(双 null 拒同式);v4 (DB keyset seq) decodes with the
 * same positive-integer discipline as off(:119 镜像);v3 (zero-open byte
 * anchor) and v2 (any line byte anchor, legacy 纵深防御) decode; v1 tokens
 * fail the version check (H3); off ≤ 0 is illegal by construction (Y2: byte
 * 0 is never a cursor).
 */
export function DecodeCursor_(token) {
  if (typeof token !== "string" || token.length === 0 || !BASE64URL_RE.test(token)) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  if (payload.v === 5) {
    const OkKey_ = (v) => v === null || (Number.isInteger(v) && v > 0); // 镜像 off/seq 正整数纪律
    if (!OkKey_(payload.main_seq) || !OkKey_(payload.agent_seq)) return null;
    if (payload.main_seq === null && payload.agent_seq === null) return null; // 双 null 拒(H3 同式)
    return { v: 5, main_seq: payload.main_seq, agent_seq: payload.agent_seq };
  }
  if (payload.v === 6) {
    const OkKey_ = (v) => v === null || (Number.isInteger(v) && v > 0); // 镜像 v5 双键纪律
    if (!OkKey_(payload.f1) || !OkKey_(payload.ev)) return null;
    if (payload.f1 === null && payload.ev === null) return null; // 双 null 拒(双轴皆尽不发射,发射方保证)
    return { v: 6, f1: payload.f1, ev: payload.ev };
  }
  if (payload.v === 4) {
    if (!Number.isInteger(payload.seq) || payload.seq <= 0) return null; // 镜像 :119 off 纪律
    return { v: 4, seq: payload.seq };
  }
  if (payload.v !== CURSOR_VERSION && payload.v !== 2) return null;
  if (!Number.isInteger(payload.off) || payload.off <= 0) return null; // Y2: off<=0 拒
  return { v: payload.v, off: payload.off };
}

/**
 * Process one history-request payload. Returns the history-reply message
 * object (a Promise — the folded read chain is async per Y1: the
 * CollectBackward_ assembly loop yields between chunks), or null for a
 * silent drop (gate failure / structurally invalid cursor) — mirroring the
 * ParseClientMessage whitelist precedent, a dropped request never disturbs
 * the client's live stream.
 */
export async function ProcessHistoryRequest_(ctx, session_id, payload = {}) {
  // Tolerate an explicit null second arg: the default parameter only covers
  // undefined, so null needs its own ?? escape — both then flow through the
  // gates like any empty payload.
  const { cursor, anchor_id, agent_id, agent_ev_floor } = payload ?? {};
  // Gates (§5.5): kill-switch → session exists → storage_gen absent = drop
  // (unstamped sessions are never served; the pi gate disappears naturally
  // — stamped ⇒ sessionDae backend). Defensive both ways.
  if (ctx.config?.bubble_history === false) return null;
  const session = ctx.session_store?.Get(session_id);
  if (!session) return null;
  if (session.storage_gen !== "structured") return null;
  // DbGate_ 三级链(kill-switch → db_ready → Open_)任一不过 → null → 本次
  // 走文件路径原样(读降级 = 今天行为,读不被迁移/降级阻塞);分支内读
  // 失败同一出口回落文件(t-c5 快照三级回落同式 —— gate miss 与 in-branch
  // 失败不是两条路径)。
  const db = DbGate_(ctx, session_id);
  // MR④ t-8(§4.4)per-agent 分支矩阵:agent_id 在场先于主链 bootstrap 门分流
  // —— per-agent 链是 DB 独占域(文件臂无 agent 过滤能力,回落 = 未过滤全量
  // 污染 agent pane,D5),故 DbGate_ null ⇒ partition-unavailable 终态(ND-6
  // 新 reason,cursor:null + reached_begin:false —— review-A 勘误:reason 终态
  // 与 begin 终态互斥 = 本文件 reason 纪律(reason ⟺ reached_begin:false,
  // anchor-not-found/log-missing 全系如此;真 begin 终态一律无 reason —— 客户
  // 端 FSM terminal(reason) 按 false 线形设计,服务端发射面对齐之),且不挂
  // MaybeSpawnLazyMigration_
  // spawn(迁移由主链/快照触发;gate miss 与分支内读失败同映此终态 —— 主链
  // 「三级回落」哲学在 agent 域的对偶 = 「零回落」)。
  if (agent_id !== undefined) {
    if (db === null) {
      return MakeHistoryReplyMessage(session_id, [], null, false, false, "partition-unavailable", agent_id);
    }
    try {
      return DbHistoryAnswer_(db, session_id, { cursor, anchor_id, agent_id, agent_ev_floor });
    } catch (err) {
      console.warn(`[history] agent branch ${session_id} failed: ${err?.message}`);
      return MakeHistoryReplyMessage(session_id, [], null, false, false, "partition-unavailable", agent_id);
    }
  }
  // 主链 DB 分支(§7.5/§7.6,MR③ t-c6):db_ready 会话读切 DB keyset 分页。
  if (db !== null) {
    try {
      return DbHistoryAnswer_(db, session_id, { cursor, anchor_id, agent_id, agent_ev_floor });
    } catch (err) {
      console.warn(`[history] DB branch ${session_id} failed: ${err?.message}`);
      // 落到文件路径(三级回落同一出口;文件也缺 → 下方 log-missing)。
    }
  }
  // MR③ t-c7(§6.1 懒迁移第三触发,裁决 6「② 读不动 ⇒ 触发归 ③」):
  // migration-pending 形态(存量 structured.log、无 db_ready 库)首读派同
  // per-session worker(共享 t-b10 单 in-flight 守卫 —— 写侧自愈已 spawn 则
  // 本入口只等待,永不双跑);本次读照走下方文件臂(降级 = 今天行为,读不
  // 被迁移阻塞),迁移提交后下次读 DB。degraded(db_ready=0)归 boot 对账
  // 领地,触发入口内部零 spawn。gen-0 会话由快照侧 MaybeMigrateGen0_ 转换后
  // 才入本门(storage_gen 门在上,序沿用 t-b11)。
  if (db === null) ctx.session_db?.MaybeSpawnLazyMigration_(session_id);
  const storage = ctx.structured_storage;
  // §5.5 防御分支 1:留存文件缺失/不可读 ⇒ 诚实 terminal(有戳会话文件应总在)
  if (!storage || !storage.HasLogFile_(session_id)) {
    return MakeHistoryReplyMessage(session_id, [], null, false, false, "log-missing");
  }
  if (cursor === undefined || cursor === null) {
    // Bootstrap: the anchor id is the client table's oldest event key — the
    // one place an id participates in positioning (it locates, never
    // sorts). The dual-key lookup (R1, t-3) lives inside
    // FindLineOffsetById_: the frame-level anchor (metadata.osc_id ?? id)
    // resolves to the frame's earliest event line, exactly the prepend
    // boundary.
    if (typeof anchor_id !== "string" || anchor_id.length === 0) return null;
    const anchor_off = storage.FindLineOffsetById_(session_id, anchor_id);
    if (anchor_off === null) {
      // §5.5 防御分支 2:锚不在此留存中(ENOSPC 后客户端拿直播事件作锚的残余路径)
      return MakeHistoryReplyMessage(session_id, [], null, false, false, "anchor-not-found");
    }
    return SlPageBefore_(ctx, session_id, anchor_off);
  }
  // Continuation: no content validation, no self-heal — the file is
  // append-only, so an issued offset is stable for its lifetime (§3.4).
  const decoded = DecodeCursor_(cursor);
  if (decoded === null) return null; // v1 token / 伪造 / off<=0 → 静默丢(H3)
  if (decoded.v === 4 || decoded.v === 5 || decoded.v === 6) return null; // v4/v5/v6(DB 世代)对文件读无意义 → 静默丢 → 客户端 re-bootstrap 自愈(§7.6 格 3;v6 随 t-7 解码分支同缝扩列 —— 缺此行则键域 token 穿透 decoded.off undefined)
  return SlPageBefore_(ctx, session_id, decoded.off);
}

// --- structured.log folded page service (bootstrap and continuation share it) ---

// §5.4 页边界两态:
//   1. 收集停止线触到 → 下探到零开放行 B;next_offset = B(扫描底零开放行
//      行首字节 —— H3c:非最老完整消息首片段行,零开放行与最老收录内容
//      之间可能夹 verbatim 行,锚消息头会重复下发);
//   2. 触文件头(hit_head)→ cursor:null + reached_begin:true;空页 = 头
//      同义(空 events + reached_begin)。
// 页内容 = FoldStructuredEvents(收集集) → F1/F2/verbatim 按锚行序数组
// (CollectBackward_ 内联);载荷五字段 shape 不变。
async function SlPageBefore_(ctx, session_id, anchor_off) {
  const page = await CollectBackward_(ctx.structured_storage, {
    session_id,
    from_byte: anchor_off,
    max_messages: HISTORY_PAGE_MAX_MESSAGES,
    advisory_bytes: HISTORY_PAGE_SCAN_ADVISORY_BYTES,
  });
  if (page.reached_begin) {
    // 文件头 = 会话真起点:本页覆盖锚之前的全部数据行(或空页头同义)。
    return MakeHistoryReplyMessage(session_id, page.cold_events, null, false, true);
  }
  // H3c: the reply cursor encodes THIS page's scan-bottom zero-open line's
  // start byte — the follow-up page reads strictly before it (by line
  // start), so a served page can never be re-read.
  const next_cursor = MakeCursorToken_({ off: page.next_offset });
  return MakeHistoryReplyMessage(session_id, page.cold_events, next_cursor, true, false);
}

/**
 * Answer one history request from an open session database — the node's own
 * read while it is at home, and the same read over the rows of its archive
 * when it is away (I12). One function, so both answer a request alike.
 * Returns the history-reply, or null where the request is dropped without an
 * answer (an invalid cursor, a bootstrap request without an anchor). Throws
 * when the read itself fails; the caller decides what that means there.
 */
export function DbHistoryAnswer_(db, session_id, payload = {}) {
  const { cursor, anchor_id, agent_id, agent_ev_floor } = payload ?? {};
  if (agent_id !== undefined) {
    if (cursor === undefined || cursor === null) {
      if (typeof anchor_id === "string" && anchor_id.length > 0) {
        const anchor_seq = db.FindSeqById_(session_id, anchor_id);
        if (anchor_seq === null) {
          // §6 行 11:锚解析失败 × per-agent → 回退双轴 bootstrap(可达性优先;
          // 主链 anchor-not-found 诚实终态语义不 port —— per-agent 链深历史
          // 靠最新页可达,不靠锚)。
          return DbPageAgentBefore_(db, session_id, agent_id, AGENT_PAGE_BOOTSTRAP, AGENT_PAGE_BOOTSTRAP);
        }
        // ND-16 锚定形:F1 轴恒 anchor_seq(F1 无同类带 —— 快照 F1 字节线截断
        // 的搁浅内容随 F1 轴锚下自然覆盖);ev 轴起点 = max(anchor_seq, floor)
        // —— 请求带 S 原值(客户端自 agent_ev_floors 中继,非 max 结果 ——
        // anchor_seq 唯有服务端解析后可知)且 S > anchor ⇒ 自 S 下行,覆盖
        // 搁浅带 [anchor, S);不带 / 非 integer ⇒ 同锚回落 = v2 行为。anchor >
        // S(重 arm 深锚)⇒ max = anchor 重 serve 表内已有行,客户端跨表去重
        // 幂等(§6 行 18)。
        const ev_start = Math.max(anchor_seq, Number.isInteger(agent_ev_floor) ? agent_ev_floor : anchor_seq);
        return DbPageAgentBefore_(db, session_id, agent_id, anchor_seq, ev_start);
      }
      // bootstrap 形(wire 无 cursor 即此分支,不经 token —— §4.2 三态内部
      // sentinel;空 agent 表 → 双轴 0 行 → 诚实空终态 = 空表门根治面)。
      return DbPageAgentBefore_(db, session_id, agent_id, AGENT_PAGE_BOOTSTRAP, AGENT_PAGE_BOOTSTRAP);
    }
    const decoded = DecodeCursor_(cursor);
    if (decoded === null || decoded.v !== 6) {
      // v4/v3/v2/v5(主链世代)/ 伪造 × per-agent → 视同无 cursor(bootstrap
      // 形,最保守;旧客户端不发 agent_id,此组合仅理论存在)。
      return DbPageAgentBefore_(db, session_id, agent_id, AGENT_PAGE_BOOTSTRAP, AGENT_PAGE_BOOTSTRAP);
    }
    // v6 续翻:双轴 keyset(键 null = 轴尽,只翻未尽轴;双 null → reached_begin
    // 已真不发射)。
    return DbPageAgentBefore_(db, session_id, agent_id, decoded.f1, decoded.ev);
  }
  if (cursor === undefined || cursor === null) {
    // Bootstrap:anchor → FindSeqById_ 三源反查(§7.5;messages.message_id
    // 组键非源 —— 两 id 空间分立)。miss ⇒ §5.5 防御分支 2 语义复用。
    if (typeof anchor_id !== "string" || anchor_id.length === 0) return null;
    const anchor_seq = db.FindSeqById_(session_id, anchor_id);
    if (anchor_seq === null) {
      return MakeHistoryReplyMessage(session_id, [], null, false, false, "anchor-not-found");
    }
    return DbPageBefore_(db, session_id, anchor_seq);
  }
  const decoded = DecodeCursor_(cursor);
  if (decoded === null) return null; // v1 token / 伪造 / 非正整数 / 双 null → 静默丢(H3 同式)
  if (decoded.v === 5) {
    // ND-3:主链页 main-only —— decoded.agent_seq 忽略(旧服务器 token
    // 非空 agent 键不构成错误;该类翻页归 per-agent 链)。
    return DbPageBefore_(db, session_id, decoded.main_seq);
  }
  if (decoded.v === 4) return DbPageBefore_(db, session_id, decoded.seq); // v4 shim:seq 即 main_cursor 无损续读(§5-18)
  // v3/v2(文件世代字节锚)对 DB keyset 无意义 → 诚实 terminal,客户端
  // re-bootstrap 零静默(§7.6 世代矩阵格 2;reason 值域不新增,契约③)。
  return MakeHistoryReplyMessage(session_id, [], null, false, false, "anchor-not-found");
}

// --- DB keyset page service (bootstrap and continuation share it) -----------

// §7.2/§4.2 PageBefore_ 的 history 装配面(bootstrap 与 continuation 共用,
// 镜像 SlPageBefore_ 的两态):reached_begin → 终态(cursor:null,头 = 会话真
// 起点);否则回包 cursor 编码本页主槽 floor 单键 + agent 键恒 null(v5 对形
// 保留,ND-3 —— H3c 同义:已服页不可再读)。载荷五字段(契约③);页内容量
// 由 limit = HISTORY_PAGE_MAX_MESSAGES 消息粒度决定(裁决①,无字节停止线);
// PageBefore_ 全同步 —— t-c5 DB 分支同式不 yield,async 由调用方外壳承担。
// §3.2.1 页路径消费面:单游标(v5 main_seq;bootstrap 锚与 v4 在途 token 同
// 一 main_cursor 入口,§5-18 无损)。
function DbPageBefore_(db, session_id, main_cursor) {
  const page = db.PageBefore_(session_id, main_cursor, HISTORY_PAGE_MAX_MESSAGES, Infinity);
  if (page.reached_begin) {
    return MakeHistoryReplyMessage(session_id, page.cold_events, null, false, true);
  }
  const next_cursor = MakeCursorToken_({ main_seq: page.main_floor, agent_seq: null });
  return MakeHistoryReplyMessage(session_id, page.cold_events, next_cursor, true, false);
}

// §4.4/§4.2 PageAgentBefore_ 的 history 装配面(per-agent bootstrap / v6 续翻
// / 锚定共用,镜像 DbPageBefore_ 两态):reached_begin → 终态(cursor:null);
// 否则回包 cursor = v6 双轴 floor(轴 floor null → 键 null = 轴尽标记;双轴
// 皆尽 → reached_begin 已真,不发 token)。reply 尾参 agent_id echo(§4.5 路由
// 键);默认参 a_page/a_page_ev(§4.7)经 PageAgentBefore_ 签名默认承接,调用
// 面不传。本包装不挂 MaybeSpawnLazyMigration_(迁移由主链/快照触发,§4.4)。
function DbPageAgentBefore_(db, session_id, agent_id, f1_cursor, ev_cursor) {
  const page = db.PageAgentBefore_(session_id, agent_id, f1_cursor, ev_cursor);
  if (page.reached_begin) {
    return MakeHistoryReplyMessage(session_id, page.cold_events, null, false, true, undefined, agent_id);
  }
  const next_cursor = MakeCursorToken_({ f1: page.f1_floor, ev: page.ev_floor });
  return MakeHistoryReplyMessage(session_id, page.cold_events, next_cursor, true, false, undefined, agent_id);
}
