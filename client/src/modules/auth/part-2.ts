// sessionDae/client/src/modules/auth/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：auth — 登录与本地配置：登录门、飞书/设备码登录（relay 模式）、本地配置面板及其状态。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Auth_248_yl, FeishuAppId_, Helper_242_ul, Helper_253_Tl, Helper_254_El, useAuthGateStore, useAuthStore } from "./part-1.ts";
import { Helper_235_nl } from "../i18n/part-1.ts";
import { useNodesStore } from "../nodes/part-1.ts";
import { ErrorRgb_vZ } from "../nodes/part-2.ts";
import { PrimaryRgb_xX } from "../settings/part-2.ts";
import { Helper_241_ll, Helper_249_xl, Helper_250_Sl } from "../shared/part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_752_fT } from "../shared/part-3.ts";
import { Util_1291_CX } from "../shared/part-4.ts";
import { OverlayRgb5, Util_1316_TZ, Util_1318_eQ } from "../shared/part-5.ts";
import { PrimaryRgb_l } from "../store/part-1.ts";
import { Transcript_1164_SW } from "../transcript/part-4.ts";

// ── VariableDeclaration · OverlayRgb_l9, OverlayRgb_u9, OverlayRgb_d9, OverlayRgb_f9, OverlayRgb_p9, OverlayRgb_m9, OverlayRgb_h9, OverlayRgb_g9
export var OverlayRgb_l9 = {
    overlay: {
      position: `fixed`,
      inset: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      zIndex: 100
    },
    dialog: {
      background: DESIGN_TOKENS.surface_pearl,
      border: `none`,
      borderRadius: 14,
      width: 880,
      maxWidth: `90vw`,
      maxHeight: `86vh`,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`,
      boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)`
    },
    dialog_header: {
      padding: `14px 18px`,
      display: `flex`,
      justifyContent: `space-between`,
      alignItems: `center`,
      color: DESIGN_TOKENS.ink,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    title: {
      fontSize: 16,
      fontWeight: 650,
      letterSpacing: `-0.01em`
    },
    close_btn: {
      width: 28,
      height: 28,
      display: `inline-grid`,
      placeItems: `center`,
      padding: 0,
      background: `transparent`,
      border: `none`,
      borderRadius: 7,
      color: DESIGN_TOKENS.ink_muted_48,
      cursor: `pointer`
    },
    body: {
      display: `flex`,
      flexDirection: `row`,
      height: 640,
      minHeight: 0
    },
    nav_panel: {
      width: 160,
      borderRight: `1px solid ${DESIGN_TOKENS.hairline}`,
      padding: `12px 8px`,
      display: `flex`,
      flexDirection: `column`,
      gap: 4
    },
    nav_item: {
      padding: `8px 12px`,
      background: `transparent`,
      border: `none`,
      borderRadius: 8,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      cursor: `pointer`,
      textAlign: `left`
    },
    nav_item_active: {
      padding: `8px 12px`,
      background: DESIGN_TOKENS.canvas_parchment,
      border: `none`,
      borderRadius: 8,
      color: DESIGN_TOKENS.primary,
      fontSize: 13,
      cursor: `pointer`,
      textAlign: `left`,
      fontWeight: 600
    },
    content_panel: {
      flex: 1,
      padding: 16,
      overflow: `auto`
    }
  },
  OverlayRgb_u9 = {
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
      borderRadius: 0
    },
    body: {
      flexDirection: `column`,
      height: `auto`,
      flex: 1,
      minHeight: 0
    },
    nav_panel: {
      width: `auto`,
      flexDirection: `row`,
      flexWrap: `wrap`,
      borderRight: `none`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    content_panel: {
      minHeight: 0
    }
  },
  OverlayRgb_d9 = {
    container: {
      display: `flex`,
      flexDirection: `column`,
      gap: 14,
      height: `100%`
    },
    account_card: {
      display: `flex`,
      alignItems: `center`,
      gap: 12
    },
    account_info: {
      display: `flex`,
      flexDirection: `column`,
      gap: 2
    },
    account_name: {
      color: DESIGN_TOKENS.ink,
      fontSize: 14,
      fontWeight: 600
    },
    account_email: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12
    },
    reapply_box: {
      display: `flex`,
      alignItems: `center`,
      gap: 12,
      padding: `10px 12px`,
      background: `rgba(var(--sessionDae-warning-rgb), 0.10)`,
      border: `1px solid rgba(var(--sessionDae-warning-rgb), 0.35)`,
      borderRadius: 8
    },
    reapply_hint: {
      color: DESIGN_TOKENS.warning,
      fontSize: 12,
      flex: 1
    },
    reapply_btn: {
      padding: `6px 14px`,
      background: `rgba(var(--sessionDae-warning-rgb), 0.16)`,
      border: `1px solid rgba(var(--sessionDae-warning-rgb), 0.40)`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      cursor: `pointer`
    },
    actions: {
      display: `flex`,
      justifyContent: `flex-end`,
      gap: 8
    },
    logout_btn: {
      padding: `8px 14px`,
      background: DESIGN_TOKENS.canvas_parchment,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      cursor: `pointer`
    }
  },
  OverlayRgb_f9 = 64,
  OverlayRgb_p9 = 8,
  OverlayRgb_m9 = 360,
  OverlayRgb_h9 = 200,
  OverlayRgb_g9 = 300;

