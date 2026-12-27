// sessionDae/client/src/modules/transcript/part-4.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：transcript — 对话渲染：气泡/终端双模式、结构化事件折叠、Markdown/代码/公式、工具调用卡片、最小地图与运行统计。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Assistant_1225_Q } from "../assistant/part-3.ts";
import { WithTodoView } from "../auth/part-2.ts";
import { Icon } from "../icons/part-1.ts";
import { Nodes_1154_dW } from "../nodes/part-2.ts";
import { Helper_187_ts } from "../shared/part-1.ts";
import { Helper_723_Z } from "../shared/part-3.ts";
import { Helper_1159_W, Helper_1160_vW, Helper_1161_yW, Set_Util_1171_dG, Set_Util_1171_uG, Util_1171_dG, Util_1171_uG } from "../shared/part-4.ts";
import { Connection_1231_cJ } from "../store/part-1.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "./part-1.ts";

// ── VariableDeclaration · Transcript_1105_oH, Transcript_1105_sH
export var Transcript_1105_oH = {
    panel: {
      display: `flex`,
      flexDirection: `column`,
      width: 380,
      maxWidth: `90vw`,
      maxHeight: `min(64vh, 560px)`,
      overflow: `hidden`,
      borderRadius: UI_THEME_TOKENS.radius,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .12)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .95),
      boxShadow: `0 18px 42px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .28)}, 0 2px 8px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .14)}`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 1,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      gap: UI_THEME_TOKENS.spacing,
      flexShrink: 0,
      padding: `${UI_THEME_TOKENS.spacing * 1.5}px ${UI_THEME_TOKENS.spacing * 2}px`,
      borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .035),
      color: BUBBLE_COLOR_TOKENS.system
    },
    title: {
      minWidth: 0,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      color: UI_THEME_TOKENS.foreground,
      fontWeight: 650,
      letterSpacing: .1
    },
    close: {
      flexShrink: 0,
      whiteSpace: `nowrap`,
      padding: `5px 8px`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .55),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .12)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .24),
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      fontWeight: 600,
      lineHeight: 1.25,
      userSelect: `none`,
      cursor: `pointer`
    },
    list: {
      flex: `0 1 auto`,
      overflowY: `auto`,
      padding: UI_THEME_TOKENS.spacing
    },
    empty: {
      padding: `${UI_THEME_TOKENS.spacing * 3}px ${UI_THEME_TOKENS.spacing * 2}px`,
      textAlign: `center`,
      color: BUBBLE_COLOR_TOKENS.system
    },
    row: {
      display: `flex`,
      alignItems: `center`,
      gap: UI_THEME_TOKENS.spacing,
      minHeight: 56,
      marginBottom: UI_THEME_TOKENS.spacing,
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .75),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .24)
    },
    row_body: {
      display: `flex`,
      alignItems: `center`,
      gap: UI_THEME_TOKENS.spacing * 1.25,
      flex: 1,
      minWidth: 0,
      overflow: `hidden`,
      cursor: `pointer`
    },
    thumb: {
      width: 36,
      height: 36,
      flexShrink: 0,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
      objectFit: `cover`
    },
    type_icon: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      width: 36,
      height: 36,
      flexShrink: 0,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .12),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .24)}`,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      fontWeight: 700,
      letterSpacing: .3
    },
    name: {
      flex: 1,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      color: UI_THEME_TOKENS.foreground,
      fontWeight: 600
    },
    size: {
      flexShrink: 0,
      whiteSpace: `nowrap`,
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3
    },
    ready: {
      display: `inline-flex`,
      alignItems: `center`,
      flexShrink: 0,
      whiteSpace: `nowrap`,
      padding: `3px 7px`,
      borderRadius: 999,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.downloadAccent, .24)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.downloadAccent, .12),
      color: BUBBLE_COLOR_TOKENS.downloadAccent,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      fontWeight: 650,
      lineHeight: 1.25
    },
    failed: {
      display: `inline-flex`,
      alignItems: `center`,
      flexShrink: 0,
      whiteSpace: `nowrap`,
      maxWidth: 180,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      padding: `3px 7px`,
      borderRadius: 999,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.error, .24)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.error, .1),
      color: BUBBLE_COLOR_TOKENS.error,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      fontWeight: 600,
      lineHeight: 1.25
    },
    retry: {
      flexShrink: 0,
      whiteSpace: `nowrap`,
      padding: `4px 6px`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .45),
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      fontWeight: 600,
      userSelect: `none`,
      cursor: `pointer`
    },
    progress_wrap: {
      display: `flex`,
      alignItems: `center`,
      flexShrink: 0,
      gap: Math.floor(UI_THEME_TOKENS.spacing / 2)
    },
    progress_track: {
      width: 72,
      height: 5,
      overflow: `hidden`,
      borderRadius: 999,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .12)
    },
    progress_fill: {
      height: `100%`,
      borderRadius: 999,
      background: BUBBLE_COLOR_TOKENS.runningAccent
    },
    progress_text: {
      whiteSpace: `nowrap`,
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      fontWeight: 600
    },
    delete: {
      flexShrink: 0,
      whiteSpace: `nowrap`,
      padding: `4px 6px`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .45),
      color: BUBBLE_COLOR_TOKENS.error,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      fontWeight: 600,
      userSelect: `none`,
      cursor: `pointer`
    },
    footer: {
      flexShrink: 0,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      minHeight: 42,
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 2}px`,
      borderTop: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .025),
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      fontWeight: 550,
      textAlign: `center`,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      cursor: `pointer`
    }
  },
  Transcript_1105_sH = {
    overlay: {
      position: `fixed`,
      inset: 0,
      zIndex: 100,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      background: Helper_723_Z(UI_THEME_TOKENS.background, .8)
    },
    card: {
      display: `flex`,
      flexDirection: `column`,
      gap: UI_THEME_TOKENS.spacing * 2,
      width: 380,
      maxWidth: `90vw`,
      padding: UI_THEME_TOKENS.spacing * 3,
      borderRadius: UI_THEME_TOKENS.radius,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 1,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    message: {
      wordBreak: `break-all`
    },
    buttons: {
      display: `flex`,
      justifyContent: `flex-end`,
      gap: UI_THEME_TOKENS.spacing * 2
    },
    confirm_button: {
      padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .75),
      background: `linear-gradient(135deg, ${BUBBLE_COLOR_TOKENS.userGradientFrom}, ${BUBBLE_COLOR_TOKENS.userGradientTo})`,
      color: BUBBLE_COLOR_TOKENS.userText,
      boxShadow: `0 6px 16px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userGradientFrom, .3)}`,
      whiteSpace: `nowrap`,
      cursor: `pointer`
    },
    cancel_button: {
      padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      color: BUBBLE_COLOR_TOKENS.system,
      whiteSpace: `nowrap`,
      cursor: `pointer`
    }
  };

