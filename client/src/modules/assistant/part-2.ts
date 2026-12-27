// sessionDae/client/src/modules/assistant/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：assistant — 智能伙伴（Standby）：代理面板、记忆、日程、审批、请求、通知、配对与桌面宠物。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { ApiAssistantSetting_lp, Helper_304_mf } from "./part-1.ts";
import { Assistant_1225_nJ } from "./part-3.ts";
import { Helper_1198_TK } from "../i18n/part-1.ts";
import { Icon_1038Icon } from "../icons/part-2.ts";
import { Nodes_214_B } from "../nodes/part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_1011_TL, Helper_1014_tR, Helper_1015_nR, Helper_1036_rz, Helper_1195_bK, Helper_1199_EK, Helper_1202_nq, Helper_1207_cq, Helper_1208_lq, Helper_1217_xq, Helper_1218_Sq, Helper_1219_Cq, Helper_1221_Tq, Helper_1222_Eq, ProjectDelete_CK, ProjectDelete_SK, ProjectDelete_wK, Util_1189_mK, Util_1201_tq, Util_1204_aq, Util_1204_iq, Util_1210_dq } from "../shared/part-4.ts";
import { Helper_682_uS, useSessionStore } from "../store/part-1.ts";
import { Helper_1012_EL, Helper_1013_eR, Helper_1016_rR, Transcript_1035_nz, Transcript_1035_tz } from "../transcript/part-3.ts";

// ── FunctionDeclaration · Helper_1021_lR
function Helper_1021_lR(e) {
  let t = e.status === `running`,
    n = Helper_1012_EL(e.status, e.events),
    r = Helper_1013_eR(e.events, e.agent_events),
    i = t && r.length > 0,
    a = {
      ...e.memory,
      est_baselines: new Map(e.memory.est_baselines)
    };
  if (e.output_tokens !== a.last_ot) {
    a.last_ot = e.output_tokens;
    for (let e of r) a.est_baselines.set(e.message_id, e.chars);
  } else for (let e of r) a.est_baselines.has(e.message_id) || a.est_baselines.set(e.message_id, 0);
  let o = t && r.length > 0 ? r.reduce((e, t) => e + Math.max(0, Math.round((t.chars - (a.est_baselines.get(t.message_id) ?? 0)) / 4)), 0) : 0,
    s = (e.output_tokens ?? 0) + o,
    c = (e.input_tokens ?? 0) + (e.cache_read ?? 0) + (e.cache_creation ?? 0),
    l = function (e, t) {
      let n = Helper_1011_TL(e);
      return n === void 0 ? null : t - n.time;
    }(e.events, e.now_ms);
  return {
    state: {
      phase: n,
      up: t ? Helper_1014_tR(e.displayed_up, c, e.reduced_motion) : c,
      down: t ? Helper_1014_tR(e.displayed_down, s, e.reduced_motion) : s,
      down_streaming: i,
      elapsed_ms: e.status === `running` && l !== null && l >= 3e4 ? l : null,
      stalled: (n === `down` || i) && Helper_1016_rR(r, e.now_ms),
      reduced_motion: e.reduced_motion
    },
    memory: a
  };
}

// ── FunctionDeclaration · Helper_1037_iz
export function Helper_1037_iz(e) {
  let t = Nodes_214_B(t => t.events_.get(e)),
    n = Nodes_214_B(t => t.agent_events_.get(e)),
    r = n ? Array.from(n.values()) : Transcript_1035_nz,
    i = useSessionStore(t => t.sessions.find(t => t.id === e) ?? null),
    a = Icon_1038Icon(),
    [, o] = React.useState(0),
    s = React.useRef({
      est_baselines: new Map()
    }),
    c = React.useRef(Helper_1015_nR(i?.outputTokens ?? null)),
    l = React.useRef(Helper_1015_nR(Helper_1036_rz(i)));
  React.useEffect(() => {
    if (i?.status !== `running`) return;
    let e = setInterval(() => o(e => e + 1), 50);
    return () => clearInterval(e);
  }, [i?.status]);
  let d = Math.max(c.current, Helper_1015_nR(i?.outputTokens ?? null)),
    f = Math.max(l.current, Helper_1015_nR(Helper_1036_rz(i))),
    {
      state: p,
      memory: m
    } = Helper_1021_lR({
      status: i?.status,
      events: t ?? Transcript_1035_tz,
      agent_events: r,
      input_tokens: i?.inputTokens,
      cache_read: i?.cacheRead,
      cache_creation: i?.cacheCreation,
      output_tokens: i?.outputTokens,
      displayed_up: f,
      displayed_down: d,
      now_ms: Date.now(),
      reduced_motion: a,
      memory: s.current
    });
  return s.current = m, c.current = p.down, l.current = p.up, p;
}

// ── VariableDeclaration · RetryCancel_
export function RetryCancel_(e) {
  return RetryCancel_aK.has(e);
}

// ── VariableDeclaration · RetryCancel_2
export function RetryCancel_2(e) {
  return RetryCancel_tK[e] ?? e;
}

// ── VariableDeclaration · RetryCancel_3
export function RetryCancel_3(e) {
  return RetryCancel_nK[e] ?? e;
}

// ── VariableDeclaration · RetryCancel_4
export function RetryCancel_4(e) {
  return RetryCancel_rK[e] ?? e;
}

