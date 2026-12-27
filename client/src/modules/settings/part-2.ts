// sessionDae/client/src/modules/settings/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：settings — 设置：主题与 UI 偏好、模型与默认 effort、Codex/子代理模型、助手开关、重启。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { OverlayRgb_l9, OverlayRgb_u9 } from "../auth/part-2.ts";
import { Icon, Icon_532Icon, WithNameView } from "../icons/part-1.ts";
import { ApiFetch } from "../nodes/part-1.ts";
import { ApiRestart_, Input_o9, Input_s9 } from "./part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_485_g2, useConnectionStore } from "../store/part-1.ts";

// ── FunctionDeclaration · SettingsClose_
export function SettingsClose_({
  on_close: e
}) {
  let [t, n] = React.useState(`models`),
    r = Icon_532Icon();
  return React.useEffect(() => {
    let t = t => {
      t.key === `Escape` && e();
    };
    return window.addEventListener(`keydown`, t), () => window.removeEventListener(`keydown`, t);
  }, [e]), React.createElement(`div`, {
    style: r ? {
      ...OverlayRgb_l9.overlay,
      ...OverlayRgb_u9.overlay
    } : OverlayRgb_l9.overlay,
    onClick: e
  }, React.createElement(`div`, {
    style: r ? {
      ...OverlayRgb_l9.dialog,
      ...OverlayRgb_u9.dialog
    } : OverlayRgb_l9.dialog,
    onClick: e => e.stopPropagation()
  }, React.createElement(`div`, {
    style: OverlayRgb_l9.dialog_header
  }, React.createElement(`span`, {
    style: OverlayRgb_l9.title
  }, `设置`), React.createElement(`button`, {
    style: OverlayRgb_l9.close_btn,
    onClick: e,
    "aria-label": `关闭`
  }, React.createElement(Icon, {
    name: `close`,
    size: 16
  }))), React.createElement(`div`, {
    style: r ? {
      ...OverlayRgb_l9.body,
      ...OverlayRgb_u9.body
    } : OverlayRgb_l9.body
  }, React.createElement(`div`, {
    style: r ? {
      ...OverlayRgb_l9.nav_panel,
      ...OverlayRgb_u9.nav_panel
    } : OverlayRgb_l9.nav_panel
  }, Input_o9.map(e => React.createElement(`button`, {
    key: e.id,
    className: `sessionDae-btn`,
    style: t === e.id ? OverlayRgb_l9.nav_item_active : OverlayRgb_l9.nav_item,
    onClick: () => n(e.id)
  }, e.label))), React.createElement(`div`, {
    style: r ? {
      ...OverlayRgb_l9.content_panel,
      ...OverlayRgb_u9.content_panel
    } : OverlayRgb_l9.content_panel
  }, React.createElement(Input_s9[t])))));
}

// ── FunctionDeclaration · WarningRgbView2
export function WarningRgbView2({
  source: e
}) {
  if (e !== `claude-code` && e !== `codex`) return null;
  let t = e === `codex`;
  return jsxRuntime.jsx(`span`, {
    title: t ? `来自 Codex` : `来自 Claude Code`,
    style: {
      display: `inline-flex`,
      alignItems: `center`,
      height: 15,
      padding: `0 5px`,
      borderRadius: 4,
      fontSize: 9.5,
      fontWeight: 650,
      letterSpacing: `0.02em`,
      flex: `none`,
      lineHeight: 1,
      background: t ? `rgba(var(--sessionDae-purple-rgb), 0.12)` : `rgba(var(--sessionDae-warning-rgb), 0.12)`,
      color: t ? DESIGN_TOKENS.purple : DESIGN_TOKENS.warning
    },
    children: t ? `CX` : `CC`
  });
}