// ── VariableDeclaration · DialogStyles
export var DialogStyles = {
  card: {
    flexShrink: 0,
    width: `100%`,
    maxWidth: 820,
    margin: `0 auto`,
    minWidth: 0,
    boxSizing: `border-box`,
    display: `flex`,
    flexDirection: `column`,
    background: BUBBLE_COLOR_TOKENS.toolCardBg,
    border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
    borderRadius: UI_THEME_TOKENS.radius - 2,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: UI_THEME_TOKENS.foreground,
    boxShadow: `0 12px 32px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .35)}`,
    overflow: `hidden`
  },
  header: {
    display: `flex`,
    alignItems: `center`,
    gap: UI_THEME_TOKENS.spacing,
    flexShrink: 0,
    flexWrap: `wrap`,
    padding: `11px 14px 0`
  },
  chip: {
    display: `inline-flex`,
    alignItems: `center`,
    fontSize: 11.5,
    fontWeight: 600,
    letterSpacing: .2,
    color: BUBBLE_COLOR_TOKENS.userAccent,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .12),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .28)}`,
    borderRadius: 6,
    padding: `3px 8px`,
    lineHeight: 1.4
  },
  badge: {
    fontSize: 10.5,
    fontWeight: 550,
    color: BUBBLE_COLOR_TOKENS.compactDim,
    border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
    borderRadius: 999,
    padding: `2px 7px`,
    lineHeight: 1.4
  },
  badge_accent: {
    color: BUBBLE_COLOR_TOKENS.userAccent,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .3)}`,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .08)
  },
  spacer: {
    flex: 1,
    minWidth: UI_THEME_TOKENS.spacing
  },
  step: {
    display: `flex`,
    alignItems: `center`,
    gap: 6,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    fontSize: 11.5
  },
  segs: {
    display: `flex`,
    gap: 4
  },
  seg: {
    display: `block`,
    width: 16,
    height: 3,
    borderRadius: 99,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)
  },
  seg_done: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .55)
  },
  seg_on: {
    background: BUBBLE_COLOR_TOKENS.userAccent
  },
  cancel_button: {
    appearance: `none`,
    border: `1px solid transparent`,
    background: `transparent`,
    color: BUBBLE_COLOR_TOKENS.system,
    width: 28,
    height: 28,
    padding: 0,
    borderRadius: 8,
    cursor: `pointer`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: 13,
    lineHeight: 1,
    display: `inline-flex`,
    alignItems: `center`,
    justifyContent: `center`
  },
  body: {
    display: `flex`,
    flexDirection: `column`,
    flex: 1,
    minHeight: 0,
    maxHeight: `60vh`,
    overflowX: `hidden`,
    overflowY: `auto`,
    padding: `6px 14px 0`
  },
  cancel_button_mobile: {
    minHeight: 44,
    minWidth: 44
  },
  card_mobile: {
    maxWidth: `100%`
  },
  header_mobile: {
    paddingTop: 10,
    gap: 6
  },
  body_mobile: {
    maxHeight: `48vh`
  }
};