// ── VariableDeclaration · RetryCancel_5
function RetryCancel_5(e) {
  if (e == null) return ``;
  let t = new Date(e);
  return Number.isNaN(t.getTime()) ? `` : `${String(t.getHours()).padStart(2, `0`)}:${String(t.getMinutes()).padStart(2, `0`)}`;
}

// ── VariableDeclaration · RetryCancel_eK, RetryCancel_tK, RetryCancel_nK, RetryCancel_rK, RetryCancel_iK, RetryCancel_aK, RetryCancel_dK, RetryCancel_fK
export var RetryCancel_eK = {
    shell: {
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`,
      background: DESIGN_TOKENS.surface_pearl,
      borderRadius: 8,
      margin: 2,
      border: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      gap: 12,
      padding: `8px 12px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      flexShrink: 0,
      background: DESIGN_TOKENS.canvas_parchment
    },
    back_btn: {
      padding: `4px 12px`,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 6,
      color: DESIGN_TOKENS.primary,
      fontSize: 13,
      cursor: `pointer`,
      flexShrink: 0
    },
    file_name: {
      fontSize: 13,
      fontWeight: 600,
      color: DESIGN_TOKENS.ink,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      flex: `1 1 auto`,
      minWidth: 0
    },
    scope_hint: {
      fontSize: 11,
      color: DESIGN_TOKENS.ink_muted_48,
      flexShrink: 0,
      fontStyle: `italic`
    },
    body: {
      flex: 1,
      overflow: `auto`,
      padding: `12px 16px`,
      background: DESIGN_TOKENS.surface_tile
    },
    pre: {
      margin: 0,
      padding: 0,
      fontFamily: `'SF Mono', ui-monospace, Menlo, monospace`,
      fontSize: 13,
      lineHeight: 1.5,
      color: DESIGN_TOKENS.ink,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      userSelect: `text`
    },
    message: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 13,
      padding: 24,
      textAlign: `center`
    },
    error_box: {
      display: `flex`,
      flexDirection: `column`,
      alignItems: `flex-start`,
      gap: 12,
      padding: 24,
      color: DESIGN_TOKENS.error
    },
    error_text: {
      fontSize: 13
    },
    retry_btn: {
      padding: `4px 12px`,
      background: DESIGN_TOKENS.error,
      color: DESIGN_TOKENS.on_primary,
      border: `none`,
      borderRadius: 6,
      fontSize: 12,
      cursor: `pointer`
    }
  },
  RetryCancel_tK = {
    received: `已收到`,
    clarifying: `等你回答`,
    queued: `排队中`,
    dispatching: `派发中`,
    dispatched: `执行中`,
    delivering: `交付中`,
    cancelling: `取消中`,
    held: `等你决定`,
    done: `已完成`,
    declined: `已婉拒`,
    cancelled: `已取消`,
    failed: `失败`,
    stalled: `已停滞`
  },
  RetryCancel_nK = {
    dispatch: `派发审批`,
    redispatch: `重新派发`,
    escalation: `任务升级`,
    quota: `额度`,
    cancel_task: `取消任务`,
    triage: `分诊`,
    dispatch_failed: `派发失败`,
    deliver_failed: `交付失败`,
    task_stuck: `任务卡住`,
    cancel_failed: `取消失败`,
    foreign_change: `外来改动`,
    confirm_memory: `确认记忆`,
    plan: `计划确认`,
    wi_deliver_failed: `工作项交付失败`,
    follow_up: `接着修改 MR`
  },
  RetryCancel_rK = {
    approve: `批准`,
    reject: `拒绝`,
    return_to_coordinator: `交回智能伙伴处理`,
    decline_request: `婉拒这个需求`,
    end_request: `结束需求`,
    cancel: `取消`,
    keep: `保持`,
    keep_waiting: `继续等待`,
    give_up: `放弃`,
    retry: `重试`,
    redispatch: `重新派发`,
    grant: `增加额度`,
    deny: `不增加`,
    confirm: `确认`,
    discard: `丢弃`,
    revise: `退回修改`,
    decline: `不改`
  },
  RetryCancel_iK = new Set([`received`, `queued`, `dispatching`, `dispatched`, `delivering`, `cancelling`]),
  RetryCancel_aK = new Set([`done`, `declined`, `cancelled`, `failed`, `stalled`]),
  RetryCancel_dK = {
    "hourly-cap": `本小时的唤醒次数已用完`,
    "daily-cap": `今天的唤醒次数已用完`,
    budget: `今天的协调预算已用完`
  },
  RetryCancel_fK = new Set();

// ── FunctionDeclaration · Helper_1188_pK
function Helper_1188_pK(e) {
  return RetryCancel_dK[e] ?? (RetryCancel_fK.has(e) || (RetryCancel_fK.add(e), console.warn(`[assistant-presence] wake_gate reason "${e}" has no GATE_TEXT entry — server/client enum drift?`)), e);
}

