// sessionDae/client/src/modules/sessions/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：sessions — 会话管理：侧栏会话列表、项目分组、置顶/搜索/折叠、会话头与选项、重命名。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { PurpleRgb_J } from "../shared/part-6.ts";
import { BuddyBtnView, DispatchBadge, Helper_524_o3, Helper_525_s3, WithSchedulesView } from "../assistant/part-1.ts";
import { GearAvatarInitial_, Input_, useAuthStore } from "../auth/part-1.ts";
import { SessionCreate_2 } from "../composer/part-1.ts";
import { AuqWaitPillView, StopTask_, useDialogStore } from "../dialogs/part-1.ts";
import { Component_11, Icon, Icon_509Icon, Icons_507_m4, ListSection, WithNameView, WithText, WorkspacePicker } from "../icons/part-1.ts";
import { LocalConfigFooterButton } from "../../features/auth/LocalConfigLauncher.tsx";
import { TeamLauncher } from "../../features/teams/TeamLauncher.tsx";
import { Helper_503_u4, Helper_93_tr, SidebarList, useNodesStore } from "../nodes/part-1.ts";
import { usePrimaryRgbStore } from "../nodes/part-2.ts";
import { Helper_31_re, Resize_ } from "../protocol/part-1.ts";
import { ThemeView, useUiPrefsStore, useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { SessionConfirmView, SessionModel_2, SettingsClose_, WarningRgbView2 } from "../settings/part-2.ts";
import { Helper_13_x, Helper_16_w, Helper_18_E, Helper_19_D, Helper_21_k, Helper_22_A, Helper_24_M, Helper_25_N, Helper_281_fd, Helper_293_Td, Helper_295_ef, Helper_34_oe, Helper_53_it, Helper_70_Ct, Util_294_Ed } from "../shared/part-1.ts";
import { Helper_504_d4, Helper_505_f4, Helper_511_y4, Helper_514_S4, Helper_521_r3, Helper_522_i3, Helper_677_w9, ModelSelect_Sx, Util_683_dS, Util_683_fS } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_684_pS, Helper_685_mS } from "../shared/part-3.ts";
import { DispatchBadge2, GetSessionMapEntry_, Helper_121_ni, Helper_485_g2, Helper_682_uS, Helper_89_wn, Helper_95_rr, SessionMapStore_, WithAgentNameView, useAgentsStore, useConnectionStore, useOpenPreviewStore, usePaneLayoutStore, useSessionStore } from "../store/part-1.ts";
import { WithRoot } from "../transcript/part-1.ts";
import { FilePreview, Helper_17_T, WorkspaceDirectory_ } from "../workspace/part-1.ts";

// ── FunctionDeclaration · SessionNewSession_
function SessionNewSession_(e) {
  return /^session-\d{10,}$/.test(e) ? `新会话` : e;
}

// ── FunctionDeclaration · SessionDelete_
export function SessionDelete_(e, t, n, r) {
  e({
    type: `session-delete`,
    session_id: n,
    ...(r ? {
      side_parent_id: t
    } : {})
  });
}

// ── FunctionDeclaration · SessionRename_2
export function SessionRename_2(e) {
  let t = GetSessionMapEntry_(e);
  if (!t) return;
  let {
    live: n
  } = t;
  if (n.child) return n.linked && n.send({
    type: `session-rename`,
    session_id: n.child,
    side_detach_from: e
  }), Helper_95_rr(e, t), n.child;
}

// ── FunctionDeclaration · SessionRename_3
export function SessionRename_3(e, t, n) {
  for (let [r, i] of SessionMapStore_.getState()) {
    if (i.live.child !== e || !t.trim() || t.trimStart().startsWith(`/`)) continue;
    let a = !i.live.question,
      o = Helper_93_tr(e, `context`);
    if (!a && !i.live.queuedContext && o !== `follow`) break;
    let s = i.live.queuedContext ?? (o === `follow` ? n?.() || `` : i.origin.context || n?.() || ``),
      c = {
        ...i.live,
        question: a ? t.trim() : i.live.question,
        queuedContext: void 0
      };
    return Helper_89_wn(r, {
      ...i,
      live: c
    }), a && c.send({
      type: `session-rename`,
      session_id: e,
      name: Helper_70_Ct(t)
    }), !i.live.queuedContext && (o === `quote` || o === `independent`) ? t : WorkspaceDirectory_(t, s, c.linked ? e : void 0);
  }
  return t;
}

