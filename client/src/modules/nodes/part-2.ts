// sessionDae/client/src/modules/nodes/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：nodes — 跨节点访问：节点列表、节点横幅、链路状态与节点选择。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { RetryCancel_iK } from "../assistant/part-2.ts";
import { useAuthGateStore } from "../auth/part-1.ts";
import { OverlayRgb_nQ } from "../feedback/part-1.ts";
import { Icon } from "../icons/part-1.ts";
import { Component_1146, WithEventsView } from "../icons/part-3.ts";
import { ApiFetch, Helper_84_mn, useNodesStore } from "./part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_723_Z, Helper_891_j } from "../shared/part-3.ts";
import { Helper_1194_yK } from "../shared/part-4.ts";
import { ErrorRgb, Helper_1311_bZ, Helper_1314_CZ, ScrimRgb } from "../shared/part-5.ts";
import { Connection_145_na, Connection_145_ra, CreateStore_, Helper_1301_cZ, Helper_146_ia, PrimaryRgb4, useConnectionStore } from "../store/part-1.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { Transcript_1010_CL } from "../transcript/part-3.ts";
import { Transcript_1152_cW, Transcript_1152_sW } from "../transcript/part-4.ts";
import { WorkspaceFile_aw, WorkspaceFile_iw, WorkspaceFile_ow } from "../workspace/part-1.ts";

