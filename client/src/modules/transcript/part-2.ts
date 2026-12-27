// sessionDae/client/src/modules/transcript/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：transcript — 对话渲染：气泡/终端双模式、结构化事件折叠、Markdown/代码/公式、工具调用卡片、最小地图与运行统计。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Feedback_912_M, Feedback_912_gM, Feedback_912_hM, Feedback_912_mM, Feedback_912_pM } from "../feedback/part-1.ts";
import { Icon, SourceLine, WithNameView } from "../icons/part-1.ts";
import { Component_857, Icons_966_vF, InlineCodeView, WithBlock2, WithBlocksView, WithFilePathView } from "../icons/part-2.ts";
import { Helper_53_it } from "../shared/part-1.ts";
import { Helper_723_Z, Helper_794_aD, Helper_901_eM, Helper_902_tM, Helper_908_sM, Helper_910_dM, Helper_926_mN, Helper_930_CN, Helper_949_tF, Util_811_nO, Util_909_cM, Util_909_lM, Util_909_uM } from "../shared/part-3.ts";
import { Helper_962_mF } from "../shared/part-4.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "./part-1.ts";
import { FileOpenView, OutputList } from "../workspace/part-1.ts";

// ── VariableDeclaration · MessageClamp_aA, MessageClamp_oA, MessageClamp_sA, MessageClamp_cA
export var MessageClamp_aA = {
    row: {
      display: `flex`,
      flexDirection: `column`,
      alignItems: `flex-start`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      minWidth: 0
    },
    label: {
      display: `flex`,
      alignItems: `center`,
      gap: `${UI_THEME_TOKENS.spacing / 2}px`,
      marginBottom: `${UI_THEME_TOKENS.spacing / 2}px`,
      fontSize: 11.5,
      fontWeight: 600,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      lineHeight: 1.2,
      fontVariantNumeric: `tabular-nums`
    },
    who: {
      display: `inline-flex`,
      alignItems: `center`,
      height: 18,
      padding: `0 6px`,
      borderRadius: 5,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .1),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .16)}`,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontSize: UI_THEME_TOKENS.fontSize - 3.5,
      letterSpacing: `0.04em`
    },
    bubble: {
      maxWidth: 740,
      boxSizing: `border-box`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .09),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .14)}`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      borderRadius: `12px 12px 12px 4px`,
      padding: `10px 14px`
    },
    text: {
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    chip: {
      display: `inline-flex`,
      alignItems: `center`,
      gap: `${UI_THEME_TOKENS.spacing / 2}px`,
      padding: `0 ${UI_THEME_TOKENS.spacing / 2}px`,
      borderRadius: `${UI_THEME_TOKENS.radius / 2}px`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`
    },
    chip_name: {
      color: UI_THEME_TOKENS.foreground,
      whiteSpace: `nowrap`
    },
    chip_size: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      whiteSpace: `nowrap`
    },
    chip_image: {
      maxHeight: 64,
      maxWidth: `100%`,
      borderRadius: `${UI_THEME_TOKENS.radius / 2}px`,
      verticalAlign: `bottom`
    }
  },
  MessageClamp_oA = React.memo(function ({
    item: e,
    attachments: t,
    session_id: n,
    mobile: r
  }) {
    let [i, a] = React.useState(!1),
      o = e.text.length > 1200 || e.text.split(`
`).length > 18;
    return jsxRuntime.jsx(`div`, {
      className: `sessionDae-user-row sessionDae-user-line`,
      style: MessageClamp_aA.row,
      children: jsxRuntime.jsxs(`div`, {
        style: r ? {
          ...MessageClamp_aA.bubble,
          maxWidth: `100%`,
          overflowWrap: `anywhere`
        } : MessageClamp_aA.bubble,
        children: [e.time === void 0 ? null : jsxRuntime.jsxs(`div`, {
          className: `sessionDae-user-meta`,
          style: MessageClamp_aA.label,
          title: new Date(e.time).toLocaleString(),
          children: [jsxRuntime.jsx(`span`, {
            style: MessageClamp_aA.who,
            children: `你`
          }), jsxRuntime.jsx(`span`, {
            children: function (e) {
              let t = new Date(e),
                n = e => String(e).padStart(2, `0`);
              return `${n(t.getHours())}:${n(t.getMinutes())}`;
            }(e.time)
          })]
        }), jsxRuntime.jsx(`div`, {
          className: o && !i ? `sessionDae-message-clamp` : void 0,
          style: MessageClamp_aA.text,
          children: Component_857(e.text, t, n)
        }), o && jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `sessionDae-fold-text`,
          onClick: () => a(!i),
          children: i ? `收起` : `展开全文`
        }), e.truncated ? jsxRuntime.jsx(`div`, {
          style: MessageClamp_aA.placeholder,
          children: Util_811_nO
        }) : null]
      })
    });
  }, function (e, t) {
    return e.item.text === t.item.text && e.item.truncated === t.item.truncated && e.item.time === t.item.time && e.attachments === t.attachments && e.session_id === t.session_id && e.mobile === t.mobile;
  }),
  MessageClamp_sA = React.createContext(null),
  MessageClamp_cA = React.createContext(null);

// ── FunctionDeclaration · SideChat_
export function SideChat_(e, t) {
  return {
    className: `sessionDae-side-chat` + (e ? ` is-mobile` : ``) + (t ? ` is-expanded` : ``),
    style: {
      background: `var(--bg, ${UI_THEME_TOKENS.background})`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight
    }
  };
}

// ── VariableDeclaration · Transcript_880_oj
export var Transcript_880_oj = {
  notice: {
    display: `flex`,
    alignItems: `flex-start`,
    gap: UI_THEME_TOKENS.spacing,
    boxSizing: `border-box`,
    margin: `0 0 ${UI_THEME_TOKENS.spacing}px`,
    padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.error, .07),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.error, .28)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: BUBBLE_COLOR_TOKENS.error
  },
  notice_mobile: {
    margin: `0 4px 4px`
  },
  glyph: {
    flexShrink: 0,
    lineHeight: UI_THEME_TOKENS.lineHeight
  },
  text: {
    flex: 1,
    minWidth: 0,
    wordBreak: `break-word`,
    whiteSpace: `pre-wrap`
  }
};

// ── VariableDeclaration · Transcript_882_cj
export var Transcript_882_cj = {
  line: {
    marginTop: UI_THEME_TOKENS.spacing * 2,
    padding: `0 ${UI_THEME_TOKENS.spacing / 2}px`,
    fontFamily: UI_THEME_TOKENS.fontFamilyUi,
    fontSize: UI_THEME_TOKENS.fontSize,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: UI_THEME_TOKENS.foreground
  },
  line_mobile: {
    marginTop: UI_THEME_TOKENS.spacing
  },
  row: {
    display: `flex`,
    alignItems: `baseline`,
    justifyContent: `center`,
    flexWrap: `wrap`,
    gap: UI_THEME_TOKENS.spacing,
    minWidth: 0
  },
  model_id: {
    fontWeight: 600,
    fontSize: UI_THEME_TOKENS.fontSize + 1,
    color: UI_THEME_TOKENS.foreground,
    wordBreak: `break-all`
  },
  context_chip: {
    flexShrink: 0,
    padding: `3px 8px`,
    borderRadius: 999,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .055),
    color: BUBBLE_COLOR_TOKENS.timestamp,
    fontSize: UI_THEME_TOKENS.fontSize - 3,
    lineHeight: 1.2,
    whiteSpace: `nowrap`
  },
  text_only_chip: {
    flexShrink: 0,
    padding: `3px 8px`,
    borderRadius: 999,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.runningAccent, .13),
    color: BUBBLE_COLOR_TOKENS.runningAccent,
    fontSize: UI_THEME_TOKENS.fontSize - 3,
    lineHeight: 1.2,
    whiteSpace: `nowrap`
  },
  hint: {
    marginTop: UI_THEME_TOKENS.spacing,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    wordBreak: `break-word`,
    textAlign: `center`,
    maxWidth: 420,
    marginLeft: `auto`,
    marginRight: `auto`
  }
};

// ── FunctionDeclaration · CopySelect
function CopySelect({
  markdown: e,
  plain_text: t,
  mobile: n
}) {
  let [r, i] = React.useState(!1),
    [a, o] = React.useState(`idle`),
    [s, c] = React.useState(0),
    [l, d] = React.useState(!1),
    f = React.useRef(null),
    m = React.useRef(null),
    h = a === `copied` ? `已复制` : a === `failed` ? `复制失败` : `复制`,
    g = a === `copied` ? `check` : a === `failed` ? `alert` : `copy`,
    _ = a === `copied` ? BUBBLE_COLOR_TOKENS.diffAdd : a === `failed` ? BUBBLE_COLOR_TOKENS.error : BUBBLE_COLOR_TOKENS.timestamp,
    y = React.useCallback(async n => {
      i(!1);
      let r = await Helper_53_it(n === `markdown` ? e : t());
      o(r ? `copied` : `failed`), c(e => e + 1);
    }, [e, t]);
  React.useEffect(() => {
    if (a === `idle`) return;
    let e = window.setTimeout(() => o(`idle`), a === `copied` ? Util_909_lM : Util_909_uM);
    return () => window.clearTimeout(e);
  }, [a, s]), React.useEffect(() => {
    if (!r) return;
    let e = e => {
        f.current !== null && !f.current.contains(e.target) && i(!1);
      },
      t = e => {
        e.key === `Escape` && (e.stopPropagation(), i(!1), m.current?.focus());
      };
    return document.addEventListener(`pointerdown`, e, !0), document.addEventListener(`keydown`, t, !0), () => {
      document.removeEventListener(`pointerdown`, e, !0), document.removeEventListener(`keydown`, t, !0);
    };
  }, [r]);
  let b = () => {
      let e = m.current;
      if (e !== null) {
        let t = Helper_910_dM(e),
          n = e.getBoundingClientRect().bottom,
          r = t === null ? window.innerHeight - n : t.getBoundingClientRect().bottom - n;
        d(Helper_908_sM(r, Util_909_cM));
      }
      i(!0);
    },
    x = r ? jsxRuntime.jsxs(`div`, {
      role: `menu`,
      "aria-label": `复制格式`,
      className: `MsgCopyMenu_`,
      style: n ? {
        ...Feedback_912_hM.panel,
        ...Feedback_912_hM.mobile
      } : {
        ...Feedback_912_hM.panel,
        ...(l ? Feedback_912_hM.up : Feedback_912_hM.down)
      },
      children: [jsxRuntime.jsxs(`button`, {
        type: `button`,
        role: `menuitem`,
        className: `MsgCopyItem_`,
        style: Feedback_912_hM.item,
        onClick: () => void y(`markdown`),
        children: [jsxRuntime.jsx(`span`, {
          style: Feedback_912_hM.item_icon,
          children: jsxRuntime.jsx(Icon, {
            name: `file`,
            size: 13
          })
        }), jsxRuntime.jsx(`span`, {
          children: `Markdown 格式`
        }), jsxRuntime.jsx(`span`, {
          style: Feedback_912_hM.hint,
          children: `保留排版`
        })]
      }), jsxRuntime.jsxs(`button`, {
        type: `button`,
        role: `menuitem`,
        className: `MsgCopyItem_`,
        style: Feedback_912_hM.item,
        onClick: () => void y(`plain`),
        children: [jsxRuntime.jsx(`span`, {
          style: Feedback_912_hM.item_icon,
          children: jsxRuntime.jsx(Icon, {
            name: `menu`,
            size: 13
          })
        }), jsxRuntime.jsx(`span`, {
          children: `纯文本`
        }), jsxRuntime.jsx(`span`, {
          style: Feedback_912_hM.hint,
          children: `只要文字`
        })]
      })]
    }) : null;
  return n ? jsxRuntime.jsxs(`div`, {
    ref: f,
    style: Feedback_912_mM.mobile_root,
    children: [jsxRuntime.jsx(`style`, {
      children: Feedback_912_pM
    }), a === `idle` ? null : jsxRuntime.jsx(`span`, {
      "aria-live": `polite`,
      style: {
        ...Feedback_912_mM.mobile_feedback,
        color: _
      },
      children: h
    }), jsxRuntime.jsx(`button`, {
      ref: m,
      type: `button`,
      className: `MsgCopyMobile_`,
      style: {
        ...Feedback_912_mM.mobile_button,
        color: _
      },
      "aria-label": `复制选项`,
      "aria-haspopup": `menu`,
      "aria-expanded": r,
      onClick: () => r ? i(!1) : b(),
      children: jsxRuntime.jsx(Icon, {
        name: g,
        size: 14
      })
    }), x]
  }) : jsxRuntime.jsxs(`div`, {
    ref: f,
    className: `MsgCopyActions_${r || a !== `idle` ? ` on` : ``}`,
    style: Feedback_912_mM.root,
    children: [jsxRuntime.jsx(`style`, {
      children: Feedback_912_pM
    }), jsxRuntime.jsxs(`div`, {
      style: Feedback_912_mM.split,
      children: [jsxRuntime.jsxs(`button`, {
        type: `button`,
        className: `MsgCopyBtn_`,
        style: {
          ...Feedback_912_mM.main,
          color: _
        },
        "aria-label": `复制为 Markdown`,
        onClick: () => void y(`markdown`),
        children: [g === `copy` ? jsxRuntime.jsx(WithNameView, {
          name: `copy`,
          size: 15
        }) : jsxRuntime.jsx(Icon, {
          name: g,
          size: 13
        }), jsxRuntime.jsx(`span`, {
          "aria-live": `polite`,
          children: h
        })]
      }), jsxRuntime.jsx(`span`, {
        style: Feedback_912_mM.sep
      }), jsxRuntime.jsx(`button`, {
        ref: m,
        type: `button`,
        className: `MsgCopyBtn_`,
        style: Feedback_912_mM.chevron,
        "aria-label": `选择复制格式`,
        "aria-haspopup": `menu`,
        "aria-expanded": r,
        onClick: () => r ? i(!1) : b(),
        children: jsxRuntime.jsx(`span`, {
          style: {
            display: `inline-flex`,
            transform: r ? `rotate(180deg)` : void 0,
            transition: `transform .16s cubic-bezier(.16,1,.3,1)`
          },
          children: jsxRuntime.jsx(WithNameView, {
            name: `down`,
            size: 12
          })
        })
      })]
    }), x]
  });
}

// ── FunctionDeclaration · CopyCodeView
function CopyCodeView({
  code: e,
  mobile: t
}) {
  let [n, r] = React.useState(`idle`),
    [i, a] = React.useState(0),
    o = n === `copied` ? `check` : n === `failed` ? `alert` : `copy`,
    s = n === `copied` ? BUBBLE_COLOR_TOKENS.diffAdd : n === `failed` ? BUBBLE_COLOR_TOKENS.error : BUBBLE_COLOR_TOKENS.timestamp,
    c = n === `copied` ? `已复制代码块` : n === `failed` ? `复制代码块失败` : ``,
    l = t ? `CodeBlockCopyMobile_` : `CodeBlockCopy_`,
    d = n === `idle` || t ? l : `${l} on`,
    f = React.useCallback(async () => {
      let t = await Helper_53_it(e);
      r(t ? `copied` : `failed`), a(e => e + 1);
    }, [e]);
  return React.useEffect(() => {
    if (n === `idle`) return;
    let e = window.setTimeout(() => r(`idle`), n === `copied` ? Feedback_912_gM : Feedback_912_M);
    return () => window.clearTimeout(e);
  }, [n, i]), jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`style`, {
      children: Transcript_914_yM
    }), jsxRuntime.jsxs(`button`, {
      type: `button`,
      className: d,
      style: {
        ...Transcript_914_bM.button,
        color: s
      },
      "aria-label": `复制代码块`,
      title: `复制代码块`,
      onClick: () => void f(),
      children: [jsxRuntime.jsx(`span`, {
        "aria-live": `polite`,
        style: Transcript_914_bM.sr_status,
        children: c
      }), o === `copy` ? jsxRuntime.jsx(WithNameView, {
        name: `copy`,
        size: 15
      }) : jsxRuntime.jsx(Icon, {
        name: o,
        size: 13
      })]
    })]
  });
}

// ── VariableDeclaration · Transcript_914_yM, Transcript_914_bM, Transcript_914_xM
var Transcript_914_yM = `
  .CodeBlockCopy_ { opacity: 0; transform: translateY(-2px); transition: opacity .16s cubic-bezier(.16,1,.3,1), transform .16s cubic-bezier(.16,1,.3,1), background .12s ease; pointer-events: none; background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .72)}; border: 1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}; }
  .CodeBlockHost_:hover .CodeBlockCopy_, .CodeBlockCopy_:focus-visible, .CodeBlockCopy_.on { opacity: 1; transform: none; pointer-events: auto; }
  .CodeBlockCopy_:hover { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .9)}; }
  .CodeBlockCopyMobile_ { background: transparent; border: none; }
  .CodeBlockCopyMobile_:hover, .CodeBlockCopyMobile_:active { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}; }
  .CodeBlockCopy_:focus-visible, .CodeBlockCopyMobile_:focus-visible { outline: 2px solid ${BUBBLE_COLOR_TOKENS.userAccent}; outline-offset: 1px; }
  @media (prefers-reduced-motion: reduce) { .CodeBlockCopy_ { transition: none; } }