// ── FunctionDeclaration · SessionOptionsView
export function SessionOptionsView({
  session: e,
  transcript: t,
  inspect: n,
  inspectorOpen: r,
  closePane: i
}) {
  let a = React.useRef(null),
    [o, s] = React.useState(!1),
    [c, l] = React.useState(``),
    [d, f] = React.useState(``),
    m = Helper_19_D(c),
    h = e.status === `stopped`,
    g = () => a.current?.close(),
    _ = useConnectionStore(e => e.Send),
    y = e.id;
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`button`, {
      className: `sessionDae-tool`,
      "aria-label": `会话选项`,
      title: `会话选项`,
      "aria-haspopup": `dialog`,
      onClick: () => {
        s(!1), l(e.name), f(``), a.current?.showModal();
      },
      children: jsxRuntime.jsx(WithNameView, {
        name: `more`
      })
    }), jsxRuntime.jsxs(`dialog`, {
      ref: a,
      className: `sessionDae-records sessionDae-session-options`,
      "aria-label": `会话选项`,
      onKeyDown: e => e.stopPropagation(),
      onClick: e => e.stopPropagation(),
      children: [jsxRuntime.jsxs(`header`, {
        children: [jsxRuntime.jsx(`strong`, {
          children: o ? `重命名会话` : `会话选项`
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-tool`,
          "aria-label": `关闭会话选项`,
          onClick: g,
          children: jsxRuntime.jsx(WithNameView, {
            name: `x`
          })
        })]
      }), o ? jsxRuntime.jsxs(`form`, {
        onSubmit: t => {
          t.preventDefault(), m.ok && (m.name !== e.name && _({
            type: `session-rename`,
            session_id: y,
            name: m.name
          }), g());
        },
        children: [jsxRuntime.jsx(`input`, {
          autoFocus: !0,
          "aria-label": `会话名称`,
          maxLength: 64,
          value: c,
          onFocus: e => e.currentTarget.select(),
          onChange: e => l(e.target.value)
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-tool`,
          disabled: !m.ok,
          children: `保存`
        })]
      }) : jsxRuntime.jsxs(`section`, {
        children: [!e.readOnly && jsxRuntime.jsxs(`button`, {
          className: `sessionDae-tool`,
          onClick: () => s(!0),
          children: [jsxRuntime.jsx(WithNameView, {
            name: `edit`
          }), `重命名会话`]
        }), jsxRuntime.jsxs(`button`, {
          className: `sessionDae-tool`,
          onClick: async function () {
            let e = t.current?.();
            f(e ? (await Helper_53_it(e)) ? `已复制当前已加载的问答` : `复制失败，请检查剪贴板权限` : `暂无可复制的对话`);
          },
          title: `复制已加载的用户和助手消息`,
          children: [jsxRuntime.jsx(WithNameView, {
            name: `copy`
          }), `复制会话内容`]
        }), jsxRuntime.jsxs(`button`, {
          className: `sessionDae-tool`,
          onClick: () => {
            g(), r || n();
          },
          children: [jsxRuntime.jsx(WithNameView, {
            name: `info`
          }), `会话检查器`]
        }), !e.readOnly && (h ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsxs(`button`, {
            className: `sessionDae-tool`,
            onClick: () => {
              g(), _({
                type: `session-activate`,
                session_id: y
              });
            },
            children: [jsxRuntime.jsx(WithNameView, {
              name: `play`
            }), `恢复会话`]
          }), jsxRuntime.jsxs(`button`, {
            className: `sessionDae-tool sessionDae-danger`,
            onClick: () => {
              g(), _({
                type: `session-delete`,
                session_id: y
              });
            },
            children: [jsxRuntime.jsx(WithNameView, {
              name: `trash`
            }), `删除会话`]
          })]
        }) : jsxRuntime.jsxs(`button`, {
          className: `sessionDae-tool sessionDae-danger`,
          onClick: () => {
            window.confirm(`确定停止会话「` + e.name + `」？`) && (g(), _({
              type: `session-stop`,
              session_id: y
            }));
          },
          children: [jsxRuntime.jsx(WithNameView, {
            name: `stop`
          }), `停止会话`]
        })), jsxRuntime.jsxs(`button`, {
          className: `sessionDae-tool`,
          onClick: e => {
            g(), i(e);
          },
          children: [jsxRuntime.jsx(WithNameView, {
            name: `x`
          }), `关闭窗格`]
        }), d && jsxRuntime.jsx(`p`, {
          role: `status`,
          children: d
        })]
      })]
    })]
  });
}

// ── FunctionDeclaration · SessionNewSession_2
export function SessionNewSession_2(e) {
  if (!e || e.length === 0) return `已写入 ~/.claude/settings.json`;
  let t = e.filter(e => e.family !== ModelSelect_Sx),
    n = e.filter(e => e.family === ModelSelect_Sx),
    r = [];
  if (t.length > 0) {
    let e = t.map(e => `${e.family} 的 ${e.model}`).join(`、`);
    r.push(`${e} 被网关拒绝 —— 派生子代理时会自动回退到主线程模型`);
  }
  if (n.length > 0) {
    let e = n.map(e => e.model).join(`、`);
    r.push(`主模型 ${e} 被网关拒绝 —— 新会话使用该模型可能失败`);
  }
  return `已写入 ~/.claude/settings.json,但 ${r.join(`;`)}`;
}

