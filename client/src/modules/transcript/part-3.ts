// sessionDae/client/src/modules/transcript/part-3.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：transcript — 对话渲染：气泡/终端双模式、结构化事件折叠、Markdown/代码/公式、工具调用卡片、最小地图与运行统计。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Composer_1076_iV } from "../composer/part-4.ts";
import { Helper_1019_sR } from "../i18n/part-1.ts";
import { Icon } from "../icons/part-1.ts";
import { Component_1024, Icon_960Icon, Icon_970Icon, Icons_966_yF, WithStateView, WithText6, WithView4 } from "../icons/part-2.ts";
import { WithView5, WithView6 } from "../icons/part-3.ts";
import { Helper_519_t3 } from "../shared/part-2.ts";
import { Helper_723_Z, Util_811_nO } from "../shared/part-3.ts";
import { Helper_1011_TL, Helper_1020_cR, Helper_1025_mR, Helper_972_tI, Util_1022_dR, Util_1022_uR, Util_973_nI } from "../shared/part-4.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "./part-1.ts";
import { Helper_932_aP, Helper_974_rI, MessageClamp_oA, MessageClamp_pN, Transcript_927_bN, Transcript_927_vN, Transcript_931_EN, Transcript_931_tP, WithItem } from "./part-2.ts";

