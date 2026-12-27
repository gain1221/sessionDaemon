// sessionDae/client/src/modules/composer/part-7.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：composer — 输入与提交：输入框、附件条、模型/推理强度/权限选择器、上下文与 Token 用量表、提交控制与中断。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { OverlayRgb_pQ } from "../shared/part-6.ts";
import { CloseView } from "../icons/part-3.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_723_Z } from "../shared/part-3.ts";
import { Util_1245_CJ } from "../shared/part-4.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { Input17 } from "../workspace/part-2.ts";

// ── VariableDeclaration · Composer_1176_gG
export var Composer_1176_gG = {
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    display: `flex`,
    flexDirection: `row`,
    background: UI_THEME_TOKENS.background,
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight
  },
  column: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: `flex`,
    flexDirection: `column`,
    position: `relative`,
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight
  },
  scroll_host: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    display: `flex`,
    flexDirection: `column`,
    position: `relative`
  },
  empty_wrap: {
    position: `absolute`,
    inset: 0,
    display: `flex`,
    flexDirection: `column`,
    alignItems: `center`,
    justifyContent: `center`,
    gap: UI_THEME_TOKENS.spacing,
    padding: UI_THEME_TOKENS.spacing * 2,
    pointerEvents: `none`
  },
  empty_column: {
    display: `flex`,
    flexDirection: `column`,
    alignItems: `stretch`,
    gap: UI_THEME_TOKENS.spacing,
    width: `100%`,
    minWidth: 0
  },
  empty_card: {
    display: `flex`,
    flexDirection: `column`,
    alignItems: `center`,
    gap: UI_THEME_TOKENS.spacing,
    boxSizing: `border-box`,
    width: `100%`,
    padding: `${UI_THEME_TOKENS.spacing * 3}px ${UI_THEME_TOKENS.spacing * 3}px`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
    borderRadius: UI_THEME_TOKENS.radius,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .015),
    textAlign: `center`
  },
  empty_name: {
    fontSize: UI_THEME_TOKENS.fontSize + 2,
    color: UI_THEME_TOKENS.foreground
  },
  empty_workspace: {
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    maxWidth: `80%`,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  },
  jump_pill: {
    position: `absolute`,
    right: UI_THEME_TOKENS.spacing * 2,
    bottom: UI_THEME_TOKENS.spacing * 2,
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing}px`,
    border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
    borderRadius: UI_THEME_TOKENS.radius,
    background: BUBBLE_COLOR_TOKENS.toolCardBg,
    color: BUBBLE_COLOR_TOKENS.system,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    cursor: `pointer`
  },
  input_card: {
    position: `relative`,
    width: `100%`,
    maxWidth: 800,
    margin: `0 auto`,
    background: BUBBLE_COLOR_TOKENS.toolCardBg,
    border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
    borderRadius: 14,
    boxShadow: `0 1px 2px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .18)}`
  },
  input_card_mobile: {
    width: `auto`,
    margin: `0 10px 10px`
  },
  input_card_reject: {
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.error, .45)}`
  },
  input_live: {
    display: `flex`,
    flexDirection: `column`,
    flexShrink: 0
  },
  input_shroud: {
    display: `flex`,
    flexDirection: `column`,
    flexShrink: 0,
    pointerEvents: `none`,
    opacity: .5,
    filter: `grayscale(1)`
  },
  shroud_hint: {
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    color: BUBBLE_COLOR_TOKENS.system
  },
  suspended_hint: {
    display: `flex`,
    alignItems: `center`,
    justifyContent: `space-between`,
    gap: 8,
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    color: BUBBLE_COLOR_TOKENS.system
  },
  suspended_resume: {
    flexShrink: 0,
    border: `1px solid ${BUBBLE_COLOR_TOKENS.userAccent}`,
    background: `transparent`,
    color: BUBBLE_COLOR_TOKENS.userAccent,
    borderRadius: 999,
    padding: `2px 10px`,
    fontSize: UI_THEME_TOKENS.fontSize - 3,
    cursor: `pointer`
  },
  waking_hint: {
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    color: BUBBLE_COLOR_TOKENS.thinkingAccent
  },
  relay_hint: {
    flexShrink: 0,
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
    borderTop: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: BUBBLE_COLOR_TOKENS.error
  },
  link_notice: {
    flexShrink: 0,
    padding: `${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${UI_THEME_TOKENS.spacing * 2}px`,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: BUBBLE_COLOR_TOKENS.system
  },
  readonly_composer: {
    display: `flex`,
    alignItems: `center`,
    gap: 8,
    padding: `10px 12px`,
    fontSize: 12.5,
    color: DESIGN_TOKENS.ink_muted_48,
    background: DESIGN_TOKENS.surface_tile,
    borderBottomLeftRadius: 12,
    borderBottomRightRadius: 12
  },
  readonly_text: {
    fontWeight: 600,
    color: DESIGN_TOKENS.ink
  },
  readonly_hint: {
    marginLeft: `auto`,
    fontSize: 11.5
  }
};