// ── FunctionDeclaration · SessionDelete_2
export function SessionDelete_2(e, t, n, r = Date.now(), i = {}) {
  let a = [],
    o = new Map(t.map(e => [e.request_id, e.title]));
  for (let e of n) {
    let t = /_failed$|^task_stuck$|^foreign_change$/.test(e.kind);
    a.push({
      key: `approval:${e.approval_id}`,
      priority: +!!t,
      kind: `approval`,
      request_id: e.request_id ?? null,
      approval_id: e.approval_id,
      title: e.request_id == null ? `智能伙伴` : o.get(e.request_id) ?? e.request_id,
      detail: `${RetryCancel_3(e.kind)}：请选择处理方式`,
      at: e.opened_at
    });
  }
  for (let e of t) {
    e.state === `clarifying` ? a.push({
      key: `clarifying:${e.request_id}`,
      priority: 0,
      kind: `clarifying`,
      request_id: e.request_id,
      title: e.title,
      detail: `智能伙伴在等你回答`,
      at: e.last_state_at
    }) : e.state === `failed` && a.push({
      key: `failed:${e.request_id}`,
      priority: 1,
      kind: `failed`,
      request_id: e.request_id,
      title: e.title,
      detail: `执行失败`,
      at: e.last_state_at
    });
    for (let t of e.work_items_attention ?? []) a.push({
      key: `wi:${t.work_item_id}:${t.kind}`,
      priority: Util_1189_mK[t.kind] ?? 2,
      kind: `work_item`,
      request_id: e.request_id,
      session_id: t.session_id,
      title: `${e.title} · 工作项 ${t.seq}`,
      detail: `${t.title}：${t.detail}`,
      at: t.at
    });
    e.retry_after != null && !RetryCancel_(e.state) && a.push({
      key: `retry:${e.request_id}`,
      priority: 3,
      kind: `retry`,
      request_id: e.request_id,
      title: e.title,
      detail: `临时出错，${RetryCancel_5(e.retry_after)} 后自动重试`,
      at: e.last_state_at
    });
  }
  if (e != null) {
    let t = e.state.egress?.token ?? null;
    if (t?.state === `rejected`) a.push({
      key: `egress:rejected`,
      priority: 1,
      kind: `egress`,
      request_id: null,
      title: `GitLab 令牌失效`,
      detail: `交付已暂停：用 standby-cli egress 换一枚新令牌后会自动继续`,
      at: t.at
    });else if (t?.expires_at != null) {
      let n = e.state.egress?.warn_ms ?? 6048e5,
        i = Date.parse(t.expires_at) - r;
      Number.isFinite(i) && i <= n && a.push({
        key: `egress:expiring`,
        priority: 2,
        kind: `egress`,
        request_id: null,
        title: `GitLab 令牌快到期`,
        detail: i <= 0 ? `已于 ${t.expires_at.slice(0, 10)} 到期，请换新` : `将在 ${t.expires_at.slice(0, 10)} 到期，请提前换新`,
        at: null
      });
    }
    let n = e.state.work_items;
    if (n?.capped === !0) {
      let e = e => typeof e == `number` && Number.isFinite(e),
        t = e(n.spend_today_usd) ? `$${n.spend_today_usd.toFixed(2)}` : `金额未知`,
        r = e(n.cap_usd) ? `$${n.cap_usd}` : `?`;
      a.push({
        key: `spend:capped`,
        priority: 2,
        kind: `spend`,
        request_id: null,
        title: `今日工作项花费已到上限`,
        detail: `已花 ${t} / 上限 ${r}：新的工作项会话明天（UTC）再开`,
        at: null
      });
    }
    for (let t of e.state.schedule_skips ?? []) a.push({
      key: `schedule-skip:${t.schedule_id}:${t.slot}`,
      priority: 2,
      kind: `schedule`,
      request_id: null,
      title: `定时任务被跳过`,
      detail: `今天的定时任务触发次数已到上限，${t.schedule_id} 在 ${RetryCancel_5(t.slot)} 没有执行`,
      at: t.slot
    });
    for (let t of e.state.suggestions ?? []) a.push({
      key: `suggestion:${t.suggestion_id}`,
      priority: 0,
      kind: `suggestion`,
      request_id: null,
      suggestion_id: t.suggestion_id,
      suggestion_url: t.url,
      title: `建议：${t.project}#${t.iid} ${t.title}`,
      detail: `这个 issue 指派给了你${t.author_name ? `（${t.author_name} 创建）` : ``}，要交给智能伙伴吗？`,
      at: t.at
    });
    let o = e.state.memory;
    o?.latest_added_at != null && (i.memory_seen_at == null || o.latest_added_at > i.memory_seen_at) && a.push({
      key: `memory:${o.latest_added_at}`,
      priority: 3,
      kind: `memory`,
      request_id: null,
      title: `智能伙伴记下了新的记忆`,
      detail: `看看记得对不对：可以修改、删除，或退回到之前的版本`,
      at: o.latest_added_at
    }), e.state.fault != null && a.push({
      key: `fault`,
      priority: 1,
      kind: `fault`,
      request_id: null,
      title: `智能伙伴故障`,
      detail: `服务进入只读故障状态，需要处理`,
      at: null
    });
    let s = e.state.wake_gate;
    s != null && (s.reason === `paused` && s.pause === `quota` ? a.push({
      key: `gate:paused:quota`,
      priority: 0,
      kind: `paused`,
      request_id: null,
      title: `智能伙伴已暂停`,
      detail: `额度用尽，需要你提高额度后才会继续`,
      at: null
    }) : s.reason === `paused` ? a.push({
      key: `gate:paused:${s.pause ?? ``}`,
      priority: 2,
      kind: `gate`,
      request_id: null,
      title: `智能伙伴暂时暂停`,
      detail: s.until == null ? `环境出错，等待恢复` : `环境出错，${RetryCancel_5(s.until)} 自动重试`,
      at: null
    }) : a.push({
      key: `gate:${s.reason}`,
      priority: 2,
      kind: `gate`,
      request_id: null,
      title: `唤醒受限`,
      detail: `${Helper_1188_pK(s.reason)}${s.until == null ? `` : `，${RetryCancel_5(s.until)} 恢复`}`,
      at: null
    }));
  }
  return a.sort((e, t) => e.priority - t.priority || String(e.at ?? ``).localeCompare(String(t.at ?? ``)));
}

