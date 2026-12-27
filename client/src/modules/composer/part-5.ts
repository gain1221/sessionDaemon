// sessionDae/client/src/modules/composer/part-5.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：composer — 输入与提交：输入框、附件条、模型/推理强度/权限选择器、上下文与 Token 用量表、提交控制与中断。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { DialogPendingContext, DialogRespondContext, DialogSelectionContext } from "../dialogs/part-1.ts";
import { Helper_1018_oR } from "../i18n/part-1.ts";
import { Icon, WithNameView } from "../icons/part-1.ts";
import { WithChildrenView2 } from "../icons/part-3.ts";
import { Helper_82_un } from "../nodes/part-1.ts";
import { Helper_514_S4 } from "../shared/part-2.ts";
import { Helper_708_fC, Helper_711_hC, Helper_723_Z } from "../shared/part-3.ts";
import { Helper_1020_cR, Helper_1099_eH, Helper_1100_tH, Helper_1101_nH } from "../shared/part-4.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { Transcript_1105_oH, Transcript_1105_sH, Transcript_1117_CH, Transcript_1147_eW } from "../transcript/part-4.ts";
import { FileOpenView } from "../workspace/part-1.ts";

// ── VariableDeclaration · Composer_1097_TV
export var Composer_1097_TV = {
  strip: {
    display: `flex`,
    alignItems: `center`,
    padding: `8px 12px 0`
  },
  strip_mobile: {
    padding: `2px 12px 0`
  },
  quick_label: {
    flexShrink: 0,
    paddingRight: 6,
    fontSize: 11.5,
    fontWeight: 600,
    lineHeight: 1.6,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    color: BUBBLE_COLOR_TOKENS.system,
    whiteSpace: `nowrap`
  },
  chips_scroll: {
    flex: 1,
    minWidth: 0,
    overflowX: `auto`,
    scrollbarWidth: `none`,
    display: `flex`,
    alignItems: `center`,
    gap: 2
  },
  chips_overflow_mask: {
    maskImage: `linear-gradient(to right, ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, 1)} calc(100% - 56px), transparent)`,
    WebkitMaskImage: `linear-gradient(to right, ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, 1)} calc(100% - 56px), transparent)`
  },
  chip: {
    display: `flex`,
    alignItems: `center`,
    gap: 4,
    padding: `2px 8px`,
    borderRadius: 7,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .1),
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: 12,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: BUBBLE_COLOR_TOKENS.userAccent,
    whiteSpace: `nowrap`,
    flexShrink: 0
  },
  chip_hover: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .16),
    color: UI_THEME_TOKENS.foreground
  },
  chip_text: {
    background: `transparent`,
    border: `none`,
    color: `inherit`,
    fontFamily: `inherit`,
    fontSize: `inherit`,
    lineHeight: `inherit`,
    cursor: `pointer`,
    padding: 0
  },
  chip_close: {
    background: `transparent`,
    border: `none`,
    color: BUBBLE_COLOR_TOKENS.system,
    fontSize: UI_THEME_TOKENS.fontSize - 4,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    cursor: `pointer`,
    padding: 0,
    transition: `opacity 0.12s`
  },
  plus_wrap: {
    flexShrink: 0,
    paddingLeft: 8
  },
  plus: {
    display: `inline-flex`,
    alignItems: `center`,
    background: `transparent`,
    border: `none`,
    color: BUBBLE_COLOR_TOKENS.thinkingDim,
    lineHeight: 1.4,
    cursor: `pointer`,
    padding: `3px 7px`,
    borderRadius: 7,
    whiteSpace: `nowrap`,
    position: `relative`
  },
  plus_dot: {
    position: `absolute`,
    top: 1,
    right: 2,
    width: 7,
    height: 7,
    borderRadius: 999,
    background: BUBBLE_COLOR_TOKENS.error,
    border: `1.5px solid ${BUBBLE_COLOR_TOKENS.panelFill}`,
    pointerEvents: `none`
  },
  ghost_chip: {
    padding: `2px 10px`,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
    borderRadius: 7,
    color: BUBBLE_COLOR_TOKENS.thinkingDim,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: 12,
    lineHeight: 1.5,
    whiteSpace: `nowrap`,
    flexShrink: 0,
    cursor: `pointer`,
    background: `transparent`
  },
  floating_strip: {
    position: `absolute`,
    bottom: `100%`,
    left: 0,
    right: 0,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .88),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    padding: `4px 10px`,
    display: `flex`,
    alignItems: `center`,
    gap: 4,
    zIndex: 14
  },
  auto_hide_wrap: {
    display: `inline-flex`,
    alignItems: `center`,
    gap: 4,
    flexShrink: 0,
    marginLeft: `auto`,
    cursor: `pointer`,
    userSelect: `none`
  },
  auto_hide_checkbox_container: {
    position: `relative`,
    display: `inline-flex`,
    alignItems: `center`,
    justifyContent: `center`,
    width: 11,
    height: 11,
    flexShrink: 0
  },
  auto_hide_checkbox: {
    appearance: `none`,
    width: 11,
    height: 11,
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .2)}`,
    borderRadius: 3,
    background: `transparent`,
    margin: 0,
    cursor: `pointer`,
    flexShrink: 0,
    position: `relative`,
    display: `inline-block`,
    boxSizing: `border-box`
  },
  auto_hide_checkbox_checked: {
    background: BUBBLE_COLOR_TOKENS.userAccent,
    borderColor: BUBBLE_COLOR_TOKENS.userAccent
  },
  auto_hide_check_mark: {
    position: `absolute`,
    inset: 0,
    color: UI_THEME_TOKENS.background,
    display: `grid`,
    placeItems: `center`,
    pointerEvents: `none`
  },
  auto_hide_label: {
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: 11,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: BUBBLE_COLOR_TOKENS.system,
    whiteSpace: `nowrap`,
    userSelect: `none`,
    cursor: `pointer`
  },
  chip_mobile: {
    minHeight: 30,
    padding: `5px 8px`
  },
  chip_close_mobile: {
    padding: `8px 6px`
  },
  plus_mobile: {
    minHeight: 30,
    padding: `5px 12px`
  }
};

// ── FunctionDeclaration · FileViewer_
function FileViewer_(e, t) {
  let n = React.useRef(null),
    r = React.useRef(t);
  return r.current = t, React.useLayoutEffect(() => {
    let t = n.current;
    t.showPopover?.();
    function i() {
      if (!e?.isConnected) return r.current();
      let n = e.getBoundingClientRect(),
        i = n.top >= 175 || n.top > innerHeight - n.bottom;
      t.style.left = Math.max(10, Math.min(n.left, innerWidth - t.offsetWidth - 10)) + `px`, t.style.bottom = i ? innerHeight - n.top + 8 + `px` : `auto`, t.style.top = i ? `auto` : n.bottom + 8 + `px`, t.style.maxHeight = Math.max(0, (i ? n.top : innerHeight - n.bottom) - 18) + `px`;
    }
    function a(n) {
      n.target instanceof Element && !t.contains(n.target) && !e?.contains(n.target) && !n.target.closest(`.sessionDae-file-viewer`) && r.current();
    }
    function o(t) {
      t.key !== `Escape` || document.querySelector(`dialog[open]`) || (t.preventDefault(), t.stopPropagation(), r.current(), e?.focus());
    }
    i(), t.focus({
      preventScroll: !0
    });
    let s = new ResizeObserver(i);
    return e && s.observe(e), window.addEventListener(`resize`, i), document.addEventListener(`scroll`, i, !0), document.addEventListener(`pointerdown`, a, !0), window.addEventListener(`keydown`, o, !0), () => {
      s.disconnect(), window.removeEventListener(`resize`, i), document.removeEventListener(`scroll`, i, !0), document.removeEventListener(`pointerdown`, a, !0), window.removeEventListener(`keydown`, o, !0), t.matches(`:popover-open`) && t.hidePopover();
    };
  }, [e]), n;
}

// ── FunctionDeclaration · ListPreview
function ListPreview({
  selected: e,
  row: t,
  session_id: n,
  on_reference: r,
  on_delete: i,
  on_retry: a
}) {
  let o = t.entry,
    s = !t.failed && !t.progress && !t.resumable && o.created_at > 0;
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-files-item`,
    "data-selected": e,
    style: Transcript_1105_oH.row,
    children: [jsxRuntime.jsxs(`button`, {
      type: `button`,
      disabled: !s,
      style: Transcript_1105_oH.row_body,
      onClick: () => r(o),
      "aria-pressed": e,
      title: e ? o.display_name + ` · 本次已引用` : o.display_name,
      children: [o.is_image && o.has_thumb ? jsxRuntime.jsx(`img`, {
        style: Transcript_1105_oH.thumb,
        src: Helper_82_un(`/api/attachments/file?session_id=${encodeURIComponent(n)}&id=${encodeURIComponent(o.id)}&thumb=1`),
        alt: o.display_name
      }) : jsxRuntime.jsx(`span`, {
        className: `sessionDae-file-kind`,
        "data-type": Helper_1100_tH(o),
        style: Transcript_1105_oH.type_icon,
        children: Helper_1100_tH(o)
      }), jsxRuntime.jsx(`span`, {
        style: Transcript_1105_oH.name,
        children: o.relpath == null ? o.display_name : o.relpath
      }), jsxRuntime.jsx(`span`, {
        style: Transcript_1105_oH.size,
        children: Helper_711_hC(o.size)
      }), t.failed ? jsxRuntime.jsxs(`span`, {
        style: Transcript_1105_oH.failed,
        children: [`失败 · `, t.error_reason ?? `上传中断,请重试`]
      }) : t.resumable ? jsxRuntime.jsx(`span`, {
        style: Transcript_1105_oH.progress_text,
        children: `可续传(重新拖入该文件即可继续)`
      }) : t.progress === void 0 ? null : jsxRuntime.jsxs(`span`, {
        style: Transcript_1105_oH.progress_wrap,
        children: [jsxRuntime.jsx(`span`, {
          style: Transcript_1105_oH.progress_track,
          children: jsxRuntime.jsx(`span`, {
            style: {
              ...Transcript_1105_oH.progress_fill,
              width: `${Helper_1099_eH(t.progress)}%`
            }
          })
        }), jsxRuntime.jsxs(`span`, {
          style: Transcript_1105_oH.progress_text,
          children: [Helper_1099_eH(t.progress), `%`]
        })]
      })]
    }), s && jsxRuntime.jsx(FileOpenView, {
      className: `sessionDae-tool sessionDae-list-preview`,
      target: {
        session: n,
        entry: o
      },
      children: jsxRuntime.jsxs(`svg`, {
        width: `17`,
        height: `17`,
        viewBox: `0 0 24 24`,
        fill: `none`,
        stroke: `currentColor`,
        strokeWidth: `1.7`,
        "aria-hidden": `true`,
        children: [jsxRuntime.jsx(`path`, {
          d: `M2 12Q12 -3 22 12Q12 27 2 12Z`
        }), jsxRuntime.jsx(`circle`, {
          cx: `12`,
          cy: `12`,
          r: `3`
        })]
      })
    }), s && jsxRuntime.jsx(`a`, {
      href: Helper_82_un(Helper_708_fC(n, o.id)),
      download: o.display_name,
      title: `下载附件`,
      "aria-label": `下载 ` + o.display_name,
      children: jsxRuntime.jsx(WithNameView, {
        name: `download`,
        size: 16
      })
    }), t.failed && jsxRuntime.jsx(`span`, {
      style: Transcript_1105_oH.retry,
      onClick: e => {
        e.stopPropagation(), a(o.upload_id);
      },
      children: `[重试]`
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      "aria-label": `删除 ` + o.display_name,
      title: `删除附件`,
      onClick: e => {
        e.stopPropagation(), i(o.id);
      },
      children: s ? jsxRuntime.jsx(WithNameView, {
        name: `trash`,
        size: 16
      }) : `×`
    })]
  });
}

