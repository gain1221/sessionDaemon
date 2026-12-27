// sessionDae/client/src/modules/dialogs/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：dialogs — 交互对话框：tui_dialog 的选择/多选/表单/提问渲染与 dialog-respond 响应。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { PurpleRgb_J } from "../shared/part-6.ts";
import { DialogDraft2, Helper_229_bc } from "../composer/part-1.ts";
import { Input7 } from "../composer/part-5.ts";
import { Icon } from "../icons/part-1.ts";
import { WithFilePathView } from "../icons/part-2.ts";
import { WithChildrenView2, WithKindView3 } from "../icons/part-3.ts";
import { Helper_227_vc, Helper_228_yc, Helper_296_tf, Helper_368_ug, Set_Util_300_lf, Set_Util_300_uf, Util_300_cf, Util_300_lf, Util_300_uf } from "../shared/part-1.ts";
import { Util_520_n3 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_823_bO, Helper_832_nk, Helper_833_rk, Helper_834_ik } from "../shared/part-3.ts";
import { Helper_1106_cH, Helper_1110_fH, Helper_1123_rU, Helper_1126_oU, Helper_1127_sU, Send_2, Util_1124_iU } from "../shared/part-4.ts";
import { CreateStore_, useConnectionStore } from "../store/part-1.ts";
import { Helper_835_ak } from "../transcript/part-1.ts";
import { DialogStyles, Transcript_1120_EH, Transcript_1120_eU, Transcript_1122_nU, Transcript_1128_cU } from "../transcript/part-4.ts";

// ── FunctionDeclaration · Helper_226_c
export function Helper_226_c(e) {
  return JSON.stringify({
    options: e.options ?? null,
    multi_select: e.multi_select ?? null,
    question_index: e.question_index ?? null
  });
}

