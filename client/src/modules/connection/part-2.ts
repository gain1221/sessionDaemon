// sessionDae/client/src/modules/connection/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：connection — 连接层：WebSocket 客户端、URL 构造、重连退避、心跳与状态机。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { useAssistantStore } from "../assistant/part-1.ts";
import { SessionActiveView } from "../assistant/part-3.ts";
import { Component_1267, Helper_1269_TY } from "../assistant/part-4.ts";
import { LoginRetryView } from "../auth/part-2.ts";
import { Helper_645_r7, useUploadStore } from "../composer/part-1.ts";
import { FeatureRow, Helper_753_pT } from "../composer/part-2.ts";
import { UploadCancelView } from "../composer/part-5.ts";
import { SessionProjectView2 } from "../composer/part-7.ts";
import { Helper_302_ff, useDialogStore } from "../dialogs/part-1.ts";
import { SessionTerminal } from "../feedback/part-1.ts";
import { Component_6, Icon_532Icon, Icons_500_a4, Icons_500_i4, Icons_500_o4, WithNameView } from "../icons/part-1.ts";
import { CloseView, OverlayRgbView2, PrimaryView, WithChildrenView3, WithStatusView } from "../icons/part-3.ts";
import { Input, WelcomeDialog } from "../importer/part-1.ts";
import { Helper_84_mn, Nodes_214_B, useNodesStore } from "../nodes/part-1.ts";
import { Component_1307, Helper_1315_wZ, NodeRemoteView, NodeView, SessionLoginView, SessionNodeView, VersionView, usePrimaryRgbStore } from "../nodes/part-2.ts";
import { Helper_31_re, Resize_ } from "../protocol/part-1.ts";
import { WorkspaceBranchesView } from "../sessions/part-1.ts";
import { SessionOpenView3 } from "../sessions/part-2.ts";
import { Helper_16_w, Helper_284_hd, Helper_297_nf, Helper_34_oe, RandomUuid_, Util_294_Ed } from "../shared/part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_838_ck } from "../shared/part-3.ts";
import { Helper_1356_b, Set_Util_1357_x, Util_1343_r, Util_1357_x } from "../shared/part-5.ts";
import { FileRetryView, Helper_121_ni, Helper_1301_cZ, Helper_271_nd, Helper_485_g2, PrimaryRgb_c, PrimaryRgb_s, SessionMapStore_, UpdateInstallNowView, WithInjectRefsView, useConnectionStore, useModalRequestStore, useOpenPreviewStore, usePaneLayoutStore, useSessionStore, useTeamsStore } from "../store/part-1.ts";
import { Helper_1361_E } from "../store/part-2.ts";
import { RefreshUpdateView, useUpdateStore } from "../transcript/part-1.ts";
import { Input18, SessionSettingsView2 } from "../workspace/part-2.ts";

