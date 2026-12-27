// sessionDae/client/src/modules/assistant/part-3.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：assistant — 智能伙伴（Standby）：代理面板、记忆、日程、审批、请求、通知、配对与桌面宠物。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { ThinkingDotStyle_ } from "../shared/part-6.ts";
import { ApiAssistantSetting_lp, Assistant_2, Helper_306_gf, Helper_312_Cf, Helper_332_xp, Helper_333_Sp, Helper_334_Cp, Input2, SessionFile_2, StandbyMemorySeen_, useAssistantStore } from "./part-1.ts";
import { AssistantPairing_3, AssistantTask_, ConfirmAssistantView, Input11, Input12, Input13, RetryAssistant_, RetryCancel_, RetryCancel_2, RetryCancel_3, RetryCancel_4, SessionDelete_2, SessionOpenView } from "./part-2.ts";
import { Assistant_659_S7 } from "./part-4.ts";
import { useAuthStore } from "../auth/part-1.ts";
import { Helper_1233_uJ } from "../auth/part-2.ts";
import { ModelPicker } from "../composer/part-2.ts";
import { Helper_1236_pJ } from "../composer/part-7.ts";
import { Helper_235_nl } from "../i18n/part-1.ts";
import { Icon } from "../icons/part-1.ts";
import { Icon_1235Icon, WithItView, WithNameView6, WithTitleView } from "../icons/part-3.ts";
import { GetCurrentNodeId_ } from "../nodes/part-1.ts";
import { Helper_1214_gq, Node_ } from "../nodes/part-2.ts";
import { SessionSettingsView } from "../settings/part-1.ts";
import { Helper_310_bf, Helper_53_it } from "../shared/part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_752_fT, Helper_760_bT, Helper_761_xT, Helper_763_CT, Helper_764_wT } from "../shared/part-3.ts";
import { Helper_1215_q, Helper_1220_wq, Helper_1222_Eq, Util_1242_bJ, Util_1242_yJ, Util_1258_fY, Util_1258_pY } from "../shared/part-4.ts";
import { Helper_682_uS, useModelsStore, useSessionStore } from "../store/part-1.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { MessageClamp_oA, MessageClamp_pN } from "../transcript/part-2.ts";
import { BubbleRoot } from "../transcript/part-4.ts";