// ── FunctionDeclaration · WorkspaceBranchesView
export function WorkspaceBranchesView({
  at_home: e,
  on_new_session: t,
  mobile: n,
  on_session_selected: r
}) {
  let i = Helper_16_w(useSessionStore(e => e.sessions), SessionMapStore_(e => Helper_121_ni(e).join(`,`))),
    [a, o] = React.useState(``),
    [s, c] = React.useState(!1),
    [l, d] = React.useState(() => {
      try {
        return localStorage.getItem(`sessionDae.html.dense`) === `true`;
      } catch {
        return !1;
      }
    }),
    f = `sessionDae.recent.` + location.pathname,
    m = `sessionDae.projects.` + location.pathname,
    [h, g] = React.useState(() => Helper_684_pS(m + `.pins`)),
    [_, b] = React.useState(() => Helper_684_pS(m + `.order`)),
    [S, C] = React.useState({});
  React.useEffect(() => C({}), [a]);
  let [D, O] = React.useState(() => Helper_684_pS(f)),
    P = useUiPrefsStore(e => e.prefs.sidebar.view ?? `status`),
    ee = useUiPrefsStore(e => e.SetSidebarView),
    F = P === `project`,
    te = `sessionDae.sidebar.folds.` + location.pathname,
    [ne, re] = React.useState(() => {
      try {
        let e = JSON.parse(localStorage.getItem(te) || `{}`);
        return Object.fromEntries(Object.entries(e).filter(([e, t]) => !e.startsWith(`project:`) && typeof t == `boolean`));
      } catch {
        return {};
      }
    });
  React.useEffect(() => {
    try {
      localStorage.setItem(te, JSON.stringify(Object.fromEntries(Object.entries(ne).filter(([e]) => !e.startsWith(`project:`)))));
    } catch {}
  }, [te, ne]);
  function ie(e, t) {
    (F && a.trim() && !s ? C : re)(n => ({
      ...n,
      [e]: !t
    }));
  }
  let ae = React.useRef(null),
    se = useSessionStore(e => e.active_session_id),
    ce = usePrimaryRgbStore(),
    le = useConnectionStore(e => e.Send),
    ue = useAgentsStore(e => e.agents),
    de = useAgentsStore(e => e.fetch_error),
    fe = useAgentsStore(e => e.RefreshAgents),
    pe = useOpenPreviewStore(e => e.OpenPreview),
    me = Helper_293_Td(ue, useUiPrefsStore(e => e.prefs.sidebar.agent_order ?? [])),
    he = useNodesStore(e => e.standalone_mode),
    I = useNodesStore(e => e.current_node_id),
    L = Helper_503_u4(I),
    [, ge] = React.useState(0),
    _e = Helper_504_d4(L),
    ve = JSON.stringify([...new Set(i.map(e => Helper_13_x(e.workspace || ``)).filter(Boolean))]);
  React.useEffect(() => {
    function e(e) {
      let t = e.detail;
      (t?.key ?? e.key) === L && (ge(e => e + 1), t?.path && (useUiPrefsStore.getState().SetSidebarView(`project`), o(``), c(!1), re(e => ({
        ...e,
        [`project:` + t.path]: !1
      }))));
    }
    window.addEventListener(`sessionDae-projects`, e), window.addEventListener(`storage`, e);
    try {
      Helper_505_f4(L, JSON.parse(ve), `remember`);
    } catch {}
    return () => {
      window.removeEventListener(`sessionDae-projects`, e), window.removeEventListener(`storage`, e);
    };
  }, [L, ve]);
  let ye = useUiPrefsStore(e => e.SetAgentOrder),
    [be, xe] = React.useState(null),
    [Se, Ce] = React.useState(null),
    [we, Te] = React.useState(!1),
    Ee = React.useRef(null);
  function et(e, t) {
    e.dataTransfer.effectAllowed = `move`, e.dataTransfer.setData(`text/plain`, t), Ee.current = t, xe(t);
  }
  function tt(e, t) {
    if (!Ee.current) return;
    e.preventDefault(), e.dataTransfer.dropEffect = `move`;
    let n = e.currentTarget.getBoundingClientRect(),
      r = e.clientY - n.top < n.height / 2 ? `before` : `after`;
    Se && Se.name === t && Se.position === r || Ce({
      name: t,
      position: r
    });
  }
  function nt(e, t) {
    e.preventDefault();
    let n = Ee.current ?? be;
    if (Ee.current = null, xe(null), Ce(null), !n || n === t) return;
    let r = e.currentTarget.getBoundingClientRect(),
      i = Se && Se.name === t ? Se.position : e.clientY - r.top < r.height / 2 ? `before` : `after`,
      a = Helper_677_w9(me.map(e => e.name), n, t, i);
    ye(a);
  }
  function rt() {
    Ee.current = null, xe(null), Ce(null);
  }
  let [at, ot] = React.useState(!1),
    [st, ct] = React.useState(!1),
    lt = useAuthStore(e => e.login),
    ut = useAuthStore(e => e.LoadStatus),
    [bt, xt] = React.useState(() => {
      try {
        let e = Number(localStorage.getItem(`sessionDae.nav-width`));
        return e >= Util_683_dS && e <= Util_683_fS ? e : void 0;
      } catch {}
    }),
    St = React.useCallback(e => {
      xt(e);
      try {
        e == null ? localStorage.removeItem(`sessionDae.nav-width`) : localStorage.setItem(`sessionDae.nav-width`, String(e));
      } catch {}
    }, []),
    Ct = useUiPrefsStore(e => e.prefs.sidebar.collapsed),
    wt = useUiPrefsStore(e => e.SetSidebarCollapsed),
    [Tt, Et] = React.useState(null),
    en = Resize_(),
    tn = Helper_22_A(en, Tt ?? bt),
    nn = Math.floor(Helper_22_A(en, Util_683_fS)),
    rn = React.useRef(!1),
    an = React.useRef(0),
    on = React.useRef(tn),
    sn = React.useRef(null);
  sn.current = Tt;
  let cn = React.useCallback(e => {
      if (!rn.current) return;
      let t = e.clientX - an.current,
        n = Math.round(Helper_22_A(window.innerWidth, on.current + t));
      Et(n);
    }, []),
    ln = React.useCallback(() => {
      if (!rn.current) return;
      rn.current = !1, document.body.style.cursor = ``, document.body.style.userSelect = ``;
      let e = sn.current;
      Et(null), e != null && St(e);
    }, [St]);
  React.useEffect(() => (window.addEventListener(`mousemove`, cn), window.addEventListener(`mouseup`, ln), () => {
    window.removeEventListener(`mousemove`, cn), window.removeEventListener(`mouseup`, ln);
  }), [cn, ln]), React.useEffect(() => {
    ut();
  }, [ut]);
  function un(e) {
    Helper_682_uS(e), r?.();
  }
  function dn(e, t) {
    e.stopPropagation(), le({
      type: `session-activate`,
      session_id: t
    });
  }
  function fn(e, t) {
    e.stopPropagation(), le({
      type: `session-stop`,
      session_id: t
    });
  }
  function pn(e, t) {
    e.stopPropagation(), i.find(e => e.id === t)?.status === `stopped` && le({
      type: `session-delete`,
      session_id: t
    });
  }
  function mn(e) {
    t({
      preselect_agent: e.name
    });
  }
  function hn(e) {
    pe(e.name);
  }
  let gn = (e, t) => e.id < t.id ? -1 : +(e.id > t.id),
    _n = (e, t) => {
      let n = Number.isFinite(e.createdAt) ? e.createdAt : 0,
        r = (Number.isFinite(t.createdAt) ? t.createdAt : 0) - n;
      return r === 0 ? gn(e, t) : r;
    },
    vn = e => Number.isFinite(e.stoppedAt) ? e.stoppedAt : Number.isFinite(e.lastActiveAt) ? e.lastActiveAt : Number.isFinite(e.createdAt) ? e.createdAt : 0,
    yn = (e, t) => {
      let n = vn(t) - vn(e);
      return n === 0 ? gn(e, t) : n;
    },
    bn = i.filter(e => Helper_34_oe(e.status)).sort(_n),
    xn = i.filter(e => e.status === `stopped`).sort(yn),
    Cn = n ? !we : Ct.agents;
  React.useEffect(() => {
    if (!n && se) {
      try {
        sessionStorage.setItem(`sessionDae.workspace.last`, se);
      } catch {}
      let e = [se, ...Helper_684_pS(f).filter(e => e !== se)].slice(0, 200);
      O(e), Helper_685_mS(f, e);
    }
  }, [n, se]);
  let wn = a.trim().toLowerCase(),
    Tn = !!wn || s,
    En = Icon_509Icon(wn ? `search` : s ? `recent` : F ? `project` : `status`, i.length > 0),
    er = React.useRef(null),
    tr = Tn ? i.filter(e => (!s || D.includes(e.id)) && [e.name, SessionNewSession_(e.name), e.workspace, e.features.model].some(e => e?.toLowerCase().includes(wn))).sort((e, t) => {
      let n = e => D.includes(e) ? D.indexOf(e) : 1 / 0;
      return (s ? n(e.id) - n(t.id) : 0) || t.lastActiveAt - e.lastActiveAt || t.createdAt - e.createdAt;
    }) : [],
    nr = F && !!wn && !s,
    rr = new Set(tr.map(e => e.id)),
    ir = Helper_17_T(nr ? bn.filter(e => rr.has(e.id)) : bn, nr ? xn.filter(e => rr.has(e.id)) : xn);
  for (let e of _e.saved) ir.has(e) || nr && !e.toLowerCase().includes(wn) || ir.set(e, {
    active: [],
    history: []
  });
  for (let e of _e.hidden) ir.delete(e);
  let ar = Helper_24_M([...ir.keys()], h, _),
    {
      main: or,
      archived: sr
    } = nr ? {
      main: ar,
      archived: []
    } : Helper_18_E(ar, ir, h),
    cr = nr ? S : ne,
    lr = F && !e ? i.find(e => e.id === se) : void 0,
    ur = lr && Helper_13_x(lr.workspace || ``),
    dr = lr?.status === `stopped` ? `history-v2` : `active`,
    fr = React.useRef(se);
  React.useEffect(() => {
    let e = fr.current !== se;
    fr.current = se, e && ur !== void 0 && re(e => ({
      ...e,
      [`project:` + ur]: !1,
      [dr + `:` + ur]: !1
    }));
  }, [se, ur, dr]);
  function pr(t, r, i) {
    if (!r.length) return null;
    let a = (t === `history` ? `history-v2` : t) + `:` + i,
      o = cr[a] ?? (t === `history` && !nr),
      s = Helper_525_s3(r);
    return jsxRuntime.jsx(ListSection, {
      label: t === `active` ? `Active` : `History`,
      count: s.length,
      collapsed: o,
      on_toggle: () => ie(a, o),
      max_body_height: 240,
      accent: t === `active` ? DESIGN_TOKENS.success : DESIGN_TOKENS.ink_muted_48,
      children: s.map(t => jsxRuntime.jsx(SessionCardTopView, {
        session: t.session,
        is_active: !e && t.session.id === se,
        on_select: un,
        on_activate: dn,
        on_stop: fn,
        on_delete: pn,
        mobile: n,
        depth: t.depth,
        active_children: t.active_children,
        assistant_owned: t.assistant_owned === !0
      }, t.session.id))
    });
  }
  function mr(e, i) {
    let a = ir.get(e),
      s = h.includes(e),
      c = e.split(/[\\/]/).filter(Boolean).pop() || e || `默认工作区`,
      l = `project:` + e,
      u = cr[l] ?? !nr;
    return jsxRuntime.jsxs(`section`, {
      className: `sessionDae-workspace-tree`,
      children: [jsxRuntime.jsxs(`div`, {
        className: `sessionDae-workspace-folder`,
        draggable: !nr && !n && !i,
        onDragEnd: () => {
          er.current = null;
        },
        onDragStart: t => {
          i || (er.current = e, t.dataTransfer.setData(`application/x-sessiondae-project`, JSON.stringify(e)), t.dataTransfer.effectAllowed = `move`);
        },
        onDragOver: t => {
          if (!i && !nr && t.dataTransfer.types.includes(`application/x-sessiondae-project`)) {
            let n = er.current;
            if (n === null || n === e || h.includes(n) !== s) return;
            t.preventDefault(), t.currentTarget.dataset.drop = or.indexOf(n) < or.indexOf(e) ? `after` : `before`;
          }
        },
        onDragLeave: e => {
          delete e.currentTarget.dataset.drop;
        },
        onDrop: t => {
          delete t.currentTarget.dataset.drop;
          let n = t.dataTransfer.getData(`application/x-sessiondae-project`),
            r;
          if (i || !n || nr) return;
          t.preventDefault();
          try {
            r = JSON.parse(n);
          } catch {
            return;
          }
          if (r !== er.current || !or.includes(r) || r === e || h.includes(r) !== s) return;
          let a = Helper_25_N(or, r, e);
          b(a), Helper_685_mS(m + `.order`, a);
        },
        children: [jsxRuntime.jsxs(`button`, {
          type: `button`,
          title: e || c,
          "aria-expanded": !u,
          onClick: () => ie(l, u),
          children: [jsxRuntime.jsx(Component_11, {}), jsxRuntime.jsx(`span`, {
            children: jsxRuntime.jsx(WithText, {
              text: c
            })
          }), jsxRuntime.jsx(WithNameView, {
            name: `right`,
            size: 13,
            className: `sessionDae-fold-chevron`
          }), u && jsxRuntime.jsx(`small`, {
            children: a.active.length + a.history.length
          })]
        }), e && jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsx(`button`, {
            className: `sessionDae-path-copy`,
            type: `button`,
            title: `复制路径`,
            "aria-label": `复制 ` + c + ` 路径`,
            onClick: async () => {
              let t = await Helper_53_it(e);
              useUiPrefsUpdateStore.getState().ShowToast(t ? `success` : `error`, t ? `路径已复制` : `复制失败`);
            },
            children: jsxRuntime.jsx(WithNameView, {
              name: `copy`,
              size: 15
            })
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-project-pin`,
            type: `button`,
            "aria-pressed": s,
            title: s ? `取消置顶项目` : `置顶项目`,
            "aria-label": (s ? `取消置顶项目 ` : `置顶项目 `) + c,
            onClick: () => {
              let t = s ? h.filter(t => t !== e) : [...h, e];
              g(t), Helper_685_mS(m + `.pins`, t);
            },
            children: jsxRuntime.jsx(WithNameView, {
              name: `pin`,
              size: 15
            })
          })]
        }), !(he && I === null) && jsxRuntime.jsxs(`button`, {
          className: `sessionDae-project-create`,
          type: `button`,
          "aria-label": `在 ` + c + ` 中新建会话`,
          title: `在 ` + (e || c) + ` 中新建会话`,
          onClick: () => {
            let n = a.active.find(e => e.id === se) ?? a.active[0] ?? a.history[0];
            if (!e || !n?.features?.model || n.readOnly) {
              t({
                initial_workspace: e || void 0
              });
              return;
            }
            let i = useConnectionStore.getState();
            if (i.status !== `connected` || i.awaiting_hello || i.node_gate || Helper_485_g2(i)) {
              useUiPrefsUpdateStore.getState().ShowToast(`error`, `连接未就绪，请稍后再试`);
              return;
            }
            let s = Date.now(),
              c = ae.current;
            c?.path === e && s - c.time < 800 || (ae.current = {
              path: e,
              time: s
            }, le(SessionCreate_2({
              name: `session-` + s,
              name_is_default: !0,
              workspace: e,
              selected_agent: ``,
              selected_agent_source_workspace: void 0,
              selected_agent_def_cache: void 0,
              effective_model: n.features.model,
              provider_id: n.features.provider,
              thinking: n.features.thinking,
              cli_backend_id: n.cliBackendId,
              bypass: !0
            })), u && ie(l, u), o(``), r?.());
          },
          children: [jsxRuntime.jsx(WithNameView, {
            name: `plus`,
            size: 14
          }), jsxRuntime.jsx(`span`, {
            children: `新建会话`
          })]
        })]
      }), !u && jsxRuntime.jsxs(`div`, {
        className: `sessionDae-workspace-branches`,
        children: [!a.active.length && !a.history.length && jsxRuntime.jsx(`div`, {
          className: `sessionDae-folder-empty`,
          children: `暂无会话`
        }), pr(`active`, a.active, e), pr(`history`, a.history, e)]
      })]
    }, e);
  }
  let hr = n ? {
    ...PurpleRgb_J.command_util_btn,
    height: 44,
    minHeight: 44
  } : PurpleRgb_J.command_util_btn;
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-workspace-nav`,
    style: {
      ...PurpleRgb_J.container,
      ...(n ? {
        width: `100%`,
        minWidth: `100%`
      } : {
        width: tn,
        minWidth: tn
      })
    },
    children: [jsxRuntime.jsxs(`div`, {
      className: `sessionDae-workspace-head`,
      style: PurpleRgb_J.header,
      children: [jsxRuntime.jsx(WorkspacePicker, {
        project: F,
        change: t => {
          ee(t ? `project` : `status`), o(``), c(!1);
          let n = i.find(e => e.id === se);
          if (n && !e && !t) {
            let e = n.status === `stopped` ? `history-v2` : `active`;
            re(t => ({
              ...t,
              [e + `:undefined`]: !1
            }));
          }
        }
      }), jsxRuntime.jsxs(`span`, {
        style: {
          display: `flex`,
          alignItems: `center`,
          gap: 4
        },
        children: [jsxRuntime.jsx(BuddyBtnView, {
          on_opened: r
        }), jsxRuntime.jsx(SessionConfirmView, {}), jsxRuntime.jsx(ThemeView, {}), jsxRuntime.jsx(GearAvatarInitial_, {
          login: lt,
          on_click: () => {
            lt.state === `logged-in` ? ct(!0) : ot(!0);
          }
        })]
      })]
    }), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-session-find`,
      children: [jsxRuntime.jsxs(`div`, {
        className: `sessionDae-filter`,
        children: [jsxRuntime.jsx(WithNameView, {
          name: `search`,
          size: 14
        }), jsxRuntime.jsx(`input`, {
          type: `text`,
          "aria-label": `搜索会话或项目`,
          placeholder: `搜索会话或项目`,
          autoComplete: `off`,
          value: a,
          onChange: e => o(e.target.value),
          onKeyDown: e => {
            if (e.nativeEvent.isComposing) return;
            e.key === `Escape` && (e.stopPropagation(), o(``), c(!1), Tn || e.currentTarget.blur());
            let t = En.current?.querySelector(`.sessionDae-session-row`);
            Tn && e.key === `Enter` && (e.preventDefault(), t?.click()), e.key === `ArrowDown` && (e.preventDefault(), t?.focus());
          }
        }), a ? jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `清空搜索`,
          onClick: () => o(``),
          children: jsxRuntime.jsx(WithNameView, {
            name: `x`,
            size: 13
          })
        }) : !n && jsxRuntime.jsx(`kbd`, {
          children: `⌘K`
        })]
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-tool`,
        type: `button`,
        title: `最近使用`,
        "aria-label": `最近使用`,
        "aria-pressed": s,
        onClick: () => c(!s),
        children: jsxRuntime.jsx(WithNameView, {
          name: `history`,
          size: 15
        })
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-tool`,
        type: `button`,
        title: l ? `显示路径、模型和费用` : `切换紧凑模式，保留会话状态`,
        "aria-label": `紧凑模式`,
        "aria-pressed": l,
        onClick: () => {
          d(!l);
          try {
            localStorage.setItem(`sessionDae.html.dense`, String(!l));
          } catch {}
        },
        children: jsxRuntime.jsx(WithNameView, {
          name: `density`,
          size: 15
        })
      })]
    }), jsxRuntime.jsx(Icons_507_m4.Provider, {
      value: wn,
      children: jsxRuntime.jsxs(`div`, {
        ref: En,
        style: PurpleRgb_J.list,
        onKeyDown: e => {
          let t = e.target;
          if (!t.matches(`.sessionDae-session-row`) || ![`ArrowDown`, `ArrowUp`].includes(e.key)) return;
          e.preventDefault();
          let n = Array.from(e.currentTarget.querySelectorAll(`.sessionDae-session-row`)),
            r = n.indexOf(t) + (e.key === `ArrowDown` ? 1 : -1);
          r < 0 ? e.currentTarget.parentElement?.querySelector(`.sessionDae-session-find input`)?.focus() : n[r]?.focus();
        },
        className: l ? `sessionDae-sidebar-list sessionDae-dense` : `sessionDae-sidebar-list`,
        children: [!Tn && (ue.length > 0 || de) && jsxRuntime.jsx(ListSection, {
          label: `Agents`,
          count: ue.length,
          count_override: de ? `!` : void 0,
          collapsed: Cn,
          on_toggle: () => n ? Te(e => !e) : function (e) {
            wt(e, !Ct[e]);
          }(`agents`),
          accent: DESIGN_TOKENS.purple,
          max_body_height: 260,
          header_extra: jsxRuntime.jsx(`button`, {
            style: PurpleRgb_J.refresh_btn,
            className: `sessionDae-btn sessionDae-btn--icon`,
            onClick: e => {
              e.stopPropagation(), fe();
            },
            title: `Refresh agents`,
            "aria-label": `Refresh agents`,
            children: jsxRuntime.jsx(WithNameView, {
              name: `restart`,
              size: 12
            })
          }),
          children: de ? jsxRuntime.jsxs(`div`, {
            style: PurpleRgb_J.agent_error,
            children: [`Failed to load agents`, jsxRuntime.jsx(`button`, {
              style: PurpleRgb_J.agent_retry_btn,
              onClick: () => fe(),
              children: `Retry`
            })]
          }) : me.map(e => jsxRuntime.jsx(FilePreview, {
            agent: e,
            on_click: mn,
            on_preview: hn,
            dragging: be === e.name,
            drop_indicator: Se && Se.name === e.name ? Se.position : null,
            on_drag_start: et,
            on_drag_over: tt,
            on_drop: nt,
            on_drag_end: rt
          }, e.name))
        }), nr && !ar.length && jsxRuntime.jsx(`div`, {
          className: `sessionDae-workspace-empty`,
          children: `没有匹配的会话`
        }), Tn && !nr ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsxs(`div`, {
            className: `sessionDae-results-label`,
            children: [wn ? `搜索结果` : `最近使用`, ` · `, tr.length]
          }), tr.length === 0 && jsxRuntime.jsx(`div`, {
            className: `sessionDae-workspace-empty`,
            children: `没有匹配的会话`
          }), tr.map(t => jsxRuntime.jsx(SessionCardTopView, {
            session: t,
            is_active: !e && t.id === se,
            on_select: un,
            on_activate: dn,
            on_stop: fn,
            on_delete: pn,
            mobile: n,
            assistant_owned: Helper_524_o3(t)
          }, t.id))]
        }) : F ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [or.map(e => mr(e, !1)), sr.length > 0 && !nr && jsxRuntime.jsx(ListSection, {
            label: `归档`,
            count: sr.length,
            collapsed: cr.archive ?? !0,
            on_toggle: () => ie(`archive`, cr.archive ?? !0),
            accent: DESIGN_TOKENS.ink_muted_48,
            children: sr.map(e => mr(e, !0))
          })]
        }) : jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [pr(`active`, bn), pr(`history`, xn)]
        }), !Tn && (F ? or.length === 0 && sr.length === 0 : i.length === 0) && jsxRuntime.jsx(`div`, {
          style: {
            color: DESIGN_TOKENS.faint,
            fontSize: 12,
            textAlign: `center`,
            padding: 16
          },
          children: `暂无会话`
        })]
      })
    }), at && jsxRuntime.jsx(Input_, {
      on_close: () => ot(!1)
    }), st && jsxRuntime.jsx(SettingsClose_, {
      on_close: () => ct(!1)
    }), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-workspace-footer`,
      style: PurpleRgb_J.footer,
      children: [jsxRuntime.jsx(SidebarList, {}), jsxRuntime.jsxs(`div`, {
        className: `sessionDae-workspace-primary`,
        style: PurpleRgb_J.command_card,
        children: [!(he && I === null) && jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsxs(`button`, {
            style: n ? {
              ...PurpleRgb_J.new_btn,
              ...PurpleRgb_J.new_btn_mobile
            } : PurpleRgb_J.new_btn,
            className: `sessionDae-btn sessionDae-btn--primary`,
            onClick: () => t(),
            children: [jsxRuntime.jsx(WithNameView, {
              name: `plus`,
              size: 14
            }), `新建会话`]
          }), jsxRuntime.jsxs(`button`, {
            style: n ? {
              ...PurpleRgb_J.new_project_btn,
              ...PurpleRgb_J.new_btn_mobile
            } : PurpleRgb_J.new_project_btn,
            className: `sessionDae-btn sessionDae-btn--secondary`,
            onClick: () => t({
              mode: `project`
            }),
            children: [jsxRuntime.jsx(WithNameView, {
              name: `folderPlus`,
              size: 14
            }), `新建项目`]
          })]
        }), jsxRuntime.jsxs(`div`, {
          style: PurpleRgb_J.command_utils,
          children: [jsxRuntime.jsxs(`button`, {
            style: hr,
            className: `sessionDae-btn sessionDae-btn--ghost`,
            onClick: () => ce.OpenModal(),
            title: `打开反馈表单（非交互模式）`,
            "aria-label": `open feedback form`,
            children: [jsxRuntime.jsx(WithNameView, {
              name: `chat`,
              size: 14
            }), `提交反馈`]
          }), jsxRuntime.jsx(LocalConfigFooterButton, {
            mobile: n
          }), jsxRuntime.jsx(TeamLauncher, {
            mobile: n
          })]
        })]
      })]
    }), !n && jsxRuntime.jsx(`div`, {
      className: `sessionDae-nav-grip`,
      role: `separator`,
      "aria-label": `调整侧栏宽度`,
      "aria-orientation": `vertical`,
      "aria-valuemin": Util_683_dS,
      "aria-valuemax": nn,
      "aria-valuenow": Math.round(tn),
      tabIndex: 0,
      onKeyDown: e => {
        let t = Helper_21_k(e.key, e.shiftKey, tn, Util_683_dS, nn);
        t !== void 0 && (e.preventDefault(), St(t));
      },
      style: PurpleRgb_J.drag_handle,
      title: `拖动调整宽度，双击恢复默认`,
      onDoubleClick: () => St(),
      onMouseDown: function (e) {
        rn.current = !0, an.current = e.clientX, on.current = tn, document.body.style.cursor = `col-resize`, document.body.style.userSelect = `none`;
      }
    })]
  });
}

// ── FunctionDeclaration · SessionCardTopView
function SessionCardTopView({
  session: e,
  is_active: t,
  on_select: n,
  on_activate: r,
  on_stop: i,
  on_delete: a,
  mobile: o,
  depth: s = 0,
  active_children: c = 0,
  assistant_owned: l = !1
}) {
  let [d, f] = React.useState(!1),
    m = e.status === `stopped`,
    h = e.status === `suspended`,
    g = useDialogStore(t => t.dialogs_.get(e.id)),
    _ = Date.now(),
    y = function (e, t, n, r) {
      return e === `stopped` || e === `suspended` ? !1 : t ? !0 : function (e, t) {
        return e != null && e.auqDeadlineAt != null && e.auqDeadlineAt > t;
      }(n, r);
    }(e.status, e.pendingDialog != null || g !== void 0 && g.active && g.open !== void 0, e.dispatchMeta, _),
    b = Helper_295_ef(e.pendingDialog?.openedAt, _),
    [, x] = React.useState(0);
  React.useEffect(() => {
    if (!y) return;
    let e = setInterval(() => x(e => e + 1), Util_294_Ed);
    return () => clearInterval(e);
  }, [y]);
  let S = o ? `` : `sessionDae-session-stop`,
    C = Helper_522_i3(Helper_31_re(e), e.exitCode, e.bg ?? 0, e.pendingSchedules?.length ?? 0),
    w = StopTask_(Helper_31_re(e), e.exitCode, e.bg ?? 0, e.pendingSchedules?.length ?? 0, y),
    T = jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [jsxRuntime.jsx(DispatchBadge2, {
        count: c
      }), jsxRuntime.jsx(WithSchedulesView, {
        schedules: e.pendingSchedules
      }), jsxRuntime.jsx(DispatchBadge, {
        show: l
      })]
    }),
    E = usePaneLayoutStore(e => e.root),
    D = usePaneLayoutStore(e => e.fullscreen_return_layout_?.root ?? null),
    O = E ? Helper_281_fd(E, e.id) : null,
    k = D ? Helper_281_fd(D, e.id) : null,
    A = O ? E : D,
    j = O ?? k;
  return t ? jsxRuntime.jsx(`div`, {
    className: `sessionDae-card sessionDae-session-row sessionDae-session-active`,
    style: {
      position: `relative`,
      cursor: `pointer`
    },
    tabIndex: 0,
    "data-state": e.status,
    "aria-current": t,
    "data-child": s === 1,
    "data-editing": d,
    onKeyDown: t => {
      t.target === t.currentTarget && (t.key === `Enter` || t.key === ` `) && (t.preventDefault(), n(e));
    },
    onClick: () => n(e),
    draggable: !0,
    onDragStart: t => {
      t.dataTransfer.setData(`application/x-session-id`, e.id), t.dataTransfer.effectAllowed = `move`;
    },
    children: jsxRuntime.jsxs(`div`, {
      style: {
        ...PurpleRgb_J.card,
        ...PurpleRgb_J.card_active,
        position: `relative`,
        zIndex: 1,
        ...(o ? {
          minHeight: 44
        } : {}),
        ...(s === 1 ? {
          paddingLeft: o ? 18 : 26,
          paddingTop: 4,
          paddingBottom: 4
        } : {})
      },
      children: [jsxRuntime.jsxs(`div`, {
        className: `sessionDae-session-card-top`,
        style: PurpleRgb_J.card_header,
        children: [jsxRuntime.jsxs(`span`, {
          style: PurpleRgb_J.card_title,
          children: [jsxRuntime.jsx(`span`, {
            role: `img`,
            "aria-label": w,
            title: w,
            className: C.pulse ? C.slow ? `sessionDae-led-pulse-slow` : `sessionDae-led-pulse` : `sessionDae-led`,
            style: {
              background: C.color,
              boxShadow: `0 0 4px ${Helper_521_r3(C.color)}`,
              marginRight: 6
            }
          }), jsxRuntime.jsx(SessionNameView, {
            session: e,
            editing: d,
            set_editing: f
          }), jsxRuntime.jsx(WarningRgbView2, {
            source: e.importedFrom
          }), jsxRuntime.jsx(WithAgentNameView, {
            agentName: e.agent,
            agentModel: e.agentModel
          }), T]
        }), A && j && A.type === `split` && jsxRuntime.jsx(`span`, {
          style: {
            display: `inline-flex`,
            alignItems: `center`,
            marginRight: 4
          },
          children: jsxRuntime.jsx(WithRoot, {
            root: A,
            highlight_pane_id: j,
            on_focus_pane: () => n(e)
          })
        }), jsxRuntime.jsxs(`span`, {
          className: `sessionDae-history-controls`,
          onDoubleClick: e => e.stopPropagation(),
          children: [m && !e.readOnly && jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--icon ${S}`,
            onClick: t => r(t, e.id),
            title: `恢复会话`,
            "aria-label": `恢复会话`,
            children: jsxRuntime.jsx(WithNameView, {
              name: `restoreSession`,
              size: 16
            })
          }), !m && jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--icon sessionDae-stop-btn ${S}`,
            onClick: t => i(t, e.id),
            title: `停止会话并转入历史`,
            "aria-label": `转入历史`,
            children: jsxRuntime.jsx(`span`, {
              "aria-hidden": `true`,
              className: `sessionDae-archive-square`
            })
          }), m && jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn sessionDae-btn--icon sessionDae-delete-btn ${S}`,
            onClick: t => a(t, e.id),
            title: `删除历史会话`,
            "aria-label": `删除会话`,
            children: jsxRuntime.jsx(WithNameView, {
              name: `trash`,
              size: 16
            })
          })]
        })]
      }), jsxRuntime.jsx(`div`, {
        className: `sessionDae-session-path`,
        style: PurpleRgb_J.card_workspace,
        title: e.workspace,
        children: Helper_511_y4(e.workspace)
      }), jsxRuntime.jsxs(`div`, {
        style: PurpleRgb_J.card_meta,
        children: [y && jsxRuntime.jsx(AuqWaitPillView, {
          wait: b
        }), h && jsxRuntime.jsx(`span`, {
          style: PurpleRgb_J.energy_chip,
          title: `节能：已释放内存，点开会话即恢复`,
          children: `节能`
        }), jsxRuntime.jsx(`span`, {
          style: PurpleRgb_J.card_model,
          children: Helper_514_S4(e.features.model)
        }), e.features.bypass_permissions && jsxRuntime.jsx(`span`, {
          className: `sessionDae-card-mode`,
          children: `bypass`
        }), jsxRuntime.jsxs(`span`, {
          style: {
            marginLeft: `auto`
          },
          children: [`$`, e.costUsd > 0 && e.costUsd < 0.001 ? e.costUsd.toFixed(6) : e.costUsd.toFixed(2)]
        })]
      })]
    })
  }) : jsxRuntime.jsxs(`div`, {
    className: y ? `sessionDae-card sessionDae-session-row sessionDae-card-waiting` : `sessionDae-card sessionDae-session-row`,
    draggable: !m,
    onDragStart: t => {
      m ? t.preventDefault() : (t.dataTransfer.setData(`application/x-session-id`, e.id), t.dataTransfer.effectAllowed = `move`);
    },
    style: {
      ...PurpleRgb_J.card,
      ...(m ? PurpleRgb_J.card_history : {}),
      ...(o ? {
        minHeight: 44
      } : {}),
      ...(s === 1 ? {
        paddingLeft: o ? 18 : 26,
        paddingTop: 4,
        paddingBottom: 4
      } : {})
    },
    tabIndex: 0,
    "data-state": e.status,
    "aria-current": t,
    "data-child": s === 1,
    "data-editing": d,
    onKeyDown: t => {
      t.target === t.currentTarget && (t.key === `Enter` || t.key === ` `) && (t.preventDefault(), n(e));
    },
    onClick: () => n(e),
    children: [jsxRuntime.jsxs(`div`, {
      className: `sessionDae-session-card-top`,
      style: PurpleRgb_J.card_header,
      children: [jsxRuntime.jsxs(`span`, {
        style: PurpleRgb_J.card_title,
        children: [jsxRuntime.jsx(`span`, {
          role: `img`,
          "aria-label": w,
          title: w,
          className: C.pulse ? C.slow ? `sessionDae-led-pulse-slow` : `sessionDae-led-pulse` : `sessionDae-led`,
          style: {
            background: C.color,
            boxShadow: `0 0 4px ${Helper_521_r3(C.color)}`,
            marginRight: 6
          }
        }), jsxRuntime.jsx(SessionNameView, {
          session: e,
          editing: d,
          set_editing: f
        }), jsxRuntime.jsx(WarningRgbView2, {
          source: e.importedFrom
        }), jsxRuntime.jsx(WithAgentNameView, {
          agentName: e.agent,
          agentModel: e.agentModel
        }), T]
      }), A && j && A.type === `split` && jsxRuntime.jsx(`span`, {
        style: {
          display: `inline-flex`,
          alignItems: `center`,
          marginRight: 4
        },
        children: jsxRuntime.jsx(WithRoot, {
          root: A,
          highlight_pane_id: j,
          on_focus_pane: () => n(e)
        })
      }), jsxRuntime.jsxs(`span`, {
        className: `sessionDae-history-controls`,
        onDoubleClick: e => e.stopPropagation(),
        children: [m && !e.readOnly && jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--icon ${S}`,
          onClick: t => r(t, e.id),
          title: `恢复会话`,
          "aria-label": `恢复会话`,
          children: jsxRuntime.jsx(WithNameView, {
            name: `restoreSession`,
            size: 16
          })
        }), !m && jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--icon sessionDae-stop-btn ${S}`,
          onClick: t => i(t, e.id),
          title: `停止会话并转入历史`,
          "aria-label": `转入历史`,
          children: jsxRuntime.jsx(`span`, {
            "aria-hidden": `true`,
            className: `sessionDae-archive-square`
          })
        }), m && jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--icon sessionDae-delete-btn ${S}`,
          onClick: t => a(t, e.id),
          title: `删除历史会话`,
          "aria-label": `删除会话`,
          children: jsxRuntime.jsx(WithNameView, {
            name: `trash`,
            size: 16
          })
        })]
      })]
    }), jsxRuntime.jsx(`div`, {
      className: `sessionDae-session-path`,
      style: PurpleRgb_J.card_workspace,
      title: e.workspace,
      children: Helper_511_y4(e.workspace)
    }), jsxRuntime.jsxs(`div`, {
      style: PurpleRgb_J.card_meta,
      children: [y && jsxRuntime.jsx(AuqWaitPillView, {
        wait: b
      }), h && jsxRuntime.jsx(`span`, {
        style: PurpleRgb_J.energy_chip,
        title: `节能：已释放内存，点开会话即恢复`,
        children: `节能`
      }), jsxRuntime.jsx(`span`, {
        style: PurpleRgb_J.card_model,
        children: Helper_514_S4(e.features.model)
      }), e.features.bypass_permissions && jsxRuntime.jsx(`span`, {
        className: `sessionDae-card-mode`,
        children: `bypass`
      }), jsxRuntime.jsxs(`span`, {
        style: {
          marginLeft: `auto`
        },
        children: [`$`, e.costUsd > 0 && e.costUsd < 0.001 ? e.costUsd.toFixed(6) : e.costUsd.toFixed(2)]
      })]
    })]
  });
}

