// web/server/services/osc-structured-stream-parser.mjs
//
// Parses PTY byte stream for OSC 9997 sequences (emitted by sessionDae CLI's
// StructuredEventEmitter). Extracts \x1b]9997;<base64>\x07 sequences,
// base64-decodes + JSON-pases the payload, and reassembles sharded messages
// (id+seq+total) with a 2s inter-shard silence timeout + 30s bounded group
// lifetime (D10). Mirrors the OSC 9998/9999 parsing
// pattern in web/server/pty-parser-helpers.mjs.
//
// Error handling (spec §6): console.warn + discard on parse failure; does NOT
// interrupt subsequent parsing. Shard groups are discarded with console.warn
// after shard_timeout_ms of inter-shard silence ("timed out after" form) or
// after exceeding SHARD_GROUP_MAX_LIFETIME_MS total ("exceeded lifetime
// bound" form — the two discard classes are log-distinguishable).
//
// Spec: docs/superpowers/specs/2026-08-01-observation-stream-param-sharing-design.md
//   §4.2.1 (parser interface) + §4.1.2 (OSC 9997 wire format) + §6 (error handling)
//   + §7.2 (structural invariants)
// D10 (shard 活跃续期 + 有界寿命): docs/superpowers/specs/
//   2026-09-23-agent-roster-reconcile-design.md §4.D10

const DEFAULT_SHARD_TIMEOUT_MS = 2000;

// B5 (spec §3.2): cap on the cross-call partial-frame carry. Largest legit
// single frame ≈ base64(4KB JSON) ≈ 5.5KB; 8KB gives headroom. Corrupt
// streams (unterminated fake frame start) must not grow the carry
// unboundedly — warn + discard past this bound.
const MAX_CARRY_BYTES = 8192;

// D10 (spec 2026-09-23-agent-roster-reconcile §4.D10): bounded lifetime for a
// shard group. shard_timeout_ms semantics narrowed from "group age" to
// "inter-shard silence" — the silence timer is re-armed on every shard
// arrival, so a group whose shards keep arriving (36-agent PTY interleaving
// was the form that lost 19 groups in a day) never hits the initial 2s
// timeout. This bound caps the total wait from group creation; past it the
// group is discarded with a warn that is log-distinguishable from the
// initial-silence timeout form ("exceeded lifetime bound" vs
// "timed out after"). Constant-dead groups (first shard, then silence) are
// still discarded whole at shard_timeout_ms — initial semantics unchanged.
const SHARD_GROUP_MAX_LIFETIME_MS = 30_000;

// 2026-12-18 (issue #84) 迟到分片复活:事件循环停顿(同步大任务)时 Node 的
// timers 阶段先于 poll 阶段 —— 2s 超时定时器先 fire 并丢弃组,随后 poll
// 才读到剩余分片 → 剩余分片建的新组缺了旧组里那片,必然二次超时(实测
// id=fd9bcd90 先 "1/22 缺 1..21" 再 "21/22 缺 0",22 片实际全到却整条丢弃)。
// 修复:超时丢弃不立刻毁掉已收分片 —— 移入有界 tombstone 表(expired_groups_),
// 后续同 id 分片在组寿命(created_at + SHARD_GROUP_MAX_LIFETIME_MS)内到达时
// 复活原组继续重组。表大小/字节双上限,惰性过期(不挂新 timer —— 保持
// pending 定时器契约与 Dispose_ 语义不变)。
const MAX_EXPIRED_GROUPS = 16;
const MAX_EXPIRED_BYTES = 2 * 1024 * 1024;

// OSC 9997 framing: ESC ] 9997 ; <payload> (BEL | ST)
// Payload is captured as everything that's not BEL or ESC, so corrupted
// (non-base64) payloads are still extracted and routed through the
// base64/JSON decode error path with console.warn — never silently swallowed.
const OSC_9997_REGEX = /\x1b\]9997;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/** 完整帧起始标记(与 OSC_9997_REGEX 前缀逐字一致)。2026-11-23:PTY 读边界
 *  可能把标记本身切开 —— carry 逻辑必须能持有「标记的一段前缀」。 */
const OSC_MARKER = "\x1b]9997;";

