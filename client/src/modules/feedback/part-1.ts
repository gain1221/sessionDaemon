// sessionDae/client/src/modules/feedback/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：feedback — 反馈：反馈表单与提交。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { OverlayRgb_pQ } from "../shared/part-6.ts";
import { Helper_100_cr, Helper_103_dr, Helper_36_I, Helper_39_e, Helper_98_or, SendInterrupt_ce, useUploadStore } from "../composer/part-1.ts";
import { FeatureRow, FileUpload_, Input3 } from "../composer/part-2.ts";
import { StopInterrupt_dB, StopInterrupt_fB } from "../composer/part-3.ts";
import { WorkspaceControlsView } from "../composer/part-6.ts";
import { CancelView, Input19 } from "../composer/part-7.ts";
import { Icon, Icon_532Icon, Icons_500_a4, Icons_500_i4, Icons_500_s4, WithNameView } from "../icons/part-1.ts";
import { ApiFetch, Helper_80_cn, Nodes_214_B } from "../nodes/part-1.ts";
import { Helper_96_ir } from "../protocol/part-1.ts";
import { SessionOptionsView } from "../sessions/part-1.ts";
import { useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { Helper_33_ae, Helper_34_oe, Helper_50_tt } from "../shared/part-1.ts";
import { Helper_511_y4, Util_435_S0 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_723_Z, Helper_768_nE, Helper_769_rE, Helper_774_cE, Util_767_eE, Util_767_tE } from "../shared/part-3.ts";
import { Helper_1159_W } from "../shared/part-4.ts";
import { Helper_1321_aQ, SessionMapStore_, useConnectionStore, usePaneLayoutStore, useSessionStore } from "../store/part-1.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { Helper_97_ar } from "../workspace/part-1.ts";

// ── FunctionDeclaration · Helper_37_L
export function Helper_37_L(e) {
  return {
    intent: e,
    send: !1,
    feedback: null
  };
}

// ── FunctionDeclaration · Helper_38_ge
export function Helper_38_ge(e) {
  return {
    intent: null,
    send: !1,
    feedback: e
  };
}

// ── FunctionDeclaration · Helper_44_Se
export function Helper_44_Se(e) {
  if (e.prev != null) return Helper_37_L(e.prev);
  let t = e.now + SendInterrupt_ce;
  return {
    intent: {
      intent_id: e.intent_id,
      session_id: e.session_id,
      run_owner: e.target.run_owner,
      run_id: e.target.run_id,
      key: e.key,
      pressed_at: e.now,
      phase: e.ws_open ? `sending` : `waiting_conn`,
      send_deadline: e.ws_open ? Helper_39_e({
        total_deadline: t
      }, e.now) : null,
      accepted_at: null,
      ack_deadline: null,
      total_deadline: t,
      legacy: !1,
      pending_seen: !1
    },
    send: e.ws_open,
    feedback: null
  };
}

// ── FunctionDeclaration · Helper_51_nt
export function Helper_51_nt(e, t) {
  return t < Helper_50_tt(e) ? Helper_37_L(e) : e.phase === `waiting_conn` ? Helper_38_ge(Helper_36_I(`unconfirmed`, t)) : Helper_38_ge(Helper_36_I(`failed`, t));
}

// ── VariableDeclaration · Feedback_546_l6, ICON_VIEWBOX, ICON_REGISTRY
export var Feedback_546_l6 = {
    unit_root: {
      position: `relative`,
      flexShrink: 0
    },
    avatar_layer: {
      position: `absolute`,
      inset: 0,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      pointerEvents: `none`
    },
    avatar_img: {
      borderRadius: `50%`,
      objectFit: `cover`,
      flexShrink: 0
    },
    initial: {
      borderRadius: `50%`,
      background: DESIGN_TOKENS.success,
      color: DESIGN_TOKENS.on_primary,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      fontWeight: 700,
      flexShrink: 0
    },
    button: {
      position: `relative`,
      width: 30,
      height: 30,
      padding: 0,
      background: `transparent`,
      border: `none`,
      borderRadius: 9999,
      cursor: `pointer`,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      flexShrink: 0
    },
    button_avatar_img: {
      width: 30,
      height: 30,
      borderRadius: `50%`,
      objectFit: `cover`,
      display: `block`
    },
    button_initial: {
      width: 30,
      height: 30,
      borderRadius: `50%`,
      background: DESIGN_TOKENS.success,
      color: DESIGN_TOKENS.on_primary,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      fontWeight: 700,
      fontSize: 17
    },
    person: {
      width: 30,
      height: 30,
      borderRadius: `50%`,
      background: DESIGN_TOKENS.surface_tile,
      color: DESIGN_TOKENS.ink_muted_48,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`
    },
    badge: {
      position: `absolute`,
      right: -2,
      bottom: -2,
      width: 13,
      height: 13,
      borderRadius: 9999,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`
    }
  },
  ICON_VIEWBOX = `0 0 16 16`,
  ICON_REGISTRY = {
    refresh: {
      paths: [{
        d: `M13.4 8a5.4 5.4 0 1 1-1.6-3.8`
      }, {
        d: `M13.7 2.6v3.2h-3.2`
      }]
    },
    palette: {
      paths: [{
        d: `M8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8z`
      }, {
        d: `M8 2.6a5.4 5.4 0 0 1 0 10.8z`,
        fill: !0
      }]
    },
    gear: {
      paths: [{
        d: `M8 5.9a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2z`
      }, {
        d: `M8 1.9v1.9M8 12.2v1.9M1.9 8h1.9M12.2 8h1.9M3.7 3.7l1.3 1.3M11 11l1.3 1.3M12.3 3.7 11 5M5 11l-1.3 1.3`
      }]
    },
    "chevron-right": {
      paths: [{
        d: `m6 3.5 4.5 4.5L6 12.5`
      }]
    },
    "chevron-down": {
      paths: [{
        d: `M3.5 6 8 10.5 12.5 6`
      }]
    },
    "chevron-left": {
      paths: [{
        d: `M10 3.5 5.5 8 10 12.5`
      }]
    },
    stop: {
      paths: [{
        d: `M4.8 4.2h6.4a.6.6 0 0 1 .6.6v6.4a.6.6 0 0 1-.6.6H4.8a.6.6 0 0 1-.6-.6V4.8a.6.6 0 0 1 .6-.6z`,
        fill: !0
      }]
    },
    play: {
      paths: [{
        d: `M5.8 3.6v8.8L12.6 8z`
      }]
    },
    plus: {
      paths: [{
        d: `M8 3.4v9.2M3.4 8h9.2`
      }]
    },
    history: {
      paths: [{
        d: `M8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8z`
      }, {
        d: `M8 5v3.3l2.2 1.3`
      }]
    },
    feedback: {
      paths: [{
        d: `M13.4 9.6a1.7 1.7 0 0 1-1.7 1.7H5.3L2.6 13.6V4.2a1.7 1.7 0 0 1 1.7-1.7h7.4a1.7 1.7 0 0 1 1.7 1.7z`
      }]
    },
    help: {
      paths: [{
        d: `M8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8z`
      }, {
        d: `M8 5.9a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2z`
      }, {
        d: `m4.2 4.2 2.4 2.4M11.8 11.8 9.4 9.4M11.8 4.2 9.4 6.6M6.6 11.8l-2.4-2.4`
      }]
    },
    close: {
      paths: [{
        d: `m4.2 4.2 7.6 7.6M11.8 4.2 4.2 11.8`
      }]
    },
    terminal: {
      paths: [{
        d: `M2.4 4.8a1.6 1.6 0 0 1 1.6-1.6h8.4a1.6 1.6 0 0 1 1.6 1.6v6.4a1.6 1.6 0 0 1-1.6 1.6H4a1.6 1.6 0 0 1-1.6-1.6z`
      }, {
        d: `m4.8 6.4 2 1.7-2 1.7M8.6 10h2.4`
      }]
    },
    file: {
      paths: [{
        d: `M9.1 2H4.9a1.3 1.3 0 0 0-1.3 1.3v9.4a1.3 1.3 0 0 0 1.3 1.3h6.2a1.3 1.3 0 0 0 1.3-1.3V5.4z`
      }, {
        d: `M9.1 2v3.4h3.3`
      }]
    },
    folder: {
      paths: [{
        d: `M2.4 5.2a1.4 1.4 0 0 1 1.4-1.4H6.6l1.4 1.6h5a1.4 1.4 0 0 1 1.4 1.4v5a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4z`
      }]
    },
    "folder-plus": {
      paths: [{
        d: `M2.4 5.2a1.4 1.4 0 0 1 1.4-1.4H6.6l1.4 1.6h5a1.4 1.4 0 0 1 1.4 1.4v5a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4z`
      }, {
        d: `M8 7.8v3M6.5 9.3h3`
      }]
    },
    search: {
      paths: [{
        d: `M7 2.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4z`
      }, {
        d: `m10.2 10.2 3 3`
      }]
    },
    sparkle: {
      paths: [{
        d: `M8 2.4 9.2 6 12.8 7.2 9.2 8.4 8 12 6.8 8.4 3.2 7.2 6.8 6z`
      }]
    },
    copy: {
      paths: [{
        d: `M5.4 5.4h7v7h-7z`
      }, {
        d: `M10.6 3.6a1.2 1.2 0 0 0-1.2-1.2H4.8a1.2 1.2 0 0 0-1.2 1.2v4.6a1.2 1.2 0 0 0 1.2 1.2`
      }]
    },
    pin: {
      paths: [{
        d: `m9.8 2.4 3.8 3.8-2.2.9-1.6 3.5L5.4 6.2l3.5-1.6z`
      }, {
        d: `M6.6 9.4 2.8 13.2`
      }]
    },
    cube: {
      paths: [{
        d: `M8 1.9 13.4 5v6L8 14.1 2.6 11V5z`
      }, {
        d: `M8 8l5.4-3M8 8 2.6 5M8 8v6.1`
      }]
    },
    gauge: {
      paths: [{
        d: `M2.6 10.8a5.4 5.4 0 0 1 10.8 0`
      }, {
        d: `M8 10.8 10.6 7.4`
      }]
    },
    panel: {
      paths: [{
        d: `M4 3h8a1.6 1.6 0 0 1 1.6 1.6v6.8A1.6 1.6 0 0 1 12 13H4a1.6 1.6 0 0 1-1.6-1.6V4.6A1.6 1.6 0 0 1 4 3z`
      }, {
        d: `M10.2 3v10`
      }]
    },
    check: {
      paths: [{
        d: `m3.6 8.4 2.9 2.9 5.9-6`
      }]
    },
    "check-square": {
      paths: [{
        d: `M4 2.8h8a1.2 1.2 0 0 1 1.2 1.2v8a1.2 1.2 0 0 1-1.2 1.2H4A1.2 1.2 0 0 1 2.8 12V4A1.2 1.2 0 0 1 4 2.8z`
      }, {
        d: `m5.4 8 1.8 1.8 3.4-3.6`
      }]
    },
    clock: {
      paths: [{
        d: `M8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8z`
      }, {
        d: `M8 5v3.2l2 1.2`
      }]
    },
    alert: {
      paths: [{
        d: `M8 2.8 14 12.6H2z`
      }, {
        d: `M8 6.4v2.6`
      }, {
        d: `M7.6 10.8h.8v.8h-.8z`,
        fill: !0
      }]
    },
    "arrow-up-right": {
      paths: [{
        d: `M4.5 11.5 11.5 4.5`
      }, {
        d: `M6.2 4.5h5.3v5.3`
      }]
    },
    pause: {
      paths: [{
        d: `M5.6 4.2v7.6M10.4 4.2v7.6`
      }]
    },
    edit: {
      paths: [{
        d: `M11.2 2.8 13.2 4.8 5.4 12.6H3.4v-2z`
      }, {
        d: `m9.6 4.4 2 2`
      }]
    },
    globe: {
      paths: [{
        d: `M8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8z`
      }, {
        d: `M8 2.6c1.6 1.4 2.4 3.2 2.4 5.4s-.8 4-2.4 5.4c-1.6-1.4-2.4-3.2-2.4-5.4S6.4 4 8 2.6z`
      }, {
        d: `M2.8 8h10.4`
      }]
    },
    dot: {
      paths: [{
        d: `M8 6.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z`,
        fill: !0
      }]
    },
    square: {
      paths: [{
        d: `M4.4 3.6h7.2a.8.8 0 0 1 .8.8v7.2a.8.8 0 0 1-.8.8H4.4a.8.8 0 0 1-.8-.8V4.4a.8.8 0 0 1 .8-.8z`
      }]
    },
    menu: {
      paths: [{
        d: `M2.8 4.5h10.4M2.8 8h10.4M2.8 11.5h10.4`
      }]
    },
    "more-horizontal": {
      paths: [{
        d: `M3.5 8a1 1 0 1 1 2 0 1 1 0 0 1-2 0zM7 8a1 1 0 1 1 2 0 1 1 0 0 1-2 0zM10.5 8a1 1 0 1 1 2 0 1 1 0 0 1-2 0z`,
        fill: !0
      }]
    }
  };

// ── VariableDeclaration · Feedback_912_pM, Feedback_912_mM, Feedback_912_hM, Feedback_912_gM, Feedback_912_M
export var Feedback_912_pM = `
  .MsgCopyActions_ { opacity: 0; transform: translateY(3px); transition: opacity .16s cubic-bezier(.16,1,.3,1), transform .16s cubic-bezier(.16,1,.3,1); pointer-events: none; }
  .MsgCopyHost_:hover .MsgCopyActions_, .MsgCopyHost_:focus-within .MsgCopyActions_, .MsgCopyActions_.on { opacity: 1; transform: none; pointer-events: auto; }
  .MsgCopyBtn_:hover { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}; color: ${UI_THEME_TOKENS.foreground}; }
  .MsgCopyBtn_:focus-visible { outline: 2px solid ${BUBBLE_COLOR_TOKENS.userAccent}; outline-offset: 1px; }
  .MsgCopyItem_:hover, .MsgCopyItem_:focus-visible { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .08)}; }
  .MsgCopyItem_:focus-visible { outline: none; }
  .MsgCopyMobile_:hover, .MsgCopyMobile_:active { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}; }
  .MsgCopyMobile_:focus-visible { outline: 2px solid ${BUBBLE_COLOR_TOKENS.userAccent}; outline-offset: 1px; }
  @media (prefers-reduced-motion: reduce) { .MsgCopyActions_ { transition: none; } }
`,
  Feedback_912_mM = {
    root: {
      position: `relative`,
      display: `inline-flex`
    },
    split: {
      display: `inline-flex`,
      alignItems: `stretch`,
      overflow: `hidden`,
      borderRadius: 8,
      background: BUBBLE_COLOR_TOKENS.panelFill,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      boxShadow: `0 1px 2px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .08)}, 0 4px 12px -6px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .18)}`
    },
    main: {
      display: `inline-flex`,
      alignItems: `center`,
      gap: 6,
      height: 27,
      padding: `0 9px`,
      border: `none`,
      background: `transparent`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 12,
      fontWeight: 500,
      lineHeight: 1,
      cursor: `pointer`
    },
    chevron: {
      width: 24,
      height: 27,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      padding: 0,
      border: `none`,
      background: `transparent`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      cursor: `pointer`,
      lineHeight: 1
    },
    sep: {
      width: 1,
      background: BUBBLE_COLOR_TOKENS.toolCardBorder,
      margin: `5px 0`,
      flexShrink: 0
    },
    mobile_root: {
      position: `relative`,
      display: `inline-flex`,
      alignItems: `center`,
      gap: 4
    },
    mobile_button: {
      width: 26,
      height: 26,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      padding: 0,
      border: `none`,
      borderRadius: 7,
      background: `transparent`,
      cursor: `pointer`,
      lineHeight: 1
    },
    mobile_feedback: {
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 11.5,
      fontWeight: 500,
      whiteSpace: `nowrap`
    }
  },
  Feedback_912_hM = {
    panel: {
      position: `absolute`,
      zIndex: 20,
      minWidth: 196,
      padding: 4,
      borderRadius: 10,
      background: BUBBLE_COLOR_TOKENS.panelFill,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      boxShadow: `0 1px 2px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .08)}, 0 10px 26px -8px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .28)}`
    },
    down: {
      left: 0,
      top: `calc(100% + 5px)`
    },
    up: {
      left: 0,
      bottom: `calc(100% + 5px)`
    },
    mobile: {
      right: 0,
      bottom: `calc(100% + 5px)`
    },
    item: {
      display: `flex`,
      alignItems: `center`,
      gap: 9,
      width: `100%`,
      padding: `7px 9px`,
      border: `none`,
      borderRadius: 6,
      background: `transparent`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 12.5,
      textAlign: `left`,
      cursor: `pointer`
    },
    item_icon: {
      display: `inline-flex`,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    hint: {
      marginLeft: `auto`,
      paddingLeft: 10,
      fontSize: 11,
      color: BUBBLE_COLOR_TOKENS.timestamp
    }
  },
  Feedback_912_gM = 1600,
  Feedback_912_M = 2400;

// ── FunctionDeclaration · Send_
export function Send_(e) {
  let {
      stop_available: t,
      has_text: n,
      phase: r
    } = e,
    i = e.feedback != null && e.feedback.until > e.now ? e.feedback : null,
    a = n ? {
      label: `排队发送 ↑`,
      enabled: !0
    } : null;
  if (r === `sending` || r === `acked`) return {
    state: `stopping`,
    send: a,
    stop: {
      enabled: !1,
      look: `busy`
    },
    hint: StopInterrupt_dB
  };
  if (r === `waiting_conn`) return {
    state: `offline`,
    send: a,
    stop: {
      enabled: !1,
      look: `offline`
    },
    hint: StopInterrupt_fB
  };
  if (!t) {
    let e = n ? {
      state: `idle_text`,
      send: {
        label: `发送`,
        enabled: !0
      },
      stop: null,
      hint: null
    } : {
      state: `idle_empty`,
      send: {
        label: `发送`,
        enabled: !1
      },
      stop: null,
      hint: null
    };
    return i != null && i.kind !== `failed` ? {
      ...e,
      state: `notice`,
      hint: i.text
    } : e;
  }
  let o = {
    state: n ? `run_text` : `run_empty`,
    send: a,
    stop: {
      enabled: !0,
      look: `normal`
    },
    hint: null
  };
  return i == null ? o : {
    ...o,
    state: i.kind === `failed` ? `failed` : `notice`,
    hint: i.text
  };
}

// ── FunctionDeclaration · WorkspacePane2
export function WorkspacePane2({
  leaf: e,
  inject_refs: t,
  pane_count: n,
  viewport_width: r,
  sidebar_width: i
}) {
  let a = usePaneLayoutStore(e => e.focused_pane_id),
    o = usePaneLayoutStore(e => e.SetFocus),
    s = usePaneLayoutStore(e => e.SplitPane),
    c = usePaneLayoutStore(e => e.RemovePane),
    l = usePaneLayoutStore(e => e.CanAddPane),
    d = usePaneLayoutStore(e => e.HasSession),
    f = useSessionStore(t => t.sessions.find(t => t.id === e.session_id) ?? null),
    [m, h] = React.useState(null),
    [g, _] = React.useState(!1),
    [y, b] = React.useState(!1),
    [x, S] = React.useState(null),
    [C, w] = React.useState(!1),
    [T, E] = React.useState(!1),
    D = SessionMapStore_(t => t.get(e.session_id)),
    O = useConnectionStore(e => e.side_sessions_supported),
    k = Nodes_214_B(t => !!t.btw_state_.get(e.session_id)),
    A = D?.collapsed,
    j = A ? void 0 : D?.origin,
    M = useSessionStore(e => Helper_96_ir(D, e.sessions)),
    [N, P] = React.useState(),
    ee = React.useContext(Icons_500_a4),
    F = !!j && N !== j,
    te = function (e, t, n, r) {
      let [i, a] = React.useState(!1),
        o = React.useRef({
          id: e,
          running: r
        });
      return React.useEffect(() => {
        o.current.id !== e || !t || n ? a(!1) : o.current.running && !r && a(!0), o.current = {
          id: e,
          running: r
        };
      }, [e, t, n, r]), i;
    }(e.session_id, !!D, F && !ee, M),
    ne = React.useContext(Icons_500_i4),
    re = () => {
      ne(), A && Helper_100_cr(e.session_id, !1), w(!1), E(!1), P(void 0);
    },
    ie = React.useRef(null),
    se = f != null && !f.readOnly,
    ce = Helper_1159_W(r, i, n, j ? !F : C, j ? !F : T),
    le = () => {
      j ? P(F ? j : void 0) : ce.dock_eligible ? w(e => !e) : E(e => !e);
    },
    ue = a === e.id,
    de = React.useRef(null),
    fe = React.useRef(e.session_id);
  fe.current = e.session_id;
  let pe = React.useRef(Helper_774_cE(de, t, fe)),
    me = React.useCallback(e => t.current.get(e), [t]),
    he = React.useCallback(() => {
      o(e.id), useSessionStore.getState().SetActiveSession(e.session_id), useConnectionStore.getState().Send({
        type: `input-focus`,
        session_id: e.session_id
      });
    }, [e.id, e.session_id]);
  function I(e) {
    let t = e.currentTarget.getBoundingClientRect(),
      n = (e.clientX - t.left) / t.width,
      r = (e.clientY - t.top) / t.height,
      i = {
        left: n,
        right: 1 - n,
        top: r,
        bottom: 1 - r
      },
      a = Math.min(i.left, i.right, i.top, i.bottom);
    return a === i.left ? `left` : a === i.right ? `right` : a === i.top ? `top` : `bottom`;
  }
  function L(t) {
    t.stopPropagation(), c(e.session_id);
  }
  let ge = m ? {
    position: `absolute`,
    [m]: 0,
    [m === `left` || m === `right` ? `top` : `left`]: 0,
    width: m === `left` || m === `right` ? `50%` : `100%`,
    height: m === `top` || m === `bottom` ? `50%` : `100%`,
    background: `rgba(var(--sessionDae-primary-rgb), 0.10)`,
    border: `2px dashed ${DESIGN_TOKENS.primary}`,
    borderRadius: 4,
    pointerEvents: `none`,
    zIndex: 10
  } : null;
  return jsxRuntime.jsxs(`div`, {
    "data-current": ue,
    className: n === 1 ? `sessionDae-workspace-pane single` : `sessionDae-workspace-pane`,
    style: {
      ...PrimaryRgb2.pane,
      border: ue ? `1px solid rgba(var(--sessionDae-primary-rgb), 0.45)` : `1px solid rgba(var(--sessionDae-scrim-rgb), 0.06)`,
      boxShadow: `none`,
      position: `relative`
    },
    onClick: he,
    onDragOver: function (e) {
      if (e.dataTransfer.types.includes(`Files`)) e.preventDefault(), e.dataTransfer.dropEffect = `copy`, _(!0);else if (e.dataTransfer.types.includes(`application/x-session-id`) && (e.preventDefault(), e.dataTransfer.dropEffect = `move`, l())) {
        let t = I(e);
        t !== m && h(t);
      }
    },
    onDragLeave: function () {
      h(null), _(!1);
    },
    onDrop: function (n) {
      let r = n.dataTransfer.files;
      if (r.length > 0) {
        n.preventDefault(), n.stopPropagation(), _(!1);
        let i = f?.features?.model ?? ``,
          a = Util_767_eE;
        for (let n of r) {
          let r = useUploadStore.getState().BeginUpload(e.session_id, n, {
            on_done: n => t.current.get(e.session_id)?.(`#` + n.filename + ` `),
            ...(i === `` ? {} : {
              model_id: i
            })
          });
          r === `relay_disabled` ? (b(!0), setTimeout(() => b(!1), Util_435_S0)) : a = r === `image_unsupported` ? Helper_769_rE(a, `rejected`, n.name) : Helper_769_rE(a, `accepted`);
        }
        a.images > 0 && (S(FileUpload_(Helper_768_nE(i, a))), setTimeout(() => S(null), Util_767_tE));
        return;
      }
      n.preventDefault(), h(null);
      let i = n.dataTransfer.getData(`application/x-session-id`);
      if (!i || i === e.session_id || !l() || d(i)) return;
      let a = I(n);
      if (!a) return;
      let o = a === `left` || a === `right` ? `horizontal` : `vertical`,
        c = a === `left` || a === `top` ? `first` : `second`;
      s(e.id, i, o, c);
    },
    children: [ge && jsxRuntime.jsx(`div`, {
      style: ge
    }), g && jsxRuntime.jsx(`div`, {
      style: {
        position: `absolute`,
        inset: 0,
        background: `rgba(var(--sessionDae-primary-rgb), 0.06)`,
        border: `2px dashed ${DESIGN_TOKENS.primary}`,
        borderRadius: 4,
        pointerEvents: `none`,
        zIndex: 10
      }
    }), y && jsxRuntime.jsx(`div`, {
      style: PrimaryRgb2.relay_hint,
      children: `relay 会话不支持附件上传`
    }), x != null && jsxRuntime.jsx(`div`, {
      style: PrimaryRgb2.relay_hint,
      role: `status`,
      "data-attachment-reject": `1`,
      children: x
    }), jsxRuntime.jsx(Icons_500_s4.Provider, {
      value: {
        sideStatus: M ? `运行中` : te ? `已完成 · 未读` : void 0,
        transcript: ie,
        header: jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [f && Helper_34_oe(f.status) && jsxRuntime.jsxs(`div`, {
            className: `sessionDae-session-head`,
            style: {
              ...PrimaryRgb2.pane_header,
              borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
              background: ue ? `rgba(var(--sessionDae-primary-rgb), 0.07)` : DESIGN_TOKENS.canvas_parchment
            },
            children: [(() => {
              let e = (f.workspace ?? ``).trim(),
                t = (f.name ?? ``).trim();
              if (!e && !t) return null;
              let n = t && e ? `${t} · ${e}` : t || e;
              return jsxRuntime.jsxs(`div`, {
                className: `sessionDae-pane-title`,
                style: PrimaryRgb2.session_label,
                title: n,
                children: [t && jsxRuntime.jsx(`span`, {
                  style: PrimaryRgb2.session_name,
                  children: t
                }), f.feedback === !0 && jsxRuntime.jsx(`span`, {
                  style: PrimaryRgb2.feedback_badge,
                  title: `反馈对话会话`,
                  children: `反馈对话`
                }), e && jsxRuntime.jsx(`span`, {
                  style: PrimaryRgb2.session_path,
                  title: e,
                  children: e.split(/[\\/]/).filter(Boolean).pop() || e
                })]
              });
            })(), jsxRuntime.jsx(`div`, {
              className: `sessionDae-head-context`,
              children: jsxRuntime.jsx(Input3, {
                session: f
              })
            }), jsxRuntime.jsx(SessionOptionsView, {
              session: f,
              transcript: ie,
              closePane: L,
              inspect: le,
              inspectorOpen: ce.inspector_visible
            }, `options:` + f.id), jsxRuntime.jsx(`div`, {
              className: `sessionDae-spacer`
            }), jsxRuntime.jsxs(`button`, {
              className: `sessionDae-inspect-btn`,
              style: PrimaryRgb2.inspector_toggle,
              onClick: e => {
                e.stopPropagation(), le();
              },
              "aria-label": ce.inspector_visible ? `收起会话检查器` : `展开会话检查器`,
              title: ce.inspector_visible ? `收起会话检查器` : `展开会话检查器`,
              children: [jsxRuntime.jsx(WithNameView, {
                name: `info`
              }), jsxRuntime.jsx(`span`, {
                children: `检查器`
              })]
            }), Helper_33_ae(f.status) && Helper_97_ar(f, O, Helper_80_cn(), k) && jsxRuntime.jsxs(`button`, {
              type: `button`,
              className: `sessionDae-inspect-btn sessionDae-side-switch`,
              style: PrimaryRgb2.inspector_toggle,
              "aria-label": F ? `收起btw` : `显示btw`,
              "aria-expanded": F,
              title: F ? `收起 btw` : `显示 btw`,
              onClick: e => {
                e.stopPropagation(), F ? Helper_100_cr(f.id, !0, !0) : ((!D || A && D.live.open === !1) && Helper_98_or(f), re());
              },
              children: [jsxRuntime.jsx(WithNameView, {
                name: `side`
              }), jsxRuntime.jsx(`span`, {
                children: `btw`
              })]
            }), jsxRuntime.jsx(`button`, {
              style: PrimaryRgb2.close_btn,
              onClick: L,
              title: `Close pane`,
              "aria-label": `Close pane`,
              children: jsxRuntime.jsx(Icon, {
                name: `close`,
                size: 13
              })
            })]
          }), f?.status === `stopped` && jsxRuntime.jsxs(`div`, {
            className: `sessionDae-session-head`,
            style: {
              ...PrimaryRgb2.pane_header,
              borderBottom: `1px solid var(--sessionDae-hairline)`
            },
            children: [jsxRuntime.jsxs(`div`, {
              className: `sessionDae-pane-title`,
              style: PrimaryRgb2.session_label,
              title: f.workspace,
              children: [jsxRuntime.jsx(`span`, {
                style: PrimaryRgb2.session_name,
                children: f.name
              }), jsxRuntime.jsx(`span`, {
                style: PrimaryRgb2.session_path,
                children: Helper_511_y4(f.workspace)
              })]
            }), jsxRuntime.jsx(`div`, {
              className: `sessionDae-head-context`,
              children: jsxRuntime.jsx(Input3, {
                session: f
              })
            }), jsxRuntime.jsx(SessionOptionsView, {
              session: f,
              transcript: ie,
              closePane: L,
              inspect: le,
              inspectorOpen: ce.inspector_visible
            }, `options:` + f.id), se && jsxRuntime.jsxs(`button`, {
              className: `sessionDae-tool`,
              onClick: e => {
                e.stopPropagation(), useConnectionStore.getState().Send({
                  type: `session-activate`,
                  session_id: f.id
                });
              },
              children: [jsxRuntime.jsx(WithNameView, {
                name: `play`,
                size: 13
              }), `恢复会话`]
            }), jsxRuntime.jsx(`button`, {
              className: `sessionDae-tool`,
              "aria-expanded": ce.inspector_visible,
              onClick: le,
              children: `检查器`
            }), jsxRuntime.jsx(`button`, {
              className: `sessionDae-tool`,
              title: `Close pane`,
              "aria-label": `Close pane`,
              onClick: L,
              children: jsxRuntime.jsx(WithNameView, {
                name: `x`,
                size: 13
              })
            })]
          })]
        }),
        features: f && Helper_33_ae(f.status) && jsxRuntime.jsx(`div`, {
          style: PrimaryRgb2.feature_bar_wrap,
          children: jsxRuntime.jsx(FeatureRow, {
            session: f,
            compact: !0,
            hide_context: ce.inspector_visible
          })
        })
      },
      children: jsxRuntime.jsx(`div`, {
        style: PrimaryRgb2.terminal_wrap,
        children: jsxRuntime.jsx(WorkspaceControlsView, {
          session_id: e.session_id,
          inject_ref: pe.current,
          session_inject: me,
          inspector: {
            layout: ce,
            on_toggle: le,
            closeSide: function () {
              re(), Helper_103_dr(e.session_id);
            },
            showSide: re
          }
        }, e.session_id)
      })
    })]
  });
}

