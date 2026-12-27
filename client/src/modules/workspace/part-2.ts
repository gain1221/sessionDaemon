// sessionDae/client/src/modules/workspace/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：workspace — 工作区与文件：工作区导航、文件树、文件预览（文本/图片/PDF/Office）、打开方式与上传。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { SessionModelView2 } from "../auth/part-2.ts";
import { SessionCreate_2 } from "../composer/part-1.ts";
import { Thinking_ } from "../composer/part-7.ts";
import { Icon, Icon_532Icon } from "../icons/part-1.ts";
import { ApiFetch, Helper_503_u4 } from "../nodes/part-1.ts";
import { ProjectRow } from "../sessions/part-2.ts";
import { useUiPrefsStore } from "../settings/part-1.ts";
import { PrimaryRgb_bX } from "../settings/part-2.ts";
import { Helper_13_x, Helper_14_S } from "../shared/part-1.ts";
import { Helper_505_f4, Helper_511_y4, Helper_624_s5 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_1272_nX, Helper_1275_aX, Helper_1277_cX, Helper_1281_fX, Helper_1282_pX, Helper_1283_mX, Helper_1285_gX } from "../shared/part-4.ts";
import { ErrorRgb_eZ, ErrorRgb_tZ, Helper_1299_aZ, OverlayRgb4 } from "../shared/part-5.ts";
import { Helper_237_il, Helper_271_nd, useAgentsStore, useConnectionStore, useModelsStore, useSessionStore, useSetProvidersStore } from "../store/part-1.ts";
import { Input16 } from "../transcript/part-5.ts";
import { FolderFile_, Helper_292_wd, ModelDirectory_, WithInitialPathView, Workspace_ } from "./part-1.ts";

// ── FunctionDeclaration · Input15
function Input15(e) {
  let [t, n] = React.useState(null),
    r = Date.now();
  if (e.mode === `project`) {
    let t = e.folder_name.trim(),
      n = Helper_1283_mX(e.parent_path, e.folder_name),
      r = t && n.endsWith(t) ? n.slice(0, n.length - t.length) : n;
    return jsxRuntime.jsxs(`div`, {
      "data-project-mode": !0,
      children: [jsxRuntime.jsx(`div`, {
        style: PrimaryRgb_bX.section_label,
        children: `项目位置`
      }), jsxRuntime.jsx(`label`, {
        style: PrimaryRgb_bX.label,
        htmlFor: `new-project-parent`,
        children: `父文件夹`
      }), jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_bX.input_row,
        children: [jsxRuntime.jsx(`input`, {
          id: `new-project-parent`,
          className: `sessionDae-input`,
          style: {
            ...PrimaryRgb_bX.input,
            ...PrimaryRgb_bX.mono,
            ...(e.mobile ? PrimaryRgb_bX.input_mobile : {})
          },
          value: e.parent_path,
          onChange: t => e.on_change_parent(t.target.value),
          placeholder: `/Users/you/ws`,
          spellCheck: !1
        }), jsxRuntime.jsxs(`button`, {
          type: `button`,
          className: `sessionDae-btn sessionDae-btn--secondary`,
          style: PrimaryRgb_bX.browse_btn,
          onClick: e.on_open_parent_picker,
          children: [jsxRuntime.jsx(Icon, {
            name: `folder`,
            size: 14
          }), `浏览`]
        })]
      }), jsxRuntime.jsx(`label`, {
        style: {
          ...PrimaryRgb_bX.label,
          marginTop: 12
        },
        htmlFor: `new-project-name`,
        children: `文件夹名`
      }), jsxRuntime.jsx(`input`, {
        id: `new-project-name`,
        className: `sessionDae-input`,
        style: e.mobile ? {
          ...PrimaryRgb_bX.input,
          ...PrimaryRgb_bX.input_mobile
        } : PrimaryRgb_bX.input,
        value: e.folder_name,
        onChange: t => e.on_change_folder_name(t.target.value),
        placeholder: `例如 acme-web`,
        spellCheck: !1,
        autoFocus: !0
      }), jsxRuntime.jsx(`div`, {
        style: PrimaryRgb_bX.preview_label,
        children: `新项目路径`
      }), jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_bX.preview,
        title: n,
        "data-project-preview": !0,
        children: [r, t ? jsxRuntime.jsx(`em`, {
          style: PrimaryRgb_bX.preview_name,
          children: t
        }) : `…`]
      }), jsxRuntime.jsx(`div`, {
        style: PrimaryRgb_bX.hint,
        children: `目录不存在时会自动创建；已有目录则直接使用。`
      }), e.project_error && jsxRuntime.jsx(`div`, {
        style: PrimaryRgb_bX.error,
        "data-project-error": !0,
        children: e.project_error
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        style: PrimaryRgb_bX.back_link,
        onClick: e.on_switch_to_session,
        children: `← 返回最近项目`
      })]
    });
  }
  let i = e.custom_path && !e.projects.some(t => t.path === e.custom_path) ? e.custom_path : ``;
  return jsxRuntime.jsxs(`div`, {
    "data-session-mode": !0,
    children: [jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_bX.section_label,
      children: [jsxRuntime.jsx(`span`, {
        children: `项目`
      }), jsxRuntime.jsx(`span`, {
        style: PrimaryRgb_bX.section_aside,
        children: `最近使用`
      })]
    }), jsxRuntime.jsxs(`div`, {
      role: `radiogroup`,
      "aria-label": `项目`,
      style: PrimaryRgb_bX.list,
      children: [i && jsxRuntime.jsx(ProjectRow, {
        path_key: `custom:${i}`,
        name: Helper_1277_cX(i),
        display_path: i,
        meta: ``,
        selected: e.selected_path === i,
        focused: t === `custom:${i}`,
        on_focus: () => n(`custom:${i}`),
        on_blur: () => n(null),
        on_select: () => e.on_select(i),
        is_default: !1
      }), e.projects.map(i => {
        let a = i.path || `default`;
        return jsxRuntime.jsx(ProjectRow, {
          path_key: a,
          name: i.name,
          display_path: i.display_path || i.path,
          meta: i.is_default ? `系统` : Helper_1285_gX(i.last_active_at, r),
          selected: e.selected_path === i.path,
          focused: t === a,
          on_focus: () => n(a),
          on_blur: () => n(null),
          on_select: () => e.on_select(i.path),
          is_default: i.is_default,
          current: i.is_current
        }, a);
      })]
    }), jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_bX.actions,
      children: [jsxRuntime.jsxs(`button`, {
        type: `button`,
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: PrimaryRgb_bX.action_btn,
        onClick: e.on_open_dir_picker,
        children: [jsxRuntime.jsx(Icon, {
          name: `folder`,
          size: 14
        }), `选择文件夹…`]
      }), jsxRuntime.jsxs(`button`, {
        type: `button`,
        className: `sessionDae-btn sessionDae-btn--ghost`,
        style: PrimaryRgb_bX.action_btn,
        onClick: e.on_switch_to_project,
        children: [jsxRuntime.jsx(Icon, {
          name: `folder-plus`,
          size: 14
        }), `新建项目…`]
      })]
    }), jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_bX.default_hint,
      children: [`默认工作区：`, e.default_root || `服务器默认工作区`, ` · `, jsxRuntime.jsx(`button`, {
        type: `button`,
        style: PrimaryRgb_bX.link,
        onClick: e.on_edit_default,
        children: `修改`
      })]
    })]
  });
}