// ── FunctionDeclaration · SessionConfirmView
export function SessionConfirmView() {
  let [e, t] = React.useState(!1),
    n = React.useRef(null),
    r = useConnectionStore(e => e.status !== `connected` || Helper_485_g2(e));
  React.useEffect(() => {
    let e = () => n.current?.abort();
    return window.addEventListener(`pagehide`, e), () => {
      window.removeEventListener(`pagehide`, e), e();
    };
  }, []);
  let i = async () => {
    if (n.current || r || !window.confirm(`重启 sessionDae 会断开所有会话(可恢复)。确定?`)) return;
    let e = new AbortController();
    n.current = e, t(!0);
    try {
      let t = await ApiRestart_(ApiFetch, e.signal);
      if (e.signal.aborted) return;
      t === `ready` ? location.reload() : t === `denied` ? alert(`无法重启此节点，请检查权限和连接状态。`) : t === `unknown` && alert(`未能确认重启结果，请先检查节点状态。不会自动重复重启。`);
    } finally {
      n.current = null, e.signal.aborted || t(!1);
    }
  };
  return jsxRuntime.jsx(`button`, {
    style: {
      color: DESIGN_TOKENS.warning,
      ...(e ? {
        opacity: .6,
        cursor: `default`
      } : {})
    },
    className: `sessionDae-btn sessionDae-btn--icon`,
    onClick: i,
    disabled: e || r,
    title: `重启 sessionDae 服务`,
    "aria-label": `重启`,
    children: e ? jsxRuntime.jsx(`span`, {
      style: {
        fontSize: 11
      },
      children: `重启中`
    }) : jsxRuntime.jsx(WithNameView, {
      name: `restart`,
      size: 15
    })
  });
}

// ── FunctionDeclaration · SessionModel_2
export function SessionModel_2(e) {
  let t = `Double-click to rename`;
  if (e.nameSource !== "default") return t;
  let n = e.lastRenameSkipReason;
  if (!n) return t;
  let r = {
    gate_msgs: `等更多对话内容`,
    gate_chars: `等更多对话内容`,
    gate_refresh: `距上次自动命名太近`,
    transcript_not_found: `CLI 还未写入会话记录`,
    unknown_name_source: `命名状态异常,请刷新`,
    internal_error: `命名流程出错,请查看服务端日志`,
    title_model_unset: `未配置标题模型 — 请到设置页「模型」为 haiku 槽选择模型`,
    settings_unreadable: `settings.json 无法解析,请检查文件`,
    provider_missing: `未配置 API provider`,
    llm_timeout: `标题模型响应超时`,
    llm_network_error: `标题模型网络错误`,
    empty_output: `模型未输出标题文本(可能思考耗尽 token)`,
    summarize_returned_null: `模型未返回有效标题(历史原因,新失败将有细分原因)`
  }[n];
  return r ? `${t}
Auto-rename: ${r}` : n === `llm_http_429` ? `${t}
Auto-rename: 标题模型被限流或积分受限(HTTP 429)` : n.startsWith(`llm_http_`) ? `${t}
Auto-rename: 标题模型请求失败(HTTP ${n.slice(9)})` : n.startsWith(`title_rejected_`) ? `${t}
Auto-rename: 模型输出的标题未通过校验` : `${t}
Auto-rename: ${n}`;
}

// ── VariableDeclaration · SessionSettings
var SessionSettings = [[`/update-config`, `修改配置文件和工具设置`], [`/debug`, `排查当前会话中的问题`], [`/simplify`, `检查改动，简化代码`], [`/batch`, `拆分并规划批量改动`], [`/loop`, `按指定间隔重复任务`], [`解释代码`, `说明代码逻辑`], [`检查改动`, `查看当前修改`], [`运行测试`, `检查测试结果`]];

// ── FunctionDeclaration · SessionCommand_
export function SessionCommand_(e, t, n) {
  let r = new Map(SessionSettings);
  for (let {
    name: t,
    description: n
  } of e) {
    let e = t.startsWith(`/`) ? t : `/` + t;
    r.has(e) || r.set(e, n || `会话命令`);
  }
  for (let e of t) r.has(e) || r.set(e, `自定义文本`);
  let i = n.trim(),
    a = i.toLowerCase(),
    o = Array.from(r, ([e, t]) => {
      let n = e.toLowerCase();
      return {
        value: e,
        desc: t,
        rank: n === a || n === `/` + a ? 0 : n.includes(a) ? 1 : t.toLowerCase().includes(a) ? 2 : 3
      };
    }).filter(e => e.rank < 3).sort((e, t) => e.rank - t.rank);
  return i && o[0]?.rank !== 0 && o.push({
    value: i,
    desc: `自定义文本`,
    rank: 3
  }), o;
}

