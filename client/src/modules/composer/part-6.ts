// sessionDae/client/src/modules/composer/part-6.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：composer — 输入与提交：输入框、附件条、模型/推理强度/权限选择器、上下文与 Token 用量表、提交控制与中断。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Helper_1037_iz } from "../assistant/part-2.ts";
import { ApiAttachmentsDelete_cv, Helper_100_cr, Helper_101_lr, Helper_102_ur, Helper_103_dr, Helper_98_or, Helper_99_sr, RestoreApplied_fv, RetryConfirm_, useUploadStore } from "./part-1.ts";
import { FileUpload_, Helper_753_pT, ModelSettingsView } from "./part-2.ts";
import { AttachmentToggle, Helper_890_gj, Helper_899_Tj, SessionProjectView, SessionThinkingView } from "./part-3.ts";
import { Composer, InputChevronView } from "./part-4.ts";
import { FilesActionsView } from "./part-5.ts";
import { Composer_1176_gG } from "./part-7.ts";
import { Component_1174, DialogRespondView, useDialogStore } from "../dialogs/part-1.ts";
import { Icon_532Icon, Icons_500_a4, Icons_500_s4, WithNameView } from "../icons/part-1.ts";
import { Component_1008, Component_1061, Icon_854Icon, Icons_864_mA, SelectionAskView, SessionRenameView, WithText3, WithView, WithView2, WithView3 } from "../icons/part-2.ts";
import { Component_1151, WithItem2 } from "../icons/part-3.ts";
import { Helper_80_cn, Helper_93_tr, Helper_94_nr, InterruptNode_, Nodes_214_B, useNodesStore } from "../nodes/part-1.ts";
import { ResizeView } from "../nodes/part-2.ts";
import { Helper_32_ie, Helper_41_ye, Helper_43_xe, Helper_96_ir, InputSubmitView, InputSubmit_, useInterruptStore, useTcStore } from "../protocol/part-1.ts";
import { SessionRename_2, SessionRename_3 } from "../sessions/part-1.ts";
import { WorkspacePane } from "../sessions/part-2.ts";
import { useUiPrefsStore, useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { Helper_20_O, Helper_221_fc, Helper_33_ae, Helper_426_f0, Helper_68_yt, Helper_91_En, Util_218_cc, Util_218_lc } from "../shared/part-1.ts";
import { Helper_517_E4, Util_435_S0 } from "../shared/part-2.ts";
import { Context_, Helper_710_mC, Helper_712_gC, Helper_713_C, Helper_752_fT, Helper_768_nE, Helper_769_rE, Helper_770_iE, Helper_771_aE, Helper_773_sE, Helper_836_ok, Helper_837_sk, Helper_838_ck, Helper_875_ej, Helper_876_tj, Helper_883_lj, Helper_885_dj, Helper_887_pj, Helper_888_mj, Helper_893_yj, Helper_894_bj, Helper_895_xj, Util_767_eE, Util_767_tE, Util_884_uj, Util_892_vj } from "../shared/part-3.ts";
import { Helper_1170_cG, Helper_1173_pG, Util_1171_lG } from "../shared/part-4.ts";
import { GetSessionMapEntry_, Helper_118_Er, Helper_485_g2, Helper_89_wn, Input6, RuntimeView, SessionMapStore_, ShellOutputRequest_, Store_220_dc, WithSessionIdView, useConnectionStore, useModelsStore, usePaneLayoutStore, useSessionStore } from "../store/part-1.ts";
import { Helper_727_sw, Helper_839_lk } from "../transcript/part-1.ts";
import { Component_1026 } from "../transcript/part-3.ts";
import { Helper_1172_fG, SessionRetryView, SessionVersionView, StopError_aG, StopError_iG, StopError_nG, StopError_oG, StopError_rG, StopError_sG } from "../transcript/part-4.ts";
import { Helper_76_rn, Helper_97_ar, SessionModelView } from "../workspace/part-1.ts";

// ── FunctionDeclaration · WorkspaceControlsView
export function WorkspaceControlsView({
  sideParent: e,
  session_id: t,
  inject_ref: n,
  session_inject: r,
  inspector: i
}) {
  let a = Nodes_214_B(e => e.events_.get(t)),
    o = Nodes_214_B(e => e.command_window_.get(t) ?? null),
    s = useSessionStore(e => e.sessions.find(e => e.id === t) ?? null),
    c = React.useMemo(() => Helper_32_ie(s), [s]),
    l = Nodes_214_B(e => e.legacy_raw_.get(t) === !0),
    d = c?.cliBackendId === `pi` && c?.uiGeneration !== `bubble`,
    f = Icon_532Icon(),
    m = React.useContext(Icons_500_a4),
    h = React.useContext(Icons_500_s4),
    g = e ? null : h,
    [_, y] = React.useState(null),
    b = (!!g || !!e) && !f && c?.readOnly !== !0,
    x = useConnectionStore(e => e.wake_on_send_supported),
    S = useNodesStore(e => e.current_node_id != null),
    C = useConnectionStore(e => e.status === `connected` && !e.node_gate && !e.awaiting_hello ? InterruptNode_(e.link) : null),
    w = S ? C : null,
    T = useTcStore(e => e.waking_.get(t)) != null && c?.status !== `stopped`,
    E = c?.status === `stopped` && !c.readOnly,
    D = c?.status === `suspended` && !x,
    k = c?.status === `running`,
    A = Helper_33_ae(c?.status),
    j = c?.status === `running`,
    M = Helper_1037_iz(t),
    N = useDialogStore(e => e.dialogs_.get(t)),
    P = N?.active ? N.open : void 0,
    ee = React.useMemo(() => ({
      scanned: 0,
      boundary: null,
      commands: Util_884_uj,
      examined: 0
    }), [t]),
    F = React.useMemo(() => Helper_885_dj(a ?? StopError_rG, ee), [a, ee]),
    te = Nodes_214_B(e => e.roster_.get(t)),
    ne = React.useMemo(() => function (e) {
      return Array.from(e.entries.values());
    }(te ?? StopError_oG), [te]),
    re = Nodes_214_B(e => e.session_state_.get(t)),
    oe = Nodes_214_B(e => e.agent_reconcile_.get(t)),
    se = Nodes_214_B(e => e.snapshot_pending_.get(t) === !0),
    ce = a === void 0 && se,
    [le, ue] = React.useState(() => Date.now()),
    de = re != null,
    fe = Nodes_214_B(e => e.agent_events_.get(t)),
    pe = React.useMemo(() => [...Helper_888_mj(ne, fe)].sort().join(`
`), [ne, fe]),
    me = React.useMemo(() => pe === `` ? new Set() : new Set(pe.split(`
`)), [pe]),
    he = React.useMemo(() => Helper_839_lk(a ?? StopError_rG, {
      agent_task_ids: me,
      session_streaming: k,
      session_alive: A,
      now_ms: le
    }), [a, me, k, A, le]),
    I = e?.firstQuestion,
    L = React.useMemo(() => I && !he.length ? [{
      kind: `user`,
      key: `side-first`,
      text: I,
      truncated: !1
    }] : he.map(e => Helper_76_rn(e, c?.workspace ?? ``)), [he, c?.workspace, I]);
  React.useImperativeHandle(g?.transcript ?? null, () => () => Helper_20_O(L), [L]);
  let ge = React.useMemo(() => function (e, t) {
      return t == null || t === `` ? null : Helper_887_pj(e).get(t) ?? null;
    }(L, o), [L, o]),
    _e = React.useCallback(e => {
      Nodes_214_B.getState().OpenCommandWindow_(t, e);
    }, [t]),
    ve = React.useCallback(e => {
      Nodes_214_B.getState().CloseCommandWindow_(t, e);
    }, [t]),
    be = React.useMemo(() => function (e, t) {
      return Helper_837_sk(e, t?.session_streaming === !0, t?.now_ms) ? {
        start_ms: Helper_836_ok(e).live_start_ms
      } : null;
    }(a ?? StopError_rG, {
      session_streaming: k,
      now_ms: le
    }), [a, k, le]),
    Se = React.useMemo(() => Helper_890_gj(ne, re, fe, A, oe), [ne, re, fe, A, oe]),
    Ce = Se.length > 0 ? {
      running: Se.filter(e => e.status === `running`).length,
      has_any: !0
    } : void 0,
    we = React.useMemo(() => Helper_899_Tj(re, a ?? StopError_rG, Se, le, j, be), [re, a, Se, le, j, be]),
    Te = we?.ribbon_visible === !0,
    Ee = React.useRef(!1),
    et = React.useMemo(() => Helper_895_xj(Se), [Se]),
    tt = React.useCallback(e => Se.find(t => t.agent_id === e)?.agent_type || void 0, [Se]),
    nt = ShellOutputRequest_(t, !Helper_33_ae(c?.status), tt),
    rt = {
      up: (c?.inputTokens ?? 0) + (c?.cacheRead ?? 0) + (c?.cacheCreation ?? 0),
      down: c?.outputTokens ?? 0
    },
    it = React.useMemo(() => {
      if (!f || c == null) return;
      let e = Helper_838_ck(a ?? StopError_rG),
        t = Helper_753_pT({
          context_tokens: c.contextTokens,
          context_limit: c.contextLimit,
          effective_window: e?.effective_window ?? null,
          context_health: e,
          cache_read: c.cacheRead,
          cache_creation: c.cacheCreation,
          input_tokens: c.inputTokens
        });
      return t.is_limit_known ? `ctx ${Math.min(t.percent, 100).toFixed(0)}%` : void 0;
    }, [f, c, a]),
    at = React.useMemo(() => Helper_883_lj(), [t]),
    [ot, st] = React.useState(!1),
    ct = React.useRef(void 0),
    lt = L.filter(e => e.kind === `assistant` || e.kind === `user`),
    ut = lt[lt.length - 1];
  ot || (ct.current = ut?.key);
  let dt = lt.findIndex(e => e.key === ct.current),
    ft = dt < 0 ? 0 : lt.length - dt - 1,
    [pt, mt] = React.useState(!1),
    [ht, gt] = React.useState(!1),
    _t = React.useRef(!1),
    [vt, bt] = React.useState(void 0),
    [xt, St] = React.useState(!1),
    [Ct, wt] = React.useState(new Map()),
    [Tt, Et] = React.useState(!1),
    [en, tn] = React.useState(!1),
    [nn, an] = React.useState(null),
    on = React.useRef(null),
    sn = Nodes_214_B(e => vt == null ? StopError_rG : e.agent_events_.get(t)?.get(vt) ?? StopError_rG),
    ln = Store_220_dc(e => vt == null ? void 0 : e.agent_records_.get(t)?.get(vt)),
    un = Store_220_dc(e => vt == null ? 0 : e.agent_prepend_seq_.get(t)?.get(vt) ?? 0),
    dn = Store_220_dc(e => vt == null ? !1 : e.agent_from_archive_.get(t)?.has(vt) ?? !1),
    fn = ln?.phase,
    pn = React.useMemo(() => {
      let e = vt;
      if (e != null) return {
        phase: ln?.phase ?? `armed`,
        header_kind: function (e, t) {
          let n = Store_220_dc.getState(),
            r = n.agent_from_archive_.get(e)?.has(t) === !0,
            i = Helper_221_fc(n.agent_records_.get(e)?.get(t));
          return r && (i === void 0 || i === `begin`) ? `from_archive` : i;
        }(t, e),
        prepend_seq: un,
        on_request_history: n => go(t, e, n)
      };
    }, [t, vt, ln, un, dn]),
    mn = React.useRef(null),
    hn = React.useRef(null),
    gn = React.useRef(null),
    _n = React.useRef(null),
    vn = React.useRef([]),
    yn = Store_220_dc(e => e.records_.get(t)),
    bn = Store_220_dc(e => e.prepend_seq_.get(t)),
    xn = yn?.phase,
    Tn = yn?.continue_pending ?? !1,
    er = React.useMemo(() => yn === void 0 ? void 0 : {
      phase: yn.phase,
      sleeping: yn.sleeping,
      has_more: yn.has_more,
      budget_capped: yn.budget_capped,
      hard_capped: yn.hard_capped
    }, [yn]),
    rr = React.useRef(!1),
    fr = React.useRef(0),
    pr = React.useRef(null),
    [mr, _r] = React.useState(0),
    vr = React.useRef(!1),
    [yr, br] = React.useState(!1);
  function xr(e) {
    vr.current = e, br(e);
  }
  let Sr = React.useRef(bn),
    Cr = React.useRef(null),
    wr = Nodes_214_B(e => e.trim_seq_.get(t)),
    Tr = React.useRef(wr),
    ei = Nodes_214_B(e => e.input_restore_seq_.get(t) ?? 0),
    ti = useInterruptStore(e => e.optimistic[t] ?? null),
    ni = Helper_43_xe(c) || Helper_41_ye(c, ti, Date.now()),
    ai = useInterruptStore(e => e.intents[t]?.phase ?? null),
    oi = useInterruptStore(e => e.feedback[t] ?? null),
    si = Nodes_214_B(e => e.btw_state_.get(t) ?? null),
    ci = React.useRef(null),
    li = useUiPrefsStore(e => e.prefs.skill_bar?.auto_hide ?? !1),
    [ui, di] = React.useState(!1),
    [fi, pi] = React.useState(!1),
    mi = React.useMemo(() => {
      if (si == null) return null;
      let e = Nodes_214_B.getState().events_.get(t) ?? StopError_rG;
      for (let t = e.length - 1; t >= 0; t--) {
        let n = e[t];
        if (n.type === `system` && n.metadata?.btw != null && n.metadata.btw.phase === `start` && n.metadata.btw.btw_id === si.btw_id) return n.time;
      }
      return null;
    }, [si, t]),
    hi = Nodes_214_B(e => e.todos_.get(t)),
    gi = i?.layout ?? StopError_aG,
    _i = i != null && gi.inspector_visible,
    vi = gi.mode,
    yi = React.useMemo(() => Se.map(e => ({
      agent_id: e.agent_id,
      label: e.agent_type === `` ? `fork` : e.agent_type,
      description: e.description,
      status: e.status
    })), [Se]),
    R = React.useMemo(() => {
      let e = Helper_838_ck(a ?? StopError_rG),
        t = Helper_753_pT({
          context_tokens: c?.contextTokens,
          context_limit: c?.contextLimit,
          effective_window: e?.effective_window ?? null,
          context_health: e,
          cache_read: c?.cacheRead,
          cache_creation: c?.cacheCreation,
          input_tokens: c?.inputTokens
        });
      return {
        used_label: t.main_label,
        percent_label: t.percent_label,
        cache_label: t.has_cache_data ? t.cache_hit_rate_label : null,
        up_label: Helper_752_fT(M.up),
        down_label: Helper_752_fT(M.down)
      };
    }, [c?.contextTokens, c?.contextLimit, c?.cacheRead, c?.cacheCreation, c?.inputTokens, a, M.up, M.down]),
    bi = React.useMemo(() => {
      var e = c == null ? null : {
        name: c.name,
        workspace: c.workspace,
        status: c.status,
        model: c.features?.model ?? ``
      };
      return e == null ? null : {
        name: e.name,
        workspace: e.workspace,
        status_label: StopError_nG[e.status],
        model: e.model
      };
    }, [c]),
    xi = function (e) {
      let t = useUploadStore(t => t.registries_.get(e) ?? ApiAttachmentsDelete_cv);
      return React.useEffect(() => {
        useUploadStore.getState().EnsureLoaded_(e);
      }, [e]), t;
    }(t),
    Si = useUploadStore(e => e.uploads_.get(t) ?? StopError_sG),
    Ci = t.startsWith(`happy-`),
    wi = React.useMemo(() => Helper_713_C(xi), [xi]),
    Ti = Helper_1170_cG(xi, Si).filter(e => e.progress || !wi?.has(e.entry.filename)),
    Ei = Ci ? void 0 : {
      count: xi.length - (wi?.size ?? 0),
      has_any: xi.length > 0 || Si.length > 0,
      uploading: Si.some(e => !e.failed)
    },
    ea = c?.features?.model ?? ``,
    ta = SessionMapStore_(e => e.get(t)),
    na = Helper_80_cn(),
    ra = useConnectionStore(e => e.side_sessions_supported),
    ia = useConnectionStore(e => e.workspace_files_supported),
    aa = useConnectionStore(va),
    oa = React.useMemo(() => ia === !1 ? `` : Helper_727_sw(a ?? StopError_rG), [a, ia]),
    sa = useConnectionStore(e => e.local_open_supported),
    ca = !e && Helper_97_ar(c, ra, na, !!si),
    la = ca && c?.status !== `stopped`,
    ua = Icon_854Icon(t, c?.status === `stopped`, aa, () => {
      useUiPrefsUpdateStore.getState().ShowToast(`success`, `正在恢复主会话，随后打开 btw…`), useConnectionStore.getState().Send({
        type: `session-activate`,
        session_id: t
      });
    }, () => {
      la ? ba() : useUiPrefsUpdateStore.getState().ShowToast(`error`, `当前会话无法打开独立 btw`);
    }, () => useUiPrefsUpdateStore.getState().ShowToast(`error`, `主会话尚未恢复，请检查连接或手动恢复会话后重试`)),
    da = useSessionStore(e => Helper_96_ir(ta, e.sessions)),
    fa = useSessionStore(e => ta?.live.child ? e.sessions.find(e => e.id === ta.live.child && e.sideRequestId === ta.live.ticket) : void 0),
    pa = !m && la && !!ta && !ta.collapsed && !_i,
    ma = React.useRef(void 0);
  pa && (ma.current = ta.live.child);
  let ha = !!ta?.live.child && ma.current === ta.live.child,
    ga = React.useCallback(() => Helper_100_cr(t, !0, !0), [t]),
    _a = React.useRef(null);
  function va(e = useConnectionStore.getState()) {
    return e.status === `connected` && e.ws?.readyState === WebSocket.OPEN && !e.node_gate && !e.awaiting_hello && !Helper_485_g2(e);
  }
  let ya = function (e, t, n, r) {
    let i = React.useRef(null);
    return React.useEffect(() => {
      i.current && (i.current.ticket === t ? e && n && r.current && (r.current(i.current.text), i.current = null) : i.current = null);
    }), i;
  }(!!pa, ta?.live.ticket, ta?.live.child, _a);
  function ba(e = !pa) {
    if (!c) return !1;
    let n = SessionMapStore_.getState().get(t);
    return n && (!e || !n.live.child && !n.live.draft && !n.error) ? (i?.showSide?.(), n.collapsed && Helper_100_cr(t, !1), requestAnimationFrame(() => mn.current?.parentElement?.querySelector(`.sessionDae-side-chat textarea`)?.focus()), !0) : n?.error ? (i?.showSide?.(), !1) : Helper_98_or(c) ? (i?.showSide?.(), !0) : !1;
  }
  function xa(e) {
    let t = useConnectionStore.getState();
    if (!c || !va(t)) return useUiPrefsUpdateStore.getState().ShowToast(`error`, `连接未就绪，请稍后再试`), !1;
    let n = {
        ...c.features,
        model: e.model || c.features.model,
        effort: e.effort || c.features.effort
      },
      r = e.context === `independent` || e.context === `quote` ? `` : Helper_68_yt(L),
      a = RetryConfirm_({
        ...c,
        features: n
      }, {
        workspace: c.workspace,
        context: r
      }, e.files?.length ? `` : e.text, t.Send, !0, e);
    return a && i?.showSide?.(), a;
  }
  let Sa = useModelsStore(e => e.models),
    Ca = Helper_426_f0(Sa, ea),
    wa = Sa.find(e => e.id === ea) ?? null,
    Ta = React.useCallback(e => {
      an(e), on.current != null && clearTimeout(on.current), on.current = setTimeout(() => {
        on.current = null, an(null);
      }, Util_767_tE);
    }, []),
    Ea = React.useCallback(e => {
      e.images === 0 ? e.accepted > 0 && (an(null), on.current != null && (clearTimeout(on.current), on.current = null)) : Ca === `no` && Ta(FileUpload_(Helper_768_nE(ea, e)));
    }, [Ca, ea, Ta]),
    eo = React.useCallback(e => {
      if (Ca !== `no`) return null;
      let n = useUploadStore.getState().registries_.get(t) ?? [],
        r = new Set(n.filter(e => e.is_image).map(e => e.filename));
      if (r.size === 0) return null;
      let i = 0;
      for (let t of e.matchAll(/#([^\s#]+)/g)) r.has(t[1]) && (i += 1);
      return i === 0 ? null : function (e) {
        let t = String(e?.model_id ?? ``);
        return `附件里有 ${Helper_771_aE(Number(e?.image_count))} 张图片，${t} 无法接收。请先删除图片或换回多模态模型。`;
      }({
        model_id: ea,
        image_count: i
      });
    }, [Ca, ea, t]),
    to = React.useCallback(e => {
      Ta(e);
    }, [Ta]),
    no = Context_({
      model_id: ea,
      capability: Ca,
      context_length: wa?.context_length ?? null
    });
  function ro(e) {
    bt(e);
  }
  let io = React.useCallback(e => {
      St(!0), bt(e);
    }, []),
    ao = React.useCallback(e => {
      St(!0), bt(e), gt(!0);
    }, []),
    oo = React.useCallback((e, t) => {
      wt(n => {
        let r = new Map(n);
        return r.set(e, t), r;
      });
    }, []);
  function so() {
    gt(!1);
  }
  function co(e) {
    let i = {
        on_done: e => {
          Et(!1), Helper_773_sE(r, n, t)?.(`#` + e.filename + ` `);
        }
      },
      a = Util_767_eE;
    for (let n of Array.from(e)) {
      let e = useUploadStore.getState().BeginUpload(t, n, {
        ...i,
        ...(ea === `` ? {} : {
          model_id: ea
        })
      });
      e === `relay_disabled` ? (tn(!0), setTimeout(() => tn(!1), Util_435_S0)) : a = e === `image_unsupported` ? Helper_769_rE(a, `rejected`, n.name) : Helper_769_rE(a, `accepted`);
    }
    a.images > 0 && Ea(a);
  }
  React.useEffect(() => {
    let t = e?.initial;
    if (!t?.files?.length || !n?.current) return;
    let r = t.files;
    t.files = void 0, t.text && n.current(t.text), co(r);
  }, [t, e?.initial, n]);
  let lo = React.useRef(null);
  function fo(e) {
    lo.current = e.currentTarget;
    let n = !Tt;
    n && (gt(!1), nt.SetOpen(!1)), Et(n), n && useUploadStore.getState().ForceRefresh_(t);
  }
  function po(e = {}) {
    let n = Store_220_dc.getState(),
      r = n.records_.get(t);
    if (r === void 0 || r.sleeping || r.phase === `done` && r.budget_capped && e.allow_budget_reopen !== !1 && (n.ReopenFromBudget_(t), (r = n.records_.get(t)) === void 0 || r.sleeping) || r.phase !== `armed` || !r.has_more || !n.CoolDownElapsed_(t) || Nodes_214_B.getState().snapshot_pending_.get(t)) return !1;
    let i = (Nodes_214_B.getState().events_.get(t) ?? StopError_rG)[0];
    return i !== void 0 && (n.MarkInFlight(t), r.cursor === null ? useConnectionStore.getState().Send({
      type: `history-request`,
      session_id: t,
      anchor_id: i?.metadata?.osc_id ?? i?.id
    }) : useConnectionStore.getState().Send({
      type: `history-request`,
      session_id: t,
      cursor: r.cursor
    }), !0);
  }
  function mo(e) {
    Helper_876_tj(e.scrollTop, e.clientHeight) && po({
      allow_budget_reopen: !1
    });
  }
  let ho = React.useMemo(() => {
    let e = function (e) {
      return Helper_221_fc(Store_220_dc.getState().records_.get(e));
    }(t);
    if (e !== void 0) return e;
    if (yr) return Helper_875_ej(er) ? `load_more` : void 0;
  }, [t, yn, yr]);
  function go(e, t, n = {}) {
    let r = Store_220_dc.getState();
    if (r.partition_arming_.get(e) !== !0) return !1;
    let i = r.AgentRecord(e, t);
    if (i !== void 0 && (i.sleeping || i.phase === `done` && i.budget_capped && n.allow_budget_reopen !== !1 && (!r.ReopenFromBudgetAgent_(e, t) || (i = Store_220_dc.getState().AgentRecord(e, t)) === void 0 || i.sleeping) || i.phase !== `armed` || !i.has_more) || !r.CoolDownElapsedAgent_(e, t, Date.now()) || Nodes_214_B.getState().snapshot_pending_.get(e)) return !1;
    if (i?.cursor != null) return r.MarkInFlightAgent_(e, t, void 0, void 0, Date.now()), useConnectionStore.getState().Send({
      type: `history-request`,
      session_id: e,
      agent_id: t,
      cursor: i.cursor
    }), !0;
    let a = (Nodes_214_B.getState().agent_events_.get(e)?.get(t) ?? StopError_rG)[0];
    if (a === void 0) return r.MarkInFlightAgent_(e, t, void 0, void 0, Date.now()), useConnectionStore.getState().Send({
      type: `history-request`,
      session_id: e,
      agent_id: t
    }), !0;
    let o = a?.metadata?.osc_id ?? a?.id,
      s = r.agent_ev_floors_.get(e)?.get(t);
    return r.MarkInFlightAgent_(e, t, o, s, Date.now()), useConnectionStore.getState().Send({
      type: `history-request`,
      session_id: e,
      agent_id: t,
      anchor_id: o,
      ...(s === void 0 ? {} : {
        agent_ev_floor: s
      })
    }), !0;
  }
  React.useEffect(() => {
    let e = hn.current?.firstElementChild;
    if (!(e instanceof HTMLElement)) return;
    let t = vn.current,
      n = L[L.length - 1],
      r = t[t.length - 1],
      i = n !== void 0 && n.kind === `user` && (r === void 0 || r.key !== n.key);
    vn.current = L;
    let a = i ? at.OnSubmit() : at.OnContentUpdate(Helper_1173_pG(e));
    i && xr(!1), a.scroll_to_bottom && Cr.current?.ScrollToBottom(), st(at.ShowJumpToLatest());
  }, [L, at]), React.useEffect(() => {
    let e = hn.current?.firstElementChild;
    if (!(e instanceof HTMLElement)) return;
    let t = () => {
        let o = Helper_1173_pG(e);
        if (Cr.current?.ConsumeProgrammaticScroll(e.scrollTop) === !0) {
          at.OnProgrammaticScroll?.(o);
          return;
        }
        at.OnUserScroll(o), st(at.ShowJumpToLatest()), xr(e.scrollTop <= 200), mo(e), at.IsFollowing() || (rr.current = !0);
      },
      n = t => {
        t.ctrlKey || t.deltaY >= 0 || (at.OnUserWheelUp(), xr(e.scrollTop <= 200), st(at.ShowJumpToLatest()), rr.current = !0);
      },
      r = () => {
        at.OnTouchDetach(), xr(e.scrollTop <= 200), st(at.ShowJumpToLatest()), rr.current = !0;
      };
    return e.addEventListener(`scroll`, t, {
      passive: !0
    }), e.addEventListener(`wheel`, n, {
      passive: !0
    }), e.addEventListener(`touchstart`, r, {
      passive: !0
    }), () => {
      e.removeEventListener(`scroll`, t), e.removeEventListener(`wheel`, n), e.removeEventListener(`touchstart`, r);
    };
  }, [at]), React.useEffect(() => {
    let e = mn.current;
    if (!e) return;
    let n = Helper_1172_fG(e.clientWidth, e.clientHeight),
      r = n.cols,
      i = n.rows;
    n.cols > 0 && n.rows > 0 && useConnectionStore.getState().Send({
      type: `resize`,
      cols: n.cols,
      rows: n.rows,
      session_id: t,
      force: !0
    });
    let a = null,
      o = new ResizeObserver(() => {
        a && clearTimeout(a), a = setTimeout(() => {
          a = null;
          let n = Helper_1172_fG(e.clientWidth, e.clientHeight);
          n.cols !== 0 && n.rows !== 0 && (n.cols !== r || n.rows !== i) && (r = n.cols, i = n.rows, useConnectionStore.getState().Send({
            type: `resize`,
            cols: n.cols,
            rows: n.rows,
            session_id: t
          }));
        }, 100);
      });
    return o.observe(e), () => {
      a && clearTimeout(a), o.disconnect();
    };
  }, [t]), React.useEffect(() => {
    let e = Sr.current;
    Sr.current = bn, e !== bn && at.OnPrependApplied();
  }, [bn, at]), React.useEffect(() => {
    if (xn !== `in-flight`) return;
    let e = setTimeout(() => {
      Store_220_dc.getState().CheckTimeout(t, Date.now());
    }, Util_218_cc);
    return () => clearTimeout(e);
  }, [xn, t]), React.useEffect(() => {
    xn === `armed` && Tn && po();
  }, [xn, Tn]), React.useEffect(() => {
    let e = Tr.current;
    Tr.current = wr, e !== wr && Store_220_dc.getState().ArmFromTrim(t);
  }, [wr, t]), React.useEffect(() => {
    if (!ht || vt == null) return;
    let e = Nodes_214_B.getState().agent_events_.get(t)?.get(vt);
    e != null && e.length > 0 || go(t, vt);
  }, [ht, vt, t]), React.useEffect(() => {
    if (vt == null || fn !== `in-flight`) return;
    let e = vt,
      n = setTimeout(() => {
        Store_220_dc.getState().CheckTimeoutAgent_(t, e, Date.now());
      }, Util_218_cc);
    return () => clearTimeout(n);
  }, [fn, vt, t]), React.useEffect(() => {
    if (!de) return;
    let e = setInterval(() => ue(Date.now()), Util_1171_lG);
    return () => clearInterval(e);
  }, [de]), React.useEffect(() => {
    useConnectionStore.getState().SwitchToSession(t), e && useConnectionStore.getState().Send({
      type: `input-focus`,
      session_id: e.id
    });
  }, [t]);
  let _o = React.useRef(Se);
  React.useEffect(() => {
    _o.current = Se;
  }, [Se]), React.useEffect(() => {
    let e = _t.current;
    if (_t.current = ht, !ht || e) return;
    let n = Se.filter(e => e.status === `running`).map(e => e.agent_id).slice(0, 256);
    n.length !== 0 && useConnectionStore.getState().Send({
      type: `agent-reconcile-request`,
      session_id: t,
      agent_ids: n
    });
  }, [ht, t, Se]), React.useEffect(() => {
    if (!A) return;
    let e = Ee.current;
    if (Ee.current = Te, Te && !e) {
      let e = Helper_894_bj(_o.current);
      e.length > 0 && useConnectionStore.getState().Send({
        type: `agent-reconcile-request`,
        session_id: t,
        agent_ids: e
      });
    }
    let n = setInterval(() => {
      let e = Te ? Helper_894_bj(_o.current) : Helper_893_yj(_o.current, Date.now());
      e.length !== 0 && useConnectionStore.getState().Send({
        type: `agent-reconcile-request`,
        session_id: t,
        agent_ids: e
      });
    }, Util_892_vj);
    return () => clearInterval(n);
  }, [A, t, Te]), React.useEffect(() => {
    if (rr.current) return;
    let e = hn.current?.firstElementChild;
    if (!(e instanceof HTMLElement) || Nodes_214_B.getState().snapshot_pending_.get(t)) return;
    if ((e.clientHeight > 0 ? e.scrollHeight / e.clientHeight : 0) >= 3 || fr.current >= 12) {
      rr.current = !0;
      return;
    }
    if (er?.phase === `in-flight`) return;
    if (!Helper_875_ej(er)) {
      rr.current = !0;
      return;
    }
    let n = yn?.cooldown_until ?? 0;
    n > Date.now() ? (pr.current !== null && clearTimeout(pr.current), pr.current = setTimeout(() => {
      pr.current = null, _r(e => e + 1);
    }, n - Date.now() + 1)) : po() && (fr.current += 1);
  }, [xn, bn, er, mr, t]), React.useEffect(() => () => {
    pr.current !== null && (clearTimeout(pr.current), pr.current = null);
  }, []), React.useEffect(() => {
    an(null), on.current != null && (clearTimeout(on.current), on.current = null);
  }, [ea]), React.useEffect(() => () => {
    on.current != null && clearTimeout(on.current);
  }, []), React.useEffect(() => {
    if (xn !== `armed`) return;
    let e = hn.current?.firstElementChild;
    if (!(e instanceof HTMLElement)) return;
    let n,
      r = requestAnimationFrame(() => {
        mo(e), Store_220_dc.getState().CoolDownElapsed_(t) || (n = setTimeout(() => mo(e), Util_218_lc + 50));
      });
    return () => {
      cancelAnimationFrame(r), n !== void 0 && clearTimeout(n);
    };
  }, [xn, bn, t]);
  let vo = useConnectionStore(Helper_485_g2);
  return React.useEffect(() => {
    if (!vo && Store_220_dc.getState().RearmAfterNodeReturn_(t)) {
      po();
      for (let e of Nodes_214_B.getState().agent_events_.get(t)?.keys() ?? []) go(t, e);
    }
  }, [t, vo]), jsxRuntime.jsx(Icons_864_mA.Provider, {
    value: c?.workspace ?? ``,
    children: jsxRuntime.jsx(WithSessionIdView, {
      sessionId: t,
      enabled: ia !== !1 && !!c?.workspace,
      connected: aa,
      cursor: oa,
      localOpen: sa,
      items: L,
      side: !!e,
      children: jsxRuntime.jsxs(`div`, {
        className: `sessionDae-bubble-root`,
        style: Composer_1176_gG.root,
        children: [jsxRuntime.jsxs(`div`, {
          ref: mn,
          style: Composer_1176_gG.column,
          children: [c?.goal && !c.readOnly && jsxRuntime.jsx(InputSubmitView, {
            goal: c.goal,
            sid: t,
            disabled: vo || c.status === `stopped`
          }), e && jsxRuntime.jsx(SessionRenameView, {
            pending: e.syncPending,
            onSync: e.sync,
            onPromote: ni ? void 0 : e.promote
          }), g?.header, c?.readOnly === !0 && jsxRuntime.jsx(SessionProjectView, {
            session: c
          }), jsxRuntime.jsxs(`div`, {
            ref: hn,
            style: Composer_1176_gG.scroll_host,
            children: [jsxRuntime.jsx(Component_1008, {
              items: L,
              header: ho,
              on_load_history: function () {
                po(), rr.current = !0;
              },
              attachments: xi,
              session_id: t,
              now: le,
              on_open_command: _e,
              on_open_agent: f ? ao : void 0,
              footer: we?.ribbon_visible === !0 ? jsxRuntime.jsx(WithView3, {
                view: we,
                now: le
              }) : void 0,
              mobile: f,
              read_column_max_width: gi.read_column_max_width,
              prose_max_width: gi.prose_max_width,
              session_streaming: k,
              following: !ot,
              virtual_handle: Cr,
              is_loading: ce
            }), la && !m && jsxRuntime.jsx(SelectionAskView, {
              ask: function (e) {
                let n = ta?.live.child;
                if (pa && (ta?.live.draft?.context === `independent` || n && Helper_93_tr(n, `context`) === `independent`)) {
                  useUiPrefsUpdateStore.getState().ShowToast(`error`, `当前 btw 为独立对话，请切换到仅引用或同步模式`);
                  return;
                }
                if (!ba()) return;
                let r = SessionMapStore_.getState().get(t)?.live;
                if (!r) return;
                let i = `
> ` + e.replace(/\n/g, `
> `) + `

`;
                r.draft ? Helper_99_sr(t, r.ticket, {
                  text: r.draft.text + i
                }) : r.child && pa && _a.current ? _a.current(i) : ya.current = {
                  text: i,
                  ticket: r.ticket
                };
              }
            }), e && jsxRuntime.jsx(SelectionAskView, {
              label: `放入主草稿`,
              ask: e.returnAnswer
            }), ht && f && jsxRuntime.jsx(ResizeView, {
              entries: Se,
              groups: et,
              selected_agent_id: vt,
              events: sn,
              history: pn,
              on_select_agent: ro,
              on_close: so,
              manual_lock: xt,
              on_manual_select: io,
              collapsed_overrides: Ct,
              on_set_collapsed: oo
            }), ht && !f && jsxRuntime.jsx(Component_1151, {
              entries: Se,
              groups: et,
              selected_agent_id: vt,
              events: sn,
              history: pn,
              on_select_agent: ro,
              on_close: so,
              manual_lock: xt,
              on_manual_select: io,
              collapsed_overrides: Ct,
              on_set_collapsed: oo
            }), nt.open && !f && jsxRuntime.jsx(Component_1061, {
              ...nt.overlay_props,
              on_close: () => nt.SetOpen(!1)
            }), _i && vi === `overlay` ? jsxRuntime.jsx(SessionModelView, {
              mode: `overlay`,
              todos: hi?.todos ?? StopError_iG,
              agents: yi,
              context: R,
              session: bi,
              on_collapse: i.on_toggle
            }) : null, e && L.length === 0 && !l && jsxRuntime.jsxs(`div`, {
              className: `side-welcome`,
              children: [jsxRuntime.jsx(WithNameView, {
                name: `side`,
                size: 22
              }), `可以接着主会话提问`]
            }), L.length === 0 && !e && !f && !l && !d && !ce && jsxRuntime.jsxs(`div`, {
              className: `sessionDae-chat-empty`,
              children: [`今天想做什么？`, jsxRuntime.jsx(`small`, {
                title: c?.workspace,
                children: c?.workspace?.split(`/`).filter(Boolean).pop() || c?.workspace
              })]
            }), L.length === 0 && (!e || l) && (f || l || d) && jsxRuntime.jsx(`div`, {
              style: f ? {
                ...Composer_1176_gG.empty_wrap,
                padding: 4
              } : Composer_1176_gG.empty_wrap,
              children: jsxRuntime.jsxs(`div`, {
                style: {
                  ...Composer_1176_gG.empty_column,
                  maxWidth: f ? `100%` : gi.read_column_max_width
                },
                children: [jsxRuntime.jsxs(`div`, {
                  style: Composer_1176_gG.empty_card,
                  children: [jsxRuntime.jsx(`div`, {
                    style: Composer_1176_gG.empty_name,
                    children: c?.name ?? t
                  }), c?.workspace ? jsxRuntime.jsx(`div`, {
                    style: Composer_1176_gG.empty_workspace,
                    children: c.workspace
                  }) : null]
                }), d && jsxRuntime.jsx(SessionVersionView, {}), l && jsxRuntime.jsx(SessionRetryView, {
                  on_retry: () => useConnectionStore.getState().SwitchToSession(t)
                }), we != null && (we.main_last_time !== null || we.agents_total > 0) && jsxRuntime.jsx(WithView2, {
                  view: we,
                  now: le,
                  tokens: rt
                }), jsxRuntime.jsx(WithView, {
                  view: no,
                  mobile: f
                })]
              })
            }), ot && jsxRuntime.jsxs(`button`, {
              type: `button`,
              style: Composer_1176_gG.jump_pill,
              onClick: function () {
                if (!(hn.current?.firstElementChild instanceof HTMLElement)) return;
                let e = at.JumpToLatest();
                xr(!1), e.scroll_to_bottom && Cr.current?.ScrollToBottom(), st(at.ShowJumpToLatest());
              },
              title: `jump to the latest message`,
              children: [`↓ `, ft > 0 ? ft + ` 条新消息` : `回到底部`]
            })]
          }), P && jsxRuntime.jsx(DialogRespondView, {
            session_id: t,
            request_id: P.request_id,
            kind: P.kind,
            payload: P.payload,
            on_active_change: mt,
            mobile: f,
            children: Component_1174(P)
          }), Tt && !Ci && jsxRuntime.jsx(FilesActionsView, {
            anchor: lo.current,
            referenced: new Set(Helper_710_mC(Helper_712_gC(RestoreApplied_fv.Get(t), xi, wi).prefix, xi).map(e => e.id)),
            session_id: t,
            rows: Ti,
            uploading_count: Si.filter(e => !e.failed).length,
            on_reference: e => {
              let t = Ti.find(t => t.entry.id === e.id);
              t != null && !(t.failed || t.progress !== void 0 || t.entry.id === t.entry.upload_id) && (n?.current?.(`#` + e.filename + ` `), Et(!1), ci.current?.focus());
            },
            on_delete: e => void useUploadStore.getState().RemoveRemote_(t, e).catch(e => {
              console.warn(`[attachments] delete failed:`, e);
            }),
            on_retry: e => useUploadStore.getState().RetryUpload(t, e),
            on_pick_files: () => gn.current?.click(),
            on_pick_dir: () => _n.current?.click(),
            on_close: () => Et(!1)
          }), jsxRuntime.jsxs(`div`, {
            className: e ? `sessionDae-side-composer` : `sessionDae-composer`,
            style: {
              ...Composer_1176_gG.input_card,
              ...(f ? Composer_1176_gG.input_card_mobile : {}),
              maxWidth: gi.input_max_width,
              ...(nn == null ? {} : Composer_1176_gG.input_card_reject)
            },
            children: [nn != null && jsxRuntime.jsx(WithText3, {
              text: nn,
              mobile: f
            }), f && la && ta?.collapsed && jsxRuntime.jsxs(`button`, {
              type: `button`,
              className: `sessionDae-reopen-side`,
              onClick: () => ba(),
              children: [`新建 btw`, da ? ` · 运行中` : ``]
            }), !e && c && !na && !c.readOnly && !c.sideParentId && !si && !ca && jsxRuntime.jsx(`small`, {
              className: `sessionDae-side-note`,
              children: `当前节点或会话不支持跨端 btw，可使用 /btw 快速提问。`
            }), b && !D && !E && jsxRuntime.jsx(WorkspacePane, {
              commands: F,
              mode: _,
              change: y,
              attachment: !Ci && jsxRuntime.jsxs(`button`, {
                type: `button`,
                className: `quick-add sessionDae-attachment-toggle`,
                "aria-label": `会话附件`,
                title: `添加或管理附件`,
                "aria-expanded": Tt,
                onClick: fo,
                children: [jsxRuntime.jsx(WithNameView, {
                  name: `paperclip`,
                  size: 14
                }), `附件`, !!Ei?.count && jsxRuntime.jsx(`span`, {
                  className: `sessionDae-file-count`,
                  children: Ei.count
                }), Ei?.uploading && jsxRuntime.jsx(`span`, {
                  "aria-label": `上传中`,
                  children: `↑`
                })]
              }),
              editor: ci,
              inject: n
            }), !e && !E && c?.readOnly !== !0 && !g && jsxRuntime.jsx(Input6, {
              commands: F,
              inject_ref: n,
              input_el_ref: ci,
              input_focused: ui,
              prompt_hovered: fi,
              mobile: f,
              reject_hint: nn != null
            }), c?.readOnly === !0 ? jsxRuntime.jsxs(`div`, {
              style: Composer_1176_gG.readonly_composer,
              role: `note`,
              children: [jsxRuntime.jsx(WithNameView, {
                name: `file`,
                size: 14
              }), jsxRuntime.jsx(`span`, {
                style: Composer_1176_gG.readonly_text,
                children: `只读会话，输入已禁用`
              }), jsxRuntime.jsx(`span`, {
                style: Composer_1176_gG.readonly_hint,
                children: `需要继续？点上方「在 sessionDae 中继续」`
              })]
            }) : E ? jsxRuntime.jsxs(`div`, {
              className: `sessionDae-history-notice`,
              role: `status`,
              children: [jsxRuntime.jsx(`span`, {
                children: `会话已停止，恢复后可继续发送消息。`
              }), jsxRuntime.jsx(`button`, {
                type: `button`,
                disabled: !aa,
                onClick: () => useConnectionStore.getState().Send({
                  type: `session-activate`,
                  session_id: t
                }),
                children: aa ? `恢复会话` : `等待连接`
              })]
            }) : jsxRuntime.jsxs(`div`, {
              style: pt ? Composer_1176_gG.input_shroud : Composer_1176_gG.input_live,
              children: [pt && jsxRuntime.jsx(`div`, {
                style: Composer_1176_gG.shroud_hint,
                children: `等待你的选择…`
              }), T && jsxRuntime.jsx(`div`, {
                style: Composer_1176_gG.waking_hint,
                role: `status`,
                children: `正在唤醒会话…`
              }), D ? jsxRuntime.jsxs(`div`, {
                style: Composer_1176_gG.suspended_hint,
                children: [jsxRuntime.jsx(`span`, {
                  children: `会话处于节能状态（已释放内存）`
                }), jsxRuntime.jsx(`button`, {
                  style: Composer_1176_gG.suspended_resume,
                  onClick: () => useConnectionStore.getState().Send({
                    type: `session-activate`,
                    session_id: t
                  }),
                  children: `恢复会话`
                })]
              }) : jsxRuntime.jsx(InputChevronView, {
                session_id: t,
                commands: F,
                turn_running: ni,
                draft_version: ei,
                interrupt_phase: ai,
                interrupt_feedback: oi,
                onSideAsk: la ? function (e) {
                  if (!c || !la) return !1;
                  if (pa && fa?.status === `stopped`) return useUiPrefsUpdateStore.getState().ShowToast(`error`, `请先恢复该 btw，问题仍在主草稿中`), !1;
                  let t = useConnectionStore.getState();
                  if (!va(t)) return useUiPrefsUpdateStore.getState().ShowToast(`error`, `连接未就绪，请稍后重试`), !1;
                  if (pa && ta?.live.draft && !ta.live.draft.text.trim()) return xa({
                    ...ta.live.draft,
                    text: e
                  });
                  let n = InputSubmit_(c, L, e, t.Send, useInterruptStore.getState().NoteSubmission_, !pa);
                  return n && i?.showSide?.(), n;
                } : void 0,
                sideStatus: g?.sideStatus,
                onOpenSide: la ? () => ba(!0) : ca ? ua : void 0,
                nestedSide: e ? {
                  attach: Ci ? void 0 : () => gn.current?.click(),
                  attachmentCount: Ei?.count ?? 0,
                  showAttachments: fo,
                  busy: !!Ei?.uploading
                } : void 0,
                prepareText: e ? n => SessionRename_3(t, n, e.currentContext) : void 0,
                btw_state: si,
                inject_ref: n,
                input_el_ref: ci,
                prompt_as_button: li,
                on_prompt_hover: pi,
                on_focus_change: di,
                mobile: f,
                model_id: ea,
                can_submit: eo,
                on_submit_blocked: to,
                on_upload_batch_: Ea,
                attachments: xi,
                fileAliases: wi,
                open_commands: b ? () => y(`insert`) : void 0
              })]
            }), e && c && jsxRuntime.jsx(ModelSettingsView, {
              session: c,
              parent: e.id,
              busy: ni,
              connected: aa
            }, c.id), !E && g && (!Ci || g.features) && c?.readOnly !== !0 && jsxRuntime.jsx(`div`, {
              className: `sessionDae-workspace-controls`,
              children: g.features
            }), w !== null && jsxRuntime.jsx(`div`, {
              role: `status`,
              style: Composer_1176_gG.link_notice,
              children: w
            }), !e && jsxRuntime.jsxs(`div`, {
              className: `sessionDae-dock-status`,
              children: [jsxRuntime.jsx(Component_1026, {
                status: c?.status ?? `idle`,
                model_name: c?.features?.model ?? ``,
                meter: M,
                agents_badge: Ce,
                on_toggle_agents: function () {
                  ht || (nt.SetOpen(!1), Et(!1)), gt(!ht);
                },
                shells_badge: nt.badge,
                on_toggle_shells: f ? void 0 : function () {
                  nt.open || (gt(!1), Et(!1)), nt.SetOpen(!nt.open);
                },
                attachments_badge: b ? void 0 : Ei,
                on_toggle_attachments: fo,
                badge_attention: we?.attention === !0 && !M.reduced_motion,
                compacting_ms: be == null ? null : le - be.start_ms,
                scheduled_pill: Helper_517_E4(c?.pendingSchedules, le),
                mobile: f,
                ctx_usage: it
              }), g && c && jsxRuntime.jsxs(jsxRuntime.Fragment, {
                children: [jsxRuntime.jsxs(`span`, {
                  className: `sessionDae-meter-tag`,
                  title: `本会话费用`,
                  children: [`$`, c.costUsd > 0 && c.costUsd < 0.001 ? c.costUsd.toFixed(6) : c.costUsd.toFixed(2)]
                }), c.contextLimit > 0 && jsxRuntime.jsxs(`span`, {
                  className: `sessionDae-meter-tag`,
                  title: c.contextTokens + ` / ` + c.contextLimit,
                  children: [`上下文 `, jsxRuntime.jsx(`progress`, {
                    value: c.contextTokens,
                    max: c.contextLimit
                  }), Math.min(100, Math.round(100 * c.contextTokens / c.contextLimit)), `%`]
                })]
              }), g && jsxRuntime.jsx(RuntimeView, {
                workspace: c?.workspace
              })]
            })]
          }), jsxRuntime.jsx(WithItem2, {
            item: ge,
            on_close: () => {
              o !== null && ve(o);
            },
            input_el_ref: ci,
            mobile: f
          }), jsxRuntime.jsx(`input`, {
            type: `file`,
            multiple: !0,
            hidden: !0,
            ref: gn,
            onChange: e => {
              e.target.files && co(e.target.files), e.target.value = ``;
            }
          }), jsxRuntime.jsx(`input`, {
            type: `file`,
            hidden: !0,
            ref: _n,
            onChange: e => {
              let i = Array.from(e.target.files ?? []);
              if (i.length === 0) {
                e.target.value = ``;
                return;
              }
              let a = i[0].webkitRelativePath?.split(`/`)[0] || `folder`,
                o = Util_767_eE;
              useUploadStore.getState().BeginFolderUpload(t, {
                root: `root-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
                root_token: a,
                files: i.map(e => ({
                  file: e,
                  relpath: e.webkitRelativePath ?? e.name
                }))
              }, {
                on_done: e => {
                  Et(!1), Helper_773_sE(r, n, t)?.(`#` + (e.root_token ?? a) + `/ `);
                },
                ...(ea === `` ? {} : {
                  model_id: ea
                }),
                on_filter: e => {
                  o = Helper_770_iE(o, e);
                }
              }), o.images > 0 && Ea(o), e.target.value = ``;
            },
            webkitdirectory: ``,
            directory: ``
          }), en && jsxRuntime.jsx(`div`, {
            style: Composer_1176_gG.relay_hint,
            children: `relay 会话不支持附件上传`
          })]
        }), la && ta && (pa || ha) && jsxRuntime.jsx(SessionThinkingView, {
          id: t,
          hidden: !pa,
          thread: ta,
          mobile: f,
          tabs: Helper_91_En(ta).map(e => e.live),
          on_collapse: ga,
          titleFor: e => Helper_93_tr(e, `title`),
          saveTitle: (e, t) => Helper_94_nr(e, `title`, t),
          on_dismiss: e => Helper_102_ur(t, e),
          on_select: e => Helper_101_lr(t, e),
          on_close: e => {
            let n = SessionMapStore_.getState().get(t);
            n && Helper_91_En(n).some(t => t.live.ticket === e.ticket) && (e.child && !va() ? useUiPrefsUpdateStore.getState().ShowToast(`error`, `连接未就绪，暂时无法删除 btw。`) : (Helper_103_dr(t, e.ticket), SessionMapStore_.getState().has(t) || i?.showSide?.()));
          },
          on_new_tab: () => ba(!0),
          stopped: fa?.status === `stopped`,
          firstInputStatus: fa?.sideFirstInputStatus,
          on_retry_first: () => {
            let e = useConnectionStore.getState();
            if (!c || !fa || !va(e)) {
              useUiPrefsUpdateStore.getState().ShowToast(`error`, `请在连接恢复后重试。`);
              return;
            }
            let t = fa.sideFirstInputStatus === `unknown`;
            (!t || window.confirm(`首问可能已经送达。请先核对会话记录，确定再次发送吗？`)) && Helper_118_Er(c, fa, e.Send, t);
          },
          on_retry: () => xa(ta.live.initial ?? {
            text: ta.live.question
          }),
          children: !ta.live.child && !ta.error && c ? jsxRuntime.jsx(AttachmentToggle, {
            pending: !ta.live.draft,
            question: ta.live.question,
            mobile: f,
            session: c,
            draft: ta.live.draft ?? ta.live.initial ?? {
              text: ``
            },
            commands: F,
            connected: aa,
            edit: e => Helper_99_sr(t, ta.live.ticket, e),
            start: xa
          }, ta.live.order) : fa?.status === `stopped` ? jsxRuntime.jsx(`div`, {
            className: `side-body`,
            children: jsxRuntime.jsx(`button`, {
              type: `button`,
              className: `side-btn side-retry`,
              disabled: !aa,
              onClick: () => useConnectionStore.getState().Send({
                type: `session-activate`,
                session_id: fa.id
              }),
              children: `恢复此 btw`
            })
          }) : ta.live.child && jsxRuntime.jsx(WorkspaceControlsView, {
            session_id: ta.live.child,
            inject_ref: _a,
            sideParent: {
              firstQuestion: ta.live.initial && ![`failed`, `unknown`].includes(fa?.sideFirstInputStatus ?? ``) ? ta.live.question : void 0,
              initial: ta.live.initial,
              currentContext: () => Helper_68_yt(L),
              id: t,
              syncPending: !!ta.live.queuedContext,
              returnAnswer: function (e) {
                let r = ci.current;
                !r || !n?.current || r.disabled ? useUiPrefsUpdateStore.getState().ShowToast(`error`, `主输入框暂不可用，请稍后再试`) : (r.setSelectionRange(r.value.length, r.value.length), n.current((r.value ? `

` : ``) + `btw 结论（供参考）
` + e), f && Helper_100_cr(t, !0), r.focus(), useUiPrefsUpdateStore.getState().ShowToast(`success`, `已放入主会话草稿，确认后发送`));
              },
              promote: function () {
                if (!va()) {
                  useUiPrefsUpdateStore.getState().ShowToast(`error`, `连接未就绪，请稍后再试。`);
                  return;
                }
                let e = SessionRename_2(t);
                if (!e) return;
                let n = useSessionStore.getState().sessions.find(t => t.id === e)?.name;
                if (n?.startsWith(`btw · `)) {
                  let t = n.slice(5).trim() || `新聊天`;
                  useConnectionStore.getState().Send({
                    type: `session-rename`,
                    session_id: e,
                    name: t
                  });
                }
                SessionMapStore_.getState().has(t) || i?.closeSide?.(), useSessionStore.getState().SetActiveSession(e), usePaneLayoutStore.getState().OpenFullscreenSession(e), useConnectionStore.getState().Send({
                  type: `input-focus`,
                  session_id: e
                });
              },
              sync: () => {
                let e = Helper_68_yt(L);
                !e && !ta.live.queuedContext ? useUiPrefsUpdateStore.getState().ShowToast(`error`, `主会话还没有可同步的消息`) : function (e, t) {
                  let n = GetSessionMapEntry_(e);
                  n?.live.child && Helper_89_wn(e, {
                    ...n,
                    live: {
                      ...n.live,
                      queuedContext: t
                    }
                  });
                }(t, ta.live.queuedContext ? void 0 : e);
              }
            }
          }, ta.live.child)
        }, `side-thread:${t}`), jsxRuntime.jsx(Composer, {
          session_id: t,
          btw_state: si,
          btw_start_time: mi,
          session_status: c?.status,
          onClose: () => Nodes_214_B.getState().ClearBtwState_(t),
          input_el_ref: ci,
          mobile: f
        }, `btw-card:${t}`), _i && vi === `docked` ? jsxRuntime.jsx(SessionModelView, {
          mode: `docked`,
          todos: hi?.todos ?? StopError_iG,
          agents: yi,
          context: R,
          session: bi,
          on_collapse: i.on_toggle
        }) : null]
      })
    }, t)
  });
}