// ── FunctionDeclaration · Helper_673_y9
export function Helper_673_y9(e) {
  let t = window.innerHeight,
    n = Math.max(0, e.top - 16),
    r = Math.max(0, t - e.bottom - 16),
    i = n < OverlayRgb_h9 && r > n,
    a = Math.min(OverlayRgb_m9, i ? r : n);
  return {
    position: `fixed`,
    left: e.left,
    width: e.width,
    ...(i ? {
      top: e.bottom + OverlayRgb_p9
    } : {
      bottom: t - e.top + OverlayRgb_p9
    }),
    maxHeight: a
  };
}

// ── FunctionDeclaration · WithTodoView
export function WithTodoView({
  todo: e
}) {
  return jsxRuntime.jsxs(`div`, {
    style: Transcript_1164_SW.detail,
    children: [jsxRuntime.jsx(`div`, {
      style: Transcript_1164_SW.detail_desc,
      children: e.description
    }), e.blockedBy.length > 0 ? jsxRuntime.jsx(`div`, {
      style: Transcript_1164_SW.detail_meta,
      children: e.blockedBy.map(e => jsxRuntime.jsxs(`span`, {
        style: Transcript_1164_SW.chip,
        children: [`#`, e]
      }, e))
    }) : null, e.owner == null ? null : jsxRuntime.jsxs(`div`, {
      style: Transcript_1164_SW.detail_meta,
      children: [`owner: `, e.owner]
    })]
  });
}

// ── FunctionDeclaration · Helper_1233_uJ
export function Helper_1233_uJ(e) {
  if (e == null || e.state !== `logged-in`) return ``;
  let t = (e.user_name ?? ``).trim();
  if (t !== ``) return t;
  let n = (e.user_email ?? ``).trim(),
    r = n.indexOf(`@`);
  return (r > 0 ? n.slice(0, r) : n).trim();
}

// ── FunctionDeclaration · SessionModelView2
export function SessionModelView2(e) {
  let t = Helper_235_nl(e.models),
    n = !!e.concrete_agent_model;
  return jsxRuntime.jsxs(`div`, {
    children: [jsxRuntime.jsx(`label`, {
      style: Util_1291_CX.label,
      htmlFor: `new-session-model`,
      children: `模型`
    }), jsxRuntime.jsx(`select`, {
      id: `new-session-model`,
      style: e.mobile ? {
        ...Util_1291_CX.select,
        ...Util_1291_CX.select_mobile
      } : Util_1291_CX.select,
      className: `sessionDae-select`,
      value: e.concrete_agent_model || e.model,
      onChange: t => e.on_change_model(t.target.value),
      disabled: n,
      "aria-describedby": n ? void 0 : `new-session-model-hint`,
      children: e.concrete_agent_model ? jsxRuntime.jsxs(`option`, {
        value: e.concrete_agent_model,
        children: [e.concrete_agent_model, `（由 Agent 指定）`]
      }) : e.models_loading ? jsxRuntime.jsx(`option`, {
        value: ``,
        children: `请登录以查看模型`
      }) : t.map(e => jsxRuntime.jsxs(`option`, {
        value: e.id,
        children: [e.id, e.context_length ? ` · ${Helper_752_fT(e.context_length)}` : ``]
      }, e.id))
    }), !n && e.notice && jsxRuntime.jsx(`span`, {
      style: Util_1291_CX.warning_text,
      children: e.notice
    }), n && jsxRuntime.jsxs(`span`, {
      style: Util_1291_CX.purple_text,
      children: [`模型由 Agent 指定：`, e.concrete_agent_model]
    }), e.agent_inherits_model && !n && jsxRuntime.jsx(`span`, {
      style: Util_1291_CX.purple_text,
      children: `Agent 继承所选会话模型`
    }), !n && jsxRuntime.jsx(`span`, {
      id: `new-session-model-hint`,
      style: Util_1291_CX.hint,
      children: PrimaryRgb_xX
    })]
  });
}

