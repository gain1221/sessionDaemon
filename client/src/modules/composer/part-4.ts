// sessionDae/client/src/modules/composer/part-4.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：composer — 输入与提交：输入框、附件条、模型/推理强度/权限选择器、上下文与 Token 用量表、提交控制与中断。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { RestoreApplied_fv, SendInput_Sv, SendInput_bv, SendInput_xv, useUploadStore } from "./part-1.ts";
import { FileRemoveView } from "./part-2.ts";
import { Send_ } from "../feedback/part-1.ts";
import { Icon, WithNameView } from "../icons/part-1.ts";
import { SendCloseView, SidebarView } from "../icons/part-2.ts";
import { Helper_484_h2 } from "../nodes/part-1.ts";
import { useInterruptStore } from "../protocol/part-1.ts";
import { useUiPrefsStore, useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { Helper_156_ba, Helper_157_xa, Helper_158_Sa, Helper_162_Ea, Helper_33_ae, Helper_372_mg, Helper_375_g, Helper_376_vg, RandomUuid_, Util_155_va } from "../shared/part-1.ts";
import { Util_435_S0 } from "../shared/part-2.ts";
import { Helper_712_gC, Helper_723_Z, Helper_769_rE, Helper_770_iE, Util_767_eE, Util_811_rO } from "../shared/part-3.ts";
import { Helper_1063_aB, Helper_1067_lB, Helper_1068_uB } from "../shared/part-4.ts";
import { Helper_485_g2, Helper_487_v2, useConnectionStore } from "../store/part-1.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { MessageClamp_oA, MessageClamp_pN, SideChat_ } from "../transcript/part-2.ts";
import { Transcript_1072_B, Transcript_1072_CB, Transcript_1072_SB, Transcript_1072_bB, Transcript_1072_gB, Transcript_1072_vB, Transcript_1072_xB, Transcript_1072_yB } from "../transcript/part-3.ts";

// ── FunctionDeclaration · InputChevronView
export function InputChevronView({
  onSideAsk: e,
  onOpenSide: t,
  sideStatus: n,
  nestedSide: r,
  prepareText: i,
  session_id: a,
  commands: o,
  turn_running: s,
  draft_version: c,
  interrupt_phase: l,
  interrupt_feedback: d,
  btw_state: f,
  inject_ref: m,
  input_el_ref: h,
  prompt_as_button: g,
  on_prompt_hover: _,
  on_focus_change: y,
  mobile: b,
  can_submit: x,
  on_submit_blocked: S,
  model_id: C,
  on_upload_batch_: w,
  open_commands: T,
  attachments: E,
  fileAliases: D
}) {
  var O;
  let [k, A] = React.useState(() => RestoreApplied_fv.Get(a)),
    j = Helper_712_gC(k, E ?? [], D),
    [M, N] = React.useState(``),
    P = M && j.body.startsWith(M) ? M : ``,
    ee = j.body.slice(P.length),
    [F, te] = React.useState(!1),
    [ne, re] = React.useState(!1),
    [ie, ae] = React.useState(!1),
    [oe, se] = React.useState(`粘贴的文件夹无法读取,请直接拖拽到输入区`),
    [ce, le] = React.useState(!1),
    [ue, de] = React.useState(-1),
    fe = React.useRef(null),
    pe = h ?? fe,
    me = React.useRef(null),
    he = React.useRef(null),
    I = ((O = Transcript_1072_CB.get(a)) || (O = Helper_1063_aB(500), Transcript_1072_CB.set(a, O)), O),
    L = React.useRef(!1),
    ge = React.useRef(null),
    _e = React.useRef(null),
    ve = React.useRef(null),
    [ye, be] = React.useState(!1),
    [xe, Se] = React.useState(!1),
    Ce = React.useRef(null),
    we = e => {
      e || N(``), A(e), RestoreApplied_fv.Set(a, e);
    },
    Te = useUiPrefsStore(e => e.prefs.skill_bar?.order ?? []),
    Ee = Helper_375_g(o ?? Transcript_1072_SB, j.body),
    et = Ee.length > 0 && !(T && j.body === `/`);
  React.useEffect(() => {
    I.Reset();
  }, [I]), React.useEffect(() => {
    let e = pe.current;
    e && (e.style.height = `auto`, e.style.height = `${Math.min(e.scrollHeight, Transcript_1072_xB)}px`);
  }, [k, P]), React.useEffect(() => {
    if (he.current === null) return;
    let e = pe.current;
    e && (e.focus(), e.setSelectionRange(he.current, he.current)), he.current = null;
  }, [k]), React.useEffect(() => {
    if (c === 0) return;
    let e = RestoreApplied_fv.Get(a) ?? ``;
    (function (e, t) {
      return e === `` ? t !== `` : t.startsWith(`${e}
`);
    })(k, e) && (we(e), pe.current?.focus());
  }, [c]), React.useEffect(() => {
    f != null && (L.current = !1, ge.current != null && (clearTimeout(ge.current), ge.current = null));
  }, [f]), React.useEffect(() => {
    Se(!1);
  }, [a]), React.useEffect(() => {
    if (f == null && _e.current != null) {
      let e = _e.current;
      if (_e.current = null, ve.current != null && (clearTimeout(ve.current), ve.current = null), !it()) return;
      nt(e), I.Submit(e), we(``);
    }
  }, [f, a, I]), React.useEffect(() => () => {
    ge.current != null && (clearTimeout(ge.current), ge.current = null), ve.current != null && (clearTimeout(ve.current), ve.current = null);
  }, []);
  function tt(e) {
    let t = pe.current,
      n = RestoreApplied_fv.Get(a),
      r = Helper_712_gC(n, useUploadStore.getState().registries_.get(a) ?? []);
    if (/^#[^\s#]+ $/.test(e)) {
      if (n.split(/\s+/).includes(e.trim())) return;
      we(e + n);
      return;
    }
    if (!t) {
      we(RestoreApplied_fv.Get(a) + e);
      return;
    }
    if (r.body !== P + t.value) {
      we(n + e);
      return;
    }
    let i = t.selectionStart ?? t.value.length,
      o = t.selectionEnd ?? i;
    he.current = i + e.length, we(r.prefix + P + t.value.slice(0, i) + e + t.value.slice(o));
  }
  function nt(e) {
    let t = RandomUuid_();
    useInterruptStore.getState().NoteSubmission_(a, t), useConnectionStore.getState().Send({
      type: `input-submit`,
      session_id: a,
      text: e,
      submission_id: t
    });
  }
  function it() {
    var e;
    let t = useConnectionStore.getState(),
      {
        verdict: n,
        notice: r
      } = (e = {
        ready: t.status === `connected` && t.ws?.readyState === WebSocket.OPEN && !t.node_gate && !Helper_485_g2(t) && !t.awaiting_hello,
        node_link: Helper_484_h2(),
        queue_full: t.input_queue_full
      }).queue_full ? {
        verdict: `blocked`,
        notice: SendInput_Sv
      } : e.ready ? {
        verdict: `send`,
        notice: null
      } : e.node_link ? {
        verdict: `queue`,
        notice: SendInput_xv
      } : {
        verdict: `blocked`,
        notice: SendInput_bv
      };
    return r !== null && S?.(r), n !== `blocked`;
  }
  function at(e) {
    f != null || L.current ? useConnectionStore.getState().Send({
      type: `input`,
      data: e === `ctrl_c` ? Transcript_1072_B : Transcript_1072_gB,
      session_id: a
    }) : useInterruptStore.getState().Press(a, e);
  }
  function ot(n) {
    if ((n = Helper_712_gC(n, E ?? [], D).message).length !== 0 && it()) {
      if (e && /^\s*\/(?:btw|side)(?:\s|$)/i.test(n)) {
        let r = n.replace(/^\s*\/(?:btw|side)\s*/i, ``).trim();
        r && e(r) ? we(``) : r ? useUiPrefsUpdateStore.getState().ShowToast(`error`, `btw 正在创建，请稍后重试`) : !r && t ? (we(``), t()) : r || Se(!0);
      } else if (f != null || L.current) {
        if (n.startsWith(`/btw `)) {
          _e.current = n, useConnectionStore.getState().Send({
            type: `input`,
            data: Transcript_1072_gB,
            session_id: a
          }), ve.current != null && clearTimeout(ve.current), ve.current = setTimeout(() => {
            let e = _e.current;
            _e.current = null, ve.current = null, e != null && it() && (nt(e), I.Submit(e), we(``));
          }, Transcript_1072_yB);
          return;
        }
        be(!0), setTimeout(() => be(!1), 3e3);
      } else {
        if (x != null) {
          let e = x(n);
          if (e != null) {
            S?.(e);
            return;
          }
        }
        nt(i ? i(n) : n), I.Submit(n), we(``), n.startsWith(`/btw `) && (L.current = !0, ge.current != null && clearTimeout(ge.current), ge.current = setTimeout(() => {
          L.current = !1, ge.current = null;
        }, Transcript_1072_bB));
      }
    }
  }
  function st(e) {
    let t = `/` + e.name + ` `;
    he.current = t.length, de(-1), we(j.prefix + t);
  }
  function ct(e, t) {
    let n = useUploadStore.getState().BeginUpload(a, e, {
      on_done: e => tt(`#` + e.filename + ` `),
      ...(C != null && C !== `` ? {
        model_id: C
      } : {})
    });
    return n === `relay_disabled` ? (re(!0), setTimeout(() => re(!1), Util_435_S0), t) : n === `image_unsupported` ? Helper_769_rE(t, `rejected`, e.name) : Helper_769_rE(t, `accepted`);
  }
  function lt(e) {
    (e.images !== 0 || e.accepted !== 0) && w?.(e);
  }
  React.useEffect(() => {
    if (m) return m.current = e => tt(e), () => {
      m.current = null;
    };
  }, [m, a, P]);
  let ut = Send_({
    stop_available: s,
    has_text: k.trim().length > 0,
    phase: l,
    feedback: d,
    now: Date.now()
  });
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-input-outer`,
    ref: me,
    style: {
      ...Composer_1074_TB.outer,
      ...(b ? Composer_1074_TB.outer_mobile : {}),
      ...(F ? {
        outline: `2px dashed ${BUBBLE_COLOR_TOKENS.userAccent}`,
        outlineOffset: -2,
        borderRadius: UI_THEME_TOKENS.radius
      } : {})
    },
    onDragOver: function (e) {
      e.dataTransfer.types.includes(`Files`) && (e.preventDefault(), e.stopPropagation(), e.dataTransfer.dropEffect = `copy`, F || te(!0));
    },
    onDragLeave: function (e) {
      me.current && !me.current.contains(e.relatedTarget) && te(!1);
    },
    onDrop: function (e) {
      let t = e.dataTransfer.items;
      if (t != null && t.length > 0) {
        let n = [],
          r = !1;
        for (let e = 0; e < t.length; e++) {
          let i = t[e];
          if (i.kind !== `file`) continue;
          let a = i.webkitGetAsEntry?.();
          a != null && a.isDirectory ? n.push(a) : i.getAsFile?.() != null && (r = !0);
        }
        if (n.length > 0 || r) {
          e.preventDefault(), e.stopPropagation(), te(!1);
          let r = Helper_1068_uB(t),
            i = Util_767_eE;
          for (let e of r.files) i = ct(e, i);
          lt(i);
          for (let e of n) (async () => {
            try {
              let t = await Helper_1067_lB(e);
              if (t.file_count === 0) {
                ae(!0), setTimeout(() => ae(!1), 4e3);
                return;
              }
              t.empty_dir_count > 0 && console.info(`[attachment] folder "${t.root_name}": ${t.empty_dir_count} 个空目录已忽略`);
              let n = `root-${RandomUuid_()}`,
                r = Util_767_eE;
              useUploadStore.getState().BeginFolderUpload(a, {
                root: n,
                root_token: t.root_name,
                files: t.files.map(e => ({
                  file: e.file,
                  relpath: e.relpath
                }))
              }, {
                on_done: e => tt(`#` + e.root_token + `/ `),
                ...(C != null && C !== `` ? {
                  model_id: C
                } : {}),
                on_filter: e => {
                  r = Helper_770_iE(r, e);
                }
              }), lt(r);
            } catch (e) {
              let t = e.traversal,
                n = t?.reason === `folder_file_limit` ? `文件夹文件数超过上限(${t.count} > 500),请分批上传` : t?.reason === `folder_depth_limit` ? `文件夹层级过深(超过 16 层),请压缩后上传` : `文件夹读取失败,请重试`;
              se(n), ae(!0), setTimeout(() => ae(!1), 4e3);
            }
          })();
          return;
        }
      }
      let n = e.dataTransfer.files;
      if (n.length === 0) return;
      e.preventDefault(), e.stopPropagation(), te(!1);
      let r = Util_767_eE;
      for (let e of n) r = ct(e, r);
      lt(r);
    },
    onClick: () => pe.current?.focus(),
    children: [F && jsxRuntime.jsx(`div`, {
      style: Composer_1074_TB.drag_backdrop,
      children: jsxRuntime.jsx(`div`, {
        style: Composer_1074_TB.drag_hint,
        children: `Drop files to attach`
      })
    }), ne && jsxRuntime.jsx(`div`, {
      style: Composer_1074_TB.relay_hint,
      children: `relay 会话不支持附件上传`
    }), ie && jsxRuntime.jsx(`div`, {
      style: Composer_1074_TB.relay_hint,
      children: oe
    }), ye && jsxRuntime.jsx(`div`, {
      style: Composer_1074_TB.btw_gate_hint,
      children: `btw 进行中,关闭卡片后可发送(Esc/×)`
    }), et && jsxRuntime.jsx(`div`, {
      style: Composer_1074_TB.completion_list,
      children: Ee.map((e, t) => {
        let n = Helper_372_mg(e.name),
          r = Te.includes(n);
        return jsxRuntime.jsxs(`div`, {
          style: {
            ...Composer_1074_TB.completion_item,
            ...(t === ue ? Composer_1074_TB.completion_item_active : {})
          },
          onMouseDown: t => {
            t.target === t.currentTarget && (t.preventDefault(), st(e));
          },
          children: [jsxRuntime.jsx(`button`, {
            type: `button`,
            "aria-label": r ? `unpin` : `pin`,
            style: Composer_1074_TB.completion_toggle,
            onMouseDown: e => {
              e.preventDefault(), e.stopPropagation(), r ? useUiPrefsStore.getState().UnpinCommand(n) : useUiPrefsStore.getState().PinCommand(n);
            },
            children: r ? `−` : `+`
          }), jsxRuntime.jsxs(`button`, {
            type: `button`,
            style: Composer_1074_TB.completion_body,
            onMouseDown: t => {
              t.preventDefault(), st(e);
            },
            children: [jsxRuntime.jsx(`span`, {
              style: Composer_1074_TB.completion_name,
              children: e.name
            }), e.arg_hint !== void 0 && jsxRuntime.jsx(`span`, {
              style: Composer_1074_TB.completion_hint,
              children: e.arg_hint
            }), e.description !== `` && jsxRuntime.jsx(`span`, {
              style: Composer_1074_TB.completion_desc,
              children: e.description
            })]
          })]
        }, e.name);
      })
    }), P && jsxRuntime.jsxs(`div`, {
      className: `sessionDae-paste-card`,
      children: [jsxRuntime.jsxs(`button`, {
        type: `button`,
        title: `展开编辑`,
        onClick: () => {
          N(``), pe.current?.focus();
        },
        children: [`已粘贴文本 · `, P.length, ` 字符　展开`]
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        "aria-label": `移除粘贴文本`,
        onClick: () => {
          N(``), we(j.prefix + ee);
        },
        children: `×`
      })]
    }), E && jsxRuntime.jsx(FileRemoveView, {
      session: a,
      entries: E,
      value: j.prefix,
      change: e => {
        we(e + j.body), pe.current?.focus();
      }
    }), jsxRuntime.jsxs(`div`, {
      className: r ? `side-input` : `sessionDae-textbox`,
      style: {
        ...Composer_1074_TB.box,
        ...(b ? Composer_1074_TB.box_mobile : {})
      },
      children: [!r && jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsx(SendCloseView, {
          open: xe,
          disabled: f != null,
          mobile: b,
          on_submit: function (t) {
            if (f != null || L.current) return;
            let n = function (e) {
              let t = e.trim();
              return t === `` || /^\/btw(\s|$)/i.test(t) && (t = t.replace(/^\/btw(\s+|$)/i, ``).trim()) === `` ? {
                kind: `noop`
              } : {
                kind: `send`,
                text: `/btw ` + t
              };
            }(t);
            if (n.kind === `noop`) return;
            let r = x?.(n.text);
            r ? S?.(r) : it() && (e ? e(n.text.slice(5)) && Se(!1) : (nt(n.text), I.Submit(n.text), L.current = !0, ge.current != null && clearTimeout(ge.current), ge.current = setTimeout(() => {
              L.current = !1, ge.current = null;
            }, Transcript_1072_bB), Se(!1)));
          },
          on_close: () => Se(!1),
          return_focus_ref: pe,
          trigger_ref: Ce
        }), jsxRuntime.jsx(`button`, {
          ref: Ce,
          "data-side-toggle": ``,
          type: `button`,
          "aria-label": `btw（不打断主对话）`,
          title: t ? `新建 btw` : `btw（不打断主对话）`,
          disabled: f != null,
          style: {
            ...Composer_1074_TB.btw_button,
            ...(xe ? Composer_1074_TB.btw_button_open : {}),
            ...(f == null ? {} : Composer_1074_TB.btw_button_disabled),
            ...(b ? Composer_1074_TB.btw_button_mobile : {})
          },
          onMouseDown: e => e.preventDefault(),
          onClick: e => {
            e.stopPropagation(), t ? t() : f ?? Se(e => !e);
          },
          children: t ? n ? `btw · ` + n : `btw` : jsxRuntime.jsxs(jsxRuntime.Fragment, {
            children: [jsxRuntime.jsx(`span`, {
              style: Composer_1074_TB.btw_button_slash,
              children: `/`
            }), `btw`]
          })
        }), T && jsxRuntime.jsx(WithNameView, {
          name: `right`,
          size: 14,
          className: `sessionDae-input-chevron`
        })]
      }), r ? null : g ? jsxRuntime.jsx(`button`, {
        type: `button`,
        "aria-label": `show skill bar`,
        style: {
          ...Composer_1074_TB.prompt_btn,
          ...(ce ? Composer_1074_TB.prompt_btn_hover : {})
        },
        onMouseEnter: () => {
          le(!0), _?.(!0);
        },
        onMouseLeave: () => {
          le(!1), _?.(!1);
        },
        onClick: e => e.stopPropagation(),
        children: `❯ `
      }) : jsxRuntime.jsx(`span`, {
        style: Composer_1074_TB.prompt,
        children: `❯ `
      }), jsxRuntime.jsx(`textarea`, {
        ref: pe,
        "aria-label": r ? `btw输入` : void 0,
        placeholder: r ? `接着问…` : `描述任务，或输入 / 查看命令`,
        autoFocus: !!r,
        rows: 1,
        value: ee,
        style: {
          ...Composer_1074_TB.textarea,
          ...(b ? Composer_1074_TB.textarea_mobile : {})
        },
        spellCheck: !1,
        autoCapitalize: `off`,
        autoCorrect: `off`,
        onFocus: () => y?.(!0),
        onBlur: () => y?.(!1),
        onChange: e => {
          de(-1), we(j.prefix + P + e.target.value), e.target.value === `/` && !e.nativeEvent.isComposing && T?.();
        },
        onKeyDown: function (e) {
          if (!e.nativeEvent.isComposing) {
            if (e.key === `Enter` && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault(), et && ue >= 0 ? st(Ee[ue]) : ot(k);else if (e.key === `c` && e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey) {
              let t = pe.current;
              if (t && t.selectionStart !== t.selectionEnd) return;
              e.preventDefault(), s ? at(`ctrl_c`) : we(``);
            } else if (e.key === `Escape`) e.preventDefault(), s && at(`esc`);else if (e.key === `ArrowUp`) {
              if (et) {
                e.preventDefault(), de(Helper_376_vg(ue, -1, Ee.length));
                return;
              }
              let t = pe.current?.selectionStart ?? 0;
              if (P || t > 0 && j.body.slice(0, t).includes(`
`)) return;
              e.preventDefault(), we(I.Up(k));
            } else if (e.key === `ArrowDown`) {
              if (et) {
                e.preventDefault(), de(Helper_376_vg(ue, 1, Ee.length));
                return;
              }
              let t = pe.current?.selectionEnd ?? k.length;
              if (P || t < k.length && j.body.slice(t).includes(`
`)) return;
              e.preventDefault(), we(I.Down(k));
            }
          }
        },
        onPaste: function (e) {
          let t = e.clipboardData?.items;
          if (t) {
            let n = Helper_1068_uB(t);
            if (n.files.length > 0 || n.has_directory) {
              e.preventDefault();
              let t = Util_767_eE;
              for (let e of n.files) t = ct(e, t);
              lt(t), n.has_directory && (ae(!0), setTimeout(() => ae(!1), 4e3));
              return;
            }
          }
          let n = e.clipboardData?.getData(`text/plain`) ?? ``,
            r = e.currentTarget;
          if (!P && (n.length >= 800 || n.split(`
`).length >= 12) && r.selectionStart === 0) {
            e.preventDefault();
            let t = n.replace(/\r\n?/g, `
`);
            N(t), he.current = 0, we(j.prefix + t + r.value.slice(r.selectionEnd));
          }
        }
      }), r && !T && jsxRuntime.jsxs(`div`, {
        className: `side-input-tools`,
        children: [r.attach && jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `添加附件`,
          title: `添加附件`,
          onClick: e => {
            e.stopPropagation(), r.attach?.();
          },
          children: jsxRuntime.jsx(Icon, {
            name: `plus`,
            size: 16
          })
        }), (r.attachmentCount > 0 || r.busy) && jsxRuntime.jsx(`button`, {
          type: `button`,
          onClick: e => {
            e.stopPropagation(), r.showAttachments(e);
          },
          children: r.busy ? `上传中…` : `附件 ` + r.attachmentCount
        })]
      }), jsxRuntime.jsxs(`div`, {
        className: r ? `side-actions` : void 0,
        style: Composer_1074_TB.actions,
        children: [ut.send && jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": ut.send.label,
          disabled: !ut.send.enabled,
          style: {
            ...Composer_1074_TB.action_button,
            ...(ut.stop ? Composer_1074_TB.queue_button : Composer_1074_TB.send_button),
            ...(b ? Composer_1074_TB.action_button_mobile : {}),
            ...(ut.send.enabled ? {} : Composer_1074_TB.action_disabled)
          },
          onMouseDown: e => e.preventDefault(),
          onClick: e => {
            e.stopPropagation(), ot(k);
          },
          children: (r || T) && !ut.stop ? jsxRuntime.jsx(`svg`, {
            "aria-hidden": `true`,
            width: `20`,
            height: `20`,
            viewBox: `0 0 24 24`,
            fill: `none`,
            stroke: `currentColor`,
            strokeWidth: `1.7`,
            strokeLinecap: `round`,
            strokeLinejoin: `round`,
            children: jsxRuntime.jsx(`path`, {
              d: `M12 20V4m-7 7 7-7 7 7`
            })
          }) : ut.send.label
        }), ut.stop && jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `停止`,
          disabled: !ut.stop.enabled,
          style: {
            ...Composer_1074_TB.action_button,
            ...Composer_1074_TB.stop_button,
            ...(b ? Composer_1074_TB.action_button_mobile : {}),
            ...(ut.stop.look === `offline` ? Composer_1074_TB.stop_offline : {}),
            ...(ut.stop.enabled ? {} : Composer_1074_TB.action_disabled)
          },
          onMouseDown: e => e.preventDefault(),
          onClick: e => {
            e.stopPropagation(), at(`button`);
          },
          children: ut.stop.look === `busy` ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
            children: [jsxRuntime.jsx(`style`, {
              children: Transcript_1072_vB
            }), jsxRuntime.jsx(`span`, {
              style: Composer_1074_TB.stop_spinner
            })]
          }) : jsxRuntime.jsx(Icon, {
            name: `stop`,
            size: 12
          })
        })]
      })]
    }), ut.hint != null && jsxRuntime.jsx(`div`, {
      style: Composer_1074_TB.interrupt_hint,
      children: ut.hint
    })]
  });
}