`,
  Transcript_914_bM = {
    button: {
      position: `absolute`,
      top: 5,
      right: 5,
      width: 24,
      height: 24,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      padding: 0,
      borderRadius: 6,
      cursor: `pointer`,
      lineHeight: 1,
      zIndex: 1
    },
    sr_status: {
      position: `absolute`,
      width: 1,
      height: 1,
      padding: 0,
      margin: -1,
      overflow: `hidden`,
      clip: `rect(0 0 0 0)`,
      whiteSpace: `nowrap`,
      border: 0
    }
  },
  Transcript_914_xM = {
    throwOnError: !0,
    strict: `ignore`,
    trust: () => {
      throw Error(`untrusted command`);
    },
    output: `htmlAndMathml`
  };

// ── FunctionDeclaration · Helper_915_SM
export function Helper_915_SM(e, t, n) {
  try {
    return e.default.renderToString(t, {
      ...Transcript_914_xM,
      displayMode: n
    });
  } catch {
    return null;
  }
}

// ── VariableDeclaration · Transcript_916_CM, Transcript_916_wM, Transcript_916_TM, Transcript_916_EM
export var Transcript_916_CM = `data-sessiondae-katex`,
  Transcript_916_wM = 1e4,
  Transcript_916_TM = new Map(),
  Transcript_916_EM = function (e) {
    let t = null,
      n = null,
      r = !1;
    async function i() {
      try {
        let [n] = await Promise.all([e.LoadModule_(), r ? Promise.resolve() : e.ResolveCssUrl_().then(t => e.AttachCss_(t)).then(() => {
          r = !0;
        })]);
        return t = n, n;
      } catch {
        return null;
      } finally {
        n = null;
      }
    }
    return {
      Get_() {
        return t === null ? (n === null && (n = i()), n) : Promise.resolve(t);
      },
      Peek_() {
        return t;
      }
    };
  }({
    LoadModule_: () => import(`../vendor/katex.ts`).then(e => e.katex),
    ResolveCssUrl_: async () => (await import(`../vendor/katex.ts`).then(e => ({
      default: e.katexCssUrl
    }))).default,
    AttachCss_: function (e) {
      let t = Transcript_916_TM.get(e);
      if (t !== void 0) return t;
      let n = new Promise((t, n) => {
        let r = `link[${Transcript_916_CM}="${e}"]`,
          i = document.querySelector(r);
        if (i !== null && i.sheet !== null) {
          t();
          return;
        }
        i?.remove();
        let a = document.createElement(`link`);
        a.rel = `stylesheet`, a.href = e, a.setAttribute(Transcript_916_CM, e);
        let o = () => (clearTimeout(s), Transcript_916_TM.delete(e), !0),
          s = setTimeout(() => {
            o() && (a.remove(), n(Error(`katex css timeout`)));
          }, Transcript_916_wM);
        a.addEventListener(`load`, () => {
          o() && t();
        }, {
          once: !0
        }), a.addEventListener(`error`, () => {
          o() && (a.remove(), n(Error(`katex css failed`)));
        }, {
          once: !0
        }), document.head.appendChild(a);
      });
      return Transcript_916_TM.set(e, n), n;
    }
  });

// ── VariableDeclaration · Transcript_919_nN, Transcript_919_rN, Transcript_919_iN
export var Transcript_919_nN = {
    display_wrap: {
      display: `block`,
      width: `100%`,
      maxWidth: `100%`,
      minWidth: 0,
      overflowX: `auto`,
      overflowY: `hidden`,
      margin: `${UI_THEME_TOKENS.spacing}px 0`,
      boxSizing: `border-box`
    },
    inline_wrap: {
      display: `inline-block`,
      verticalAlign: `baseline`,
      maxWidth: `100%`,
      minWidth: 0,
      overflowX: `auto`,
      overflowY: `hidden`,
      whiteSpace: `nowrap`,
      boxSizing: `border-box`
    },
    display_fallback: {
      display: `block`,
      width: `100%`,
      maxWidth: `100%`,
      minWidth: 0,
      overflowX: `auto`,
      margin: `${UI_THEME_TOKENS.spacing}px 0`,
      boxSizing: `border-box`
    },
    fallback_code: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .32),
      borderRadius: `4px`,
      padding: `1px 5px`,
      overflowWrap: `anywhere`
    }
  },
  Transcript_919_rN = 4,
  Transcript_919_iN = 34;

// ── FunctionDeclaration · CodeExpandView
export function CodeExpandView({
  block: e,
  mobile: t,
  depth: n = 0
}) {
  if (e.kind === `code_block`) {
    let n = e.text,
      r = /^(?:bash|sh|shell|zsh)$/i.test(e.lang ?? ``) ? `Shell` : e.lang || `代码`;
    return jsxRuntime.jsxs(`div`, {
      className: `CodeBlockHost_`,
      style: MessageClamp_uN.code_block_host,
      children: [jsxRuntime.jsx(`div`, {
        className: `sessionDae-code-title`,
        children: r
      }), jsxRuntime.jsx(`div`, {
        style: t ? {
          ...MessageClamp_uN.code_block,
          paddingRight: Transcript_919_iN
        } : MessageClamp_uN.code_block,
        children: jsxRuntime.jsx(SourceLine, {
          source: n
        })
      }), jsxRuntime.jsx(FileOpenView, {
        className: `sessionDae-code-expand sessionDae-tool`,
        target: {
          code: n,
          label: r
        }
      }), n === `` ? null : jsxRuntime.jsx(CopyCodeView, {
        code: n,
        mobile: t
      })]
    });
  }
  if (e.kind === `heading`) {
    let t = e.depth === 1 ? {
      ...MessageClamp_uN.heading,
      ...MessageClamp_uN.heading_h1
    } : MessageClamp_uN.heading;
    return jsxRuntime.jsx(`div`, {
      style: t,
      children: jsxRuntime.jsx(InlineCodeView, {
        tokens: e.children
      })
    });
  }
  return e.kind === `list` ? jsxRuntime.jsx(WithBlock, {
    block: e,
    mobile: t,
    depth: n
  }) : e.kind === `blockquote` ? jsxRuntime.jsx(`blockquote`, {
    style: t ? {
      ...MessageClamp_uN.blockquote,
      paddingLeft: `${UI_THEME_TOKENS.spacing * .75}px`
    } : MessageClamp_uN.blockquote,
    children: e.children.map((e, r) => jsxRuntime.jsx(CodeExpandView, {
      block: e,
      mobile: t,
      depth: n + 1
    }, r))
  }) : e.kind === `table` ? jsxRuntime.jsx(WithBlock2, {
    block: e
  }) : e.kind === `hr` ? jsxRuntime.jsx(`div`, {
    style: MessageClamp_uN.hr
  }) : jsxRuntime.jsx(`div`, {
    children: jsxRuntime.jsx(InlineCodeView, {
      tokens: e.children
    })
  });
}

// ── FunctionDeclaration · WithBlock
function WithBlock({
  block: e,
  mobile: t,
  depth: n
}) {
  let r = e.items.map((e, r) => jsxRuntime.jsx(`li`, {
      children: e.blocks.map((e, r) => jsxRuntime.jsx(CodeExpandView, {
        block: e,
        mobile: t,
        depth: n + 1
      }, r))
    }, r)),
    i = t ? {
      ...MessageClamp_uN.list,
      paddingLeft: n < Transcript_919_rN ? `0.75em` : `0`
    } : MessageClamp_uN.list;
  return e.ordered ? jsxRuntime.jsx(`ol`, {
    start: e.start,
    style: i,
    children: r
  }) : jsxRuntime.jsx(`ul`, {
    style: i,
    children: r
  });
}

// ── VariableDeclaration · MessageClamp_uN, MessageClamp_dN, MessageClamp_fN, MessageClamp_pN
export var MessageClamp_uN = {
    bold: {
      fontWeight: `bold`
    },
    code: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      overflowWrap: `anywhere`
    },
    heading: {
      color: UI_THEME_TOKENS.foreground,
      fontWeight: `bold`
    },
    heading_h1: {
      fontStyle: `italic`,
      textDecoration: `underline`
    },
    code_block_host: {
      position: `relative`,
      maxWidth: `100%`,
      minWidth: 0,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`
    },
    code_block: {
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .38),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      color: UI_THEME_TOKENS.foreground,
      borderRadius: `${Math.floor(UI_THEME_TOKENS.radius * .625)}px`,
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
      whiteSpace: `pre`,
      wordBreak: `normal`,
      maxWidth: `100%`,
      minWidth: 0,
      boxSizing: `border-box`,
      overflowX: `auto`
    },
    italic: {
      fontStyle: `italic`
    },
    link: {
      color: BUBBLE_COLOR_TOKENS.userAccent,
      textDecoration: `underline`
    },
    list: {
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      paddingLeft: `${UI_THEME_TOKENS.spacing * 2}px`
    },
    blockquote: {
      borderLeft: `3px solid ${BUBBLE_COLOR_TOKENS.userAccent}`,
      paddingLeft: `${UI_THEME_TOKENS.spacing * 1.5}px`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      fontStyle: `italic`
    },
    table_wrap: {
      overflowX: `auto`,
      maxWidth: `100%`
    },
    table: {
      borderCollapse: `collapse`
    },
    table_cell: {
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`
    },
    table_head: {
      fontWeight: `bold`
    },
    hr: {
      borderTop: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08)}`,
      margin: `${UI_THEME_TOKENS.spacing}px 0`
    }
  },
  MessageClamp_dN = {
    row: {
      display: `flex`,
      justifyContent: `flex-start`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      minWidth: 0
    },
    host: {
      display: `flex`,
      flexDirection: `column`,
      alignItems: `flex-start`,
      width: `100%`,
      minWidth: 0
    },
    copy_row: {
      display: `flex`,
      marginTop: 4
    },
    mobile_copy_row: {
      display: `flex`,
      justifyContent: `flex-end`,
      marginTop: 4
    },
    bubble: {
      width: `100%`,
      maxWidth: 760,
      minWidth: 0,
      boxSizing: `border-box`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      padding: 0,
      margin: 0,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    }
  },
  MessageClamp_fN = {
    ...MessageClamp_dN.bubble,
    maxWidth: `100%`,
    minWidth: 0,
    boxSizing: `border-box`,
    overflowWrap: `anywhere`,
    padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing}px`
  },
  MessageClamp_pN = React.memo(function ({
    item: e,
    mobile: t,
    max_width: n
  }) {
    let [r, i] = React.useState(!1),
      a = e.text.length > 1800 || e.text.split(`