// ── VariableDeclaration · CopyTask_iI, CopyTask_aI, CopyTask_oI, CopyTask_sI, CopyTask_cI
export var CopyTask_iI = `
  .ToolRowCopy_ { opacity: .45; transition: opacity .12s ease; }
  .ToolRowHeader_:hover ~ .ToolRowCopy_, .ToolRowCopy_:hover, .ToolRowCopy_:focus-visible { opacity: 1; }
  .ToolRowHeader_:hover { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .03)}; }
  `,
  CopyTask_aI = {
    card: {
      position: `relative`,
      width: `100%`,
      maxWidth: `100%`,
      minWidth: 0,
      boxSizing: `border-box`,
      background: BUBBLE_COLOR_TOKENS.toolCardBg,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      borderRadius: 10,
      overflow: `hidden`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      color: UI_THEME_TOKENS.foreground
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      height: 33,
      padding: `0 34px 0 10px`,
      boxSizing: `border-box`,
      minWidth: 0,
      cursor: `pointer`
    },
    chevron: {
      flexShrink: 0,
      display: `inline-flex`,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    icon: {
      flexShrink: 0,
      display: `inline-flex`,
      color: BUBBLE_COLOR_TOKENS.thinkingDim
    },
    name: {
      flexShrink: 0,
      fontWeight: 600,
      fontSize: 12
    },
    args: {
      flex: 1,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 11.2,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    result_chip: {
      flexShrink: 0,
      maxWidth: 160,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 10.5,
      color: BUBBLE_COLOR_TOKENS.compactDim,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}`,
      borderRadius: `999px`,
      padding: `1px 7px`,
      lineHeight: 1.5
    },
    copy: {
      position: `absolute`,
      top: 5,
      right: 6,
      width: 22,
      height: 22,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      padding: 0,
      border: `none`,
      borderRadius: 6,
      background: `transparent`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      lineHeight: 1,
      cursor: `pointer`
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      padding: `0 ${UI_THEME_TOKENS.spacing * 1.5}px ${UI_THEME_TOKENS.spacing / 2}px`,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    panel: {
      borderTop: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      background: BUBBLE_COLOR_TOKENS.codePanelBg,
      maxHeight: 230,
      overflowY: `auto`,
      overflowAnchor: `none`,
      padding: `10px 12px`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 11.8,
      lineHeight: 1.62,
      color: UI_THEME_TOKENS.foreground,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    }
  },
  CopyTask_oI = React.memo(function ({
    item: e
  }) {
    let t = Icon_960Icon(),
      [n, r] = React.useState(!1),
      i = t?.Get(e.key),
      a = i === void 0 ? n : i,
      o = n => {
        r(n), t?.Set(e.key, n);
      },
      s = Helper_932_aP(e.toolArgs),
      c = Icon_970Icon(e.result);
    return jsxRuntime.jsxs(`div`, {
      style: CopyTask_aI.card,
      children: [jsxRuntime.jsx(`style`, {
        children: CopyTask_iI
      }), jsxRuntime.jsxs(`div`, {
        className: `ToolRowHeader_`,
        style: CopyTask_aI.header,
        role: `button`,
        tabIndex: 0,
        "aria-expanded": a,
        onClick: () => o(!a),
        onKeyDown: e => {
          (e.key === `Enter` || e.key === ` `) && (e.preventDefault(), o(!a));
        },
        children: [jsxRuntime.jsx(`span`, {
          style: CopyTask_aI.chevron,
          children: jsxRuntime.jsx(Icon, {
            name: a ? `chevron-down` : `chevron-right`,
            size: 11
          })
        }), jsxRuntime.jsx(`span`, {
          style: CopyTask_aI.icon,
          children: jsxRuntime.jsx(Icon, {
            name: function (e) {
              return Util_973_nI[e] ?? `dot`;
            }(e.toolName),
            size: 14
          })
        }), jsxRuntime.jsx(`span`, {
          style: CopyTask_aI.name,
          children: Helper_972_tI(e.toolName)
        }), jsxRuntime.jsx(WithStateView, {
          state: e.state
        }), s === `` ? null : jsxRuntime.jsx(`span`, {
          style: CopyTask_aI.args,
          children: s
        }), c === `` ? null : jsxRuntime.jsx(`span`, {
          style: CopyTask_aI.result_chip,
          title: c,
          children: c
        })]
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `ToolRowCopy_`,
        style: CopyTask_aI.copy,
        "aria-label": `复制 ${Helper_972_tI(e.toolName)} 调用内容`,
        title: `复制调用内容`,
        onClick: t => {
          t.stopPropagation(), Helper_974_rI(e);
        },
        children: jsxRuntime.jsx(Icon, {
          name: `copy`,
          size: 13
        })
      }), e.truncated ? jsxRuntime.jsx(`div`, {
        style: CopyTask_aI.placeholder,
        children: Util_811_nO
      }) : null, a ? jsxRuntime.jsx(`div`, {
        style: CopyTask_aI.panel,
        children: jsxRuntime.jsx(WithItem, {
          item: e,
          highlight: !0
        })
      }) : null]
    });
  }, function (e, t) {
    return e.item.toolName === t.item.toolName && e.item.toolArgs === t.item.toolArgs && e.item.state === t.item.state && e.item.result === t.item.result && e.item.truncated === t.item.truncated && e.item.time === t.item.time;
  }),
  CopyTask_sI = {
    card: {
      width: `100%`,
      maxWidth: `100%`,
      minWidth: 0,
      boxSizing: `border-box`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 12.5,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      color: BUBBLE_COLOR_TOKENS.system,
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
      background: `transparent`,
      border: `1px solid transparent`,
      borderRadius: 8
    },
    line: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      minWidth: 0
    },
    prefix: {
      display: `inline-flex`,
      flexShrink: 0
    },
    label: {
      color: BUBBLE_COLOR_TOKENS.system,
      wordBreak: `break-word`
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      marginTop: `${UI_THEME_TOKENS.spacing / 4}px`
    }
  },
  CopyTask_cI = React.memo(function ({
    item: e,
    on_open_agent: t
  }) {
    let n = t != null && e.agent_id != null,
      r = n ? () => t(e.agent_id) : void 0,
      i = n ? {
        ...CopyTask_sI.card,
        cursor: `pointer`
      } : CopyTask_sI.card;
    return jsxRuntime.jsxs(`div`, {
      style: i,
      title: function (e) {
        let t = [e.label];
        return e.usage !== void 0 && t.push(`${e.usage.total_tokens} tokens · ${e.usage.tool_uses} tools · ${e.usage.duration_ms}ms`), e.truncated && t.push(Util_811_nO), t.join(`
`);
      }(e),
      onClick: r,
      role: n ? `button` : void 0,
      children: [jsxRuntime.jsxs(`div`, {
        style: CopyTask_sI.line,
        children: [jsxRuntime.jsx(`span`, {
          role: `img`,
          "aria-label": e.taskKind === `end` ? e.status === `failed` || e.status === `killed` ? `任务失败` : `任务完成` : e.taskKind === `started` ? `任务开始` : `任务进行中`,
          style: {
            ...CopyTask_sI.prefix,
            color: e.taskKind === `end` ? e.status === `failed` || e.status === `killed` ? BUBBLE_COLOR_TOKENS.error : BUBBLE_COLOR_TOKENS.diffAdd : BUBBLE_COLOR_TOKENS.system
          },
          children: jsxRuntime.jsx(Icon, {
            name: e.taskKind === `end` ? e.status === `failed` || e.status === `killed` ? `alert` : `check` : e.taskKind === `started` ? `play` : `clock`,
            size: 11
          })
        }), jsxRuntime.jsx(`span`, {
          style: CopyTask_sI.label,
          children: e.label
        })]
      }), e.truncated ? jsxRuntime.jsx(`div`, {
        style: CopyTask_sI.placeholder,
        children: Util_811_nO
      }) : null]
    });
  }, function (e, t) {
    return e.item.taskKind === t.item.taskKind && e.item.label === t.item.label && e.item.usage === t.item.usage && e.item.truncated === t.item.truncated && e.item.time === t.item.time && e.item.status === t.item.status && e.on_open_agent === t.on_open_agent;
  });

// ── VariableDeclaration · Transcript_977_uI
export var Transcript_977_uI = {
  row: {
    display: `flex`,
    flexDirection: `column`,
    gap: `${UI_THEME_TOKENS.spacing}px`,
    minWidth: 0,
    maxWidth: `100%`,
    margin: `${UI_THEME_TOKENS.spacing / 2}px 0`
  }
};

// ── VariableDeclaration · Transcript_994_eL, Transcript_994_tL
export var Transcript_994_eL = `
  @keyframes ThinkingTickerBreath_ { 0%,100% { opacity: .35; transform: scale(.85); } 50% { opacity: 1; transform: scale(1); } }
  .ThinkingTickerDot_ { animation: ThinkingTickerBreath_ 1.2s ease-in-out infinite; }
  @media (prefers-reduced-motion: reduce) { .ThinkingTickerDot_ { animation: none; opacity: 1; transform: none; } }
  `,
  Transcript_994_tL = `
  .ThinkingTickerPill_:hover { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .04)}; }
  `;

// ── FunctionDeclaration · TurnMetaView
function TurnMetaView({
  time: e
}) {
  return jsxRuntime.jsx(`div`, {
    className: `sessionDae-turn-meta sessionDae-turn-time`,
    style: Transcript_1010_CL.timestamp,
    title: new Date(e).toLocaleString(),
    children: function (e) {
      let t = new Date(e),
        n = e => String(e).padStart(2, `0`);
      return `${n(t.getHours())}:${n(t.getMinutes())}`;
    }(e)
  });
}

// ── FunctionDeclaration · TurnIdentityView
export function TurnIdentityView() {
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-turn-meta sessionDae-turn-identity`,
    style: Transcript_1010_CL.assistant_identity,
    children: [jsxRuntime.jsx(`span`, {
      style: Transcript_1010_CL.agent_mark,
      children: `F`
    }), jsxRuntime.jsx(`span`, {
      style: Transcript_1010_CL.agent_name,
      children: `sessionDae`
    })]
  });
}