// ── FunctionDeclaration · AssistantTask_
export function AssistantTask_(e, t) {
  let n = e.body ?? {},
    r = (typeof n.title == `string` ? n.title : null) ?? t(e.request_id) ?? ``,
    i = typeof n.act == `string` ? n.act : e.kind;
  switch (i) {
    case `dispatched`:
      return `已派出去执行：${r}`;
    case `task_finished`:
      return `任务结束：${r}`;
    case `delivered`:
      return `已交付：${r}${typeof n.mr_url == `string` ? `（${n.mr_url}）` : ``}`;
    case `approval`:
      return `有一项需要你决定：${r}`;
    case `approval_remind`:
      return `提醒：还有待你决定的事项${r ? `：${r}` : ``}`;
    case `promise_overdue`:
      return `智能伙伴承诺的事情逾期了：${r}`;
    default:
      return typeof n.text == `string` ? n.text : `${i}${r ? `：${r}` : ``}`;
  }
}

// ── FunctionDeclaration · RetryAssistant_
export function RetryAssistant_(e, t, n, r, i = !0) {
  if (e == null || !i || RetryCancel_(t.state)) return null;
  let a = e.state.current_wake,
    o = Helper_1195_bK(a);
  if (o != null && Array.isArray(a?.requests) && a.requests.includes(t.request_id)) return r - o > 9e5 ? {
    kind: `stale`,
    since_ms: o
  } : {
    kind: `thinking`,
    since_ms: o
  };
  let s = n == null || n === `person_message` || n === `review_comment`;
  if (t.state !== `received` || !s) return null;
  let c = e.state.wake_gate;
  return e.state.paused != null || c?.reason === `paused` ? {
    kind: `waiting`,
    reason: `智能伙伴已暂停`
  } : c != null && RetryCancel_dK[c.reason] != null ? {
    kind: `waiting`,
    reason: `${Helper_1188_pK(c.reason)}${c.until == null ? `` : `，${RetryCancel_5(c.until)} 后恢复`}`
  } : t.retry_after == null ? {
    kind: `waiting`,
    reason: null
  } : {
    kind: `waiting`,
    reason: `上次没跑成，${RetryCancel_5(t.retry_after)} 重试`
  };
}

// ── FunctionDeclaration · AssistantPairing_2
function AssistantPairing_2(e, t, n = ``) {
  return e.status === 401 || e.status === 403 ? `这台浏览器还没有和智能伙伴配对，不能${t}` : `${n}${e.error}`;
}

