// sessionDae/client/src/modules/icons/part-3.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：icons — 图标与图形：SVG 图标注册表、图标组件（Icon）与欢迎插图。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Assistant_1225_Q } from "../assistant/part-3.ts";
import { Assistant_659_x7 } from "../assistant/part-4.ts";
import { Composer_1076_iV } from "../composer/part-4.ts";
import { Component_1145 } from "../composer/part-5.ts";
import { WorkspaceControlsView } from "../composer/part-6.ts";
import { WorkspaceBrandView } from "../connection/part-2.ts";
import { DialogRespondContext } from "../dialogs/part-1.ts";
import { codexLogoDataUrl } from "../entry/part-1.ts";
import { PrimaryRgb2, WorkspacePane2 } from "../feedback/part-1.ts";
import { Icon, WithChildrenView, WithNameView } from "./part-1.ts";
import { Component_1008, WithSection2, WithText6 } from "./part-2.ts";
import { Resize_2 } from "../protocol/part-1.ts";
import { Helper_284_hd } from "../shared/part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_774_cE, Helper_793_iD, Helper_794_aD, Helper_876_tj, Helper_883_lj, Helper_891_j, Helper_896_Sj, Util_811_nO } from "../shared/part-3.ts";
import { Helper_1131_dU, Helper_1132_fU, Helper_1133_pU, Helper_1134_mU, Helper_1136_gU, Helper_1137_U, Helper_1148_nW, Helper_1211_pq, Helper_1222_Eq, Util_1210_fq } from "../shared/part-4.ts";
import { OverlayRgb_CQ, OverlayRgb_v, OverlayRgb_wQ, Util_1341_t } from "../shared/part-5.ts";
import { usePaneLayoutStore } from "../store/part-1.ts";
import { Helper_839_lk } from "../transcript/part-1.ts";
import { Transcript_1092_bV, WithFileView, WithMeter, WithView7 } from "../transcript/part-3.ts";
import { StopError_nG, StopError_tG, Transcript_1115_bH, Transcript_1143_CU, Transcript_1147_eW, Transcript_1147_tW, Transcript_1150_iW, Transcript_1152_oW } from "../transcript/part-4.ts";
import { OverlayRgb_Q } from "../workspace/part-2.ts";

// ── FunctionDeclaration · WithView5
export function WithView5({
  view: e
}) {
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [e.meters.length > 0 ? jsxRuntime.jsx(`div`, {
      style: Composer_1076_iV.meters,
      children: e.meters.map((e, t) => jsxRuntime.jsx(WithMeter, {
        meter: e
      }, t))
    }) : null, e.sections.map((e, t) => jsxRuntime.jsx(WithSection2, {
      section: e
    }, t)), e.note !== void 0 && e.note !== `` ? jsxRuntime.jsx(WithText6, {
      text: e.note
    }) : null]
  });
}

// ── FunctionDeclaration · WithView6
export function WithView6({
  view: e
}) {
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [e.files.map((e, t) => jsxRuntime.jsx(WithFileView, {
      file: e
    }, t)), e.note !== void 0 && e.note !== `` ? jsxRuntime.jsx(WithText6, {
      text: e.note
    }) : null]
  });
}

// ── FunctionDeclaration · WithItem2
export function WithItem2({
  item: e,
  on_close: t,
  input_el_ref: n,
  mobile: r
}) {
  let i = React.useRef(null),
    a = e?.local_command != null;
  React.useEffect(() => {
    if (a) return () => {
      let e = document.activeElement;
      i.current != null && e != null && i.current.contains(e) && n.current?.focus();
    };
  }, [a]);
  let o = e?.local_command;
  if (e == null || o == null) return null;
  let s = o.view,
    c = s?.title,
    l = s?.summary,
    d = s !== void 0 && s.kind !== `context` && s.readonly === !0,
    f = Helper_794_aD(o.body);
  return jsxRuntime.jsxs(`div`, {
    ref: i,
    tabIndex: 0,
    onKeyDown: function (e) {
      e.key === `Escape` && (e.preventDefault(), t());
    },
    role: `dialog`,
    "aria-label": `Command output`,
    style: {
      ...Transcript_1092_bV.card,
      ...(r ? Transcript_1092_bV.card_mobile : {})
    },
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1092_bV.header,
      children: [jsxRuntime.jsxs(`div`, {
        style: Transcript_1092_bV.header_line,
        children: [jsxRuntime.jsx(`span`, {
          style: Transcript_1092_bV.prompt,
          children: `❯`
        }), jsxRuntime.jsxs(`span`, {
          style: Transcript_1092_bV.name,
          children: [`/`, o.name]
        }), o.args === `` ? null : jsxRuntime.jsx(`span`, {
          style: Transcript_1092_bV.args,
          title: o.args,
          children: o.args
        }), jsxRuntime.jsx(`span`, {
          style: Transcript_1092_bV.header_spacer
        }), o.phase === `jsx` ? jsxRuntime.jsx(`span`, {
          style: Transcript_1092_bV.chip,
          title: `static snapshot of the terminal interface`,
          children: `snapshot`
        }) : null, d ? jsxRuntime.jsx(`span`, {
          style: Transcript_1092_bV.chip,
          title: `read-only mirror of a terminal view`,
          children: `read-only`
        }) : null, jsxRuntime.jsx(`button`, {
          type: `button`,
          onClick: t,
          "aria-label": `Close`,
          style: {
            ...Transcript_1092_bV.close_btn,
            ...(r ? Transcript_1092_bV.close_btn_mobile : {})
          },
          children: `×`
        })]
      }), c !== void 0 || l !== void 0 ? jsxRuntime.jsxs(`div`, {
        style: Transcript_1092_bV.subheader,
        children: [c !== void 0 && c !== `` ? jsxRuntime.jsx(`span`, {
          style: Transcript_1092_bV.subheader_title,
          children: c
        }) : null, l !== void 0 && l !== `` ? jsxRuntime.jsx(`span`, {
          style: Transcript_1092_bV.subheader_summary,
          title: l,
          children: l
        }) : null]
      }) : null]
    }), jsxRuntime.jsxs(`div`, {
      style: Transcript_1092_bV.body,
      children: [s === void 0 ? jsxRuntime.jsx(`div`, {
        style: {
          ...Transcript_1092_bV.text_body,
          ...(Helper_793_iD(o.phase, o.body) === `fixed` ? Transcript_1092_bV.text_body_fixed : Transcript_1092_bV.text_body_flow)
        },
        children: o.body
      }) : jsxRuntime.jsx(WithView7, {
        view: s
      }), e.truncated ? jsxRuntime.jsx(`div`, {
        style: Transcript_1092_bV.placeholder,
        children: Util_811_nO
      }) : null, f === 0 ? jsxRuntime.jsx(`div`, {
        style: Transcript_1092_bV.placeholder,
        children: `No output.`
      }) : null]
    })]
  });
}