// ── VariableDeclaration · useDialogStore, Dialogs_230_Sc, Dialogs_230_Cc, Dialogs_230_wc
export var useDialogStore = CreateStore_()(e => ({
    dialogs_: new Map(),
    ApplyDialogEvent(t, n, r) {
      if (n.type !== `tui_dialog`) return;
      let i = n.content ?? {};
      if (i.status === `open`) {
        let n = i.request_id;
        if (typeof n != `string` || !n) return;
        let a = function (e) {
            return {
              title: e.title,
              body: e.body,
              options: e.options,
              multi_select: e.multi_select,
              selected_values: e.selected_values,
              semantic_respond: e.semantic_respond,
              question_index: e.question_index,
              form: e.form,
              detail: e.detail
            };
          }(i),
          o = Helper_226_c(a),
          s = DialogDraft2.Get(t),
          c = Array.isArray(a.options) ? a.options.length : 0;
        e(e => {
          let l = e.dialogs_.get(t),
            u = l?.open === void 0 && s !== null && s.rid === n && s.view_key === o,
            d = u ? (s?.selections ?? []).filter(e => e < c) : [],
            f = l?.open === void 0 || l.open.request_id !== n || Helper_226_c(l.open.payload) !== o,
            p = f ? void 0 : l?.pending_since,
            m = f ? void 0 : l?.pending_request,
            h = f ? void 0 : l?.pending_attempt,
            g = f ? void 0 : l?.touched,
            _ = f ? void 0 : l?.other_input,
            v = u ? d : !f && (p !== void 0 || g === !0) ? l?.selections ?? [] : Helper_227_vc(a),
            y = {
              open: {
                request_id: n,
                kind: typeof i.kind == `string` ? i.kind : ``,
                payload: a
              },
              active: r && Helper_228_yc(i),
              selections: v,
              ...(u ? {
                touched: !0,
                other_input: s?.other_input ?? ``
              } : g === void 0 ? {} : {
                touched: g
              }),
              ...(u || _ === void 0 ? {} : {
                other_input: _
              }),
              ...(p === void 0 ? {} : {
                pending_since: p
              }),
              ...(m === void 0 ? {} : {
                pending_request: m
              }),
              ...(h === void 0 ? {} : {
                pending_attempt: h
              })
            };
          return {
            dialogs_: new Map(e.dialogs_).set(t, y)
          };
        });
      } else if (i.status === `closed`) {
        let n = i.request_id;
        if (typeof n != `string` || n.length === 0) return;
        e(e => {
          let r = e.dialogs_.get(t);
          if (r?.open === void 0 || r.open.request_id !== n) return e;
          let i = new Map(e.dialogs_);
          return i.delete(t), {
            dialogs_: i
          };
        });
        let r = DialogDraft2.Get(t);
        r !== null && r.rid === n && DialogDraft2.Clear(t);
      }
    },
    ApplyDialogState(t, n) {
      e(e => {
        let r = e.dialogs_.get(t);
        if (!r?.open || !r.active) return e;
        let i = n !== null && n === r.open.request_id,
          a = new Map(e.dialogs_);
        return a.set(t, {
          ...r,
          ...(i ? {} : {
            active: !1
          }),
          pending_request: void 0,
          pending_since: void 0,
          pending_attempt: void 0
        }), {
          dialogs_: a
        };
      });
    },
    ClearDialog(t) {
      e(e => {
        if (!e.dialogs_.has(t)) return e;
        let n = new Map(e.dialogs_);
        return n.delete(t), {
          dialogs_: n
        };
      }), DialogDraft2.Clear(t);
    },
    ToggleDialogSelection(t, n) {
      let r;
      e(e => {
        let i = e.dialogs_.get(t);
        if (!i?.open || i.open.payload.multi_select !== !0) return e;
        let a = Array.isArray(i.open.payload.options) ? i.open.payload.options : [];
        if (!Number.isInteger(n) || n < 0 || n >= a.length) return e;
        let o = i.selections ?? [],
          s = o.includes(n) ? o.filter(e => e !== n) : [...o, n].sort((e, t) => e - t);
        return r = {
          ...i,
          selections: s,
          touched: !0
        }, {
          dialogs_: new Map(e.dialogs_).set(t, r)
        };
      }), r !== void 0 && Helper_229_bc(t, r);
    },
    SetDialogOtherInput(t, n) {
      let r;
      e(e => {
        let i = e.dialogs_.get(t);
        return i?.open ? (r = {
          ...i,
          other_input: n
        }, {
          dialogs_: new Map(e.dialogs_).set(t, r)
        }) : e;
      }), r !== void 0 && Helper_229_bc(t, r);
    },
    MarkDialogPending(t, n) {
      let r = !1;
      e(e => {
        let i = e.dialogs_.get(t);
        return !i?.open || !i.active ? e : (r = !0, {
          dialogs_: new Map(e.dialogs_).set(t, {
            ...i,
            pending_request: {
              ...n
            },
            pending_since: Date.now(),
            pending_attempt: 0,
            touched: !1
          })
        });
      }), r && DialogDraft2.Clear(t);
    },
    ClearAll() {
      DialogDraft2.ClearAll(), e({
        dialogs_: new Map()
      });
    }
  })),
  Dialogs_230_Sc = new Set([`queued`, `delivered`, `failed`]),
  Dialogs_230_Cc = 45e3,
  Dialogs_230_wc = new Map();

// ── FunctionDeclaration · Helper_231_Tc
export function Helper_231_Tc(e) {
  let t = Dialogs_230_wc.get(e);
  t != null && (clearTimeout(t), Dialogs_230_wc.delete(e));
}

// ── FunctionDeclaration · Helper_301_df
function Helper_301_df() {
  typeof document < `u` && (document.title = function (e, t, n) {
    return function (e, t) {
      return t === null || t.count <= 0 ? e : t.longest_ms === null ? `(${t.count}) 等待回答 · ${e}` : `(${t.count}) 等待回答 ${Helper_296_tf(t.longest_ms)} · ${e}`;
    }(``, t) + function (e, t) {
      return t > 0 ? `(${t}) ${e}` : e;
    }(e, n);
  }(Util_300_cf, Util_300_lf, Util_300_uf));
}

// ── FunctionDeclaration · Helper_302_ff
export function Helper_302_ff(e) {
  Set_Util_300_lf(e != null && e.count > 0 ? e : null), Helper_301_df();
}

// ── FunctionDeclaration · Helper_303_pf
export function Helper_303_pf(e) {
  Set_Util_300_uf(e > 0 ? Math.floor(e) : 0), Helper_301_df();
}

// ── FunctionDeclaration · StopTask_
export function StopTask_(e, t, n, r, i) {
  return i ? `等待回答` : e === `stopped` ? t ? `异常退出（` + t + `）` : `已停止` : e === `error` ? `出错` : e === `suspended` ? `节能中` : e === `running` ? `运行中` : n > 0 ? `后台任务运行中` : r > 0 ? `有待执行的定时任务` : e === `idle` ? `空闲` : `已启动`;
}