// ── FunctionDeclaration · FilesActionsView
export function FilesActionsView({
  referenced: e,
  anchor: t,
  session_id: n,
  rows: r,
  uploading_count: i,
  on_reference: a,
  on_delete: o,
  on_retry: s,
  on_pick_files: c,
  on_pick_dir: l,
  on_close: u
}) {
  let d = FileViewer_(t, u);
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-files-panel`,
    role: `region`,
    "aria-label": `会话附件`,
    style: Transcript_1105_oH.panel,
    ref: d,
    popover: `manual`,
    tabIndex: -1,
    onClick: e => e.stopPropagation(),
    children: [r.length > 0 && jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [jsxRuntime.jsxs(`div`, {
        style: Transcript_1105_oH.header,
        children: [jsxRuntime.jsx(`span`, {
          children: `会话附件`
        }), i > 0 && jsxRuntime.jsx(`span`, {
          children: `上传中 ${i}`
        }), jsxRuntime.jsx(`span`, {
          className: `sessionDae-file-count`,
          children: r.filter(e => !e.progress && !e.failed).length
        })]
      }), jsxRuntime.jsx(`div`, {
        style: Transcript_1105_oH.list,
        children: r.map(t => jsxRuntime.jsx(ListPreview, {
          row: t,
          selected: e.has(t.entry.id),
          session_id: n,
          on_reference: a,
          on_delete: o,
          on_retry: s
        }, t.entry.id))
      })]
    }), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-files-actions`,
      style: Transcript_1105_oH.footer,
      children: [jsxRuntime.jsxs(`button`, {
        type: `button`,
        onClick: c,
        children: [jsxRuntime.jsx(WithNameView, {
          name: `plus`,
          size: 16
        }), `添加文件`]
      }), l && jsxRuntime.jsxs(`button`, {
        type: `button`,
        title: `保留目录结构`,
        onClick: l,
        children: [jsxRuntime.jsx(WithNameView, {
          name: `folderPlus`,
          size: 16
        }), `添加文件夹`]
      })]
    })]
  });
}