`).length > 30,
      o = React.useMemo(() => Helper_901_eM(e), [e.text, e.isStreaming]),
      s = React.useCallback(() => Helper_902_tM(e.text), [e.text]),
      c = t ? MessageClamp_fN : n == null ? MessageClamp_dN.bubble : {
        ...MessageClamp_dN.bubble,
        maxWidth: n
      };
    if (o === null) return jsxRuntime.jsx(`div`, {
      style: MessageClamp_dN.row,
      children: jsxRuntime.jsxs(`div`, {
        style: c,
        children: [jsxRuntime.jsx(`span`, {
          children: e.text
        }), e.truncated ? jsxRuntime.jsx(`div`, {
          style: MessageClamp_dN.placeholder,
          children: Util_811_nO
        }) : null]
      })
    });
    let l = e.text !== ``;
    return jsxRuntime.jsx(`div`, {
      style: MessageClamp_dN.row,
      children: jsxRuntime.jsxs(`div`, {
        className: `MsgCopyHost_`,
        style: MessageClamp_dN.host,
        children: [jsxRuntime.jsxs(`div`, {
          className: a && r ? `sessionDae-message-clamp` : void 0,
          style: c,
          children: [jsxRuntime.jsx(WithBlocksView, {
            blocks: o,
            mobile: t
          }), e.truncated ? jsxRuntime.jsx(`div`, {
            style: MessageClamp_dN.placeholder,
            children: Util_811_nO
          }) : null]
        }), a && jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `sessionDae-fold-text`,
          onClick: () => i(!r),
          children: r ? `展开全文` : `收起长回答`
        }), e.replyStats && jsxRuntime.jsx(`small`, {
          className: `sessionDae-reply-stats`,
          title: `回答片段耗时及模型上报的用量`,
          children: e.replyStats
        }), jsxRuntime.jsx(OutputList, {
          replyKey: e.key
        }), l && t ? jsxRuntime.jsx(`div`, {
          style: MessageClamp_dN.mobile_copy_row,
          children: jsxRuntime.jsx(CopySelect, {
            markdown: e.text,
            plain_text: s,
            mobile: !0
          })
        }) : null, l && !t ? jsxRuntime.jsx(`div`, {
          style: MessageClamp_dN.copy_row,
          children: jsxRuntime.jsx(CopySelect, {
            markdown: e.text,
            plain_text: s
          })
        }) : null]
      })
    });
  }, function (e, t) {
    return e.item.replyStats === t.item.replyStats && e.item.text === t.item.text && e.item.truncated === t.item.truncated && e.item.time === t.item.time && e.item.isStreaming === t.item.isStreaming && e.mobile === t.mobile && e.max_width === t.max_width;
  });

// ── VariableDeclaration · Transcript_927_hN, Transcript_927_gN, Transcript_927_N, Transcript_927_vN, Transcript_927_yN, Transcript_927_bN
export var Transcript_927_hN = {
    row: {
      display: `flex`,
      alignItems: `center`,
      gap: `${UI_THEME_TOKENS.spacing / 2}px`,
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .22),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: UI_THEME_TOKENS.radius - 6,
      cursor: `pointer`,
      userSelect: `none`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 1,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    prompt: {
      flexShrink: 0,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono
    },
    name: {
      flexShrink: 0,
      fontWeight: 600,
      color: UI_THEME_TOKENS.foreground
    },
    args: {
      flexShrink: 1,
      minWidth: 0,
      maxWidth: `30%`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono
    },
    summary: {
      flex: 1,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      color: BUBBLE_COLOR_TOKENS.compactDim
    },
    spacer: {
      flex: 1
    },
    meta: {
      flexShrink: 0,
      fontSize: UI_THEME_TOKENS.fontSize - 4,
      color: BUBBLE_COLOR_TOKENS.system
    },
    chevron: {
      flexShrink: 0,
      color: BUBBLE_COLOR_TOKENS.timestamp
    }
  },
  Transcript_927_gN = React.memo(function ({
    item: e,
    on_open: t
  }) {
    let n = e.local_command;
    if (n === void 0) return null;
    let r = Helper_926_mN(e),
      i = n.view === void 0 ? `${Helper_794_aD(n.body)} lines` : n.phase === `jsx` ? `snapshot` : ``,
      a = () => t?.(e.key);
    return jsxRuntime.jsxs(`div`, {
      role: `button`,
      tabIndex: 0,
      "aria-label": `Open /${n.name} output`,
      onClick: a,
      onKeyDown: e => {
        (e.key === `Enter` || e.key === ` `) && (e.preventDefault(), a());
      },
      style: Transcript_927_hN.row,
      children: [jsxRuntime.jsx(`span`, {
        style: Transcript_927_hN.prompt,
        children: `❯`
      }), jsxRuntime.jsxs(`span`, {
        style: Transcript_927_hN.name,
        children: [`/`, n.name]
      }), n.args === `` ? null : jsxRuntime.jsx(`span`, {
        style: Transcript_927_hN.args,
        title: n.args,
        children: n.args
      }), r === `` ? jsxRuntime.jsx(`span`, {
        style: Transcript_927_hN.spacer
      }) : jsxRuntime.jsx(`span`, {
        style: Transcript_927_hN.summary,
        title: r,
        children: r
      }), i === `` ? null : jsxRuntime.jsx(`span`, {
        style: Transcript_927_hN.meta,
        children: i
      }), jsxRuntime.jsx(`span`, {
        style: Transcript_927_hN.chevron,
        children: `›`
      })]
    });
  }, function (e, t) {
    return e.item.local_command?.name === t.item.local_command?.name && e.item.local_command?.phase === t.item.local_command?.phase && e.item.local_command?.args === t.item.local_command?.args && e.item.local_command?.body === t.item.local_command?.body && e.item.local_command?.view === t.item.local_command?.view && e.item.truncated === t.item.truncated && e.on_open === t.on_open;
  }),
  Transcript_927_N = {
    row: {
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      color: BUBBLE_COLOR_TOKENS.system,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`
    },
    text: {
      color: BUBBLE_COLOR_TOKENS.system,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    }
  },
  Transcript_927_vN = React.memo(function ({
    item: e,
    on_open_command: t
  }) {
    return e.local_command ? jsxRuntime.jsx(Transcript_927_gN, {
      item: e,
      on_open: t
    }) : jsxRuntime.jsxs(`div`, {
      style: Transcript_927_N.row,
      children: [jsxRuntime.jsx(`div`, {
        style: Transcript_927_N.text,
        children: e.text
      }), e.truncated && e.text !== `[truncated: event exceeded MAX_EVENT_BYTES]` ? jsxRuntime.jsx(`div`, {
        style: Transcript_927_N.placeholder,
        children: Util_811_nO
      }) : null]
    });
  }, function (e, t) {
    return e.item.text === t.item.text && e.item.truncated === t.item.truncated && e.item.time === t.item.time && e.item.local_command?.name === t.item.local_command?.name && e.item.local_command?.phase === t.item.local_command?.phase && e.item.local_command?.args === t.item.local_command?.args && e.item.local_command?.body === t.item.local_command?.body && e.item.local_command?.view === t.item.local_command?.view && e.on_open_command === t.on_open_command;
  }),
  Transcript_927_yN = {
    card: {
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    message: {
      color: BUBBLE_COLOR_TOKENS.error
    },
    code: {
      color: BUBBLE_COLOR_TOKENS.error
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    }
  },
  Transcript_927_bN = React.memo(function ({
    item: e
  }) {
    return jsxRuntime.jsxs(`div`, {
      style: Transcript_927_yN.card,
      children: [jsxRuntime.jsx(`span`, {
        style: Transcript_927_yN.message,
        children: e.message
      }), e.code === void 0 ? null : jsxRuntime.jsxs(`span`, {
        style: Transcript_927_yN.code,
        children: [` (`, e.code, `)`]
      }), e.truncated ? jsxRuntime.jsx(`div`, {
        style: Transcript_927_yN.placeholder,
        children: Util_811_nO
      }) : null]
    });
  }, function (e, t) {
    return e.item.message === t.item.message && e.item.code === t.item.code && e.item.truncated === t.item.truncated && e.item.time === t.item.time;
  });

// ── VariableDeclaration · Transcript_931_wN, Transcript_931_TN, Transcript_931_EN, Transcript_931_eP, Transcript_931_tP, Transcript_931_nP, Transcript_931_rP, Transcript_931_iP
export var Transcript_931_wN = `@keyframes bubble_tool_pulse_ { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }`,
  Transcript_931_TN = {
    row: {
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      color: BUBBLE_COLOR_TOKENS.system,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`
    },
    text: {
      color: BUBBLE_COLOR_TOKENS.compactDim,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    }
  },
  Transcript_931_EN = React.memo(function ({
    item: e,
    now: t
  }) {
    let n = Helper_930_CN(e, t);
    return e.state === `live` ? jsxRuntime.jsxs(`div`, {
      style: Transcript_931_TN.row,
      children: [jsxRuntime.jsx(`style`, {
        children: Transcript_931_wN
      }), jsxRuntime.jsx(`span`, {
        style: {
          ...Transcript_931_TN.text,
          color: BUBBLE_COLOR_TOKENS.runningAccent,
          animation: `bubble_tool_pulse_ 1.2s ease-in-out infinite`
        },
        children: n
      })]
    }) : jsxRuntime.jsx(`div`, {
      style: Transcript_931_TN.row,
      children: jsxRuntime.jsx(`span`, {
        style: Transcript_931_TN.text,
        children: n
      })
    });
  }, function (e, t) {
    return e.item.key === t.item.key && e.item.state === t.item.state && e.item.ok === t.item.ok && e.item.preTokens === t.item.preTokens && e.item.postTokens === t.item.postTokens && e.item.start_ms === t.item.start_ms && e.item.trigger === t.item.trigger && e.now === t.now;
  }),
  Transcript_931_eP = {
    row: {
      display: `flex`,
      flexDirection: `row`,
      alignItems: `flex-start`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      minWidth: 0
    },
    badge: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      marginRight: 8,
      whiteSpace: `nowrap`
    },
    bubble: {
      maxWidth: `75%`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userGradientFrom, .4),
      border: `1px dashed ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .8)}`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      borderRadius: `${UI_THEME_TOKENS.radius}px`,
      borderTopLeftRadius: `${UI_THEME_TOKENS.radius / 3}px`,
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 1.5}px`,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    }
  },
  Transcript_931_tP = React.memo(function ({
    item: e,
    mobile: t
  }) {
    return jsxRuntime.jsxs(`div`, {
      style: Transcript_931_eP.row,
      children: [jsxRuntime.jsx(`span`, {
        style: Transcript_931_eP.badge,
        children: e.terminal === !0 ? `Unsubmitted` : `Queued`
      }), jsxRuntime.jsx(`span`, {
        style: t ? {
          ...Transcript_931_eP.bubble,
          maxWidth: `100%`,
          minWidth: 0,
          boxSizing: `border-box`,
          overflowWrap: `anywhere`
        } : Transcript_931_eP.bubble,
        children: e.text
      })]
    });
  }, function (e, t) {
    return e.item.text === t.item.text && e.item.mode === t.item.mode && e.item.terminal === t.item.terminal && e.mobile === t.mobile;
  }),
  Transcript_931_nP = `(无参数)`,
  Transcript_931_rP = [`command`, `file_path`, `pattern`, `path`, `url`, `description`],
  Transcript_931_iP = 40;