// ── VariableDeclaration · Assistant_1225_nJ, Assistant_1225_Q
export var Assistant_1225_nJ = {
    card: {
      border: `1px solid ${DESIGN_TOKENS.warning}`,
      borderRadius: 10,
      padding: 10,
      margin: `8px 0`,
      background: DESIGN_TOKENS.surface_tile,
      display: `flex`,
      flexDirection: `column`,
      gap: 8
    },
    head: {
      display: `flex`,
      alignItems: `baseline`,
      gap: 8,
      flexWrap: `wrap`
    },
    title: {
      fontSize: 13,
      fontWeight: 650
    },
    muted: {
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48
    },
    summary: {
      fontSize: 13,
      whiteSpace: `pre-wrap`,
      overflowWrap: `anywhere`
    },
    items: {
      margin: 0,
      paddingLeft: 20,
      display: `flex`,
      flexDirection: `column`,
      gap: 6
    },
    item: {
      fontSize: 13
    },
    item_title: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      flexWrap: `wrap`,
      fontWeight: 550
    },
    repo: {
      fontSize: 11,
      padding: `0 6px`,
      borderRadius: 999,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      color: DESIGN_TOKENS.ink_muted_48,
      lineHeight: 1.5
    },
    tag: {
      fontSize: 11,
      padding: `0 6px`,
      borderRadius: 999,
      border: `1px solid ${DESIGN_TOKENS.info}`,
      color: DESIGN_TOKENS.info,
      lineHeight: 1.5
    },
    brief_toggle: {
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48,
      cursor: `pointer`
    },
    brief: {
      fontSize: 12.5,
      whiteSpace: `pre-wrap`,
      overflowWrap: `anywhere`,
      padding: `4px 0 0`
    },
    revise: {
      display: `flex`,
      flexDirection: `column`,
      gap: 6
    },
    textarea: {
      resize: `vertical`,
      minHeight: 48,
      fontSize: 13,
      padding: 6,
      borderRadius: 6,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      background: DESIGN_TOKENS.canvas,
      color: DESIGN_TOKENS.ink
    },
    choices: {
      display: `flex`,
      gap: 6,
      flexWrap: `wrap`
    },
    btn: {
      padding: `3px 10px`,
      fontSize: 12
    },
    block: {
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 10,
      padding: 8,
      margin: `8px 0`,
      display: `flex`,
      flexDirection: `column`,
      gap: 4
    },
    wi_row: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      flexWrap: `wrap`,
      fontSize: 12.5
    },
    wi_state: {
      fontSize: 11,
      padding: `0 6px`,
      borderRadius: 999,
      background: DESIGN_TOKENS.tint,
      lineHeight: 1.6
    },
    wi_title: {
      fontWeight: 550,
      minWidth: 0,
      overflowWrap: `anywhere`
    },
    link: {
      fontSize: 12,
      color: DESIGN_TOKENS.info
    },
    report: {
      flexBasis: `100%`,
      fontSize: 12.5,
      whiteSpace: `pre-wrap`,
      overflowWrap: `anywhere`,
      color: DESIGN_TOKENS.ink,
      paddingLeft: 4
    }
  },
  Assistant_1225_Q = {
    review: {
      margin: `6px 0`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderLeft: `3px solid ${DESIGN_TOKENS.ink_muted_48}`,
      borderRadius: 8,
      background: DESIGN_TOKENS.surface_pearl,
      padding: `6px 10px`
    },
    review_head: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      flexWrap: `wrap`,
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48,
      marginBottom: 4
    },
    review_body: {
      fontSize: 13.5,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    shell: {
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`,
      background: UI_THEME_TOKENS.background,
      color: DESIGN_TOKENS.ink,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      padding: 12,
      gap: 10
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      gap: 10,
      flexWrap: `wrap`
    },
    header_title: {
      display: `inline-flex`,
      alignItems: `center`,
      gap: 6,
      fontSize: 15,
      fontWeight: 650
    },
    body: {
      flex: 1,
      display: `flex`,
      gap: 12,
      overflow: `hidden`,
      minHeight: 0
    },
    body_mobile: {
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      gap: 10,
      overflowY: `auto`
    },
    right: {
      flex: 1,
      display: `flex`,
      minWidth: 0
    },
    section_head: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      padding: `8px 10px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.divider_soft}`
    },
    section_title: {
      fontSize: 13,
      fontWeight: 650
    },
    section_body: {
      padding: 8,
      display: `flex`,
      flexDirection: `column`,
      gap: 6
    },
    muted: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48
    },
    error: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.error,
      padding: `4px 2px`
    },
    small_btn: {
      padding: `3px 8px`,
      fontSize: 12,
      display: `inline-flex`,
      alignItems: `center`,
      gap: 4
    },
    att_row: {
      padding: `6px 8px`,
      borderRadius: 8,
      background: DESIGN_TOKENS.surface_tile,
      display: `flex`,
      flexDirection: `column`,
      gap: 6
    },
    att_title: {
      fontSize: 13,
      fontWeight: 600
    },
    att_detail: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48
    },
    choices: {
      display: `flex`,
      gap: 6,
      flexWrap: `wrap`
    },
    req_row: {
      textAlign: `left`,
      padding: `7px 9px`,
      borderRadius: 8,
      border: `1px solid transparent`,
      background: `transparent`,
      cursor: `pointer`,
      display: `flex`,
      flexDirection: `column`,
      gap: 4,
      color: DESIGN_TOKENS.ink
    },
    req_row_active: {
      background: DESIGN_TOKENS.tint,
      borderColor: DESIGN_TOKENS.tint_border
    },
    req_title: {
      fontSize: 13,
      fontWeight: 550,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    req_meta: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      flexWrap: `wrap`
    },
    chip: {
      fontSize: 11,
      padding: `1px 6px`,
      borderRadius: 999,
      border: `1px solid`,
      lineHeight: 1.5
    },
    chip_warn: {
      fontSize: 11,
      padding: `1px 6px`,
      borderRadius: 999,
      border: `1px solid ${DESIGN_TOKENS.warning}`,
      color: DESIGN_TOKENS.warning,
      lineHeight: 1.5
    },
    time: {
      fontSize: 11,
      color: DESIGN_TOKENS.ink_muted_48
    },
    notice: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      fontSize: 12.5,
      cursor: `pointer`,
      padding: `2px 2px`
    },
    dot: {
      width: 7,
      height: 7,
      borderRadius: 999,
      background: DESIGN_TOKENS.info,
      flex: `none`
    },
    thread: {
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 12,
      overflow: `hidden`,
      minWidth: 0,
      background: UI_THEME_TOKENS.background
    },
    thread_head: {
      padding: `8px 12px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.divider_soft}`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      gap: 8,
      flexWrap: `wrap`
    },
    thread_title: {
      fontSize: 14,
      fontWeight: 650
    },
    thread_body: {
      flex: 1,
      overflowY: `auto`,
      padding: `8px 12px`,
      minHeight: 120
    },
    system_line: {
      fontSize: 11.5,
      color: DESIGN_TOKENS.ink_muted_48,
      textAlign: `center`,
      margin: `6px 0`
    },
    identity: {
      display: `flex`,
      alignItems: `center`,
      gap: UI_THEME_TOKENS.spacing,
      margin: `${UI_THEME_TOKENS.spacing}px 0 ${UI_THEME_TOKENS.spacing / 2}px`
    },
    identity_mark: {
      width: 20,
      height: 20,
      borderRadius: 6,
      background: `var(--sessionDae-btn-bg)`,
      color: `var(--sessionDae-btn-ink)`,
      display: `inline-grid`,
      placeItems: `center`,
      flexShrink: 0
    },
    identity_name: {
      fontSize: UI_THEME_TOKENS.fontSize - 2.5,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontWeight: 500
    },
    identity_ask: {
      fontSize: 11,
      color: DESIGN_TOKENS.warning,
      border: `1px solid ${DESIGN_TOKENS.warning}`,
      borderRadius: 999,
      padding: `0 6px`,
      lineHeight: 1.5
    },
    identity_time: {
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    activity: {
      display: `flex`,
      alignItems: `center`,
      gap: UI_THEME_TOKENS.spacing / 2,
      margin: `${UI_THEME_TOKENS.spacing}px 0`,
      fontSize: 12.5,
      color: BUBBLE_COLOR_TOKENS.thinkingDim
    },
    activity_dot: {
      width: 7,
      height: 7,
      borderRadius: `50%`,
      background: BUBBLE_COLOR_TOKENS.thinkingAccent,
      display: `inline-block`,
      flexShrink: 0
    },
    activity_meta: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 12,
      color: BUBBLE_COLOR_TOKENS.thinkingDim
    },
    model_chip: {
      position: `relative`,
      flexShrink: 1,
      minWidth: 120,
      maxWidth: 280
    },
    composer: {
      borderTop: `1px solid ${DESIGN_TOKENS.divider_soft}`,
      padding: 8,
      display: `flex`,
      gap: 8,
      alignItems: `flex-end`
    },
    textarea: {
      flex: 1,
      resize: `vertical`,
      minHeight: 56,
      fontSize: 13.5,
      padding: 8,
      borderRadius: 8,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      background: DESIGN_TOKENS.canvas,
      color: DESIGN_TOKENS.ink,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi
    },
    send_btn: {
      padding: `8px 14px`,
      fontSize: 13
    },
    pairing: {
      border: `1px solid`,
      borderRadius: 10,
      padding: 10,
      background: DESIGN_TOKENS.surface_tile
    },
    pair_line: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48,
      padding: `2px 2px`
    },
    pair_steps: {
      margin: `8px 0 0`,
      paddingLeft: 20,
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      fontSize: 13
    },
    pair_cmd: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      marginTop: 4,
      flexWrap: `wrap`
    },
    pair_code: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 12.5,
      padding: `3px 8px`,
      borderRadius: 6,
      background: DESIGN_TOKENS.canvas,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      overflowWrap: `anywhere`
    },
    pair_hint: {
      display: `block`,
      fontSize: 11.5,
      color: DESIGN_TOKENS.ink_muted_48,
      marginTop: 3
    },
    pair_notice: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      border: `1px solid`,
      borderRadius: 10,
      padding: `8px 10px`,
      background: DESIGN_TOKENS.surface_tile,
      fontSize: 13
    },
    input: {
      flex: 1,
      padding: `5px 8px`,
      fontSize: 13,
      borderRadius: 6,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      background: DESIGN_TOKENS.canvas,
      color: DESIGN_TOKENS.ink
    },
    select: {
      padding: `3px 6px`,
      fontSize: 12,
      borderRadius: 6,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      background: DESIGN_TOKENS.canvas,
      color: DESIGN_TOKENS.ink
    }
  };

// ── FunctionDeclaration · SessionOpenView2
function SessionOpenView2({
  item: e,
  approval: t,
  busy: n,
  on_open: r,
  on_decide: i,
  on_suggestion: a
}) {
  let o = e.priority === 0 ? DESIGN_TOKENS.warning : e.priority === 1 ? DESIGN_TOKENS.error : DESIGN_TOKENS.ink_muted_48,
    s = useSessionStore(t => e.session_id == null ? null : t.sessions.find(t => t.id === e.session_id) ?? null),
    c = Helper_1222_Eq(e.suggestion_url);
  return jsxRuntime.jsxs(`div`, {
    style: {
      ...Assistant_1225_Q.att_row,
      borderLeft: `3px solid ${o}`
    },
    children: [jsxRuntime.jsxs(`div`, {
      style: {
        cursor: e.request_id == null ? `default` : `pointer`
      },
      onClick: r,
      children: [jsxRuntime.jsx(`div`, {
        style: Assistant_1225_Q.att_title,
        children: e.title
      }), jsxRuntime.jsx(`div`, {
        style: Assistant_1225_Q.att_detail,
        children: e.detail
      })]
    }), s != null && jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.choices,
      children: jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => Helper_682_uS(s),
        children: `打开会话`
      })
    }), e.kind === `suggestion` && e.suggestion_id != null && jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.choices,
      children: [jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        disabled: n,
        onClick: () => a?.(e.suggestion_id, `accept`),
        children: `交给智能伙伴`
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        disabled: n,
        onClick: () => a?.(e.suggestion_id, `dismiss`),
        children: `忽略`
      }), c != null && jsxRuntime.jsx(`a`, {
        href: c,
        target: `_blank`,
        rel: `noreferrer`,
        style: {
          fontSize: 12,
          alignSelf: `center`
        },
        children: `查看 issue`
      })]
    }), t != null && Helper_1220_wq(t) && jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.choices,
      children: jsxRuntime.jsxs(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: r,
        children: [`查看计划（`, t.plan?.items.length ?? 0, ` 项）`]
      })
    }), t != null && !Helper_1220_wq(t) && jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.choices,
      children: t.options.map(e => jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        disabled: n,
        onClick: () => i(t.approval_id, e),
        children: RetryCancel_4(e)
      }, e))
    })]
  });
}

// ── FunctionDeclaration · WithAView
function WithAView({
  a: e,
  busy: t,
  on_decide: n
}) {
  let r = Helper_1222_Eq(e.follow_up?.mr_url);
  return jsxRuntime.jsxs(`div`, {
    style: {
      ...Assistant_1225_Q.att_row,
      borderLeft: `3px solid ${DESIGN_TOKENS.warning}`,
      margin: `8px 0`
    },
    children: [jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.att_detail,
      children: [`这件事需要你决定（`, RetryCancel_3(e.kind), `）`]
    }), e.follow_up != null && jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.review_body,
      children: [`工作项 ${e.follow_up.seq ?? `?`}「${e.follow_up.title ?? ``}」要在已交付的 MR 上接着改${e.follow_up.ci ? `（修复流水线，已超过自动修复次数）` : ``}：