// ── FunctionDeclaration · UploadCancelView
export function UploadCancelView({
  display_name: e,
  size: t,
  mobile: n = !1,
  on_confirm: r,
  on_cancel: i
}) {
  return jsxRuntime.jsx(`div`, {
    style: Transcript_1105_sH.overlay,
    children: jsxRuntime.jsxs(`div`, {
      style: {
        ...Transcript_1105_sH.card,
        ...(n ? {
          flex: 1,
          width: `100%`,
          maxWidth: `100%`,
          height: `100%`,
          borderRadius: 0,
          justifyContent: `center`
        } : {})
      },
      children: [jsxRuntime.jsxs(`div`, {
        style: Transcript_1105_sH.message,
        children: [e, `(`, Helper_1101_nH(t), `)体积较大,确认上传?`]
      }), jsxRuntime.jsxs(`div`, {
        style: {
          ...Transcript_1105_sH.buttons,
          ...(n ? {
            flexDirection: `column`,
            justifyContent: `stretch`
          } : {})
        },
        children: [jsxRuntime.jsx(`span`, {
          style: {
            ...Transcript_1105_sH.confirm_button,
            ...(n ? {
              width: `100%`,
              minHeight: 44,
              textAlign: `center`,
              boxSizing: `border-box`
            } : {})
          },
          onClick: r,
          children: `确认上传`
        }), jsxRuntime.jsx(`span`, {
          style: {
            ...Transcript_1105_sH.cancel_button,
            ...(n ? {
              width: `100%`,
              minHeight: 44,
              textAlign: `center`,
              boxSizing: `border-box`
            } : {})
          },
          onClick: i,
          children: `取消`
        })]
      })]
    })
  });
}