// ── FunctionDeclaration · Helper_1236_pJ
export function Helper_1236_pJ(e, t, n) {
  let r = [],
    i = e => {
      let t = Date.parse(e);
      return Number.isFinite(t) ? t : void 0;
    };
  e != null && r.push({
    kind: `user`,
    item: {
      kind: `user`,
      key: `requirement`,
      text: e,
      truncated: !1,
      time: i(t)
    }
  });
  let a = !1;
  for (let e of n) {
    let t = `${e.position.segment}:${e.position.seq}`,
      n = e.text ?? e.question ?? null,
      o = n?.text ?? ``,
      s = n?.truncated === !0;
    if (e.kind === `person_message`) {
      r.push({
        kind: `user`,
        item: {
          kind: `user`,
          key: t,
          text: o,
          truncated: s,
          time: i(e.ts)
        }
      }), a = !1;
      continue;
    }
    if (e.kind === `review_comment`) {
      let n = e.source,
        s = n == null ? `GitLab` : `${n.kind === `mr` ? `MR !` : `issue #`}${n.iid}`;
      r.push({
        kind: `review`,
        key: t,
        author: e.author_name ?? String(e.author ?? `?`),
        where: s,
        url: n?.url ?? null,
        text: o,
        time: i(e.ts)
      }), a = !1;
      continue;
    }
    let c = e.kind === `clarification_asked`;
    r.push({
      kind: `assistant`,
      item: {
        kind: `assistant`,
        key: t,
        text: o,
        thinking: ``,
        truncated: s,
        time: i(e.ts)
      },
      ask: c,
      show_identity: c || !a
    }), a = !0;
  }
  return r;
}

// ── FunctionDeclaration · Helper_1246_TJ
export function Helper_1246_TJ(e, t) {
  let n = t.success_now ? t.now_ms + Util_1245_CJ : e.success_until,
    r;
  if (t.dragging) r = `dragging`;else if (t.attention > 0) r = `attention`;else if (n != null && t.now_ms < n) r = `success`;else if (t.working) r = `thinking`;else {
    let e = Math.max(t.last_activity_ms, t.last_interaction_ms, n ?? 0);
    r = !t.hover && t.now_ms - e >= 6e5 ? `sleep` : `idle`;
  }
  return {
    state: r,
    success_until: n != null && t.now_ms >= n ? null : n,
    entered: r !== e.state
  };
}

// ── FunctionDeclaration · Helper_1248_eY
export function Helper_1248_eY(e, t) {
  if (t.count === 1) return `1 件事需要你处理：${t.single?.title ?? ``}`;
  if (t.count > 1) return `${t.count} 件事需要你处理：${t.list[0]?.title ?? ``} 等`;
  switch (e) {
    case `dragging`:
      return `松手就放在这里`;
    case `success`:
      return `完成了一件，已交付`;
    case `thinking`:
      return `正在处理…`;
    case `sleep`:
      return `休息中，有事叫我`;
    default:
      return `我在，有事随时说`;
  }
}