// ── VariableDeclaration · PrimaryRgb_x9, usePrimaryRgbStore
export var PrimaryRgb_x9 = {
    container: {
      display: `flex`,
      flexDirection: `column`,
      gap: 4,
      marginBottom: 4
    },
    portal_header: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      padding: `4px 8px`,
      background: `rgba(var(--sessionDae-primary-rgb), 0.04)`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.15)`,
      borderRadius: 6,
      fontSize: 12,
      color: DESIGN_TOKENS.ink
    },
    portal_user: {
      flex: 1,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      fontWeight: 500
    },
    portal_logout_btn: {
      padding: `2px 10px`,
      fontSize: 11,
      background: `transparent`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.4)`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.primary,
      cursor: `pointer`,
      flexShrink: 0
    },
    trigger: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      width: `100%`,
      padding: `6px 12px`,
      minHeight: 44,
      background: `rgba(var(--sessionDae-primary-rgb), 0.04)`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.15)`,
      borderRadius: 9999,
      cursor: `pointer`,
      fontSize: 12,
      color: DESIGN_TOKENS.ink,
      textAlign: `left`,
      fontFamily: `inherit`
    },
    trigger_open: {
      background: DESIGN_TOKENS.surface_chip
    },
    trigger_label: {
      flex: 1,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    trigger_main: {
      fontWeight: 500
    },
    trigger_secondary: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 11
    },
    dot: {
      display: `inline-block`,
      width: 8,
      height: 8,
      borderRadius: `50%`,
      flexShrink: 0
    },
    chevron: {
      display: `inline-flex`,
      color: DESIGN_TOKENS.ink_muted_48,
      flexShrink: 0,
      transition: `transform 160ms ease-out`
    },
    panel: {
      zIndex: 1200,
      display: `flex`,
      flexDirection: `column`,
      boxSizing: `border-box`,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 14,
      boxShadow: `0 12px 32px rgba(var(--sessionDae-overlay-rgb), 0.28)`,
      padding: 6,
      overflow: `hidden`
    },
    panel_head: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      padding: `2px 2px 4px 8px`,
      flexShrink: 0
    },
    panel_title: {
      fontSize: 11,
      fontWeight: 650,
      letterSpacing: `0.04em`,
      color: DESIGN_TOKENS.ink_muted_48,
      display: `inline-flex`,
      alignItems: `center`,
      gap: 6
    },
    count: {
      fontSize: 10.5,
      fontWeight: 650,
      color: DESIGN_TOKENS.faint,
      background: `rgba(var(--sessionDae-scrim-rgb), 0.05)`,
      borderRadius: 9999,
      padding: `1px 6px`
    },
    refresh_btn: {
      width: 26,
      height: 26,
      color: DESIGN_TOKENS.ink_muted_48
    },
    node_list: {
      display: `flex`,
      flexDirection: `column`,
      gap: 1,
      overflowY: `auto`,
      minHeight: 0
    },
    panel_hint: {
      flexShrink: 0,
      padding: `5px 8px 1px`,
      fontSize: 10.5,
      color: DESIGN_TOKENS.faint,
      userSelect: `none`
    },
    row_name: {
      flex: 1,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      fontSize: 12.5,
      fontWeight: 500
    },
    row_id: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 10.5,
      flexShrink: 0,
      maxWidth: 110,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    row_offline_tag: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 10.5,
      flexShrink: 0
    },
    row_check: {
      color: DESIGN_TOKENS.primary,
      display: `inline-flex`,
      flexShrink: 0
    },
    row_error_line: {
      color: DESIGN_TOKENS.error,
      fontSize: 11,
      padding: `2px 8px 2px 24px`
    },
    input: {
      flex: 1,
      minWidth: 0,
      marginRight: 8,
      fontSize: 12.5,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.primary}`,
      boxShadow: `0 0 0 2px rgba(var(--sessionDae-primary-rgb), 0.15)`,
      borderRadius: 4,
      padding: `3px 6px`,
      outline: `none`,
      fontFamily: `inherit`,
      color: DESIGN_TOKENS.ink
    },
    error_row: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 11,
      padding: `4px 8px`
    },
    placeholder_self_row: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      padding: `4px 8px`,
      fontSize: 12
    },
    empty_state: {
      display: `flex`,
      flexDirection: `column`,
      gap: 6,
      padding: `8px 8px`
    },
    empty_state_msg: {
      color: DESIGN_TOKENS.ink,
      fontSize: 12
    },
    empty_state_refresh_btn: {
      alignSelf: `flex-start`,
      padding: `4px 10px`,
      fontSize: 12,
      background: `rgba(var(--sessionDae-primary-rgb), 0.08)`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.25)`,
      borderRadius: 6,
      color: DESIGN_TOKENS.primary,
      cursor: `pointer`
    },
    empty_state_hint: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 11,
      lineHeight: 1.4
    }
  },
  usePrimaryRgbStore = CreateStore_(e => ({
    modal_open: !1,
    feedback_session_id: null,
    draft_preview: null,
    OpenModal: () => e({
      modal_open: !0
    }),
    CloseModal: () => e({
      modal_open: !1
    }),
    SetFeedbackSession: t => e({
      feedback_session_id: t
    }),
    SetDraftPreview: t => e({
      draft_preview: t
    })
  }));

// ── FunctionDeclaration · SessionLogin_
export async function SessionLogin_(e, {
  request: t = ApiFetch,
  signal: n
}, r = !1) {
  for (let i = 0;; i++) {
    n?.throwIfAborted();
    let a;
    try {
      if (a = await t(e, {
        signal: n,
        cache: `no-store`,
        redirect: `error`
      }), a.ok) {
        if (r && a.headers.get(`content-type`)?.includes(`text/html`)) throw new WorkspaceFile_ow();
        return await a.json();
      }
    } catch (e) {
      if (n?.throwIfAborted(), e instanceof WorkspaceFile_ow) throw e;
    }
    if (a?.status === 409) throw Error(WorkspaceFile_aw);
    if (a?.status === 401) throw Error(`登录已失效，请重新登录后重试`);
    if (a?.status === 403) throw Error(`当前会话无权读取此文件`);
    if (r && (a?.status === 404 || a?.status === 501)) throw new WorkspaceFile_ow();
    if (a?.status === 404 || a?.status === 410) throw Error(`源文件已删除或已移动，请重新生成`);
    if (a && a.status >= 400 && a.status < 500) throw Error(WorkspaceFile_iw);
    if (i >= 2) throw a && [502, 503, 504].includes(a.status) ? Error(`节点连接不可用，请重新连接后重试`) : Error(`文件传输中断，请检查网络后重试`);
    await new Promise((e, t) => {
      let r = setTimeout(e, 250 * (i + 1));
      n?.addEventListener(`abort`, () => {
        clearTimeout(r), t(n.reason ?? new DOMException(`Aborted`, `AbortError`));
      }, {
        once: !0
      });
    });
  }
}

// ── FunctionDeclaration · SessionRefreshView
export function SessionRefreshView({
  kind: e,
  on_load: t,
  row_ref: n
}) {
  let r = {
    loading: `正在加载更早历史…`,
    load_more: `加载更早历史`,
    begin: `会话开始`,
    unrecoverable: `更早历史不可恢复(服务端留存不可用)`,
    budget: `更早历史因体量未加载`,
    node_required: `更早的内容需要节点在线`,
    from_archive: `节点离线，当前显示的是已保存的内容，可能不是最新；刷新页面可获取最新内容`
  };
  return e === `load_more` ? jsxRuntime.jsx(`div`, {
    ref: n,
    "data-bubble-history": `load`,
    style: Transcript_1010_CL.history_header,
    children: jsxRuntime.jsx(`button`, {
      type: `button`,
      onClick: t,
      disabled: t === void 0,
      style: Transcript_1010_CL.history_load_button,
      children: r.load_more
    })
  }) : jsxRuntime.jsx(`div`, {
    ref: n,
    "data-bubble-history": `1`,
    style: Transcript_1010_CL.history_header,
    children: r[e]
  });
}

// ── FunctionDeclaration · ResizeView
export function ResizeView({
  entries: e,
  groups: t,
  selected_agent_id: n,
  events: r,
  history: i,
  on_select_agent: a,
  on_close: o,
  manual_lock: s,
  on_manual_select: c,
  collapsed_overrides: l,
  on_set_collapsed: d
}) {
  let f = React.useRef(new Set()),
    m = React.useRef(!0);
  React.useEffect(() => {
    let t = m.current,
      r;
    m.current = !1;
    for (let t of e) f.current.has(t.agent_id) || (f.current.add(t.agent_id), r = t.agent_id);
    r == null || s || t && n != null || a(r);
  }, [e, n, a, s]);
  let h = ((e.find(e => e.agent_id === n) ?? null)?.status ?? `completed`) === `running`,
    g = e.filter(e => e.status === `running`).length,
    [_, v] = React.useState(() => typeof window > `u` ? 0 : (window.visualViewport?.height ?? window.innerHeight) + (window.visualViewport?.offsetTop ?? 0));
  React.useEffect(() => {
    let e = typeof window > `u` ? void 0 : window.visualViewport;
    if (!e) return;
    let t = () => v(e.height + e.offsetTop);
    return t(), e.addEventListener(`resize`, t), e.addEventListener(`scroll`, t), () => {
      e.removeEventListener(`resize`, t), e.removeEventListener(`scroll`, t);
    };
  }, []);
  let y = React.useRef(null);
  return jsxRuntime.jsx(`div`, {
    style: {
      ...Nodes_1154_uW.root,
      height: `${_}px`
    },
    onTouchStart: function (e) {
      let t = e.touches[0];
      t != null && (y.current = {
        x: t.clientX,
        y: t.clientY
      });
    },
    onTouchEnd: function (e) {
      let t = y.current;
      if (y.current = null, t == null) return;
      let n = e.changedTouches[0];
      if (n == null) return;
      let r = n.clientX - t.x;
      t.x > window.innerWidth - Transcript_1152_sW && r > Transcript_1152_cW && o();
    },
    children: jsxRuntime.jsxs(`div`, {
      style: Nodes_1154_uW.panel,
      children: [jsxRuntime.jsxs(`div`, {
        style: Nodes_1154_uW.header,
        children: [jsxRuntime.jsx(`span`, {
          style: Nodes_1154_uW.header_title,
          children: Helper_891_j(g, e.length)
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Nodes_1154_uW.close,
          onClick: o,
          title: `close the agents sheet`,
          "aria-label": `close the agents sheet`,
          children: jsxRuntime.jsx(Icon, {
            name: `close`,
            size: 13
          })
        })]
      }), jsxRuntime.jsx(`div`, {
        style: Nodes_1154_uW.roster,
        children: jsxRuntime.jsx(Component_1146, {
          entries: e,
          groups: t,
          selected_agent_id: n,
          on_select: function (e) {
            c(e);
          },
          collapsed_overrides: l,
          on_set_collapsed: d
        })
      }), jsxRuntime.jsx(`div`, {
        style: Nodes_1154_uW.output,
        children: jsxRuntime.jsx(WithEventsView, {
          events: r,
          session_streaming: h,
          history: i
        }, n)
      })]
    })
  });
}

// ── VariableDeclaration · Nodes_1154_uW, Nodes_1154_dW
export var Nodes_1154_uW = {
    root: {
      position: `fixed`,
      inset: 0,
      width: `100%`,
      zIndex: 40,
      boxSizing: `border-box`,
      display: `flex`,
      padding: UI_THEME_TOKENS.spacing / 2,
      paddingTop: `calc(env(safe-area-inset-top, 0px) + 4px)`,
      background: Helper_723_Z(UI_THEME_TOKENS.background, .94)
    },
    panel: {
      flex: 1,
      minHeight: 0,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .32),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      borderRadius: UI_THEME_TOKENS.radius - 4,
      boxShadow: `0 ${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 3}px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .3)}`
    },
    header: {
      flexShrink: 0,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      gap: UI_THEME_TOKENS.spacing,
      padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing}px`,
      borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35)
    },
    header_title: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `nowrap`
    },
    close: {
      flexShrink: 0,
      minWidth: 44,
      minHeight: 44,
      padding: 0,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize + 2,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      cursor: `pointer`
    },
    roster: {
      flex: `0 1 auto`,
      maxHeight: `40vh`,
      minHeight: 0,
      display: `flex`,
      flexDirection: `column`,
      overflowY: `auto`,
      borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`
    },
    output: {
      flex: `1 1 0`,
      minHeight: 0,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`
    }
  },
  Nodes_1154_dW = {
    card: {
      margin: `${UI_THEME_TOKENS.spacing}px 0`,
      maxWidth: `100%`,
      minWidth: 0,
      boxSizing: `border-box`,
      padding: `${UI_THEME_TOKENS.spacing * 2}px`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      color: UI_THEME_TOKENS.foreground
    },
    title: {
      fontWeight: 600
    },
    body: {
      marginTop: UI_THEME_TOKENS.spacing,
      color: BUBBLE_COLOR_TOKENS.system
    }
  };