// ── FunctionDeclaration · SessionNameView
function SessionNameView({
  session: e,
  editing: t,
  set_editing: n
}) {
  let [r, i] = React.useState(e.name),
    a = React.useRef(null),
    o = useConnectionStore(e => e.Send);
  React.useEffect(() => {
    t || i(e.name);
  }, [t, e.name]), React.useEffect(() => {
    t && a.current && (a.current.focus(), a.current.select());
  }, [t]);
  function s() {
    let t = Helper_19_D(r);
    !t.ok || t.name === e.name || o({
      type: `session-rename`,
      session_id: e.id,
      name: t.name
    }), n(!1);
  }
  if (t) return jsxRuntime.jsx(`input`, {
    ref: a,
    value: r,
    onChange: e => i(e.target.value),
    onClick: e => e.stopPropagation(),
    onMouseDown: e => e.stopPropagation(),
    onKeyDown: e => {
      e.key === `Enter` ? (e.preventDefault(), s()) : e.key === `Escape` && (e.preventDefault(), n(!1));
    },
    onBlur: s,
    maxLength: 64,
    style: PurpleRgb_J.card_name_input
  });
  let c = SessionModel_2(e);
  return jsxRuntime.jsx(`span`, {
    className: `sessionDae-session-name`,
    style: PurpleRgb_J.card_name,
    onDoubleClick: function (t) {
      t.stopPropagation(), i(e.name), n(!0);
    },
    title: c,
    children: jsxRuntime.jsx(WithText, {
      text: SessionNewSession_(e.name)
    })
  });
}