// ── FunctionDeclaration · Thinking_
export function Thinking_(e) {
  let t = [],
    n = e.cli_backend_id === `pi`;
  return n ? t.push(`pi agent`) : e.agent_name && t.push(`Agent ${e.agent_name}`), t.push(`思考 ${e.thinking}`), n || t.push(`Bypass ${e.bypass ? `开` : `关`}`), t.join(` · `);
}

// ── FunctionDeclaration · CancelView
export function CancelView({
  is_mobile: e,
  on_cancel: t
}) {
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`h2`, {
      style: OverlayRgb_pQ.title,
      children: `正在分析...`
    }), jsxRuntime.jsxs(`div`, {
      style: OverlayRgb_pQ.spinner_row,
      children: [jsxRuntime.jsx(`span`, {
        style: OverlayRgb_pQ.spinner
      }), jsxRuntime.jsx(`span`, {
        style: OverlayRgb_pQ.spinner_text,
        children: `LLM 正在生成 Issue 草稿`
      })]
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb_pQ.btn_row,
      children: jsxRuntime.jsx(`button`, {
        style: {
          ...OverlayRgb_pQ.btn_secondary,
          ...(e ? {
            minHeight: 44
          } : {})
        },
        className: `sessionDae-btn`,
        onClick: t,
        children: `取消`
      })
    })]
  });
}

// ── FunctionDeclaration · Input19
export function Input19(e) {
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`h2`, {
      style: OverlayRgb_pQ.title,
      children: `预览 / 编辑 Issue 草稿`
    }), jsxRuntime.jsx(`label`, {
      style: OverlayRgb_pQ.section_label,
      children: `标题`
    }), jsxRuntime.jsx(`input`, {
      style: OverlayRgb_pQ.title_input,
      value: e.title,
      onChange: t => e.SetTitle(t.target.value)
    }), jsxRuntime.jsx(`label`, {
      style: OverlayRgb_pQ.section_label,
      children: `正文`
    }), jsxRuntime.jsx(`textarea`, {
      style: OverlayRgb_pQ.body_textarea,
      value: e.body,
      onChange: t => e.SetBody(t.target.value),
      rows: 10
    }), e.solution && jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [jsxRuntime.jsx(`label`, {
        style: OverlayRgb_pQ.section_label,
        children: `建议解决方案`
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb_pQ.solution_box,
        children: e.solution
      })]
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
        onClick: e.on_back,
        disabled: e.is_creating,
        children: `返回`
      }), jsxRuntime.jsx(`button`, {
        style: {
          ...OverlayRgb_pQ.btn_secondary,
          ...(e.is_mobile ? {
            minHeight: 44
          } : {})
        },
        className: `sessionDae-btn`,
        onClick: e.on_close,
        disabled: e.is_creating,
        children: `取消`
      }), jsxRuntime.jsx(`button`, {
        style: {
          ...OverlayRgb_pQ.btn_primary,
          opacity: e.is_creating ? .5 : 1,
          ...(e.is_mobile ? {
            minHeight: 44
          } : {})
        },
        className: `sessionDae-btn`,
        disabled: e.is_creating,
        onClick: e.on_create,
        children: e.is_creating ? `创建中...` : `确认创建`
      })]
    })]
  });
}

// ── FunctionDeclaration · SessionProjectView2
export function SessionProjectView2({
  initial_mode: e,
  on_close: t,
  preselect_agent: n,
  initial_workspace: r,
  initial_name: i,
  initial_draft: a
}) {
  let [o, s] = React.useState(e);
  return jsxRuntime.jsx(CloseView, {
    open: !0,
    on_close: t,
    title: o === `project` ? `新建项目` : `新建会话`,
    max_height: `92%`,
    position_mode: `flow`,
    children: jsxRuntime.jsx(Input17, {
      mobile: !0,
      mode: o,
      on_change_mode: s,
      on_close: t,
      preselect_agent: n,
      initial_workspace: r,
      initial_name: i,
      initial_draft: a
    })
  });
}