// ── FunctionDeclaration · AuqWaitPillView
export function AuqWaitPillView({
  wait: e
}) {
  let t = e?.tier ?? `calm`,
    n = t === `overdue` ? DESIGN_TOKENS.error : Util_520_n3,
    r = t === `overdue` ? DESIGN_TOKENS.error : DESIGN_TOKENS.warning,
    i = e === null ? `等待回答` : `等待回答 ${Helper_296_tf(e.elapsed_ms)}`,
    a = e === null ? `等待你的回答:点开会话即可回答` : `等待你的回答 ${Helper_296_tf(e.elapsed_ms)}:点开会话即可回答`;
  return jsxRuntime.jsxs(`span`, {
    className: `sessionDae-auq-wait-pill`,
    style: {
      ...PurpleRgb_J.auq_wait_pill,
      background: Helper_368_ug(n, t === `warn` ? .16 : .1),
      border: `1px solid ${Helper_368_ug(n, t === `calm` ? .42 : .6)}`,
      color: r
    },
    title: a,
    children: [jsxRuntime.jsx(`span`, {
      className: `sessionDae-auq-wait-dot`,
      style: {
        background: n
      }
    }), i]
  });
}

// ── FunctionDeclaration · Helper_828_TO
export function Helper_828_TO(e, t, n, r, i, a) {
  if (typeof e.content == `string`) return null;
  let o = `rec:${e.id}`,
    s = Helper_823_bO(e);
  switch (e.type) {
    case `tui_dialog`:
    case `todo_update`:
    case `queue_state`:
      return null;
    case `user_message`:
      {
        let t = e.content?.input_id;
        if (typeof t == `string` && t !== `` && a.has(t)) return null;
      }
      return {
        kind: `user`,
        key: o,
        text: e.content?.text ?? ``,
        truncated: s,
        time: e.time
      };
    case `error`:
      return {
        kind: `error`,
        key: o,
        message: e.content?.error?.message ?? ``,
        code: e.content?.error?.code,
        truncated: s,
        time: e.time
      };
    case `task_started`:
    case `task_progress`:
    case `task_notification`:
    case `task_end`:
      {
        let i = e.content?.task_id;
        if (typeof i == `string` && n.suppressed_.has(i) || e.type === `task_notification` && e.content?.task_id != null && t.has(e.content.task_id)) return null;
        let a = e.type === `task_started` ? `started` : e.type === `task_progress` ? `progress` : e.type === `task_end` ? `end` : `notification`,
          c = e.content?.description;
        return {
          kind: `task`,
          key: o,
          taskKind: a,
          label: (typeof c == `string` && c !== `` ? c : typeof i == `string` ? r.get(i) : void 0) ?? i ?? ``,
          usage: e.content?.usage,
          truncated: s,
          time: e.time,
          ...(e.agent_id == null ? {} : {
            agent_id: e.agent_id
          }),
          ...(typeof i == `string` && n.backgrounded_.has(i) ? {
            shell_task: !0
          } : {}),
          ...(e.type === `task_end` && e.content?.status != null ? {
            status: e.content.status
          } : {})
        };
      }
    default:
      if (Helper_834_ik(e) || Helper_833_rk(e) || i && Helper_832_nk(e)) return null;
      let c = Helper_835_ak(e);
      return c === null ? {
        kind: `system`,
        key: o,
        text: e.content?.text ?? ``,
        truncated: s,
        time: e.time
      } : {
        kind: `system`,
        key: o,
        text: e.content?.text ?? ``,
        truncated: s,
        time: e.time,
        local_command: c
      };
  }
}

// ── FunctionDeclaration · Helper_1107_lH
function Helper_1107_lH(e) {
  let t = e.detail;
  if (typeof t != `object` || !t) return null;
  let n = t.tool_input;
  if (typeof n != `object` || !n) return null;
  let r = n.questions;
  if (!Array.isArray(r) || r.length === 0) return null;
  let i = e.options;
  if (!Array.isArray(i) || i.length === 0) return null;
  let a = i.map(e => typeof e?.label == `string` ? e.label : ``),
    o = e.question_index,
    s = typeof o == `number` && Number.isInteger(o) && o >= 0 && o < r.length ? o : null,
    c = null,
    l = null,
    u = !1,
    d = !1;
  for (let e = 0; e < r.length; e++) {
    let t = r[e];
    if (typeof t != `object` || !t) continue;
    let n = t;
    Helper_1106_cH(n.options, a, 0) ? (c === null && (c = {
      index: e,
      entry: n
    }), e === s && (u = !0)) : Helper_1106_cH(n.options, a, 1) && (l === null && (l = {
      index: e,
      entry: n
    }), e === s && (d = !0));
  }
  return u && s !== null ? {
    index: s,
    entry: r[s]
  } : c === null ? d && s !== null ? {
    index: s,
    entry: r[s]
  } : l === null ? null : l : c;
}