// ── VariableDeclaration · Transcript_1115_bH, Transcript_1115_xH
export var Transcript_1115_bH = {
    action_area: {
      display: `flex`,
      flexDirection: `column`,
      gap: UI_THEME_TOKENS.spacing,
      flexShrink: 0,
      borderTop: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      padding: `10px 0 14px`
    }
  },
  Transcript_1115_xH = `min(30vh, 200px)`;

// ── VariableDeclaration · Transcript_1117_CH
export var Transcript_1117_CH = {
  options_scroll: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flex: 1,
    minHeight: Transcript_1115_xH,
    overflowY: `auto`,
    padding: `0 0 2px`
  },
  option: {
    display: `flex`,
    alignItems: `flex-start`,
    gap: 12,
    textAlign: `left`,
    cursor: `pointer`,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .02),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: 10,
    padding: `11px 13px`,
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    flexShrink: 0
  },
  option_selected: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .1),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .55)}`
  },
  checkbox: {
    flex: `0 0 auto`,
    width: 16,
    height: 16,
    marginTop: 2,
    borderRadius: 4,
    border: `1.5px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .22)}`,
    background: `transparent`,
    boxSizing: `border-box`,
    display: `inline-flex`,
    alignItems: `center`,
    justifyContent: `center`,
    fontSize: 10,
    fontWeight: 700,
    lineHeight: 1,
    color: UI_THEME_TOKENS.background
  },
  checkbox_on: {
    border: `1.5px solid ${BUBBLE_COLOR_TOKENS.userAccent}`,
    background: BUBBLE_COLOR_TOKENS.userAccent
  },
  option_text: {
    display: `flex`,
    flexDirection: `column`,
    gap: 2,
    minWidth: 0,
    flex: 1
  },
  option_label: {
    display: `block`,
    fontSize: 14,
    fontWeight: 550,
    color: UI_THEME_TOKENS.foreground
  },
  option_desc: {
    display: `block`,
    fontSize: 12.5,
    color: BUBBLE_COLOR_TOKENS.compactDim,
    lineHeight: 1.55
  },
  action_row: {
    display: `flex`,
    gap: UI_THEME_TOKENS.spacing,
    alignItems: `center`,
    flexShrink: 0
  },
  input_box: {
    flex: 1,
    minWidth: 0,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .03),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
    borderRadius: 8,
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: 13,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    padding: `7px 11px`
  },
  input_submit: {
    background: BUBBLE_COLOR_TOKENS.userAccent,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
    borderRadius: 8,
    color: UI_THEME_TOKENS.background,
    cursor: `pointer`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: 13,
    fontWeight: 550,
    padding: `7px 15px`,
    whiteSpace: `nowrap`
  },
  input_submit_disabled: {
    opacity: .5,
    cursor: `default`
  },
  option_mobile: {
    width: `100%`,
    minHeight: 44
  },
  action_row_mobile: {
    flexDirection: `column`
  },
  input_submit_mobile: {
    width: `100%`,
    minHeight: 44
  },
  input_box_mobile: {
    fontSize: 16,
    minHeight: 44
  }
};

// ── VariableDeclaration · Transcript_1120_EH, Transcript_1120_eU
export var Transcript_1120_EH = {
    options_scroll: {
      display: `flex`,
      flexDirection: `column`,
      gap: UI_THEME_TOKENS.spacing,
      flex: 1,
      minHeight: Transcript_1115_xH,
      overflowY: `auto`,
      padding: `0 0 2px`
    },
    option: {
      display: `flex`,
      alignItems: `flex-start`,
      gap: 12,
      textAlign: `left`,
      cursor: `pointer`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .02),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: 10,
      padding: `11px 13px`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      flexShrink: 0
    },
    option_selected: {
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .1),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .55)}`
    },
    indicator: {
      flex: `0 0 auto`,
      width: 16,
      height: 16,
      marginTop: 2,
      borderRadius: 999,
      border: `1.5px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .22)}`,
      background: `transparent`,
      boxSizing: `border-box`,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`
    },
    indicator_on: {
      border: `1.5px solid ${BUBBLE_COLOR_TOKENS.userAccent}`,
      background: BUBBLE_COLOR_TOKENS.userAccent
    },
    indicator_dot: {
      width: 6,
      height: 6,
      borderRadius: 999,
      background: `transparent`
    },
    indicator_dot_on: {
      background: BUBBLE_COLOR_TOKENS.white
    },
    option_text: {
      display: `flex`,
      flexDirection: `column`,
      gap: 2,
      minWidth: 0,
      flex: 1
    },
    option_label: {
      display: `block`,
      fontSize: 14,
      fontWeight: 550,
      color: UI_THEME_TOKENS.foreground
    },
    option_desc: {
      display: `block`,
      fontSize: 12.5,
      color: BUBBLE_COLOR_TOKENS.compactDim,
      lineHeight: 1.55
    },
    escape_hint: {
      fontSize: 11,
      color: BUBBLE_COLOR_TOKENS.system,
      letterSpacing: .3
    },
    action_row: {
      display: `flex`,
      gap: UI_THEME_TOKENS.spacing,
      alignItems: `center`,
      flexShrink: 0
    },
    note_box: {
      flex: 1,
      minWidth: 0,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .03),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      borderRadius: 8,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 13,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      padding: `7px 11px`,
      outline: `none`
    },
    escape_action: {
      background: `transparent`,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      borderRadius: 8,
      color: BUBBLE_COLOR_TOKENS.compactDim,
      cursor: `pointer`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 13,
      fontWeight: 550,
      padding: `7px 15px`,
      whiteSpace: `nowrap`
    },
    escape_action_send: {
      background: BUBBLE_COLOR_TOKENS.userAccent,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      color: UI_THEME_TOKENS.background
    },
    submit_button: {
      background: BUBBLE_COLOR_TOKENS.userAccent,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      borderRadius: 8,
      color: UI_THEME_TOKENS.background,
      cursor: `pointer`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 13,
      fontWeight: 550,
      padding: `7px 15px`,
      whiteSpace: `nowrap`
    },
    submit_disabled: {
      opacity: .5,
      cursor: `default`
    },
    option_mobile: {
      width: `100%`,
      minHeight: 44
    },
    action_row_mobile: {
      flexDirection: `column`,
      alignItems: `stretch`
    },
    submit_button_mobile: {
      width: `100%`,
      minHeight: 44
    },
    note_box_mobile: {
      fontSize: 16,
      minHeight: 44
    }
  },
  Transcript_1120_eU = [];

// ── VariableDeclaration · Transcript_1122_nU
export var Transcript_1122_nU = {
  body: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flex: 1,
    minHeight: 0
  },
  head: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flexShrink: 1,
    minHeight: 0,
    maxHeight: `32vh`,
    overflowY: `auto`
  },
  title: {
    color: UI_THEME_TOKENS.foreground,
    fontSize: UI_THEME_TOKENS.fontSize + 2,
    fontWeight: 600
  },
  text: {
    color: UI_THEME_TOKENS.foreground,
    whiteSpace: `pre-wrap`
  }
};

// ── VariableDeclaration · Transcript_1128_cU
export var Transcript_1128_cU = {
  body: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flex: 1,
    minHeight: 0
  },
  head: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flexShrink: 1,
    minHeight: 0,
    maxHeight: `32vh`,
    overflowY: `auto`
  },
  title: {
    color: UI_THEME_TOKENS.foreground,
    fontSize: UI_THEME_TOKENS.fontSize + 2,
    fontWeight: 600,
    flexShrink: 0
  },
  question: {
    color: UI_THEME_TOKENS.foreground,
    fontSize: 15,
    fontWeight: 600,
    lineHeight: 1.6,
    whiteSpace: `pre-wrap`,
    flexShrink: 0
  },
  text: {
    color: UI_THEME_TOKENS.foreground,
    whiteSpace: `pre-wrap`,
    flexShrink: 0
  },
  summary: {
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    whiteSpace: `pre-wrap`,
    flexShrink: 0
  },
  plan: {
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 1,
    lineHeight: 1.55,
    whiteSpace: `pre-wrap`,
    wordBreak: `break-word`,
    flexShrink: 0,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .03),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
    borderRadius: 8,
    padding: `8px 10px`
  }
};

// ── VariableDeclaration · Transcript_1143_CU
export var Transcript_1143_CU = {
  body: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flex: 1,
    minHeight: 0
  },
  head: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flexShrink: 1,
    minHeight: 0,
    maxHeight: `24vh`,
    overflowY: `auto`
  },
  title: {
    color: UI_THEME_TOKENS.foreground,
    fontSize: UI_THEME_TOKENS.fontSize + 2,
    fontWeight: 600,
    flexShrink: 0
  },
  text: {
    color: UI_THEME_TOKENS.foreground,
    whiteSpace: `pre-wrap`,
    flexShrink: 0
  },
  url_line: {
    color: BUBBLE_COLOR_TOKENS.userAccent,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 1,
    wordBreak: `break-all`,
    flexShrink: 0
  },
  fields: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing,
    flex: 1,
    minHeight: Transcript_1115_xH,
    overflowY: `auto`,
    padding: `0 0 2px`
  },
  field: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing / 2
  },
  field_label: {
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2
  },
  enum_row: {
    display: `flex`,
    flexWrap: `wrap`,
    gap: UI_THEME_TOKENS.spacing / 2
  },
  enum_choice: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    color: UI_THEME_TOKENS.foreground,
    cursor: `pointer`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing * 2}px`
  },
  enum_choice_on: {
    borderColor: BUBBLE_COLOR_TOKENS.userAccent,
    background: `linear-gradient(135deg, ${BUBBLE_COLOR_TOKENS.userGradientFrom}, ${BUBBLE_COLOR_TOKENS.userGradientTo})`,
    color: BUBBLE_COLOR_TOKENS.userText,
    boxShadow: `0 6px 16px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userGradientFrom, .3)}`
  },
  check_list: {
    display: `flex`,
    flexDirection: `column`,
    gap: UI_THEME_TOKENS.spacing / 2
  },
  check_row: {
    display: `flex`,
    alignItems: `center`,
    gap: UI_THEME_TOKENS.spacing,
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight
  },
  input_box: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .05),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
    borderRadius: UI_THEME_TOKENS.radius - 2,
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
    outline: `none`
  },
  unknown_note: {
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2
  },
  unknown_json: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: UI_THEME_TOKENS.radius,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    margin: 0,
    overflowX: `auto`,
    padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
    whiteSpace: `pre-wrap`
  },
  actions: {
    display: `flex`,
    justifyContent: `flex-end`,
    gap: UI_THEME_TOKENS.spacing
  },
  accept: {
    background: `linear-gradient(135deg, ${BUBBLE_COLOR_TOKENS.userGradientFrom}, ${BUBBLE_COLOR_TOKENS.userGradientTo})`,
    border: `none`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .75),
    color: BUBBLE_COLOR_TOKENS.userText,
    cursor: `pointer`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing * 2}px`,
    boxShadow: `0 6px 16px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userGradientFrom, .3)}`
  },
  accept_disabled: {
    opacity: .5,
    cursor: `default`
  },
  decline: {
    background: `transparent`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: UI_THEME_TOKENS.radius,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    cursor: `pointer`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing * 2}px`
  },
  link_button: {
    background: `transparent`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: UI_THEME_TOKENS.radius,
    color: BUBBLE_COLOR_TOKENS.userAccent,
    cursor: `pointer`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing * 2}px`
  }
};

// ── VariableDeclaration · Transcript_1147_eW, Transcript_1147_tW
export var Transcript_1147_eW = {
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
      flexDirection: `column`,
      alignItems: `stretch`,
      gap: Math.floor(UI_THEME_TOKENS.spacing / 4),
      padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing}px`,
      borderLeft: `2px solid transparent`,
      cursor: `pointer`,
      flexShrink: 0
    },
    line1: {
      display: `flex`,
      alignItems: `center`,
      gap: Math.floor(UI_THEME_TOKENS.spacing / 2),
      minWidth: 0,
      overflow: `hidden`
    },
    row_selected: {
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      borderLeft: `2px solid ${BUBBLE_COLOR_TOKENS.userAccent}`
    },
    glyph: {
      color: BUBBLE_COLOR_TOKENS.system,
      flexShrink: 0
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: `50%`,
      flexShrink: 0
    },
    type_badge: {
      flexShrink: 0,
      padding: `1px ${Math.floor(UI_THEME_TOKENS.spacing / 2)}px`,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `nowrap`
    },
    model_badge: {
      flexShrink: 1,
      minWidth: 0,
      maxWidth: `21ch`,
      padding: `1px ${Math.floor(UI_THEME_TOKENS.spacing / 2)}px`,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    description: {
      display: `block`,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    line2: {
      minWidth: 0,
      paddingLeft: 12
    },
    meta: {
      flexShrink: 0,
      marginLeft: `auto`,
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `nowrap`
    },
    child_count: {
      flexShrink: 0,
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `nowrap`
    },
    chevron: {
      flexShrink: 0,
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    collapse_btn: {
      display: `flex`,
      alignItems: `center`,
      gap: Math.floor(UI_THEME_TOKENS.spacing / 4),
      flexShrink: 0,
      border: `none`,
      background: `transparent`,
      padding: 0,
      cursor: `pointer`,
      color: `inherit`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      lineHeight: UI_THEME_TOKENS.lineHeight
    }
  },
  Transcript_1147_tW = 200;

// ── VariableDeclaration · Transcript_1150_iW
export var Transcript_1150_iW = {
  root: {
    flex: 1,
    minHeight: 0,
    display: `flex`,
    flexDirection: `column`,
    position: `relative`,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight
  },
  jump_pill: {
    position: `absolute`,
    right: UI_THEME_TOKENS.spacing * 2,
    bottom: UI_THEME_TOKENS.spacing * 2,
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing}px`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    cursor: `pointer`
  }
};

// ── VariableDeclaration · Transcript_1152_oW, Transcript_1152_sW, Transcript_1152_cW
export var Transcript_1152_oW = {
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
  },
  Transcript_1152_sW = 24,
  Transcript_1152_cW = 40;

// ── FunctionDeclaration · SessionVersionView
export function SessionVersionView() {
  return jsxRuntime.jsxs(`div`, {
    style: Nodes_1154_dW.card,
    children: [jsxRuntime.jsx(`div`, {
      style: Nodes_1154_dW.title,
      children: `pi 会话暂不支持气泡渲染`
    }), jsxRuntime.jsx(`div`, {
      style: Nodes_1154_dW.body,
      children: `当前 pi CLI 版本不支持气泡渲染。升级 pi 到 0.79.12 及以上并重启 sessionDae 后,新建的 pi 会话将启用气泡;本会话仍可继续对话(终端渲染保留在原始流)。`
    })]
  });
}

// ── VariableDeclaration · Transcript_1156_pW
var Transcript_1156_pW = {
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
  },
  retry_btn: {
    marginTop: UI_THEME_TOKENS.spacing * 2,
    padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 2}px`,
    borderRadius: UI_THEME_TOKENS.radius,
    border: `1px solid ${BUBBLE_COLOR_TOKENS.userAccent}`,
    background: `transparent`,
    color: BUBBLE_COLOR_TOKENS.userAccent,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    cursor: `pointer`
  }
};

// ── FunctionDeclaration · SessionRetryView
export function SessionRetryView({
  on_retry: e
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1156_pW.card,
    children: [jsxRuntime.jsx(`div`, {
      style: Transcript_1156_pW.title,
      children: `此会话为早期格式(gen-0)`
    }), jsxRuntime.jsx(`div`, {
      style: Transcript_1156_pW.body,
      children: `暂无结构化内容可渲染。`
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      onClick: e,
      style: Transcript_1156_pW.retry_btn,
      children: `重试转换(免费,不消耗 token)`
    })]
  });
}