// ── FunctionDeclaration · Helper_932_aP
export function Helper_932_aP(e) {
  if (typeof e != `object` || !e) return ``;
  let t = e;
  for (let e of Transcript_931_rP) {
    let n = t[e];
    if (typeof n == `string` && n.trim() !== ``) {
      let e = n.split(`
`)[0].trim();
      return e.length > Transcript_931_iP ? e.slice(0, 39) + `…` : e;
    }
  }
  return ``;
}

// ── FunctionDeclaration · Helper_933_oP
function Helper_933_oP(e, t) {
  let n = [];
  return e == null || e === `` || typeof e == `object` && Object.keys(e).length === 0 ? n.push(Transcript_931_nP) : e != null && n.push(JSON.stringify(e, null, 2)), t !== void 0 && n.push(typeof t == `string` ? t : JSON.stringify(t, null, 2)), n.join(`
`);
}

// ── FunctionDeclaration · WithLineView
export function WithLineView({
  line: e
}) {
  return e.type === `add` ? jsxRuntime.jsxs(`div`, {
    style: {
      ...Transcript_957_lF.line,
      color: BUBBLE_COLOR_TOKENS.diffAdd
    },
    children: [jsxRuntime.jsx(`span`, {
      style: Transcript_957_lF.gutter,
      children: e.newLineNumber ?? ``
    }), `+ `, e.content]
  }) : e.type === `remove` ? jsxRuntime.jsxs(`div`, {
    style: {
      ...Transcript_957_lF.line,
      color: BUBBLE_COLOR_TOKENS.diffRemove
    },
    children: [jsxRuntime.jsx(`span`, {
      style: Transcript_957_lF.gutter,
      children: e.oldLineNumber ?? ``
    }), `- `, e.content]
  }) : jsxRuntime.jsxs(`div`, {
    style: {
      ...Transcript_957_lF.line,
      color: BUBBLE_COLOR_TOKENS.diffContext
    },
    children: [jsxRuntime.jsx(`span`, {
      style: Transcript_957_lF.gutter,
      children: e.oldLineNumber ?? ``
    }), `  `, e.content]
  });
}