// ── FunctionDeclaration · Input11
export function Input11({
  agent: e,
  can_write: t,
  on_close: n
}) {
  let [r, i] = React.useState(null),
    [a, o] = React.useState(null),
    [s, c] = React.useState(!1),
    [l, d] = React.useState(!1),
    [f, m] = React.useState(null),
    [h, g] = React.useState(null),
    [_, v] = React.useState(null),
    [y, b] = React.useState(e);
  y !== e && (b(e), i(null), o(null), c(!1), m(null), g(null), v(null));
  let x = React.useRef(null);
  React.useEffect(() => {
    let t = new ProjectDelete_SK(() => ApiAssistantSetting_lp.Memory(e), e => {
      `data` in e && i(e.data ?? null), `error` in e && o(e.error ?? null), `note` in e && v(e.note ?? null), `busy` in e && c(e.busy ?? !1);
    });
    return x.current = t, t.Load(), () => {
      t.Dispose(), x.current === t && (x.current = null);
    };
  }, [e]);
  let S = async (e, t) => (await x.current?.Write(t, t => AssistantPairing_2(t, `修改记忆`, `${e}失败：`)))?.ok === !0,
    C = Helper_1199_EK(r),
    w = r == null ? [] : Helper_1198_TK(r.entries, l);
  return jsxRuntime.jsxs(`div`, {
    style: Util_1201_tq.panel,
    children: [jsxRuntime.jsxs(`div`, {
      style: Util_1201_tq.head,
      children: [jsxRuntime.jsxs(`span`, {
        style: Util_1201_tq.title,
        children: [`记忆`, r == null ? `` : `（版本 ${r.version}，${r.entries.filter(e => e.state === `active` || e.state === `unconfirmed`).length} 条在用）`]
      }), jsxRuntime.jsxs(`label`, {
        style: Util_1201_tq.check,
        children: [jsxRuntime.jsx(`input`, {
          type: `checkbox`,
          checked: l,
          onChange: e => d(e.target.checked)
        }), ` 显示已失效和已删除的`]
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Util_1201_tq.btn,
        onClick: n,
        children: `关闭`
      })]
    }), jsxRuntime.jsx(`div`, {
      style: Util_1201_tq.hint,
      children: `这些是智能伙伴从对话里自己记下、以后会参考的内容。记错的可以改掉或删掉；整体改坏了可以退回到之前的版本。`
    }), a != null && jsxRuntime.jsx(`div`, {
      style: Util_1201_tq.error,
      children: a
    }), _ != null && jsxRuntime.jsx(`div`, {
      style: Util_1201_tq.note,
      children: _
    }), r == null && a == null && jsxRuntime.jsx(`div`, {
      style: Util_1201_tq.muted,
      children: `读取中…`
    }), r != null && w.length === 0 && jsxRuntime.jsx(`div`, {
      style: Util_1201_tq.muted,
      children: l ? `还没有任何记忆。` : `没有在用的记忆。`
    }), w.map(n => jsxRuntime.jsxs(`div`, {
      style: {
        ...Util_1201_tq.row,
        opacity: n.state === `active` || n.state === `unconfirmed` ? 1 : .6
      },
      children: [jsxRuntime.jsxs(`div`, {
        style: Util_1201_tq.meta,
        children: [jsxRuntime.jsx(`span`, {
          style: Util_1201_tq.chip,
          children: ProjectDelete_CK[n.type] ?? n.type
        }), jsxRuntime.jsx(`span`, {
          style: Util_1201_tq.chip,
          children: ProjectDelete_wK[n.state] ?? n.state
        }), n.added_at != null && jsxRuntime.jsxs(`span`, {
          children: [`记于 `, n.added_at.slice(0, 16).replace(`T`, ` `)]
        }), n.last_used != null && jsxRuntime.jsxs(`span`, {
          children: [`· 最近用于 `, n.last_used.slice(0, 10)]
        })]
      }), f?.id === n.entry_id ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsx(`textarea`, {
          style: Util_1201_tq.textarea,
          value: f.text,
          onChange: e => m({
            id: n.entry_id,
            text: e.target.value
          }),
          rows: 4
        }), jsxRuntime.jsxs(`div`, {
          style: Util_1201_tq.actions,
          children: [jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--primary`,
            style: Util_1201_tq.btn,
            disabled: s || f.text.trim() === ``,
            onClick: async () => {
              (await S(`保存`, () => ApiAssistantSetting_lp.EditMemory(e, n.entry_id, f.text))) && m(null);
            },
            children: `保存`
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--secondary`,
            style: Util_1201_tq.btn,
            onClick: () => m(null),
            children: `取消`
          })]
        })]
      }) : jsxRuntime.jsx(`div`, {
        style: Util_1201_tq.text,
        children: n.text ?? `（内容读不到）`
      }), t && f?.id !== n.entry_id && n.state !== `deleted` && jsxRuntime.jsxs(`div`, {
        style: Util_1201_tq.actions,
        children: [jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: Util_1201_tq.btn,
          disabled: s,
          onClick: () => m({
            id: n.entry_id,
            text: n.text ?? ``
          }),
          children: `修改`
        }), n.state !== `expired` && jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: Util_1201_tq.btn,
          disabled: s,
          onClick: () => void S(`设为失效`, () => ApiAssistantSetting_lp.ExpireMemory(e, n.entry_id)),
          children: `设为失效`
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: Util_1201_tq.btn,
          disabled: s,
          onClick: () => {
            globalThis.confirm?.(`删除这条记忆？之后可以通过「退回到版本」找回。`) !== !1 && S(`删除`, () => ApiAssistantSetting_lp.DeleteMemory(e, n.entry_id));
          },
          children: `删除`
        })]
      })]
    }, n.entry_id)), t && C.length > 0 && jsxRuntime.jsxs(`div`, {
      style: Util_1201_tq.rollback,
      children: [jsxRuntime.jsx(`span`, {
        children: `退回到版本`
      }), jsxRuntime.jsxs(`select`, {
        value: h ?? ``,
        onChange: e => g(e.target.value === `` ? null : Number(e.target.value)),
        style: Util_1201_tq.select,
        children: [jsxRuntime.jsx(`option`, {
          value: ``,
          children: `选择版本`
        }), C.map(e => jsxRuntime.jsxs(`option`, {
          value: e,
          children: [`版本 `, e]
        }, e))]
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Util_1201_tq.btn,
        disabled: s || h == null,
        onClick: async () => {
          if (h == null || globalThis.confirm?.(`把记忆整体退回到版本 ${h}？之后新增的会被删除，之后改过的会恢复成当时的样子。`) === !1) return;
          let t = await x.current?.Write(() => ApiAssistantSetting_lp.RollbackMemory(e, h), e => AssistantPairing_2(e, `修改记忆`, `退回失败：`));
          t?.ok && v(`已退回到版本 ${h}：恢复 ${t.value.restored} 条，删除 ${t.value.deleted} 条。`), g(null);
        },
        children: `退回`
      })]
    }), !t && jsxRuntime.jsx(`div`, {
      style: Util_1201_tq.muted,
      children: `这台浏览器还没有和智能伙伴配对：只能查看，不能修改。`
    })]
  });
}

