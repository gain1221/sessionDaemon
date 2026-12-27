// web/server/services/token-ledger.mjs
//
// MR-3(spec §3.1,issue #5)token 段账状态机 —— 会话级五字段族的唯一
// 权威账本。PtyParser 同款类模式(方法首参 session_id),纯内存对象:
// 每会话 × 每字段 { baseline, last_v, committed, display } 四态,转移
// 逻辑照 spec §3.1 伪码逐字实现(D9 基线差分:candidate = committed +
// max(0, V − baseline) —— 任何路径至多有界少计、永不多计,少计由 DB
// 权威值(§3.5 max 合成)兜底抬回;display 单调钳位永不回落)。
//
// 条目生命周期不变量(C18/RED-1):条目仅由 FirstTouch/Observe 创建;
// SealAndOpenSegment/CloseSegment 对 absent sid = 纯 no-op 绝不创建
// (Ensure_ 类习语禁止 —— boot auto-respawn 先于 FirstTouch 到达时,空
// 条目会让 presence-guard 跳过、record 派生 floor 丢失)。CloseSegment
// 封存留表(C13,历史会话快照对账续查);Remove 整会话出表(C14)。
//
// §3.5 ReconcileTokenTotals_(快照 meta 权威发布)也放本模块(t-5)。
//
// Spec: docs/superpowers/specs/2026-09-20-mr3-token-authoritative-ledger-design.md §3.1/§3.5/§2 D9/D11/D12/§5 C1-C3/C13/C14/C18
// Plan: docs/superpowers/plans/2026-09-20-mr3-token-authoritative-ledger-plan.md (t-1/t-5)

/** §3.1 五字段族(= session record 键名,D12;context_tokens 明确排除:
 *  占用语义,/compact 后合法回落,不进段账)。 */
export const TOKEN_LEDGER_FIELDS = [
  "cost_usd",
  "cache_read",
  "cache_creation",
  "input_tokens",
  "output_tokens",
];

/** 单字段四态初值(段未开启:baseline/last_v = null)。 */
function NewFieldState_() {
  return { baseline: null, last_v: null, committed: 0, display: 0 };
}

export class TokenLedger {
  constructor() {
    // sid → { field → {baseline, last_v, committed, display} }
    this.sessions_ = new Map();
  }

  HasSession_(sid) {
    return this.sessions_.has(sid);
  }

  /** §3.1 FirstTouch:幂等 presence-guard(已在表 → return 不覆盖);
   *  committed := Number.isFinite(record[field]) ? record[field] : 0
   *  (§3.1 `?? 0` 的 finite 守卫形态 —— 旧 sessions.json 畸形值不毒化
   *  算术);display 同值;baseline/last_v := null(段未开启)。 */
  FirstTouch(sid, session_record) {
    if (this.sessions_.has(sid)) return;
    const entry = {};
    for (const field of TOKEN_LEDGER_FIELDS) {
      const raw = session_record?.[field];
      const floor = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
      entry[field] = { baseline: null, last_v: null, committed: floor, display: floor };
    }
    this.sessions_.set(sid, entry);
  }

  /** Observe 内部:absent sid 时创建条目(条目仅由 FirstTouch/Observe
   *  创建,§3.1 C18)。 */
  EntryOrInit_(sid) {
    let entry = this.sessions_.get(sid);
    if (entry === undefined) {
      entry = {};
      for (const field of TOKEN_LEDGER_FIELDS) entry[field] = NewFieldState_();
      this.sessions_.set(sid, entry);
    }
    return entry;
  }

  /** §3.1 Observe:9999 观察进入状态机,返回该字段合成后的 display
   *  (number)—— §3.3 拦截以返回值替换 patch 键(additive 契约)。 */
  Observe(sid, field, V) {
    const st = this.EntryOrInit_(sid)[field];
    if (st.baseline === null) {
      // 段开启(FirstTouch 或 seal 后首个 9999)。committed>0 时基线取
      // V₁ 而非 0(respawn 新账含旧基线,§1.4 Case 2;fresh 段直显全量)。
      st.baseline = st.committed > 0 ? V : 0;
      st.last_v = V;
      st.display = Math.max(st.display, st.committed > 0 ? st.committed : V);
      return st.display;
    }
    if (V < st.last_v) {
      // 段内回落(CLI /clear 等真重置,C3):先封存旧段,以新低点重开段。
      st.committed += Math.max(0, st.last_v - st.baseline);
      st.baseline = V;
      st.last_v = V;
    } else {
      st.last_v = V;
    }
    const candidate = st.committed + Math.max(0, V - st.baseline);
    st.display = Math.max(st.display, candidate); // 单调钳位:展示值永不回落
    return st.display;
  }

  /** 封存共享体:baseline !== null 时 committed += max(0, last_v −
   *  baseline),随后 baseline/last_v := null(下一个 9999 以 V₁ 定基线
   *  重开段)。SealAndOpenSegment / CloseSegment 同一封存语义(§3.1)。 */
  SealEntry_(entry) {
    for (const field of TOKEN_LEDGER_FIELDS) {
      const st = entry[field];
      if (st.baseline !== null) st.committed += Math.max(0, st.last_v - st.baseline);
      st.baseline = null;
      st.last_v = null;
    }
  }