${e.follow_up.message?.text ?? `（内容读不到）`}`, r != null && jsxRuntime.jsx(`div`, {
        children: jsxRuntime.jsx(`a`, {
          href: r,
          target: `_blank`,
          rel: `noreferrer`,
          children: `查看 MR`
        })
      })]
    }), jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.choices,
      children: e.options.map(r => jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        disabled: t,
        onClick: () => n(e.approval_id, r),
        children: RetryCancel_4(r)
      }, r))
    })]
  });
}

// ── FunctionDeclaration · WithStateView2
function WithStateView2({
  state: e
}) {
  let t = e === `clarifying` || e === `held` ? DESIGN_TOKENS.warning : e === `failed` || e === `stalled` ? DESIGN_TOKENS.error : e === `done` ? DESIGN_TOKENS.success : RetryCancel_(e) ? DESIGN_TOKENS.ink_muted_48 : DESIGN_TOKENS.info;
  return jsxRuntime.jsx(`span`, {
    style: {
      ...Assistant_1225_Q.chip,
      color: t,
      borderColor: t
    },
    children: RetryCancel_2(e)
  });
}

// ── FunctionDeclaration · FileDeleteView
function FileDeleteView({
  faulted: e
}) {
  return e.length === 0 ? null : jsxRuntime.jsx(`div`, {
    style: {
      ...Assistant_1225_Q.pair_notice,
      borderColor: DESIGN_TOKENS.error,
      flexDirection: `column`,
      alignItems: `stretch`
    },
    role: `status`,
    children: e.map(e => jsxRuntime.jsxs(`div`, {
      style: {
        fontSize: 12.5,
        lineHeight: 1.6
      },
      children: [jsxRuntime.jsxs(`b`, {
        children: [`智能伙伴 `, e.name, ` 出了故障，没有加载`]
      }), `：`, e.fault?.reason ?? `原因未知`, jsxRuntime.jsxs(`div`, {
        style: {
          color: DESIGN_TOKENS.ink_muted_48
        },
        children: [`处理：在节点上看 `, jsxRuntime.jsxs(`code`, {
          children: [`standby/`, e.name, `/fault.json`]
        }), ` 里的原因，修好后删除这个文件并重启服务。它的记录和对话都还在，修好后会回来。`]
      })]
    }, e.name))
  });
}

// ── FunctionDeclaration · BubbleRoot2
function BubbleRoot2({
  agent: e,
  mobile: t
}) {
  let n = useAssistantStore(),
    r = useAuthStore(e => e.login),
    [i, a] = React.useState(``),
    o = n.detail,
    s = n.selected_request_id,
    c = o != null && RetryCancel_(o.request.state),
    l = React.useRef(null),
    d = Icon_1235Icon(o != null && e?.state.current_wake != null),
    f = o == null ? null : n.requests.find(e => e.request_id === o.request.request_id) ?? o.request,
    m = o == null || o.thread.length === 0 ? null : o.thread[o.thread.length - 1].kind,
    h = f == null ? null : RetryAssistant_(e, f, m, d, n.reachable),
    st = n.stream,
    live = st != null && o != null && s != null && typeof st.text == `string` && st.text !== `` && (st.agent == null || e == null || st.agent === e.name) && (st.request_id == null || st.request_id === o.request.request_id) && !(Array.isArray(o.thread) ? o.thread : []).some(x => (x.kind === `coordinator_reply` || x.kind === `clarification_asked`) && Date.parse(x.ts ?? 0) >= st.at - 2000) ? st : null,
    g = `${o?.request.request_id ?? ``}:${o?.thread.length ?? 0}:${h?.kind ?? ``}:${st?.text?.length ?? 0}`,
    _ = React.useRef({
      request_id: null,
      length: 0
    }),
    v = React.useRef(!0);
  React.useEffect(() => {
    let e = {
        request_id: o?.request.request_id ?? null,
        length: o?.thread.length ?? 0
      },
      t = function (e, t, n, r) {
        return t.request_id !== e.request_id || n ? !0 : t.length > e.length && r === `person_message`;
      }(_.current, e, v.current, m);
    _.current = e;
    let n = l.current;
    n != null && (t || live != null) && (n.scrollTop = n.scrollHeight);
  }, [g]);
  let y = async () => {
      (s == null ? await n.Submit(i) : await n.Send(i)) && a(``);
    },
    b = o?.thread,
    x = o?.request.requirement?.text ?? null,
    S = o?.request.opened_at ?? ``,
    C = React.useMemo(() => b == null ? [] : Helper_1236_pJ(x, S, b), [b, x, S]);
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-bubble-root`,
    style: Assistant_1225_Q.thread,
    children: [jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.thread_head,
      children: s == null ? jsxRuntime.jsx(`span`, {
        style: Assistant_1225_Q.thread_title,
        children: `交给智能伙伴一件新的事情`
      }) : o == null ? jsxRuntime.jsx(`span`, {
        style: Assistant_1225_Q.muted,
        children: `加载中…`
      }) : jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsx(`span`, {
          style: Assistant_1225_Q.thread_title,
          children: o.request.title
        }), jsxRuntime.jsxs(`span`, {
          style: Assistant_1225_Q.req_meta,
          children: [jsxRuntime.jsx(WithStateView2, {
            state: o.request.state
          }), o.request.task_stopping === !0 && jsxRuntime.jsx(`span`, {
            style: Assistant_1225_Q.chip_warn,
            children: `任务停止中`
          }), !c && jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--secondary`,
            style: Assistant_1225_Q.small_btn,
            disabled: n.busy,
            onClick: () => void n.Withdraw(o.request.request_id),
            children: `撤回`
          })]
        })]
      })
    }), jsxRuntime.jsx(`div`, {
      ref: l,
      style: t ? {
        ...Assistant_1225_Q.thread_body,
        padding: `8px 8px`
      } : Assistant_1225_Q.thread_body,
      onScroll: () => {
        var e;
        v.current = (e = l.current) == null || e.scrollHeight - e.scrollTop - e.clientHeight <= 48;
      },
      children: s == null ? jsxRuntime.jsx(`div`, {
        style: Assistant_1225_Q.muted,
        children: function (e) {
          let t = Helper_1233_uJ(e);
          return t === `` ? `嗨！我是您的智能伙伴，可以帮您分担手头的事务。` : `嗨，${t}！我是您的智能伙伴，可以帮您分担手头的事务。`;
        }(r)
      }) : o == null ? null : jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [C.map(n => n.kind === `user` ? jsxRuntime.jsx(MessageClamp_oA, {
          item: n.item,
          mobile: t
        }, n.item.key) : n.kind === `review` ? jsxRuntime.jsx(WithItView, {
          it: n
        }, n.key) : jsxRuntime.jsxs(`div`, {
          children: [n.show_identity && jsxRuntime.jsx(WithNameView6, {
            name: e?.name ?? `智能伙伴`,
            time: n.item.time,
            ask: n.ask
          }), jsxRuntime.jsx(MessageClamp_pN, {
            item: n.item,
            mobile: t
          })]
        }, n.item.key)), live != null && jsxRuntime.jsxs(`div`, {
          children: [jsxRuntime.jsx(WithNameView6, {
            name: e?.name ?? `智能伙伴`,
            time: live.at,
            ask: !1
          }), jsxRuntime.jsx(MessageClamp_pN, {
            item: {
              kind: `assistant`,
              key: `live`,
              text: live.text,
              thinking: ``,
              truncated: !1,
              time: live.at
            },
            mobile: t
          })]
        }, `live`), o.work_items != null && jsxRuntime.jsx(SessionOpenView, {
          items: o.work_items,
          approvals: o.approvals
        }), o.approvals.map(e => Helper_1220_wq(e) ? jsxRuntime.jsx(ConfirmAssistantView, {
          a: e,
          busy: n.busy,
          on_decide: (e, t, r) => n.Decide(e, t, r)
        }, e.approval_id) : jsxRuntime.jsx(WithAView, {
          a: e,
          busy: n.busy,
          on_decide: (e, t) => void n.Decide(e, t)
        }, e.approval_id)), h != null && live == null && jsxRuntime.jsx(ThinkingAssistantView, {
          activity: h,
          now_ms: d
        })]
      })
    }), n.write_error != null && jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.error,
      children: n.write_error
    }), !c && jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.composer,
      children: [jsxRuntime.jsx(`textarea`, {
        value: i,
        onChange: e => a(e.target.value),
        onKeyDown: e => {
          Helper_1215_q({
            ...e,
            isComposing: e.nativeEvent.isComposing,
            keyCode: e.nativeEvent.keyCode
          }) && (e.preventDefault(), n.busy || i.trim() === `` || y());
        },
        placeholder: s == null ? `发送消息` : `回复智能伙伴…（Enter 发送，Shift+Enter 换行）`,
        style: t ? {
          ...Assistant_1225_Q.textarea,
          fontSize: 16
        } : Assistant_1225_Q.textarea,
        rows: 3
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--primary`,
        style: Assistant_1225_Q.send_btn,
        disabled: n.busy || i.trim() === ``,
        onClick: () => void y(),
        children: `发送`
      })]
    })]
  });
}