// ── FunctionDeclaration · Input12
export function Input12({
  on_close: e
}) {
  let [t] = React.useState(() => Helper_304_mf()),
    [n, r] = React.useState(t.current),
    [i, a] = React.useState(Helper_1202_nq()),
    [o, s] = React.useState(!1),
    c = async (e, n) => {
      if (n && typeof Notification < `u` && Notification.permission === "default") {
        s(!0);
        try {
          a(await Notification.requestPermission());
        } catch {
          a(Helper_1202_nq());
        } finally {
          s(!1);
        }
      }
      r(t.set(e, n));
    };
  return jsxRuntime.jsxs(`div`, {
    style: Util_1204_iq.card,
    children: [jsxRuntime.jsxs(`div`, {
      style: Util_1204_iq.head,
      children: [jsxRuntime.jsx(`span`, {
        style: Util_1204_iq.title,
        children: `浏览器通知`
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Util_1204_iq.btn,
        onClick: e,
        children: `关闭`
      })]
    }), jsxRuntime.jsxs(`label`, {
      style: Util_1204_iq.row,
      children: [jsxRuntime.jsx(`input`, {
        type: `checkbox`,
        checked: n.needs_you,
        disabled: o,
        onChange: e => void c(`needs_you`, e.target.checked)
      }), ` 需要你时推送（审批、提问）`]
    }), jsxRuntime.jsxs(`label`, {
      style: Util_1204_iq.row,
      children: [jsxRuntime.jsx(`input`, {
        type: `checkbox`,
        checked: n.failures,
        disabled: o,
        onChange: e => void c(`failures`, e.target.checked)
      }), ` 失败时推送`]
    }), jsxRuntime.jsx(`div`, {
      style: Util_1204_iq.hint,
      children: `只在这个页面不在前台时推送，标签页标题上也会显示待处理的数量；完成类消息不推送。设置只对这台浏览器有效。`
    }), i === `denied` && jsxRuntime.jsx(`div`, {
      style: Util_1204_iq.warn,
      children: `浏览器已禁止这个网站的通知，请在浏览器的网站设置里允许后再开。`
    }), i === `unsupported` && jsxRuntime.jsx(`div`, {
      style: Util_1204_iq.warn,
      children: `这个浏览器不支持网页通知；标签页标题上的数量仍会显示。`
    })]
  });
}