// ── FunctionDeclaration · WithChildrenView2
export function WithChildrenView2({
  children: e
}) {
  return jsxRuntime.jsx(`div`, {
    style: Transcript_1115_bH.action_area,
    children: e
  });
}

// ── FunctionDeclaration · WithKindView3
export function WithKindView3({
  kind: e,
  payload: t
}) {
  var n;
  let r = React.useContext(DialogRespondContext),
    i = t.form ?? {},
    [a, o] = React.useState(() => Helper_1134_mU(Helper_1132_fU(i))),
    s = Helper_1132_fU(i),
    c = Helper_1133_pU(i);
  function l(e, t) {
    o(n => ({
      ...n,
      [e]: t
    }));
  }
  function d() {
    return c.some(e => {
      let t = a[e];
      return t == null || t === `` || Array.isArray(t) && t.length === 0;
    });
  }
  if (i.mode === `url`) return jsxRuntime.jsx(WithForm, {
    form: {
      url: typeof i.url == `string` ? i.url : ``,
      message: typeof i.message == `string` ? i.message : ``
    },
    detail: typeof (n = t.detail)?.actionLabel == `string` ? {
      actionLabel: n.actionLabel
    } : {}
  });
  let f = typeof i.message == `string` ? i.message : typeof t.body == `string` ? t.body : ``;
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.body,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1143_CU.head,
      children: [t.title !== void 0 && jsxRuntime.jsx(`div`, {
        style: Transcript_1143_CU.title,
        children: t.title
      }), f !== `` && jsxRuntime.jsx(`div`, {
        style: Transcript_1143_CU.text,
        children: f
      })]
    }), jsxRuntime.jsx(`div`, {
      style: Transcript_1143_CU.fields,
      children: Object.entries(s).map(([e, t]) => {
        let n = Helper_1131_dU(t) ? `multi` : t.type === `string` && (Array.isArray(t.enum) || Array.isArray(t.oneOf)) ? `enum` : t.type === `boolean` ? `boolean` : t.type === `string` || t.type === `number` || t.type === `integer` ? `text` : `unknown`,
          r = a[e];
        return n === `enum` ? jsxRuntime.jsx(WithNameView3, {
          name: e,
          schema: t,
          value: r,
          onChange: t => l(e, t)
        }, e) : n === `multi` ? jsxRuntime.jsx(Input9, {
          name: e,
          schema: t,
          value: r,
          onChange: t => l(e, t)
        }, e) : n === `boolean` ? jsxRuntime.jsx(WithNameView4, {
          name: e,
          schema: t,
          value: r,
          onChange: t => l(e, t)
        }, e) : n === `text` ? jsxRuntime.jsx(Input10, {
          name: e,
          schema: t,
          value: r,
          onChange: t => l(e, t)
        }, e) : jsxRuntime.jsx(WithNameView5, {
          name: e,
          schema: t
        }, e);
      })
    }), jsxRuntime.jsx(WithChildrenView2, {
      children: jsxRuntime.jsxs(`div`, {
        style: Transcript_1143_CU.actions,
        children: [jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Transcript_1143_CU.decline,
          onClick: function () {
            r({
              kind: `form`,
              action: `decline`,
              values: {}
            });
          },
          children: `Decline`
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: {
            ...Transcript_1143_CU.accept,
            ...(d() ? Transcript_1143_CU.accept_disabled : {})
          },
          disabled: d(),
          onClick: function () {
            d() || r({
              kind: `form`,
              action: `accept`,
              values: a
            });
          },
          children: `Submit`
        })]
      })
    })]
  });
}