// ── FunctionDeclaration · Node_
export function Node_(e, t, n, r, {
  now_ms: i = Date.now(),
  reachable: a = !0
} = {}) {
  let o = n.filter(e => e.priority === 0).length;
  return e == null ? {
    state: `offline`,
    label: `未连接`,
    needs_you: o
  } : a ? o > 0 ? {
    state: `needs_you`,
    label: `需要你（${o}）`,
    needs_you: o
  } : n.some(e => e.priority === 1) ? {
    state: `failed`,
    label: `有失败`,
    needs_you: o
  } : r > 0 ? {
    state: `review`,
    label: `有新动态（${r}）`,
    needs_you: o
  } : Helper_1194_yK(e, i, a) || t.some(e => RetryCancel_iK.has(e.state) || e.task_stopping === !0) ? {
    state: `working`,
    label: `工作中`,
    needs_you: o
  } : {
    state: `idle`,
    label: `空闲`,
    needs_you: o
  } : {
    state: `offline`,
    label: `连不上节点`,
    needs_you: o
  };
}

// ── FunctionDeclaration · Helper_1214_gq
export function Helper_1214_gq(e, t, n) {
  let r = n?.shown;
  return [e ?? ``, t ? `paired` : `unpaired`, n == null ? `unknown` : n.desktop ? `desktop` : `page`, n?.running === !0 ? `running` : `off`, r == null ? `` : `${r.node_id}:${r.agent}`].join(`|`);
}