// ── FunctionDeclaration · Helper_1108_uH
function Helper_1108_uH(e) {
  let t = Helper_1107_lH(e);
  if (t === null) return null;
  let n = t.entry.question;
  return typeof n != `string` || n.length === 0 ? null : n;
}

// ── FunctionDeclaration · Helper_1109_dH
function Helper_1109_dH(e) {
  let t = Helper_1107_lH(e);
  if (t === null) return null;
  let n = t.entry.header;
  return typeof n == `string` && n.length > 0 ? n : null;
}

// ── VariableDeclaration · CommandPermission_pH, DialogRespondContext, DialogSelectionContext, DialogPendingContext
export var CommandPermission_pH = new Map([[`command-dialog`, `命令`], [`tool-permission`, `权限请求`], [`elicitation`, `表单`]]),
  DialogRespondContext = React.createContext(() => {}),
  DialogSelectionContext = React.createContext({
    selections: [],
    pending_label: void 0,
    other_input: void 0,
    SetOtherInput_: e => {},
    Toggle_: e => {},
    Confirm_: () => {}
  }),
  DialogPendingContext = React.createContext(!1);

// ── FunctionDeclaration · DialogRespondView
export function DialogRespondView({
  session_id: e,
  request_id: t,
  kind: n,
  payload: r,
  children: i,
  on_active_change: a,
  mobile: o = !1
}) {
  let s = React.useRef(a);
  s.current = a;
  let [c, l] = React.useState(!1),
    d = React.useRef(!1),
    f = React.useRef(null);
  React.useEffect(() => (d.current = !1, l(!1), () => {
    f.current !== null && clearTimeout(f.current);
  }), [t, r]);
  let m = useDialogStore(t => t.dialogs_.get(e)),
    h = useConnectionStore(e => e.status),
    g = m?.pending_since === void 0 ? void 0 : h === `connected` ? `提交中…` : `等待连接…`;
  React.useEffect(() => (s.current?.(!0), () => s.current?.(!1)), []);
  function _(i) {
    d.current || (d.current = !0, l(!0), f.current !== null && clearTimeout(f.current), f.current = setTimeout(() => {
      f.current = null, d.current = !1, l(!1);
    }, 500), useConnectionStore.getState().Send({
      type: `dialog-respond`,
      session_id: e,
      request_id: t,
      response: i
    }), r.semantic_respond === !0 && (i.kind === `select` || i.kind === `select-multi`) && useDialogStore.getState().MarkDialogPending(e, {
      rid: t,
      kind: n,
      question_index: r.question_index,
      response: i
    }));
  }
  let v = {
      selections: m?.selections ?? [],
      other_input: m?.other_input,
      pending_label: g,
      Toggle_: t => useDialogStore.getState().ToggleDialogSelection(e, t),
      SetOtherInput_: t => useDialogStore.getState().SetDialogOtherInput(e, t),
      Confirm_: () => {
        let t = useDialogStore.getState().dialogs_.get(e);
        if (r.semantic_respond === !0) {
          let e = t?.open?.payload?.options ?? [],
            n = t?.other_input;
          _({
            kind: `select-multi`,
            indexes: t?.selections ?? [],
            values: (t?.selections ?? []).map(t => e[t]?.label ?? ``),
            question_index: r.question_index,
            ...(typeof n == `string` && n.length > 0 ? {
              input: n
            } : {})
          });
        } else _({
          kind: `select-multi`,
          indexes: t?.selections ?? [],
          selected_values: t?.open?.payload?.selected_values
        });
      }
    },
    y = function (e) {
      let t = Helper_1107_lH(e);
      return t === null ? null : t.index;
    }(r),
    b = Helper_1110_fH(r),
    x = y !== null && b > 1 ? `${y + 1} / ${b}` : null,
    S = Helper_1108_uH(r) !== null,
    C = S ? Helper_1109_dH(r) : null,
    w = r.detail ?? {},
    T = typeof w.tool_name == `string` ? w.tool_name : ``,
    E = S ? r.multi_select === !0 ? `可多选` : `单选` : T;
  return jsxRuntime.jsx(DialogRespondContext.Provider, {
    value: _,
    children: jsxRuntime.jsx(DialogSelectionContext.Provider, {
      value: v,
      children: jsxRuntime.jsx(DialogPendingContext.Provider, {
        value: o,
        children: jsxRuntime.jsxs(`div`, {
          role: `dialog`,
          style: {
            ...DialogStyles.card,
            ...(o ? DialogStyles.card_mobile : {})
          },
          onKeyDown: function (e) {
            e.nativeEvent.isComposing || e.key === `Escape` && n !== `elicitation` && (e.stopPropagation(), _({
              kind: `abort`
            }));
          },
          children: [jsxRuntime.jsxs(`div`, {
            style: {
              ...DialogStyles.header,
              ...(o ? DialogStyles.header_mobile : {})
            },
            children: [jsxRuntime.jsx(`span`, {
              style: DialogStyles.chip,
              children: S ? C ?? `提问` : CommandPermission_pH.get(n) ?? n
            }), E !== `` && jsxRuntime.jsx(`span`, {
              style: {
                ...DialogStyles.badge,
                ...(S && r.multi_select === !0 ? DialogStyles.badge_accent : {})
              },
              children: E
            }), jsxRuntime.jsx(`span`, {
              style: DialogStyles.spacer
            }), x !== null && y !== null && jsxRuntime.jsxs(`span`, {
              style: DialogStyles.step,
              children: [jsxRuntime.jsx(`span`, {
                children: x
              }), jsxRuntime.jsx(`span`, {
                style: DialogStyles.segs,
                children: Array.from({
                  length: Math.min(b, 8)
                }, (e, t) => jsxRuntime.jsx(`i`, {
                  style: {
                    ...DialogStyles.seg,
                    ...(t < y ? DialogStyles.seg_done : {}),
                    ...(t === y ? DialogStyles.seg_on : {})
                  }
                }, t))
              })]
            }), n !== `elicitation` && jsxRuntime.jsx(`button`, {
              type: `button`,
              style: {
                ...DialogStyles.cancel_button,
                ...(o ? DialogStyles.cancel_button_mobile : {})
              },
              onClick: function () {
                _({
                  kind: `abort`
                });
              },
              "aria-label": `取消`,
              title: `取消`,
              children: jsxRuntime.jsx(Icon, {
                name: `close`,
                size: 13
              })
            })]
          }), jsxRuntime.jsx(`div`, {
            style: {
              ...DialogStyles.body,
              ...(o ? DialogStyles.body_mobile : {})
            },
            children: i
          })]
        })
      })
    })
  });
}