// ── FunctionDeclaration · WithForm
function WithForm({
  form: e,
  detail: t
}) {
  let n = React.useContext(DialogRespondContext);
  return t.actionLabel === void 0 ? jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.body,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1143_CU.head,
      children: [jsxRuntime.jsx(`div`, {
        style: Transcript_1143_CU.title,
        children: e.message
      }), jsxRuntime.jsx(`div`, {
        style: Transcript_1143_CU.url_line,
        children: e.url
      })]
    }), jsxRuntime.jsx(WithChildrenView2, {
      children: jsxRuntime.jsxs(`div`, {
        style: Transcript_1143_CU.actions,
        children: [jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Transcript_1143_CU.accept,
          onClick: () => {
            window.open(e.url, `_blank`, `noopener`), n({
              kind: `form`,
              action: `accept`,
              values: {}
            });
          },
          children: `Allow`
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Transcript_1143_CU.decline,
          onClick: () => {
            n({
              kind: `form`,
              action: `decline`,
              values: {}
            });
          },
          children: `Decline`
        })]
      })
    })]
  }) : jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.body,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1143_CU.head,
      children: [jsxRuntime.jsx(`div`, {
        style: Transcript_1143_CU.title,
        children: e.message
      }), jsxRuntime.jsx(`div`, {
        style: Transcript_1143_CU.text,
        children: `Waiting for you to finish in the browser…`
      }), jsxRuntime.jsx(`div`, {
        style: Transcript_1143_CU.url_line,
        children: e.url
      })]
    }), jsxRuntime.jsx(WithChildrenView2, {
      children: jsxRuntime.jsxs(`div`, {
        style: Transcript_1143_CU.actions,
        children: [jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Transcript_1143_CU.link_button,
          onClick: () => window.open(e.url, `_blank`, `noopener`),
          children: `Reopen URL`
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Transcript_1143_CU.decline,
          onClick: () => {
            n({
              kind: `abort`
            });
          },
          children: t.actionLabel ?? `Cancel`
        })]
      })
    })]
  });
}

// ── FunctionDeclaration · WithNameView2
function WithNameView2({
  name: e,
  schema: t
}) {
  let n = typeof t.title == `string` && t.title !== `` ? t.title : e;
  return jsxRuntime.jsx(`div`, {
    style: Transcript_1143_CU.field_label,
    children: n
  });
}

// ── FunctionDeclaration · WithNameView3
function WithNameView3({
  name: e,
  schema: t,
  value: n,
  onChange: r
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.field,
    children: [jsxRuntime.jsx(WithNameView2, {
      name: e,
      schema: t
    }), jsxRuntime.jsx(`div`, {
      style: Transcript_1143_CU.enum_row,
      children: Helper_1136_gU(t).map(e => jsxRuntime.jsx(`button`, {
        type: `button`,
        style: {
          ...Transcript_1143_CU.enum_choice,
          ...(n === e.value ? Transcript_1143_CU.enum_choice_on : {})
        },
        onClick: () => r(e.value),
        children: e.label
      }, e.value))
    })]
  });
}

// ── FunctionDeclaration · Input9
function Input9({
  name: e,
  schema: t,
  value: n,
  onChange: r
}) {
  let i = Array.isArray(n) ? n : [];
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.field,
    children: [jsxRuntime.jsx(WithNameView2, {
      name: e,
      schema: t
    }), jsxRuntime.jsx(`div`, {
      style: Transcript_1143_CU.check_list,
      children: Helper_1137_U(t).map(e => jsxRuntime.jsxs(`label`, {
        style: Transcript_1143_CU.check_row,
        children: [jsxRuntime.jsx(`input`, {
          type: `checkbox`,
          checked: i.includes(e.value),
          onChange: () => function (e) {
            r(i.includes(e) ? i.filter(t => t !== e) : [...i, e]);
          }(e.value)
        }), jsxRuntime.jsx(`span`, {
          children: e.label
        })]
      }, e.value))
    })]
  });
}

// ── FunctionDeclaration · WithNameView4
function WithNameView4({
  name: e,
  schema: t,
  value: n,
  onChange: r
}) {
  let i = n === !0;
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.field,
    children: [jsxRuntime.jsx(WithNameView2, {
      name: e,
      schema: t
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      style: {
        ...Transcript_1143_CU.enum_choice,
        ...(i ? Transcript_1143_CU.enum_choice_on : {})
      },
      onClick: () => r(!i),
      children: i ? `Yes` : `No`
    })]
  });
}

// ── FunctionDeclaration · Input10
function Input10({
  name: e,
  schema: t,
  value: n,
  onChange: r
}) {
  let i = t.type === `number` || t.type === `integer`,
    a = typeof n == `string` ? n : n == null ? `` : String(n),
    o = i ? `number` : t.format === `date` ? `date` : t.format === `date-time` ? `datetime-local` : `text`;
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.field,
    children: [jsxRuntime.jsx(WithNameView2, {
      name: e,
      schema: t
    }), jsxRuntime.jsx(`input`, {
      type: o,
      style: Transcript_1143_CU.input_box,
      value: a,
      spellCheck: !1,
      onChange: e => r(i ? e.target.value === `` ? void 0 : Number(e.target.value) : e.target.value)
    })]
  });
}

// ── FunctionDeclaration · WithNameView5
function WithNameView5({
  name: e,
  schema: t
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1143_CU.field,
    children: [jsxRuntime.jsx(WithNameView2, {
      name: e,
      schema: t
    }), jsxRuntime.jsx(`div`, {
      style: Transcript_1143_CU.unknown_note,
      children: `Unsupported field type — rendered read-only; inspect the payload in the raw debug view.`
    }), jsxRuntime.jsx(`pre`, {
      style: Transcript_1143_CU.unknown_json,
      children: function (e) {
        try {
          return JSON.stringify(e, null, 2) ?? ``;
        } catch {
          return String(e);
        }
      }(t)
    })]
  });
}