// ── VariableDeclaration · Composer_1074_TB, Composer_1074_EB, Composer_1074_eV, Composer_1074_tV
var Composer_1074_TB = {
    outer: {
      flexShrink: 0,
      position: `relative`,
      padding: `${UI_THEME_TOKENS.spacing}px 0`
    },
    outer_mobile: {
      padding: 0
    },
    box: {
      display: `flex`,
      alignItems: `flex-start`,
      padding: `8px 14px 10px`,
      position: `relative`
    },
    box_mobile: {
      padding: `4px 12px 8px`
    },
    btw_button: {
      flexShrink: 0,
      alignSelf: `flex-start`,
      marginRight: 6,
      marginTop: 1,
      display: `inline-flex`,
      alignItems: `center`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      fontWeight: 600,
      letterSpacing: `0.02em`,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .85),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
      borderRadius: 9,
      height: 30,
      padding: `0 9px`,
      cursor: `pointer`,
      whiteSpace: `nowrap`
    },
    btw_button_open: {
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .14),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .35)}`
    },
    btw_button_disabled: {
      opacity: .45,
      cursor: `default`
    },
    btw_button_mobile: {
      minWidth: 44,
      minHeight: 44
    },
    btw_button_slash: {
      opacity: .55,
      marginRight: 1
    },
    prompt: {
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      paddingTop: 2,
      whiteSpace: `pre`
    },
    prompt_btn: {
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      paddingTop: 2,
      whiteSpace: `pre`,
      padding: `0 6px`,
      marginLeft: -6,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .375),
      background: `transparent`,
      border: `none`,
      cursor: `pointer`,
      textShadow: `0 0 8px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .5)}`
    },
    prompt_btn_hover: {
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)
    },
    textarea: {
      flex: 1,
      background: `transparent`,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      border: `none`,
      outline: `none`,
      resize: `none`,
      overflowY: `auto`,
      padding: 0,
      minHeight: 20
    },
    textarea_mobile: {
      fontSize: 16,
      minHeight: 30
    },
    action_button_mobile: {
      minHeight: 30,
      minWidth: 44
    },
    drag_backdrop: {
      position: `absolute`,
      inset: 0,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .8),
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      zIndex: 20,
      pointerEvents: `none`
    },
    drag_hint: {
      padding: `12px 24px`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .5),
      border: `2px dashed ${BUBBLE_COLOR_TOKENS.userAccent}`,
      borderRadius: UI_THEME_TOKENS.radius,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontSize: 14,
      fontWeight: 400
    },
    relay_hint: {
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 2}px`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      color: BUBBLE_COLOR_TOKENS.error,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      flexShrink: 0
    },
    btw_gate_hint: {
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 2}px`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .35),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      color: BUBBLE_COLOR_TOKENS.runningAccent,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      flexShrink: 0
    },
    actions: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      marginLeft: UI_THEME_TOKENS.spacing,
      flexShrink: 0
    },
    action_button: {
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: 12.5,
      fontWeight: 600,
      lineHeight: 1.4,
      borderRadius: 8,
      padding: `0 12px`,
      height: 30,
      cursor: `pointer`,
      background: `transparent`,
      whiteSpace: `nowrap`,
      minWidth: 44
    },
    send_button: {
      color: `var(--sessionDae-btn-ink)`,
      background: `var(--sessionDae-btn-bg)`,
      borderRadius: 8,
      boxShadow: `0 1px 2px ${Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .25)}`
    },
    queue_button: {
      color: BUBBLE_COLOR_TOKENS.userAccent,
      border: `1px solid ${BUBBLE_COLOR_TOKENS.toolCardBorder}`
    },
    stop_button: {
      color: BUBBLE_COLOR_TOKENS.error,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.error, .1),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.error, .24)}`,
      width: 28,
      height: 28,
      minWidth: 28,
      padding: 0,
      borderRadius: 8,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      pointerEvents: `auto`
    },
    stop_offline: {
      borderStyle: `dashed`,
      color: BUBBLE_COLOR_TOKENS.runningAccent,
      borderColor: BUBBLE_COLOR_TOKENS.runningAccent,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.runningAccent, .1)
    },
    stop_spinner: {
      display: `inline-block`,
      width: 12,
      height: 12,
      borderRadius: `50%`,
      border: `1.5px solid currentColor`,
      borderTopColor: `transparent`,
      animation: `bubble_stop_spin_ 1s linear infinite`
    },
    action_disabled: {
      opacity: .45,
      cursor: `default`
    },
    interrupt_hint: {
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing * 2}px 0`,
      color: BUBBLE_COLOR_TOKENS.runningAccent,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight
    },
    completion_list: {
      position: `absolute`,
      bottom: `100%`,
      left: 0,
      right: 0,
      maxHeight: 240,
      overflowY: `auto`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .88),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}`,
      borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625),
      zIndex: 15,
      display: `flex`,
      flexDirection: `column`
    },
    completion_item: {
      display: `flex`,
      alignItems: `baseline`,
      gap: UI_THEME_TOKENS.spacing,
      padding: `${UI_THEME_TOKENS.spacing}px ${UI_THEME_TOKENS.spacing * 2}px`,
      background: `transparent`,
      border: `none`,
      textAlign: `left`,
      cursor: `pointer`
    },
    completion_item_active: {
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.userGradientFrom, .25)
    },
    completion_toggle: {
      flexShrink: 0,
      background: `transparent`,
      border: `none`,
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      cursor: `pointer`,
      padding: `0 ${UI_THEME_TOKENS.spacing}px`
    },
    completion_body: {
      flex: 1,
      display: `flex`,
      alignItems: `baseline`,
      gap: UI_THEME_TOKENS.spacing,
      background: `transparent`,
      border: `none`,
      textAlign: `left`,
      cursor: `pointer`,
      padding: 0
    },
    completion_name: {
      color: BUBBLE_COLOR_TOKENS.userAccent,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `pre`
    },
    completion_hint: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `pre`
    },
    completion_desc: {
      color: BUBBLE_COLOR_TOKENS.system,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      flex: 1,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    }
  },
  Composer_1074_EB = Util_811_rO,
  Composer_1074_eV = `\x1B`,
  Composer_1074_tV = ``;