// ── VariableDeclaration · PrimaryRgb_bX, PrimaryRgb_xX
export var PrimaryRgb_bX = {
    section_label: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontWeight: 650,
      marginBottom: 8
    },
    section_aside: {
      fontSize: 11,
      fontWeight: 500,
      color: DESIGN_TOKENS.faint
    },
    list: {
      display: `flex`,
      flexDirection: `column`,
      gap: 3,
      maxHeight: 160,
      overflowY: `auto`,
      overscrollBehavior: `contain`
    },
    row: {
      position: `relative`,
      display: `flex`,
      alignItems: `center`,
      gap: 10,
      minHeight: 48,
      padding: `8px 10px`,
      borderRadius: 9,
      border: `1px solid transparent`,
      cursor: `pointer`
    },
    row_selected: {
      background: DESIGN_TOKENS.tint,
      border: `1px solid ${DESIGN_TOKENS.tint_border}`,
      boxShadow: `inset 2px 0 0 ${DESIGN_TOKENS.primary}`
    },
    row_focused: {
      boxShadow: `0 0 0 3px rgba(var(--sessionDae-primary-rgb), 0.28)`
    },
    radio_input: {
      position: `absolute`,
      width: 1,
      height: 1,
      opacity: 0,
      margin: 0
    },
    radio: {
      width: 15,
      height: 15,
      borderRadius: `50%`,
      border: `1.5px solid ${DESIGN_TOKENS.hairline}`,
      flex: `none`,
      display: `grid`,
      placeItems: `center`
    },
    radio_selected: {
      borderColor: DESIGN_TOKENS.primary
    },
    radio_dot: {
      width: 7,
      height: 7,
      borderRadius: `50%`,
      background: DESIGN_TOKENS.primary
    },
    row_main: {
      minWidth: 0,
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      gap: 2
    },
    row_name: {
      display: `flex`,
      alignItems: `center`,
      gap: 7,
      fontSize: 13,
      fontWeight: 600,
      color: DESIGN_TOKENS.ink,
      minWidth: 0
    },
    row_path: {
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 11,
      color: DESIGN_TOKENS.faint,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    row_meta: {
      flex: `none`,
      fontSize: 10.5,
      color: DESIGN_TOKENS.faint,
      fontVariantNumeric: `tabular-nums`
    },
    badge: {
      fontSize: 9.5,
      fontWeight: 650,
      letterSpacing: `0.05em`,
      color: DESIGN_TOKENS.primary,
      background: DESIGN_TOKENS.tint,
      border: `1px solid ${DESIGN_TOKENS.tint_border}`,
      borderRadius: 9999,
      padding: `1px 6px`
    },
    default_badge: {
      fontSize: 9.5,
      fontWeight: 650,
      color: DESIGN_TOKENS.faint,
      background: DESIGN_TOKENS.surface_chip,
      borderRadius: 9999,
      padding: `1px 6px`
    },
    actions: {
      display: `flex`,
      gap: 8,
      marginTop: 8
    },
    action_btn: {
      height: 28,
      padding: `0 10px`,
      fontSize: 12,
      fontWeight: 550
    },
    default_hint: {
      fontSize: 11,
      color: DESIGN_TOKENS.faint,
      marginTop: 8,
      lineHeight: 1.5,
      wordBreak: `break-all`
    },
    link: {
      background: `none`,
      border: `none`,
      padding: 0,
      color: DESIGN_TOKENS.primary,
      fontSize: 11,
      cursor: `pointer`,
      fontFamily: `inherit`
    },
    label: {
      display: `block`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontWeight: 600,
      marginBottom: 6
    },
    input_row: {
      display: `flex`,
      gap: 8
    },
    input: {
      width: `100%`,
      height: 36,
      padding: `0 11px`,
      background: DESIGN_TOKENS.canvas_parchment,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 7,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      outline: `none`
    },
    mono: {
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 12
    },
    input_mobile: {
      fontSize: 16
    },
    browse_btn: {
      height: 36,
      flex: `none`,
      padding: `0 12px`,
      fontSize: 12
    },
    preview_label: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 11,
      marginTop: 10,
      marginBottom: 4
    },
    preview: {
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 11.5,
      color: DESIGN_TOKENS.ink,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px dashed ${DESIGN_TOKENS.hairline}`,
      borderRadius: 7,
      padding: `8px 10px`,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    preview_name: {
      fontStyle: `normal`,
      color: DESIGN_TOKENS.primary,
      fontWeight: 600
    },
    hint: {
      fontSize: 11,
      color: DESIGN_TOKENS.faint,
      marginTop: 6,
      lineHeight: 1.5
    },
    error: {
      fontSize: 12,
      color: DESIGN_TOKENS.error,
      marginTop: 6
    },
    back_link: {
      marginTop: 10,
      background: `none`,
      border: `none`,
      padding: 0,
      color: DESIGN_TOKENS.primary,
      fontSize: 11.5,
      cursor: `pointer`,
      fontFamily: `inherit`
    }
  },
  PrimaryRgb_xX = `默认跟随「头像 → 设置 → 模型」中的主模型，修改后自动更换。`;
