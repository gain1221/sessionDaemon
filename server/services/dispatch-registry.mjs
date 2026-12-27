// web/server/services/dispatch-registry.mjs
//
// 会话派发编排核心(spec 2026-11-07-session-dispatch-orchestration §4.2/§4.3)。
//
// 职责:
//   - SpawnChild:复用共享 SpawnSession 管线造子会话(普通会话,唯一差别是
//     session 行带 parent_session_id + dispatch_meta,且 spawn env 剥
//     SESSIONDAE_DISPATCH_TOKEN——子会话天然无派发能力,F7 递归终止)
//   - 延迟首条 prompt 注入:PTY spawn 后 CLI 需要数秒完成 REPL 初始化,
//     立即写 stdin 会丢。3s 初延迟 → GetLastStructuredEventAt_ 探测 ready
//     → 500ms 重试 → 30s 上限 → prompt_failed 事件
//   - Steer:向子会话写一条与用户输入完全同通道的整行提交(语义提交优先,
//     回退 SubmitText_ 拆写)——子会话视角 = 普通用户输入
//   - EmitEvent:子会话阈值事件双路出口——OSC 9997 dispatch-event 帧写
//     parent PTY stdin(CLI stdin 解析路径已有通用 OSC response 解析,
//     9996 semantic-respond 同族) + Broadcast(MakeDispatchEventMessage)
//     给浏览器左栏状态点。fire-and-forget:parent PTY 死了只 Broadcast,
//     永不抛(铁律:发射侧不连累主路径)
//   - VerifyToken:loopback API 的 session 级鉴权(session 行 dispatch_token)
//
// 铁律对齐:
//   - 树结构不依赖事件:parent_session_id 落盘(§4.1),事件只是状态点增量
//   - prompt 注入失败不半死:子会话停在可人工接管的空 REPL(§5 F3)
//   - steer 消息与人工输入并存无锁:先到先入队(§5 F4 同族竞态由 CLI 队列消化)

import { Broadcast } from "../utils/broadcast.mjs";
import { MakeDispatchEventMessage, MakeSessionEndedMessage } from "../protocol.mjs";
import { SubmitText_, SubmitToSession_ } from "./pty-submit.mjs";
import { GetLastStructuredEventAt_, GetDialogState_ } from "./structured-tap.mjs";
import { SpawnSession } from "./session-spawn.mjs";
import { CleanupSessionResources_ } from "./pty-lifecycle.mjs";
import { TryLoopMark_ } from "./loop-stall.mjs";
import { IsLiveSessionStatus_ } from "./session-status.mjs";
import { ReplyToDialog } from "./dialog-reply.mjs";
import { StartsWithCliCommandPrefix } from "./cli-command-prefix.mjs";

export const DISPATCH_OSC_CODE = 9997;
export const DISPATCH_FRAME_PREFIX = "dispatch-event:";
export const MAX_CHILDREN_PER_PARENT = 12;
export const DISPATCH_PROMPT_DELAY_MS = 3000;
export const DISPATCH_PROMPT_READY_TIMEOUT_MS = 30_000;
export const DISPATCH_PROMPT_POLL_MS = 500;
export const AUQ_REPLY_DEADLINE_MS = 120_000;
// 子会话完成回调(2026-11-08 spec §3.3):idle 边沿后 2s 仍空闲才发
// child_idle —— 合并回合边界抖动(idle→running→idle);running/exit 取消。
export const DISPATCH_CHILD_IDLE_DEBOUNCE_MS = 2_000;
// 事件防风暴:同 child 同 kind 的合并窗口(墙钟,不用 status 计时——
// Bug 修复原则 #6)
export const DISPATCH_EVENT_DEDUPE_MS = 2_000;
// 完成信号对账(2026-11-12 事故):child_idle 是边沿触发的一次性信号,status
// 又有两个独立写方(OSC 9998 / session-state 文件扫描器)—— 边沿被其他写方
// 抢先落 idle 吃掉、或事件帧丢失时,父会话会永久停在"等子会话完成"。2s 对账
// sweep 用权威行字段(status + last_running_at + last_idle_at)自愈补发。
// 项目铁律:不允许「错过一条事件永久卡死」。
export const DISPATCH_RECONCILE_INTERVAL_MS = 2_000;

export function MakeDispatchOscFrame(event) {
  return `\x1b]${DISPATCH_OSC_CODE};${DISPATCH_FRAME_PREFIX}${JSON.stringify(event)}\x07`;
}

// 注入文本的「命令前缀」守卫(2026-12-20 丢失 steer 事故):dispatch 的
// task_prompt / steer 走的是与用户输入同一通道,CLI 的输入模式判定
// (PromptInput getModeFromInput / handlePromptSubmit 的 trim().startsWith('/'))
// 会把以 `!` 开头的文本当 bash 命令、以 `/` 开头的当 slash 命令执行 ——
// 整条消息进不了模型。当天一条以 `!843` 开头的 steer 就这样丢了(子会话的
// thinking 原话:"the earlier bash-input message was a mistaken paste")。
//
// 修法:首字符(或 trimStart 后首字符)是 `!` 或 `/` 时,在最前面垫一个零宽
// 空格 U+200B。JS 的 trim() 不删它,startsWith 也不命中;模型看到的就是多一个
// 不可见字符,正文原样。
export const INJECT_GUARD_PREFIX = "\u200B";
export function GuardInjectedText_(text) {
  if (typeof text !== "string" || text.length === 0) return text;
  const head = text.trimStart()[0];
  if (head === "!" || head === "/") return INJECT_GUARD_PREFIX + text;
  return text;
}

