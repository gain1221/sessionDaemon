// sessionDae/client/src/modules/icons/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：icons — 图标与图形：SVG 图标注册表、图标组件（Icon）与欢迎插图。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Composer_996_rL, Helper_988_xI, Interrupt_SR, WithSegmentView } from "../composer/part-3.ts";
import { Composer_1076_iV } from "../composer/part-4.ts";
import { Helper_1019_sR } from "../i18n/part-1.ts";
import { Icon, Icon_741Icon, Icons_739_Sw, WithNameView } from "./part-1.ts";
import { Helper_82_un } from "../nodes/part-1.ts";
import { SessionRefreshView } from "../nodes/part-2.ts";
import { Helper_723_Z, Helper_855_nA, Helper_883_lj, Helper_900_Ej, ModelImage_rj, Util_706_lC, Util_811_nO } from "../shared/part-3.ts";
import { File, Helper_1000_lL, Helper_1001_uL, Helper_1056_Tz, Helper_950_nF, Helper_958_uF, Helper_967_CF, Helper_968_wF, Helper_969_TF, Helper_989_SI, Helper_990_CI, Util_961_pF } from "../shared/part-4.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { CodeExpandView, Helper_915_SM, Helper_932_aP, MessageClamp_aA, MessageClamp_cA, MessageClamp_sA, MessageClamp_uN, Transcript_880_oj, Transcript_882_cj, Transcript_916_EM, Transcript_919_nN, Transcript_957_lF, WithItem, WithLineView } from "../transcript/part-2.ts";
import { Component_1004, Component_1006, CopyTask_cI, CopyTask_oI, Helper_1053_Sz, Transcript_1010_CL, Transcript_1010_SL, Transcript_1010_bL, Transcript_1010_xL, Transcript_1010_yL, Transcript_1027_gR, Transcript_1033_wR, Transcript_1035_ER, Transcript_1035_ez, Transcript_1055_wz, Transcript_1060_nB, Transcript_1062_iB, Transcript_1072_hB, Transcript_977_uI, TurnIdentityView, WithSection } from "../transcript/part-3.ts";
import { FileOpenView, FilePreview3, Helper_66_t, Helper_67_vt } from "../workspace/part-1.ts";

// ── FunctionDeclaration · SelectionAskView
export function SelectionAskView({
  ask: e,
  label: t = `引用到 btw`
}) {
  let n = React.useRef(null),
    [r, i] = React.useState();
  return React.useEffect(() => {
    let e = () => i(void 0),
      t = () => {
        let t = window.getSelection(),
          r = n.current?.parentElement;
        if (!t?.rangeCount || !r || !r.contains(t.getRangeAt(0).commonAncestorContainer)) return e();
        let a = t.toString().trim();
        if (!a) return e();
        let o = t.getRangeAt(0).getBoundingClientRect();
        i({
          text: a,
          x: Math.max(8, Math.min(innerWidth - 110, o.left)),
          y: o.top > 50 ? o.top - 42 : o.bottom + 4
        });
      },
      r = t => {
        t.key === `Escape` && e();
      };
    return document.addEventListener(`selectionchange`, t), document.addEventListener(`scroll`, e, !0), document.addEventListener(`keydown`, r), () => {
      document.removeEventListener(`selectionchange`, t), document.removeEventListener(`scroll`, e, !0), document.removeEventListener(`keydown`, r);
    };
  }, []), jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`span`, {
      hidden: !0,
      ref: n
    }), r && Util_706_lC.createPortal(jsxRuntime.jsxs(`button`, {
      type: `button`,
      className: `sessionDae-selection-ask`,
      style: {
        left: r.x,
        top: r.y
      },
      onMouseDown: e => e.preventDefault(),
      onClick: () => {
        e(r.text), i(void 0), window.getSelection()?.removeAllRanges();
      },
      children: [jsxRuntime.jsx(WithNameView, {
        name: `side`,
        size: 15
      }), t]
    }), document.body)]
  });
}

// ── FunctionDeclaration · Icon_854Icon
export function Icon_854Icon(e, t, n, r, i, a) {
  let [o, s] = React.useState(),
    c = React.useRef(void 0),
    l = React.useRef(a);
  return l.current = a, React.useEffect(() => {
    if (!o) return;
    let r = () => {
      c.current = void 0, s(void 0);
    };
    if (o !== e) {
      r();
      return;
    }
    if (!n) {
      r(), l.current();
      return;
    }
    if (!t) {
      let t = c.current === e;
      r(), t && i();
      return;
    }
    let a = setTimeout(() => {
      r(), l.current();
    }, 15e3);
    return () => clearTimeout(a);
  }, [o, e, n, t]), () => {
    c.current || (n ? (c.current = e, s(e), r()) : a());
  };
}