// ── FunctionDeclaration · Component_1004
export function Component_1004(e, t, n, r, i, a, o) {
  switch (e.kind) {
    case `user`:
      return jsxRuntime.jsx(MessageClamp_oA, {
        item: e,
        attachments: t,
        session_id: n,
        mobile: a
      });
    case `assistant`:
      return jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [e.time === void 0 ? null : jsxRuntime.jsx(TurnMetaView, {
          time: e.time
        }), e.text !== `` || e.truncated ? jsxRuntime.jsx(MessageClamp_pN, {
          item: e,
          mobile: a,
          max_width: o
        }) : null]
      });
    case `tool`:
      return jsxRuntime.jsx(Icons_966_yF, {
        item: e
      });
    case `tool_group`:
    case `task`:
      return null;
    case `system`:
      return jsxRuntime.jsx(Transcript_927_vN, {
        item: e,
        on_open_command: i
      });
    case `error`:
      return jsxRuntime.jsx(Transcript_927_bN, {
        item: e
      });
    case `compact`:
      return jsxRuntime.jsx(Transcript_931_EN, {
        item: e,
        now: r
      });
    case `queued`:
      return jsxRuntime.jsx(Transcript_931_tP, {
        item: e,
        mobile: a
      }, e.key);
  }
}

// ── FunctionDeclaration · Component_1006
export function Component_1006() {
  let e = (e, t) => ({
    height: `${t}px`,
    width: `${e}%`,
    borderRadius: 6,
    background: BUBBLE_COLOR_TOKENS.toolCardBorder,
    opacity: .6
  });
  return jsxRuntime.jsxs(`div`, {
    style: {
      padding: `12px 0`,
      display: `flex`,
      flexDirection: `column`,
      gap: `8px`
    },
    children: [jsxRuntime.jsx(`div`, {
      style: e(85, 16)
    }), jsxRuntime.jsx(`div`, {
      style: e(60, 14)
    }), jsxRuntime.jsx(`div`, {
      style: e(75, 14)
    }), jsxRuntime.jsx(`div`, {
      style: {
        height: `8px`
      }
    }), jsxRuntime.jsx(`div`, {
      style: e(50, 16)
    }), jsxRuntime.jsx(`div`, {
      style: e(70, 14)
    })]
  });
}