// ── FunctionDeclaration · Input8
function Input8({
  options: e,
  semantic: t = !1,
  question_index: n
}) {
  let r = React.useContext(DialogRespondContext),
    i = React.useContext(DialogSelectionContext),
    a = React.useContext(DialogPendingContext),
    o = e.findIndex(e => e.input),
    s = o === -1 ? null : e[o],
    [c, l] = React.useState(() => {
      let e = i.other_input;
      return typeof e == `string` ? e : typeof s?.input?.initialValue == `string` ? s.input.initialValue : ``;
    }),
    [d, f] = React.useState(null),
    m = t && s?.input?.optional === !0,
    [h, g] = React.useState(e);
  h !== e && (g(e), l(typeof s?.input?.initialValue == `string` ? s.input.initialValue : ``), f(null));
  function _() {
    (i.other_input ?? ``).trim().length > 0 ? function () {
      let e = i.other_input ?? ``;
      e.length !== 0 && s !== null && r({
        kind: `select`,
        index: o,
        values: [s.value],
        input: e,
        question_index: n
      });
    }() : s !== null && r({
      kind: `select`,
      index: o,
      values: [s.value],
      question_index: n
    });
  }
  function v() {
    c.length !== 0 && s !== null && r(t ? {
      kind: `select`,
      index: o,
      values: [s.value],
      input: c,
      question_index: n
    } : {
      kind: `select`,
      index: o,
      input: c
    });
  }
  let y = i.other_input ?? ``,
    b = y.trim().length > 0;
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: Transcript_1120_EH.options_scroll,
      children: e.map((e, i) => {
        if (e.input) return null;
        let o = d === i;
        return jsxRuntime.jsxs(`button`, {
          type: `button`,
          style: {
            ...Transcript_1120_EH.option,
            ...(o ? Transcript_1120_EH.option_selected : {}),
            ...(a ? Transcript_1120_EH.option_mobile : {})
          },
          onClick: () => function (e, i) {
            f(e), r(t ? {
              kind: `select`,
              index: e,
              values: [i.label],
              question_index: n
            } : {
              kind: `select`,
              index: e
            });
          }(i, e),
          children: [jsxRuntime.jsx(`span`, {
            style: {
              ...Transcript_1120_EH.indicator,
              ...(o ? Transcript_1120_EH.indicator_on : {})
            },
            children: jsxRuntime.jsx(`span`, {
              style: {
                ...Transcript_1120_EH.indicator_dot,
                ...(o ? Transcript_1120_EH.indicator_dot_on : {})
              }
            })
          }), jsxRuntime.jsxs(`span`, {
            style: Transcript_1120_EH.option_text,
            children: [jsxRuntime.jsx(`span`, {
              style: Transcript_1120_EH.option_label,
              children: e.label
            }), e.description !== void 0 && jsxRuntime.jsx(`span`, {
              style: Transcript_1120_EH.option_desc,
              children: e.description
            })]
          })]
        }, i);
      })
    }), s !== null && jsxRuntime.jsx(WithChildrenView2, {
      children: m ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsx(`div`, {
          style: Transcript_1120_EH.escape_hint,
          children: `都不是？写下你的回答（可选）`
        }), jsxRuntime.jsxs(`div`, {
          style: {
            ...Transcript_1120_EH.action_row,
            ...(a ? Transcript_1120_EH.action_row_mobile : {})
          },
          children: [jsxRuntime.jsx(`input`, {
            type: `text`,
            style: {
              ...Transcript_1120_EH.note_box,
              ...(a ? Transcript_1120_EH.note_box_mobile : {})
            },
            value: y,
            placeholder: `说说你实际想要什么…`,
            spellCheck: !1,
            onChange: e => i.SetOtherInput_(e.target.value),
            onKeyDown: e => {
              e.nativeEvent.isComposing || e.key === `Enter` && (e.preventDefault(), _());
            }
          }), jsxRuntime.jsx(`button`, {
            type: `button`,
            "aria-label": `${Send_2(y)}：${s.label}`,
            style: {
              ...Transcript_1120_EH.escape_action,
              ...(b ? Transcript_1120_EH.escape_action_send : {}),
              ...(a ? Transcript_1120_EH.submit_button_mobile : {})
            },
            onClick: _,
            children: Send_2(y)
          })]
        })]
      }) : jsxRuntime.jsxs(`div`, {
        style: {
          ...Transcript_1120_EH.action_row,
          ...(a ? Transcript_1120_EH.action_row_mobile : {})
        },
        children: [jsxRuntime.jsx(`span`, {
          style: Transcript_1120_EH.option_label,
          children: s.label
        }), jsxRuntime.jsx(`input`, {
          type: `text`,
          style: {
            ...Transcript_1120_EH.note_box,
            ...(a ? Transcript_1120_EH.note_box_mobile : {})
          },
          value: c,
          placeholder: `说说你实际想要什么…`,
          spellCheck: !1,
          onChange: e => {
            l(e.target.value), t && i.SetOtherInput_(e.target.value);
          },
          onKeyDown: e => {
            e.nativeEvent.isComposing || e.key === `Enter` && (e.preventDefault(), v());
          }
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          style: {
            ...Transcript_1120_EH.submit_button,
            ...(a ? Transcript_1120_EH.submit_button_mobile : {}),
            ...(c.length === 0 ? Transcript_1120_EH.submit_disabled : {})
          },
          disabled: c.length === 0,
          onClick: v,
          children: `提交`
        })]
      })
    })]
  });
}