// ── FunctionDeclaration · Input17
export function Input17({
  mobile: e,
  mode: t,
  on_change_mode: n,
  on_close: r,
  preselect_agent: i,
  initial_workspace: a,
  initial_name: o,
  initial_draft: s
}) {
  let c = useConnectionStore(e => e.Send),
    l = useSetProvidersStore(e => e.providers),
    d = useConnectionStore(e => e.cli_backend_caps)?.pi,
    f = React.useRef(`session-` + Date.now()),
    [m, h] = React.useState(``),
    [g, _] = React.useState(s ?? ``),
    v = React.useRef(!1);
  React.useEffect(() => {
    !v.current && o && (v.current = !0, h(o));
  }, [o]);
  let [y, b] = React.useState(``),
    [C, w] = React.useState(``),
    [T, E] = React.useState(``),
    [D, O] = React.useState(!1),
    [k, A] = React.useState(``),
    j = React.useRef(!1),
    M = React.useRef(!1),
    [N, P] = React.useState(`enabled`),
    [ee, F] = React.useState(!0),
    [te, ne] = React.useState(`sessionDae`),
    [re, ie] = React.useState(``),
    [ae, oe] = React.useState(!1),
    [se, ce] = React.useState(!1),
    le = React.useRef(!1),
    ue = React.useRef(!0),
    de = React.useRef(!1);
  React.useEffect(() => (ue.current = !0, () => {
    ue.current = !1;
  }), []);
  let [fe, pe] = React.useState(null),
    [me, he] = React.useState(``),
    [I, L] = React.useState(``),
    [ge, _e] = React.useState(``),
    [ve, ye] = React.useState(``),
    [be, xe] = React.useState(null),
    [Se, Ce] = React.useState(!1),
    [we, Te] = React.useState(``),
    [Ee, et] = React.useState(``),
    [tt, nt] = React.useState(``),
    [rt, it] = React.useState(``),
    at = useSessionStore(e => e.sessions),
    ot = useSessionStore(e => e.active_session_id),
    st = useUiPrefsStore(e => e.prefs.workspace.default_root),
    ct = useUiPrefsStore(e => e.SetDefaultWorkspace),
    lt = useUiPrefsStore(e => e.prefs.workspace.recent ?? []),
    ut = useUiPrefsStore(e => e.RecordRecentWorkspace);
  React.useEffect(() => {
    ApiFetch(`/api/browse-dir`).then(e => e.json()).then(e => {
      if (e && typeof e == `object`) {
        if (typeof e.configured_root == `string` && et(e.configured_root), typeof e.session_data_root == `string` && it(e.session_data_root), typeof e.resolved_root == `string`) nt(e.resolved_root);else if (typeof e.default_workspace_root == `string`) {
          let t = e.default_workspace_root.trim().replace(/\/+$/, ``);
          t.startsWith(`/`) && nt(t);
        }
      }
    }).catch(() => {});
  }, [st]);
  let dt = Workspace_(at, ot, tt, lt);
  React.useEffect(() => {
    fe === null && (a ? (pe(a), he(a)) : pe(Helper_1281_fX(dt)));
  }, [dt, fe, a]), React.useEffect(() => {
    if (t !== `project`) {
      de.current = !1;
      return;
    }
    if (de.current) return;
    if (I) {
      de.current = !0;
      return;
    }
    let e = Helper_1282_pX(fe || tt) || tt;
    e && (L(e), de.current = !0);
  }, [t, I, fe, tt]);
  let ft = fe ?? ``,
    pt = !!Ee && !!tt && Ee !== tt;
  async function mt(e) {
    Ce(!1);
    let t = e.trim();
    if (!t) Te(``), ct(``);else try {
      let e = await (await ApiFetch(`/api/browse-dir?path=${encodeURIComponent(t)}`)).json();
      if (e && typeof e == `object` && `error` in e) {
        Te(typeof e.error == `string` ? e.error : `Invalid directory`);
        return;
      }
      Te(``), ct(t);
    } catch {
      Te(`Failed to validate directory`);
    }
  }
  let ht = useAgentsStore(e => e.agents),
    [gt, _t] = React.useState([]),
    [vt, yt] = React.useState(!1),
    bt = useAgentsStore(e => e.selected_agent),
    xt = useAgentsStore(e => e.selected_agent_source_workspace),
    St = useAgentsStore(e => e.selected_agent_def_cache),
    Ct = useAgentsStore(e => e.SetSelectedAgentWithSource),
    wt = useAgentsStore(e => e.ClearSelectedAgent),
    Tt = useAgentsStore(e => e.last_agent_error),
    Et = useAgentsStore(e => e.ClearAgentError),
    en = gt.length > 0 ? gt : ht,
    tn = en.find(e => e.name === bt),
    nn = function (e) {
      let t = Helper_1272_nX(e);
      return t && t !== `inherit` ? t : ``;
    }(tn),
    rn = function (e) {
      return Helper_1272_nX(e) === `inherit`;
    }(tn),
    an = t === `project` ? `` : ft;
  React.useEffect(() => {
    l.length > 0 && !y && b(l[0].id);
  }, [l]);
  let on = Helper_237_il(l, y),
    sn = on.length === 0;
  React.useEffect(() => {
    if (M.current || j.current || !D || on.length === 0) return;
    let e = ModelDirectory_({
      main_model: T,
      catalog: useModelsStore.getState().models,
      provider_models: on
    });
    e.provider_id && e.provider_id !== y && b(e.provider_id), e.model_id && w(e.model_id), A(e.notice), M.current = !0;
  }, [D, T, on, y]), React.useEffect(() => {
    let e = !1;
    return ApiFetch(`/api/model-settings`).then(e => e.json()).then(t => {
      e || (E(typeof t?.settings?.claude?.main_model == `string` ? t.settings.claude.main_model : ``), O(!0));
    }).catch(() => {
      e || (E(``), O(!0));
    }), () => {
      e = !0;
    };
  }, []), React.useEffect(() => {
    if (!sn) return;
    let e = !1,
      t = 0,
      n = [5e3, 1e4, 3e4, 3e4, 3e4, 3e4],
      r = () => {
        if (e || t >= n.length) return;
        let i = n[t];
        t++, setTimeout(() => {
          e || (Helper_271_nd({
            force: !0
          }), r());
        }, i);
      };
    return r(), () => {
      e = !0;
    };
  }, [sn]), React.useEffect(() => {
    if (!i) {
      wt();
      return;
    }
    let e = en.find(e => e.name === i);
    Ct(i, an.trim() || void 0, e);
  }, []);
  let cn = React.useRef(null),
    ln = React.useRef(0);
  React.useEffect(() => {
    yt(!1), cn.current && clearTimeout(cn.current);
    let e = an.trim(),
      t = ++ln.current;
    return e ? cn.current = setTimeout(() => {
      Helper_292_wd(e).then(({
        agents: e,
        error: n
      }) => {
        ln.current === t && (_t(e), yt(n));
      });
    }, 400) : _t([]), () => {
      ln.current++, cn.current && clearTimeout(cn.current);
    };
  }, [an]);
  function un(e) {
    let t = Helper_13_x(e),
      n = Helper_13_x(tt);
    t && n && t === n ? (pe(``), he(``)) : (pe(e), he(e === `` ? `` : e)), Et();
  }
  function dn(t) {
    e && requestAnimationFrame(() => {
      t.target.scrollIntoView({
        block: `nearest`
      });
    });
  }
  let fn = Thinking_({
      cli_backend_id: te,
      agent_name: bt,
      thinking: N,
      bypass: ee
    }),
    pn = FolderFile_(ge),
    mn = I.trim(),
    hn = t === `project` && !pn.ok ? pn.error : ``,
    gn = mn && !Helper_14_S(mn) ? `父文件夹必须是绝对路径` : ``,
    _n = ve || hn || gn,
    vn = t !== `project` || pn.ok && Helper_14_S(mn);
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsxs(`form`, {
      onSubmit: async function (e) {
        if (e.preventDefault(), le.current) return;
        le.current = !0, ce(!0);
        let n = (e, t) => {
            e(t), le.current = !1, ce(!1);
          },
          i = ``;
        if (t === `project`) {
          let e = FolderFile_(ge);
          if (!e.ok) {
            n(ye, e.error);
            return;
          }
          let t = I.trim();
          if (!Helper_14_S(t)) {
            n(ye, `父文件夹必须是绝对路径`);
            return;
          }
          try {
            let e = Helper_503_u4(),
              i = await ApiFetch(`/api/project-folder`, {
                method: `POST`,
                headers: {
                  "Content-Type": `application/json`
                },
                body: JSON.stringify({
                  parent: t,
                  name: ge.trim()
                })
              }),
              a = await i.json();
            if (!ue.current) return;
            if (!i.ok || typeof a?.path != `string`) {
              n(ye, a?.error || `创建项目失败`);
              return;
            }
            ut(a.path), Helper_505_f4(e, [a.path], `add`), r();
          } catch {
            ue.current && n(ye, `创建项目失败，请检查节点连接`);
          }
          return;
        }
        if (i = ft, !C && !nn) {
          n(ie, `请选择模型`);
          return;
        }
        ie(``), ye(``);
        let a = bt && nn ? `` : C,
          {
            name: o,
            name_is_default: s
          } = function (e, t) {
            let n = e.trim();
            return n ? {
              name: n,
              name_is_default: n === t
            } : {
              name: t,
              name_is_default: !0
            };
          }(m, f.current),
          l = Helper_13_x(i),
          u = Helper_13_x(tt);
        l && l !== u && ut(l), c(SessionCreate_2({
          name: o,
          workspace: i,
          selected_agent: bt,
          selected_agent_source_workspace: xt,
          selected_agent_def_cache: St,
          effective_model: a,
          thinking: N,
          bypass: ee,
          provider_id: y,
          name_is_default: s,
          cli_backend_id: te,
          draft: g
        })), r();
      },
      onKeyDown: e => {
        e.key === `Escape` && r();
      },
      style: ErrorRgb_eZ.form,
      "data-new-session-form": !0,
      "data-mode": t,
      children: [jsxRuntime.jsx(`div`, {
        style: e ? {
          ...ErrorRgb_eZ.body,
          ...ErrorRgb_tZ.body
        } : ErrorRgb_eZ.body,
        children: jsxRuntime.jsxs(`div`, {
          style: e ? {
            ...ErrorRgb_eZ.body_stack,
            ...ErrorRgb_tZ.body_stack
          } : ErrorRgb_eZ.body_stack,
          children: [re && jsxRuntime.jsx(`div`, {
            style: ErrorRgb_eZ.error_box,
            children: re
          }), jsxRuntime.jsx(Input15, {
            mode: t,
            mobile: e,
            projects: dt,
            custom_path: me && me !== tt ? me : ``,
            selected_path: ft,
            default_root: tt,
            on_select: un,
            on_open_dir_picker: () => xe(`workspace`),
            on_switch_to_project: function () {
              I || L(Helper_1282_pX(fe || tt) || tt), ye(``), n(`project`);
            },
            on_switch_to_session: function () {
              ye(``), n(`session`);
            },
            on_edit_default: () => {
              Te(``), Ce(!0);
            },
            parent_path: I,
            folder_name: ge,
            on_change_parent: e => {
              L(e), ye(``);
            },
            on_change_folder_name: e => {
              _e(e), ye(``);
            },
            on_open_parent_picker: () => xe(`parent`),
            project_error: _n
          }), t !== `project` && jsxRuntime.jsxs(jsxRuntime.Fragment, {
            children: [jsxRuntime.jsx(`div`, {
              style: ErrorRgb_eZ.divider
            }), jsxRuntime.jsxs(`div`, {
              children: [jsxRuntime.jsx(`label`, {
                style: ErrorRgb_eZ.label,
                htmlFor: `new-session-name`,
                children: `会话名（可选）`
              }), jsxRuntime.jsx(`input`, {
                id: `new-session-name`,
                style: e ? {
                  ...ErrorRgb_eZ.input,
                  ...ErrorRgb_tZ.input
                } : ErrorRgb_eZ.input,
                className: `sessionDae-input`,
                value: m,
                placeholder: f.current,
                onChange: e => {
                  h(e.target.value), Et();
                },
                onFocus: dn,
                autoFocus: !e
              }), jsxRuntime.jsx(`span`, {
                style: ErrorRgb_eZ.hint,
                children: `留空将自动命名，之后可由 AI 自动重命名。`
              })]
            }), jsxRuntime.jsx(SessionModelView2, {
              mobile: e,
              models: on,
              models_loading: sn,
              model: C,
              concrete_agent_model: nn,
              agent_inherits_model: rn,
              notice: k,
              on_change_model: e => {
                j.current = !0, A(``), w(e);
              }
            }), s ? jsxRuntime.jsxs(`div`, {
              children: [jsxRuntime.jsx(`label`, {
                style: ErrorRgb_eZ.label,
                htmlFor: `new-session-draft`,
                children: `首次消息（交接草稿）`
              }), jsxRuntime.jsx(`textarea`, {
                id: `new-session-draft`,
                style: {
                  ...ErrorRgb_eZ.input,
                  minHeight: 96,
                  resize: `vertical`,
                  fontFamily: `inherit`,
                  lineHeight: 1.5
                },
                className: `sessionDae-input`,
                value: g,
                onChange: e => _(e.target.value),
                onFocus: dn
              }), jsxRuntime.jsx(`span`, {
                style: ErrorRgb_eZ.hint,
                children: `创建后填入新会话输入框，可先修改再按回车发送。`
              })]
            }) : null, jsxRuntime.jsx(Input16, {
              open: ae,
              on_toggle: () => oe(e => !e),
              summary: fn,
              mobile: e,
              cli_backend_id: te,
              pi_bubble_supported: d?.bubble === !0,
              on_change_backend: e => ne(e),
              agents: en,
              selected_agent: bt,
              on_change_agent: function (e, t) {
                Et(), e ? Ct(e, an.trim() || void 0, t) : wt();
              },
              workspace_fetch_error: vt,
              cache_missing: function (e, t) {
                return e ? !t.some(t => t.name === e) : !1;
              }(bt, en),
              providers: l,
              provider_id: y,
              on_change_provider: e => {
                j.current = !0, A(``), b(e);
              },
              thinking: N,
              on_change_thinking: P,
              bypass: ee,
              on_change_bypass: F,
              last_agent_error: Tt,
              session_data_root: rt
            }), pt && jsxRuntime.jsxs(`span`, {
              style: ErrorRgb_eZ.warning_text,
              children: [`配置的默认目录 `, Ee, ` 当前不可用；在其恢复前使用 `, tt, `。`]
            }), we && jsxRuntime.jsx(`span`, {
              style: ErrorRgb_eZ.error_text,
              children: we
            }), Tt && !ae && jsxRuntime.jsx(`div`, {
              style: ErrorRgb_eZ.error_box,
              children: Helper_1275_aX(Tt.code, Tt.agent_name, Tt.fallback_message)
            })]
          })]
        })
      }), jsxRuntime.jsxs(`div`, {
        style: ErrorRgb_eZ.footer,
        children: [jsxRuntime.jsx(`span`, {
          style: ErrorRgb_eZ.footer_hint,
          children: e ? `` : `Enter 创建 · Esc 取消`
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `sessionDae-btn sessionDae-btn--ghost`,
          style: e ? {
            ...ErrorRgb_eZ.cancel_btn,
            ...ErrorRgb_tZ.button
          } : ErrorRgb_eZ.cancel_btn,
          onClick: r,
          children: `取消`
        }), jsxRuntime.jsx(`button`, {
          type: `submit`,
          className: `sessionDae-btn sessionDae-btn--primary`,
          style: e ? {
            ...ErrorRgb_eZ.submit_btn,
            ...ErrorRgb_tZ.button
          } : ErrorRgb_eZ.submit_btn,
          disabled: se || !vn,
          children: t === `project` ? `创建项目` : `创建会话`
        })]
      })]
    }), be === `workspace` && jsxRuntime.jsx(WithInitialPathView, {
      initial_path: tt || void 0,
      on_select: e => {
        un(e), xe(null);
      },
      on_close: () => xe(null)
    }), be === `parent` && jsxRuntime.jsx(WithInitialPathView, {
      title: `选择父文件夹`,
      initial_path: I || tt || void 0,
      on_select: e => {
        L(e), ye(``), xe(null);
      },
      on_close: () => xe(null)
    }), Se && jsxRuntime.jsx(WithInitialPathView, {
      title: `设置默认工作区`,
      initial_path: st || tt || ft || void 0,
      on_select: e => {
        mt(e);
      },
      on_close: () => Ce(!1)
    })]
  });
}