// ── FunctionDeclaration · Helper_1162_bW
function Helper_1162_bW(e) {
  switch (e) {
    case `completed`:
      return BUBBLE_COLOR_TOKENS.downloadAccent;
    case `in_progress`:
      return BUBBLE_COLOR_TOKENS.runningAccent;
    case `pending`:
      return BUBBLE_COLOR_TOKENS.system;
  }
}

// ── VariableDeclaration · Transcript_1164_SW, Transcript_1164_CW
export var Transcript_1164_SW = {
    root: {
      flexShrink: 0,
      display: `flex`,
      flexDirection: `column`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 1,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    header: {
      flexShrink: 0,
      padding: `10px 8px 6px`,
      borderBottom: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: 12,
      fontWeight: 650,
      whiteSpace: `nowrap`
    },
    empty: {
      padding: `8px`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontSize: 12
    },
    list: {
      display: `flex`,
      flexDirection: `column`,
      gap: `${UI_THEME_TOKENS.spacing / 2}px`,
      padding: UI_THEME_TOKENS.spacing
    },
    row: {
      display: `flex`,
      gap: `${UI_THEME_TOKENS.spacing / 2}px`,
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing / 2}px`,
      flexShrink: 0
    },
    glyph: {
      flexShrink: 0,
      display: `inline-flex`,
      alignItems: `center`,
      marginTop: 1
    },
    subject_col: {
      flex: 1,
      minWidth: 0,
      display: `flex`,
      flexDirection: `column`
    },
    subject: {
      wordBreak: `break-word`,
      whiteSpace: `pre-wrap`,
      color: UI_THEME_TOKENS.foreground
    },
    subject_done: {
      color: BUBBLE_COLOR_TOKENS.system,
      textDecoration: `line-through`
    },
    active_form: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: UI_THEME_TOKENS.fontSize - 2
    },
    detail: {
      marginTop: `${UI_THEME_TOKENS.spacing / 2}px`,
      padding: UI_THEME_TOKENS.spacing,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35)
    },
    detail_desc: {
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      color: BUBBLE_COLOR_TOKENS.system
    },
    detail_meta: {
      marginTop: `${UI_THEME_TOKENS.spacing / 2}px`,
      display: `flex`,
      flexWrap: `wrap`,
      gap: `4px`
    },
    chip: {
      padding: `1px 4px`,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      whiteSpace: `nowrap`
    }
  },
  Transcript_1164_CW = React.memo(function ({
    todos: e
  }) {
    let [t, n] = React.useState(null),
      r = e.filter(e => e.status === `completed`).length,
      i = [...e].sort((e, t) => e.id < t.id ? -1 : +(e.id > t.id));
    return jsxRuntime.jsxs(`div`, {
      style: Transcript_1164_SW.root,
      children: [jsxRuntime.jsxs(`div`, {
        style: Transcript_1164_SW.header,
        children: [`待办 · `, r, `/`, e.length, ` 完成`]
      }), i.length === 0 ? jsxRuntime.jsx(`div`, {
        style: Transcript_1164_SW.empty,
        children: `暂无待办`
      }) : jsxRuntime.jsx(`div`, {
        style: Transcript_1164_SW.list,
        children: i.map(e => jsxRuntime.jsxs(`div`, {
          style: Transcript_1164_SW.row,
          onMouseEnter: () => n(e.id),
          onMouseLeave: () => n(null),
          children: [jsxRuntime.jsx(`span`, {
            role: `img`,
            "aria-label": Helper_1160_vW(e.status),
            style: {
              ...Transcript_1164_SW.glyph,
              color: Helper_1162_bW(e.status)
            },
            children: jsxRuntime.jsx(Icon, {
              name: Helper_1161_yW(e.status),
              size: 12
            })
          }), jsxRuntime.jsxs(`div`, {
            style: Transcript_1164_SW.subject_col,
            children: [jsxRuntime.jsx(`span`, {
              style: {
                ...Transcript_1164_SW.subject,
                ...(e.status === `completed` ? Transcript_1164_SW.subject_done : {})
              },
              children: e.subject
            }), e.status === `in_progress` && e.activeForm != null ? jsxRuntime.jsx(`div`, {
              style: Transcript_1164_SW.active_form,
              children: e.activeForm
            }) : null, t === e.id ? jsxRuntime.jsx(WithTodoView, {
              todo: e
            }) : null]
          })]
        }, e.id))
      })]
    });
  }, function (e, t) {
    return e.todos === t.todos;
  });

// ── VariableDeclaration · StopError_tG, StopError_nG, StopError_rG, StopError_iG, StopError_aG, StopError_oG, StopError_sG
export var StopError_tG = {
    root: {
      width: 288,
      flexShrink: 0,
      minHeight: 0,
      display: `flex`,
      flexDirection: `column`,
      borderLeft: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      background: BUBBLE_COLOR_TOKENS.toolCardBg,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 12.5,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    header: {
      flexShrink: 0,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      padding: `10px 12px`,
      borderBottom: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`
    },
    overlay: {
      position: `absolute`,
      top: 0,
      right: 0,
      bottom: 0,
      zIndex: 35,
      background: UI_THEME_TOKENS.background,
      boxShadow: `-8px 0 24px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .35)}`
    },
    title: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: 12,
      fontWeight: 650,
      whiteSpace: `nowrap`
    },
    collapse: {
      flexShrink: 0,
      width: 22,
      height: 22,
      display: `inline-grid`,
      placeItems: `center`,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      borderRadius: 6,
      background: `transparent`,
      color: BUBBLE_COLOR_TOKENS.system,
      cursor: `pointer`,
      padding: 0,
      lineHeight: 1
    },
    scroll: {
      flex: 1,
      minHeight: 0,
      overflowY: `auto`,
      display: `flex`,
      flexDirection: `column`
    },
    section_title: {
      flexShrink: 0,
      padding: `12px 8px 6px`,
      borderTop: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: 12,
      fontWeight: 650
    },
    empty: {
      flexShrink: 0,
      padding: `0 8px 10px`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontSize: 12
    },
    list: {
      flexShrink: 0,
      display: `flex`,
      flexDirection: `column`,
      gap: `${UI_THEME_TOKENS.spacing / 2}px`,
      padding: `0 ${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing}px`
    },
    agent_row: {
      display: `flex`,
      gap: `${UI_THEME_TOKENS.spacing}px`,
      minWidth: 0
    },
    agent_dot: {
      flexShrink: 0,
      width: 6,
      height: 6,
      borderRadius: 999,
      marginTop: 6
    },
    agent_body: {
      flex: 1,
      minWidth: 0,
      display: `flex`,
      flexDirection: `column`,
      gap: 2
    },
    agent_head: {
      display: `flex`,
      alignItems: `baseline`,
      justifyContent: `space-between`,
      gap: UI_THEME_TOKENS.spacing,
      minWidth: 0
    },
    agent_label: {
      color: UI_THEME_TOKENS.foreground,
      fontSize: 12.5,
      fontWeight: 600,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      minWidth: 0
    },
    agent_status: {
      flexShrink: 0,
      fontSize: 11
    },
    agent_desc: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: 11.5,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    row: {
      display: `flex`,
      alignItems: `baseline`,
      gap: 8,
      minWidth: 0
    },
    row_label: {
      flexShrink: 0,
      width: 56,
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: 12
    },
    row_value: {
      flex: 1,
      minWidth: 0,
      color: UI_THEME_TOKENS.foreground,
      fontSize: 12.3,
      fontVariantNumeric: `tabular-nums`,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    row_value_accent: {
      color: BUBBLE_COLOR_TOKENS.userAccent
    }
  },
  StopError_nG = {
    active: `活跃`,
    running: `运行中`,
    idle: `空闲`,
    error: `错误`,
    suspended: `节能`,
    stopped: `已停止`
  },
  StopError_rG = [],
  StopError_iG = [],
  StopError_aG = Helper_1159_W(0, 0, 1, !1, !1),
  StopError_oG = Helper_187_ts(),
  StopError_sG = [];