// ── FunctionDeclaration · Input7
export function Input7({
  options: e,
  semantic: t = !1
}) {
  React.useContext(DialogRespondContext);
  let n = React.useContext(DialogSelectionContext),
    r = React.useContext(DialogPendingContext);
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: Transcript_1117_CH.options_scroll,
      children: e.map((e, i) => {
        if (t && e.input) return null;
        let a = n.selections.includes(i);
        return jsxRuntime.jsxs(`button`, {
          type: `button`,
          style: {
            ...Transcript_1117_CH.option,
            ...(a ? Transcript_1117_CH.option_selected : {}),
            ...(r ? Transcript_1117_CH.option_mobile : {})
          },
          onClick: () => n.Toggle_(i),
          "aria-pressed": a,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              ...Transcript_1117_CH.checkbox,
              ...(a ? Transcript_1117_CH.checkbox_on : {})
            },
            children: a ? jsxRuntime.jsx(Icon, {
              name: `check`,
              size: 10
            }) : null
          }), jsxRuntime.jsxs(`span`, {
            style: Transcript_1117_CH.option_text,
            children: [jsxRuntime.jsx(`span`, {
              style: Transcript_1117_CH.option_label,
              children: e.label
            }), e.description !== void 0 && jsxRuntime.jsx(`span`, {
              style: Transcript_1117_CH.option_desc,
              children: e.description
            })]
          })]
        }, i);
      })
    }), jsxRuntime.jsx(WithChildrenView2, {
      children: jsxRuntime.jsxs(`div`, {
        style: {
          ...Transcript_1117_CH.action_row,
          ...(r ? Transcript_1117_CH.action_row_mobile : {})
        },
        children: [t && jsxRuntime.jsx(`input`, {
          type: `text`,
          style: {
            ...Transcript_1117_CH.input_box,
            ...(r ? Transcript_1117_CH.input_box_mobile : {})
          },
          value: n.other_input ?? ``,
          placeholder: `补充说明（可选）`,
          spellCheck: !1,
          onChange: e => n.SetOtherInput_(e.target.value)
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: {
            ...Transcript_1117_CH.input_submit,
            ...(r ? Transcript_1117_CH.input_submit_mobile : {}),
            ...(n.pending_label === void 0 ? {} : Transcript_1117_CH.input_submit_disabled)
          },
          disabled: n.pending_label !== void 0,
          onClick: () => n.Confirm_(),
          children: n.pending_label ?? `提交（${n.selections.length}）`
        })]
      })
    })]
  });
}