// ── FunctionDeclaration · SessionSettingsView2
export function SessionSettingsView2({
  initial_mode: e,
  on_close: t,
  preselect_agent: n,
  initial_workspace: r,
  initial_name: i,
  initial_draft: a
}) {
  let [o, s] = React.useState(e),
    c = o === `project`;
  return jsxRuntime.jsx(`div`, {
    style: OverlayRgb4.overlay,
    onClick: t,
    children: jsxRuntime.jsxs(`div`, {
      style: OverlayRgb4.dialog,
      onClick: e => e.stopPropagation(),
      children: [jsxRuntime.jsxs(`div`, {
        style: OverlayRgb4.dialog_header,
        children: [jsxRuntime.jsxs(`div`, {
          style: OverlayRgb4.title_block,
          children: [jsxRuntime.jsx(`span`, {
            style: OverlayRgb4.title,
            children: c ? `新建项目` : `新建会话`
          }), jsxRuntime.jsx(`span`, {
            style: OverlayRgb4.subtitle,
            children: c ? `创建或添加项目文件夹，稍后可在项目中发起会话。` : `选择项目，会话使用默认设置即可开始。`
          })]
        }), jsxRuntime.jsx(`button`, {
          style: OverlayRgb4.close_btn,
          className: `sessionDae-btn sessionDae-btn--icon sessionDae-btn--ghost`,
          onClick: t,
          "aria-label": `关闭`,
          children: jsxRuntime.jsx(Icon, {
            name: `close`,
            size: 16
          })
        })]
      }), jsxRuntime.jsx(Input17, {
        mobile: !1,
        mode: o,
        on_change_mode: s,
        on_close: t,
        preselect_agent: n,
        initial_workspace: r,
        initial_name: i,
        initial_draft: a
      })]
    })
  });
}