// ── FunctionDeclaration · ThinkingAssistantView
function ThinkingAssistantView({
  activity: e,
  now_ms: t
}) {
  return e.kind === `thinking` ? jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.activity,
    role: `status`,
    "aria-live": `polite`,
    children: [jsxRuntime.jsx(`style`, {
      children: ThinkingDotStyle_
    }), jsxRuntime.jsx(`span`, {
      className: `AssistantThinkingDot_`,
      style: Assistant_1225_Q.activity_dot
    }), jsxRuntime.jsx(`span`, {
      children: `智能伙伴正在思考…`
    }), e.since_ms != null && jsxRuntime.jsx(`span`, {
      style: Assistant_1225_Q.activity_meta,
      children: function (e) {
        let t = Math.max(0, Math.floor(e / 1e3));
        return t < 60 ? `${t}s` : `${Math.floor(t / 60)}m ${String(t % 60).padStart(2, `0`)}s`;
      }(t - e.since_ms)
    })]
  }) : e.kind === `stale` ? jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.activity,
    role: `status`,
    children: [jsxRuntime.jsx(`span`, {
      style: {
        ...Assistant_1225_Q.activity_dot,
        background: DESIGN_TOKENS.warning
      }
    }), jsxRuntime.jsx(`span`, {
      children: `这次思考已超过预期时长，等待服务端收尾…`
    })]
  }) : jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.activity,
    role: `status`,
    children: [jsxRuntime.jsx(`span`, {
      style: {
        ...Assistant_1225_Q.activity_dot,
        background: BUBBLE_COLOR_TOKENS.timestamp
      }
    }), jsxRuntime.jsx(`span`, {
      children: e.reason ?? `已收到，等待智能伙伴接手…`
    })]
  });
}