// ── VariableDeclaration · PrimaryRgb2
export var PrimaryRgb2 = {
  pane: {
    flex: 1,
    display: `flex`,
    flexDirection: `column`,
    overflow: `hidden`,
    borderRadius: 8,
    margin: 2,
    background: DESIGN_TOKENS.canvas
  },
  pane_header: {
    display: `flex`,
    alignItems: `stretch`,
    flexShrink: 0,
    minWidth: 0,
    minHeight: 36
  },
  feature_bar_wrap: {
    display: `flex`,
    alignItems: `center`,
    flex: `0 1 auto`,
    minWidth: 0,
    paddingLeft: 10,
    paddingRight: 4,
    overflow: `hidden`
  },
  session_label: {
    display: `flex`,
    alignItems: `center`,
    flex: `1 1 auto`,
    minWidth: 0,
    padding: `0 10px`,
    fontSize: 12,
    color: DESIGN_TOKENS.ink_muted_48,
    overflow: `hidden`
  },
  session_name: {
    flex: `0 1 auto`,
    minWidth: 0,
    whiteSpace: `nowrap`,
    color: DESIGN_TOKENS.ink,
    fontWeight: 500
  },
  feedback_badge: {
    flex: `0 0 auto`,
    marginLeft: 6,
    padding: `1px 6px`,
    background: `rgba(var(--sessionDae-primary-rgb), 0.15)`,
    border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.40)`,
    borderRadius: 4,
    fontSize: 10,
    color: DESIGN_TOKENS.primary,
    whiteSpace: `nowrap`
  },
  session_sep: {
    flex: `0 0 auto`,
    whiteSpace: `nowrap`
  },
  session_path: {
    flex: `0 0 auto`,
    maxWidth: `min(38vw, 100%)`,
    minWidth: 0,
    whiteSpace: `nowrap`,
    overflow: `hidden`,
    textOverflow: `ellipsis`
  },
  inspector_toggle: {
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    gap: 4,
    padding: `0 9px`,
    flexShrink: 0,
    background: `transparent`,
    border: `none`,
    borderLeft: `1px solid ${DESIGN_TOKENS.hairline}`,
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 11.5,
    whiteSpace: `nowrap`,
    cursor: `pointer`
  },
  close_btn: {
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    width: 28,
    background: `rgba(var(--sessionDae-error-rgb), 0.08)`,
    border: `none`,
    borderLeft: `1px solid ${DESIGN_TOKENS.hairline}`,
    color: DESIGN_TOKENS.error,
    fontSize: 12,
    cursor: `pointer`,
    flexShrink: 0
  },
  terminal_wrap: {
    flex: 1,
    display: `flex`,
    overflow: `hidden`
  },
  relay_hint: {
    flexShrink: 0,
    padding: `4px 8px`,
    background: `rgba(var(--sessionDae-error-rgb), 0.08)`,
    borderBottom: `1px solid rgba(var(--sessionDae-error-rgb), 0.22)`,
    color: DESIGN_TOKENS.error,
    fontSize: 12
  },
  divider: {
    background: DESIGN_TOKENS.hairline,
    flexShrink: 0,
    transition: `background 0.15s`
  }
};

// ── VariableDeclaration · OverlayRgb_nQ, OverlayRgb_rQ, OverlayRgb_iQ
export var OverlayRgb_nQ = {
    backdrop: {
      position: `fixed`,
      inset: 0,
      zIndex: 1e3,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      padding: 24,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.72)`,
      backdropFilter: `blur(2px)`
    },
    card: {
      display: `flex`,
      flexDirection: `column`,
      alignItems: `center`,
      gap: 12,
      width: `100%`,
      maxWidth: 560,
      padding: 32,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 18,
      textAlign: `center`
    },
    title: {
      fontSize: 20,
      fontWeight: 700,
      color: DESIGN_TOKENS.ink
    },
    body: {
      fontSize: 14,
      lineHeight: `22px`,
      color: DESIGN_TOKENS.ink_muted_48
    },
    doc_link: {
      fontSize: 13,
      color: DESIGN_TOKENS.primary,
      textDecoration: `none`
    },
    actions: {
      display: `flex`,
      gap: 12,
      marginTop: 8,
      flexWrap: `wrap`,
      justifyContent: `center`
    },
    primary_btn: {
      minHeight: 44,
      minWidth: 150,
      padding: `0 22px`,
      background: DESIGN_TOKENS.primary,
      color: DESIGN_TOKENS.on_primary,
      border: `none`,
      borderRadius: 9999,
      fontSize: 14,
      fontWeight: 600,
      cursor: `pointer`
    },
    secondary_btn: {
      minHeight: 44,
      minWidth: 120,
      padding: `0 22px`,
      background: `transparent`,
      color: DESIGN_TOKENS.ink_muted_48,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      fontSize: 14,
      cursor: `pointer`
    },
    btn_disabled: {
      opacity: .6,
      cursor: `default`
    }
  },
  OverlayRgb_rQ = `sessionDae-feedback-draft`,
  OverlayRgb_iQ = 3e4;