// 2026-11-23 加固(review round-2 P2):total 必须是合理范围内的安全整数。
// 旧实现只查 typeof === "number",一个 total=1e9 的伪造分片就能让超时诊断
// 分配十亿级数组并 join 巨串 —— 单线程 server 直接冻结(PTY 同步写事故同族)。
const MAX_SHARD_TOTAL = 1024;

function IsShardEnvelope_(json) {
  if (!json || typeof json !== "object") return false;
  return (
    typeof json.id === "string" &&
    // issue #84 加固: seq 必须是 [0, total) 内的安全整数。旧实现只查
    // typeof === "number" —— 一个 seq=1e9 的分片会占用 parts 槽位、凑满
    // parts.size === total 后在 ReassembleGroup_ 里按 seq 排序拼接出乱序
    // 或越界内容(JSON.parse 才失败),还让合法组分永远等不到缺失位。
    Number.isSafeInteger(json.seq) &&
    json.seq >= 0 &&
    typeof json.total === "number" &&
    Number.isSafeInteger(json.total) &&
    json.total > 0 &&
    json.total <= MAX_SHARD_TOTAL &&
    json.seq < json.total &&
    typeof json.payload_part === "string"
  );
}

function IsStructuredEvent_(json) {
  if (!json || typeof json !== "object") return false;
  return typeof json.type === "string";
}

function Warn_(message) {
  console.warn(`[osc-structured-stream-parser] ${message}`);
}

class OscStructuredStreamParser {
  /**
   * @param {object}   [opts]
   * @param {number}  [opts.shard_timeout_ms=2000]  Inter-shard silence
   *   timeout (D10: re-armed on every shard arrival; group age is instead
   *   bounded by SHARD_GROUP_MAX_LIFETIME_MS)
   * @param {()=>number} [opts.now]                  Clock fn (default Date.now)
   * @param {(fn,ms)=>number} [opts.setTimeout_]    Scheduler (default setTimeout)
   * @param {(h)=>void} [opts.clearTimeout_]         Cancel (default clearTimeout)
   */
  constructor({
    shard_timeout_ms = DEFAULT_SHARD_TIMEOUT_MS,
    now = Date.now,
    setTimeout_ = setTimeout,
    clearTimeout_ = clearTimeout,
  } = {}) {
    this.shard_timeout_ms_ = shard_timeout_ms;
    this.now_ = now;
    this.setTimeout_ = setTimeout_;
    this.clearTimeout_ = clearTimeout_;
    // id → { parts: Map<seq, payload_part>, total, created_at, timer }
    this.pending_groups_ = new Map();
    // 2026-12-18 (issue #84): 超时丢弃的组分片不立刻毁掉 —— 移入有界
    // tombstone 表,迟到的分片(事件循环停顿导致 timers 先 fire)在组寿命内
    // 到达时复活原组继续重组。惰性过期:只在 AbsorbShard_ 访问时清理。
    // id → { parts: Map<seq, payload_part>, total, created_at }
    this.expired_groups_ = new Map();
    // 诊断计数器 (issue #84): 让 /api/health 的 structured_shards 或日志能
    // 区分「超时整组丢」与「复活成功」与「tombstone 溢出丢弃」。零状态机副作用。
    this.stats_ = {
      groups_completed: 0,
      shard_timeouts: 0,
      shards_received: 0,
      revived_groups: 0,
      expired_evicted: 0,
      expired_lifetime_dropped: 0,
    };
    // B5: unterminated frame tail carried into the next Parse call. Always
    // starts at a "\x1b]9997;" frame start, so it is ASCII-safe to prepend
    // (frames carry base64 payloads). Capped at MAX_CARRY_BYTES.
    this.partial_frame_carry_ = "";
    this.disposed_ = false;
  }