// ── VariableDeclaration · Transcript_957_lF
export var Transcript_957_lF = {
  card: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
    borderRadius: `${Math.floor(UI_THEME_TOKENS.radius * .625)}px`,
    overflow: `hidden`,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 1,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    marginTop: `${UI_THEME_TOKENS.spacing / 2}px`
  },
  header: {
    display: `flex`,
    justifyContent: `space-between`,
    alignItems: `baseline`,
    gap: `${UI_THEME_TOKENS.spacing}px`,
    padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .03),
    borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`
  },
  file: {
    color: UI_THEME_TOKENS.foreground,
    wordBreak: `break-all`,
    minWidth: 0
  },
  stats: {
    color: BUBBLE_COLOR_TOKENS.timestamp,
    flexShrink: 0
  },
  hunk_header: {
    color: BUBBLE_COLOR_TOKENS.timestamp,
    padding: `0 ${UI_THEME_TOKENS.spacing}px`
  },
  line: {
    display: `flex`,
    whiteSpace: `pre-wrap`,
    wordBreak: `break-all`,
    padding: `0 ${UI_THEME_TOKENS.spacing}px`
  },
  gutter: {
    width: `4ch`,
    flexShrink: 0,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    textAlign: `right`,
    marginRight: `1ch`
  }
};

// ── VariableDeclaration · Transcript_964_gF
var Transcript_964_gF = {
  plain: UI_THEME_TOKENS.foreground,
  key: BUBBLE_COLOR_TOKENS.userAccent,
  string: BUBBLE_COLOR_TOKENS.diffAdd,
  number: BUBBLE_COLOR_TOKENS.runningAccent,
  keyword: BUBBLE_COLOR_TOKENS.thinkingAccent,
  comment: BUBBLE_COLOR_TOKENS.diffContext
};

// ── FunctionDeclaration · WithItem
export function WithItem({
  item: e,
  highlight: t
}) {
  let n = Helper_962_mF(e),
    r = e.result === void 0 ? `` : typeof e.result == `string` ? e.result : JSON.stringify(e.result, null, 2);
  if (n.length > 0) return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [n.map((e, t) => jsxRuntime.jsx(WithFilePathView, {
      filePath: e.filePath,
      oldText: e.oldText,
      newText: e.newText
    }, t)), r === `` ? null : jsxRuntime.jsx(`div`, {
      style: Icons_966_vF.result,
      children: r
    })]
  });
  let i = Helper_933_oP(e.toolArgs, e.result);
  if (i === ``) return null;
  if (t === !0) {
    let t = Helper_949_tF(i, function (e) {
      let t = e.toLowerCase();
      return t === `bash` || t === `shell` ? `shell` : t.includes(`sql`) ? `sql` : `json`;
    }(e.toolName));
    return jsxRuntime.jsx(`div`, {
      style: Icons_966_vF.body,
      children: t.map((e, t) => jsxRuntime.jsx(`span`, {
        style: {
          color: Transcript_964_gF[e.kind]
        },
        children: e.text
      }, t))
    });
  }
  return jsxRuntime.jsx(`div`, {
    style: Icons_966_vF.body,
    children: i
  });
}

// ── FunctionDeclaration · Helper_974_rI
export function Helper_974_rI(e) {
  let t = Helper_933_oP(e.toolArgs, e.result);
  if (t !== ``) try {
    navigator.clipboard?.writeText(t).catch(() => {});
  } catch {}
}