// ── FunctionDeclaration · Helper_1322_oQ
function Helper_1322_oQ(e) {
  try {
    localStorage.setItem(OverlayRgb_rQ, JSON.stringify(e));
  } catch {}
}

// ── FunctionDeclaration · Helper_1323_sQ
function Helper_1323_sQ() {
  try {
    let e = localStorage.getItem(OverlayRgb_rQ);
    if (!e) return null;
    let t = JSON.parse(e);
    return typeof t?.description == `string` ? {
      description: t.description,
      scrollback_preview: typeof t.scrollback_preview == `string` ? t.scrollback_preview : ``
    } : null;
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Helper_1324_cQ
function Helper_1324_cQ() {
  try {
    localStorage.removeItem(OverlayRgb_rQ);
  } catch {}
}

// ── FunctionDeclaration · SessionTerminal
export function SessionTerminal(e) {
  let {
      no_persist: t = !1,
      initial_draft: n = null,
      on_close: r
    } = e,
    i = useUiPrefsUpdateStore(e => e.ShowToast),
    a = Icon_532Icon(),
    [o, s] = React.useState(n ? `previewing` : `typing`),
    [c, l] = React.useState(``),
    [d, f] = React.useState(``),
    [m, h] = React.useState(null),
    [g, _] = React.useState(!1),
    [v, y] = React.useState(n?.title || ``),
    [b, x] = React.useState(n?.body || ``),
    [S, C] = React.useState(n?.solution || ``),
    w = React.useRef(null),
    T = React.useRef({
      description: c,
      scrollback: d,
      no_persist: t,
      state: o
    });
  React.useEffect(() => {
    T.current = {
      description: c,
      scrollback: d,
      no_persist: t,
      state: o
    };
  }, [c, d, t, o]);
  let E = React.useRef(null),
    D = React.useRef(null);
  React.useEffect(() => {
    if (t || n) return;
    let e = Helper_1323_sQ();
    e && (l(e.description), e.scrollback_preview && f(e.scrollback_preview));
  }, [t, n]), React.useEffect(() => {
    if (t || n) return;
    let e = useSessionStore.getState().active_session_id;
    if (!e) {
      h(`当前没有活动会话，无法获取终端回滚内容`), _(!0);
      return;
    }
    let r = !1;
    return (async () => {
      try {
        let t = await ApiFetch(`/api/feedback/scrollback-tail?session_id=${encodeURIComponent(e)}`);
        if (r) return;
        if (t.ok) {
          let e = await t.json();
          f(typeof e.tail == `string` ? e.tail : ``), h(null);
        } else h(`无法获取终端回滚内容`);
      } catch {
        if (r) return;
        h(`获取终端回滚内容失败`);
      } finally {
        r || _(!0);
      }
    })(), () => {
      r = !0;
    };
  }, [t, n]), React.useEffect(() => () => {
    let {
      description: e,
      scrollback: t,
      no_persist: n
    } = T.current;
    n || Helper_1322_oQ({
      description: e,
      scrollback_preview: t
    });
  }, []), React.useEffect(() => {
    function e(e) {
      e.key === `Escape` && (e.preventDefault(), e.stopPropagation(), O());
    }
    return window.addEventListener(`keydown`, e, !0), () => window.removeEventListener(`keydown`, e, !0);
  }, [c, d, t, o]), React.useEffect(() => {
    D.current?.focus();
  }, []);
  function O() {
    o === `analyzing` && (w.current?.abort(), w.current = null), !t && o === `typing` && Helper_1322_oQ({
      description: c,
      scrollback_preview: d
    }), r();
  }
  let k = React.useCallback(async () => {
      let e = c.trim();
      if (!e) return;
      s(`analyzing`);
      let t = new AbortController();
      w.current = t;
      let n = setTimeout(() => t.abort(), OverlayRgb_iQ);
      try {
        let r = await ApiFetch(`/api/feedback/analyze`, {
          method: `POST`,
          headers: {
            "Content-Type": `application/json`
          },
          body: JSON.stringify({
            description: e,
            env_info: Helper_1321_aQ(),
            scrollback_tail: d
          }),
          signal: t.signal
        });
        if (clearTimeout(n), !r.ok) {
          let e = await r.json().catch(() => ({}));
          throw Error(e.error || `HTTP ${r.status}`);
        }
        let i = await r.json();
        if (!A.current) return;
        y(i.title || ``), x(i.body || ``), C(i.solution || ``), s(`previewing`);
      } catch (e) {
        if (clearTimeout(n), e.name === `AbortError` || !A.current) return;
        i(`error`, `LLM 分析失败: ${e.message}`, {
          on_retry: () => {
            s(`typing`);
          }
        }), s(`typing`);
      } finally {
        w.current = null;
      }
    }, [c, d, i]),
    A = React.useRef(!0);
  React.useEffect(() => (A.current = !0, () => {
    A.current = !1;
  }), []);
  let j = React.useCallback(async () => {
      s(`creating`);
      try {
        let e = await ApiFetch(`/api/feedback/submit`, {
          method: `POST`,
          headers: {
            "Content-Type": `application/json`
          },
          body: JSON.stringify({
            title: v.trim(),
            body: b.trim()
          })
        });
        if (!A.current) return;
        if (!e.ok) {
          let t = await e.json().catch(() => ({}));
          throw Error(t.error || `HTTP ${e.status}`);
        }
        let n = await e.json();
        if (!A.current) return;
        n.fallback === `browser` && n.url ? i(`success`, n.opened ? `已用默认浏览器打开 GitHub Issue 预填页面，请确认并提交` : `请点击链接用默认浏览器打开 GitHub Issue 预填页面`, {
          link: {
            label: `打开 Issue 页面`,
            url: n.url,
            on_click: () => {
              ApiFetch(`/api/feedback/open-url`, {
                method: `POST`,
                headers: {
                  "Content-Type": `application/json`
                },
                body: JSON.stringify({
                  url: n.url
                })
              }).catch(() => {});
            }
          }
        }) : i(`success`, `Issue #${n.issue_number} 已创建`, {
          link: {
            label: `#${n.issue_number}`,
            url: n.html_url
          }
        }), t || Helper_1324_cQ(), r();
      } catch (e) {
        if (!A.current) return;
        i(`error`, `创建 Issue 失败: ${e.message}`, {
          on_retry: () => {
            s(`previewing`);
          }
        }), s(`previewing`);
      }
    }, [v, b, t, r, i]),
    M = c.trim().length === 0;
  return jsxRuntime.jsx(`div`, {
    ref: E,
    style: a ? OverlayRgb_pQ.overlay_mobile : OverlayRgb_pQ.overlay,
    onClick: e => {
      e.target === E.current && O();
    },
    children: jsxRuntime.jsxs(`div`, {
      style: a ? OverlayRgb_pQ.card_mobile : OverlayRgb_pQ.card,
      role: `dialog`,
      "aria-modal": `true`,
      "aria-label": `feedback`,
      children: [o === `typing` && jsxRuntime.jsx(SessionNewSessionView, {
        description: c,
        SetDescription: l,
        scrollback: d,
        SetScrollback: f,
        scrollback_error: m,
        scrollback_loaded: g,
        is_empty: M,
        is_mobile: a,
        on_analyze: k,
        on_close: O,
        first_focus_ref: D
      }), o === `analyzing` && jsxRuntime.jsx(CancelView, {
        is_mobile: a,
        on_cancel: function () {
          w.current?.abort(), s(`typing`);
        }
      }), (o === `previewing` || o === `creating`) && jsxRuntime.jsx(Input19, {
        title: v,
        SetTitle: y,
        body: b,
        SetBody: x,
        solution: S,
        is_creating: o === `creating`,
        is_mobile: a,
        on_create: j,
        on_back: () => s(`typing`),
        on_close: O
      })]
    })
  });
}

// ── FunctionDeclaration · SessionNewSessionView
function SessionNewSessionView(e) {
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsxs(`h2`, {
      style: OverlayRgb_pQ.title,
      children: [jsxRuntime.jsx(Icon, {
        name: `feedback`,
        size: 16
      }), `反馈`]
    }), jsxRuntime.jsx(`p`, {
      style: OverlayRgb_pQ.hint,
      children: `描述你遇到的问题，LLM 会生成结构化 Issue 草稿。`
    }), jsxRuntime.jsx(`textarea`, {
      ref: e.first_focus_ref,
      style: OverlayRgb_pQ.textarea,
      placeholder: `例如：打开侧栏后点击新会话，终端没有响应...`,
      value: e.description,
      onChange: t => e.SetDescription(t.target.value),
      rows: 4
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb_pQ.section_label,
      children: `终端回滚内容（可编辑 / 截断）`
    }), e.scrollback_error ? jsxRuntime.jsx(`div`, {
      style: OverlayRgb_pQ.scrollback_error,
      children: e.scrollback_error
    }) : e.scrollback_loaded ? jsxRuntime.jsx(`textarea`, {
      style: OverlayRgb_pQ.scrollback_textarea,
      value: e.scrollback,
      onChange: t => e.SetScrollback(t.target.value),
      rows: 6,
      placeholder: `(无终端内容)`
    }) : jsxRuntime.jsx(`div`, {
      style: OverlayRgb_pQ.scrollback_loading,
      children: `加载中...`
    }), jsxRuntime.jsxs(`div`, {
      style: OverlayRgb_pQ.btn_row,
      children: [jsxRuntime.jsx(`button`, {
        style: {
          ...OverlayRgb_pQ.btn_secondary,
          ...(e.is_mobile ? {
            minHeight: 44
          } : {})
        },
        className: `sessionDae-btn`,
        onClick: e.on_close,
        children: `取消`
      }), jsxRuntime.jsx(`button`, {
        style: {
          ...OverlayRgb_pQ.btn_primary,
          opacity: e.is_empty ? .5 : 1,
          ...(e.is_mobile ? {
            minHeight: 44
          } : {})
        },
        className: `sessionDae-btn`,
        disabled: e.is_empty,
        onClick: e.on_analyze,
        children: `生成 Issue 草稿`
      })]
    })]
  });
}