  /**
   * Parse a PTY chunk and return all fully-assembled StructuredEvents seen
   * in this chunk. Sharded events that complete during this call return
   * their reassembled event; incomplete shard groups are buffered and
   * completed on a later Parse call, or discarded after shard_timeout_ms of
   * inter-shard silence (D10; total group wait bounded by
   * SHARD_GROUP_MAX_LIFETIME_MS).
   *
   * A single-frame event whose OSC frame is split across a flush boundary
   * (unterminated "\x1b]9997;" tail at the end of the chunk) is carried
   * into the next Parse call and reassembled there; carries over
   * MAX_CARRY_BYTES are warned + discarded.
   *
   * @param {Buffer|string} chunk
   * @returns {object[]}  Array of StructuredEvent objects
   */
  Parse(chunk) {
    const out = [];
    const raw = this.partial_frame_carry_ +
      (Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    this.partial_frame_carry_ = "";

    OSC_9997_REGEX.lastIndex = 0;
    const matches = [...raw.matchAll(OSC_9997_REGEX)];
    for (const match of matches) {
      this.ProcessPayload_(match[1], out);
    }

    // B5: hold back a potential unterminated frame at the END of the chunk.
    // tail = bytes after the last complete match; if it contains a frame
    // start ("\x1b]9997;"), everything from that FIRST occurrence in the
    // tail is a partial frame — carry it. Bytes before it are plain text
    // (never carried). Over-cap carry → Warn_ + discard.
    const last = matches.length
      ? matches[matches.length - 1]
      : null;
    const tail = raw.slice(last ? last.index + last[0].length : 0);
    let carry_from = tail.indexOf(OSC_MARKER);
    if (carry_from < 0) {
      // 2026-11-23 事故:读边界可能落在 7 字节起始标记的中间(\x1b、
      // \x1b]、… \x1b]9997)。只认完整标记会让这段前缀被当普通文本丢弃,
      // 下一 chunk 从标记中间开始 → 该帧永久丢失(实测 287 次分片超时、
      // 小帧如 task_end 静默丢失且零告警)。规则:tail 末尾的 ESC 起若
      // 恰是标记的前缀,就从该 ESC 起 carry。
      const esc = tail.lastIndexOf("\x1b");
      if (esc >= 0) {
        const candidate = tail.slice(esc);
        if (candidate.length < OSC_MARKER.length && OSC_MARKER.startsWith(candidate)) {
          carry_from = esc;
        }
      }
    }
    if (carry_from >= 0) {
      const carry = tail.slice(carry_from);
      if (carry.length > MAX_CARRY_BYTES) {
        Warn_(
          `partial frame carry exceeded ${MAX_CARRY_BYTES} bytes; discarding`,
        );
      } else {
        this.partial_frame_carry_ = carry;
      }
    }

    return out;
  }

  /**
   * Tear down the parser: cancel every pending shard-group timer through
   * clearTimeout_, drop all pending groups and the partial-frame carry, and
   * set disposed_ so a late-firing ExpireGroup_ stays silent. Called by the
   * structured tap at session cleanup and after the snapshot-time one-shot
   * reparse (spec §4.2 Y1) — a disposed parser must not leave dangling
   * timers or emit timeout warns for groups it already dropped.
   */
  Dispose_() {
    this.disposed_ = true;
    for (const group of this.pending_groups_.values()) {
      this.clearTimeout_(group.timer);
    }
    this.pending_groups_.clear();
    this.expired_groups_.clear();
    this.partial_frame_carry_ = "";
  }

  /**
   * Expired-group tombstone over bounds (issue #84). Enforced on every move
   * into expired_groups_: count first (cheap), then oldest-by-created_at,
   * then bytes. Lazy: never arms a timer (the pending-timer contract and
   * Dispose_ semantics stay byte-identical).
   */
  EnforceExpiredBounds_() {
    // 先按寿命清理:pending 组有 2s 定时器兜底,tombstone 没有 —— 惰性清掉
    // 超过组寿命的条目,避免无复活希望的旧分片长期占内存。
    const now = this.now_();
    for (const [id, g] of this.expired_groups_) {
      if (now - g.created_at >= SHARD_GROUP_MAX_LIFETIME_MS) {
        this.expired_groups_.delete(id);
        this.stats_.expired_lifetime_dropped += 1;
      }
    }
    while (this.expired_groups_.size > MAX_EXPIRED_GROUPS) {
      this.EvictOldestExpired_();
      this.stats_.expired_evicted += 1;
    }
    let bytes = 0;
    for (const g of this.expired_groups_.values()) bytes += this.ExpiredGroupBytes_(g);
    while (bytes > MAX_EXPIRED_BYTES && this.expired_groups_.size > 0) {
      const g = this.EvictOldestExpired_();
      bytes -= this.ExpiredGroupBytes_(g);
      this.stats_.expired_evicted += 1;
    }
  }

  ExpiredGroupBytes_(group) {
    let bytes = 0;
    for (const part of group.parts.values()) bytes += part.length;
    return bytes;
  }

  EvictOldestExpired_() {
    let oldest_id = null;
    let oldest_at = Infinity;
    for (const [id, g] of this.expired_groups_) {
      if (g.created_at < oldest_at) {
        oldest_at = g.created_at;
        oldest_id = id;
      }
    }
    if (oldest_id !== null) {
      const g = this.expired_groups_.get(oldest_id);
      this.expired_groups_.delete(oldest_id);
      return g;
    }
    return null;
  }

  /** 拉取并删除一个已超时组(复活用);过期/超寿命的返回 null 并计数。 */
  TakeExpiredGroup_(id, now) {
    const g = this.expired_groups_.get(id);
    if (g === undefined) return null;
    if (now - g.created_at >= SHARD_GROUP_MAX_LIFETIME_MS) {
      this.expired_groups_.delete(id);
      this.stats_.expired_lifetime_dropped += 1;
      return null;
    }
    this.expired_groups_.delete(id);
    return g;
  }

  GetStats_() {
    return {
      ...this.stats_,
      pending_groups: this.pending_groups_.size,
      expired_groups: this.expired_groups_.size,
    };
  }

  ProcessPayload_(payload_b64, out) {
    let json;
    try {
      const decoded = Buffer.from(payload_b64, "base64").toString("utf8");
      json = JSON.parse(decoded);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      Warn_(`dropping unparseable payload: ${message}`);
      return;
    }

    if (IsShardEnvelope_(json)) {
      this.AbsorbShard_(json, out);
      return;
    }

    if (IsStructuredEvent_(json)) {
      out.push(json);
      return;
    }

    Warn_(
      `dropping payload with unknown shape: ${JSON.stringify(json).slice(0, 200)}`,
    );
  }

  AbsorbShard_(shard, out) {
    const { id, seq, total, payload_part } = shard;
    this.stats_.shards_received += 1;

    let group = this.pending_groups_.get(id);
    if (group === undefined) {
      // issue #84 迟到分片复活:2s 超时先于剩余分片到达(事件循环停顿 → Node
      // 先跑 timers 阶段把只收到 1 片的组丢掉,随后 poll 才读到其余分片)。
      // 超时组进 tombstone 后,同 id 分片在组寿命内到达即可复活原组继续重组。
      const now = this.now_();
      const revived = this.TakeExpiredGroup_(id, now);
      if (revived !== null) {
        if (revived.total !== total) {
          Warn_(
            `total mismatch for id=${id}: expected ${revived.total}, got ${total}; discarding group`,
          );
          return;
        }
        group = {
          parts: revived.parts,
          total: revived.total,
          // 寿命从原组创建时刻算起(硬界不变),复发后重新武装静默定时器。
          created_at: revived.created_at,
          revived: true,
          timer: this.setTimeout_(
            () => this.ExpireGroup_(id),
            this.shard_timeout_ms_,
          ),
        };
        this.pending_groups_.set(id, group);
        this.stats_.revived_groups += 1;
      } else {
        group = {
          parts: new Map(),
          total,
          // D10: group remembers its creation time (injected clock, no hidden
          // clock) so the renewal path can bound total group lifetime.
          created_at: now,
          timer: this.setTimeout_(
            () => this.ExpireGroup_(id),
            this.shard_timeout_ms_,
          ),
        };
        this.pending_groups_.set(id, group);
      }
    } else {
      // D10 renewal: shard_timeout_ms measures inter-shard silence, not group
      // age — clearTimeout_ + re-arm on every arrival keeps actively-filling
      // groups alive past the initial 2s. A group older than
      // SHARD_GROUP_MAX_LIFETIME_MS is discarded instead (warn text distinct
      // from the initial-silence "timed out after" form, so the two discard
      // classes stay log-distinguishable); the over-lifetime group and this
      // shard are dropped together — no new group is started for it.
      const now = this.now_();
      if (now - group.created_at >= SHARD_GROUP_MAX_LIFETIME_MS) {
        Warn_(
          `shard group id=${id} exceeded lifetime bound ${SHARD_GROUP_MAX_LIFETIME_MS}ms; discarding`,
        );
        this.DiscardGroup_(id);
        return;
      }
      this.clearTimeout_(group.timer);
      group.timer = this.setTimeout_(
        () => this.ExpireGroup_(id),
        this.shard_timeout_ms_,
      );
    }

    if (group.total !== total) {
      Warn_(
        `total mismatch for id=${id}: expected ${group.total}, got ${total}; discarding group`,
      );
      this.DiscardGroup_(id);
      return;
    }

    group.parts.set(seq, payload_part);

    if (group.parts.size === group.total) {
      this.ReassembleGroup_(id, out);
    }
  }

  ReassembleGroup_(id, out) {
    const group = this.pending_groups_.get(id);
    if (group === undefined) return;

    this.clearTimeout_(group.timer);

    const seqs = Array.from(group.parts.keys()).sort((a, b) => a - b);
    let concatenated = "";
    for (const seq of seqs) {
      concatenated += group.parts.get(seq);
    }

    let event;
    try {
      // payload_part is a raw UTF-8 string chunk of the original JSON
      // (CLI emitter's sliceUtf8OnCharBoundaries slices JSON.stringify(event),
      // not its base64). Concatenating parts across seq 0..total-1 yields
      // the original JSON string; JSON.parse it directly without an extra
      // base64 decode (the earlier base64 decode was a wire-format mismatch
      // that dropped every sharded event — see MR for root cause).
      event = JSON.parse(concatenated);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      Warn_(`dropping reassembled payload for id=${id}: ${message}`);
      this.pending_groups_.delete(id);
      return;
    }

    this.pending_groups_.delete(id);

    if (!IsStructuredEvent_(event)) {
      Warn_(
        `dropping reassembled event for id=${id}: missing type field`,
      );
      return;
    }

    if (group.revived === true) {
      // issue #84 可观测性:迟到分片复活成功 —— 证明了「事件循环停顿把
      // 一个连续分片组切成两段」的形态被完整救回(非丢帧)。
      Warn_(
        `shard group id=${id} reassembled after late-shard revival (${group.parts.size}/${group.total} parts)`,
      );
    }
    this.stats_.groups_completed += 1;

    // Record reassembly context per spec §4.5 metadata.osc_* fields. Existing
    // metadata (set by the CLI emitter) is preserved; we only add the osc_*
    // triple so downstream consumers can correlate to the wire-level sharding.
    event.metadata = {
      ...(event.metadata || {}),
      osc_id: id,
      osc_seq: seqs[seqs.length - 1],
      osc_total: group.total,
    };

    out.push(event);
  }

  ExpireGroup_(id) {
    if (this.disposed_) return;
    const group = this.pending_groups_.get(id);
    if (group === undefined) return;
    // 2026-11-23 事故可观测性:列出缺失分片序号 —— 这是事后区分
    // 「解析层丢帧(固定缺同一位)」与「CLI/PTY 字节丢失(随机缺)」的唯一线索。
    const missing = [];
    const missing_total = Math.min(group.total, MAX_SHARD_TOTAL);
    for (let i = 0; i < missing_total; i++) {
      if (!group.parts.has(i)) missing.push(i);
    }
    // issue #84 诊断: age = 组创建到超时的实际时长。事件循环被同步任务阻塞时
    // timer 会迟到触发 —— age 远大于 shard_timeout_ms 即「定时器被堵」的直接
    // 证据(配合 missing seq: 随机单缺 = PTY 字节分批到达)。
    const now = this.now_();
    Warn_(
      `shard group id=${id} timed out after ${this.shard_timeout_ms_}ms with ${group.parts.size}/${group.total} parts (missing seq: ${missing.join(",")}; age ${now - group.created_at}ms); discarding`,
    );
    this.stats_.shard_timeouts += 1;
    this.pending_groups_.delete(id);
    // issue #84: 已收分片进有界 tombstone(寿命内可被迟到分片复活),而不是
    // 直接销毁 —— 2s 定时器 fire 的时刻分片可能已在 PTY 缓冲区里等读。
    this.expired_groups_.set(id, {
      parts: group.parts,
      total: group.total,
      created_at: group.created_at,
    });
    this.EnforceExpiredBounds_();
  }

  DiscardGroup_(id) {
    this.expired_groups_.delete(id);
    const group = this.pending_groups_.get(id);
    if (group === undefined) return;
    this.clearTimeout_(group.timer);
    this.pending_groups_.delete(id);
  }
}

export {
  OscStructuredStreamParser,
  MAX_CARRY_BYTES,
  SHARD_GROUP_MAX_LIFETIME_MS,
  MAX_EXPIRED_GROUPS,
};
