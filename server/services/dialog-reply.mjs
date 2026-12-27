// web/server/services/dialog-reply.mjs
//
// Answering a session's pending dialog — ONE path for both callers: the dispatch API (/api/dispatch/reply, a main
// session answering its child through the page) and the personal assistant answering a dialog on one of its own
// work-item sessions (dispatch-registry ReplyDialog). The logic is the reply handler's own (issue #77: either the
// answer really reaches the child's terminal, or the caller gets an explicit ok:false), unchanged when the two
// callers were joined.
//
// `reply_deadline_ms` is the caller's (dispatch-registry AUQ_REPLY_DEADLINE_MS): after the answer is written the
// deadline is re-armed — a dialog that neither closes nor advances in time is looked at again by the reconcile.
// A caller that omits it (or hands a non-finite value) gets the same default the registry passes, 120 s (review
// 810 round 2: `now + undefined` wrote a NaN deadline that made the reconcile's overdue check false forever —
// the hung dialog would never wake the main session again, with no error anywhere on the row).

import {
  TranslateDialogResponse_,
  MakeSubmitTextEmitter_,
  BuildSemanticRespondFrame_,
  ResolveSemanticRespondAction_,
  ShouldUseSemanticRespond_,
  NormalizeDialogResponse_,
  BuildSemanticRespondValues_,
} from "./dialog-response.mjs";
import { GetDialogState_, AllocateSemanticRespondSeq_ } from "./structured-tap.mjs";
import { IsWin32_ } from "./win32-gate.mjs";
import { WriteDialogOpsPaced_ } from "./dialog-ops-writer.mjs";

// 短窗去重（review 810 round 3 #9/#10）：代答已写进子会话 PTY、但落行失败的那次调用返回的是 ok:false ——
// 调用方（dispatch-api 把结果原样转发，页面的自然反应是重试）会在同一 request_id 的 dialog 仍挂起时把同一条
// 答案 SECOND 次写进终端（F4/F5 的防双答只看 dialog 是否推进）。这里按 child+request_id 挂一个短窗标记
// （写失败那次没重臂的 deadline 加一个宽限）：窗口内的重入直接听到 already_replied（附 written: true ——
// 「已写入、未记账」如实相告，issue #77 契约），不再重写。窗口过期后标记失效，reconcile 的 auq_overdue
// 会按 replied:false 唤醒主会话 —— 那是旧的兜底路径，行为不变。
const replied_marks_ = new Map(); // child_id → Map(request_id → expires_ms)

/**
 * Writes the answer to the dialog currently pending on the child session, if it is the one the caller saw.
 * Returns { ok: true } or { ok: false, reason }; the caller has already checked that the child is theirs.
 */
export function ReplyToDialog(ctx, child_id, request_id, answer, { reply_deadline_ms = 120_000 } = {}) {
    // The deadline the row will carry: the caller's own when it is a usable number, the contract's 120 s
    // otherwise (an omitted or non-finite value must not become a NaN `auq_deadline_at`).
    const deadline_ms = Number.isFinite(reply_deadline_ms) ? reply_deadline_ms : 120_000;
    if (!ctx.pty_manager?.IsAlive(child_id)) {
      return { ok: false, reason: "child_not_alive" };
    }
    // 落行失败后的重试幂等（上面的短窗标记）：这一声 already_replied 的答案已经在终端里了。
    const mark = replied_marks_.get(child_id);
    if (mark != null && mark.has(request_id) && Date.now() < mark.get(request_id)) {
      return { ok: false, reason: "already_replied", written: true };
    }
    // F4/F5 幂等防双答:必须匹配当前挂起 dialog 的 request_id
    let d;
    try { d = GetDialogState_(ctx, child_id); } catch { d = undefined; }
    if (!d || d.request_id !== request_id) {
      return { ok: false, reason: "stale_dialog" };
    }
    // 归一化 + 校验（集中一处：kind 白名单 / index 数字归一化 / 越界 / input 长度）
    const normalized = NormalizeDialogResponse_(d.payload, answer);
    if (!normalized.ok) {
      return { ok: false, reason: normalized.reason };
    }
    const response = normalized.response;
    // qi 门（对齐 WS 的 R3-b）：主会话报的题号与 tap 权威题号不一致 = 视图已推进
    if (response.question_index !== undefined
        && d.payload?.question_index !== undefined
        && response.question_index !== d.payload.question_index) {
      return { ok: false, reason: "stale_question" };
    }
    const write = (id, data) => ctx.pty_manager.Write(id, data);
    if (ShouldUseSemanticRespond_(d.payload, IsWin32_())) {
      // semantic 臂：CLI 能力握手的 dialog 只认一条 OSC 9996 帧，永不回落按键表
      const action = ResolveSemanticRespondAction_(response.kind);
      if (action === null) {
        return { ok: false, reason: "invalid_response" };
      }
      const values = BuildSemanticRespondValues_(d.payload, response);
      const qi = d.payload?.question_index ?? response.question_index;
      // qi 缺失 = CLI 契约破损；发残帧会被 CLI 的 frame 形状校验静默丢弃
      if (values === null || !Number.isInteger(qi)) {
        return { ok: false, reason: "invalid_response" };
      }
      write(child_id, BuildSemanticRespondFrame_({
        rid: d.request_id,
        qi,
        values,
        action,
        seq: AllocateSemanticRespondSeq_(ctx, child_id),
        ...(response.input !== undefined ? { text: response.input } : {}),
      }));
    } else {
      // 按键臂（frozen 回退：win32 / 未 stamped 的老 CLI / submit view）
      const ops = TranslateDialogResponse_(d.kind, d.payload, response, MakeSubmitTextEmitter_());
      if (ops.length === 0) {
        return { ok: false, reason: "untranslatable_response" };
      }
      WriteDialogOpsPaced_(write, child_id, ops);
    }
    // 落行：代答已写入 + deadline 重臂（语义 = 期待 120s 内 dialog 关闭或推进；
    // 没推进则 Reconcile_ 的 auq_overdue 会唤醒主会话重试）
    // 落行失败不再吞掉：按键已写进 PTY，但 deadline 没有重臂 —— 原 deadline 一到，Reconcile_ 的 auq_overdue 会带
    // replied:false 唤醒主会话，主会话以为没答上。按 {ok:false, reason} 明说（issue #77 的契约：调用方要么拿到
    // 真的落行，要么拿到明确的失败），调用方走已有的 ok:false 路径。
    try {
      const now = Date.now();
      const row = ctx.session_store.Get(child_id);
      ctx.session_store.Update(child_id, {
        dispatch_meta: {
          ...(row?.dispatch_meta || { origin: "dispatch", auq_auto_reply: true }),
          auq_replied_at: now,
          auq_deadline_at: now + deadline_ms,
        },
      });
    } catch {
      // 已写入、未记账（review 810 round 3 #9/#10）：如实相告 written: true，并挂上短窗去重 —— ok:false 的
      // 自然反应是重试，而重试会把同一条答案再写一次终端；窗口内重入听到 already_replied，不重写。
      try {
        const m = replied_marks_.get(child_id) ?? new Map();
        m.set(request_id, Date.now() + deadline_ms + 5_000);
        replied_marks_.set(child_id, m);
      } catch { /* the mark is best-effort — the reconcile's overdue leg stays the backstop */ }
      return { ok: false, reason: "reply_record_failed", written: true };
    }
    // 成功落行：短窗标记一并清掉（该行已带 auq_replied_at，F4/F5 之外再无重入可乘）。
    try { replied_marks_.delete(child_id); } catch { /* best-effort */ }
    return { ok: true };

}