// ── VariableDeclaration · Transcript_1010_yL, Transcript_1010_bL, Transcript_1010_xL, Transcript_1010_SL, Transcript_1010_CL, Transcript_1010_wL
export var Transcript_1010_yL = {
    display: `flow-root`
  },
  Transcript_1010_bL = 1200,
  Transcript_1010_xL = 120,
  Transcript_1010_SL = 120,
  Transcript_1010_CL = {
    scroll: {
      flex: 1,
      minHeight: 0,
      overflowY: `auto`,
      overflowAnchor: `none`,
      background: UI_THEME_TOKENS.canvasBackdrop,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      padding: `${UI_THEME_TOKENS.spacing * 2}px`
    },
    round_spacer: {
      height: `${UI_THEME_TOKENS.spacing * 2}px`
    },
    column: {
      width: `100%`,
      maxWidth: 800,
      margin: `0 auto`,
      minWidth: 0
    },
    assistant_identity: {
      display: `flex`,
      alignItems: `center`,
      gap: `${UI_THEME_TOKENS.spacing}px`,
      margin: `0 0 ${UI_THEME_TOKENS.spacing + 1}px`
    },
    agent_mark: {
      width: 20,
      height: 20,
      borderRadius: 6,
      background: `var(--sessionDae-btn-bg)`,
      color: `var(--sessionDae-btn-ink)`,
      display: `inline-grid`,
      placeItems: `center`,
      fontSize: UI_THEME_TOKENS.fontSize - 3.5,
      fontWeight: 700,
      flexShrink: 0
    },
    agent_name: {
      fontSize: UI_THEME_TOKENS.fontSize - 2.5,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontWeight: 500
    },
    timestamp: {
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      margin: `${UI_THEME_TOKENS.spacing}px 0 ${UI_THEME_TOKENS.spacing / 2}px`
    },
    history_header: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      textAlign: `center`,
      margin: `0 0 ${UI_THEME_TOKENS.spacing}px`
    },
    history_load_button: {
      minHeight: 44,
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 3}px`,
      borderRadius: 999,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      background: BUBBLE_COLOR_TOKENS.panelFill,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 1,
      fontWeight: 600,
      cursor: `pointer`
    }
  },
  Transcript_1010_wL = 3e3;

// ── FunctionDeclaration · Helper_1012_EL
export function Helper_1012_EL(e, t) {
  if (e !== `running`) return `idle`;
  if (t.length === 0) return `none`;
  let n = t[t.length - 1];
  if (n.type === `assistant_message`) return n.status === `streaming` ? `down` : `none`;
  if (n.type === `user_message` || n.type === `tool_result`) {
    let e = Helper_1011_TL(t);
    return e !== void 0 && e.turn === n.turn ? `up` : `none`;
  }
  return `none`;
}

// ── FunctionDeclaration · Helper_1013_eR
export function Helper_1013_eR(e, t) {
  let n = new Set(),
    r = [],
    i = new Map(),
    a = [],
    o = new Set(),
    s = [e, ...(t ?? [])];
  for (let e of s) {
    let t = new Map();
    for (let r of e) {
      if (r.type !== `assistant_message` || r.message_id === void 0) continue;
      let e = r.message_id;
      if (r.status === `complete` || r.complete_seen === !0) {
        n.add(e);
        continue;
      }
      if (r.status !== `streaming`) continue;
      let s = (r.content.text?.length ?? 0) + (r.content.thinking?.length ?? 0);
      t.set(e, (t.get(e) ?? 0) + s);
      let c = r.last_activity ?? r.time,
        l = i.get(e);
      (l === void 0 || c > l) && i.set(e, c), o.has(e) || (o.add(e), a.push(e));
    }
    r.push(t);
  }
  let c = [];
  for (let e of a) {
    if (n.has(e)) continue;
    let t = 0;
    for (let n of r) t = Math.max(t, n.get(e) ?? 0);
    c.push({
      message_id: e,
      chars: t,
      last_activity: i.get(e) ?? 0
    });
  }
  return c;
}

// ── FunctionDeclaration · Helper_1016_rR
export function Helper_1016_rR(e, t) {
  if (e.length === 0) return !1;
  let n = -1 / 0;
  for (let t of e) n = Math.max(n, t.last_activity);
  return t - n > Transcript_1010_wL;
}

// ── FunctionDeclaration · Component_1023
function Component_1023(e) {
  let t = e.phase === `up`,
    n = e.phase === `down` || e.down_streaming,
    r = n ? e.stalled ? BUBBLE_COLOR_TOKENS.error : BUBBLE_COLOR_TOKENS.downloadAccent : BUBBLE_COLOR_TOKENS.system,
    i = e.reduced_motion ? void 0 : `bubble_meter_pulse_ 1.2s ease-in-out infinite`;
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsxs(`span`, {
      style: {
        ...Transcript_1027_gR.meter,
        color: t ? BUBBLE_COLOR_TOKENS.runningAccent : BUBBLE_COLOR_TOKENS.system,
        ...(t && i ? {
          animation: i
        } : {})
      },
      children: [`↑ `, Helper_1019_sR(e.up)]
    }), jsxRuntime.jsxs(`span`, {
      style: {
        ...Transcript_1027_gR.meter,
        color: r,
        ...(n && i ? {
          animation: i
        } : {}),
        ...(e.reduced_motion ? {} : {
          transition: `color 600ms ease`
        })
      },
      children: [`↓ `, Helper_1019_sR(e.down)]
    }), e.elapsed_ms !== null && jsxRuntime.jsxs(`span`, {
      style: Transcript_1027_gR.timer,
      children: [`(`, Helper_1020_cR(e.elapsed_ms), `)`]
    })]
  });
}

// ── FunctionDeclaration · Component_1026
export function Component_1026({
  status: e,
  model_name: t,
  meter: n,
  agents_badge: r,
  on_toggle_agents: i,
  shells_badge: a,
  on_toggle_shells: o,
  attachments_badge: s,
  on_toggle_attachments: c,
  badge_attention: l,
  compacting_ms: u,
  scheduled_pill: d,
  mobile: f,
  ctx_usage: m
}) {
  let h = e === `running` ? `running` : e === `error` ? `error` : `idle`,
    g = h === `running` ? BUBBLE_COLOR_TOKENS.runningAccent : h === `error` ? BUBBLE_COLOR_TOKENS.error : BUBBLE_COLOR_TOKENS.system;
  return jsxRuntime.jsx(`div`, {
    style: {
      ...Transcript_1027_gR.outer,
      ...(f ? Transcript_1027_gR.outer_mobile : {})
    },
    children: jsxRuntime.jsxs(`div`, {
      style: {
        ...Transcript_1027_gR.left,
        ...(f ? Transcript_1027_gR.left_mobile : {})
      },
      children: [jsxRuntime.jsx(`span`, {
        style: {
          ...Transcript_1027_gR.dot,
          background: g
        }
      }), jsxRuntime.jsx(`span`, {
        style: {
          ...Transcript_1027_gR.label,
          color: g,
          ...(f ? {
            fontSize: UI_THEME_TOKENS.fontSize - 3
          } : {})
        },
        children: Util_1022_uR[h]
      }), (n.phase === `up` || n.phase === `down` || n.down_streaming || s?.uploading || u != null || d != null) && !n.reduced_motion && jsxRuntime.jsx(`style`, {
        children: Util_1022_dR
      }), u != null && function (e) {
        return jsxRuntime.jsx(`span`, {
          style: {
            ...Transcript_1027_gR.agents_badge,
            color: BUBBLE_COLOR_TOKENS.runningAccent,
            animation: `bubble_meter_pulse_ 1.2s ease-in-out infinite`
          },
          children: `compacting ${Helper_1025_mR(e)}`
        });
      }(u), d != null && function (e) {
        return jsxRuntime.jsx(`span`, {
          style: {
            ...Transcript_1027_gR.agents_badge,
            color: BUBBLE_COLOR_TOKENS.runningAccent,
            animation: `bubble_meter_pulse_ 2.4s ease-in-out infinite`
          },
          children: Helper_519_t3(e, Date.now())
        });
      }(d), Component_1023(n), r != null && (r.running > 0 || r.has_any) && function (e, t, n, r) {
        let i = e.running > 0;
        return jsxRuntime.jsx(`span`, {
          style: {
            ...Transcript_1027_gR.agents_badge,
            ...(r ? Transcript_1027_gR.agents_badge_mobile : {}),
            color: i ? BUBBLE_COLOR_TOKENS.runningAccent : BUBBLE_COLOR_TOKENS.system,
            animation: n ? `bubble_meter_pulse_ 1.2s ease-in-out infinite` : void 0
          },
          onClick: t,
          children: i ? `agents ${e.running}` : `agents`
        });
      }(r, i, l === !0 && !n.reduced_motion, f), a != null && (a.running > 0 || a.has_any) && function (e, t) {
        let n = e.running > 0;
        return jsxRuntime.jsx(`span`, {
          style: {
            ...Transcript_1027_gR.agents_badge,
            color: n ? BUBBLE_COLOR_TOKENS.runningAccent : BUBBLE_COLOR_TOKENS.system
          },
          onClick: t,
          children: n ? `shells ${e.running}` : `shells`
        });
      }(a, o), s != null && (s.count > 0 || s.has_any || s.uploading) && Component_1024(s, c), jsxRuntime.jsx(`span`, {
        style: {
          ...Transcript_1027_gR.model,
          ...(f ? Transcript_1027_gR.model_mobile : {})
        },
        children: t
      }), m != null && jsxRuntime.jsx(`span`, {
        style: Transcript_1027_gR.meter,
        children: m
      })]
    })
  });
}

// ── VariableDeclaration · Transcript_1027_gR, Transcript_1027_R
export var Transcript_1027_gR = {
    outer: {
      flexShrink: 0,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `flex-start`,
      overflow: `hidden`,
      gap: 10,
      padding: `6px 14px 9px`,
      borderTop: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}`
    },
    left: {
      display: `flex`,
      alignItems: `center`,
      gap: 8
    },
    dot: {
      width: 7,
      height: 7,
      borderRadius: `50%`,
      flexShrink: 0
    },
    label: {
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 11.5,
      fontWeight: 550,
      lineHeight: 1.4
    },
    meter: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 11,
      lineHeight: 1.4,
      fontVariantNumeric: `tabular-nums`
    },
    timer: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 11,
      lineHeight: 1.4,
      fontVariantNumeric: `tabular-nums`
    },
    model: {
      flexShrink: 0,
      padding: `1px 7px`,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      borderRadius: 999,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 10.8,
      lineHeight: 1.5,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      fontVariantNumeric: `tabular-nums`
    },
    agents_badge: {
      flexShrink: 0,
      padding: `1px 7px`,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      borderRadius: 999,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 10.8,
      lineHeight: 1.5,
      cursor: `pointer`,
      whiteSpace: `nowrap`,
      fontVariantNumeric: `tabular-nums`
    },
    agents_badge_mobile: {
      minHeight: 26,
      padding: `0 9px`,
      display: `inline-flex`,
      alignItems: `center`,
      boxSizing: `border-box`
    },
    outer_mobile: {
      padding: `4px 8px`
    },
    left_mobile: {
      flex: 1,
      minWidth: 0,
      overflowX: `auto`,
      scrollbarWidth: `none`,
      display: `flex`,
      alignItems: `center`,
      whiteSpace: `nowrap`
    },
    model_mobile: {
      flexShrink: 0,
      minWidth: `max-content`,
      overflow: `visible`,
      textOverflow: `clip`
    }
  },
  Transcript_1027_R = {
    active: `进行中`,
    waiting: `等待复查`,
    paused: `已暂停`,
    blocked: `需要处理`,
    done: `已验收`
  };