// ── FunctionDeclaration · Input18
export function Input18({
  on_close: e
}) {
  let [t, n] = React.useState(`dir`),
    [r, i] = React.useState(``),
    [a, o] = React.useState([]),
    [s, c] = React.useState(new Set()),
    [l, d] = React.useState(!1),
    [f, m] = React.useState(``),
    h = Icon_532Icon(),
    g = useConnectionStore(e => e.Send),
    _ = React.useCallback(async e => {
      d(!0), m(``);
      try {
        let t = await (await ApiFetch(`/api/browse-history?path=${encodeURIComponent(e)}`)).json();
        if (`error` in t) {
          m(t.error), o([]);
          return;
        }
        o(t.sessions || []), c(new Set());
      } catch {
        m(`Failed to fetch history`), o([]);
      } finally {
        d(!1);
      }
    }, []);
  function v(e) {
    c(t => {
      let n = new Set(t);
      return n.has(e) ? n.delete(e) : n.add(e), n;
    });
  }
  function y() {
    let e = a.filter(e => !e.already_imported);
    s.size === e.length ? c(new Set()) : c(new Set(e.map(e => e.id)));
  }
  if (t === `dir`) return jsxRuntime.jsx(WithInitialPathView, {
    on_select: function (e) {
      i(e), n(`list`), _(e);
    },
    on_close: e
  });
  let b = a.filter(e => !e.already_imported),
    x = b.length > 0 && s.size === b.length,
    S = [...s].filter(e => a.find(t => t.id === e && !t.already_imported)).length;
  return jsxRuntime.jsx(`div`, {
    style: h ? {
      ...OverlayRgb_oZ.overlay,
      ...OverlayRgb_sZ.overlay
    } : OverlayRgb_oZ.overlay,
    onClick: e,
    children: jsxRuntime.jsxs(`div`, {
      style: h ? {
        ...OverlayRgb_oZ.dialog,
        ...OverlayRgb_sZ.dialog
      } : OverlayRgb_oZ.dialog,
      onClick: e => e.stopPropagation(),
      children: [jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_oZ.header,
        children: [jsxRuntime.jsxs(`div`, {
          style: OverlayRgb_oZ.header_left,
          children: [jsxRuntime.jsx(`button`, {
            style: OverlayRgb_oZ.back_btn,
            onClick: function () {
              n(`dir`), o([]), c(new Set()), m(``);
            },
            title: `Back`,
            "aria-label": `Back`,
            children: jsxRuntime.jsx(Icon, {
              name: `chevron-left`,
              size: 14
            })
          }), jsxRuntime.jsx(`span`, {
            style: OverlayRgb_oZ.title,
            children: `Restore History`
          })]
        }), jsxRuntime.jsx(`button`, {
          style: OverlayRgb_oZ.close_btn,
          onClick: e,
          "aria-label": `关闭`,
          children: jsxRuntime.jsx(Icon, {
            name: `close`,
            size: 16
          })
        })]
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb_oZ.path_bar,
        children: jsxRuntime.jsx(`span`, {
          style: OverlayRgb_oZ.current_path,
          title: r,
          children: Helper_511_y4(r)
        })
      }), f && jsxRuntime.jsx(`div`, {
        style: OverlayRgb_oZ.error,
        children: f
      }), jsxRuntime.jsxs(`div`, {
        style: h ? {
          ...OverlayRgb_oZ.list,
          ...OverlayRgb_sZ.list
        } : OverlayRgb_oZ.list,
        children: [l && jsxRuntime.jsx(`div`, {
          style: OverlayRgb_oZ.empty,
          children: `Scanning history...`
        }), !l && a.length === 0 && !f && jsxRuntime.jsx(`div`, {
          style: OverlayRgb_oZ.empty,
          children: `No historical sessions found for this directory`
        }), !l && a.length > 0 && jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsxs(`div`, {
            style: OverlayRgb_oZ.select_all,
            onClick: y,
            children: [jsxRuntime.jsx(`input`, {
              type: `checkbox`,
              checked: x,
              onChange: y,
              style: OverlayRgb_oZ.checkbox
            }), jsxRuntime.jsxs(`span`, {
              style: {
                fontSize: 11,
                color: DESIGN_TOKENS.ink_muted_48,
                fontWeight: 500
              },
              children: [`Select all (`, b.length, `)`]
            })]
          }), a.map(e => jsxRuntime.jsxs(`div`, {
            style: {
              ...OverlayRgb_oZ.item,
              ...(e.already_imported ? OverlayRgb_oZ.item_disabled : {})
            },
            onClick: () => !e.already_imported && v(e.id),
            children: [jsxRuntime.jsx(`input`, {
              type: `checkbox`,
              checked: s.has(e.id),
              disabled: e.already_imported,
              onChange: () => v(e.id),
              style: OverlayRgb_oZ.checkbox
            }), jsxRuntime.jsxs(`div`, {
              style: OverlayRgb_oZ.item_content,
              children: [jsxRuntime.jsxs(`div`, {
                style: OverlayRgb_oZ.item_name,
                children: [e.name, e.cli_backend_id === `pi` && jsxRuntime.jsx(`span`, {
                  style: OverlayRgb_oZ.pi_badge,
                  children: `pi`
                }), e.already_imported && jsxRuntime.jsx(`span`, {
                  style: OverlayRgb_oZ.imported_badge,
                  children: `imported`
                })]
              }), jsxRuntime.jsxs(`div`, {
                style: OverlayRgb_oZ.item_meta,
                children: [jsxRuntime.jsx(`span`, {
                  style: OverlayRgb_oZ.item_workspace,
                  children: Helper_511_y4(e.workspace)
                }), jsxRuntime.jsx(`span`, {
                  children: Helper_1299_aZ(e.last_active_at)
                })]
              })]
            })]
          }, e.id))]
        })]
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb_oZ.footer,
        children: jsxRuntime.jsxs(`button`, {
          style: {
            ...OverlayRgb_oZ.restore_btn,
            ...(S === 0 ? OverlayRgb_oZ.restore_btn_disabled : {})
          },
          className: `sessionDae-btn`,
          disabled: S === 0,
          onClick: function () {
            let t = a.filter(e => s.has(e.id) && !e.already_imported).map(e => {
              let t = {
                id: e.id,
                name: e.name,
                workspace: e.workspace
              };
              return e.cli_backend_id === `pi` ? {
                ...t,
                cli_backend_id: `pi`
              } : t;
            });
            t.length !== 0 && (g({
              type: `session-restore`,
              sessions: t
            }), e());
          },
          children: [`Restore`, S > 0 ? ` (${S})` : ``]
        })
      })]
    })
  });
}

