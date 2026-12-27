// web/server/services/session-state-scanner.mjs
//
// Independent true-state reader for the web LED bridge. Reads per-session
// state files written by the CLI (sessionDae/src/screens/sessionStateFile.ts)
// at ~/.claude/session-state/<web-session-uuid>.json and cross-checks them
// against OSC 9998 sticky state (pty-parser).
//
// Why this exists: OSC 9998 is the only status signal the server used to
// have. If CLI loses/delays/mis-sends a frame, the server's sticky state
// goes wrong forever. The state file is the CLI's own ground truth (same
// source as OSC 9998 — AppStateStore.tasks — but persisted to disk so the
// server can read it independently). When fresh + cli_pid matches, the
// state file wins over OSC 9998.
//
// Conflict resolution:
//   state file fresh + cli_pid === session.pid  →  state file wins
//   state file stale (>15s)                      →  OSC 9998 wins (back-compat)
//   state file missing                           →  OSC 9998 wins
//   cli_pid mismatch                             →  ForceClear + OSC wins
//   PTY dead                                     →  ForceClear (caller's job)
//
// Read triggers:
//   - 2s polling (ScanOnce_) for all alive PTY sessions
//   - NotifyOsc_(sid) on OSC 9998 receipt (50ms debounce → immediate re-read)
//
// On true-state change: Update session_store + Broadcast status message so
// all connected clients converge. Broadcast is gated on a twelve-key tuple
// (status/bg/agents from true state + it/ot/cr/cc + context_tokens/context_limit
// + run_version/run_owner from the store snapshot + pending_schedules from the
// true state);
// the first scan of a session seeds the cache silently — reconnecting
// clients are covered by connection.mjs snapshot push plus the
// ResetBroadcastCache_ force flag (spec 2026-09-22 §4.4).

import { readFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Broadcast, WithRunProjection } from '../utils/broadcast.mjs';
import { MakeStatusMessage } from '../protocol.mjs';
import { OnRunStateAdvanced_ } from './run-control.mjs';

const STATE_DIR = '.claude/session-state';
const STALE_MS = 15_000;        // 3 missed heartbeats (CLI writes every 5s)
const SCAN_INTERVAL_MS = 2_000;
const NOTIFY_DEBOUNCE_MS = 50;  // collapse OSC burst into one re-read