// ── FunctionDeclaration · LoginRetryView
export function LoginRetryView() {
  let e = useNodesStore(e => e.loading),
    t = useNodesStore(e => e.error),
    n = useNodesStore(e => e.RefreshNodes);
  return React.useEffect(() => {
    let e = setInterval(() => {
      n();
    }, Util_1316_TZ);
    return () => clearInterval(e);
  }, [n]), jsxRuntime.jsx(`div`, {
    style: Util_1318_eQ.wrap,
    children: jsxRuntime.jsxs(`div`, {
      style: Util_1318_eQ.card,
      children: [jsxRuntime.jsx(`div`, {
        style: Util_1318_eQ.icon,
        children: `◎`
      }), jsxRuntime.jsx(`div`, {
        style: Util_1318_eQ.title,
        children: `当前没有已登录的节点`
      }), jsxRuntime.jsx(`div`, {
        style: Util_1318_eQ.subtitle,
        children: `先在节点(你的工作机)上登录,节点会自动出现在这里。`
      }), jsxRuntime.jsx(`a`, {
        href: ErrorRgb_vZ,
        target: `_blank`,
        rel: `noopener noreferrer`,
        style: Util_1318_eQ.doc_link,
        children: `节点接入步骤见 → 《sessionDae 节点接入说明》`
      }), t ? jsxRuntime.jsx(`div`, {
        style: Util_1318_eQ.error_hint,
        children: `刷新失败,请稍后重试`
      }) : null, jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `sessionDae-btn`,
        style: {
          ...Util_1318_eQ.refresh_btn,
          ...(e ? Util_1318_eQ.refresh_btn_disabled : null)
        },
        disabled: e,
        onClick: () => void n(),
        children: e ? `刷新中…` : `刷新节点状态`
      })]
    })
  });
}

// ── FunctionDeclaration · SessionLogin_2
function SessionLogin_2(e) {
  return e === `owner_email_mismatch` ? `账号不是本节点 owner` : e === `sync_timeout` ? `登录状态同步超时` : e === `session_expired` ? `飞书会话已过期` : e === `feishu_code_failed` ? `飞书授权失败` : e === `feishu_code_forward_failed` ? `飞书授权转发失败` : e === `login_unavailable` ? `登录服务暂时不可用` : e === `access_denied` ? `已取消授权` : e === `authorize_failed` ? `飞书授权未完成` : `登录被拒`;
}

// ── FunctionDeclaration · SessionLogin_3
function SessionLogin_3(e) {
  return e === `owner_email_mismatch` ? `该账号不是本节点 owner,请改用本节点 owner 账号登录。` : e === `sync_timeout` ? `服务端验证响应超时，请点击重新登录再试。` : e === `unauthorized` ? `登录校验失败,请重新发起登录。` : e === `session_expired` ? `飞书会话已过期,请重新发起登录。` : e === `feishu_code_failed` ? `飞书授权失败,请重试或改用浏览器打开本页登录。` : e === `feishu_code_forward_failed` ? `飞书授权转发失败,请检查网络后重试。` : e === `login_unavailable` ? `登录服务暂时不可用,请检查网络后点击重试。` : e === `access_denied` ? `你在飞书授权页点了拒绝,请点击重新登录再试。` : e === `authorize_failed` ? `飞书授权未完成,请重新发起登录。` : `登录校验失败,请重新发起登录。`;
}