// ── FunctionDeclaration · WorkspaceBrandView
export function WorkspaceBrandView() {
  let [e, t] = React.useState({
      open: !1,
      mode: `session`
    }),
    n = useModalRequestStore(e => e.SetHandler);
  function r(e) {
    t({
      open: !0,
      mode: e?.mode ?? `session`,
      preselect_agent: e?.preselect_agent,
      initial_workspace: e?.initial_workspace,
      initial_name: e?.initial_name,
      initial_draft: e?.initial_draft
    });
  }
  React.useEffect(() => (n(e => {
    t({
      open: !0,
      mode: `session`,
      initial_workspace: e.workspace,
      initial_name: `继续：${e.name}`,
      initial_draft: e.handoff?.draft ?? ``
    });
  }), () => n(null)), [n]);
  function i() {
    t(e => ({
      ...e,
      open: !1
    }));
  }
  let [a, o] = React.useState(!0),
    [s, c] = React.useState(null),
    l = SessionMapStore_(e => Helper_121_ni(e).join(`,`)),
    [d, f] = React.useState(!1),
    [h, g] = React.useState(!1);
  function _(e) {
    x(e), g(!0);
  }
  let [y, x] = React.useState(`claude-code`),
    [S, C] = React.useState(null),
    T = React.useRef(new Map()),
    E = useSessionStore(e => e.sessions),
    D = useSessionStore(e => e.active_session_id),
    O = usePaneLayoutStore(e => e.root),
    k = useOpenPreviewStore(e => e.preview_name !== null),
    A = useAssistantStore(e => e.open),
    j = useConnectionStore(e => e.status),
    M = useConnectionStore(e => e.down_since);
  useConnectionStore(e => e.down_ticks);
  let N = useConnectionStore(e => e.node_gate),
    P = function (e, t) {
      return e.node_gate === null ? e.status === `disconnected` || e.status !== `connected` && e.down_since !== null && t - e.down_since >= 5e3 : !1;
    }({
      status: j,
      down_since: M,
      node_gate: N
    }, Date.now()),
    ee = useConnectionStore(e => e.offline),
    F = useConnectionStore(e => e.link?.relay_node.state === `down` ? e.link.relay_node.reason ?? null : null),
    te = useConnectionStore(e => e.Connect),
    ne = useUpdateStore(e => e.last_server_version),
    ie = useTeamsStore(e => e.active_team_id),
    ae = useTeamsStore(e => e.active_team_id && e.teams.find(t => t.id === e.active_team_id) || null),
    se = useTeamsStore(e => e.CloseTeamView),
    ce = usePrimaryRgbStore(e => e.modal_open),
    le = usePrimaryRgbStore(e => e.draft_preview),
    ue = useUploadStore(e => e.pending_confirm_),
    de = Icon_532Icon(),
    [fe, pe] = React.useState(!1),
    me = Resize_() <= 950,
    [he, I] = React.useState(!1),
    [L, ge] = React.useState(!1),
    _e = a || !O,
    ve = Helper_16_w(E, l),
    ye = ve.find(e => e.id === D)?.workspace || ve[0]?.workspace,
    be = ve.filter(e => e.status === `stopped`).sort((e, t) => (t.lastActiveAt ?? t.createdAt) - (e.lastActiveAt ?? e.createdAt)),
    xe = L || (me ? !he : fe),
    Se = e => me ? I(!e) : pe(e);
  React.useEffect(() => {
    I(!1);
  }, [me]), React.useEffect(() => {
    if (de) return;
    let e = e => {
      if (e.defaultPrevented || e.isComposing || document.querySelector(`dialog[open],[role=dialog]:not([hidden])`)) return;
      if (e.key === `Escape` && L) {
        ge(!1);
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.repeat) return;
      let t = e.key.toLowerCase();
      _e && (t === `/` || t === `b` && e.shiftKey) || [`k`, `b`, `/`].includes(t) && (e.preventDefault(), ge(!1), t === `k` ? (Se(!1), requestAnimationFrame(() => {
        let e = document.querySelector(`.sessionDae-filter input`);
        e?.focus(), e?.select();
      })) : t === `b` && !e.shiftKey ? Se(!xe) : t === `b` ? requestAnimationFrame(() => document.querySelector(`.sessionDae-workspace-pane[data-current=true] button[data-side-toggle],.sessionDae-workspace-pane.single button[data-side-toggle]`)?.click()) : document.dispatchEvent(new Event(`sessionDae-open-commands`)));
    };
    return document.addEventListener(`keydown`, e), () => document.removeEventListener(`keydown`, e);
  }, [de, L, me, xe, _e]);
  let [Ce, we] = React.useState(!1),
    [Te, Ee] = React.useState(!1),
    [et, tt] = React.useState(!1),
    nt = useUpdateStore(e => e.state),
    it = useUpdateStore(e => e.scanner_disabled),
    at = useNodesStore(e => e.node_legacy),
    ot = useNodesStore(e => e.portal_mode),
    st = useNodesStore(e => e.current_node_id),
    ct = useNodesStore(e => e.nodes),
    lt = usePaneLayoutStore(e => e.focused_pane_id);
  React.useEffect(() => (te(), () => {
    useConnectionStore.getState().Disconnect();
  }), []);
  let ut = useConnectionStore(e => e.status !== `connected` || Helper_485_g2(e));
  React.useEffect(() => {
    st && useConnectionStore.getState().status !== `connected` || st && Helper_485_g2(useConnectionStore.getState()) || Helper_271_nd().catch(() => {});
  }, [st, ut]), React.useEffect(() => {
    let e = () => void useAssistantStore.getState().ConsumePairLink();
    return e(), window.addEventListener(`hashchange`, e), () => window.removeEventListener(`hashchange`, e);
  }, []), React.useEffect(() => {
    let e = () => void useAssistantStore.getState().ConsumeOpenLink();
    return e(), window.addEventListener(`hashchange`, e), () => window.removeEventListener(`hashchange`, e);
  }, []);
  let dt = React.useRef(new Set());
  React.useEffect(() => {
    let e = new Set(E.map(e => e.id)),
      t = dt.current;
    if (dt.current = e, !D || t.has(D) || !e.has(D)) return;
    o(!1);
    let n = usePaneLayoutStore.getState();
    if (!n.HasSession(D)) switch (function (e, t) {
      return e ? t ? `switch` : e.type === `split` ? `fullscreen` : `switch` : `single`;
    }(n.root, n.IsTeamViewActive())) {
      case `single`:
        n.SetSinglePane(D);
        break;
      case `fullscreen`:
        n.OpenFullscreenSession(D);
        break;
      case `switch`:
        n.SwitchFocusedPane(D);
    }
  }, [E, D]), React.useEffect(() => {
    let e = Helper_645_r7(E.map(e => e.id), S, Date.now());
    e && (o(!1), C(null), useSessionStore.getState().SetActiveSession(e.id), usePaneLayoutStore.getState().OpenFullscreenSession(e.id), useConnectionStore.getState().Send({
      type: `session-activate`,
      session_id: e.id
    }), e.draft && useConnectionStore.getState().Send({
      type: `session-auto-submit`,
      session_id: e.id,
      text: e.draft,
      submission_id: RandomUuid_()
    }));
  }, [E, S]), React.useEffect(() => {
    let e = new Map(E.map(e => [e.id, e])),
      t = usePaneLayoutStore.getState(),
      n = t.GetSessionIds();
    for (let r of n) {
      let n = e.get(r);
      n ? !Helper_34_oe(n.status) && !t.IsPinned(r) && t.RemovePane(r) : t.RemovePane(r);
    }
  }, [E]);
  let ft = Helper_284_hd(O, lt),
    pt = ft === null ? null : E.find(e => e.id === ft) || null,
    mt = st === null ? null : ct.find(e => e.id === st) || null,
    ht = ot && st === null ? `选择节点…` : mt?.display_name ?? (st === null ? `本机` : `节点`),
    gt = Helper_1301_cZ(mt),
    _t = Nodes_214_B(e => de && ft !== null ? e.events_.get(ft) : void 0),
    vt = React.useMemo(() => {
      if (!de || pt == null) return null;
      let e = Helper_838_ck(_t ?? Util_1343_r),
        t = Helper_753_pT({
          context_tokens: pt.contextTokens,
          context_limit: pt.contextLimit,
          effective_window: e?.effective_window ?? null,
          context_health: e,
          cache_read: pt.cacheRead,
          cache_creation: pt.cacheCreation,
          input_tokens: pt.inputTokens
        });
      return t.is_limit_known ? `ctx ${Math.min(t.percent, 100).toFixed(0)}%` : null;
    }, [de, pt, _t]);
  if (React.useEffect(() => {
    let e = Helper_297_nf(E, Date.now());
    if (Helper_302_ff(e), e === null) return;
    let t = setInterval(() => {
      Helper_302_ff(Helper_297_nf(useSessionStore.getState().sessions, Date.now()));
    }, Util_294_Ed);
    return () => clearInterval(t);
  }, [E]), N) {
    let e = N === `checking`;
    return jsxRuntime.jsx(`main`, {
      style: {
        height: `100dvh`,
        display: `grid`,
        placeItems: `center`,
        color: DESIGN_TOKENS.ink
      },
      children: jsxRuntime.jsxs(`div`, {
        role: `status`,
        style: {
          padding: 24,
          maxWidth: 420
        },
        children: [jsxRuntime.jsx(`h2`, {
          children: e ? `正在核验节点访问权限` : N === `identity` ? `请重新绑定登录身份` : `当前账号无法访问此节点`
        }), jsxRuntime.jsx(`p`, {
          children: e ? `节点列表暂不可用时会自动重试。` : `已停止自动连接。请刷新页面，或返回列表重新选择节点；未发送的输入会保留为草稿。`
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn`,
          onClick: () => Helper_84_mn(null),
          children: `返回节点列表`
        }), ` `, !e && jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn`,
            onClick: () => location.reload(),
            children: `刷新页面`
          }), ` `, jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn`,
            onClick: te,
            children: `重新检查`
          })]
        })]
      })
    });
  }
  let yt = ee && jsxRuntime.jsxs(`div`, {
    role: `status`,
    style: PrimaryRgb_s.reconnect_banner,
    children: [F === `node_unreachable` ? `节点响应超时 · 只读，正在重试。草稿不会自动发送。` : `节点暂时离线 · 只读，恢复后将自动同步。草稿不会自动发送。`, jsxRuntime.jsx(`button`, {
      style: PrimaryRgb_s.reconnect_btn,
      onClick: () => Helper_84_mn(null),
      children: `返回节点列表`
    })]
  });
  return de ? jsxRuntime.jsxs(WithChildrenView3, {
    children: [jsxRuntime.jsx(SessionOpenView3, {
      session_name: pt ? pt.name : `sessionDae`,
      info_count: function (e, t, n) {
        return (t || e !== `hidden` ? 1 : 0) + +!!n;
      }(nt, it, at),
      on_open_info: () => Ee(!0),
      node_label: ht,
      node_offline: gt,
      on_open_drawer: () => we(!0),
      on_open_features: () => tt(!0)
    }), pt && jsxRuntime.jsx(WithStatusView, {
      status: Helper_31_re(pt),
      model_name: pt.features?.model ?? ``,
      ctx_usage: vt
    }), yt, P && jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_s.reconnect_banner,
      children: [jsxRuntime.jsx(`span`, {
        children: `Connection lost. Attempting to reconnect...`
      }), jsxRuntime.jsx(`button`, {
        style: PrimaryRgb_s.reconnect_btn,
        onClick: () => {
          useConnectionStore.getState().Disconnect({
            redial: !0
          }), setTimeout(() => useConnectionStore.getState().Connect(), 100);
        },
        children: `Reconnect Now`
      })]
    }), ie && ae && jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_s.team_banner,
      children: [jsxRuntime.jsx(`span`, {
        style: PrimaryRgb_s.team_banner_label,
        children: `Viewing team:`
      }), jsxRuntime.jsx(`span`, {
        style: PrimaryRgb_s.team_banner_name,
        children: ae.name
      }), ae.member_sessions && ae.member_sessions.length > 3 && jsxRuntime.jsxs(`span`, {
        style: PrimaryRgb_s.team_banner_overflow,
        children: [`(showing lead + first 3 of `, ae.member_sessions.length, ` members)`]
      }), jsxRuntime.jsx(`button`, {
        style: PrimaryRgb_s.team_banner_exit,
        onClick: se,
        title: `Restore previous layout`,
        children: `Exit Team View`
      })]
    }), jsxRuntime.jsx(Component_1307, {}), jsxRuntime.jsx(`main`, {
      style: PrimaryRgb_c.main,
      children: A ? jsxRuntime.jsx(SessionActiveView, {
        mobile: !0
      }) : ot && st === null ? Helper_1315_wZ({
        portal_mode: ot,
        current_node_id: st,
        nodes: ct
      }) ? jsxRuntime.jsx(LoginRetryView, {}) : jsxRuntime.jsx(SessionNodeView, {
        on_open_node_picker: () => we(!0)
      }) : O ? jsxRuntime.jsx(WithInjectRefsView, {
        inject_refs: T
      }) : jsxRuntime.jsx(WorkspaceBranchesView, {
        mobile: !0,
        on_new_session: r
      })
    }), jsxRuntime.jsx(OverlayRgbView2, {
      open: Ce,
      on_open: () => we(!0),
      on_close: () => we(!1),
      children: jsxRuntime.jsx(WorkspaceBranchesView, {
        mobile: !0,
        on_new_session: function (e) {
          we(!1), r(e);
        },
        on_session_selected: () => we(!1)
      })
    }), Te && jsxRuntime.jsxs(CloseView, {
      open: !0,
      on_close: () => Ee(!1),
      title: `通知`,
      children: [jsxRuntime.jsx(UpdateInstallNowView, {}), jsxRuntime.jsx(NodeRemoteView, {}), jsxRuntime.jsx(RefreshUpdateView, {})]
    }), et && pt && jsxRuntime.jsx(CloseView, {
      open: !0,
      on_close: () => tt(!1),
      title: `会话控件`,
      children: jsxRuntime.jsx(FeatureRow, {
        session: pt
      })
    }), jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_c.version_line,
      children: [jsxRuntime.jsx(`span`, {
        style: {
          ...PrimaryRgb_s.dot,
          background: j === `connected` ? DESIGN_TOKENS.success : j === `connecting` ? DESIGN_TOKENS.warning : DESIGN_TOKENS.error
        }
      }), jsxRuntime.jsxs(`span`, {
        style: PrimaryRgb_c.version_text,
        children: [`sessionDae`, ne ? ` ${ne}` : ``]
      })]
    }), e.open && jsxRuntime.jsx(SessionProjectView2, {
      initial_mode: e.mode,
      preselect_agent: e.preselect_agent,
      initial_workspace: e.initial_workspace,
      initial_name: e.initial_name,
      initial_draft: e.initial_draft,
      on_close: i
    }, `${e.mode}:${e.preselect_agent ?? ``}:${e.initial_name ?? ``}`), d && jsxRuntime.jsx(Input18, {
      on_close: () => f(!1)
    }), h && jsxRuntime.jsx(Input, {
      initial_source: y,
      on_close: () => g(!1),
      on_imported: (e, t) => C({
        id: e,
        draft: t,
        at: Date.now()
      })
    }), ue && jsxRuntime.jsx(UploadCancelView, {
      mobile: de,
      display_name: ue.file.name,
      size: ue.file.size,
      on_confirm: () => useUploadStore.getState().ConfirmUpload(),
      on_cancel: () => useUploadStore.getState().CancelUpload()
    }), jsxRuntime.jsx(Component_1267, {}), jsxRuntime.jsx(Helper_1269_TY, {}), ce && !le && jsxRuntime.jsx(SessionTerminal, {
      on_close: () => usePrimaryRgbStore.getState().CloseModal()
    }), le && jsxRuntime.jsx(SessionTerminal, {
      no_persist: !0,
      initial_draft: le,
      on_close: () => usePrimaryRgbStore.getState().SetDraftPreview(null)
    }), jsxRuntime.jsx(SessionLoginView, {})]
  }) : jsxRuntime.jsxs(`div`, {
    style: PrimaryRgb_s.root,
    className: L ? `sessionDae-desktop sessionDae-nav-hidden sessionDae-focused` : xe ? `sessionDae-desktop sessionDae-nav-hidden` : `sessionDae-desktop`,
    children: [me && he && !L && jsxRuntime.jsx(`button`, {
      className: `sessionDae-drawer-shade`,
      "aria-label": `关闭会话侧栏`,
      onClick: () => I(!1)
    }), jsxRuntime.jsx(WorkspaceBranchesView, {
      at_home: _e,
      on_session_selected: () => {
        o(!1), I(!1);
      },
      on_new_session: r
    }), jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_s.main,
      children: [yt, P && jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_s.reconnect_banner,
        children: [jsxRuntime.jsx(`span`, {
          children: `Connection lost. Attempting to reconnect...`
        }), jsxRuntime.jsx(`button`, {
          style: PrimaryRgb_s.reconnect_btn,
          onClick: () => {
            useConnectionStore.getState().Disconnect({
              redial: !0
            }), setTimeout(() => useConnectionStore.getState().Connect(), 100);
          },
          children: `Reconnect Now`
        })]
      }), jsxRuntime.jsx(Component_1307, {}), jsxRuntime.jsx(NodeRemoteView, {}), jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_s.status_bar,
        children: [jsxRuntime.jsxs(`span`, {
          style: PrimaryRgb_s.brand_row,
          children: [jsxRuntime.jsxs(`button`, {
            id: `goHome`,
            type: `button`,
            onClick: function () {
              ge(!1), I(!1), o(!0);
            },
            title: `返回欢迎页`,
            "aria-label": `sessionDae · 返回欢迎页`,
            style: PrimaryRgb_s.brand,
            className: `sessionDae-workspace-brand`,
            children: [jsxRuntime.jsx(`svg`, {
              width: `23`,
              height: `23`,
              viewBox: `0 0 24 24`,
              strokeWidth: `2.5`,
              fill: `none`,
              stroke: `currentColor`,
              strokeLinecap: `round`,
              strokeLinejoin: `round`,
              "aria-hidden": `true`,
              children: jsxRuntime.jsx(`path`, {
                d: `M4 6l6 6-6 6m9-1h7`
              })
            }), `sessionDae`]
          }), ne ? jsxRuntime.jsx(`span`, {
            style: PrimaryRgb_s.version_pill,
            children: ne
          }) : null, jsxRuntime.jsx(NodeView, {}), jsxRuntime.jsx(VersionView, {})]
        }), jsxRuntime.jsxs(`div`, {
          style: PrimaryRgb_s.status,
          className: `sessionDae-link-status`,
          role: `status`,
          "data-connected": j === `connected`,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              ...PrimaryRgb_s.dot,
              background: j === `connected` ? DESIGN_TOKENS.led_success : j === `connecting` ? DESIGN_TOKENS.led_warning : DESIGN_TOKENS.error
            }
          }), jsxRuntime.jsx(`span`, {
            style: PrimaryRgb_s.status_text,
            children: j === `connected` ? `已连接` : j === `connecting` ? `连接中…` : `已断开`
          })]
        }), !_e && jsxRuntime.jsxs(`button`, {
          className: `sessionDae-focus-mode sessionDae-tool`,
          type: `button`,
          title: L ? `退出专注模式 · Esc` : `专注模式`,
          "aria-label": `切换专注模式`,
          "aria-pressed": L,
          onClick: () => ge(!L),
          children: [jsxRuntime.jsx(WithNameView, {
            name: `focus`,
            size: 15
          }), jsxRuntime.jsx(`span`, {
            children: L ? `退出专注` : `专注`
          })]
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-btn sessionDae-btn--icon`,
          type: `button`,
          title: xe ? `展开侧栏` : `收起侧栏`,
          "aria-expanded": !xe,
          "aria-label": xe ? `展开侧栏` : `收起侧栏`,
          onClick: () => {
            ge(!1), Se(!xe);
          },
          children: jsxRuntime.jsx(WithNameView, {
            name: `left`
          })
        })]
      }), jsxRuntime.jsx(UpdateInstallNowView, {}), jsxRuntime.jsx(RefreshUpdateView, {}), ie && ae && jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_s.team_banner,
        children: [jsxRuntime.jsx(`span`, {
          style: PrimaryRgb_s.team_banner_label,
          children: `Viewing team:`
        }), jsxRuntime.jsx(`span`, {
          style: PrimaryRgb_s.team_banner_name,
          children: ae.name
        }), ae.member_sessions && ae.member_sessions.length > 3 && jsxRuntime.jsxs(`span`, {
          style: PrimaryRgb_s.team_banner_overflow,
          children: [`(showing lead + first 3 of `, ae.member_sessions.length, ` members)`]
        }), jsxRuntime.jsx(`button`, {
          style: PrimaryRgb_s.team_banner_exit,
          onClick: se,
          title: `Restore previous layout`,
          children: `Exit Team View`
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_s.terminal_area,
        children: [jsxRuntime.jsx(`div`, {
          style: {
            flex: 1,
            display: k || A || _e ? `none` : `flex`,
            overflow: `hidden`
          },
          children: O && jsxRuntime.jsx(Icons_500_i4.Provider, {
            value: () => ge(!1),
            children: jsxRuntime.jsx(Icons_500_a4.Provider, {
              value: L,
              children: jsxRuntime.jsx(Icons_500_o4.Provider, {
                value: xe,
                children: jsxRuntime.jsx(WithInjectRefsView, {
                  inject_refs: T
                })
              })
            })
          })
        }), !k && _e && !A && (Helper_1315_wZ({
          portal_mode: ot,
          current_node_id: st,
          nodes: ct
        }) ? jsxRuntime.jsx(LoginRetryView, {}) : jsxRuntime.jsx(`section`, {
          id: `welcome`,
          className: `sessionDae-bubble-root`,
          "aria-labelledby": `welcomeTitle`,
          children: jsxRuntime.jsxs(`div`, {
            className: `welcome-inner`,
            children: [jsxRuntime.jsx(Component_6, {}), jsxRuntime.jsxs(`h1`, {
              id: `welcomeTitle`,
              children: [`欢迎使用 `, jsxRuntime.jsx(`span`, {
                children: `sessionDae`
              })]
            }), jsxRuntime.jsxs(`div`, {
              className: `welcome-actions`,
              children: [jsxRuntime.jsxs(`button`, {
                className: `start-chat`,
                onClick: () => r({
                  initial_workspace: ye
                }),
                children: [jsxRuntime.jsx(WithNameView, {
                  name: `plus`
                }), `新建会话`]
              }), jsxRuntime.jsxs(`button`, {
                onClick: () => r({
                  mode: `project`
                }),
                children: [jsxRuntime.jsx(WithNameView, {
                  name: `folderPlus`
                }), `新建项目`]
              })]
            }), jsxRuntime.jsx(`div`, {
              className: `home-separator`,
              id: `importLabel`,
              children: `导入已有会话`
            }), jsxRuntime.jsxs(`div`, {
              className: `import-cards`,
              role: `group`,
              "aria-labelledby": `importLabel`,
              children: [jsxRuntime.jsx(PrimaryView, {
                source: `claude-code`,
                label: `Claude Code`,
                on_open: () => _(`claude-code`)
              }), jsxRuntime.jsx(PrimaryView, {
                source: `codex`,
                label: `Codex`,
                on_open: () => _(`codex`)
              })]
            }), jsxRuntime.jsxs(`button`, {
              className: `welcome-history`,
              onClick: () => c(`history`),
              children: [jsxRuntime.jsx(WithNameView, {
                name: `history`,
                size: 15
              }), `恢复历史会话`, jsxRuntime.jsx(`span`, {
                id: `historyCount`,
                children: be.length
              }), jsxRuntime.jsx(`i`, {
                children: jsxRuntime.jsx(WithNameView, {
                  name: `right`,
                  size: 13
                })
              })]
            })]
          })
        })), s && jsxRuntime.jsx(WelcomeDialog, {
          choice: s,
          history: be,
          close: () => c(null),
          scan: _,
          browse: () => f(!0),
          restore: e => {
            let t = usePaneLayoutStore.getState();
            t.PinSession(e.id), t.OpenFullscreenSession(e.id), useSessionStore.getState().SetActiveSession(e.id), e.readOnly || useConnectionStore.getState().Send({
              type: `session-activate`,
              session_id: e.id
            }), o(!1);
          },
          continueWith: (e, t) => r({
            initial_workspace: ye,
            initial_name: e,
            initial_draft: t
          })
        }), k && jsxRuntime.jsx(FileRetryView, {}), A && !k && jsxRuntime.jsx(SessionActiveView, {})]
      })]
    }), e.open && jsxRuntime.jsx(SessionSettingsView2, {
      initial_mode: e.mode,
      preselect_agent: e.preselect_agent,
      initial_workspace: e.initial_workspace,
      initial_name: e.initial_name,
      initial_draft: e.initial_draft,
      on_close: i
    }, `${e.mode}:${e.preselect_agent ?? ``}:${e.initial_name ?? ``}`), d && jsxRuntime.jsx(Input18, {
      on_close: () => f(!1)
    }), h && jsxRuntime.jsx(Input, {
      initial_source: y,
      on_file: e => {
        g(!1), c(e);
      },
      on_close: () => g(!1),
      on_imported: (e, t) => C({
        id: e,
        draft: t,
        at: Date.now()
      })
    }), ue && jsxRuntime.jsx(UploadCancelView, {
      display_name: ue.file.name,
      size: ue.file.size,
      on_confirm: () => useUploadStore.getState().ConfirmUpload(),
      on_cancel: () => useUploadStore.getState().CancelUpload()
    }), jsxRuntime.jsx(Component_1267, {}), jsxRuntime.jsx(Helper_1269_TY, {}), ce && !le && jsxRuntime.jsx(SessionTerminal, {
      on_close: () => usePrimaryRgbStore.getState().CloseModal()
    }), le && jsxRuntime.jsx(SessionTerminal, {
      no_persist: !0,
      initial_draft: le,
      on_close: () => usePrimaryRgbStore.getState().SetDraftPreview(null)
    }), jsxRuntime.jsx(SessionLoginView, {})]
  });
}

// ── FunctionDeclaration · Helper_1360_T
export function Helper_1360_T() {
  Util_1357_x !== null && (clearTimeout(Util_1357_x), Set_Util_1357_x(null));
  let e = Date.now(),
    t = null;
  for (let e of useDialogStore.getState().dialogs_.values()) {
    if (e.pending_request === void 0 || e.pending_since === void 0) continue;
    let n = e.pending_since + Helper_1356_b(e.pending_attempt ?? 0);
    (t === null || n < t) && (t = n);
  }
  if (t === null) return;
  let n = t - e;
  n <= 0 && useConnectionStore.getState().status !== `connected` || Set_Util_1357_x(setTimeout(Helper_1361_E, Math.max(0, n)));
}