// ── VariableDeclaration · Transcript_1033_wR
export var Transcript_1033_wR = {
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
  silence: {
    whiteSpace: `pre-wrap`,
    wordBreak: `break-word`
  },
  agents: {
    marginTop: UI_THEME_TOKENS.spacing,
    display: `flex`,
    flexDirection: `column`,
    gap: Math.floor(UI_THEME_TOKENS.spacing / 2)
  },
  agents_label: {
    color: BUBBLE_COLOR_TOKENS.system
  },
  agent_row: {
    display: `flex`,
    alignItems: `baseline`,
    gap: Math.floor(UI_THEME_TOKENS.spacing / 2),
    whiteSpace: `pre-wrap`,
    wordBreak: `break-word`
  },
  agent_dot: {
    flexShrink: 0,
    whiteSpace: `pre`
  },
  agent_desc: {
    color: UI_THEME_TOKENS.foreground
  },
  agent_meta: {
    color: BUBBLE_COLOR_TOKENS.system
  },
  more: {
    color: BUBBLE_COLOR_TOKENS.timestamp
  },
  token_line: {
    marginTop: UI_THEME_TOKENS.spacing,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    whiteSpace: `pre-wrap`
  }
};

// ── VariableDeclaration · Transcript_1035_ER, Transcript_1035_ez, Transcript_1035_tz, Transcript_1035_nz
export var Transcript_1035_ER = {
    ribbon: {
      flexShrink: 0,
      margin: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px 0`,
      padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      textAlign: `center`,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    }
  },
  Transcript_1035_ez = `(prefers-reduced-motion: reduce)`,
  Transcript_1035_tz = [],
  Transcript_1035_nz = [];

// ── FunctionDeclaration · Helper_1053_Sz
export function Helper_1053_Sz(e) {
  switch (e) {
    case `running`:
      return BUBBLE_COLOR_TOKENS.runningAccent;
    case `failed`:
      return BUBBLE_COLOR_TOKENS.error;
    case `completed`:
      return BUBBLE_COLOR_TOKENS.downloadAccent;
    case `killed`:
    case `ended`:
    case `unknown`:
      return BUBBLE_COLOR_TOKENS.system;
  }
}

// ── VariableDeclaration · Transcript_1055_wz
export var Transcript_1055_wz = {
  root: {
    flex: 1,
    minHeight: 0,
    overflowY: `auto`,
    display: `flex`,
    flexDirection: `column`,
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 1,
    lineHeight: UI_THEME_TOKENS.lineHeight
  },
  row: {
    display: `flex`,
    alignItems: `center`,
    gap: Math.floor(UI_THEME_TOKENS.spacing / 2),
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing}px`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderLeft: `2px solid transparent`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    cursor: `pointer`,
    flexShrink: 0
  },
  row_selected: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    borderLeft: `2px solid ${BUBBLE_COLOR_TOKENS.userAccent}`
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: `50%`,
    flexShrink: 0
  },
  text_col: {
    minWidth: 0,
    display: `flex`,
    flexDirection: `column`
  },
  title: {
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    whiteSpace: `nowrap`,
    overflow: `hidden`,
    textOverflow: `ellipsis`
  },
  subtitle: {
    color: BUBBLE_COLOR_TOKENS.system,
    fontSize: UI_THEME_TOKENS.fontSize - 3,
    whiteSpace: `nowrap`,
    overflow: `hidden`,
    textOverflow: `ellipsis`
  }
};