// ── FunctionDeclaration · Input20
export function Input20() {
  let e = useAuthGateStore(e => e.state),
    t = useAuthGateStore(e => e.local_token_required),
    n = useAuthGateStore(e => e.key_login_preauth),
    r = useAuthGateStore(e => e.Refresh),
    i = useAuthStore(e => e.VerifyKeyLogin),
    a = useAuthStore(e => e.key_verify_status),
    o = useAuthGateStore(e => e.instance),
    [s, c] = React.useState(``),
    [l, d] = React.useState(``),
    f = useAuthStore(e => e.device),
    m = useAuthStore(e => e.StartDeviceLogin),
    h = useAuthStore(e => e.SubscribeDeviceFlow),
    g = useAuthStore(e => e.ResetDeviceLogin),
    _ = useAuthStore(e => e.SubmitFeishuCode),
    v = useAuthStore(e => e.BeginTopLevelAuthorize),
    y = useAuthStore(e => e.ResumeTopLevelAuthorize),
    b = React.useRef(null),
    x = Helper_241_ll(),
    [S, C] = React.useState(!1),
    [w, T] = React.useState(!1),
    [E, D] = React.useState(null),
    O = x === `A` && !S ? `A` : `B`,
    k = Helper_250_Sl(O, Helper_249_xl());
  React.useEffect(() => {
    document.title = `sessionDae`;
  }, []);
  let [A, j] = React.useState(!1),
    M = async () => {
      let e = l.trim();
      e.length !== 0 && useAuthStore.getState().key_verify_status !== `verifying` && (j(!1), await i(e), useAuthStore.getState().login.state === `logged-in` && (await r(), useAuthGateStore.getState().state !== `authed` && j(!0)));
    };
  React.useEffect(() => {
    useAuthGateStore.getState().Refresh();
  }, []);
  let N = React.useRef(!1);
  React.useEffect(() => {
    e !== `unknown` && (N.current || (N.current = !0, Helper_254_El() === null ? Helper_253_Tl() && y({
      single_probe: !0
    }) : y()));
  }, [e, y]), React.useEffect(() => {
    e !== `unknown` && f.status === `idle` && (Auth_248_yl || Helper_254_El() !== null || Helper_253_Tl() || useAuthStore.getState().device.status === `idle` && m().catch(() => {}));
  }, [e, f.status, m]), React.useEffect(() => {
    if (f.device_code && f.relay_server_url && (f.status === `started` || f.status === `pending`) && !b.current) return b.current = h(f.device_code, f.relay_server_url), () => {
      b.current &&= (b.current(), null);
    };
  }, [f.device_code, f.relay_server_url, h]), React.useEffect(() => {
    if (O !== `A` || !f.session_id) return;
    let e = window;
    if (!e.h5sdk || !e.tt) {
      console.warn(`[feishu-login] channel A unavailable: missing h5sdk/tt`), C(!0);
      return;
    }
    let t = !1,
      n = setTimeout(() => {
        t || (t = !0, console.warn(`[feishu-login] channel A timed out after ${PrimaryRgb_l}ms`), C(!0));
      }, PrimaryRgb_l);
    return e.h5sdk.ready(() => {
      t || e.tt.requestAuthCode({
        appId: FeishuAppId_,
        success: e => {
          t || (t = !0, clearTimeout(n), _(e.code));
        },
        fail: e => {
          t || (t = !0, clearTimeout(n), console.warn(`[feishu-login] channel A requestAuthCode failed:`, e?.err), C(!0));
        }
      });
    }), () => {
      t = !0, clearTimeout(n);
    };
  }, [O, f.session_id, _]), React.useEffect(() => {
    if (O !== `B` || !f.session_id) return;
    T(!1), D(null);
    let e = f.session_id,
      t = t => {
        let n = t.data;
        n && n.source === `feishu-login` && n.state === e && (n.ok === !0 ? T(!0) : D(n.error || `feishu_authorize_denied`));
      };
    return window.addEventListener(`message`, t), () => window.removeEventListener(`message`, t);
  }, [O, f.session_id]), React.useEffect(() => () => {
    b.current &&= (b.current(), null), g();
  }, [g]);
  let P = f.rejection ?? null,
    ee = P !== null || f.status === `error`,
    F = f.session_id,
    te = F ? Helper_242_ul(F) : null,
    ne;
  return ne = ee ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.label,
      children: SessionLogin_2(P)
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: SessionLogin_3(P)
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.row,
      children: jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn`,
        style: OverlayRgb5.secondary_btn,
        onClick: () => {
          g(), T(!1), D(null), C(!1), m();
        },
        children: `重新登录`
      })
    })]
  }) : f.status === `expired` || f.status === `denied` ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.label,
      children: f.status === `denied` ? `已拒绝授权` : `登录已过期`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: `请重新发起登录。`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.row,
      children: jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn`,
        style: OverlayRgb5.secondary_btn,
        onClick: () => g(),
        children: `重新登录`
      })
    })]
  }) : f.status === `completed` ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.label,
      children: `登录成功`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: `正在同步登录状态，请稍候…`
    })]
  }) : O === `A` ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.label,
      children: `飞书免登中…`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: `正在通过飞书获取授权,无需操作。`
    })]
  }) : E ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.label,
      children: `飞书授权未完成`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: `请在授权页点击允许后重试,或改用其他方式登录。`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.row,
      children: jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn`,
        style: OverlayRgb5.secondary_btn,
        onClick: () => {
          D(null), T(!1), g(), m();
        },
        children: `重新登录`
      })
    })]
  }) : k ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.label,
      children: `前往飞书授权`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: x === `A` && S ? `飞书免登未生效，请在独立页面完成授权，完成后会自动返回本页登录。` : `当前浏览器需在独立页面完成飞书授权，完成后会自动返回本页登录。`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.row,
      children: jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn`,
        style: OverlayRgb5.secondary_btn,
        disabled: !F,
        onClick: () => {
          v() || (g(), m());
        },
        children: F ? `去飞书授权` : `正在准备…`
      })
    })]
  }) : jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.label,
      children: `点击允许完成飞书授权`
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: `在授权页点击允许后自动返回,无需其他操作。`
    }), te && !w ? jsxRuntime.jsx(`iframe`, {
      src: te,
      title: `飞书授权页`,
      style: OverlayRgb5.iframe
    }) : te && w ? jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: `授权完成,正在同步登录状态…`
    }) : jsxRuntime.jsx(`div`, {
      style: OverlayRgb5.hint,
      children: `正在准备授权页…`
    })]
  }), jsxRuntime.jsx(`div`, {
    style: OverlayRgb5.page,
    children: jsxRuntime.jsxs(`div`, {
      style: OverlayRgb5.card,
      children: [jsxRuntime.jsx(`div`, {
        style: OverlayRgb5.title,
        children: `欢迎使用 sessionDae`
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb5.subtitle,
        children: `请使用飞书登录`
      }), o !== null && o.os_user !== null && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb5.footer,
        "data-testid": `instance-identity`,
        children: [`当前实例：`, o.os_user, `@`, o.hostname ?? `?`, o.machine_id_prefix === null ? `` : `（${o.machine_id_prefix}）`, ` —— 如果这不是你的实例，请换端口或联系机器管理员。`]
      }), n && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb5.hint_box,
        "data-testid": `key-login-panel`,
        children: [jsxRuntime.jsx(`div`, {
          style: OverlayRgb5.label,
          children: `使用业务 key 登录`
        }), jsxRuntime.jsxs(`div`, {
          style: OverlayRgb5.row,
          children: [jsxRuntime.jsx(`input`, {
            className: `sessionDae-input`,
            style: {
              flex: 1,
              minWidth: 0
            },
            type: `password`,
            autoComplete: `off`,
            value: l,
            placeholder: `粘贴业务 key`,
            onChange: e => d(e.target.value),
            onKeyDown: e => {
              e.key === `Enter` && M();
            }
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn`,
            style: OverlayRgb5.secondary_btn,
            disabled: l.trim().length === 0 || a === `verifying`,
            onClick: () => void M(),
            children: a === `verifying` ? `验证中…` : `登录`
          })]
        }), (a !== `idle` || A) && jsxRuntime.jsx(`div`, {
          style: OverlayRgb5.hint,
          "data-testid": `key-login-status`,
          children: A ? `key 验证通过，但本机登录凭证未能签发。请使用下方的实例 token 进入。` : a === `verifying` ? `正在验证 key…` : a === `invalid` ? `key 无效，请检查后重试。` : a === `token_required` ? `这把 key 不是本实例的 key，或本实例已绑定其他账号。请使用下方的实例 token 进入。` : `网关不可达，请检查网络后重试。`
        })]
      }), t && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb5.hint_box,
        "data-testid": `local-token-panel`,
        children: [jsxRuntime.jsx(`div`, {
          style: OverlayRgb5.label,
          children: n ? `或使用实例 token` : `本机访问需要实例 token`
        }), jsxRuntime.jsxs(`div`, {
          style: OverlayRgb5.hint,
          children: [`这台机器上的服务只接受本实例自己的凭证。启动时终端打印的链接可直接打开； 或读取 `, jsxRuntime.jsx(`code`, {
            children: `~/.sessionDae/local-token`
          }), ` 后粘贴到下面。`]
        }), jsxRuntime.jsxs(`div`, {
          style: OverlayRgb5.row,
          children: [jsxRuntime.jsx(`input`, {
            className: `sessionDae-input`,
            style: {
              flex: 1,
              minWidth: 0
            },
            value: s,
            placeholder: `粘贴 local-token`,
            onChange: e => c(e.target.value)
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-btn`,
            style: OverlayRgb5.secondary_btn,
            disabled: s.trim().length === 0,
            onClick: () => {
              let e = s.trim();
              e.length !== 0 && window.location.assign(`/?local_token=${encodeURIComponent(e)}`);
            },
            children: `进入`
          })]
        })]
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb5.hint_box,
        children: ne
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb5.footer,
        children: `本页仅提供 SSO 登录；本机（loopback）还可以直接用业务 key 登录，本地 provider 登录需先通过本机登录，或登录后在设置中完成。`
      })]
    })
  });
}