// ── FunctionDeclaration · Composer
export function Composer({
  session_id: e,
  btw_state: t,
  btw_start_time: n,
  session_status: r,
  onClose: i,
  input_el_ref: a,
  mobile: o
}) {
  let s = React.useRef(null),
    [c, l] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (t == null || t.answer != null) return;
    let e = setInterval(() => l(Date.now()), 1e3);
    return () => clearInterval(e);
  }, [t]), React.useEffect(() => (t != null && s.current?.focus(), () => {
    a.current?.focus();
  }), [t != null]);
  let [d, f] = React.useState([]),
    [m, h] = React.useState(``),
    [g, _] = React.useState(!1),
    [v, y] = React.useState(``),
    b = React.useRef(null),
    x = React.useRef(null),
    S = React.useRef(null),
    [C, w] = React.useState(!1),
    T = React.useMemo(() => Helper_162_Ea(t?.question), [t?.question]),
    E = d.length ? d : T.history,
    D = E[0]?.question || T.question,
    O = (e, t) => jsxRuntime.jsx(`div`, {
      className: `side-q`,
      children: jsxRuntime.jsx(MessageClamp_oA, {
        item: {
          kind: `user`,
          key: t,
          text: e,
          truncated: !1
        },
        mobile: o
      })
    }),
    k = (e, t) => jsxRuntime.jsx(MessageClamp_pN, {
      item: {
        kind: `assistant`,
        key: t,
        text: e,
        thinking: ``,
        truncated: !1
      },
      mobile: o
    }),
    A = T.replay && b.current?.sent ? b.current.question : T.question;
  React.useEffect(() => {
    let e = Helper_157_xa(b.current, t);
    e === `ack` ? (b.current = null, _(!1), h(``)) : e === `settle` ? (b.current = null, _(!1)) : e === `reset` && j(), t && x.current?.scrollIntoView?.({
      block: `nearest`
    }), t?.answer != null && !m && S.current?.focus();
  }, [t]);
  function j() {
    b.current = null, f([]), w(!1), _(!1), h(``), y(``);
  }
  React.useEffect(() => {
    if (!g) return;
    let e = b.current,
      t = setTimeout(() => {
        e && b.current === e && (_(!1), y(`未收到确认，请检查连接后重试。`), b.current = {
          ...e,
          expired: !0
        });
      }, 12e3);
    return () => clearTimeout(t);
  }, [g]);
  function M() {
    let n = m.trim();
    if (!n || g || !t?.answer || F) return;
    if (!Helper_487_v2()) {
      y(`连接不可用或队列已满，请稍后重试。`);
      return;
    }
    let r = function (e, t) {
      return Helper_156_ba(e.slice(-6).map(({
        question: e,
        answer: t
      }) => [e.trimStart().slice(0, Util_155_va).replace(/[\uD800-\uDBFF]$/, ``) || `（问题已省略）`, t.slice(-1e3).replace(/^[\uDC00-\uDFFF]/, ``)]), t);
    }([...E, {
      question: A ?? ``,
      answer: t.answer
    }], n);
    b.current = {
      session: e,
      id: t.btw_id,
      question: n,
      wire: r,
      closing: !1,
      sent: !1
    }, y(``), _(!0);
  }
  React.useEffect(() => {
    if (!g || !t?.answer) return;
    let n = b.current;
    if (n) {
      if (!n.closing && !Helper_487_v2()) b.current = null, _(!1), y(`连接不可用或队列已满，请稍后重试。`);else return Helper_158_Sa(n, e, t.btw_id, () => useConnectionStore.getState().Send({
        type: `input`,
        session_id: e,
        data: Composer_1074_eV
      }), () => {
        if (b.current !== n || n.sent) return;
        if (!Helper_487_v2()) {
          _(!1), y(`追问未发送，请复制草稿后重试。`);
          return;
        }
        let {
          Send: r
        } = useConnectionStore.getState();
        n.sent = !0, f([...E, {
          question: A ?? ``,
          answer: t.answer
        }]);
        let i = RandomUuid_();
        useInterruptStore.getState().NoteSubmission_(e, i), r({
          type: `input-submit`,
          session_id: e,
          text: n.wire,
          submission_id: i
        });
      });
    }
  }, [g, t, e]);
  let N = SideChat_(o, C);
  if (t == null && (g || v)) return jsxRuntime.jsxs(`div`, {
    ...N,
    role: `status`,
    children: [jsxRuntime.jsxs(`div`, {
      className: `side-head`,
      children: [v || `正在接续 btw…`, jsxRuntime.jsx(`button`, {
        className: `side-btn`,
        onClick: j,
        children: `×`
      })]
    }), v && m && jsxRuntime.jsx(`textarea`, {
      readOnly: !0,
      "aria-label": `追问草稿`,
      value: m
    })]
  });
  if (t == null) return null;
  let P = t.phase,
    ee = n != null && c - n > Composer_1074_EB,
    F = !Helper_33_ae(r),
    te = P === `start` && !ee && !F,
    ne = (P === `start` || P === `answer`) && (ee || F) && t.answer == null;
  function re(t) {
    g || (b.current?.expired ? (j(), i()) : Helper_487_v2() ? (useConnectionStore.getState().Send({
      type: `input`,
      data: t,
      session_id: e
    }), j(), i()) : y(`连接不可用或队列已满，请稍后重试。`));
  }
  return jsxRuntime.jsxs(`div`, {
    ref: s,
    tabIndex: 0,
    onKeyDown: function (e) {
      e.key === `Escape` ? (e.preventDefault(), re(Composer_1074_eV)) : e.key === `c` && e.ctrlKey && !window.getSelection()?.toString() && (e.preventDefault(), re(Composer_1074_tV));
    },
    role: `dialog`,
    "aria-label": `Side question`,
    ...N,
    children: [jsxRuntime.jsxs(`header`, {
      className: `side-head`,
      children: [jsxRuntime.jsx(`span`, {
        className: `side-tag`,
        children: `/btw`
      }), jsxRuntime.jsx(`strong`, {
        title: D,
        children: D || `btw`
      }), jsxRuntime.jsx(SidebarView, {
        expanded: C,
        onToggle: () => w(e => !e)
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `side-btn`,
        onClick: () => re(Composer_1074_eV),
        "aria-label": `Close`,
        title: `结束 btw`,
        children: jsxRuntime.jsx(Icon, {
          name: `close`
        })
      })]
    }), jsxRuntime.jsxs(`div`, {
      className: `side-body`,
      role: `log`,
      children: [E.map((e, t) => jsxRuntime.jsxs(`div`, {
        children: [O(e.question, `q` + t), k(e.answer, `a` + t)]
      }, t)), jsxRuntime.jsx(`div`, {
        ref: x
      }), A && O(A, t.btw_id), te && jsxRuntime.jsx(`div`, {
        style: Composer_1076_rV.spinner,
        children: `正在回答…`
      }), ne && jsxRuntime.jsx(`div`, {
        style: Composer_1076_rV.stale,
        children: `btw 超时或会话已停止,可关闭。`
      }), t.answer != null && k(t.answer, t.btw_id), P === `end` && t.reason === `error` && jsxRuntime.jsx(`div`, {
        style: Composer_1076_rV.error,
        children: `btw 出错。`
      })]
    }), v && jsxRuntime.jsx(`div`, {
      role: `alert`,
      style: Composer_1076_rV.error,
      children: v
    }), !F && jsxRuntime.jsxs(`div`, {
      className: `sessionDae-composer side-compose`,
      children: [jsxRuntime.jsx(`textarea`, {
        ref: S,
        "aria-label": `继续追问`,
        rows: 2,
        value: m,
        placeholder: `继续追问…`,
        disabled: g,
        onChange: e => h(e.target.value),
        onKeyDown: e => {
          e.key === `Enter` && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && (e.preventDefault(), e.stopPropagation(), M()), e.ctrlKey && e.key === `c` && e.stopPropagation();
        }
      }), jsxRuntime.jsxs(`div`, {
        className: `side-foot`,
        children: [jsxRuntime.jsx(`span`, {
          children: `Shift + Enter 换行`
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `side-btn side-send`,
          "aria-label": `发送追问`,
          disabled: !m.trim() || g || !t.answer,
          onClick: M,
          children: `追问 ↑`
        })]
      })]
    })]
  });
}

