// web/server/routes/dispatch-api.mjs
//
// HTTP endpoints for session-dispatch orchestration (spec
// 2026-11-07-session-dispatch-orchestration §4.2). Loopback-only (CLI
// internal; the dispatcher CLI calls these over 127.0.0.1 with
// X-SessionDae-Dispatch-Token). Same topology-leak discipline as team-api:
// non-loopback → 404, never confirm existence.
//
//   POST /api/dispatch/spawn    { session_id, task_prompt, name?, workspace? }
//   POST /api/dispatch/status   { session_id, child_id? }
//   POST /api/dispatch/steer    { session_id, child_id, message }
//   POST /api/dispatch/reply    { session_id, child_id, request_id, response }
//
// Auth chain: IsLoopback → X-SessionDae-Dispatch-token matches the session
// row's dispatch_token (registry.VerifyToken) → child ownership
// (child.parent_session_id === session_id) on steer/reply.
//
// 红线(spec §4.7):no kill / no delete endpoints —— 终止子会话必须走用户
// 的 web UI stop 按钮。

import { GetDialogState_ } from "../services/structured-tap.mjs";
import { DbGate_ } from "../services/session-snapshot.mjs";

const MAX_BODY = 512 * 1024; // task_prompt 可携带长任务指令(SRM 场景 ~19KB/条)

function SendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader?.("Content-Type", "application/json");
  res.end(JSON.stringify(obj));
}
function Send200(res, obj) { SendJson(res, 200, obj); }
function Send400(res, reason) { SendJson(res, 400, { error: reason }); }
function Send403(res, reason) { SendJson(res, 403, { error: reason }); }
function Send404(res) { SendJson(res, 404, { error: "not found" }); }
function Send500(res, reason) { SendJson(res, 500, { error: reason }); }

export function IsLoopback(req) {
  const ip = req.socket && req.socket.remoteAddress;
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function DefaultReadJsonBody(req, res, max_bytes, cb) {
  let body = "";
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    body += chunk;
    if (body.length > max_bytes) {
      aborted = true;
      SendJson(res, 413, { error: "Payload too large" });
      req.resume();
    }
  });
  req.on("error", () => { /* client aborted */ });
  req.on("end", () => {
    if (aborted) return;
    let payload;
    try { payload = body.length === 0 ? {} : JSON.parse(body); }
    catch { return Send400(res, "Invalid JSON"); }
    cb(payload);
  });
}

/** 校验三层:loopback + token + caller session 存在。失败响应已发送时返回 null。 */
function Authorize_(ctx, req, res) {
  if (!IsLoopback(req)) { Send404(res); return null; }
  const token = req.headers["x-sessiondae-dispatch-token"];
  const session_id = req.__parsed_session_id; // 由 handler 预存
  if (!token || !session_id || !ctx.dispatch_registry?.VerifyToken(token, session_id)) {
    Send403(res, "invalid_dispatch_token");
    return null;
  }
  return session_id;
}

/** child 归属校验:child.parent_session_id === caller。 */
function OwnChild_(ctx, session_id, child_id) {
  if (typeof child_id !== "string" || !child_id) return false;
  const child = ctx.session_store.Get(child_id);
  return !!child && child.parent_session_id === session_id;
}

/**
 * 子会话摘要:尾部 assistant 文本各截 300 字符(读失败降级,不抛)。
 * ReadWindow_ 的返回形状是 { cold_events, main_floor, ... } —— 消息在
 * cold_events 里,同一条消息的 streaming/complete 两条事件共享 message_id。
 * 按 message_id 去重(后到的 complete 覆盖 streaming)、过滤空文本(纯 thinking
 * 的占位事件),取尾部 3 条。
 * 注:ReadWindow_ 也会并入活跃 agent 槽的消息,而其事件不带 agent_id,故本摘要
 * 不做主槽/agent 槽区分 —— 3 条 × 300 字符的状态片段,口径可接受。
 */
function ChildSummary_(ctx, child_id) {
  try {
    const db = DbGate_(ctx, child_id);
    if (!db) return "unavailable";
    const window = db.ReadWindow_(child_id, { max_messages: 3 });
    const by_id = new Map();
    for (const ev of window.cold_events || []) {
      if (!ev || ev.type !== "assistant_message") continue;
      const text = ev.content?.text;
      if (typeof text !== "string" || text.length === 0) continue;
      by_id.set(ev.message_id || ev.id || String(ev.seq), text);
    }
    const texts = [...by_id.values()].slice(-3).map((t) => t.slice(0, 300));
    return texts.length > 0 ? texts.join("\n---\n") : "no messages yet";
  } catch {
    return "unavailable";
  }
}