// 派发父方泛化(personal-assistant M2 设计 §5.2,总设计 §6.4):子会话的父方可以是一个会话
// (parent_session_id),也可以是个人助手的工作项(dispatch_meta.owner = {kind:"standby", agent,
// work_item_id},parent_session_id 为空)。归属只从会话行读(落盘真相源,断线/重启后同样成立)。
// Text the assistant puts into its own sessions (the first message, a follow-up) is written to a PTY as keystrokes:
// an escape sequence (Shift+Tab = ESC[Z cycles the permission mode) or a CR (submits, so the next line could start
// with "!" — a shell command run without a prompt) must never reach it. Everything control-ish goes (review fix);
// a multi-line text keeps its newlines and tabs, a one-line follow-up becomes one line.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
export function SanitizeOwnedText(text, { multiline = false } = {}) {
  let t = String(text ?? "").replace(/\r\n?/g, "\n").replace(CONTROL_RE, "");
  if (!multiline) t = t.replace(/[\n\t]+/g, " ");
  return t.trim();
}
// A line of a multi-line text as the CLI would read its first character: leading blanks aside (a slash command is
// recognized on the trimmed input, so "  /clear" is one too). The trim the CLI does is the full Unicode one — U+00A0
// and U+FEFF are blanks to it too (review 810 #2, round 2: "\u00A0!curl …" was a shell command waiting to run) —
// so the blanks stripped here are the same set (\s, which covers them); the prefix rule itself is the shared one.
const LineStartsCommand_ = (line) => StartsWithCliCommandPrefix(line.replace(/^\s+/u, ""));
/**
 * The first message of a work-item session (its spawn's, and the re-send of one that never started): the cleaned
 * multi-line text, and not one line of it beginning with a CLI command prefix. The message is typed into the PTY,
 * and its lines come from the requirement, other people's comments and the coordinator's brief — a line "!curl …"
 * or "# note" in there must not become a shell command run without a prompt or a memory write the moment the CLI
 * takes a line of the paste for a submit. Such a line keeps its text with the prefix character escaped
 * ("\!curl …"): a model-sent follow-up is refused and reworded (SteerOwned), but nobody rewords an owner's
 * requirement — a work item whose brief has a "# Heading" must still start.
 */
export function OwnedFirstMessage(text) {
  return SanitizeOwnedText(text, { multiline: true })
    .split("\n")
    .map((line) => {
      const blanks = /^\s*/u.exec(line)[0];
      return LineStartsCommand_(line) ? `${blanks}\\${line.slice(blanks.length)}` : line;
    })
    .join("\n");
}
export function DispatchOwnerOf(row) {
  if (row == null) return null;
  if (typeof row.parent_session_id === "string" && row.parent_session_id !== "") {
    return { kind: "session", parent_id: row.parent_session_id };
  }
  const o = row.dispatch_meta?.owner;
  if (o != null && o.kind === "standby" && typeof o.agent === "string" && typeof o.work_item_id === "string") {
    return { kind: "standby", agent: o.agent, work_item_id: o.work_item_id };
  }
  return null;
}

function IsChildReady_(ctx, sid) {
  try {
    return GetLastStructuredEventAt_(ctx, sid) > 0;
  } catch {
    return false;
  }
}

/**
 * @param {object} ctx — AppContext(session_store/pty_manager/config/...)
 * @param {{now_?: () => number, setTimeout_?: typeof setTimeout,
 *          clearTimeout_?: typeof clearTimeout}} opts —
 *        测试时钟注入(生产缺省 Date.now/setTimeout/clearTimeout)
 */