// ── FunctionDeclaration · StandbyModelOptions_
// 智能伙伴的模型不能是 CLI 别名（sonnet/opus/haiku/…）或带 [1M] 上下文标记的条目：服务端 ValidateAgentConfig
// 会以 "model must name a model, not the CLI's alias" 拒绝，所以选择器里不列出这些项（当前值仍保留）。
function StandbyModelOptions_(e, t) {
  let n = new Set([`sonnet`, `opus`, `haiku`, `best`, `opusplan`, `default`]);
  return Helper_760_bT(e.filter(e => {
    let r = String(e?.id ?? ``);
    return r !== `` && !n.has(r.toLowerCase()) && !/\[1m\]$/i.test(r);
  }), t);
}

// ── FunctionDeclaration · ReadStandbyRecentModels_
// 智能伙伴模型选择器的「最近使用」列表（localStorage，与普通会话的 fc.models.<provider>.recent.v2 同格式）。
function ReadStandbyRecentModels_() {
  try {
    let e = JSON.parse(globalThis.localStorage?.getItem(`sessionDae.models.standby.recent.v2`) || `[]`);
    return Array.isArray(e) ? e.filter(e => typeof e == `string`) : [];
  } catch {
    return [];
  }
}

// ── FunctionDeclaration · ModelAssistantView
function ModelAssistantView({
  agent: e,
  can_write: t,
  busy: n,
  on_change: r
}) {
  let i = useModelsStore(e => e.models),
    a = React.useMemo(() => Helper_235_nl(i), [i]),
    o = Helper_761_xT(a, e.model),
    s = StandbyModelOptions_(a, e.model),
    c = e.runner_model_pinned === !0 && e.runner_model != null,
    l = t ? c ? `智能伙伴本身固定用 ${e.runner_model}（服务端配置），这里切换只影响派发的任务` : `${o.tooltip} · 切换后下一次回复即生效` : `${o.tooltip}（切换模型需要先配对：粘贴主人令牌）`;
  let [u, d] = React.useState(ReadStandbyRecentModels_),
    v = n2 => {
      let i = Helper_763_CT(s, [n2, ...u]);
      try { globalThis.localStorage?.setItem(`sessionDae.models.standby.recent.v2`, JSON.stringify(i)); } catch {}
      d(i), n2 !== e.model && r(n2);
    };
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-chip`,
    style: Assistant_1225_Q.model_chip,
    title: l,
    children: [jsxRuntime.jsx(`span`, {
      "aria-hidden": `true`,
      className: `sessionDae-chip__glyph`,
      children: jsxRuntime.jsx(Icon, {
        name: `cube`,
        size: 12
      })
    }), jsxRuntime.jsx(`span`, {
      "aria-hidden": `true`,
      className: `sessionDae-chip__name`,
      children: Helper_764_wT(o.label || `Model`)
    }), o.context_label && jsxRuntime.jsx(`span`, {
      "aria-hidden": `true`,
      className: `sessionDae-chip__meta`,
      children: o.context_label
    }), c && jsxRuntime.jsxs(`span`, {
      "aria-hidden": `true`,
      className: `sessionDae-chip__meta`,
      children: [`智能伙伴: `, e.runner_model]
    }), !t && jsxRuntime.jsx(`span`, {
      "aria-hidden": `true`,
      className: `sessionDae-chip__meta`,
      children: `未配对`
    }), jsxRuntime.jsx(`span`, {
      "aria-hidden": `true`,
      className: `sessionDae-chip__chev`,
      children: jsxRuntime.jsx(Icon, {
        name: `chevron-down`,
        size: 11
      })
    }), jsxRuntime.jsx(ModelPicker, {
      options: s,
      current: e.model,
      recent: u,
      disabled: n,
      choose: v
    })]
  });
}

// ── FunctionDeclaration · Input14
function Input14({
  agent: e,
  check: t,
  needs: n,
  on_save: r,
  on_recheck: i
}) {
  let [a, o] = React.useState(``),
    [s, c] = React.useState(!1),
    [l, d] = React.useState(!1),
    [f, m] = React.useState(!1),
    h = React.useRef(null);
  React.useEffect(() => () => {
    h.current != null && clearTimeout(h.current);
  }, []);
  let g = `node server/standby-cli.mjs pair --agent ${e}`;
  if (t === `owner` && !n) return null;
  if ((t == null || t === `checking`) && !n) return jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.pair_line,
    role: `status`,
    children: [jsxRuntime.jsx(`style`, {
      children: ThinkingDotStyle_
    }), jsxRuntime.jsx(`span`, {
      className: `AssistantThinkingDot_`,
      style: {
        ...Assistant_1225_Q.activity_dot,
        background: BUBBLE_COLOR_TOKENS.timestamp
      }
    }), `正在确认这个浏览器和智能伙伴 `, e, ` 的配对…`]
  });
  if (t === `unreachable` && !n) return jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.pair_line,
    role: `status`,
    children: [jsxRuntime.jsx(`span`, {
      style: {
        color: DESIGN_TOKENS.warning
      },
      children: `暂时连不上节点，没能确认这个浏览器的配对。`
    }), jsxRuntime.jsx(`button`, {
      className: `sessionDae-btn sessionDae-btn--secondary`,
      style: Assistant_1225_Q.small_btn,
      onClick: i,
      children: `重新检查`
    })]
  });
  if (s && !n) return jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.pair_line,
    children: [jsxRuntime.jsxs(`span`, {
      children: [`只读模式 · 这个浏览器还没有和智能伙伴 `, e, ` 配对`]
    }), jsxRuntime.jsx(`button`, {
      className: `sessionDae-btn sessionDae-btn--secondary`,
      style: Assistant_1225_Q.small_btn,
      onClick: () => c(!1),
      children: `配对步骤`
    })]
  });
  let _ = t === `stale`,
    v = async () => {
      m(!0);
      let e = await r(a);
      m(!1), e && o(``);
    };
  return jsxRuntime.jsxs(`div`, {
    style: {
      ...Assistant_1225_Q.pairing,
      borderColor: n || _ ? DESIGN_TOKENS.warning : DESIGN_TOKENS.hairline
    },
    children: [jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.att_title,
      children: _ ? `这个浏览器保存的令牌已失效（智能伙伴 ${e} 的令牌被重置过）` : `这个浏览器还没有和智能伙伴 ${e} 配对`
    }), jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.att_detail,
      children: `现在是只读：可以查看；交事情、回复、审批、切模型需要先配对。每个浏览器只需配一次，令牌只保存在这个浏览器里（服务端只存它的哈希）。`
    }), jsxRuntime.jsxs(`ol`, {
      style: Assistant_1225_Q.pair_steps,
      children: [jsxRuntime.jsxs(`li`, {
        children: [`在项目目录下运行：`, jsxRuntime.jsxs(`div`, {
          style: Assistant_1225_Q.pair_cmd,
          children: [jsxRuntime.jsx(`code`, {
            style: Assistant_1225_Q.pair_code,
            children: g
          }), jsxRuntime.jsxs(`button`, {
            className: `sessionDae-btn sessionDae-btn--secondary`,
            style: Assistant_1225_Q.small_btn,
            onClick: () => void Helper_53_it(g).then(e => {
              d(e), e && (h.current != null && clearTimeout(h.current), h.current = setTimeout(() => d(!1), 1500));
            }),
            children: [jsxRuntime.jsx(Icon, {
              name: l ? `check` : `copy`,
              size: 12
            }), ` `, l ? `已复制` : `复制`]
          })]
        }), jsxRuntime.jsx(`span`, {
          style: Assistant_1225_Q.pair_hint,
          children: `会换一个新令牌，之前配对过的浏览器需要重新配对。`
        })]
      }), jsxRuntime.jsx(`li`, {
        children: `在浏览器里打开命令打印的链接，自动完成配对。`
      }), jsxRuntime.jsxs(`li`, {
        children: [`或者把命令打印的令牌粘贴到这里：`, jsxRuntime.jsxs(`div`, {
          style: {
            display: `flex`,
            gap: 6,
            marginTop: 4
          },
          children: [jsxRuntime.jsx(`input`, {
            type: `password`,
            value: a,
            onChange: e => o(e.target.value),
            onKeyDown: e => {
              Helper_1215_q({
                ...e,
                isComposing: e.nativeEvent.isComposing,
                keyCode: e.nativeEvent.keyCode
              }) && (e.preventDefault(), !f && a.trim() !== `` && v());
            },
            placeholder: `智能伙伴 ${e} 的主人令牌`,
            style: Assistant_1225_Q.input
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--primary`,
            style: Assistant_1225_Q.small_btn,
            disabled: a.trim() === `` || f,
            onClick: () => void v(),
            children: f ? `验证中…` : `配对`
          })]
        })]
      })]
    }), jsxRuntime.jsxs(`div`, {
      style: {
        display: `flex`,
        gap: 6,
        marginTop: 6
      },
      children: [jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: i,
        children: `重新检查`
      }), !n && jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => c(!0),
        children: `先只看`
      })]
    })]
  });
}