// ── FunctionDeclaration · Input13
export function Input13({
  agent: e,
  can_write: t,
  on_close: n,
  on_open_request: r
}) {
  let [i, a] = React.useState(null),
    [o, s] = React.useState(null),
    [c, l] = React.useState(!1),
    [d, f] = React.useState(Util_1204_aq[0].cron),
    [m, h] = React.useState(``),
    [g, _] = React.useState(``),
    [v, y] = React.useState(e);
  v !== e && (y(e), a(null), s(null), l(!1));
  let b = React.useRef(null);
  React.useEffect(() => {
    let t = new ProjectDelete_SK(() => ApiAssistantSetting_lp.Schedules(e), e => {
      `data` in e && a(e.data ?? null), `error` in e && s(e.error ?? null), `busy` in e && l(e.busy ?? !1);
    });
    return b.current = t, t.Load(), () => {
      t.Dispose(), b.current === t && (b.current = null);
    };
  }, [e]);
  let x = async e => (await b.current?.Write(e, e => AssistantPairing_2(e, `修改定时任务`)))?.ok === !0;
  return jsxRuntime.jsxs(`div`, {
    style: Util_1210_dq.panel,
    children: [jsxRuntime.jsxs(`div`, {
      style: Util_1210_dq.head,
      children: [jsxRuntime.jsxs(`span`, {
        style: Util_1210_dq.title,
        children: [`定时任务`, i == null ? `` : `（时区 ${i.timezone}，今天已触发 ${i.today.count} / ${i.max_per_day} 次）`]
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Util_1210_dq.btn,
        onClick: n,
        children: `关闭`
      })]
    }), jsxRuntime.jsx(`div`, {
      style: Util_1210_dq.hint,
      children: `下次、上次的时间按本机时间显示。到点时智能伙伴会收到一件你交代的事，按平常的流程处理（花费计入每日预算）。两次触发至少间隔 1 小时；服务停机错过的，恢复后只补最近一次。`
    }), o != null && jsxRuntime.jsx(`div`, {
      style: Util_1210_dq.error,
      children: o
    }), i != null && i.schedules.length === 0 && jsxRuntime.jsx(`div`, {
      style: Util_1210_dq.muted,
      children: `还没有定时任务。`
    }), i?.schedules.map(n => jsxRuntime.jsxs(`div`, {
      style: {
        ...Util_1210_dq.row,
        opacity: n.paused ? .6 : 1
      },
      children: [jsxRuntime.jsxs(`div`, {
        style: Util_1210_dq.meta,
        children: [jsxRuntime.jsx(`span`, {
          style: Util_1210_dq.chip,
          children: Helper_1207_cq(n.cron)
        }), n.paused ? jsxRuntime.jsx(`span`, {
          style: Util_1210_dq.chip,
          children: `已暂停`
        }) : jsxRuntime.jsxs(`span`, {
          children: [`下次 `, Helper_1208_lq(n.next_at)]
        }), jsxRuntime.jsxs(`span`, {
          children: [`· 上次 `, Helper_1208_lq(n.last_fired_at)]
        }), n.repo != null && jsxRuntime.jsxs(`span`, {
          children: [`· 仓库 `, n.repo]
        }), n.last_request_id != null && jsxRuntime.jsx(`a`, {
          href: `#`,
          onClick: e => {
            e.preventDefault(), r(n.last_request_id);
          },
          children: `查看上次那件事`
        })]
      }), jsxRuntime.jsx(`div`, {
        style: Util_1210_dq.text,
        children: n.text
      }), t && jsxRuntime.jsxs(`div`, {
        style: Util_1210_dq.actions,
        children: [jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: Util_1210_dq.btn,
          disabled: c,
          onClick: () => void x(() => ApiAssistantSetting_lp.ChangeSchedule(e, n.id, {
            paused: !n.paused
          })),
          children: n.paused ? `恢复` : `暂停`
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: Util_1210_dq.btn,
          disabled: c,
          onClick: () => {
            globalThis.confirm?.(`删除这个定时任务？`) !== !1 && x(() => ApiAssistantSetting_lp.DeleteSchedule(e, n.id));
          },
          children: `删除`
        })]
      })]
    }, n.id)), t ? jsxRuntime.jsxs(`div`, {
      style: Util_1210_dq.add,
      children: [jsxRuntime.jsx(`div`, {
        style: Util_1210_dq.add_title,
        children: `新建定时任务`
      }), jsxRuntime.jsx(`div`, {
        style: Util_1210_dq.actions,
        children: Util_1204_aq.map(e => jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: {
            ...Util_1210_dq.btn,
            ...(d === e.cron ? Util_1210_dq.btn_on : {})
          },
          onClick: () => f(e.cron),
          children: e.label
        }, e.cron))
      }), jsxRuntime.jsxs(`label`, {
        style: Util_1210_dq.field,
        children: [`时间规则（cron，5 段：分 时 日 月 周）`, jsxRuntime.jsx(`input`, {
          style: Util_1210_dq.input,
          value: d,
          onChange: e => f(e.target.value),
          placeholder: `0 9 * * 1-5`
        })]
      }), jsxRuntime.jsxs(`label`, {
        style: Util_1210_dq.field,
        children: [`要做的事（第一行作为标题）`, jsxRuntime.jsx(`textarea`, {
          style: Util_1210_dq.input,
          rows: 3,
          value: m,
          onChange: e => h(e.target.value),
          placeholder: `汇总昨天各仓库的进展，列出需要我处理的事`
        })]
      }), (i?.repos?.length ?? 0) > 0 && jsxRuntime.jsxs(`label`, {
        style: Util_1210_dq.field,
        children: [`仓库（可选）`, jsxRuntime.jsxs(`select`, {
          style: Util_1210_dq.input,
          value: g,
          onChange: e => _(e.target.value),
          children: [jsxRuntime.jsx(`option`, {
            value: ``,
            children: `不指定`
          }), i.repos.map(e => jsxRuntime.jsx(`option`, {
            value: e,
            children: e
          }, e))]
        })]
      }), jsxRuntime.jsx(`div`, {
        style: Util_1210_dq.actions,
        children: jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--primary`,
          style: Util_1210_dq.btn,
          disabled: c || m.trim() === `` || d.trim() === ``,
          onClick: async () => {
            (await x(() => ApiAssistantSetting_lp.AddSchedule(e, {
              cron: d.trim(),
              text: m.trim(),
              ...(g === `` ? {} : {
                repo: g
              })
            }))) && h(``);
          },
          children: `添加`
        })
      })]
    }) : jsxRuntime.jsx(`div`, {
      style: Util_1210_dq.muted,
      children: `这台浏览器还没有和智能伙伴配对：只能查看，不能修改。`
    })]
  });
}

// ── FunctionDeclaration · AssistantPairing_3
export function AssistantPairing_3(e) {
  return e.status === 403 ? `请先把浏览器和这个节点上的智能伙伴配对，才能在桌面显示它的伙伴` : e.status === 409 ? `这台电脑没有安装桌面伙伴程序` : `桌面伙伴没有启动：${e.error}`;
}

// ── FunctionDeclaration · ConfirmAssistantView
export function ConfirmAssistantView({
  a: e,
  busy: t,
  on_decide: n
}) {
  let [r, i] = React.useState(!1),
    [a, o] = React.useState(``),
    s = e.plan;
  if (s == null) return null;
  let c = e.options.filter(e => e !== `revise`);
  return jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_nJ.card,
    children: [jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_nJ.head,
      children: [jsxRuntime.jsx(`span`, {
        style: Assistant_1225_nJ.title,
        children: `计划确认`
      }), jsxRuntime.jsx(`span`, {
        style: Assistant_1225_nJ.muted,
        children: `批准后才会开工；每项完成后以你的名义开 Draft MR`
      })]
    }), s.summary != null && jsxRuntime.jsx(`div`, {
      style: Assistant_1225_nJ.summary,
      children: s.summary.text
    }), jsxRuntime.jsx(`ol`, {
      style: Assistant_1225_nJ.items,
      children: s.items.map(e => jsxRuntime.jsxs(`li`, {
        style: Assistant_1225_nJ.item,
        children: [jsxRuntime.jsxs(`div`, {
          style: Assistant_1225_nJ.item_title,
          children: [e.title, jsxRuntime.jsx(`span`, {
            style: Assistant_1225_nJ.repo,
            children: e.repo
          }), e.create_issue && jsxRuntime.jsx(`span`, {
            style: Assistant_1225_nJ.tag,
            children: `会开 issue`
          })]
        }), e.mr_title != null && jsxRuntime.jsxs(`div`, {
          style: Assistant_1225_nJ.muted,
          children: [`MR：`, e.mr_title]
        }), e.brief != null && jsxRuntime.jsxs(`details`, {
          children: [jsxRuntime.jsx(`summary`, {
            style: Assistant_1225_nJ.brief_toggle,
            children: `说明`
          }), jsxRuntime.jsxs(`div`, {
            style: Assistant_1225_nJ.brief,
            children: [e.brief.text, e.brief.truncated ? `…` : ``]
          })]
        })]
      }, e.work_item_id))
    }), r ? jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_nJ.revise,
      children: [jsxRuntime.jsx(`textarea`, {
        style: Assistant_1225_nJ.textarea,
        value: a,
        maxLength: 500,
        placeholder: `哪里要改？（可不填）`,
        onChange: e => o(e.target.value)
      }), jsxRuntime.jsxs(`div`, {
        style: Assistant_1225_nJ.choices,
        children: [jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--primary`,
          style: Assistant_1225_nJ.btn,
          disabled: t,
          onClick: () => {
            Promise.resolve(n(e.approval_id, `revise`, Helper_1219_Cq(`revise`, a))).then(e => {
              e !== !1 && (i(!1), o(``));
            });
          },
          children: `退回给智能伙伴`
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: Assistant_1225_nJ.btn,
          disabled: t,
          onClick: () => i(!1),
          children: `算了`
        })]
      })]
    }) : jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_nJ.choices,
      children: [c.map(r => jsxRuntime.jsx(`button`, {
        className: r === `approve` ? `sessionDae-btn sessionDae-btn--primary` : `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_nJ.btn,
        disabled: t,
        onClick: () => n(e.approval_id, r),
        children: RetryCancel_4(r)
      }, r)), e.options.includes(`revise`) && jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_nJ.btn,
        disabled: t,
        onClick: () => i(!0),
        children: RetryCancel_4(`revise`)
      })]
    })]
  });
}

// ── FunctionDeclaration · SessionOpenView
export function SessionOpenView({
  items: e,
  approvals: t = []
}) {
  let n = useSessionStore(e => e.sessions),
    r = Helper_1221_Tq(e.filter(e => e.state !== `proposed`));
  return r.length === 0 ? null : jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_nJ.block,
    children: [jsxRuntime.jsx(`div`, {
      style: Assistant_1225_nJ.title,
      children: `工作项`
    }), r.map(e => {
      let r = Helper_1218_Sq(e.state);
      return jsxRuntime.jsxs(`div`, {
        style: {
          ...Assistant_1225_nJ.wi_row,
          opacity: r && e.state !== `delivered` ? .6 : 1
        },
        children: [jsxRuntime.jsx(`span`, {
          style: Assistant_1225_nJ.wi_state,
          children: Helper_1217_xq(e, t)
        }), jsxRuntime.jsx(`span`, {
          style: Assistant_1225_nJ.wi_title,
          children: e.title
        }), jsxRuntime.jsx(`span`, {
          style: Assistant_1225_nJ.repo,
          children: e.repo
        }), e.reason != null && r && jsxRuntime.jsx(`span`, {
          style: Assistant_1225_nJ.muted,
          children: e.reason
        }), e.branch != null && jsxRuntime.jsx(`span`, {
          style: Assistant_1225_nJ.muted,
          children: e.branch
        }), (() => {
          let t = e.session_id == null ? void 0 : n.find(t => t.id === e.session_id);
          return t == null ? null : jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--secondary`,
            style: Assistant_1225_nJ.btn,
            onClick: () => Helper_682_uS(t),
            children: `打开会话`
          });
        })(), e.deliverable != null && (() => {
          let t = Helper_1222_Eq(e.deliverable.mr_url);
          return t == null ? jsxRuntime.jsxs(`span`, {
            style: Assistant_1225_nJ.muted,
            children: [`Draft MR !`, e.deliverable.mr_iid]
          }) : jsxRuntime.jsxs(`a`, {
            href: t,
            target: `_blank`,
            rel: `noreferrer`,
            style: Assistant_1225_nJ.link,
            children: [`Draft MR !`, e.deliverable.mr_iid]
          });
        })(), e.deliverable?.issue_url != null && (() => {
          let t = Helper_1222_Eq(e.deliverable.issue_url);
          return t == null ? jsxRuntime.jsxs(`span`, {
            style: Assistant_1225_nJ.muted,
            children: [`issue #`, e.deliverable.issue_iid]
          }) : jsxRuntime.jsxs(`a`, {
            href: t,
            target: `_blank`,
            rel: `noreferrer`,
            style: Assistant_1225_nJ.link,
            children: [`issue #`, e.deliverable.issue_iid]
          });
        })(), e.report != null && jsxRuntime.jsxs(`div`, {
          style: Assistant_1225_nJ.report,
          children: [e.report.summary, e.report.needs_owner.length > 0 ? `（需要你决定：${e.report.needs_owner.join(`；`)}）` : ``]
        })]
      }, e.work_item_id);
    })]
  });
}