// ── FunctionDeclaration · WithKindView
function WithKindView({
  kind: e,
  payload: t
}) {
  let n = t.options ?? Transcript_1120_eU,
    r = t.semantic_respond === !0;
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1122_nU.body,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1122_nU.head,
      children: [t.title !== void 0 && jsxRuntime.jsx(`div`, {
        style: Transcript_1122_nU.title,
        children: t.title
      }), t.body !== void 0 && jsxRuntime.jsx(`div`, {
        style: Transcript_1122_nU.text,
        children: t.body
      })]
    }), t.multi_select === !0 ? jsxRuntime.jsx(Input7, {
      options: n,
      semantic: r
    }) : jsxRuntime.jsx(Input8, {
      options: n,
      semantic: r,
      question_index: t.question_index
    })]
  });
}

// ── FunctionDeclaration · WithKindView2
function WithKindView2({
  kind: e,
  payload: t
}) {
  let n = t.detail ?? {},
    r = t.options ?? Util_1124_iU,
    i = t.semantic_respond === !0,
    a = Helper_1108_uH(t),
    o = Helper_1127_sU(n.tool_input),
    s = Helper_1123_rU(t),
    c = o === null && a === null && s === null ? function (e) {
      let t = e.detail ?? {};
      return typeof t.toolInputSummary == `string` ? t.toolInputSummary : ``;
    }(t) : ``;
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1128_cU.body,
    "data-tool-use-id": typeof n.toolUseID == `string` ? n.toolUseID : void 0,
    children: [jsxRuntime.jsxs(`div`, {
      style: Transcript_1128_cU.head,
      children: [t.title ? jsxRuntime.jsx(`div`, {
        style: Transcript_1128_cU.title,
        children: t.title
      }) : null, a === null ? jsxRuntime.jsx(`div`, {
        style: Transcript_1128_cU.text,
        children: Helper_1126_oU(t, null)
      }) : jsxRuntime.jsx(`div`, {
        style: Transcript_1128_cU.question,
        children: a
      }), s !== null && o === null && jsxRuntime.jsx(`div`, {
        style: Transcript_1128_cU.plan,
        children: s
      }), o === null ? c !== `` && jsxRuntime.jsx(`div`, {
        style: Transcript_1128_cU.summary,
        children: c
      }) : jsxRuntime.jsx(WithFilePathView, {
        filePath: o.filePath,
        oldText: o.oldText,
        newText: o.newText
      })]
    }), t.multi_select === !0 ? jsxRuntime.jsx(Input7, {
      options: r,
      semantic: i
    }) : jsxRuntime.jsx(Input8, {
      options: r,
      semantic: i,
      question_index: t.question_index
    })]
  });
}