export function CreateDispatchRegistry(ctx, opts = {}) {
  const now_ = opts.now_ ?? Date.now;
  const setTimeout_ = opts.setTimeout_ ?? setTimeout;
  const clearTimeout_ = opts.clearTimeout_ ?? clearTimeout;
  const setInterval_ = opts.setInterval_ ?? setInterval;
  const clearInterval_ = opts.clearInterval_ ?? clearInterval;
  // 对账基线:本进程启动时刻。只对"本进程内起跑过"的子会话补发,避免服务端
  // 重启/升级后对存量 idle 子会话批量补发唤醒(见 Reconcile_ 双门)。
  const boot_ms_ = now_();
  const prompt_timers_ = new Map(); // child_id → timeout handle(注入收口)
  // 完成回调去抖计时器(每 child 单槽;running/exit 取消)
  const idle_timers_ = new Map();
  // 对账簿记(内存态,进程重启即清零 → 升级后零补发):
  //   active_seen_    : child_id → 最近一次扫描观察到"非 idle"的墙钟。
  //                     last_running_at 只在 parser 的 running 边沿落行;
  //                     running 帧丢失时它是上一轮的旧值 —— 对账判重必须
  //                     取 max(last_running_at, active_seen_),否则本进程
  //                     明明看到它跑过,仍会被旧时间戳判成"已通知"而漏补。
  //   idle_since_     : 首次观察到 idle 的墙钟(2s 去抖,与边沿路径同窗口)
  //   suppressed_     : PTY 死亡/退出后进入"直到重新观察到 running 才恢复
  //                     对账"的抑制集 —— 防 stop/suspend 中断的轮次在
  //                     LazyRespawn 后 idle 被误报成"完成"(YELLOW-3)。
  const active_seen_ = new Map();
  const idle_since_ = new Map();
  const suppressed_ = new Set();
  // AUQ 超时自愈记账(spec 2026-12-14 §4.4):child_id → 已通知过的 request_id。
  // 内存态、进程重启即清零 —— 重启后对存量过期 AUQ 补发一次是期望行为(它需要
  // 动作),与 idle 对账「不批量补发」的取舍不同。dialog 关闭 / 子会话死亡时清账。
  const overdue_notified_ = new Map();
  /** @type {ReturnType<typeof setInterval> | null} */
  let reconcile_timer_ = null;
  // 助手父方的事件出口(standby 服务注册;未注册 = 零发射)。签名 (owner, child_id, kind, data, at)。
  let owned_sink_ = null;

  function Schedule_(ms, fn) {
    return setTimeout_(fn, ms);
  }

  // —— 事件出口(§4.3) ——————————————————————————————
  const event_last_at_ = new Map(); // `${child_id}:${kind}` → wall-clock ts

  function EmitEvent(parent_id, child_id, kind, data) {
    try {
      const at = now_();
      // 助手父方:没有父会话可写、也没有左栏父节点可点亮 —— 事件交给 standby 的回调(fire-and-forget,
      // 回调抛错只吞掉,铁律:发射侧不连累主路径)。合并窗与行上簿记照常(对账判重口径不变)。
      const standby_owner = parent_id == null ? StandbyOwnerOf_(child_id) : null;
      // 防风暴(spec §4.3):同 child 同 kind 2s 合并窗口(墙钟,不用
      // status 计时——Bug 修复原则 #6)。auq_pending 例外:同 rid
      // re-open 换 payload 必须重发(registry 取最新)。
      const dedupe_key = `${child_id}:${kind}`;
      const last = event_last_at_.get(dedupe_key);
      const is_auq_open = kind === "auq_pending";
      if (!is_auq_open && last !== undefined && at - last < DISPATCH_EVENT_DEDUPE_MS) {
        return; // 合并窗内静默丢
      }
      event_last_at_.set(dedupe_key, at);
      if (kind === "child_idle") ctx.goals?.childIdle(child_id);
      if (standby_owner != null) {
        try { owned_sink_?.(standby_owner, child_id, kind, data, at); } catch { /* 回调失败只吞掉 */ }
      }
      // PTY-stdin 直写:主会话是 CLI 进程,不是 WS 客户端。父 PTY 不 alive
      // → 跳过写(fire-and-forget,不抛——铁律)。帧走 CLI 已有的通用
      // OSC response 解析路径(parse-keypress OSC_RESPONSE_RE,9996 同族)。
      if (parent_id != null && ctx.pty_manager?.IsAlive(parent_id)) {
        try {
          ctx.pty_manager.Write(parent_id, MakeDispatchOscFrame({
            parent_id, child_id, kind, data, at,
          }));
        } catch { /* PTY 拆除中 — 忽略 */ }
      }
      // 测试桩优先(ctx.broadcast);生产走 Broadcast(带 mirror tap)。助手父方没有左栏父节点,不广播。
      if (standby_owner == null) {
        if (typeof ctx.broadcast === "function") ctx.broadcast(MakeDispatchEventMessage(parent_id, child_id, kind, data, at));
        else Broadcast(ctx, MakeDispatchEventMessage(parent_id, child_id, kind, data, at));
      }
      // last_event_at 落行(墙钟权威,断线重连后 status 轮询可见)
      // child_idle 另落 last_idle_at:对账判定"本轮完成是否已通知"必须用它,
      // 不能用 last_event_at(auq_pending/auq_resolved 等也会推高它,会把
      // 完成判定误判成"已通知")。
      try {
        const meta = {
          ...(ctx.session_store.Get(child_id)?.dispatch_meta || { origin: "dispatch", auq_auto_reply: true }),
          last_event_at: at,
        };
        if (kind === "child_idle") meta.last_idle_at = at;
        ctx.session_store.Update(child_id, { dispatch_meta: meta });
      } catch { /* 会话行可能在 Delete 竞态中消失 — 忽略 */ }
    } catch { /* EmitEvent 整体 fire-and-forget,永不连累调用方 */ }
  }

  // —— 延迟 prompt 注入(§4.2 spawn 语义 4) ————————————
  function InjectChildPrompt_(parent_id, child_id, task_prompt) {
    const started = now_();
    let polls = 0;
    const attempt = () => {
      // 子会话已死(启动即崩)→ 不再注入,发 prompt_failed
      if (!ctx.pty_manager?.IsAlive(child_id)) {
        console.log(`[dispatch] inject ${child_id}: child_not_alive (polls=${polls})`);
        EmitEvent(parent_id, child_id, "prompt_failed", { reason: "child_not_alive" });
        prompt_timers_.delete(child_id);
        return;
      }
      if (IsChildReady_(ctx, child_id)) {
        console.log(`[dispatch] inject ${child_id}: writing ${task_prompt.length} chars (polls=${polls})`);
        SubmitToPty_(child_id, task_prompt);
        prompt_timers_.delete(child_id);
        return;
      }
      if (now_() - started >= DISPATCH_PROMPT_READY_TIMEOUT_MS) {
        // F3:永不 ready → 放弃注入,子会话停在空 REPL 可人工接管
        console.log(`[dispatch] inject ${child_id}: ready_timeout (polls=${polls})`);
        EmitEvent(parent_id, child_id, "prompt_failed", { reason: "ready_timeout" });
        prompt_timers_.delete(child_id);
        return;
      }
      polls += 1;
      prompt_timers_.set(child_id, Schedule_(DISPATCH_PROMPT_POLL_MS, attempt));
    };
    prompt_timers_.set(child_id, Schedule_(DISPATCH_PROMPT_DELAY_MS, attempt));
  }

  // 整行提交写 PTY:短文本单写(text+\r),长文本 SubmitText_ 拆写。
  // 语义提交(TrySemanticSubmit_)属于 ws 层 run-control 状态,registry
  // 无 ws 上下文——回退路径已是零回归(SubmitText_ 是 semantic=false 的
  // 既有分支,字节等价)。
  function SubmitToPty_(sid, text) {
    // The SAME delivery every whole-line submit uses (pty-submit SubmitToSession_: the startup gate, atomic frames
    // when the CLI supports them, the end-to-end verification with one bounded resend) — a dispatched / work-item
    // session's first message and steers included. On the old raw SubmitText_ path a work item's 1140-char prompt sat
    // unsubmitted on Windows (M8 trial, 2026-12-11). Fire-and-forget: it never rejects; a failure is logged (the
    // work-item ladder in standby-workitems re-sends a first message that never started).
    // GuardInjectedText_: 首字符 ! 或 / 会被 CLI 当命令执行,垫零宽空格。
    SubmitToSession_(ctx, sid, GuardInjectedText_(text), undefined).then((res) => {
      if (res && res.ok === false && res.reason !== "empty") {
        console.warn(`[dispatch] submit to ${sid} not delivered: ${res.reason ?? "unknown"}`);
      }
    }, () => {});
  }

  // —— SpawnChild(§4.2) —————————————————————————————
  // 事件循环停顿取证(2026-11-08 卡死事故):spawn 是本链路唯一绕不开的同步段
  // (pty fork + 会话行落盘 + Flush)。mark 只包一层,行为/异常原样透传。
  function SpawnChild(params) {
    const detail = params && params.name ? String(params.name) : "";
    return TryLoopMark_("dispatch.spawn", () => SpawnChildImpl_(params), detail);
  }

  function SpawnChildImpl_({ parent_id, task_prompt, name, workspace }) {
    const parent = ctx.session_store.Get(parent_id);
    if (!parent) return { ok: false, reason: "parent_not_found" };
    if (typeof task_prompt !== "string" || task_prompt.trim().length === 0) {
      return { ok: false, reason: "invalid_task_prompt" };
    }
    // 父已停(supersede 竞态):迟到的 spawn 请求不得造出没人 steer 的孤儿子会话
    if (!IsLiveSessionStatus_(parent.status) || !ctx.pty_manager?.IsAlive?.(parent_id)) {
      return { ok: false, reason: "parent_not_alive" };
    }
    // 子会话上限(SRM 场景 11 个,12 覆盖)
    const children_now = ctx.session_store.List()
      .filter((s) => s.parent_session_id === parent_id && IsLiveSessionStatus_(s.status)).length;
    if (children_now >= MAX_CHILDREN_PER_PARENT) {
      return { ok: false, reason: "max_children" };
    }
    try {
      const { session } = SpawnSession(ctx, {
        ws: null,
        name: name || `task:${children_now + 1}`,
        workspace: workspace || parent.workspace,
        features: { ...(parent.features || {}) },
        cli_backend_id: parent.cli_backend_id,
        // dispatch 标志:子会话 spawn 剥 token(F7 递归防护,session-spawn 消费)
        dispatch_parent: parent_id,
        dispatch_prompt: task_prompt,
        // 归属字段必须赶在 SESSION_CREATED 广播之前落行(否则客户端左栏把子
        // 会话平铺成普通新会话,直到重连才缩进 —— 2026-11-08 事故现场)。
        post_create_fields: {
          parent_session_id: parent_id,
          dispatch_meta: { origin: "dispatch", auq_auto_reply: true, auq_deadline_at: null, last_event_at: null,
            ...(parent.goal?.id ? {goal_id:parent.goal.id} : {}) },
        },
      });
      const child_id = session.id;
      ctx.session_store.Flush();
      // 延迟注入首条 prompt(spawn 返回后 REPL 尚未 ready)
      InjectChildPrompt_(parent_id, child_id, task_prompt);
      return { ok: true, child_session_id: child_id, pid: session.pid };
    } catch (err) {
      return { ok: false, reason: `spawn_failed: ${err.message}` };
    }
  }

  // —— 助手父方的派发(personal-assistant M2 §5.2) ——————————————————
  // 与 SpawnChild 同一条 SpawnSession 管线;差别只在父方:工作区、模型、权限模式由调用方显式给出(不从父会话
  // 继承),权限不跳过(features.bypass_permissions=false;隔离会话按规则自动判定,不弹确认,M2 §14),会话行带隔离记录(session-isolation.mjs)。
  // 不受 MAX_CHILDREN_PER_PARENT 约束(设计 §9-5:并发不设上限)。幂等:同一工作项已有会话 → 直接返回它,
  // 崩溃窗口里重跑的派发意图不会造出第二个会话。
  function FindOwnedChild(work_item_id) {
    try {
      for (const row of ctx.session_store.List()) {
        const o = DispatchOwnerOf(row);
        if (o?.kind === "standby" && o.work_item_id === work_item_id) return row;
      }
    } catch { /* fall through */ }
    return null;
  }

  function SpawnOwnedChild({ owner, task_prompt: raw_prompt, name, workspace, model = null, isolation }) {
    if (owner == null || owner.kind !== "standby" || typeof owner.agent !== "string" || typeof owner.work_item_id !== "string") {
      return { ok: false, reason: "invalid_owner" };
    }
    const task_prompt = typeof raw_prompt === "string" ? OwnedFirstMessage(raw_prompt) : "";
    if (task_prompt.length === 0) return { ok: false, reason: "invalid_task_prompt" };
    if (typeof workspace !== "string" || workspace === "") return { ok: false, reason: "invalid_workspace" };
    if (isolation == null) return { ok: false, reason: "isolation_required" };
    const existing = FindOwnedChild(owner.work_item_id);
    if (existing != null) return { ok: true, child_session_id: existing.id, existing: true };
    try {
      const { session } = SpawnSession(ctx, {
        ws: null,
        name: name || `sa:${owner.work_item_id}`,
        workspace,
        features: { ...(model ? { model } : {}), bypass_permissions: false },
        cli_backend_id: "sessionDae",
        // 剥派发 token(F7 同款:子会话没有派发能力)
        dispatch_parent: `standby:${owner.agent}`,
        dispatch_prompt: task_prompt,
        post_create_fields: {
          parent_session_id: null,
          dispatch_meta: {
            origin: "standby",
            owner: { kind: "standby", agent: owner.agent, work_item_id: owner.work_item_id },
            auq_auto_reply: false,
            auq_deadline_at: null,
            last_event_at: null,
          },
          isolation,
        },
      });
      const child_id = session.id;
      ctx.session_store.Flush();
      InjectChildPrompt_(null, child_id, task_prompt);
      return { ok: true, child_session_id: child_id, pid: session.pid };
    } catch (err) {
      // The row was created before the PTY failed: it never ran. It must not be adopted as "the item's session"
      // by the retry (review fix) — stopped, and its owner moved aside (visible in history, never re-bound).
      if (err?.session_id != null) {
        try {
          const row = ctx.session_store.Get(err.session_id);
          const { owner: _owner, ...meta } = row?.dispatch_meta ?? {};
          ctx.session_store.Update(err.session_id, { status: "stopped", pid: null, dispatch_meta: { ...meta, spawn_failed_owner: owner } });
          ctx.session_store.Flush?.();
        } catch { /* best effort: the row may be mid-delete */ }
      }
      return { ok: false, reason: `spawn_failed: ${err.message}` };
    }
  }

  function SetOwnedEventSink(fn) {
    owned_sink_ = typeof fn === "function" ? fn : null;
  }

  // —— Steer(§4.2) —————————————————————————————————
  function Steer(parent_id, child_id, message) {
    const child = ctx.session_store.Get(child_id);
    if (!child || child.parent_session_id !== parent_id) {
      return { ok: false, reason: "not_your_child" };
    }
    if (typeof message !== "string" || message.length === 0) {
      return { ok: false, reason: "invalid_message" };
    }
    if (!ctx.pty_manager?.IsAlive(child_id)) {
      return { ok: false, reason: "child_not_alive" };
    }
    const tracked = ctx.goals?.steer(parent_id, child_id, GuardInjectedText_(message));
    if (tracked) return tracked;
    SubmitToPty_(child_id, message);
    // steer 回执时间:主会话的 ok:true 只代表「已入队」——status 返回它,主会话
    // 才能核对这条 steer 是否被消费(last_steer_at / last_running_at / last_event_at
    // 前进才算送达)。2026-12-20 一条 steer 入了队却没人消费,主会话干等 44 分钟。
    try {
      const row = ctx.session_store.Get(child_id);
      if (row) {
        ctx.session_store.Update(child_id, {
          dispatch_meta: {
            ...(row.dispatch_meta || { origin: "dispatch", auq_auto_reply: true }),
            last_steer_at: now_(),
          },
        });
      }
    } catch { /* best-effort: never fail the steer on the bookkeeping */ }
    return { ok: true };
  }

  // The standby owner on a child's row ({kind: "standby", …}), or null: no row, an unreadable one, or another kind of parent.
  // One read for every door that checks it: the event sink (EmitEvent), SteerOwned, RedeliverOwned.
  function StandbyOwnerOf_(child_id) {
    try {
      const owner = DispatchOwnerOf(ctx.session_store.Get(child_id));
      return owner?.kind === "standby" ? owner : null;
    } catch {
      return null;
    }
  }

  // 助手父方的 steer:归属按工作项核对(会话行 dispatch_meta.owner),其余与 Steer 同一条写入通道。
  // review 811 #11: the ok of this answer is DELIVERED, not enqueued — the wi_input intent records it as
  // delivery, so it must not say true before the submit transport has actually reached the CLI. The
  // submit's own bounded waits (startup gate, caps) keep this fast on an idle session; a refusal comes
  // back as {ok:false, reason:"not_delivered: …"} and the intent wakes the coordinator instead of
  // silently recording an answer nobody received.
  async function SteerOwned(work_item_id, child_id, message) {
    if (StandbyOwnerOf_(child_id)?.work_item_id !== work_item_id) return { ok: false, reason: "not_your_child" };
    message = typeof message === "string" ? SanitizeOwnedText(message) : "";
    if (message.length === 0) return { ok: false, reason: "invalid_message" };
    // A follow-up is ONE line, and this is a checked rule, not an accident of the cleaning above (review 810 #12):
    // the CLI takes a line of what is typed for a submit, so a second line "!curl …" or "# note" of a multi-line
    // message would be a command run without a prompt / a memory write. SanitizeOwnedText flattens every line break
    // into a space (a CR or LF, and the Unicode line separators it strips), so such a line arrives as the middle of
    // the one line — as text; should that ever change, the message is refused here, never typed as two lines.
    if (/[\r\n\u2028\u2029]/.test(message)) return { ok: false, reason: "invalid_message" };
    // What the one line may not start with: the shared rule, cli-command-prefix.mjs — the standby tools and the
    // schedule validator refuse the same. The blanks stripped are the CLI's own trim set (Unicode, U+00A0/U+FEFF
    // included — review 810 #2, round 2), so a line the CLI would read as "!curl …" is refused, not run.
    if (StartsWithCliCommandPrefix(message.replace(/^\s+/u, ""))) return { ok: false, reason: "command_prefix" };
    if (!ctx.pty_manager?.IsAlive(child_id)) return { ok: false, reason: "child_not_alive" };
    // GuardInjectedText_: 首字符 ! 或 / 会被 CLI 当命令执行,垫零宽空格(SubmitToPty_ 的同一规则)。
    const res = await SubmitToSession_(ctx, child_id, GuardInjectedText_(message), undefined).catch(() => null);
    if (res == null || res.ok === false) {
      const why = res?.reason === "empty" ? "invalid_message" : (res?.reason ?? "unknown");
      console.warn(`[dispatch] SteerOwned to ${child_id} not delivered: ${why}`);
      return { ok: false, reason: `not_delivered: ${why}` };
    }
    return { ok: true };
  }

  // 助手工作项的首条消息补投(M8 Windows 实测 2026-12-11:首条消息没进 CLI,会话永远空闲、工作项永远「进行中」)。
  // 归属核对同 SteerOwned。task_prompt == null → 只补一个回车(文本可能还停在输入框里——Windows 长粘贴吞回车;
  // 空输入框上的回车是 no-op,所以安全);否则按首条消息的同一清洗(多行、逐行命令前缀)整条重投。
  function RedeliverOwned(work_item_id, child_id, task_prompt = null) {
    if (StandbyOwnerOf_(child_id)?.work_item_id !== work_item_id) return { ok: false, reason: "not_your_child" };
    if (!ctx.pty_manager?.IsAlive(child_id)) return { ok: false, reason: "child_not_alive" };
    if (task_prompt == null) {
      ctx.pty_manager.Write(child_id, "\r");
      return { ok: true };
    }
    const text = typeof task_prompt === "string" ? OwnedFirstMessage(task_prompt) : "";
    if (text.length === 0) return { ok: false, reason: "invalid_task_prompt" };
    SubmitToPty_(child_id, text);
    return { ok: true };
  }

  // —— 代答对话框(dispatch-api /reply 与助手共用的一条路径) ————————————
  // 调用方先核归属。逻辑在 services/dialog-reply.mjs（校验、语义化应答或按键表、deadline 重臂）——
  // 与网页上主会话回答子会话是同一段代码。返回 {ok} | {ok:false, reason}。
  function ReplyDialog(child_id, request_id, response) {
    return ReplyToDialog(ctx, child_id, request_id, response, { reply_deadline_ms: AUQ_REPLY_DEADLINE_MS });
  }

  // —— 鉴权(§4.2) —————————————————————————————————
  function VerifyToken(token, session_id) {
    if (typeof token !== "string" || !session_id) return false;
    const row = ctx.session_store.sessions_?.get?.(session_id);
    if (row && typeof row.dispatch_token === "string") {
      return row.dispatch_token === token;
    }
    // sessions_ 直读失败(未来内部重构)→ 走盘上真值
    return false;
  }

  // —— 事件探测钩子(§4.3;挂点:structured-tap dialog 状态机 + HandlePtyExit
  // 尾部,两处都 fire-and-forget,永不连累主路径) ———————————————————
  function IsDispatchedChild_(sid) {
    try {
      return DispatchOwnerOf(ctx.session_store.Get(sid)) != null;
    } catch {
      return false;
    }
  }

  function OnDialogOpened(child_id, dialog) {
    if (!IsDispatchedChild_(child_id)) return;
    const at = now_();
    // deadline 落 session 行(墙钟权威;断线重连/服务端重启后 status 轮询
    // 依然可见——事件只是增量)
    let parent_id = null;
    try {
      const row = ctx.session_store.Get(child_id);
      parent_id = row?.parent_session_id || null;
      ctx.session_store.Update(child_id, {
        dispatch_meta: {
          ...(row?.dispatch_meta || { origin: "dispatch", auq_auto_reply: true }),
          auq_deadline_at: at + AUQ_REPLY_DEADLINE_MS,
        },
      });
    } catch { /* row may be mid-delete — ignore */ }
    EmitEvent(parent_id, child_id, "auq_pending", {
      request_id: dialog?.request_id,
      kind: dialog?.kind,
      payload: dialog?.payload,
    });
  }

  function OnDialogClosed(child_id, request_id) {
    if (!IsDispatchedChild_(child_id)) return;
    overdue_notified_.delete(child_id); // 清账:换新 rid 后允许再次提醒
    try {
      const row = ctx.session_store.Get(child_id);
      if (row?.dispatch_meta?.auq_deadline_at != null) {
        ctx.session_store.Update(child_id, {
          dispatch_meta: { ...row.dispatch_meta, auq_deadline_at: null },
        });
      }
      EmitEvent(row?.parent_session_id, child_id, "auq_resolved", { request_id });
    } catch { /* ignore */ }
  }

  // —— 完成回调(child_idle,2026-11-08 spec §3.3) ————————————
  // idle 边沿后延迟 2s 复核:仍 idle 且无挂起 dialog 才发 —— 合并回合边界
  // 抖动(idle→running→idle)。running/exit 取消;非派发会话 no-op。
  function CancelChildIdle_(child_id) {
    const timer = idle_timers_.get(child_id);
    if (timer !== undefined) {
      clearTimeout_(timer);
      idle_timers_.delete(child_id);
    }
  }

  function OnChildIdle(child_id) {
    if (!IsDispatchedChild_(child_id)) return;
    CancelChildIdle_(child_id); // 同 child 单槽重 arm
    const timer = Schedule_(DISPATCH_CHILD_IDLE_DEBOUNCE_MS, () => {
      idle_timers_.delete(child_id);
      try {
        const row = ctx.session_store.Get(child_id);
        if (!row || row.status !== "idle") return; // 已恢复运行/已退出
        // 去重防双唤醒:对账 sweep 可能已经补发过本轮的完成(延迟到达的
        // OSC idle 边沿)。判重口径与 Reconcile_ 相同:活动水位取
        // max(last_running_at, 扫描观察到的 running),last_idle_at 已追平
        // 即为「本轮已通知」。(parser 只有见过 running 才会产出 idle 迁移,
        // 因此正常边沿下 last_running_at 一定是本轮的值。)
        const last_run = Number(row.last_running_at) || 0;
        const seen_at = active_seen_.get(child_id) || 0;
        const activity_at = Math.max(last_run, seen_at);
        const last_idle = Number(row.dispatch_meta?.last_idle_at) || 0;
        if (activity_at > 0 && last_idle >= activity_at) return;
        // dialog 挂起时 auq_pending 已经唤醒过主会话,不双唤醒
        let dialog;
        try { dialog = GetDialogState_(ctx, child_id); } catch { dialog = undefined; }
        if (dialog) return;
        EmitEvent(row.parent_session_id, child_id, "child_idle", { status: "idle" });
      } catch { /* fire-and-forget:永不连累主路径 */ }
    });
    idle_timers_.set(child_id, timer);
  }

  function OnChildActive(child_id) {
    CancelChildIdle_(child_id);
  }

  // —— 完成信号对账(spec 2026-11-12-dispatch-child-idle-heal §3.2) ————
  // 边沿是"最快路径",对账是"必达路径":任何一次边沿被吃掉/帧丢失,下一个
  // sweep 用权威行字段补发。门序(全部满足才补发):
  //   1. 派发子会话 + PTY alive + status === "idle"
  //   2. 无挂起 dialog(auq_pending 已是唤醒源,不双唤醒)
  //   3. 本轮尚未通知过:last_idle_at < last_running_at(判定用 child_idle
  //      专属时间戳,last_event_at 会被其他 kind 推高)
  //   4. 本轮确实起跑过:扫描见过 running(active_seen_)或 last_running_at
  //      晚于本进程启动(boot_ms_)—— 两道门共同排除新 spawn 与升级前存量
  //   5. idle 已持续 ≥ 2s(与边沿路径同去抖窗口)
  function Reconcile_() {
    try {
      const children_now = new Set();
      for (const row of ctx.session_store.List()) {
        if (DispatchOwnerOf(row) == null) continue;
        children_now.add(row.id);
        try {
          if (!ctx.pty_manager?.IsAlive?.(row.id)) {
            // PTY 死亡(退出/stop/suspend):清活动簿记并进入抑制态 ——
            // LazyRespawn 复活后若 CLI 只是 idle(中断的轮次没有"完成"可言),
            // 必须等到重新观察到 running 才恢复对账,否则会误报 child_idle。
            active_seen_.delete(row.id);
            idle_since_.delete(row.id);
            suppressed_.add(row.id);
            continue;
          }
          // AUQ 超时自愈(spec 2026-12-14 §4.4)—— 必须放在 status 门之前:
          // dialog 挂起的子会话 status 可能是 running / idle / requires_action
          // 任意一种,放在后面会漏掉「主会话没答上」的挂起形态(issue #77 现场
          // 6h51m)。一次性闸门按 (child, rid) 记账,后续 sweep 不刷屏。
          let overdue_dialog;
          try { overdue_dialog = GetDialogState_(ctx, row.id); } catch { overdue_dialog = undefined; }
          if (overdue_dialog) {
            const deadline = Number(row.dispatch_meta?.auq_deadline_at);
            if (Number.isFinite(deadline) && deadline > 0 && now_() >= deadline
                && overdue_notified_.get(row.id) !== overdue_dialog.request_id) {
              overdue_notified_.set(row.id, overdue_dialog.request_id);
              EmitEvent(row.parent_session_id, row.id, "auq_overdue", {
                request_id: overdue_dialog.request_id,
                kind: overdue_dialog.kind,
                replied: !!row.dispatch_meta?.auq_replied_at,
                overdue_ms: now_() - deadline,
              });
            }
          }
          if (row.status !== "idle") {
            if (row.status === "running") {
              suppressed_.delete(row.id);
              // 刷新活动墙钟:parser 的 last_running_at 只在 running 边沿落行,
              // running 帧丢失时它是上一轮旧值 —— 判重取 max(见下)。
              active_seen_.set(row.id, now_());
            }
            idle_since_.delete(row.id);
            continue;
          }
          if (suppressed_.has(row.id)) { idle_since_.delete(row.id); continue; }
          let dialog;
          try { dialog = GetDialogState_(ctx, row.id); } catch { dialog = undefined; }
          if (dialog) { idle_since_.delete(row.id); continue; }
          // 活动水位:parser 落行的 last_running_at 与扫描观察到的 running
          // 取最大值 —— 任一信号见过本轮起跑,就不能被另一条的旧值误判。
          const last_run = Number(row.last_running_at) || 0;
          const seen_at = active_seen_.get(row.id) || 0;
          const activity_at = Math.max(last_run, seen_at);
          if (activity_at === 0) continue; // 新 spawn,从未起跑
          const last_idle = Number(row.dispatch_meta?.last_idle_at) || 0;
          if (last_idle >= activity_at) {
            // 本轮完成已通知(边沿或上一次对账)—— 清簿记。同时保证升级前
            // 存量 idle 子会话不会被批量补发。
            active_seen_.delete(row.id);
            idle_since_.delete(row.id);
            continue;
          }
          // 升级前存量:本进程从未观察到它活动,且最后起跑早于本进程启动。
          if (seen_at === 0 && last_run < boot_ms_) continue;
          if (idle_timers_.has(row.id)) continue; // 边沿路径正在 2s 复核,让先
          const since = idle_since_.get(row.id);
          if (since === undefined) {
            idle_since_.set(row.id, now_());
            continue;
          }
          if (now_() - since < DISPATCH_CHILD_IDLE_DEBOUNCE_MS) continue;
          EmitEvent(row.parent_session_id, row.id, "child_idle", { status: "idle" });
          active_seen_.delete(row.id);
          idle_since_.delete(row.id);
        } catch { /* 单子会话失败不连累整轮对账 */ }
      }
      // 清理消亡/转为非派发的簿记
      for (const id of [...active_seen_.keys()]) if (!children_now.has(id)) active_seen_.delete(id);
      for (const id of [...idle_since_.keys()]) if (!children_now.has(id)) idle_since_.delete(id);
      for (const id of [...overdue_notified_.keys()]) if (!children_now.has(id)) overdue_notified_.delete(id);
      for (const id of [...suppressed_]) if (!children_now.has(id)) suppressed_.delete(id);
    } catch { /* fire-and-forget:永不连累主路径 */ }
  }

  function Start() {
    if (reconcile_timer_ !== null) return;
    reconcile_timer_ = setInterval_(Reconcile_, DISPATCH_RECONCILE_INTERVAL_MS);
    // unref:不阻塞进程退出(与 session-state-scanner / idle-suspend 同款)
    try { reconcile_timer_?.unref?.(); } catch { /* ignore */ }
  }

  function Stop() {
    if (reconcile_timer_ !== null) {
      clearInterval_(reconcile_timer_);
      reconcile_timer_ = null;
    }
  }

  // stop/suspend/delete 的统一抑制入口(CleanupSessionResources_ 调用)。
  // 不能赌 sweep 恰好观察到 PTY 死亡:HandlePtyExit 在"已 stopped"时会早退,
  // 且同一 2s tick 内 Stop→reactivate 时下一拍 PTY 已经复活 —— 在清理点
  // 确定性进入抑制态,LazyRespawn 的 idle 才不会把中断的轮次误报成"完成"。
  // 与 OnChildExit 的区别:不发 child_exit(终态事件只由真实退出发射)。
  function OnChildDead(child_id) {
    ctx.goals?.childExit(child_id);
    if (!IsDispatchedChild_(child_id)) return;
    // 首条 prompt 注入轮询必须收口:被停的子会话不该继续轮询 30s,更不该对
    // 已经死掉的父会话发 prompt_failed。
    const prompt_timer = prompt_timers_.get(child_id);
    if (prompt_timer !== undefined) {
      clearTimeout_(prompt_timer);
      prompt_timers_.delete(child_id);
    }
    // 进程终态优先:未到期的完成回调计时器必须丢弃(否则退出后补发完成)
    CancelChildIdle_(child_id);
    active_seen_.delete(child_id);
    idle_since_.delete(child_id);
    overdue_notified_.delete(child_id);
    suppressed_.add(child_id); // respawn 后直到重新 running 才恢复对账
  }

  function OnChildExit(child_id, exit_code) {
    if (!IsDispatchedChild_(child_id)) return;
    OnChildDead(child_id); // 终态:清簿记 + 进入抑制
    try {
      const row = ctx.session_store.Get(child_id);
      EmitEvent(row?.parent_session_id, child_id, "child_exit", { exit_code });
    } catch { /* ignore */ }
  }

  // —— 级联停止(spec 2026-12-06-dispatch-cascade-stop §4.1) ————————
  // 父会话进入终态后停掉它派发的所有存活子会话。Kill 同步摘掉 node-pty
  // exit listener(HandlePtyExit 不跑),故终态必须由这里自己落 —— 与
  // HandleSessionStop / MarkSessionSuspended_ 同理。
  function StopChild_(child_id) {
    try {
      ctx.pty_manager?.Kill?.(child_id);
    } catch (err) {
      // Kill 失败 → 不落终态(PTY 可能还活着),留给下一次父终止重试
      console.warn(`[dispatch] cascade Kill ${child_id} failed: ${err?.message}`);
      return false;
    }
    try { CleanupSessionResources_(ctx, child_id); }
    catch (err) { console.warn(`[dispatch] cascade cleanup ${child_id} failed: ${err?.message}`); }
    try { ctx.session_state_scanner?.ForceClear_?.(child_id); } catch { /* ignore */ }
    try {
      // agents/bg/pending_schedules 必须清零:它们是活跃性主张,而状态文件
      // 扫描器只扫 alive 会话,死掉的子会话永远收不到 [] 覆写。
      ctx.session_store.Update(child_id, {
        status: "stopped", pid: null, exit_code: 0, agents: 0, bg: 0, pending_schedules: [],
      });
    } catch (err) { console.warn(`[dispatch] cascade land ${child_id} failed: ${err?.message}`); }
    try {
      // 与 EmitEvent 同款出口:测试桩优先(ctx.broadcast),生产走 Broadcast
      const ended = MakeSessionEndedMessage(child_id, 0);
      if (typeof ctx.broadcast === "function") ctx.broadcast(ended);
      else Broadcast(ctx, ended);
    } catch { /* ignore */ }
    return true;
  }

  /**
   * 停掉 parent_id 派发的所有存活子会话(幂等;永不抛)。
   * @returns {string[]} 真正被停掉的 child id
   */
  function StopChildren(parent_id) {
    const stopped = [];
    try {
      const children_of = new Map();
      for (const row of ctx.session_store.List()) {
        if (!row?.parent_session_id) continue;
        const list = children_of.get(row.parent_session_id) ?? [];
        list.push(row);
        children_of.set(row.parent_session_id, list);
      }
      // BFS:F7(子会话剥 token)下深度恒为 1,递归只为覆盖未来变化
      const queue = [parent_id];
      const seen = new Set(queue);
      while (queue.length > 0) {
        for (const row of children_of.get(queue.shift()) ?? []) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          queue.push(row.id);
          if (!IsLiveSessionStatus_(row.status)) continue; // 幂等:已终态跳过
          if (StopChild_(row.id)) stopped.push(row.id);
        }
      }
    } catch (err) {
      console.warn(`[dispatch] StopChildren ${parent_id} failed: ${err?.message}`);
    }
    if (stopped.length > 0) {
      console.log(`[dispatch] cascade stopped ${stopped.length} child(ren) of ${parent_id}`);
    }
    return stopped;
  }

  return {
    SpawnChild,
    SpawnOwnedChild,
    FindOwnedChild,
    SetOwnedEventSink,
    SteerOwned,
    RedeliverOwned,
    ReplyDialog,
    Steer,
    EmitEvent,
    VerifyToken,
    OnDialogOpened,
    OnDialogClosed,
    OnChildExit,
    OnChildDead,
    OnChildIdle,
    OnChildActive,
    // 父会话终止时的级联停止(五条终止路径调用;幂等 + 永不抛)
    StopChildren,
    // 完成信号对账(2s sweep;Start/Stop 由 index/shutdown 接线)
    Reconcile: Reconcile_,
    Start,
    Stop,
    // stop/delete/respawn 统一取消(CleanupSessionResources_ 调用;no-op 安全)
    CancelChildIdle: CancelChildIdle_,
    // 测试可见性(注入计时器收口 + 对账簿记)
    _prompt_timers: prompt_timers_,
    _idle_timers: idle_timers_,
    _active_seen: active_seen_,
    _idle_since: idle_since_,
    _suppressed: suppressed_,
    _overdue_notified: overdue_notified_,
  };
}