// ── FunctionDeclaration · Component_1146
export function Component_1146({
  entries: e,
  groups: t,
  selected_agent_id: n,
  on_select: r,
  collapsed_overrides: i,
  on_set_collapsed: a
}) {
  function o(e) {
    let t = e.children.length > 0,
      s = i.get(e.entry.agent_id) ?? (e.default_collapsed && !Helper_896_Sj(e, n));
    return jsxRuntime.jsxs(React.Fragment, {
      children: [Component_1145(e.entry, n === e.entry.agent_id, t ? t => {
        r(t), e.children.length > 0 && s && a(t, !1);
      } : r, t ? jsxRuntime.jsxs(`button`, {
        type: `button`,
        style: Transcript_1147_eW.collapse_btn,
        "aria-expanded": !s,
        onClick: t => {
          t.stopPropagation(), a(e.entry.agent_id, !s);
        },
        children: [jsxRuntime.jsxs(`span`, {
          style: Transcript_1147_eW.child_count,
          children: [e.children.length, ` agents`]
        }), jsxRuntime.jsx(`span`, {
          style: Transcript_1147_eW.chevron,
          children: jsxRuntime.jsx(Icon, {
            name: s ? `chevron-right` : `chevron-down`,
            size: 12
          })
        })]
      }) : void 0), t && !s ? e.children.map(e => o(e)) : null]
    }, e.entry.agent_id);
  }
  return jsxRuntime.jsx(`div`, {
    style: Transcript_1147_eW.root,
    children: t == null ? e.map(e => jsxRuntime.jsx(React.Fragment, {
      children: Component_1145(e, n === e.agent_id, r)
    }, e.agent_id)) : t.map(e => o(e))
  });
}

// ── FunctionDeclaration · WithEventsView
export function WithEventsView({
  events: e,
  session_streaming: t,
  history: n
}) {
  let r = React.useMemo(() => Helper_839_lk(e, {
      session_streaming: t
    }), [e, t]),
    i = React.useMemo(() => Helper_883_lj(), []),
    [a, o] = React.useState(!1),
    s = React.useRef(null),
    c = React.useRef(null),
    l = n?.prepend_seq ?? 0,
    d = React.useRef(l);
  return React.useEffect(() => {
    let e = s.current?.firstElementChild;
    e instanceof HTMLElement && (i.OnContentUpdate(Helper_1148_nW(e)).scroll_to_bottom && (e.scrollTop = e.scrollHeight), o(i.ShowJumpToLatest()));
  }, [r, i]), React.useEffect(() => {
    let e = s.current?.firstElementChild;
    if (!(e instanceof HTMLElement)) return;
    let t = () => {
        let a_metrics = Helper_1148_nW(e);
        if (c.current?.ConsumeProgrammaticScroll(e.scrollTop) === !0) {
          i.OnProgrammaticScroll?.(a_metrics);
          return;
        }
        i.OnUserScroll(a_metrics), o(i.ShowJumpToLatest()), e.scrollTop <= Transcript_1147_tW ? n?.on_request_history({
          allow_budget_reopen: !0
        }) : Helper_876_tj(e.scrollTop, e.clientHeight) && n?.on_request_history({
          allow_budget_reopen: !1
        });
      },
      r = e => {
        e.ctrlKey || e.deltaY >= 0 || (i.OnUserWheelUp(), o(i.ShowJumpToLatest()));
      };
    return e.addEventListener(`scroll`, t, {
      passive: !0
    }), e.addEventListener(`wheel`, r, {
      passive: !0
    }), () => {
      e.removeEventListener(`scroll`, t), e.removeEventListener(`wheel`, r);
    };
  }, [i, n]), React.useEffect(() => {
    if (!(s.current?.firstElementChild instanceof HTMLElement)) return;
    let e = d.current;
    d.current = l, e !== l && i.OnPrependApplied();
  }, [l, i]), jsxRuntime.jsxs(`div`, {
    ref: s,
    style: Transcript_1150_iW.root,
    children: [jsxRuntime.jsx(Component_1008, {
      items: r,
      header: n?.header_kind,
      session_streaming: t,
      following: !a,
      virtual_handle: c
    }), a && jsxRuntime.jsx(`button`, {
      type: `button`,
      style: Transcript_1150_iW.jump_pill,
      onClick: function () {
        let e = s.current?.firstElementChild;
        e instanceof HTMLElement && (i.JumpToLatest().scroll_to_bottom && (e.scrollTop = e.scrollHeight), o(i.ShowJumpToLatest()));
      },
      title: `jump to the latest message`,
      children: `↓ latest`
    })]
  });
}