// ── FunctionDeclaration · NodeList_
function NodeList_(e) {
  let {
    current_node_id: t,
    display_name: n,
    portal_mode: r
  } = e;
  if (t === null) return null;
  let i = typeof n == `string` && n.length > 0 ? n : `node ${t.slice(0, 8)}`,
    a = Helper_1301_cZ(e);
  return {
    current_node_id: t,
    display_name: i,
    offline: a,
    connecting: !a && Helper_146_ia(e) === `connecting`,
    return_label: r ? `返回节点列表` : `返回本机`
  };
}

// ── FunctionDeclaration · NodeView
export function NodeView() {
  let e = useNodesStore(e => e.current_node_id),
    t = useNodesStore(e => e.nodes),
    n = useNodesStore(e => e.RefreshNodes),
    r = useNodesStore(e => e.portal_mode),
    i = useNodesStore(e => e.roster_push),
    a = useConnectionStore(e => e.status === `connected`);
  if (React.useEffect(() => {
    if (e === null) return;
    n();
    let t = setInterval(() => {
      n();
    }, function (e, t) {
      return e && t ? Connection_145_na : Connection_145_ra;
    }(i, a));
    return () => clearInterval(t);
  }, [e, n, i, a]), e === null) return null;
  let o = function (e, t) {
      return e.find(e => e.id === t);
    }(t, e),
    s = NodeList_({
      current_node_id: e,
      display_name: o?.display_name ?? null,
      online: !o || o.online,
      state: o?.state,
      portal_mode: r
    });
  return s === null ? null : jsxRuntime.jsxs(`span`, {
    "data-testid": `node-status`,
    "data-offline": s.offline ? `true` : void 0,
    "data-connecting": s.connecting ? `true` : void 0,
    title: `节点 ${s.current_node_id}`,
    style: PrimaryRgb4.segment,
    children: [jsxRuntime.jsx(`span`, {
      style: s.offline ? PrimaryRgb4.offline_prefix : PrimaryRgb4.prefix,
      children: s.offline ? `节点离线 · 只读` : s.connecting ? `连接中 · 只读` : `节点`
    }), jsxRuntime.jsx(`span`, {
      style: PrimaryRgb4.name,
      children: s.display_name
    }), jsxRuntime.jsx(`button`, {
      style: s.offline ? {
        ...PrimaryRgb4.return_btn,
        ...PrimaryRgb4.return_btn_offline
      } : PrimaryRgb4.return_btn,
      onClick: () => Helper_84_mn(null),
      children: s.return_label
    })]
  });
}