// ── VariableDeclaration · Transcript_1060_nB
export var Transcript_1060_nB = {
  root: {
    flex: 1,
    minHeight: 0,
    display: `flex`,
    flexDirection: `column`
  },
  empty: {
    flex: 1,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 1
  },
  header: {
    flexShrink: 0,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `space-between`,
    gap: UI_THEME_TOKENS.spacing,
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing}px`,
    borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`
  },
  title: {
    minWidth: 0,
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    whiteSpace: `nowrap`,
    overflow: `hidden`,
    textOverflow: `ellipsis`
  },
  confirm: {
    flexShrink: 0,
    display: `flex`,
    alignItems: `center`,
    gap: Math.floor(UI_THEME_TOKENS.spacing / 2)
  },
  kill: {
    flexShrink: 0,
    padding: `0 ${UI_THEME_TOKENS.spacing}px`,
    border: `1px solid ${BUBBLE_COLOR_TOKENS.error}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    color: BUBBLE_COLOR_TOKENS.error,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    cursor: `pointer`
  },
  cancel: {
    flexShrink: 0,
    padding: `0 ${UI_THEME_TOKENS.spacing}px`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    cursor: `pointer`
  },
  disabled: {
    opacity: .6,
    cursor: `default`
  },
  hint: {
    flexShrink: 0,
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2
  },
  notice: {
    flexShrink: 0,
    padding: `2px ${UI_THEME_TOKENS.spacing}px`,
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 3
  },
  body: {
    flex: 1,
    minHeight: 0,
    margin: 0,
    overflow: `auto`,
    padding: UI_THEME_TOKENS.spacing,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    whiteSpace: `pre-wrap`,
    wordBreak: `break-all`
  }
};

// ── VariableDeclaration · Transcript_1062_iB
export var Transcript_1062_iB = {
  root: {
    position: `absolute`,
    inset: 0,
    zIndex: 30,
    display: `flex`,
    padding: UI_THEME_TOKENS.spacing * 2,
    background: Helper_723_Z(UI_THEME_TOKENS.background, .8)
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
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing}px`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    cursor: `pointer`
  },
  main: {
    flex: 1,
    minHeight: 0,
    display: `flex`
  },
  list_col: {
    width: `36%`,
    minHeight: 0,
    display: `flex`,
    flexDirection: `column`,
    borderRight: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`
  },
  out_col: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: `flex`,
    flexDirection: `column`
  }
};

// ── VariableDeclaration · Transcript_1072_hB, Transcript_1072_gB, Transcript_1072_B, Transcript_1072_vB, Transcript_1072_yB, Transcript_1072_bB, Transcript_1072_xB, Transcript_1072_SB, …
export var Transcript_1072_hB = {
    root: {
      position: `absolute`,
      left: 0,
      bottom: `calc(100% + ${UI_THEME_TOKENS.spacing}px)`,
      width: `min(460px, 100%)`,
      display: `flex`,
      flexDirection: `column`,
      gap: UI_THEME_TOKENS.spacing,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .94),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
      borderRadius: UI_THEME_TOKENS.radius - 2,
      boxShadow: `0 14px 34px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .16)}`,
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
      zIndex: 60,
      color: UI_THEME_TOKENS.foreground
    },
    root_mobile: {
      left: 0,
      right: 0,
      width: `auto`
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`
    },
    title: {
      fontSize: UI_THEME_TOKENS.fontSize - 1.5,
      fontWeight: 650,
      display: `inline-flex`,
      alignItems: `baseline`,
      gap: 6
    },
    cmd: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .12),
      borderRadius: 5,
      padding: `1px 6px`
    },
    sub: {
      fontWeight: 400,
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: UI_THEME_TOKENS.fontSize - 3
    },
    close: {
      background: `none`,
      border: `none`,
      color: BUBBLE_COLOR_TOKENS.system,
      cursor: `pointer`,
      fontSize: UI_THEME_TOKENS.fontSize + 1,
      padding: 0,
      lineHeight: 1
    },
    close_mobile: {
      minWidth: 44,
      minHeight: 44
    },
    input: {
      width: `100%`,
      boxSizing: `border-box`,
      resize: `none`,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .35)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .6),
      borderRadius: 10,
      padding: `${UI_THEME_TOKENS.spacing}px`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      color: UI_THEME_TOKENS.foreground,
      outline: `none`
    },
    footer: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`
    },
    hint: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: UI_THEME_TOKENS.fontSize - 3
    },
    send: {
      border: `none`,
      borderRadius: 10,
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
      background: `var(--sessionDae-btn-bg)`,
      color: `var(--sessionDae-btn-ink)`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 1.5,
      cursor: `pointer`
    },
    send_disabled: {
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.system, .35),
      cursor: `default`
    }
  },
  Transcript_1072_gB = `\x1B`,
  Transcript_1072_B = ``,
  Transcript_1072_vB = `@keyframes bubble_stop_spin_ { to { transform: rotate(360deg); } }`,
  Transcript_1072_yB = 500,
  Transcript_1072_bB = 1e3,
  Transcript_1072_xB = 160,
  Transcript_1072_SB = [],
  Transcript_1072_CB = new Map();

// ── FunctionDeclaration · Helper_1077_aV
function Helper_1077_aV(e) {
  switch (e) {
    case `muted`:
      return BUBBLE_COLOR_TOKENS.compactDim;
    case `accent`:
      return BUBBLE_COLOR_TOKENS.userAccent;
    case `ok`:
      return BUBBLE_COLOR_TOKENS.diffAdd;
    case `warn`:
      return BUBBLE_COLOR_TOKENS.runningAccent;
    case `error`:
      return BUBBLE_COLOR_TOKENS.error;
    default:
      return UI_THEME_TOKENS.foreground;
  }
}

// ── FunctionDeclaration · WithRowsView2
function WithRowsView2({
  rows: e
}) {
  return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: e.map((e, t) => jsxRuntime.jsxs(`div`, {
      style: Composer_1076_iV.row,
      children: [jsxRuntime.jsx(`span`, {
        style: Composer_1076_iV.row_label,
        children: e.label
      }), jsxRuntime.jsx(`span`, {
        style: {
          ...Composer_1076_iV.row_value,
          color: Helper_1077_aV(e.tone),
          fontFamily: e.mono ? UI_THEME_TOKENS.fontFamilyMono : UI_THEME_TOKENS.fontFamilyUi
        },
        children: e.value
      })]
    }, t))
  });
}

// ── FunctionDeclaration · WithTable
function WithTable({
  table: e
}) {
  return jsxRuntime.jsx(`div`, {
    style: Composer_1076_iV.table_wrap,
    children: jsxRuntime.jsxs(`table`, {
      style: Composer_1076_iV.table,
      children: [jsxRuntime.jsx(`thead`, {
        children: jsxRuntime.jsx(`tr`, {
          children: e.columns.map((e, t) => jsxRuntime.jsx(`th`, {
            style: {
              ...Composer_1076_iV.th,
              textAlign: e.align ?? `left`,
              fontFamily: e.mono ? UI_THEME_TOKENS.fontFamilyMono : UI_THEME_TOKENS.fontFamilyUi
            },
            children: e.label
          }, t))
        })
      }), jsxRuntime.jsx(`tbody`, {
        children: e.rows.map((t, n) => jsxRuntime.jsx(`tr`, {
          children: e.columns.map((e, n) => {
            let r = t.cells[n];
            return jsxRuntime.jsx(`td`, {
              style: {
                ...Composer_1076_iV.td,
                textAlign: e.align ?? `left`,
                whiteSpace: function (e, t) {
                  return t === `right` || e.length <= 24 ? `nowrap` : `wrap`;
                }(r?.text ?? ``, e.align) === `nowrap` ? `nowrap` : `normal`,
                color: Helper_1077_aV(r?.tone),
                fontFamily: (r?.mono ?? e.mono) === !0 ? UI_THEME_TOKENS.fontFamilyMono : UI_THEME_TOKENS.fontFamilyUi
              },
              children: r?.text ?? ``
            }, n);
          })
        }, n))
      })]
    })
  });
}

// ── FunctionDeclaration · WithItemsView2
function WithItemsView2({
  items: e
}) {
  return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: e.map((e, t) => jsxRuntime.jsxs(`div`, {
      style: Composer_1076_iV.item,
      children: [jsxRuntime.jsxs(`div`, {
        style: Composer_1076_iV.item_head,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            ...Composer_1076_iV.item_title,
            color: Helper_1077_aV(e.tone),
            fontFamily: e.mono ? UI_THEME_TOKENS.fontFamilyMono : UI_THEME_TOKENS.fontFamilyUi
          },
          children: e.title
        }), e.meta !== void 0 && e.meta !== `` ? jsxRuntime.jsx(`span`, {
          style: Composer_1076_iV.item_meta,
          children: e.meta
        }) : null]
      }), e.subtitle !== void 0 && e.subtitle !== `` ? jsxRuntime.jsx(`div`, {
        style: {
          ...Composer_1076_iV.item_subtitle,
          fontFamily: e.mono ? UI_THEME_TOKENS.fontFamilyMono : UI_THEME_TOKENS.fontFamilyUi
        },
        children: e.subtitle
      }) : null]
    }, t))
  });
}

// ── FunctionDeclaration · WithSection
export function WithSection({
  section: e
}) {
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [e.rows !== void 0 && e.rows.length > 0 ? jsxRuntime.jsx(WithRowsView2, {
      rows: e.rows
    }) : null, e.table === void 0 ? null : jsxRuntime.jsx(WithTable, {
      table: e.table
    }), e.items !== void 0 && e.items.length > 0 ? jsxRuntime.jsx(WithItemsView2, {
      items: e.items
    }) : null, e.note !== void 0 && e.note !== `` ? jsxRuntime.jsx(WithText6, {
      text: e.note
    }) : null]
  });
}

// ── FunctionDeclaration · WithMeter
export function WithMeter({
  meter: e
}) {
  let t = e.max > 0 ? e.value / e.max : 0,
    n = Math.max(0, Math.min(100, t * 100)),
    r = e.caption ?? `${e.value}${e.max > 0 ? `/${e.max}` : ``}`;
  return jsxRuntime.jsxs(`div`, {
    style: Composer_1076_iV.meter,
    children: [jsxRuntime.jsxs(`div`, {
      style: Composer_1076_iV.meter_head,
      children: [jsxRuntime.jsx(`span`, {
        style: Composer_1076_iV.meter_label,
        children: e.label
      }), jsxRuntime.jsx(`span`, {
        style: Composer_1076_iV.meter_caption,
        children: r
      })]
    }), jsxRuntime.jsx(`div`, {
      style: Composer_1076_iV.meter_track,
      children: jsxRuntime.jsx(`div`, {
        style: {
          ...Composer_1076_iV.meter_fill,
          width: `${n}%`,
          background: e.tone === void 0 ? BUBBLE_COLOR_TOKENS.userAccent : Helper_1077_aV(e.tone)
        }
      })
    })]
  });
}

// ── FunctionDeclaration · Helper_1087_hV
function Helper_1087_hV(e) {
  return e.startsWith(`+++`) || e.startsWith(`---`) ? BUBBLE_COLOR_TOKENS.diffContext : e.startsWith(`@@`) ? BUBBLE_COLOR_TOKENS.userAccent : e.startsWith(`+`) ? BUBBLE_COLOR_TOKENS.diffAdd : e.startsWith(`-`) ? BUBBLE_COLOR_TOKENS.diffRemove : BUBBLE_COLOR_TOKENS.diffContext;
}

// ── FunctionDeclaration · WithFileView
export function WithFileView({
  file: e
}) {
  let t = e.added !== void 0 || e.removed !== void 0;
  return jsxRuntime.jsxs(`div`, {
    style: Composer_1076_iV.file,
    children: [jsxRuntime.jsxs(`div`, {
      style: Composer_1076_iV.file_head,
      children: [jsxRuntime.jsx(`span`, {
        style: Composer_1076_iV.file_path,
        children: e.path
      }), e.status !== void 0 && e.status !== `` ? jsxRuntime.jsx(`span`, {
        style: Composer_1076_iV.file_status,
        children: e.status
      }) : null, t ? jsxRuntime.jsxs(`span`, {
        style: Composer_1076_iV.file_stats,
        children: [jsxRuntime.jsxs(`span`, {
          style: {
            color: BUBBLE_COLOR_TOKENS.diffAdd
          },
          children: [`+`, e.added ?? 0]
        }), jsxRuntime.jsxs(`span`, {
          style: {
            color: BUBBLE_COLOR_TOKENS.diffRemove
          },
          children: [` -`, e.removed ?? 0]
        })]
      }) : null]
    }), e.note !== void 0 && e.note !== `` ? jsxRuntime.jsx(WithText6, {
      text: e.note
    }) : null, e.patch !== void 0 && e.patch !== `` ? jsxRuntime.jsx(`div`, {
      style: Composer_1076_iV.patch,
      children: e.patch.split(`