// ── FunctionDeclaration · Component_1151
export function Component_1151({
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
    g = e.filter(e => e.status === `running`).length;
  return jsxRuntime.jsx(`div`, {
    style: Transcript_1152_oW.root,
    children: jsxRuntime.jsxs(`div`, {
      style: Transcript_1152_oW.panel,
      children: [jsxRuntime.jsxs(`div`, {
        style: Transcript_1152_oW.header,
        children: [jsxRuntime.jsx(`span`, {
          style: Transcript_1152_oW.header_title,
          children: Helper_891_j(g, e.length)
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: Transcript_1152_oW.close,
          onClick: o,
          title: `close the agents overlay`,
          "aria-label": `close the agents overlay`,
          children: jsxRuntime.jsx(Icon, {
            name: `close`,
            size: 13
          })
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: Transcript_1152_oW.main,
        children: [jsxRuntime.jsx(`div`, {
          style: Transcript_1152_oW.list_col,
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
          style: Transcript_1152_oW.out_col,
          children: jsxRuntime.jsx(WithEventsView, {
            events: r,
            session_streaming: h,
            history: i
          }, n)
        })]
      })]
    })
  });
}

// ── FunctionDeclaration · WithLabel
export function WithLabel({
  label: e,
  value: t,
  title: n,
  accent: r
}) {
  return jsxRuntime.jsxs(`div`, {
    style: StopError_tG.row,
    children: [jsxRuntime.jsx(`span`, {
      style: StopError_tG.row_label,
      children: e
    }), jsxRuntime.jsx(`span`, {
      style: {
        ...StopError_tG.row_value,
        ...(r === !0 ? StopError_tG.row_value_accent : {})
      },
      title: n ?? t,
      children: t
    })]
  });
}

// ── FunctionDeclaration · WithRoot2
export function WithRoot2({
  root: e,
  inject_refs: t
}) {
  let n = Helper_284_hd(e, usePaneLayoutStore(e => e.focused_pane_id)),
    r = React.useRef(null),
    i = React.useRef(n ?? ``);
  i.current = n ?? ``;
  let a = React.useRef(Helper_774_cE(r, t, i)),
    o = React.useCallback(e => t.current.get(e), [t]);
  return n == null ? null : jsxRuntime.jsx(`div`, {
    style: {
      flex: 1,
      display: `flex`,
      overflow: `hidden`
    },
    children: jsxRuntime.jsx(WorkspaceControlsView, {
      session_id: n,
      inject_ref: a.current,
      session_inject: o
    }, n)
  });
}

// ── FunctionDeclaration · WithNodeView
export function WithNodeView({
  node: e,
  inject_refs: t,
  pane_count: n,
  viewport_width: r,
  sidebar_width: i
}) {
  return e.type === `leaf` ? jsxRuntime.jsx(WorkspacePane2, {
    leaf: e,
    inject_refs: t,
    pane_count: n,
    viewport_width: r,
    sidebar_width: i
  }) : jsxRuntime.jsx(PaneDivider, {
    split: e,
    inject_refs: t,
    pane_count: n,
    viewport_width: r,
    sidebar_width: i
  });
}

// ── FunctionDeclaration · PaneDivider
function PaneDivider({
  split: e,
  inject_refs: t,
  pane_count: n,
  viewport_width: r,
  sidebar_width: i
}) {
  let a = usePaneLayoutStore(e => e.SetRatio),
    o = React.useRef(null),
    s = e.direction === `horizontal`,
    c = React.useCallback(t => {
      t.preventDefault();
      let n = o.current;
      if (!n) return;
      let r = n.getBoundingClientRect(),
        i = null,
        c = null,
        l = t => {
          c = s ? (t.clientX - r.left) / r.width : (t.clientY - r.top) / r.height, i === null && (i = requestAnimationFrame(() => {
            i = null, c !== null && (a(e.id, c), c = null);
          }));
        },
        u = () => {
          document.removeEventListener(`mousemove`, l), document.removeEventListener(`mouseup`, u), document.body.style.cursor = ``, document.body.style.userSelect = ``, i !== null && cancelAnimationFrame(i), c !== null && a(e.id, c);
        };
      document.body.style.cursor = s ? `col-resize` : `row-resize`, document.body.style.userSelect = `none`, document.addEventListener(`mousemove`, l), document.addEventListener(`mouseup`, u);
    }, [e.id, s]),
    l = `${e.ratio * 100}%`,
    d = `${(1 - e.ratio) * 100}%`;
  return jsxRuntime.jsxs(`div`, {
    ref: o,
    style: {
      flex: 1,
      display: `flex`,
      flexDirection: s ? `row` : `column`,
      overflow: `hidden`
    },
    children: [jsxRuntime.jsx(`div`, {
      style: {
        [s ? `width` : `height`]: l,
        display: `flex`,
        overflow: `hidden`
      },
      children: jsxRuntime.jsx(WithNodeView, {
        node: e.children[0],
        inject_refs: t,
        pane_count: n,
        viewport_width: r,
        sidebar_width: i
      })
    }), jsxRuntime.jsx(`div`, {
      className: `sessionDae-pane-divider`,
      style: {
        ...PrimaryRgb2.divider,
        cursor: s ? `col-resize` : `row-resize`,
        [s ? `width` : `height`]: 4,
        [s ? `height` : `width`]: `100%`
      },
      onMouseDown: c
    }), jsxRuntime.jsx(`div`, {
      style: {
        [s ? `width` : `height`]: d,
        display: `flex`,
        overflow: `hidden`
      },
      children: jsxRuntime.jsx(WithNodeView, {
        node: e.children[1],
        inject_refs: t,
        pane_count: n,
        viewport_width: r,
        sidebar_width: i
      })
    })]
  });
}

// ── FunctionDeclaration · WithTitleView
export function WithTitleView({
  title: e,
  right: t,
  children: n
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Util_1210_fq,
    children: [jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.section_head,
      children: [jsxRuntime.jsx(`span`, {
        style: Assistant_1225_Q.section_title,
        children: e
      }), t]
    }), jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.section_body,
      children: n
    })]
  });
}

// ── FunctionDeclaration · Icon_1235Icon
export function Icon_1235Icon(e) {
  let [t, n] = React.useState(() => Date.now());
  return React.useEffect(() => {
    if (!e) return;
    n(Date.now());
    let t = setInterval(() => n(Date.now()), 1e3);
    return () => clearInterval(t);
  }, [e]), t;
}