// ── FunctionDeclaration · Component_1174
export function Component_1174(e) {
  return e.kind === `tool-permission` || e.kind === `sandbox-permission` || e.kind === `worker-sandbox-permission` ? jsxRuntime.jsx(WithKindView2, {
    kind: e.kind,
    payload: e.payload
  }) : e.kind === `elicitation` ? jsxRuntime.jsx(WithKindView3, {
    kind: e.kind,
    payload: e.payload
  }) : jsxRuntime.jsx(WithKindView, {
    kind: e.kind,
    payload: e.payload
  });
}

// ── FunctionDeclaration · Helper_1358_C
export function Helper_1358_C(e, t) {
  let n = t.response;
  if (e.open?.payload.semantic_respond !== !0 || n.kind !== `select` && n.kind !== `select-multi`) return n;
  let r = n.kind === `select-multi` && e.touched === !0;
  if (!r && n.input === void 0) return n;
  let i = e.other_input,
    a = n.input !== void 0 && typeof i == `string` && i.length > 0 ? i : n.input !== void 0 && i === `` ? void 0 : n.input;
  if (n.kind === `select-multi` && r) {
    let n = Array.isArray(e.open.payload.options) ? e.open.payload.options : [],
      r = [...(e.selections ?? [])].sort((e, t) => e - t);
    return {
      kind: `select-multi`,
      indexes: r,
      values: r.map(e => n[e]?.label).filter(e => typeof e == `string`),
      ...(a === void 0 ? {} : {
        input: a
      }),
      ...(t.question_index === void 0 ? {} : {
        question_index: t.question_index
      })
    };
  }
  return n.kind === `select-multi` ? {
    kind: `select-multi`,
    indexes: n.indexes,
    values: n.values ?? [],
    ...(a === void 0 ? {} : {
      input: a
    }),
    ...(n.question_index === void 0 ? {} : {
      question_index: n.question_index
    })
  } : {
    kind: `select`,
    index: n.index,
    ...(n.values === void 0 ? {} : {
      values: n.values
    }),
    ...(a === void 0 ? {} : {
      input: a
    }),
    ...(n.question_index === void 0 ? {} : {
      question_index: n.question_index
    })
  };
}