export function RegisterDispatchApiRoutes(router, ctx, opts = {}) {
  const read_json_body = opts.read_json_body ?? DefaultReadJsonBody;
  const registry = () => ctx.dispatch_registry;

  const Handle = (fn) => (req, res) => {
    read_json_body(req, res, MAX_BODY, async (payload) => {
      req.__parsed_session_id = payload?.session_id;
      const session_id = Authorize_(ctx, req, res);
      if (!session_id) return;
      try {
        await fn(payload, session_id, req, res);
      } catch (err) {
        Send500(res, err?.message || "internal");
      }
    });
  };

  // Human decisions never come through the model-facing API.
  router.post("/api/dispatch/goal", Handle(async (payload, sid, _req, res) => {
    if (!ctx.goals) return Send404(res);
    try { Send200(res, await ctx.goals.api(sid, payload)); }
    catch (e) { Send200(res, {error:e.message}); }
  }));

  // ---- spawn ----
  router.post("/api/dispatch/spawn", Handle((payload, session_id, req, res) => {
    const r = registry().SpawnChild({
      parent_id: session_id,
      task_prompt: payload.task_prompt,
      name: payload.name,
      workspace: payload.workspace,
    });
    if (r.ok) {
      Send200(res, { ok: true, child_session_id: r.child_session_id, pid: r.pid });
    } else {
      Send400(res, r.reason);
    }
  }));

  // ---- status ----
  router.post("/api/dispatch/status", Handle((payload, session_id, req, res) => {
    const all = ctx.session_store.List().filter((s) => s.parent_session_id === session_id);
    const children = (payload.child_id ? all.filter((s) => s.id === payload.child_id) : all)
      .map((s) => {
        const d = (() => { try { return GetDialogState_(ctx, s.id); } catch { return undefined; } })();
        return {
          id: s.id,
          name: s.name,
          status: s.status,
          exit_code: s.exit_code,
          dialog: d ? { request_id: d.request_id, kind: d.kind } : null,
          auq_deadline_at: s.dispatch_meta?.auq_deadline_at ?? null,
          auq_auto_reply: s.dispatch_meta?.auq_auto_reply ?? true,
          last_event_at: s.dispatch_meta?.last_event_at ?? null,
          // 2026-12-21: steer 回执面 —— 主会话核对 ok:true 的 steer 是否被消费:
          // last_steer_at 之后 last_running_at / last_event_at 有前进 = 已跑起来。
          ...(s.dispatch_meta?.command ? {command:s.dispatch_meta.command} : {}),
          last_steer_at: s.dispatch_meta?.last_steer_at ?? null,
          last_running_at: s.last_running_at ?? null,
          summary: ChildSummary_(ctx, s.id),
        };
      });
    Send200(res, { ok: true, children });
  }));

  // ---- steer ----
  router.post("/api/dispatch/steer", Handle((payload, session_id, req, res) => {
    if (!OwnChild_(ctx, session_id, payload.child_id)) {
      return Send403(res, "not_your_child");
    }
    const r = registry().Steer(session_id, payload.child_id, payload.message);
    if (r.ok) return Send200(res, r);
    return Send200(res, r); // child_not_alive / invalid_message —— 业务语义,非 HTTP 错误
  }));

  // ---- reply (AUQ 代答) ----
  //
  // 不变式(issue #77)：要么真的把答案写进子会话 PTY，要么明确 ok:false。
  // 旧实现把未校验的 response 直接丢进翻译表（字符串 index → 空 ops）却回
  // ok:true，主会话以为答完、子会话永久挂起（实测 6h51m）。
  router.post("/api/dispatch/reply", Handle((payload, session_id, req, res) => {
    const child_id = payload.child_id;
    if (!OwnChild_(ctx, session_id, child_id)) {
      return Send403(res, "not_your_child");
    }
    // 一条路径（dispatch-registry ReplyDialog 与助手代答同用）：request_id 匹配、集中校验与键序表、deadline 重臂。
    Send200(res, registry().ReplyDialog(child_id, payload.request_id, payload.response));
  }));
}