// ── FunctionDeclaration · Helper_1172_fG
export function Helper_1172_fG(e, t) {
  if (Util_1171_uG === 0) {
    let e = document.createElement(`canvas`).getContext(`2d`);
    e && (e.font = `${UI_THEME_TOKENS.fontSize}px ${UI_THEME_TOKENS.fontFamilyMono}`, Set_Util_1171_uG(e.measureText(`0123456789`).width / 10), Set_Util_1171_dG(UI_THEME_TOKENS.fontSize * UI_THEME_TOKENS.lineHeight));
  }
  return Util_1171_uG <= 0 || Util_1171_dG <= 0 ? {
    cols: 0,
    rows: 0
  } : {
    cols: Math.floor(e / Util_1171_uG),
    rows: Math.floor(t / Util_1171_dG)
  };
}

// ── FunctionDeclaration · BubbleRoot
export function BubbleRoot({
  mobile: e,
  title: t,
  subtitle: n,
  presence: r,
  presence_state: i,
  actions: a,
  on_close: o,
  children: s
}) {
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-bubble-root`,
    style: {
      ...Assistant_1225_Q.shell,
      ...(e ? {
        padding: 8
      } : {})
    },
    children: [jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.header,
      children: [jsxRuntime.jsxs(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Assistant_1225_Q.small_btn,
        onClick: o,
        title: `返回会话`,
        children: [jsxRuntime.jsx(Icon, {
          name: `chevron-left`,
          size: 13
        }), ` 返回会话`]
      }), jsxRuntime.jsxs(`span`, {
        style: Assistant_1225_Q.header_title,
        children: [jsxRuntime.jsx(Icon, {
          name: `sparkle`,
          size: 15
        }), ` `, t]
      }), n != null && jsxRuntime.jsx(`span`, {
        style: Assistant_1225_Q.muted,
        children: n
      }), r != null && jsxRuntime.jsx(`span`, {
        style: {
          ...Assistant_1225_Q.chip,
          color: Connection_1231_cJ[i ?? `idle`],
          borderColor: Connection_1231_cJ[i ?? `idle`]
        },
        children: r
      }), jsxRuntime.jsx(`span`, {
        style: {
          flex: 1
        }
      }), a]
    }), s]
  });
}