// ── VariableDeclaration · Composer_1076_rV, Composer_1076_iV
export var Composer_1076_rV = {
    spinner: {
      color: BUBBLE_COLOR_TOKENS.thinkingDim
    },
    stale: {
      opacity: .7
    },
    error: {
      padding: 12,
      color: BUBBLE_COLOR_TOKENS.error
    }
  },
  Composer_1076_iV = {
    section: {
      marginTop: UI_THEME_TOKENS.spacing * 1.5
    },
    section_title: {
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      fontWeight: 600,
      letterSpacing: `0.04em`,
      textTransform: `uppercase`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      marginBottom: UI_THEME_TOKENS.spacing / 2
    },
    collapsed_summary: {
      cursor: `pointer`,
      userSelect: `none`,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      fontWeight: 600,
      letterSpacing: `0.04em`,
      textTransform: `uppercase`,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    collapsed_count: {
      marginLeft: UI_THEME_TOKENS.spacing / 2,
      color: BUBBLE_COLOR_TOKENS.system
    },
    row: {
      display: `flex`,
      alignItems: `baseline`,
      gap: UI_THEME_TOKENS.spacing,
      padding: `${UI_THEME_TOKENS.spacing / 4}px 0`
    },
    row_label: {
      flexShrink: 0,
      width: `38%`,
      color: BUBBLE_COLOR_TOKENS.timestamp
    },
    row_value: {
      flex: 1,
      minWidth: 0,
      textAlign: `right`,
      wordBreak: `break-word`
    },
    table_wrap: {
      overflowX: `auto`
    },
    table: {
      width: `100%`,
      borderCollapse: `collapse`,
      fontSize: UI_THEME_TOKENS.fontSize - 1
    },
    th: {
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
      borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontWeight: 600,
      whiteSpace: `nowrap`
    },
    td: {
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
      borderBottom: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .05)}`,
      verticalAlign: `top`,
      wordBreak: `break-word`
    },
    item: {
      padding: `${UI_THEME_TOKENS.spacing / 2}px 0`
    },
    item_head: {
      display: `flex`,
      alignItems: `baseline`,
      gap: UI_THEME_TOKENS.spacing
    },
    item_title: {
      flexShrink: 1,
      minWidth: 0,
      fontWeight: 600,
      wordBreak: `break-word`
    },
    item_meta: {
      marginLeft: `auto`,
      flexShrink: 0,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      color: BUBBLE_COLOR_TOKENS.system
    },
    item_subtitle: {
      color: BUBBLE_COLOR_TOKENS.compactDim,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      wordBreak: `break-word`
    },
    note: {
      marginTop: UI_THEME_TOKENS.spacing / 2,
      color: BUBBLE_COLOR_TOKENS.system,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      fontStyle: `italic`,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    meters: {
      display: `flex`,
      flexDirection: `column`,
      gap: UI_THEME_TOKENS.spacing
    },
    meter: {},
    meter_head: {
      display: `flex`,
      justifyContent: `space-between`,
      alignItems: `baseline`,
      gap: UI_THEME_TOKENS.spacing
    },
    meter_label: {
      fontWeight: 600
    },
    meter_caption: {
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontSize: UI_THEME_TOKENS.fontSize - 2
    },
    meter_track: {
      marginTop: UI_THEME_TOKENS.spacing / 4,
      height: 6,
      borderRadius: 3,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08),
      overflow: `hidden`
    },
    meter_fill: {
      height: `100%`,
      borderRadius: 3
    },
    file: {
      marginTop: UI_THEME_TOKENS.spacing,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)}`,
      borderRadius: UI_THEME_TOKENS.radius - 6,
      padding: UI_THEME_TOKENS.spacing
    },
    file_head: {
      display: `flex`,
      alignItems: `baseline`,
      gap: UI_THEME_TOKENS.spacing / 2,
      marginBottom: UI_THEME_TOKENS.spacing / 2
    },
    file_path: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 1,
      wordBreak: `break-all`
    },
    file_status: {
      flexShrink: 0,
      fontSize: UI_THEME_TOKENS.fontSize - 3,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .09)}`,
      borderRadius: `999px`,
      padding: `0 6px`
    },
    file_stats: {
      flexShrink: 0,
      marginLeft: `auto`,
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 2
    },
    patch: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: UI_THEME_TOKENS.fontSize - 2,
      lineHeight: 1.45,
      whiteSpace: `pre`,
      overflowX: `auto`,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.black, .25),
      borderRadius: 6,
      padding: UI_THEME_TOKENS.spacing / 2
    }
  };

// ── VariableDeclaration · Composer_1095_CV
export var Composer_1095_CV = {
  panel: {
    position: `absolute`,
    bottom: `100%`,
    left: 0,
    right: 0,
    maxHeight: 240,
    overflowY: `auto`,
    zIndex: 15,
    display: `flex`,
    flexDirection: `column`,
    gap: Math.floor(UI_THEME_TOKENS.spacing / 2),
    padding: UI_THEME_TOKENS.spacing,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .88),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius * .625)
  },
  search: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06),
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius / 2),
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    padding: `6px ${UI_THEME_TOKENS.spacing + 2}px`,
    outline: `none`
  },
  free_text: {
    display: `flex`,
    alignItems: `center`,
    justifyContent: `space-between`,
    gap: UI_THEME_TOKENS.spacing,
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .08),
    border: `none`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius / 2),
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    padding: `6px ${UI_THEME_TOKENS.spacing + 2}px`,
    cursor: `pointer`,
    textAlign: `left`
  },
  kbd: {
    border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .14)}`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius / 4),
    padding: `0 5px`,
    fontSize: UI_THEME_TOKENS.fontSize - 4,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    color: BUBBLE_COLOR_TOKENS.compactDim
  },
  free_text_dim: {
    background: `transparent`,
    color: BUBBLE_COLOR_TOKENS.system
  },
  section_label: {
    fontSize: UI_THEME_TOKENS.fontSize - 4,
    color: BUBBLE_COLOR_TOKENS.system,
    letterSpacing: `0.08em`,
    padding: `${UI_THEME_TOKENS.spacing}px ${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${Math.floor(UI_THEME_TOKENS.spacing / 2)}px`
  },
  empty_hint: {
    color: BUBBLE_COLOR_TOKENS.system,
    fontSize: UI_THEME_TOKENS.fontSize - 3,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    padding: `2px ${Math.floor(UI_THEME_TOKENS.spacing / 2)}px ${Math.floor(UI_THEME_TOKENS.spacing / 2)}px`
  },
  row: {
    display: `flex`,
    alignItems: `center`,
    gap: UI_THEME_TOKENS.spacing,
    background: `transparent`,
    border: `none`,
    borderRadius: Math.floor(UI_THEME_TOKENS.radius / 2),
    color: UI_THEME_TOKENS.foreground,
    fontFamily: UI_THEME_TOKENS.fontFamilyMono,
    fontSize: UI_THEME_TOKENS.fontSize - 2,
    lineHeight: UI_THEME_TOKENS.lineHeight,
    padding: `5px ${UI_THEME_TOKENS.spacing}px`,
    cursor: `pointer`,
    textAlign: `left`
  },
  row_pinned: {
    background: Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .06)
  },
  toggle: {
    color: BUBBLE_COLOR_TOKENS.compactDim,
    width: 14,
    flexShrink: 0
  },
  name: {
    color: UI_THEME_TOKENS.foreground,
    whiteSpace: `nowrap`
  },
  desc: {
    marginLeft: `auto`,
    color: BUBBLE_COLOR_TOKENS.thinkingDim,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  }
};