// ── FunctionDeclaration · WithItView
export function WithItView({
  it: e
}) {
  let t = Helper_1222_Eq(e.url);
  return jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.review,
    children: [jsxRuntime.jsxs(`div`, {
      style: Assistant_1225_Q.review_head,
      children: [jsxRuntime.jsxs(`span`, {
        children: [`评审意见 · `, e.author, ` · `]
      }), t == null ? jsxRuntime.jsx(`span`, {
        children: e.where
      }) : jsxRuntime.jsx(`a`, {
        href: t,
        target: `_blank`,
        rel: `noreferrer`,
        children: e.where
      }), e.time != null && jsxRuntime.jsx(`span`, {
        style: Assistant_1225_Q.identity_time,
        children: Helper_1211_pq(new Date(e.time).toISOString())
      })]
    }), jsxRuntime.jsx(`div`, {
      style: Assistant_1225_Q.review_body,
      children: e.text
    })]
  });
}

// ── FunctionDeclaration · WithNameView6
export function WithNameView6({
  name: e,
  time: t,
  ask: n
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Assistant_1225_Q.identity,
    children: [jsxRuntime.jsx(`span`, {
      style: Assistant_1225_Q.identity_mark,
      children: jsxRuntime.jsx(Icon, {
        name: `sparkle`,
        size: 11
      })
    }), jsxRuntime.jsx(`span`, {
      style: Assistant_1225_Q.identity_name,
      children: e
    }), n && jsxRuntime.jsx(`span`, {
      style: Assistant_1225_Q.identity_ask,
      children: `在问你`
    }), t != null && jsxRuntime.jsx(`span`, {
      style: Assistant_1225_Q.identity_time,
      title: new Date(t).toLocaleString(),
      children: Helper_1211_pq(new Date(t).toISOString())
    })]
  });
}

// ── FunctionDeclaration · PetEyesView
export function PetEyesView({
  state: e,
  blink: t
}) {
  let n = e === `sleep` || e === `success`;
  if (!(n || t)) return null;
  let r = e === `success`;
  return jsxRuntime.jsxs(`svg`, {
    className: `sessionDae-pet-eyes`,
    viewBox: `0 0 100 100`,
    "aria-hidden": `true`,
    style: {
      zIndex: 4
    },
    children: [jsxRuntime.jsx(`defs`, {
      children: jsxRuntime.jsxs(`linearGradient`, {
        id: `sessionDae-pet-lid`,
        x1: `0`,
        y1: `0`,
        x2: `0`,
        y2: `1`,
        children: [jsxRuntime.jsx(`stop`, {
          offset: `0`,
          stopColor: Assistant_659_x7.eyelidTop
        }), jsxRuntime.jsx(`stop`, {
          offset: `1`,
          stopColor: Assistant_659_x7.eyelidBottom
        })]
      })
    }), Assistant_659_x7.eyes.map(e => {
      let t = e.y + e.h * .52,
        i = e.x - .2,
        a = e.x + e.w + .2,
        o = e.w * .42 * (r ? -1 : 1);
      return jsxRuntime.jsxs(`g`, {
        children: [jsxRuntime.jsx(`rect`, {
          x: e.x - .3,
          y: e.y - .3,
          width: e.w + .6,
          height: e.h + .6,
          rx: (e.w + .6) / 2,
          fill: `url(#sessionDae-pet-lid)`
        }), n ? jsxRuntime.jsx(`path`, {
          d: `M ${i} ${t - o} Q ${(i + a) / 2} ${t + o} ${a} ${t - o}`,
          fill: `none`,
          stroke: Assistant_659_x7.eyeInk,
          strokeWidth: 1.15,
          strokeLinecap: `round`
        }) : null]
      }, e.x);
    })]
  });
}

// ── FunctionDeclaration · WithChildrenView3
export function WithChildrenView3({
  children: e
}) {
  let t = Resize_2();
  React.useEffect(() => {
    document.body.style.height = OverlayRgb_Q;
    let e = document.getElementById(`root`);
    return e && (e.style.height = OverlayRgb_Q), () => {
      document.body.style.height = ``, e && (e.style.height = ``);
    };
  }, []);
  let n = (t === null ? null : {
    height: `${t.height}px`,
    transform: `translateY(${t.offset_top}px)`
  }) ?? {
    height: `100%`,
    transform: `none`
  };
  return jsxRuntime.jsx(`div`, {
    style: {
      position: `relative`,
      height: n.height,
      transform: n.transform,
      overflow: `hidden`,
      display: `flex`,
      flexDirection: `column`
    },
    children: e
  });
}

// ── FunctionDeclaration · OverlayRgbView2
export function OverlayRgbView2({
  open: e,
  on_open: t,
  on_close: n,
  width: r = 300,
  children: i
}) {
  let a = Math.min(340, Math.max(240, r)),
    o = React.useRef(null),
    [s, c] = React.useState(!1);
  return React.useEffect(() => {
    if (e) return;
    let n = null,
      r = e => {
        let t = e.touches[0].clientX;
        n = t < 24 ? t : null;
      },
      i = e => {
        let r = n;
        n = null, r !== null && function (e, t) {
          return e < 24 && t > 40;
        }(r, e.changedTouches[0].clientX - r) && t();
      };
    return document.addEventListener(`touchstart`, r, {
      passive: !0
    }), document.addEventListener(`touchend`, i, {
      passive: !0
    }), () => {
      document.removeEventListener(`touchstart`, r), document.removeEventListener(`touchend`, i);
    };
  }, [e, t]), React.useEffect(() => {
    if (!e) {
      c(!1);
      return;
    }
    let t = requestAnimationFrame(() => c(!0));
    return () => cancelAnimationFrame(t);
  }, [e]), e ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: {
        position: `fixed`,
        inset: 0,
        background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
        zIndex: 1e3
      },
      onClick: n
    }), jsxRuntime.jsx(`div`, {
      style: {
        position: `fixed`,
        left: 0,
        top: 0,
        bottom: 0,
        width: a,
        background: DESIGN_TOKENS.surface_pearl,
        transform: s ? `translateX(0)` : `translateX(-100%)`,
        transition: `transform 240ms ease-out`,
        display: `flex`,
        flexDirection: `column`,
        overflow: `hidden`,
        zIndex: 1001
      },
      onTouchStart: e => {
        o.current = e.touches[0].clientX;
      },
      onTouchEnd: e => {
        let t = o.current;
        t !== null && (o.current = null, e.changedTouches[0].clientX - t < -40 && n());
      },
      children: i
    })]
  }) : null;
}