// ── FunctionDeclaration · VersionView
export function VersionView() {
  let e = useAuthGateStore(e => e.instance);
  if (!function (e) {
    let {
      instance: t,
      portal_mode: n,
      current_node_id: r
    } = e;
    return t === null || !t.os_user ? !1 : !n && r === null;
  }({
    instance: e,
    portal_mode: useNodesStore(e => e.portal_mode),
    current_node_id: useNodesStore(e => e.current_node_id)
  }) || e === null || !e.os_user) return null;
  let t = `${e.os_user}@${e.hostname ?? `?`}`,
    n = e.machine_id_prefix,
    r = [`实例 ${n ?? `?`}`, `用户 ${e.os_user}`, e.hostname ? `主机 ${e.hostname}` : null, `版本 ${e.version ?? `?`}`].filter(Boolean).join(` · `);
  return jsxRuntime.jsxs(`span`, {
    "data-testid": `instance-identity-chip`,
    title: r,
    style: ScrimRgb.chip,
    children: [jsxRuntime.jsx(`span`, {
      style: ScrimRgb.label,
      children: t
    }), n ? jsxRuntime.jsx(`span`, {
      style: ScrimRgb.short_id,
      children: n
    }) : null]
  });
}

// ── FunctionDeclaration · Component_1307
export function Component_1307() {
  return useNodesStore(e => e.dek_pending) ? jsxRuntime.jsx(`div`, {
    role: `status`,
    "aria-live": `polite`,
    "data-testid": `dek-pending-banner`,
    style: ErrorRgb.banner,
    children: `等待解密（约 5 分钟，新身份首次加入）`
  }) : null;
}

// ── FunctionDeclaration · NodeRemoteView
export function NodeRemoteView() {
  return useNodesStore(e => e.node_legacy) ? jsxRuntime.jsx(`div`, {
    role: `status`,
    "aria-live": `polite`,
    "data-testid": `node-legacy-banner`,
    style: ErrorRgb_Z.banner,
    children: `节点版本过旧，升级后可远程观测`
  }) : null;
}

// ── VariableDeclaration · ErrorRgb_Z, ErrorRgb_vZ, ErrorRgb_yZ
export var ErrorRgb_Z = {
    banner: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      gap: 12,
      padding: `8px 16px`,
      background: `rgba(var(--sessionDae-error-rgb), 0.06)`,
      borderBottom: `1px solid rgba(var(--sessionDae-error-rgb), 0.15)`,
      color: DESIGN_TOKENS.error,
      fontSize: 13,
      flexShrink: 0
    }
  },
  ErrorRgb_vZ = `https://r3c0qt6yjw.feishu.cn/wiki/AChxwvoP4if1cVkft5McHgT0nqd`,
  ErrorRgb_yZ = `sessionDae.portal-onboarding-seen.v1`;