// ── VariableDeclaration · OverlayRgb_oZ, OverlayRgb_sZ
var OverlayRgb_oZ = {
    overlay: {
      position: `fixed`,
      inset: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      zIndex: 200
    },
    dialog: {
      background: DESIGN_TOKENS.surface_pearl,
      border: `none`,
      borderRadius: 14,
      width: 520,
      maxWidth: `90vw`,
      maxHeight: `70vh`,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`,
      outline: `none`,
      boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)`
    },
    header: {
      padding: `12px 16px`,
      display: `flex`,
      justifyContent: `space-between`,
      alignItems: `center`,
      color: DESIGN_TOKENS.ink,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    header_left: {
      display: `flex`,
      alignItems: `center`,
      gap: 8
    },
    title: {
      fontSize: 16,
      fontWeight: 650,
      letterSpacing: `-0.01em`
    },
    back_btn: {
      width: 26,
      height: 26,
      display: `inline-grid`,
      placeItems: `center`,
      padding: 0,
      background: `transparent`,
      border: `none`,
      borderRadius: 6,
      color: DESIGN_TOKENS.ink,
      cursor: `pointer`
    },
    close_btn: {
      width: 26,
      height: 26,
      display: `inline-grid`,
      placeItems: `center`,
      padding: 0,
      background: `none`,
      border: `none`,
      borderRadius: 6,
      color: DESIGN_TOKENS.ink_muted_48,
      cursor: `pointer`
    },
    path_bar: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      padding: `8px 16px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      background: DESIGN_TOKENS.canvas_parchment
    },
    current_path: {
      flex: 1,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    error: {
      padding: `8px 16px`,
      color: DESIGN_TOKENS.error,
      fontSize: 12,
      background: `rgba(var(--sessionDae-error-rgb), 0.04)`
    },
    list: {
      flex: 1,
      overflowY: `auto`,
      padding: `4px 0`,
      minHeight: 200,
      maxHeight: 360
    },
    select_all: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      padding: `6px 16px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      cursor: `pointer`,
      userSelect: `none`
    },
    item: {
      display: `flex`,
      alignItems: `flex-start`,
      gap: 8,
      padding: `8px 16px`,
      cursor: `pointer`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    item_disabled: {
      opacity: .5,
      cursor: `default`
    },
    item_content: {
      flex: 1,
      minWidth: 0,
      overflow: `hidden`
    },
    item_name: {
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      display: `flex`,
      alignItems: `center`,
      gap: 6
    },
    imported_badge: {
      fontSize: 10,
      color: DESIGN_TOKENS.ink_muted_48,
      background: `rgba(var(--sessionDae-scrim-rgb), 0.04)`,
      border: `1px solid rgba(var(--sessionDae-scrim-rgb), 0.08)`,
      borderRadius: 4,
      padding: `1px 5px`,
      flexShrink: 0
    },
    pi_badge: {
      fontSize: 10,
      color: DESIGN_TOKENS.primary,
      background: `rgba(var(--sessionDae-primary-rgb), 0.08)`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.2)`,
      borderRadius: 4,
      padding: `1px 5px`,
      flexShrink: 0,
      fontWeight: 600
    },
    item_meta: {
      display: `flex`,
      justifyContent: `space-between`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 11,
      marginTop: 2,
      gap: 8
    },
    item_workspace: {
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      flex: 1,
      minWidth: 0
    },
    checkbox: {
      marginTop: 2,
      flexShrink: 0,
      cursor: `pointer`
    },
    empty: {
      padding: 24,
      textAlign: `center`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 13
    },
    footer: {
      padding: `12px 16px`,
      borderTop: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    restore_btn: {
      width: `100%`,
      padding: `8px 0`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13,
      fontWeight: 400,
      cursor: `pointer`
    },
    restore_btn_disabled: {
      opacity: .5,
      cursor: `not-allowed`
    }
  },
  OverlayRgb_sZ = {
    overlay: {
      background: `rgba(var(--sessionDae-overlay-rgb), 0.5)`,
      flexDirection: `column`,
      alignItems: `stretch`,
      justifyContent: `stretch`
    },
    dialog: {
      width: `100%`,
      maxWidth: `100%`,
      height: `100%`,
      maxHeight: `100%`,
      borderRadius: 0,
      flex: 1
    },
    list: {
      maxHeight: `none`,
      minHeight: 0
    }
  };

// ── VariableDeclaration · OverlayRgb_gQ, OverlayRgb_Q
export var OverlayRgb_gQ = {
    overlay: {
      position: `fixed`,
      inset: 0,
      zIndex: 9e3,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      padding: 24,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.36)`
    },
    dialog: {
      width: `min(900px, calc(100vw - 48px))`,
      height: `min(640px, calc(100vh - 48px))`,
      minHeight: 360,
      display: `flex`,
      flexDirection: `column`,
      background: DESIGN_TOKENS.surface_pearl,
      borderRadius: 14,
      boxShadow: `0 20px 80px rgba(var(--sessionDae-overlay-rgb), 0.35)`,
      overflow: `hidden`
    },
    overlay_mobile: {
      position: `fixed`,
      inset: 0,
      zIndex: 9e3,
      display: `flex`,
      flexDirection: `column`,
      padding: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.36)`
    },
    dialog_mobile: {
      width: `100%`,
      height: `100%`,
      display: `flex`,
      flexDirection: `column`,
      background: DESIGN_TOKENS.surface_pearl,
      borderRadius: 0,
      overflow: `hidden`
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      gap: 12,
      padding: `14px 16px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      flexShrink: 0
    },
    header_text: {
      minWidth: 0
    },
    title: {
      color: DESIGN_TOKENS.ink,
      fontSize: 16,
      fontWeight: 700
    },
    subtitle: {
      marginTop: 3,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 13,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    close_btn: {
      width: 32,
      height: 32,
      border: `none`,
      borderRadius: 9999,
      background: DESIGN_TOKENS.canvas_parchment,
      color: DESIGN_TOKENS.ink,
      cursor: `pointer`,
      fontSize: 22,
      lineHeight: 1
    },
    meta: {
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      padding: `10px 16px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      flexShrink: 0
    },
    meta_row: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      minWidth: 0
    },
    meta_label: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontWeight: 600,
      flexShrink: 0
    },
    workspace: {
      color: DESIGN_TOKENS.ink,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 12,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    warning: {
      padding: `8px 10px`,
      borderRadius: 8,
      background: `rgba(var(--sessionDae-error-rgb), 0.08)`,
      border: `1px solid rgba(var(--sessionDae-error-rgb), 0.18)`,
      color: DESIGN_TOKENS.error,
      fontSize: 13,
      fontWeight: 600
    },
    activity: {
      display: `flex`,
      flexDirection: `column`,
      gap: 4,
      padding: `8px 16px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      flexShrink: 0,
      maxHeight: 132,
      overflowY: `auto`
    },
    activity_label: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontWeight: 600
    },
    activity_row: {
      display: `flex`,
      alignItems: `baseline`,
      gap: 10,
      minWidth: 0
    },
    activity_cmd: {
      color: DESIGN_TOKENS.ink,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 12,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`,
      flex: 1,
      minWidth: 0
    },
    activity_exit: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      flexShrink: 0
    },
    terminal_area: {
      flex: 1,
      minHeight: 0,
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      padding: 16
    },
    terminal_label: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontWeight: 600,
      flexShrink: 0
    },
    footer: {
      display: `flex`,
      justifyContent: `flex-end`,
      gap: 10,
      padding: `12px 16px`,
      borderTop: `1px solid ${DESIGN_TOKENS.hairline}`,
      flexShrink: 0
    },
    secondary_btn: {
      padding: `8px 16px`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      background: DESIGN_TOKENS.surface_pearl,
      color: DESIGN_TOKENS.ink,
      cursor: `pointer`,
      fontSize: 13
    },
    danger_btn: {
      padding: `8px 16px`,
      border: `1px solid rgba(var(--sessionDae-error-rgb), 0.2)`,
      borderRadius: 9999,
      background: `rgba(var(--sessionDae-error-rgb), 0.08)`,
      color: DESIGN_TOKENS.error,
      cursor: `pointer`,
      fontSize: 13
    }
  },
  OverlayRgb_Q = `100%`;