// ── FunctionDeclaration · Helper_1243_xJ
function Helper_1243_xJ(e) {
  React.useEffect(() => {
    if (!e) return;
    let t = !1,
      n = () => {
        typeof document < `u` && document.visibilityState !== `visible` || t || (t = !0, useAssistantStore.getState().Refresh().finally(() => {
          t = !1;
        }));
      },
      r = () => {
        t || (typeof document > `u` || document.visibilityState === `visible`) && (t = !0, useAssistantStore.getState().Refresh().then(() => useAssistantStore.getState().VerifyPairing()).finally(() => {
          t = !1;
        }));
      };
    n();
    let i = setInterval(n, Util_1242_yJ);
    return document.addEventListener(`visibilitychange`, r), () => {
      clearInterval(i), document.removeEventListener(`visibilitychange`, r);
    };
  }, [e]);
}

// ── FunctionDeclaration · SessionActiveView
export function SessionActiveView({
  mobile: e = !1
}) {
  let t = useAssistantStore();
  Helper_1243_xJ(!0);
  let [n, r] = React.useState(() => Helper_332_xp().enabled);
  React.useEffect(() => Helper_334_Cp(() => r(Helper_332_xp().enabled)), []);
  let [i, a] = React.useState(!1),
    [o, s] = React.useState(!1),
    [c, l] = React.useState(!1),
    [d, f] = React.useState(() => ({
      agent: t.agent,
      at: Helper_306_gf(t.agent)
    }));
  React.useEffect(() => f({
    agent: t.agent,
    at: Helper_306_gf(t.agent)
  }), [t.agent]);
  let m = function (e, t, n) {
      return e.agent === t ? e.at : n(t);
    }(d, t.agent, Helper_306_gf),
    h = React.useMemo(() => t.agents.find(e => e.name === t.agent) ?? null, [t.agents, t.agent]),
    g = useAssistantStore(e => e.pet_shell),
    _ = GetCurrentNodeId_() ?? ``,
    v = g?.running === !0 && g.shown?.node_id === _ && g.shown.agent === h?.name,
    y = Assistant_2({
      desktop: g?.desktop === !0,
      running: v
    }),
    [b, x] = React.useState(!1),
    [S, C] = React.useState(null),
    w = Helper_1214_gq(t.agent, t.paired, g);
  React.useEffect(() => C(null), [w]);
  let T = React.useRef([]);
  React.useEffect(() => {
    let e = T.current;
    return () => {
      for (let t of e) clearTimeout(t);
    };
  }, []);
  let E = e => {
      T.current.push(setTimeout(() => void useAssistantStore.getState().Refresh(), e));
    },
    D = async () => {
      if (h == null) return;
      let e = h.name;
      x(!0), C(null);
      try {
        let t = await ApiAssistantSetting_lp.PetShell.Show(e, {
          node_id: _,
          owner_token: Helper_312_Cf(e) ?? ``
        });
        t.ok ? E(1500) : useAssistantStore.getState().agent === e && C(AssistantPairing_3(t));
      } finally {
        x(!1);
      }
    },
    O = async () => {
      x(!0), C(null);
      try {
        let e = await ApiAssistantSetting_lp.PetShell.Hide();
        e.ok || C(`伙伴没有隐藏：${e.error}`), E(500);
      } finally {
        x(!1);
      }
    },
    k = React.useMemo(() => SessionDelete_2(h, t.requests, t.approvals, Date.now(), {
      memory_seen_at: m
    }), [h, t.requests, t.approvals, m]),
    A = async (e, n) => {
      if (h == null) return;
      let r = await ApiAssistantSetting_lp.DecideSuggestion(h.name, e, n);
      r.ok || globalThis.alert?.(r.status === 401 || r.status === 403 ? `这台浏览器还没有和智能伙伴配对，不能处理建议` : `处理失败：${r.error}`), await t.Refresh(), r.ok && r.value.request_id && t.SelectRequest(r.value.request_id);
    },
    [j, M] = React.useState(!1),
    N = () => {
      s(!0);
      let e = h?.state.memory?.latest_added_at ?? null;
      h != null && e != null && (function (e, t) {
        try {
          globalThis.localStorage?.setItem(StandbyMemorySeen_(e), t);
        } catch {}
      }(h.name, e), f({
        agent: h.name,
        at: e
      }));
    },
    P = function (e, t) {
      return t == null ? e.length : e.filter(e => e.at > t).length;
    }(t.notices, t.seen_notice_at),
    ee = Helper_310_bf(k),
    F = Node_(h, t.requests, k, P, {
      reachable: t.reachable
    }),
    te = React.useMemo(() => [...t.requests].sort((e, t) => String(t.last_state_at).localeCompare(String(e.last_state_at))), [t.requests]),
    ne = e => e == null ? null : t.requests.find(t => t.request_id === e)?.title ?? null;
  return t.available === !1 ? jsxRuntime.jsx(BubbleRoot, {
    mobile: e,
    on_close: () => t.Close(),
    title: `智能伙伴`,
    children: jsxRuntime.jsx(`div`, {
      style: {
        padding: e ? 4 : 16,
        overflowY: `auto`
      },
      children: jsxRuntime.jsx(SessionSettingsView, {})
    })
  }) : t.available === !0 && t.agents.length === 0 ? jsxRuntime.jsx(BubbleRoot, {
    mobile: e,
    on_close: () => t.Close(),
    title: `智能伙伴`,
    children: jsxRuntime.jsxs(`div`, {
      style: {
        padding: e ? 4 : 16,
        overflowY: `auto`,
        display: `flex`,
        flexDirection: `column`,
        gap: 12
      },
      children: [jsxRuntime.jsx(FileDeleteView, {
        faulted: t.faulted
      }), t.pair_notice != null && jsxRuntime.jsxs(`div`, {
        style: {
          ...Assistant_1225_Q.pair_notice,
          borderColor: t.pair_notice.ok ? DESIGN_TOKENS.success : DESIGN_TOKENS.error
        },
        role: `status`,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            flex: 1,
            color: t.pair_notice.ok ? DESIGN_TOKENS.ink : DESIGN_TOKENS.error,
            overflowWrap: `anywhere`
          },
          children: t.pair_notice.text
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: Assistant_1225_Q.small_btn,
          onClick: () => t.DismissPairNotice(),
          children: `知道了`
        })]
      }), jsxRuntime.jsx(Input2, {
        first: t.faulted.length === 0
      })]
    })
  }) : jsxRuntime.jsxs(BubbleRoot, {
    mobile: e,
    on_close: () => t.Close(),
    title: `智能伙伴`,
    subtitle: h?.name,
    presence: F.label,
    presence_state: F.state,
    actions: jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [h != null && jsxRuntime.jsx(ModelAssistantView, {
        agent: h,
        can_write: t.paired,
        busy: t.busy,
        on_change: e => void t.SetModel(e)
      }), t.agents.length > 1 && jsxRuntime.jsx(`select`, {
        value: t.agent ?? ``,
        onChange: e => t.SelectAgent(e.target.value),
        style: Assistant_1225_Q.select,
        title: `切换伙伴`,
        children: t.agents.map(e => jsxRuntime.jsx(`option`, {
          value: e.name,
          children: e.name
        }, e.name))
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        disabled: b,
        onClick: () => {
          if (y.mode === `desktop`) return void D();
          if (y.mode === `desktop_on`) return void O();
          Helper_333_Sp({
            enabled: !n
          });
        },
        "aria-pressed": y.mode === `desktop_on` ? !0 : y.mode === `page` ? n : void 0,
        children: b ? y.mode === `desktop_on` ? `正在隐藏…` : `正在启动…` : y.mode === `page` && n ? `隐藏伙伴` : y.label
      }), S != null && jsxRuntime.jsx(`span`, {
        style: {
          ...Assistant_1225_Q.muted,
          color: DESIGN_TOKENS.error
        },
        role: `alert`,
        children: S
      }), h != null && jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => o ? s(!1) : N(),
        title: `查看和修改智能伙伴记下的长期记忆`,
        children: `记忆`
      }), h != null && jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => M(e => !e),
        title: `按时间规则自动交给智能伙伴的事`,
        children: `定时任务`
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => l(e => !e),
        title: `浏览器通知设置`,
        children: `通知`
      }), jsxRuntime.jsxs(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => a(e => !e),
        title: `在这个节点上再建一个智能伙伴`,
        children: [jsxRuntime.jsx(Icon, {
          name: `plus`,
          size: 12
        }), ` 新建智能伙伴`]
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => void t.Refresh(),
        title: `刷新`,
        children: jsxRuntime.jsx(Icon, {
          name: `refresh`,
          size: 13
        })
      })]
    }),
    children: [h != null && SessionFile_2(h.state?.sandbox) != null && jsxRuntime.jsx(`div`, {
      style: {
        ...Assistant_1225_Q.pair_notice,
        borderColor: DESIGN_TOKENS.warning
      },
      role: `note`,
      children: jsxRuntime.jsx(`span`, {
        style: {
          flex: 1,
          color: DESIGN_TOKENS.ink
        },
        children: SessionFile_2(h.state?.sandbox)
      })
    }), t.pair_notice != null && jsxRuntime.jsxs(`div`, {
      style: {
        ...Assistant_1225_Q.pair_notice,
        borderColor: t.pair_notice.ok ? DESIGN_TOKENS.success : DESIGN_TOKENS.error
      },
      role: `status`,
      children: [jsxRuntime.jsx(`span`, {
        style: {
          flex: 1,
          color: t.pair_notice.ok ? DESIGN_TOKENS.ink : DESIGN_TOKENS.error
        },
        children: t.pair_notice.text
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: () => t.DismissPairNotice(),
        children: `知道了`
      })]
    }), i && jsxRuntime.jsx(Input2, {
      on_done: () => a(!1)
    }), c && jsxRuntime.jsx(Input12, {
      on_close: () => l(!1)
    }), j && h != null && jsxRuntime.jsx(Input13, {
      agent: h.name,
      can_write: t.paired,
      on_close: () => M(!1),
      on_open_request: e => t.SelectRequest(e)
    }, h.name), o && h != null && jsxRuntime.jsx(Input11, {
      agent: h.name,
      can_write: t.paired,
      on_close: () => s(!1)
    }, h.name), h != null && jsxRuntime.jsx(Input14, {
      agent: h.name,
      check: t.pair_check?.agent === h.name ? t.pair_check.state : null,
      needs: t.needs_pairing,
      on_save: e => t.SavePairing(e),
      on_recheck: () => void t.VerifyPairing()
    }), t.error != null && jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.error,
      children: [`读取失败：`, t.error]
    }), jsxRuntime.jsxs(`div`, {
      style: e ? Assistant_1225_Q.body_mobile : Assistant_1225_Q.body,
      children: [jsxRuntime.jsxs(`div`, {
        style: e ? {
          display: `flex`,
          flexDirection: `column`,
          gap: 10
        } : {
          width: 360,
          minWidth: 300,
          display: `flex`,
          flexDirection: `column`,
          gap: 10,
          overflowY: `auto`
        },
        children: [jsxRuntime.jsx(WithTitleView, {
          title: `需要你${ee > 0 ? `（${ee}）` : ``}`,
          children: k.length === 0 ? jsxRuntime.jsx(`div`, {
            style: Assistant_1225_Q.muted,
            children: `目前没有要你处理的事。`
          }) : k.map(e => jsxRuntime.jsx(SessionOpenView2, {
            item: e,
            approval: e.approval_id == null ? null : t.approvals.find(t => t.approval_id === e.approval_id) ?? null,
            busy: t.busy,
            on_open: () => e.kind === `memory` ? N() : e.request_id != null && t.SelectRequest(e.request_id),
            on_decide: (e, n) => void t.Decide(e, n),
            on_suggestion: (e, t) => void A(e, t)
          }, e.key))
        }), jsxRuntime.jsx(WithTitleView, {
          title: `事情`,
          right: jsxRuntime.jsxs(`button`, {
            className: `sessionDae-btn sessionDae-btn--secondary`,
            style: Assistant_1225_Q.small_btn,
            onClick: () => t.SelectRequest(null),
            children: [jsxRuntime.jsx(Icon, {
              name: `plus`,
              size: 12
            }), ` 新的事情`]
          }),
          children: te.length === 0 ? jsxRuntime.jsx(`div`, {
            style: Assistant_1225_Q.muted,
            children: `还没有交给智能伙伴的事。`
          }) : te.map(e => jsxRuntime.jsxs(`button`, {
            className: `sessionDae-card ${t.selected_request_id === e.request_id ? `sessionDae-session-active` : ``}`,
            style: {
              ...Assistant_1225_Q.req_row,
              ...(t.selected_request_id === e.request_id ? Assistant_1225_Q.req_row_active : {})
            },
            onClick: () => t.SelectRequest(e.request_id),
            children: [jsxRuntime.jsx(`span`, {
              style: Assistant_1225_Q.req_title,
              children: e.title
            }), jsxRuntime.jsxs(`span`, {
              style: Assistant_1225_Q.req_meta,
              children: [jsxRuntime.jsx(WithStateView2, {
                state: e.state
              }), e.task_stopping === !0 && jsxRuntime.jsx(`span`, {
                style: Assistant_1225_Q.chip_warn,
                children: `任务停止中`
              }), e.retry_after != null && jsxRuntime.jsxs(`span`, {
                style: Assistant_1225_Q.chip_warn,
                children: [Util_1242_bJ(e.retry_after), ` 重试`]
              }), jsxRuntime.jsx(`span`, {
                style: Assistant_1225_Q.time,
                children: Util_1242_bJ(e.last_state_at)
              })]
            })]
          }, e.request_id))
        }), jsxRuntime.jsx(WithTitleView, {
          title: `动态${P > 0 ? `（${P} 条新）` : ``}`,
          right: P > 0 ? jsxRuntime.jsxs(`button`, {
            className: `sessionDae-btn sessionDae-btn--secondary`,
            style: Assistant_1225_Q.small_btn,
            onClick: () => t.MarkNoticesSeen(),
            children: [jsxRuntime.jsx(Icon, {
              name: `check`,
              size: 12
            }), ` 标为已读`]
          }) : void 0,
          children: t.notices.length === 0 ? jsxRuntime.jsx(`div`, {
            style: Assistant_1225_Q.muted,
            children: `暂无动态。`
          }) : t.notices.slice(0, 10).map(e => jsxRuntime.jsxs(`div`, {
            style: Assistant_1225_Q.notice,
            onClick: () => e.request_id != null && t.SelectRequest(e.request_id),
            children: [(t.seen_notice_at == null || e.at > t.seen_notice_at) && jsxRuntime.jsx(`span`, {
              style: Assistant_1225_Q.dot
            }), jsxRuntime.jsx(`span`, {
              style: {
                flex: 1
              },
              children: AssistantTask_(e, ne)
            }), jsxRuntime.jsx(`span`, {
              style: Assistant_1225_Q.time,
              children: Util_1242_bJ(e.at)
            })]
          }, e.notice_id))
        })]
      }), jsxRuntime.jsx(`div`, {
        style: e ? Assistant_1225_Q.col_mobile : Assistant_1225_Q.right,
        children: jsxRuntime.jsx(BubbleRoot2, {
          agent: h,
          mobile: e
        })
      })]
    })]
  });
}

// ── FunctionDeclaration · Helper_1259_mY
export function Helper_1259_mY(e, t, n = Math.random) {
  let r = !0,
    i = !1,
    a,
    o,
    s = () => {
      a = t.setTimeout(() => {
        r && (i = !0, e(!0), o = t.setTimeout(() => {
          r && (i = !1, e(!1), s());
        }, Assistant_659_S7.blink));
      }, Util_1258_fY + n() * Util_1258_pY);
    };
  return s(), () => {
    r && (r = !1, t.clearTimeout(a), t.clearTimeout(o), i && (i = !1, e(!1)));
  };
}