// ── FunctionDeclaration · CloseView
export function CloseView({
  open: e,
  on_close: t,
  title: n,
  max_height: r = OverlayRgb_CQ,
  position_mode: i = `fixed`,
  children: a
}) {
  let [o, s] = React.useState(!1);
  if (React.useEffect(() => {
    if (!e) return;
    let t = requestAnimationFrame(() => s(!0));
    return () => cancelAnimationFrame(t);
  }, [e]), !e) return null;
  let c = i === `flow` ? {
      ...OverlayRgb_wQ.mask,
      position: `absolute`
    } : OverlayRgb_wQ.mask,
    l = i === `flow` ? {
      ...OverlayRgb_wQ.panel,
      position: `absolute`
    } : OverlayRgb_wQ.panel;
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: c,
      onClick: t
    }), jsxRuntime.jsxs(`div`, {
      style: {
        ...l,
        maxHeight: r,
        transform: o ? `translateY(0)` : `translateY(100%)`
      },
      children: [jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_wQ.head,
        children: [jsxRuntime.jsx(`div`, {
          style: OverlayRgb_wQ.title,
          children: n
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: OverlayRgb_wQ.close_button,
          onClick: t,
          "aria-label": `关闭`,
          children: jsxRuntime.jsx(Icon, {
            name: `close`,
            size: 16
          })
        })]
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb_wQ.content,
        children: a
      })]
    })]
  });
}

// ── FunctionDeclaration · WithStatusView
export function WithStatusView({
  status: e,
  model_name: t,
  ctx_usage: n
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Util_1341_t.root,
    children: [jsxRuntime.jsx(`span`, {
      style: {
        ...Util_1341_t.dot,
        background: e === `running` ? DESIGN_TOKENS.led_success : DESIGN_TOKENS.ink_muted_48
      }
    }), jsxRuntime.jsx(`span`, {
      style: Util_1341_t.model,
      children: t === `` ? StopError_nG[e] : t
    }), n == null ? null : jsxRuntime.jsx(`span`, {
      style: Util_1341_t.ctx,
      children: n
    })]
  });
}

// ── FunctionDeclaration · Component_1344
export function Component_1344() {
  return jsxRuntime.jsx(WithChildrenView, {
    children: jsxRuntime.jsx(WorkspaceBrandView, {})
  });
}

// ── FunctionDeclaration · PrimaryView
export function PrimaryView({
  source: e,
  label: t,
  on_open: n
}) {
  return jsxRuntime.jsxs(`button`, {
    type: `button`,
    "aria-label": `导入 ` + t + ` 会话`,
    title: `从 ` + t + ` 的本机记录自动扫描，导入后直接接着聊`,
    onClick: n,
    children: [e === `claude-code` ? jsxRuntime.jsx(`svg`, {
      className: `source-mark`,
      viewBox: `0 0 32 32`,
      "aria-hidden": `true`,
      children: jsxRuntime.jsx(`g`, {
        fill: `none`,
        stroke: `var(--sessionDae-primary)`,
        strokeWidth: `3.1`,
        strokeLinecap: `round`,
        children: jsxRuntime.jsx(`path`, {
          d: `M16 16 3 14.5M16 16 6.2 7.8M16 16 12 2.8M16 16 19.3 4.4M16 16 26 5.4M16 16 28 12.6M16 16 29.5 19.6M16 16 25.5 25M16 16 18.9 29.3M16 16 12.7 28.2M16 16 6.8 25.9M16 16 2.8 20`
        })
      })
    }) : jsxRuntime.jsx(`img`, {
      className: `source-mark`,
      src: codexLogoDataUrl,
      alt: ``
    }), jsxRuntime.jsx(`b`, {
      children: t
    }), jsxRuntime.jsx(`i`, {
      children: jsxRuntime.jsx(WithNameView, {
        name: `importFile`,
        size: 16
      })
    })]
  });
}

// ── FunctionDeclaration · GateCheckingSpinner
export function GateCheckingSpinner() {
  return jsxRuntime.jsxs(`div`, {
    style: GateCheckingSpin_m.page,
    role: `status`,
    "aria-live": `polite`,
    children: [jsxRuntime.jsx(`style`, {
      id: `sessionDae-gate-checking-spinner`,
      children: `@keyframes sessionDae-gate-checking-spin { to { transform: rotate(360deg); } } @media (prefers-reduced-motion: reduce) { .sessionDae-gate-checking-spinner { animation: none !important; } }`
    }), jsxRuntime.jsx(`div`, {
      style: GateCheckingSpin_m.title,
      children: `sessionDae`
    }), jsxRuntime.jsx(`div`, {
      className: `sessionDae-gate-checking-spinner`,
      style: GateCheckingSpin_m.spinner,
      "aria-hidden": `true`
    }), jsxRuntime.jsx(`div`, {
      style: GateCheckingSpin_m.note,
      children: `正在加载…`
    })]
  });
}