// ── FunctionDeclaration · Helper_1312_xZ
function Helper_1312_xZ(e) {
  let t = e ?? Helper_1311_bZ();
  if (t === null) return !0;
  try {
    return t.getItem(ErrorRgb_yZ) === `1`;
  } catch {
    return !0;
  }
}

// ── FunctionDeclaration · Helper_1313_SZ
function Helper_1313_SZ(e) {
  let t = e ?? Helper_1311_bZ();
  if (t !== null) try {
    t.setItem(ErrorRgb_yZ, `1`);
  } catch {}
}

// ── FunctionDeclaration · Helper_1315_wZ
export function Helper_1315_wZ(e) {
  return e.portal_mode === !0 && e.current_node_id === null && Helper_1314_CZ(e.nodes);
}

// ── FunctionDeclaration · SessionLoginView
export function SessionLoginView() {
  let e = useNodesStore(e => e.portal_mode),
    t = useNodesStore(e => e.nodes),
    n = useNodesStore(e => e.loading),
    r = useNodesStore(e => e.RefreshNodes),
    [i, a] = React.useState(() => Helper_1312_xZ());
  if (React.useEffect(() => {
    useNodesStore.getState().portal_mode || useNodesStore.getState().RefreshNodes();
  }, []), i || !e) return null;
  let o = Helper_1314_CZ(t),
    s = () => {
      Helper_1313_SZ(), a(!0);
    };
  return jsxRuntime.jsx(`div`, {
    style: OverlayRgb_nQ.backdrop,
    children: jsxRuntime.jsxs(`div`, {
      style: OverlayRgb_nQ.card,
      children: [jsxRuntime.jsx(`div`, {
        style: OverlayRgb_nQ.title,
        children: `欢迎使用 webai`
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb_nQ.body,
        children: o ? `webai 是节点会话的浏览器入口 —— 需要先在节点(你的工作机)上登录,才能在这里查看和控制它的 sessionDae 会话。` : `webai 是节点会话的浏览器入口 —— 会话运行在你的节点(工作机)上,这里只是远程查看和控制。`
      }), jsxRuntime.jsx(`a`, {
        href: ErrorRgb_vZ,
        target: `_blank`,
        rel: `noopener noreferrer`,
        style: OverlayRgb_nQ.doc_link,
        children: o ? `节点接入步骤见 → 《sessionDae 节点接入说明》` : `节点接入与常见问题 → 《sessionDae 节点接入说明》`
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_nQ.actions,
        children: [o ? jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `sessionDae-btn`,
          style: {
            ...OverlayRgb_nQ.primary_btn,
            ...(n ? OverlayRgb_nQ.btn_disabled : null)
          },
          disabled: n,
          onClick: () => void r(),
          children: n ? `刷新中…` : `刷新节点状态`
        }) : null, jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `sessionDae-btn`,
          style: OverlayRgb_nQ.secondary_btn,
          onClick: s,
          children: o ? `跳过` : `开始使用`
        })]
      })]
    })
  });
}

// ── FunctionDeclaration · SessionNodeView
export function SessionNodeView({
  on_open_node_picker: e
}) {
  return jsxRuntime.jsxs(`div`, {
    style: {
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      alignItems: `center`,
      justifyContent: `center`,
      gap: 12,
      padding: 24
    },
    children: [jsxRuntime.jsx(`div`, {
      style: {
        fontSize: 18,
        fontWeight: 600,
        textAlign: `center`
      },
      children: `选择一个节点开始`
    }), jsxRuntime.jsx(`div`, {
      style: {
        fontSize: 14,
        color: DESIGN_TOKENS.ink_muted_48,
        textAlign: `center`
      },
      children: `在手机上查看并遥控目标节点的会话`
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      onClick: e,
      style: {
        minHeight: 56,
        minWidth: 220,
        background: DESIGN_TOKENS.primary,
        color: DESIGN_TOKENS.on_primary,
        border: `none`,
        borderRadius: 9999,
        fontSize: 16,
        fontWeight: 600,
        cursor: `pointer`
      },
      children: `选择节点`
    })]
  });
}