`).map((e, t) => jsxRuntime.jsx(`div`, {
        style: {
          color: Helper_1087_hV(e)
        },
        children: e === `` ? ` ` : e
      }, t))
    }) : null]
  });
}

// ── FunctionDeclaration · WithView7
export function WithView7({
  view: e
}) {
  switch (e.kind) {
    case `context`:
      return jsxRuntime.jsx(WithView5, {
        view: e
      });
    case `sections`:
      return jsxRuntime.jsx(WithView4, {
        view: e
      });
    case `diff`:
      return jsxRuntime.jsx(WithView6, {
        view: e
      });
  }
}

// ── VariableDeclaration · Transcript_1092_bV
export var Transcript_1092_bV = {
  card: {
    position: `fixed`,
    right: 24,
    bottom: 24,
    width: 480,
    maxWidth: `calc(100vw - 48px)`,
    maxHeight: `60vh`,
    display: `flex`,
    flexDirection: `column`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .9),
    color: UI_THEME_TOKENS.foreground,
    zIndex: 1e3,
    overflow: `hidden`,
    borderRadius: UI_THEME_TOKENS.radius - 4,
    boxShadow: `0 6px 18px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .3)}`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    outline: `none`
  },
  card_mobile: {
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: `auto`,
    maxWidth: `100%`,
    maxHeight: `none`,
    borderRadius: 0,
    zIndex: 1100
  },
  header: {
    padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
    borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`
  },
  header_line: {
    display: `flex`,
    alignItems: `center`,
    gap: `${UI_THEME_TOKENS.spacing / 2}px`,
    minWidth: 0
  },
  header_spacer: {
    flex: 1,
    minWidth: UI_THEME_TOKENS.spacing
  },
  prompt: {
    flexShrink: 0,
    color: BUBBLE_COLOR_TOKENS.userAccent,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono
  },
  name: {
    flexShrink: 0,
    fontWeight: 700
  },
  args: {
    flexShrink: 1,
    minWidth: 0,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  },
  chip: {
    flexShrink: 0,
    fontSize: UI_THEME_TOKENS.fontSize - 3,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
    borderRadius: `999px`,
    padding: `0 8px`,
    lineHeight: 1.6
  },
  close_btn: {
    flexShrink: 0,
    background: `none`,
    border: `none`,
    color: BUBBLE_COLOR_TOKENS.system,
    cursor: `pointer`,
    fontSize: UI_THEME_TOKENS.fontSize + 2,
    padding: 0,
    lineHeight: 1
  },
  close_btn_mobile: {
    minWidth: 44,
    minHeight: 44
  },
  subheader: {
    display: `flex`,
    alignItems: `baseline`,
    gap: `${UI_THEME_TOKENS.spacing}px`,
    marginTop: `${UI_THEME_TOKENS.spacing / 2}px`,
    minWidth: 0
  },
  subheader_title: {
    flexShrink: 0,
    fontWeight: 600,
    color: UI_THEME_TOKENS.foreground
  },
  subheader_summary: {
    flexShrink: 1,
    minWidth: 0,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    fontSize: UI_THEME_TOKENS.fontSize - 2
  },
  body: {
    padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
    overflowY: `auto`,
    flex: 1
  },
  text_body: {
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 1,
    lineHeight: 1.5,
    color: BUBBLE_COLOR_TOKENS.compactDim
  },
  text_body_fixed: {
    whiteSpace: `pre`,
    overflowX: `auto`
  },
  text_body_flow: {
    whiteSpace: `pre-wrap`,
    wordBreak: `break-word`
  },
  placeholder: {
    color: BUBBLE_COLOR_TOKENS.timestamp,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    whiteSpace: `pre-wrap`,
    wordBreak: `break-word`,
    margin: `${UI_THEME_TOKENS.spacing / 2}px 0 0`
  }
};