// ── FunctionDeclaration · Helper_1144_wU
function Helper_1144_wU(e) {
  switch (e) {
    case `running`:
      return BUBBLE_COLOR_TOKENS.runningAccent;
    case `completed`:
      return BUBBLE_COLOR_TOKENS.downloadAccent;
    case `failed`:
      return BUBBLE_COLOR_TOKENS.error;
    case `killed`:
    case `interrupted`:
      return BUBBLE_COLOR_TOKENS.system;
  }
}

// ── FunctionDeclaration · Component_1145
export function Component_1145(e, t, n, r) {
  return jsxRuntime.jsxs(`div`, {
    style: {
      ...Transcript_1147_eW.row,
      ...(e.depth >= 2 ? {
        paddingLeft: `${UI_THEME_TOKENS.spacing * e.depth}px`
      } : {}),
      ...(t ? Transcript_1147_eW.row_selected : {})
    },
    onClick: () => {
      n(e.agent_id);
    },
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1147_eW.line1,
      children: [e.depth >= 2 ? jsxRuntime.jsx(`span`, {
        style: Transcript_1147_eW.glyph,
        children: `↳`
      }) : null, jsxRuntime.jsx(`span`, {
        style: {
          ...Transcript_1147_eW.dot,
          background: Helper_1144_wU(e.status)
        }
      }), jsxRuntime.jsx(`span`, {
        style: Transcript_1147_eW.type_badge,
        children: e.agent_type === `` ? `agent` : e.agent_type
      }), e.model != null && e.model !== `` ? jsxRuntime.jsx(`span`, {
        style: Transcript_1147_eW.model_badge,
        title: e.model,
        children: Helper_514_S4(e.model)
      }) : null, e.usage == null ? null : jsxRuntime.jsxs(`span`, {
        style: Transcript_1147_eW.meta,
        children: [e.usage.context_tokens != null && e.usage.context_limit != null && e.usage.context_limit > 0 ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [`ctx `, Math.round(e.usage.context_tokens / e.usage.context_limit * 100), `% · `, Helper_1018_oR(e.usage.context_tokens)]
        }) : jsxRuntime.jsx(jsxRuntime.Fragment, {
          children: Helper_1018_oR(e.usage.total_tokens)
        }), ` · `, Helper_1020_cR(e.usage.duration_ms)]
      }), r]
    }), jsxRuntime.jsx(`div`, {
      style: Transcript_1147_eW.line2,
      title: e.description === `` ? e.agent_id : e.description,
      children: jsxRuntime.jsx(`span`, {
        style: Transcript_1147_eW.description,
        children: e.description === `` ? e.agent_id : e.description
      })
    })]
  });
}

// ── FunctionDeclaration · Helper_1167_EW
export function Helper_1167_EW(e) {
  switch (e) {
    case `running`:
      return BUBBLE_COLOR_TOKENS.runningAccent;
    case `completed`:
      return BUBBLE_COLOR_TOKENS.downloadAccent;
    case `failed`:
    case `killed`:
      return BUBBLE_COLOR_TOKENS.error;
    case `interrupted`:
      return BUBBLE_COLOR_TOKENS.system;
  }
}

// ── FunctionDeclaration · Interrupt_
export function Interrupt_(e) {
  switch (e) {
    case `running`:
      return `运行中`;
    case `completed`:
      return `完成`;
    case `failed`:
      return `失败`;
    case `killed`:
      return `终止`;
    case `interrupted`:
      return `中断`;
  }
}