export function CreateSessionStateScanner(ctx) {
  /** @type {Set<string>} session_ids pending re-read after NotifyOsc_ */
  const pending_reads_ = new Set();
  /** @type {Set<string>} session_ids whose store.context_tokens has ever held
   *  a non-zero value — the discriminator that tells "OSC has spoken context"
   *  (real run state) apart from "fresh-session default 0" (never written).
   *  Once non-zero has been observed, a subsequent 0 is the /clear edge
   *  (OSC explicitly cleared) — the stale file value must NOT re-seed. */
  const has_seen_nonzero_ = new Set();
  /** @type {Set<string>} sessions whose shells cache got a file this scan */
  const shells_fed_ = new Set();
  /** @type {ReturnType<typeof setTimeout> | null} */
  let scan_timer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let notify_timer = null;
  /** @type {Map<string, {status: string, bg: number, agents: number, it: number, ot: number, cr: number, cc: number, context_tokens: number, context_limit: number}>} */
  const last_broadcast_ = new Map();
  let force_rebroadcast_ = false;

  function SameTuple_(a, b) {
    return a.run_version === b.run_version && a.run_owner === b.run_owner &&
      a.status === b.status && a.bg === b.bg && a.agents === b.agents &&
      a.it === b.it && a.ot === b.ot && a.cr === b.cr && a.cc === b.cc &&
      a.context_tokens === b.context_tokens && a.context_limit === b.context_limit &&
      // 第 12 键(2026-10-24 §5.3.1):必须走内容比对 —— 每扫 JSON.parse 出新
      // 数组引用,字面 === 对同一内容恒 false → schedules 非空时每 2s 重复广播。
      SameSchedules_(a.pending_schedules, b.pending_schedules);
  }

  /** Pending-schedules comparison key (2026-10-24 spec §5.3.1): full JSON —
   *  the CLI projects by next_run_at ascending, so order is stable. Each scan
   *  re-parses the file into fresh refs, hence content compare, never `===`.
   *  `?? []` normalizes legacy store records (no key → undefined) to the empty
   *  list so they don't false-positive against a legacy file's omitted key. */
  function SameSchedules_(a, b) {
    return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  }

  function GetHome_() {
    return ctx.config?.effective_home || process.env.HOME || homedir();
  }

  function GetStatePath_(sid) {
    return join(GetHome_(), STATE_DIR, `${sid}.json`);
  }

  /**
   * Read + validate the state file. Returns null on any error / missing /
   * malformed file. Never throws — state file is best-effort.
   */
  function ReadStateFile_(sid) {
    const path = GetStatePath_(sid);
    try {
      if (!existsSync(path)) return null;
      const raw = readFileSync(path, 'utf-8');
      const data = JSON.parse(raw);
      // Validate required fields — reject malformed/truncated files.
      if (
        typeof data.session_id !== 'string' ||
        typeof data.cli_pid !== 'number' ||
        typeof data.status !== 'string' ||
        typeof data.bg !== 'number' ||
        typeof data.agents !== 'number' ||
        typeof data.updated_at !== 'number'
      ) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  }

  /**
   * Pending-schedules projection (2026-10-24 spec §5.3.1): absent or
   * non-array (old CLI wrote no `schedules` key) → []. Never throws.
   */
  function NormalizeSchedules_(v) {
    return Array.isArray(v) ? v : [];
  }

  function GetSessionPid_(sid) {
    const session = ctx.session_store.Get(sid);
    return session?.pid ?? null;
  }

  // Whether the state file is this session's CURRENT CLI's. Normally its cli_pid is the row's pid (the PTY's child).
  // A WSL work-item session (M8) runs its CLI inside WSL: cli_pid is a Linux pid, the row's pid is wsl.exe's — they
  // never match. There, the first file written AFTER the residue the PREVIOUS CLI left binds the Linux pid; later
  // files must carry it. The residue's own updated_at is the anchor — the CLI side's OWN clock, the one clock both
  // the old and the new CLI write (review 810, round 3 #12: the anchor used to be the HOST's spawn time, and a
  // WSL2 host back from sleep leaves the guest clock behind it — every file the new CLI wrote then failed the
  // `updated_at >= spawned_at` test FOREVER, the pid never bound, and the session spent its whole life reading
  // only OSC 9998 with its file-side truth force-cleared every scan). A respawn (new row pid) re-reads the residue
  // and re-binds.
  const wsl_pid_ = new Map(); // sid → { row_pid, linux_pid, residue_at }
  function PidMatches_(sid, file_state) {
    const session = ctx.session_store.Get(sid);
    const row_pid = session?.pid ?? null;
    if (session?.isolation?.exec?.kind !== "wsl") return row_pid === null || file_state.cli_pid === row_pid;
    let b = wsl_pid_.get(sid);
    if (b == null || b.row_pid !== row_pid) {
      // The newest write the PREVIOUS CLI left in the file, read once at the (re)bind: same clock as every
      // future file, so the comparison is a pure guest-side "strictly newer than the residue".
      const residue = ReadStateFile_(sid);
      b = { row_pid, linux_pid: null, residue_at: typeof residue?.updated_at === "number" ? residue.updated_at : null };
      wsl_pid_.set(sid, b);
    }
    if (b.linux_pid != null) return file_state.cli_pid === b.linux_pid;
    if (!(Number(file_state.updated_at) > (b.residue_at ?? -Infinity))) return false;
    b.linux_pid = file_state.cli_pid;
    return true;
  }

  /**
   * Resolve the true state for a session by cross-checking the state file
   * against OSC 9998 sticky state. Returns { status, bg, agents, source }.
   *   source = 'file' (state file won) | 'osc' (OSC sticky won)
   */
  function ResolveTrueState_(sid) {
    const osc_state = ctx.pty_parser.GetState(sid);
    const osc_fallback = {
      status: osc_state?.last_status ?? 'idle',
      bg: osc_state?.last_bg ?? 0,
      agents: osc_state?.last_agents ?? 0,
      // OSC has no schedules signal — the honest fallback is empty, never the
      // stale file's list (spec §5.3.1).
      schedules: [],
      source: 'osc',
    };

    const file_state = ReadStateFile_(sid);
    if (!file_state) return osc_fallback;

    // cli_pid mismatch → cross-restart residue. ForceClear so the stale file
    // doesn't keep winning, then fall back to OSC.
    if (!PidMatches_(sid, file_state)) {
      ForceClear_(sid);
      return osc_fallback;
    }

    // bubble-shells §5.1: the pid-matched file feeds the shells cache even
    // when stale — the cache computes its own (longer) staleness bound and
    // shows "unknown" rather than dropping the list.
    if (ctx.shell_state) {
      try { ctx.shell_state.Apply_(sid, file_state, Date.now()); } catch { /* best effort */ }
      shells_fed_.add(sid);
    }

    // Stale → CLI unresponsive (frozen / dead but PTY alive). Fall back to
    // OSC; don't false-positive to running.
    const age = Date.now() - file_state.updated_at;
    if (age > STALE_MS) return osc_fallback;

    // Run identity (2026-10-14 interrupt §6.1): a new-protocol file joins
    // the registry's run_rev arbitration (it can only match the nonce a live
    // OSC frame bound). Once a process is bound, status comes from the
    // registry's accepted tuple — "fresh file wins over OSC" no longer
    // applies, so a fresh file rev7 cannot roll back an OSC rev8.
    const registry = ctx.run_registry;
    let status = file_state.status;
    if (registry) {
      if (registry.ObserveCli(sid, file_state, 'file').changed) OnRunStateAdvanced_(ctx, sid);
      const run_status = registry.CliStatus(sid);
      if (registry.HasBoundProcess(sid) && run_status !== null) {
        status = run_status;
        // Optimistic running for a semantic submit the CLI has not claimed
        // yet: an older idle must not end it (spec §6.1 pending overlay).
        if (status === 'idle' && registry.HasPending(sid)) status = 'running';
      }
    }

    // Fresh + cli_pid match → state file is ground truth.
    return {
      status,
      bg: file_state.bg,
      agents: file_state.agents,
      schedules: NormalizeSchedules_(file_state.schedules),
      context_tokens: file_state.context_tokens ?? null,
      context_limit: file_state.context_limit ?? null,
      source: 'file',
    };
  }

  /**
   * Compute true state, diff against session_store + last-broadcast cache.
   * Two independent gates (spec §4.4 three-gate state machine):
   *   Update 门 — store-vs-true (status/bg/agents + pending_schedules)
   *   Broadcast 门 — twelve-key tuple vs last_broadcast_ (+ force flag)
   * Idempotent — safe to call repeatedly with no change.
   */
  function ApplyTrueState_(sid) {
    let session = ctx.session_store.Get(sid);
    if (!session) return;

    shells_fed_.delete(sid);
    const true_state = ResolveTrueState_(sid);
    // bubble-shells §5.1: no usable file this scan → only the staleness
    // clock advances (a frozen CLI degrades to "unknown", never "running").
    if (ctx.shell_state && !shells_fed_.has(sid)) {
      try { ctx.shell_state.Tick_(sid, Date.now()); } catch { /* best effort */ }
    }
    const cur_bg = session.bg ?? 0;
    const cur_agents = session.agents ?? 0;

    // Update 门(N2,独立保留):store-vs-true 比 status/bg/agents + schedules ——
    // 首扫分差照旧 reconcile,与广播缓存无关;token-only 分差不 Update(不回写,
    // 避开 SetTokenLedger 段账合成路径的双计交互)。
    // 2026-10-24 §5.3.1:扩 schedules 臂。主场景正是 schedules-only 变化(idle
    // 会话建 cron,status/bg/agents 全不动)—— 门不扩臂则 pending_schedules
    // 永不落库,徽标不出现且重连权威链断(Round 1 review R1)。通用 merge 落
    // session_store + sessions.json,无需 schema bump。
    // 注意:门 fire 后局部 `session` 不重读,下游广播/extras 必须取
    // true_state.schedules(取 session.pending_schedules 是 stale 读)。
    if (
      session.status !== true_state.status ||
      cur_bg !== true_state.bg ||
      cur_agents !== true_state.agents ||
      !SameSchedules_(session.pending_schedules, true_state.schedules)
    ) {
      ctx.session_store.Update(sid, {
        status: true_state.status,
        bg: true_state.bg,
        agents: true_state.agents,
        pending_schedules: true_state.schedules,
      });
    }

    // ⑤ context seed-only(spec §5.2):OSC 9999 / live 是运行真相,文件只是种子。
    // store 里 context_tokens 非空非零时 file 值绝不覆盖(OSC 路径写入 store 的值
    // 是运行真相);仅 store null/0 且 file 值非 null 时才 seed 写入。
    // file 值 null → 不 seed(恢复视图透传 null,显示"未知"而非误导性 0%)。
    // seed 后 re-read session:广播元组 + MakeStatusMessage 须带 seeded 值,
    // 不是 seed 前的 null/0 旧快照(否则首扫带 stale 值、次扫才带真值 = 两拍延迟)。
    //
    // /clear 判别器(t-5 review YELLOW 唯一 finding):session_store.Create 把
    // context_tokens 默认写成 0(session-store.mjs:202),所以 `=== 0` 这条臂
    // 同时匹配两种语义截然不同的状态——
    //   (a) 新会话从未被 OSC 写过(默认 0,应当 seed 自 file);
    //   (b) /clear 后 OSC 显式清零(运行真相=0,绝不 re-seed)。
    // has_seen_nonzero_ 跟踪"store 曾持有非零 context_tokens"——一旦观察到非零,
    // 即 OSC 已对 context 发声,后续的 0 视为 /clear 边缘而非缺位,跳过 seed。
    // scanner-local(不动 pty-lifecycle / session-store),ForceClear_ 同步清掉
    // 以免 respawn(不同 cli_pid)继承旧标记。
    if (typeof session.context_tokens === 'number' && session.context_tokens > 0) {
      has_seen_nonzero_.add(sid);
    }
    if (true_state.source === 'file') {
      const file_ctx = true_state.context_tokens;
      const file_limit = true_state.context_limit;
      const store_unseeded =
        session.context_tokens == null ||
        (session.context_tokens === 0 && !has_seen_nonzero_.has(sid));
      if (store_unseeded && file_ctx != null) {
        ctx.session_store.Update(sid, {
          context_tokens: file_ctx,
          context_limit: file_limit,
        });
        session = ctx.session_store.Get(sid);
      }
    }

    // 广播十二键门(§5.2):status/bg/agents(true state)+ it/ot/cr/cc
    // (session_store.Get() 内存累计快照,OSC 9999 粘滞——与 pty-lifecycle
    // status_extras 同形状,对称 port)+ context_tokens/context_limit
    // (OSC 9999 写入 store 的运行真相 / file seed 的初值;context-only
    // 变化也触发广播)+ pending_schedules(true_state,§5.3.1 第 4 点)。
    const run = WithRunProjection(ctx, sid, {});
    const tuple = {
      run_version: run.run_version ?? null,
      run_owner: run.run_owner ?? null,
      status: true_state.status,
      bg: true_state.bg,
      agents: true_state.agents,
      it: session.input_tokens ?? 0,
      ot: session.output_tokens ?? 0,
      cr: session.cache_read ?? 0,
      cc: session.cache_creation ?? 0,
      context_tokens: session.context_tokens ?? 0,
      context_limit: session.context_limit ?? 0,
      // 第 12 键:取 true_state(本帧文件真值),不是 Update 门 fire 前的局部
      // `session` 快照 —— 后者是 stale 读,变更帧会带旧列表。
      pending_schedules: true_state.schedules,
    };
    const last = last_broadcast_.get(sid);
    const broadcast_now = force_rebroadcast_ ||
      (last !== undefined && !SameTuple_(last, tuple));
    if (last === undefined || broadcast_now) last_broadcast_.set(sid, tuple);
    if (broadcast_now) {
      Broadcast(ctx, MakeStatusMessage(sid, true_state.status, {
        ...run,
        bg: true_state.bg,
        agents: true_state.agents,
        context_tokens: session.context_tokens,
        context_limit: session.context_limit,
        cost_usd: session.cost_usd,
        input_tokens: session.input_tokens,      // ④ 新增四字段
        output_tokens: session.output_tokens,
        cache_read: session.cache_read,
        cache_creation: session.cache_creation,
        // 数据源同元组第 12 键:true_state(本帧真值)而非 stale 的 session 快照。
        pending_schedules: true_state.schedules ?? [],
      }));
    }
  }

  function ScanOnce_() {
    const force = force_rebroadcast_; // ④-a one-shot 捕获
    const sessions = ctx.session_store.List();
    for (const s of sessions) {
      if (!ctx.pty_manager.IsAlive(s.id)) continue;
      ApplyTrueState_(s.id);
    }
    // Drain pending NotifyOsc_ reads (they're a hint to re-read now, not a
    // separate path — ApplyTrueState_ is idempotent).
    if (pending_reads_.size > 0) {
      for (const sid of pending_reads_) {
        if (ctx.pty_manager.IsAlive(sid)) ApplyTrueState_(sid);
      }
      pending_reads_.clear();
    }
    // Guarded on the captured value, not the live flag: a ResetBroadcastCache_
    // arriving mid-scan (new connection) sets the flag and must survive for
    // the NEXT scan rather than being eaten by this one.
    if (force) force_rebroadcast_ = false; // 标志仅本次扫描生效

    // Pre-REPL gate watchdog (2026-10-05 spec §6.3 / §5): rides this same 2s
    // loop — one scan cadence, no extra timer. try/catch per spec: a watchdog
    // throw must never break the state scan. Absent watchdog (unit ctx mocks)
    // no-ops via the conditional.
    if (ctx.session_watchdog) {
      try { ctx.session_watchdog.ScanOnce_(); } catch { /* silent — spec §6.3 */ }
    }

    // End-to-end submit verification (spec 2026-12-11-input-delivery-guarantee
    // §4.7): same 2s cadence, same isolation discipline — a throw here must
    // never break the state scan either. Absent service (unit ctx mocks) no-ops.
    if (ctx.submit_verification) {
      try { ctx.submit_verification.ScanOnce_(); } catch { /* silent — same rule */ }
    }
  }

  /** ④-a:重连缓存重置 —— 不是单纯清空(清空与 never-seed 同为缺位,Y4
   *  静默 seed 会吞掉重播,N1/R2 修正):清空元组 + 置 one-shot force 标志;
   *  下一次 ScanOnce_ 对每个 alive 会话无条件广播一次并 seed,标志即清。 */
  function ResetBroadcastCache_() {
    last_broadcast_.clear();
    force_rebroadcast_ = true;
  }

  function Start() {
    if (scan_timer) return;
    scan_timer = setInterval(ScanOnce_, SCAN_INTERVAL_MS);
    scan_timer.unref();
  }

  function Stop() {
    if (scan_timer) {
      clearInterval(scan_timer);
      scan_timer = null;
    }
    if (notify_timer) {
      clearTimeout(notify_timer);
      notify_timer = null;
    }
    pending_reads_.clear();
  }

  /**
   * OSC 9998 receipt hook. Triggers a re-read of the state file for this
   * session within 50ms (debounced) so the server converges to true state
   * without waiting for the 2s polling cycle.
   */
  function NotifyOsc_(sid) {
    pending_reads_.add(sid);
    if (notify_timer) return;
    notify_timer = setTimeout(() => {
      notify_timer = null;
      ScanOnce_();
    }, NOTIFY_DEBOUNCE_MS);
    notify_timer.unref();
  }

  /**
   * Drop cache + unlink state file. Called on PTY exit so a stale file
   * doesn't keep winning for a dead session.
   */
  function ForceClear_(sid) {
    pending_reads_.delete(sid);
    has_seen_nonzero_.delete(sid);  // PTY exit — respawn (different cli_pid) starts clean
    wsl_pid_.delete(sid); // review 811 #12: the WSL binding is this PTY's — a respawn (new row pid) re-binds in PidMatches_; without this the entry lives forever (one per WSL session ever seen)
    const path = GetStatePath_(sid);
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch {
      // Swallow — best-effort cleanup.
    }
  }

  /** Read-only accessor for the current true state (for tests / debugging). */
  function GetTrueState_(sid) {
    return ResolveTrueState_(sid);
  }

  return { Start, Stop, ScanOnce_, GetTrueState_, NotifyOsc_, ForceClear_, ResetBroadcastCache_ };
}