// ── VariableDeclaration · GateCheckingSpin_m, GateCheckingSpin_h, GateCheckingSpin_g
export var GateCheckingSpin_m = {
    page: {
      position: `fixed`,
      inset: 0,
      background: DESIGN_TOKENS.canvas_parchment,
      display: `flex`,
      flexDirection: `column`,
      alignItems: `center`,
      justifyContent: `center`,
      gap: 14
    },
    title: {
      fontSize: 18,
      fontWeight: 600,
      letterSpacing: `0.2px`,
      color: DESIGN_TOKENS.ink
    },
    spinner: {
      width: 22,
      height: 22,
      borderRadius: `50%`,
      border: `2px solid ${DESIGN_TOKENS.hairline}`,
      borderTopColor: DESIGN_TOKENS.primary,
      animation: `sessionDae-gate-checking-spin 0.8s linear infinite`
    },
    note: {
      fontSize: 13,
      color: DESIGN_TOKENS.ink_muted_48
    }
  },
  GateCheckingSpin_h = class extends React.Component {
    constructor(e) {
      super(e), this.state = {
        has_error_: !1,
        error_message_: ``
      };
    }
    static getDerivedStateFromError(e) {
      return {
        has_error_: !0,
        error_message_: e.message || `Unknown error`
      };
    }
    componentDidCatch(e, t) {
      console.error(`[ErrorBoundary]`, e, t.componentStack);
    }
    HandleReload = () => {
      window.location.reload();
    };
    render() {
      return this.state.has_error_ ? jsxRuntime.jsx(`div`, {
        style: GateCheckingSpin_g.root,
        children: jsxRuntime.jsxs(`div`, {
          style: GateCheckingSpin_g.card,
          children: [jsxRuntime.jsx(`div`, {
            style: GateCheckingSpin_g.icon,
            children: `!`
          }), jsxRuntime.jsx(`h2`, {
            style: GateCheckingSpin_g.title,
            children: `Something went wrong`
          }), jsxRuntime.jsx(`p`, {
            style: GateCheckingSpin_g.message,
            children: this.state.error_message_
          }), jsxRuntime.jsx(`button`, {
            style: GateCheckingSpin_g.btn,
            onClick: this.HandleReload,
            children: `Reload Page`
          })]
        })
      }) : this.props.children;
    }
  },
  GateCheckingSpin_g = {
    root: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      height: `100vh`,
      background: DESIGN_TOKENS.surface_pearl,
      color: DESIGN_TOKENS.ink,
      fontFamily: `-apple-system, BlinkMacSystemFont, sans-serif`
    },
    card: {
      textAlign: `center`,
      padding: 40,
      background: DESIGN_TOKENS.surface_pearl,
      border: `none`,
      borderRadius: 14,
      maxWidth: 440,
      boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.1)`
    },
    icon: {
      width: 48,
      height: 48,
      margin: `0 auto 16px`,
      borderRadius: `50%`,
      background: `rgba(var(--sessionDae-error-rgb), 0.06)`,
      border: `2px solid ${DESIGN_TOKENS.error}`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      fontSize: 24,
      fontWeight: 700,
      color: DESIGN_TOKENS.error
    },
    title: {
      fontSize: 18,
      fontWeight: 600,
      margin: `0 0 8px`,
      color: DESIGN_TOKENS.ink
    },
    message: {
      fontSize: 13,
      color: DESIGN_TOKENS.ink_muted_48,
      margin: `0 0 20px`,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      wordBreak: `break-word`
    },
    btn: {
      padding: `10px 24px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 14,
      fontWeight: 400,
      cursor: `pointer`
    }
  };

// ── FunctionDeclaration · RetryView
export function RetryView({
  toast: e,
  on_dismiss: t
}) {
  let n = e.kind === `success`;
  return jsxRuntime.jsxs(`div`, {
    style: {
      ...OverlayRgb_v.card,
      borderColor: n ? DESIGN_TOKENS.success : DESIGN_TOKENS.error
    },
    role: `status`,
    children: [jsxRuntime.jsx(`span`, {
      style: OverlayRgb_v.icon,
      "aria-hidden": `true`,
      children: jsxRuntime.jsx(Icon, {
        name: n ? `check` : `alert`,
        size: 13
      })
    }), jsxRuntime.jsx(`span`, {
      style: OverlayRgb_v.message,
      children: e.message
    }), e.link && jsxRuntime.jsx(`a`, {
      style: OverlayRgb_v.link,
      href: e.link.url,
      target: `_blank`,
      rel: `noopener noreferrer`,
      onClick: t => {
        e.link.on_click && (t.preventDefault(), e.link.on_click());
      },
      children: e.link.label
    }), e.on_retry && jsxRuntime.jsx(`button`, {
      style: OverlayRgb_v.retry_btn,
      className: `sessionDae-btn`,
      onClick: () => {
        t(), e.on_retry?.();
      },
      children: `重试`
    }), jsxRuntime.jsx(`button`, {
      style: OverlayRgb_v.close_btn,
      className: `sessionDae-btn`,
      onClick: t,
      "aria-label": `dismiss notification`,
      children: `×`
    })]
  });
}