// ── FunctionDeclaration · SentFileView
function SentFileView({
  entry: e,
  session_id: t
}) {
  var n;
  let r = e.is_image && e.has_thumb && t !== void 0 ? jsxRuntime.jsx(`img`, {
    src: Helper_82_un(`/api/attachments/file?session_id=${encodeURIComponent(t)}&id=${encodeURIComponent(e.id)}&thumb=1`),
    alt: e.display_name,
    style: MessageClamp_aA.chip_image
  }) : jsxRuntime.jsxs(`span`, {
    style: MessageClamp_aA.chip,
    children: [jsxRuntime.jsx(`span`, {
      style: MessageClamp_aA.chip_name,
      children: e.display_name
    }), jsxRuntime.jsx(`span`, {
      style: MessageClamp_aA.chip_size,
      children: (n = e.size) < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`
    })]
  });
  return t ? jsxRuntime.jsx(FileOpenView, {
    className: `sessionDae-sent-file`,
    target: {
      entry: e,
      session: t
    },
    children: r
  }) : r;
}

// ── FunctionDeclaration · Component_857
export function Component_857(e, t, n) {
  if (t === void 0 || t.length === 0) return e;
  let r = /#([^\s#]+)/g,
    i = [],
    a = 0,
    o = !1;
  for (let s = r.exec(e); s !== null; s = r.exec(e)) {
    let r = Helper_855_nA(t, s[1]);
    r !== void 0 && (o = !0, s.index > a && i.push(e.slice(a, s.index)), i.push(jsxRuntime.jsx(SentFileView, {
      entry: r,
      session_id: n
    }, i.length)), a = s.index + s[0].length);
  }
  return o ? (a < e.length && i.push(e.slice(a)), i) : e;
}

// ── FunctionDeclaration · SidebarView
export function SidebarView({
  expanded: e,
  onToggle: t
}) {
  let n = e ? `还原侧栏` : `展开 btw`;
  return jsxRuntime.jsx(`button`, {
    type: `button`,
    className: `side-btn side-expand`,
    title: n,
    "aria-label": n,
    onClick: t,
    children: jsxRuntime.jsx(`svg`, {
      width: `16`,
      height: `16`,
      viewBox: `0 0 16 16`,
      fill: `none`,
      stroke: `currentColor`,
      strokeWidth: `1.5`,
      strokeLinecap: `round`,
      strokeLinejoin: `round`,
      children: jsxRuntime.jsx(`path`, {
        d: e ? `M14 6H10V2M2 10H6v4` : `M10 2h4v4M6 14H2v-4`
      })
    })
  });
}

// ── FunctionDeclaration · WithSizeView
export function WithSizeView({
  size: e = 16
}) {
  return jsxRuntime.jsxs(`svg`, {
    width: e,
    height: e,
    viewBox: `0 0 24 24`,
    fill: `none`,
    stroke: `currentColor`,
    strokeWidth: `1.7`,
    strokeLinecap: `round`,
    strokeLinejoin: `round`,
    "aria-hidden": `true`,
    children: [jsxRuntime.jsx(`path`, {
      d: `M20 16.5A9 9 0 1 0 16.5 20l5 1.5Z`
    }), jsxRuntime.jsx(`path`, {
      d: `M8 11.6h7.2M11.6 8v7.2`
    })]
  });
}

// ── FunctionDeclaration · SessionRenameView
export function SessionRenameView({
  pending: e,
  onSync: t,
  onPromote: n
}) {
  let r = React.useContext(MessageClamp_cA),
    i = React.useContext(MessageClamp_sA),
    [a, o] = React.useState(!1),
    s = React.useRef(null),
    c = React.useRef(null);
  return React.useEffect(() => {
    if (!a) return;
    let e = e => {
      s.current?.contains(e.target) || o(!1);
    };
    return document.addEventListener(`pointerdown`, e), () => document.removeEventListener(`pointerdown`, e);
  }, [a]), r ? Util_706_lC.createPortal(jsxRuntime.jsxs(`div`, {
    className: `side-more`,
    ref: s,
    onKeyDown: e => {
      e.key === `Escape` && (e.stopPropagation(), o(!1), c.current?.focus());
    },
    onBlur: e => {
      s.current?.contains(e.relatedTarget) || o(!1);
    },
    children: [e && jsxRuntime.jsx(`button`, {
      type: `button`,
      className: `side-sync-tag`,
      title: `下次提问附带主会话最新内容，点击取消`,
      onClick: t,
      children: `已附上下文 ×`
    }), jsxRuntime.jsx(`button`, {
      ref: c,
      className: `side-btn`,
      type: `button`,
      title: `更多操作`,
      "aria-label": `更多btw操作`,
      "aria-expanded": a,
      onClick: () => o(e => !e),
      children: jsxRuntime.jsx(`svg`, {
        width: `18`,
        height: `16`,
        viewBox: `0 0 18 16`,
        fill: `currentColor`,
        "aria-hidden": `true`,
        children: [3, 9, 15].map(e => jsxRuntime.jsx(`circle`, {
          cx: e,
          cy: `8`,
          r: `1.25`
        }, e))
      })
    }), a && jsxRuntime.jsxs(`div`, {
      className: `side-menu`,
      onClick: () => o(!1),
      children: [jsxRuntime.jsx(`button`, {
        type: `button`,
        disabled: !t,
        onClick: t,
        children: e ? `取消同步` : `同步主会话`
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        disabled: !i,
        onClick: i?.rename,
        children: `重命名 btw`
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        disabled: !n,
        onClick: n,
        children: `转为新聊天`
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        disabled: !i,
        className: `side-delete`,
        onClick: i?.remove,
        children: `删除 btw…`
      })]
    })]
  }), r) : null;
}

// ── VariableDeclaration · Icons_864_mA, Icons_864_hA
export var Icons_864_mA = React.createContext(``),
  Icons_864_hA = React.createContext(void 0);

// ── FunctionDeclaration · WithText2
function WithText2({
  text: e
}) {
  let t = Helper_67_vt(e, React.useContext(Icons_864_hA));
  return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: t.map((e, t) => t % 2 ? jsxRuntime.jsx(FilePreview3, {
      path: e,
      children: e
    }, t) : e)
  });
}

// ── FunctionDeclaration · WithText3
export function WithText3({
  text: e,
  mobile: t
}) {
  return jsxRuntime.jsxs(`div`, {
    role: `status`,
    "data-attachment-reject": `1`,
    style: t ? {
      ...Transcript_880_oj.notice,
      ...Transcript_880_oj.notice_mobile
    } : Transcript_880_oj.notice,
    children: [jsxRuntime.jsx(`span`, {
      "aria-hidden": `true`,
      style: Transcript_880_oj.glyph,
      children: `⚠`
    }), jsxRuntime.jsx(`span`, {
      style: Transcript_880_oj.text,
      children: e
    })]
  });
}

// ── FunctionDeclaration · WithView
export function WithView({
  view: e,
  mobile: t
}) {
  return e.visible ? jsxRuntime.jsxs(`div`, {
    "data-session-model-line": `1`,
    style: t ? {
      ...Transcript_882_cj.line,
      ...Transcript_882_cj.line_mobile
    } : Transcript_882_cj.line,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_882_cj.row,
      children: [jsxRuntime.jsx(`span`, {
        style: Transcript_882_cj.model_id,
        children: e.model_id
      }), e.context_label == null ? null : jsxRuntime.jsx(`span`, {
        style: Transcript_882_cj.context_chip,
        children: e.context_label
      }), e.show_text_only_badge ? jsxRuntime.jsx(`span`, {
        style: Transcript_882_cj.text_only_chip,
        children: ModelImage_rj
      }) : null]
    }), e.hint == null ? null : jsxRuntime.jsx(`div`, {
      style: Transcript_882_cj.hint,
      children: e.hint
    })]
  }) : null;
}

// ── FunctionDeclaration · WithText4
function WithText4({
  text: e,
  display: t
}) {
  return t ? jsxRuntime.jsx(`span`, {
    style: Transcript_919_nN.display_fallback,
    children: jsxRuntime.jsx(`code`, {
      style: Transcript_919_nN.fallback_code,
      children: e
    })
  }) : jsxRuntime.jsx(`code`, {
    style: Transcript_919_nN.fallback_code,
    children: e
  });
}

// ── FunctionDeclaration · WithText5
function WithText5({
  text: e,
  display: t
}) {
  let [n, r] = React.useState(() => {
    let n = Transcript_916_EM.Peek_();
    return n === null ? null : Helper_915_SM(n, e, t);
  });
  return React.useEffect(() => {
    let n = !1,
      i = Transcript_916_EM.Peek_();
    if (i !== null) r(Helper_915_SM(i, e, t));else return Transcript_916_EM.Get_().then(i => {
      n || i === null || r(Helper_915_SM(i, e, t));
    }), () => {
      n = !0;
    };
  }, [e, t]), n === null ? jsxRuntime.jsx(WithText4, {
    text: e,
    display: t
  }) : t ? jsxRuntime.jsx(`span`, {
    style: Transcript_919_nN.display_wrap,
    dangerouslySetInnerHTML: {
      __html: n
    }
  }) : jsxRuntime.jsx(`span`, {
    style: Transcript_919_nN.inline_wrap,
    dangerouslySetInnerHTML: {
      __html: n
    }
  });
}

// ── FunctionDeclaration · InlineCodeView
export function InlineCodeView({
  tokens: e,
  nested: t = !1
}) {
  return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: e.map((e, n) => e.kind === `text` ? jsxRuntime.jsx(`span`, {
      children: t ? e.text : jsxRuntime.jsx(WithText2, {
        text: e.text
      })
    }, n) : e.kind === `code` ? jsxRuntime.jsx(`span`, {
      className: `sessionDae-inline-code`,
      style: MessageClamp_uN.code,
      children: t ? e.text : jsxRuntime.jsx(FilePreview3, {
        path: e.text,
        source: `mention`,
        children: e.text
      })
    }, n) : e.kind === `italic` ? jsxRuntime.jsx(`span`, {
      style: MessageClamp_uN.italic,
      children: jsxRuntime.jsx(InlineCodeView, {
        nested: t,
        tokens: e.children
      })
    }, n) : e.kind === `math` ? jsxRuntime.jsx(WithText5, {
      text: e.text,
      display: e.display
    }, n) : e.kind === `link` ? e.fileRef && !t ? jsxRuntime.jsx(FilePreview3, {
      path: e.fileRef,
      children: jsxRuntime.jsx(InlineCodeView, {
        nested: !0,
        tokens: e.children
      })
    }, n) : e.href === null ? jsxRuntime.jsx(InlineCodeView, {
      tokens: e.children
    }, n) : jsxRuntime.jsx(`a`, {
      href: e.href,
      target: `_blank`,
      rel: `noopener noreferrer`,
      style: MessageClamp_uN.link,
      children: jsxRuntime.jsx(InlineCodeView, {
        nested: !0,
        tokens: e.children
      })
    }, n) : e.kind === `br` ? jsxRuntime.jsx(`br`, {}, n) : jsxRuntime.jsx(`span`, {
      style: MessageClamp_uN.bold,
      children: jsxRuntime.jsx(InlineCodeView, {
        nested: t,
        tokens: e.children
      })
    }, n))
  });
}

// ── FunctionDeclaration · WithBlock2
export function WithBlock2({
  block: e
}) {
  return jsxRuntime.jsx(`div`, {
    style: MessageClamp_uN.table_wrap,
    children: jsxRuntime.jsxs(`table`, {
      style: MessageClamp_uN.table,
      children: [jsxRuntime.jsx(`thead`, {
        children: jsxRuntime.jsx(`tr`, {
          children: e.header.map((t, n) => jsxRuntime.jsx(`th`, {
            style: {
              ...MessageClamp_uN.table_cell,
              ...MessageClamp_uN.table_head,
              textAlign: e.align[n] ?? `left`
            },
            children: jsxRuntime.jsx(InlineCodeView, {
              tokens: t
            })
          }, n))
        })
      }), jsxRuntime.jsx(`tbody`, {
        children: e.rows.map((t, n) => jsxRuntime.jsx(`tr`, {
          children: t.map((t, n) => jsxRuntime.jsx(`td`, {
            style: {
              ...MessageClamp_uN.table_cell,
              textAlign: e.align[n] ?? `left`
            },
            children: jsxRuntime.jsx(InlineCodeView, {
              tokens: t
            })
          }, n))
        }, n))
      })]
    })
  });
}

// ── FunctionDeclaration · WithBlocksView
export function WithBlocksView({
  blocks: e,
  mobile: t
}) {
  return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: e.map((e, n) => jsxRuntime.jsx(CodeExpandView, {
      block: e,
      mobile: t
    }, n))
  });
}

// ── FunctionDeclaration · WithFilePathView
export function WithFilePathView({
  filePath: e,
  oldText: t,
  newText: n
}) {
  let r = Helper_950_nF(t, n);
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_957_lF.card,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_957_lF.header,
      children: [jsxRuntime.jsx(`span`, {
        style: Transcript_957_lF.file,
        children: e ?? `(untitled)`
      }), jsxRuntime.jsxs(`span`, {
        style: Transcript_957_lF.stats,
        children: [`+`, r.stats.additions, ` -`, r.stats.deletions]
      })]
    }), r.hunks.map((e, t) => jsxRuntime.jsxs(`div`, {
      children: [jsxRuntime.jsxs(`div`, {
        style: Transcript_957_lF.hunk_header,
        children: [`@@ -`, e.oldStart, `,`, e.oldLines, ` +`, e.newStart, `,`, e.newLines, ` @@`]
      }), e.lines.map((e, t) => jsxRuntime.jsx(WithLineView, {
        line: e
      }, t))]
    }, t))]
  });
}

// ── VariableDeclaration · Icons_959_dF
var Icons_959_dF = React.createContext(null);

// ── FunctionDeclaration · Icon_960Icon
export function Icon_960Icon() {
  return React.useContext(Icons_959_dF);
}

// ── FunctionDeclaration · WithStateView
export function WithStateView({
  state: e
}) {
  return e === `running` ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`style`, {
      children: Util_961_pF
    }), jsxRuntime.jsx(`span`, {
      style: {
        ...Icons_966_vF.chip,
        color: BUBBLE_COLOR_TOKENS.runningAccent,
        animation: `bubble_tool_pulse_ 1.2s ease-in-out infinite`
      },
      children: `running`
    })]
  }) : e === `error` ? jsxRuntime.jsx(`span`, {
    style: {
      ...Icons_966_vF.chip,
      color: BUBBLE_COLOR_TOKENS.error
    },
    children: `error`
  }) : jsxRuntime.jsx(`span`, {
    style: {
      ...Icons_966_vF.chip,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    children: `done`
  });
}

// ── VariableDeclaration · Icons_966_vF, Icons_966_yF, Icons_966_bF, Icons_966_xF, Icons_966_SF
export var Icons_966_vF = {
    card: {
      maxWidth: `100%`,
      minWidth: 0,
      boxSizing: `border-box`,
      background: BUBBLE_COLOR_TOKENS.toolCardBg,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`,
      borderRadius: 10,
      boxShadow: `0 1px 2px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .18)}`,
      padding: `8px 12px`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      color: UI_THEME_TOKENS.foreground
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      cursor: `pointer`,
      minWidth: 0
    },
    chevron: {
      flexShrink: 0,
      display: `inline-flex`,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    name: {
      fontWeight: 600,
      fontSize: 12,
      flexShrink: 0
    },
    args: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 11.2,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      flex: 1,
      minWidth: 0
    },
    chip: {
      flexShrink: 0,
      fontSize: 10.5,
      fontWeight: 600,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      borderRadius: `999px`,
      padding: `1px 7px`,
      lineHeight: 1.55
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0 0`
    },
    body: {
      marginTop: `${UI_THEME_TOKENS.spacing / 2}px`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 11.8,
      lineHeight: 1.62,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      color: UI_THEME_TOKENS.foreground
    },
    result: {
      marginTop: `${UI_THEME_TOKENS.spacing / 2}px`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 1,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      color: BUBBLE_COLOR_TOKENS.timestamp
    }
  },
  Icons_966_yF = React.memo(function ({
    item: e
  }) {
    let t = Icon_960Icon(),
      [n, r] = React.useState(e.defaultExpanded),
      i = t?.Get(e.key),
      a = i === void 0 ? n : i,
      o = n => {
        r(n), t?.Set(e.key, n);
      },
      s = Helper_932_aP(e.toolArgs);
    return jsxRuntime.jsxs(`div`, {
      style: Icons_966_vF.card,
      children: [jsxRuntime.jsxs(`div`, {
        style: Icons_966_vF.header,
        role: `button`,
        tabIndex: 0,
        onClick: () => o(!a),
        onKeyDown: e => {
          (e.key === `Enter` || e.key === ` `) && (e.preventDefault(), o(!a));
        },
        children: [jsxRuntime.jsx(`span`, {
          style: Icons_966_vF.chevron,
          children: jsxRuntime.jsx(Icon, {
            name: a ? `chevron-down` : `chevron-right`,
            size: 11
          })
        }), jsxRuntime.jsx(`span`, {
          style: Icons_966_vF.name,
          children: e.toolName
        }), s === `` ? null : jsxRuntime.jsxs(`span`, {
          style: Icons_966_vF.args,
          children: [`(`, s, `)`]
        }), jsxRuntime.jsx(WithStateView, {
          state: e.state
        })]
      }), e.truncated ? jsxRuntime.jsx(`div`, {
        style: Icons_966_vF.placeholder,
        children: Util_811_nO
      }) : null, a ? jsxRuntime.jsx(`div`, {
        children: jsxRuntime.jsx(WithItem, {
          item: e
        })
      }) : null]
    });
  }, function (e, t) {
    return e.item.toolName === t.item.toolName && e.item.toolArgs === t.item.toolArgs && e.item.state === t.item.state && e.item.defaultExpanded === t.item.defaultExpanded && e.item.truncated === t.item.truncated && e.item.time === t.item.time;
  }),
  Icons_966_bF = {
    row: {
      margin: 0,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    chip: {
      display: `inline-block`,
      borderRadius: `999px`,
      padding: `2px 10px`,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .3)
    },
    hint: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      marginTop: `${UI_THEME_TOKENS.spacing / 2}px`,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    placeholder: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      marginTop: `${UI_THEME_TOKENS.spacing / 2}px`
    }
  },
  Icons_966_xF = React.memo(function ({
    item: e
  }) {
    return jsxRuntime.jsxs(`div`, {
      style: Icons_966_bF.row,
      children: [jsxRuntime.jsx(`span`, {
        style: {
          ...Icons_966_bF.chip,
          color: e.isActive ? BUBBLE_COLOR_TOKENS.runningAccent : BUBBLE_COLOR_TOKENS.timestamp,
          borderColor: e.isActive ? BUBBLE_COLOR_TOKENS.runningAccent : Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)
        },
        children: e.countText
      }), e.isActive && e.hint !== void 0 ? jsxRuntime.jsx(`div`, {
        style: Icons_966_bF.hint,
        children: e.hint
      }) : null, e.truncated ? jsxRuntime.jsx(`div`, {
        style: Icons_966_bF.placeholder,
        children: Util_811_nO
      }) : null]
    });
  }, function (e, t) {
    return e.item.countText === t.item.countText && e.item.isActive === t.item.isActive && e.item.hint === t.item.hint && e.item.truncated === t.item.truncated && e.item.time === t.item.time;
  }),
  Icons_966_SF = [[`count`, `item`, `items`], [`lines`, `line`, `lines`], [`files`, `file`, `files`], [`total`, `total`, `total`]];

// ── FunctionDeclaration · Icon_970Icon
export function Icon_970Icon(e) {
  if (e == null) return ``;
  if (typeof e == `string`) return Helper_968_wF(Helper_967_CF(e));
  if (typeof e == `number`) return Number.isFinite(e) ? String(e) : ``;
  if (typeof e == `boolean`) return e ? `true` : `false`;
  if (Array.isArray(e)) return Helper_969_TF(e.length, `item`, `items`) ?? ``;
  if (typeof e == `object`) {
    let t = e;
    if (typeof t.error == `string`) {
      let e = Helper_967_CF(t.error);
      if (e !== ``) return Helper_968_wF(e);
    }
    for (let [e, n, r] of Icons_966_SF) {
      let i = t[e];
      if (typeof i == `number`) return Helper_969_TF(i, n, r) ?? ``;
    }
  }
  return ``;
}

// ── FunctionDeclaration · WithItemsView
function WithItemsView({
  items: e,
  on_open_agent: t
}) {
  return jsxRuntime.jsx(`div`, {
    style: Transcript_977_uI.row,
    children: e.map(e => e.kind === `tool_group` ? jsxRuntime.jsx(Icons_966_xF, {
      item: e
    }, e.key) : e.kind === `task` ? jsxRuntime.jsx(CopyTask_cI, {
      item: e,
      on_open_agent: t
    }, e.key) : jsxRuntime.jsx(CopyTask_oI, {
      item: e
    }, e.key))
  });
}

// ── FunctionDeclaration · Component_995
export function Component_995(e) {
  return e.map((e, t) => {
    switch (e.kind) {
      case `paragraph`:
        return jsxRuntime.jsx(`div`, {
          children: Helper_989_SI(e.children)
        }, t);
      case `heading`:
        return jsxRuntime.jsx(`div`, {
          style: Composer_996_rL.md_heading,
          children: Helper_989_SI(e.children)
        }, t);
      case `code_block`:
        return jsxRuntime.jsx(`div`, {
          style: Composer_996_rL.md_code,
          children: e.text
        }, t);
      case `list`:
        return jsxRuntime.jsx(`div`, {
          children: e.items.map((e, t) => jsxRuntime.jsx(`div`, {
            children: `• ${e.blocks.map(Helper_990_CI).join(` `)}`
          }, t))
        }, t);
      default:
        return jsxRuntime.jsx(`div`, {
          children: Helper_990_CI(e)
        }, t);
    }
  });
}

// ── FunctionDeclaration · WithIdView
function WithIdView({
  id: e,
  files: t,
  children: n
}) {
  return jsxRuntime.jsx(Icons_739_Sw, {
    value: e,
    children: jsxRuntime.jsx(Icons_864_hA.Provider, {
      value: Icon_741Icon(e, t),
      children: n
    })
  });
}

// ── FunctionDeclaration · Component_1008
export function Component_1008({
  items: e,
  header: t,
  on_load_history: n,
  attachments: r,
  session_id: i,
  footer: a,
  now: o,
  on_open_command: s,
  on_open_agent: c,
  mobile: l,
  read_column_max_width: d,
  prose_max_width: f,
  session_streaming: m,
  following: h,
  virtual_handle: g,
  is_loading: _
}) {
  let v = React.useContext(Icons_864_mA),
    y = React.useMemo(() => Helper_988_xI(e, {
      session_streaming: m
    }), [e, m]),
    b = React.useMemo(() => {
      let e = !1;
      return y.map(t => {
        let n = function (e, t) {
          return e === `user` ? {
            show: !1,
            next_shown_since_user: !1
          } : (e === `assistant` || e === `fold`) && !t ? {
            show: !0,
            next_shown_since_user: !0
          } : {
            show: !1,
            next_shown_since_user: t
          };
        }(t.kind === `tile_run` ? `tile_run` : t.kind, e);
        return e = n.next_shown_since_user, {
          segment: t,
          show_identity: n.show
        };
      });
    }, [y]),
    x = React.useMemo(() => b.map(e => e.segment.key), [b]),
    S = React.useRef(null),
    C = React.useRef(b);
  S.current === null && (S.current = Helper_1000_lL({
    keys: x,
    estimate_px: e => Helper_1001_uL(C.current[e]?.segment ?? {
      kind: `row`
    })
  }));
  let w = S.current,
    T = React.useRef(null),
    E = React.useMemo(() => Helper_958_uF(), []),
    [D, O] = React.useState(() => ({
      first: 0,
      last: -1,
      above_px: 0,
      below_px: 0,
      total_px: 0
    })),
    k = React.useRef(null),
    A = React.useRef(-1),
    j = React.useRef(null),
    M = React.useRef(h === !0);
  React.useLayoutEffect(() => {
    M.current = h === !0;
  }, [h]);
  let N = React.useRef(0);
  React.useLayoutEffect(() => {
    h === !0 && (N.current = 0);
  }, [h]), React.useEffect(() => {
    C.current = b;
  });
  let P = React.useCallback(e => {
      let t = w.TotalPx();
      O(n => n.first === e.first && n.last === e.last && n.above_px === e.above_px && n.below_px === e.below_px && n.total_px === t ? n : {
        ...e,
        total_px: t
      });
    }, [w]),
    ee = React.useCallback(() => {
      let e = T.current;
      if (e === null || se.current !== null) return;
      let t = M.current;
      P(w.Window({
        viewport_px: e.clientHeight,
        scroll_top_px: t ? w.TotalPx() : e.scrollTop
      }));
    }, [w, P]),
    F = React.useCallback(() => {
      k.current === null && (k.current = requestAnimationFrame(() => {
        k.current = null, ee();
      }));
    }, [ee]);
  React.useEffect(() => {
    ee();
  }, [x, h, ee]);
  let te = React.useRef(null),
    ne = React.useCallback((e, t) => {
      let n = e.scrollTop;
      e.scrollTop = t;
      let r = e.scrollTop;
      r !== n && (te.current = r);
    }, []),
    re = React.useCallback(e => {
      let t = te.current;
      return te.current = null, t !== null && t === e;
    }, []);
  React.useLayoutEffect(() => {
    if (h !== !0) return;
    let e = T.current;
    if (e === null) return;
    let t = e.clientHeight;
    if (t <= 0) return;
    if (e.scrollHeight < N.current) N.current = e.scrollHeight;else if (e.scrollHeight <= N.current) return;
    N.current = e.scrollHeight;
    let n = e.scrollHeight - t;
    n > 0 && e.scrollTop !== n && ne(e, n);
  }, [h, D, ne]);
  let ie = React.useRef(null),
    ae = React.useRef(0),
    oe = React.useCallback(() => {
      let e = ie.current;
      return e ? e.getBoundingClientRect().height + (parseFloat(getComputedStyle(e).marginBottom) || 0) : 0;
    }, []);
  React.useLayoutEffect(() => {
    ae.current = oe();
  }, [oe]);
  let se = React.useRef(null),
    ce = React.useRef(null),
    [le, ue] = React.useState(0);
  React.useLayoutEffect(() => {
    let e = T.current,
      t = se.current;
    if (e === null || t === null) return;
    se.current = null;
    let n = t,
      r = ce.current;
    if (r !== null) {
      ce.current = null;
      let e = fe.current;
      if (e.size > 0) {
        for (let [t, n] of e) w.Measure(t, n);
        e.clear();
      }
      n = w.RestoreAnchor(r.anchor, {
        fallback_scroll_top: t - r.header_delta_px
      }) + r.header_delta_px, A.current >= 0 && (A.current = -1, F());
    }
    n = Math.max(0, Math.min(n, e.scrollHeight - e.clientHeight)), e.scrollTop !== n && ne(e, n), ae.current = oe();
  }, [D, x, le, oe, w, F]);
  let de = React.useCallback(e => {
    let t = T.current,
      n = oe() - ae.current;
    if (t === null) {
      e();
      return;
    }
    let r = t.clientHeight;
    if (r <= 0) {
      e();
      return;
    }
    let i = t.scrollHeight - t.scrollTop - r <= 80;
    if (M.current && i) {
      A.current = -1, ae.current = oe(), e(), F();
      return;
    }
    ce.current = null;
    let a = w.CaptureAnchor(t.scrollTop);
    if (e(), a === null) {
      n !== 0 && (se.current = t.scrollTop + n, ue(e => e + 1)), F();
      return;
    }
    let o = w.RestoreAnchor(a, {
      fallback_scroll_top: t.scrollTop
    }) + n;
    if (o === t.scrollTop) {
      F();
      return;
    }
    se.current = o;
    let s = w.Window({
        viewport_px: t.clientHeight,
        scroll_top_px: o
      }),
      c = A.current,
      l = c >= 0 && c < s.first && s.first - c <= Transcript_1010_xL;
    l && (ce.current = {
      anchor: a,
      header_delta_px: n
    }), P(l ? {
      ...s,
      first: c,
      above_px: w.OffsetOf(c)
    } : s), ue(e => e + 1);
  }, [w, P, F, oe]);
  React.useLayoutEffect(() => {
    de(() => {});
  }, [t, de]), React.useLayoutEffect(() => {
    let e = j.current,
      t = -1;
    if (e !== null) {
      for (let n = 0; n < x.length; n += 1) if (!e.has(x[n])) {
        t = n;
        break;
      }
    }
    j.current = new Set(x), A.current = t, de(() => w.SetKeys(x));
  }, [x]);
  let fe = React.useRef(new Map()),
    pe = React.useRef(!1),
    me = React.useRef(() => {}),
    he = React.useRef(!1),
    I = React.useRef(null),
    L = React.useRef({
      t: 0,
      top: 0
    }),
    ge = React.useCallback(() => {
      pe.current || (pe.current = !0, queueMicrotask(() => me.current()));
    }, []),
    _e = React.useCallback((e, t) => {
      let n = typeof performance < `u` ? performance.now() : Date.now(),
        r = L.current,
        i = Math.max(n - r.t, 1),
        a = Math.abs(e - r.top) / i * 1e3;
      L.current = {
        t: n,
        top: e
      }, a > Transcript_1010_bL && !t && (he.current = !0), I.current !== null && window.clearTimeout(I.current), I.current = window.setTimeout(() => {
        I.current = null, he.current = !1, fe.current.size > 0 && ge();
      }, Transcript_1010_SL);
    }, [ge]);
  me.current = React.useCallback(() => {
    pe.current = !1;
    let e = fe.current;
    if (e.size === 0 || he.current) return;
    let t = [...e];
    e.clear(), de(() => {
      for (let [e, n] of t) w.Measure(e, n);
    }), A.current >= 0 && (A.current = -1, F()), fe.current.size > 0 && ge();
  }, [w, de, ge, F]);
  let ve = React.useCallback((e, t) => {
    if (t === null) return;
    let n = t.getBoundingClientRect().height;
    (function (e, t) {
      return !Number.isFinite(e) || e < 0 ? !1 : e > 0 ? !0 : t.isConnected ? t.GetClientRectsLength() > 0 : !1;
    })(n, {
      isConnected: t.isConnected,
      GetClientRectsLength: () => t.getClientRects().length
    }) && (fe.current.set(e, n), ge());
  }, [ge]);
  React.useEffect(() => () => {
    pe.current = !1, fe.current.clear();
  }, []), React.useEffect(() => {
    if (g !== void 0) return g.current = {
      ConsumeProgrammaticScroll(e) {
        return re(e);
      },
      ScrollToBottom() {
        let e = T.current;
        if (e === null) return;
        let t = e.scrollHeight - e.clientHeight;
        t > 0 && ne(e, t);
      }
    }, () => {
      g !== void 0 && (g.current = null);
    };
  }, [g, re, ne]), React.useEffect(() => {
    let e = T.current;
    if (e === null) return;
    let t = () => {
      _e(e.scrollTop, te.current === e.scrollTop), F();
    };
    return e.addEventListener(`scroll`, t, {
      passive: !0
    }), () => {
      e.removeEventListener(`scroll`, t), I.current !== null && window.clearTimeout(I.current), I.current = null;
    };
  }, [F, _e]), React.useEffect(() => () => {
    k.current !== null && cancelAnimationFrame(k.current);
  }, []);
  let ye = React.useMemo(() => b.slice(D.first, D.last + 1), [b, D.first, D.last]),
    be = React.useMemo(() => Helper_66_t(), [i]),
    xe = React.useMemo(() => be(e, v, new Set(ye.map(e => e.segment.key))), [be, e, v, ye]);
  return jsxRuntime.jsx(Icons_959_dF.Provider, {
    value: E,
    children: jsxRuntime.jsx(`div`, {
      ref: T,
      style: l ? {
        ...Transcript_1010_CL.scroll,
        padding: `4px`,
        overflowX: `hidden`,
        minWidth: 0,
        overscrollBehavior: `contain`
      } : Transcript_1010_CL.scroll,
      children: jsxRuntime.jsxs(`div`, {
        "data-bubble-column": `1`,
        style: l ? {
          ...Transcript_1010_CL.column,
          maxWidth: `100%`
        } : d == null ? Transcript_1010_CL.column : {
          ...Transcript_1010_CL.column,
          maxWidth: d
        },
        children: [t === void 0 ? null : jsxRuntime.jsx(SessionRefreshView, {
          kind: t,
          on_load: n,
          row_ref: ie
        }), _ === !0 && e.length === 0 ? jsxRuntime.jsx(Component_1006, {}) : null, D.above_px > 0 ? jsxRuntime.jsx(`div`, {
          style: {
            height: `${D.above_px}px`
          },
          "aria-hidden": `true`
        }) : null, ye.map(({
          segment: e,
          show_identity: t
        }, n) => {
          let a = D.first + n;
          return jsxRuntime.jsxs(WithSegmentKeyView, {
            on_measure: ve,
            segment_key: e.key,
            children: [a > 0 && e.kind === `user` ? jsxRuntime.jsx(`div`, {
              style: Transcript_1010_CL.round_spacer
            }) : null, t ? jsxRuntime.jsx(TurnIdentityView, {}) : null, e.kind === `tile_run` ? jsxRuntime.jsx(WithItemsView, {
              items: e.items,
              on_open_agent: c
            }) : e.kind === `fold` ? jsxRuntime.jsx(WithSegmentView, {
              segment: e,
              mobile: l
            }) : jsxRuntime.jsx(WithIdView, {
              id: e.key,
              files: xe.get(e.key),
              children: Component_1004(e, r, i, o, s, l, f)
            })]
          }, e.key);
        }), D.below_px > 0 ? jsxRuntime.jsx(`div`, {
          style: {
            height: `${D.below_px}px`
          },
          "aria-hidden": `true`
        }) : null, a]
      })
    })
  });
}

// ── FunctionDeclaration · WithSegmentKeyView
function WithSegmentKeyView({
  segment_key: e,
  on_measure: t,
  children: n
}) {
  let r = React.useRef(null);
  return React.useLayoutEffect(() => {
    let n = r.current;
    if (n === null || (t(e, n), typeof ResizeObserver != `function`)) return;
    let i = new ResizeObserver(() => t(e, n));
    return i.observe(n), () => i.disconnect();
  }, [e, t]), jsxRuntime.jsx(`div`, {
    ref: r,
    style: Transcript_1010_yL,
    children: n
  });
}

// ── FunctionDeclaration · Component_1024
export function Component_1024(e, t) {
  let n = e.uploading || e.count > 0;
  return jsxRuntime.jsx(`span`, {
    style: {
      ...Transcript_1027_gR.agents_badge,
      color: n ? BUBBLE_COLOR_TOKENS.runningAccent : BUBBLE_COLOR_TOKENS.system,
      animation: e.uploading ? `bubble_meter_pulse_ 1.2s ease-in-out infinite` : void 0
    },
    onClick: t,
    children: e.uploading ? `files ↑` : e.count > 0 ? `files ${e.count}` : `files`
  });
}

// ── FunctionDeclaration · WithView2
export function WithView2({
  view: e,
  now: t,
  tokens: n
}) {
  let r = e.agents_window.slice(0, 3);
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1033_wR.card,
    children: [jsxRuntime.jsx(`div`, {
      style: Transcript_1033_wR.silence,
      children: e.main_last_time == null ? `主线程无消息记录` : e.silence_claim ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [`主线程已沉默 `, Helper_900_Ej(t - e.main_last_time)]
      }) : jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [`主线程最近活动 `, Helper_900_Ej(t - e.main_last_time), `前`]
      })
    }), r.length > 0 && jsxRuntime.jsxs(`div`, {
      style: Transcript_1033_wR.agents,
      children: [jsxRuntime.jsx(`div`, {
        style: Transcript_1033_wR.agents_label,
        children: `最近 agent:`
      }), r.map(e => jsxRuntime.jsxs(`div`, {
        style: Transcript_1033_wR.agent_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            ...Transcript_1033_wR.agent_dot,
            color: e.status === `running` ? BUBBLE_COLOR_TOKENS.runningAccent : BUBBLE_COLOR_TOKENS.system
          },
          children: e.status === `running` ? `●` : `○`
        }), jsxRuntime.jsx(`span`, {
          style: Transcript_1033_wR.agent_desc,
          children: e.description
        }), jsxRuntime.jsxs(`span`, {
          style: Transcript_1033_wR.agent_meta,
          children: [`(`, Interrupt_SR[e.status], ` · `, Helper_900_Ej(t - e.last_time), `前)`]
        })]
      }, e.agent_id)), e.agents_total - r.length > 0 && jsxRuntime.jsxs(`div`, {
        style: Transcript_1033_wR.more,
        children: [`+`, e.agents_total - r.length, ` 更多`]
      })]
    }), (n.up > 0 || n.down > 0) && jsxRuntime.jsxs(`div`, {
      style: Transcript_1033_wR.token_line,
      children: [`累计 ↑`, Helper_1019_sR(n.up), ` ↓`, Helper_1019_sR(n.down), ` tokens`]
    })]
  });
}

// ── FunctionDeclaration · WithView3
export function WithView3({
  view: e,
  now: t
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1035_ER.ribbon,
    children: [`主线程已沉默 `, Helper_900_Ej(t - e.main_last_time), ` · `, e.agents_window_running, ` 个 agent 活跃中`]
  });
}

// ── FunctionDeclaration · Icon_1038Icon
export function Icon_1038Icon() {
  let [e, t] = React.useState(!1);
  return React.useEffect(() => {
    if (typeof window > `u` || typeof window.matchMedia != `function`) return;
    let e = window.matchMedia(Transcript_1035_ez),
      n = () => t(e.matches);
    return n(), e.addEventListener(`change`, n), () => e.removeEventListener(`change`, n);
  }, []), e;
}

// ── FunctionDeclaration · WithRowsView
function WithRowsView({
  rows: e,
  selected_task_id: t,
  on_select: n
}) {
  return jsxRuntime.jsx(`div`, {
    style: Transcript_1055_wz.root,
    children: e.map(e => jsxRuntime.jsxs(`div`, {
      style: {
        ...Transcript_1055_wz.row,
        ...(e.task_id === t ? Transcript_1055_wz.row_selected : {})
      },
      onClick: () => n(e.task_id),
      title: e.title,
      children: [jsxRuntime.jsx(`span`, {
        style: {
          ...Transcript_1055_wz.dot,
          background: Helper_1053_Sz(e.display)
        }
      }), jsxRuntime.jsxs(`div`, {
        style: Transcript_1055_wz.text_col,
        children: [jsxRuntime.jsx(`span`, {
          style: Transcript_1055_wz.title,
          children: e.title
        }), jsxRuntime.jsx(`span`, {
          style: Transcript_1055_wz.subtitle,
          children: e.subtitle
        })]
      })]
    }, e.task_id))
  });
}

// ── FunctionDeclaration · StopCancelView
function StopCancelView(e, t, n, r, i) {
  return e.phase === `hint` ? jsxRuntime.jsx(`span`, {
    style: Transcript_1060_nB.hint,
    children: e.text
  }) : e.phase === `pending` ? jsxRuntime.jsx(`button`, {
    type: `button`,
    style: {
      ...Transcript_1060_nB.kill,
      ...Transcript_1060_nB.disabled
    },
    disabled: !0,
    children: `停止中…`
  }) : t ? e.phase === `confirm` ? jsxRuntime.jsxs(`span`, {
    style: Transcript_1060_nB.confirm,
    children: [jsxRuntime.jsx(`span`, {
      style: Transcript_1060_nB.hint,
      children: `确定停止？`
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      style: Transcript_1060_nB.kill,
      onClick: r,
      children: `确认`
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      style: Transcript_1060_nB.cancel,
      onClick: i,
      children: `取消`
    })]
  }) : jsxRuntime.jsx(`button`, {
    type: `button`,
    style: Transcript_1060_nB.kill,
    onClick: n,
    children: `停止`
  }) : null;
}

// ── FunctionDeclaration · Component_1059
function Component_1059({
  title: e,
  output: t,
  kill: n,
  can_kill: r,
  on_kill_request: i,
  on_kill_confirm: a,
  on_kill_cancel: o
}) {
  let s = React.useMemo(() => Helper_883_lj(), []),
    c = React.useRef(null);
  return React.useEffect(() => {
    let e = c.current;
    e != null && s.OnContentUpdate(Helper_1056_Tz(e)).scroll_to_bottom && (e.scrollTop = e.scrollHeight);
  }, [t.text, s]), React.useEffect(() => {
    let e = c.current;
    if (e == null) return;
    let t = () => s.OnUserScroll(Helper_1056_Tz(e)),
      n = e => {
        e.ctrlKey || e.deltaY >= 0 || s.OnUserWheelUp();
      };
    return e.addEventListener(`scroll`, t, {
      passive: !0
    }), e.addEventListener(`wheel`, n, {
      passive: !0
    }), () => {
      e.removeEventListener(`scroll`, t), e.removeEventListener(`wheel`, n);
    };
  }, [s]), e == null ? jsxRuntime.jsx(`div`, {
    style: Transcript_1060_nB.empty,
    children: `没有后台 shell`
  }) : jsxRuntime.jsxs(`div`, {
    style: Transcript_1060_nB.root,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1060_nB.header,
      children: [jsxRuntime.jsxs(`span`, {
        style: Transcript_1060_nB.title,
        title: e,
        children: [`$ `, e]
      }), StopCancelView(n, r, i, a, o)]
    }), t.head_truncated ? jsxRuntime.jsx(`div`, {
      style: Transcript_1060_nB.notice,
      children: `仅显示最近输出`
    }) : null, t.error == null ? null : jsxRuntime.jsx(`div`, {
      style: Transcript_1060_nB.notice,
      children: File[t.error]
    }), jsxRuntime.jsx(`pre`, {
      ref: c,
      style: Transcript_1060_nB.body,
      children: t.text
    })]
  });
}

// ── FunctionDeclaration · Component_1061
export function Component_1061(e) {
  let {
    rows: t,
    running_count: n,
    selected_task_id: r,
    selected_title: i,
    output: a,
    kill: o,
    can_kill: s
  } = e;
  return jsxRuntime.jsx(`div`, {
    style: Transcript_1062_iB.root,
    children: jsxRuntime.jsxs(`div`, {
      style: Transcript_1062_iB.panel,
      children: [jsxRuntime.jsxs(`div`, {
        style: Transcript_1062_iB.header,
        children: [jsxRuntime.jsxs(`span`, {
          style: Transcript_1062_iB.header_title,
          children: [`Shells · `, n, ` 运行中`]
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Transcript_1062_iB.close,
          onClick: e.on_close,
          title: `close the shells overlay`,
          "aria-label": `close the shells overlay`,
          children: jsxRuntime.jsx(Icon, {
            name: `close`,
            size: 13
          })
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: Transcript_1062_iB.main,
        children: [jsxRuntime.jsx(`div`, {
          style: Transcript_1062_iB.list_col,
          children: jsxRuntime.jsx(WithRowsView, {
            rows: t,
            selected_task_id: r,
            on_select: e.on_select
          })
        }), jsxRuntime.jsx(`div`, {
          style: Transcript_1062_iB.out_col,
          children: jsxRuntime.jsx(Component_1059, {
            title: i,
            output: a,
            kill: o,
            can_kill: s,
            on_kill_request: e.on_kill_request,
            on_kill_confirm: e.on_kill_confirm,
            on_kill_cancel: e.on_kill_cancel
          }, r)
        })]
      })]
    })
  });
}

// ── FunctionDeclaration · SendCloseView
export function SendCloseView({
  open: e,
  disabled: t,
  mobile: n,
  on_submit: r,
  on_close: i,
  return_focus_ref: a,
  trigger_ref: o
}) {
  let s = React.useRef(null),
    c = React.useRef(null),
    [l, d] = React.useState(``);
  if (React.useEffect(() => {
    if (e) return c.current?.focus(), () => {
      a?.current?.focus();
    };
  }, [e, a]), React.useEffect(() => {
    e || d(``);
  }, [e]), React.useEffect(() => {
    if (!e) return;
    function t(e) {
      let t = e.target,
        n = s.current;
      if (n == null || t == null || n.contains(t)) return;
      let r = o?.current;
      r != null && r.contains(t) || i();
    }
    return document.addEventListener(`mousedown`, t, !0), () => document.removeEventListener(`mousedown`, t, !0);
  }, [e, i, o]), !e) return null;
  function f() {
    t || r(l);
  }
  return jsxRuntime.jsxs(`div`, {
    ref: s,
    role: `dialog`,
    "aria-label": `btw`,
    style: {
      ...Transcript_1072_hB.root,
      ...(n ? Transcript_1072_hB.root_mobile : {})
    },
    onClick: e => e.stopPropagation(),
    onMouseDown: e => e.stopPropagation(),
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1072_hB.header,
      children: [jsxRuntime.jsxs(`span`, {
        style: Transcript_1072_hB.title,
        children: [`btw `, jsxRuntime.jsx(`span`, {
          style: Transcript_1072_hB.cmd,
          children: `/btw`
        }), jsxRuntime.jsx(`span`, {
          style: Transcript_1072_hB.sub,
          children: ` · 不打断主对话`
        })]
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        "aria-label": `关闭btw输入`,
        style: {
          ...Transcript_1072_hB.close,
          ...(n ? Transcript_1072_hB.close_mobile : {})
        },
        onClick: () => i(),
        children: `×`
      })]
    }), jsxRuntime.jsx(`textarea`, {
      ref: c,
      rows: 1,
      value: l,
      disabled: t,
      spellCheck: !1,
      autoCapitalize: `off`,
      autoCorrect: `off`,
      placeholder: `问点什么（基于当前上下文）…`,
      style: Transcript_1072_hB.input,
      onChange: e => d(e.target.value),
      onKeyDown: function (e) {
        e.key === `Escape` ? (e.preventDefault(), e.stopPropagation(), i()) : e.key === `Enter` && !e.shiftKey && (e.preventDefault(), e.stopPropagation(), f());
      }
    }), jsxRuntime.jsxs(`div`, {
      style: Transcript_1072_hB.footer,
      children: [jsxRuntime.jsx(`span`, {
        style: Transcript_1072_hB.hint,
        children: `Enter 发送 · Esc 关闭`
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        disabled: t,
        style: {
          ...Transcript_1072_hB.send,
          ...(t ? Transcript_1072_hB.send_disabled : {})
        },
        onClick: () => f(),
        children: `btw ↑`
      })]
    })]
  });
}

// ── FunctionDeclaration · WithText6
export function WithText6({
  text: e
}) {
  return jsxRuntime.jsx(`div`, {
    style: Composer_1076_iV.note,
    children: e
  });
}

// ── FunctionDeclaration · WithSection2
export function WithSection2({
  section: e
}) {
  return e.collapsed === !0 ? jsxRuntime.jsxs(`details`, {
    style: Composer_1076_iV.section,
    children: [jsxRuntime.jsxs(`summary`, {
      style: Composer_1076_iV.collapsed_summary,
      children: [e.title ?? `Details`, jsxRuntime.jsxs(`span`, {
        style: Composer_1076_iV.collapsed_count,
        children: [`(`, (e.rows?.length ?? 0) + (e.items?.length ?? 0) + (e.table?.rows.length ?? 0), `)`]
      })]
    }), jsxRuntime.jsx(WithSection, {
      section: e
    })]
  }) : jsxRuntime.jsxs(`section`, {
    style: Composer_1076_iV.section,
    children: [e.title !== void 0 && e.title !== `` ? jsxRuntime.jsx(`div`, {
      style: Composer_1076_iV.section_title,
      children: e.title
    }) : null, jsxRuntime.jsx(WithSection, {
      section: e
    })]
  });
}

// ── FunctionDeclaration · WithView4
export function WithView4({
  view: e
}) {
  return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: e.sections.map((e, t) => jsxRuntime.jsx(WithSection2, {
      section: e
    }, t))
  });
}