  /** §3.1 SealAndOpenSegment:respawn 触发点调用(§3.2);幂等;会话
   *  不在表中 = 纯 no-op(绝不创建条目,C18)。 */
  SealAndOpenSegment(sid) {
    const entry = this.sessions_.get(sid);
    if (entry === undefined) return;
    this.SealEntry_(entry);
  }

  /** §3.1 CloseSegment:会话资源清理时调用;幂等;absent 纯 no-op;
   *  同 SealAndOpenSegment 封存,状态留表(C13)。 */
  CloseSegment(sid) {
    const entry = this.sessions_.get(sid);
    if (entry === undefined) return;
    this.SealEntry_(entry);
  }

  /** §3.1 Remove:整会话五字段状态出表(C14,会话删除)。 */
  Remove(sid) {
    this.sessions_.delete(sid);
  }

  /** §3.1 WriteTokenDisplay_:DB 对账专用直写通道(§3.5),绕过
   *  Observe —— 五字段 display := max(display, values[field] ?? 0),
   *  不动 baseline/last_v/committed(live 段继续按基线差分推进,不与
   *  DB 值打架)。返回五字段合成值对象(absent sid → 返回 values 的
   *  ?? 0 副本,不建条目 —— store 侧先 lazy FirstTouch 保证在场)。 */
  WriteTokenDisplay_(sid, values) {
    const entry = this.sessions_.get(sid);
    const synthesized = {};
    for (const field of TOKEN_LEDGER_FIELDS) {
      const incoming = values?.[field] ?? 0;
      if (entry === undefined) {
        synthesized[field] = incoming;
      } else {
        entry[field].display = Math.max(entry[field].display, incoming);
        synthesized[field] = entry[field].display;
      }
    }
    return synthesized;
  }

  /** 测试/审计只读探针(PtyParser GetState 先例):返回 per-field 状态
   *  深拷贝;absent sid → null。 */
  Inspect_(sid) {
    const entry = this.sessions_.get(sid);
    if (entry === undefined) return null;
    const copy = {};
    for (const field of TOKEN_LEDGER_FIELDS) {
      const st = entry[field];
      copy[field] = {
        baseline: st.baseline,
        last_v: st.last_v,
        committed: st.committed,
        display: st.display,
      };
    }
    return copy;
  }
}

// ── §3.5 ReconcileTokenTotals_(t-5)──────────────────────────────────

/** ND-6 经验初值,可调:input/output 差值超 10k 即审计。 */
export const DRIFT_AUDIT_THRESHOLD_TOKENS_ = 10_000;
/** ND-6 经验初值,可调:cache_read/cache_creation 差值超 50k 审计(缓存
 *  量级天然大于普通 token)。 */
export const DRIFT_AUDIT_THRESHOLD_CACHE_TOKENS_ = 50_000;

/** MR-3(spec §3.5)快照 meta 权威发布:三级门(kill-switch→DbState_
 *  ready→Open_,镜像 DbGate_ 语义但不 import session-snapshot.mjs——防
 *  import 环)→ ReadUsageTotals_ → 漂移审计(ND-6)→
 *  session_store.WriteTokenDisplay_ 直写(max 合成)。cost_usd 不参与
 *  DB 对账(D15)。全程 try/catch——对账失败永不破坏快照主路径。
 *  ctx.token_ledger / ctx.session_db 缺席(测试/降级)→ 纯跳过(C10)。 */
export function ReconcileTokenTotals_(ctx, session_id) {
  const ledger = ctx?.token_ledger;
  const sdb = ctx?.session_db;
  if (!ledger || !sdb) return;
  try {
    if (sdb.DbState_(session_id) !== "ready") return;
    sdb.Open_(session_id);
    const totals = sdb.ReadUsageTotals_(session_id);
    if (totals === null) return;
    const store = ctx.session_store;
    const record = store.Get(session_id);
    if (!record) return;
    if (!ledger.HasSession_(session_id)) ledger.FirstTouch(session_id, record);
    const state = ledger.Inspect_(session_id);
    for (const [field, threshold] of [
      ["input_tokens", DRIFT_AUDIT_THRESHOLD_TOKENS_],
      ["output_tokens", DRIFT_AUDIT_THRESHOLD_TOKENS_],
      ["cache_read", DRIFT_AUDIT_THRESHOLD_CACHE_TOKENS_],
      ["cache_creation", DRIFT_AUDIT_THRESHOLD_CACHE_TOKENS_],
    ]) {
      const ledger_display = state?.[field]?.display ?? 0;
      const db_value = totals[field] ?? 0;
      const diff = db_value - ledger_display;
      if (Math.abs(diff) > threshold) {
        console.log(`[token-ledger] usage-drift ${session_id} field=${field} ledger_display=${ledger_display} db_sum=${db_value} direction=${diff > 0 ? "db-ahead" : "ledger-ahead"}`);
      }
    }
    store.WriteTokenDisplay_(session_id, totals);
  } catch (err) {
    console.warn(`[token-ledger] ReconcileTokenTotals_ ${session_id} failed: ${err?.message}`);
  }
}
